/**
 * 拡張ページから直接 Kindle（read.amazon.co.jp）へ Cookie 付き fetch して同期するモジュール。
 * 未ログインや直接取得不可時は専用エラー（AUTH_REQUIRED / API_UNAVAILABLE / DIRECT_FALLBACK）を投げ、
 * 呼び出し側でログイン誘導やタブフォールバックへ切り替える。
 */

import { parseHtmlSafely } from "./html-sanitize.js";
import { BORROWED_ORIGIN_TYPES, normalizeOriginType } from "./ownership.js";

const READ_AMAZON_ORIGIN = "https://read.amazon.co.jp";
const QUERY_SIZE = 50;
const MAX_API_PAGES = 500;
const API_PAGE_DELAY_MS = 120;
const INCREMENTAL_STAGNANT_PAGES = 2;
const MAX_NOTEBOOK_PAGES = 20;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

const AUTH_INDICATOR_SELECTORS = [
  'form[name="signIn"]',
  "input#ap_email",
  "input#ap_password",
];

const NOTEBOOK_SELECTORS = {
  bookListItems: [
    "#kp-notebook-library .kp-notebook-library-each-book",
    ".kp-notebook-library-each-book",
    "[id^='B'][class*='kp-notebook-library']",
  ],
  title: [
    "h2.kp-notebook-searchable",
    ".kp-notebook-searchable",
    "h2",
    "[id$='-title']",
  ],
  authors: [
    "p.kp-notebook-searchable",
    ".kp-notebook-metadata",
    "p",
  ],
  coverImg: [
    "img.kp-notebook-cover-image",
    "img",
  ],
  lastAnnotatedDate: [
    "input[id^='kp-notebook-annotated-date-']",
    "[id^='kp-notebook-annotated-date-']",
  ],
  annotationContainer: [
    "#kp-notebook-annotations > div",
    ".kp-notebook-row-separator",
    "#kp-notebook-annotations .a-row.a-spacing-base",
  ],
  highlightText: [
    "#highlight",
    "[id='highlight']",
    ".kp-notebook-highlight",
    "span[id^='highlight']",
  ],
  noteText: [
    "#note",
    "[id='note']",
    ".kp-notebook-note",
    "span[id^='note']",
  ],
  locationHeader: [
    "#annotationHighlightHeader",
    "#annotationNoteHeader",
    ".kp-notebook-metadata",
  ],
  locationInput: [
    "#kp-annotation-location",
    "input[id^='kp-annotation-location']",
  ],
  kindleAppLink: [
    "a[href^='kindle://']",
  ],
  highlightColorEl: [
    ".kp-notebook-highlight",
    "[class*='kp-notebook-highlight-']",
  ],
  nextPageTokenInput: "input.kp-notebook-annotations-next-page-start",
  contentLimitStateInput: "input.kp-notebook-content-limit-state",
};

/**
 * AbortSignal に連動して中断可能な待機。
 * @param {number} ms
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<void>}
 */
export function abortableSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new Error("SYNC_CANCELLED"));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("SYNC_CANCELLED"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted) || err?.name === "AbortError" || err?.message === "SYNC_CANCELLED";
}

/**
 * HTTP 応答がサインイン画面へのリダイレクトまたは未認証かどうかを判定する。
 * @param {Response} res
 * @returns {boolean}
 */
export function isAuthRedirectResponse(res) {
  if (!res) return false;
  if (res.status === 401) return true;
  return Boolean(res.redirected && typeof res.url === "string" && res.url.includes("/ap/signin"));
}

/**
 * HTML ドキュメントが Amazon サインイン画面かどうかを判定する。
 * @param {Document} doc
 * @param {string} url
 * @returns {boolean}
 */
export function isSignInDocument(doc, url) {
  if (typeof url === "string" && url.includes("/ap/signin")) return true;
  if (!doc || typeof doc.querySelector !== "function") return false;
  return AUTH_INDICATOR_SELECTORS.some((sel) => Boolean(doc.querySelector(sel)));
}

function defaultParseHtml(html) {
  return parseHtmlSafely(html);
}

function normalizeApiAuthors(rawAuthors) {
  const list = Array.isArray(rawAuthors)
    ? rawAuthors
    : typeof rawAuthors === "string"
      ? [rawAuthors]
      : [];
  const seen = new Set();
  const cleaned = [];

  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.replace(/^[:：\s]+|[:：\s]+$/g, "");
    if (!trimmed) continue;

    for (const segment of trimmed.split(/[:：]+/)) {
      const normalized = segment
        .replace(
          /([\u3040-\u309F\u30A0-\u30FF\u3005\u30FC\u3400-\u4DBF\u4E00-\u9FFF])\s*,\s*([\u3040-\u309F\u30A0-\u30FF\u3005\u30FC\u3400-\u4DBF\u4E00-\u9FFF])/g,
          "$1 $2"
        )
        .replace(/\s+/g, " ")
        .trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      cleaned.push(normalized);
    }
  }

  return cleaned;
}

function extractBookFromApiItem(item) {
  const asin = String(item?.asin || "").trim();
  if (!asin) return null;
  const title = String(item?.title || "").trim() || asin;
  const authors = normalizeApiAuthors(item?.authors);
  const coverUrl = String(item?.productUrl || item?.coverUrl || "").trim();
  const originType = normalizeOriginType(item?.originType);
  return {
    asin,
    title,
    authors,
    coverUrl,
    ...(originType ? { originType } : {}),
  };
}

function mergeBookIntoMap(bookMap, book) {
  if (!book?.asin) return;
  const originType = normalizeOriginType(book.originType);
  const existing = bookMap.get(book.asin);
  if (!existing) {
    bookMap.set(book.asin, {
      asin: book.asin,
      title: book.title || book.asin,
      authors: Array.isArray(book.authors) ? book.authors : [],
      coverUrl: book.coverUrl || "",
      ...(originType ? { originType } : {}),
    });
    return;
  }
  if ((!existing.title || existing.title === book.asin) && book.title) {
    existing.title = book.title;
  }
  if (existing.authors.length === 0 && Array.isArray(book.authors) && book.authors.length > 0) {
    existing.authors = book.authors;
  }
  if (!existing.coverUrl && book.coverUrl) {
    existing.coverUrl = book.coverUrl;
  }
  if (originType && (!existing.originType || (existing.originType !== "PURCHASE" && originType === "PURCHASE"))) {
    existing.originType = originType;
  }
}

/**
 * 蔵書 API（/kindle-library/search）へ直接アクセスして蔵書を取得する（差分・全件対応）。
 * @param {object} [options]
 * @returns {Promise<{ books: Array<object>, stats: object }>}
 */
export async function syncLibraryDirectly({
  existingAsins = [],
  forceFullSync = false,
  maxConsecutiveKnownPages = INCREMENTAL_STAGNANT_PAGES,
  signal,
  onProgress,
  fetchImpl = fetch,
  sleepImpl = abortableSleep,
} = {}) {
  const knownAsinSet = new Set(
    Array.from(existingAsins || [], (a) => (typeof a === "string" ? a.trim() : "")).filter(Boolean)
  );
  const isIncremental = !forceFullSync && knownAsinSet.size > 0;
  const bookMap = new Map();
  const newBookMap = new Map();
  const seenTokens = new Set();
  let paginationToken = "";
  let consecutiveKnownPages = 0;
  let stoppedEarly = false;

  for (let page = 0; page < MAX_API_PAGES; page += 1) {
    if (signal?.aborted) {
      throw new Error("SYNC_CANCELLED");
    }

    const params = new URLSearchParams({
      query: "",
      libraryType: "BOOKS",
      sortType: "recency",
      querySize: String(QUERY_SIZE),
    });
    if (paginationToken) {
      params.set("paginationToken", paginationToken);
    }

    const url = `${READ_AMAZON_ORIGIN}/kindle-library/search?${params.toString()}`;
    const fetchOpts = {
      credentials: "include",
      headers: { Accept: "application/json, text/plain, */*" },
      signal,
    };

    let res;
    try {
      res = await fetchImpl(url, fetchOpts);
      if (RETRYABLE_HTTP_STATUSES.has(res.status)) {
        await sleepImpl(1000, signal);
        res = await fetchImpl(url, fetchOpts);
      }
    } catch (err) {
      if (isAbortError(err, signal)) {
        throw new Error("SYNC_CANCELLED");
      }
      if (page === 0 || bookMap.size === 0) {
        throw new Error("API_UNAVAILABLE");
      }
      break;
    }

    if (isAuthRedirectResponse(res)) {
      throw new Error("AUTH_REQUIRED");
    }

    if (!res.ok) {
      if (page === 0 || bookMap.size === 0) {
        throw new Error("API_UNAVAILABLE");
      }
      break;
    }

    let data;
    try {
      data = await res.json();
    } catch {
      if (page === 0 || bookMap.size === 0) {
        throw new Error("API_UNAVAILABLE");
      }
      break;
    }

    if (!data || !Array.isArray(data.itemsList)) {
      if (page === 0 || bookMap.size === 0) {
        throw new Error("API_UNAVAILABLE");
      }
      break;
    }

    let pageValidCount = 0;
    let pageNewCount = 0;
    for (const item of data.itemsList) {
      const book = extractBookFromApiItem(item);
      if (book) {
        pageValidCount += 1;
        const alreadyInRun = bookMap.has(book.asin);
        mergeBookIntoMap(bookMap, book);
        if (!knownAsinSet.has(book.asin)) {
          mergeBookIntoMap(newBookMap, book);
          if (!alreadyInRun) {
            pageNewCount += 1;
          }
        }
      }
    }

    if (isIncremental) {
      if (pageValidCount > 0 && pageNewCount === 0) {
        consecutiveKnownPages += 1;
      } else if (pageNewCount > 0) {
        consecutiveKnownPages = 0;
      }
    }

    const totalCount = typeof data.totalCount === "number" ? data.totalCount : null;
    if (isIncremental) {
      onProgress?.({
        current: bookMap.size,
        total: null,
        title: `新着蔵書を確認中 (${bookMap.size} 冊確認 / 新着 ${newBookMap.size} 冊)`,
      });
    } else {
      onProgress?.({
        current: bookMap.size,
        total: totalCount,
        title: `蔵書を高速取得中 (${bookMap.size} 冊検出)`,
      });
    }

    const nextToken = typeof data.paginationToken === "string" ? data.paginationToken.trim() : "";
    if (!nextToken || seenTokens.has(nextToken)) {
      break;
    }
    if (isIncremental && consecutiveKnownPages >= maxConsecutiveKnownPages) {
      stoppedEarly = true;
      break;
    }
    seenTokens.add(nextToken);
    paginationToken = nextToken;

    await sleepImpl(API_PAGE_DELAY_MS, signal);
  }

  if (bookMap.size === 0) {
    throw new Error("API_UNAVAILABLE");
  }

  const resultBooks = isIncremental ? Array.from(newBookMap.values()) : Array.from(bookMap.values());
  return {
    books: resultBooks,
    stats: {
      totalBooks: resultBooks.length,
      checkedBooks: bookMap.size,
      newBooks: newBookMap.size,
      method: "api",
      mode: isIncremental ? "incremental" : "full",
      stoppedEarly,
    },
  };
}

/**
 * レンタル系 originType（KINDLE_UNLIMITED / PRIME）の現在借りている一覧を高速取得する。
 * 0件（itemsList: []）も正常結果として checkedOrigins に記録し、最後の1冊の返却検出に対応する。
 * 取得に失敗した originType は checkedOrigins に含めず、誤った返却判定を防ぐ。
 * @param {object} [options]
 * @returns {Promise<{ books: Array<object>, activeAsinsByOrigin: Record<string, string[]>, checkedOrigins: string[] }>}
 */
export async function syncBorrowedBooksDirectly({
  originTypes = BORROWED_ORIGIN_TYPES,
  signal,
  onProgress,
  fetchImpl = fetch,
  sleepImpl = abortableSleep,
} = {}) {
  const MAX_BORROWED_PAGES = 10;
  const normalizedOrigins = Array.from(
    new Set((originTypes || []).map(normalizeOriginType).filter(Boolean))
  );
  const bookMap = new Map();
  const activeAsinsByOrigin = {};
  const checkedOrigins = [];

  for (const originType of normalizedOrigins) {
    if (signal?.aborted) {
      throw new Error("SYNC_CANCELLED");
    }

    const label = originType === "KINDLE_UNLIMITED" ? "Kindle+" : originType === "PRIME" ? "Prime" : originType;
    onProgress?.({
      current: bookMap.size,
      total: null,
      title: `${label} の貸出状況を確認中...`,
    });

    const seenTokens = new Set();
    const activeSet = new Set();
    let paginationToken = "";
    let originSucceeded = true;

    for (let page = 0; page < MAX_BORROWED_PAGES; page += 1) {
      if (signal?.aborted) {
        throw new Error("SYNC_CANCELLED");
      }

      const params = new URLSearchParams({
        query: "",
        libraryType: "BOOKS",
        sortType: "recency",
        querySize: String(QUERY_SIZE),
        originType,
      });
      if (paginationToken) {
        params.set("paginationToken", paginationToken);
      }

      const url = `${READ_AMAZON_ORIGIN}/kindle-library/search?${params.toString()}`;
      const fetchOpts = {
        credentials: "include",
        headers: { Accept: "application/json, text/plain, */*" },
        signal,
      };

      let res;
      try {
        res = await fetchImpl(url, fetchOpts);
        if (RETRYABLE_HTTP_STATUSES.has(res.status)) {
          await sleepImpl(1000, signal);
          res = await fetchImpl(url, fetchOpts);
        }
      } catch (err) {
        if (isAbortError(err, signal)) {
          throw new Error("SYNC_CANCELLED");
        }
        originSucceeded = false;
        break;
      }

      if (isAuthRedirectResponse(res)) {
        throw new Error("AUTH_REQUIRED");
      }

      if (!res.ok) {
        originSucceeded = false;
        break;
      }

      let data;
      try {
        data = await res.json();
      } catch {
        originSucceeded = false;
        break;
      }

      if (!data || !Array.isArray(data.itemsList)) {
        originSucceeded = false;
        break;
      }

      for (const item of data.itemsList) {
        const book = extractBookFromApiItem(item);
        if (!book) continue;
        const normalizedBook = { ...book, originType: book.originType || originType };
        activeSet.add(normalizedBook.asin);
        mergeBookIntoMap(bookMap, normalizedBook);
      }

      const nextToken = typeof data.paginationToken === "string" ? data.paginationToken.trim() : "";
      if (!nextToken || seenTokens.has(nextToken)) {
        break;
      }
      seenTokens.add(nextToken);
      paginationToken = nextToken;

      await sleepImpl(API_PAGE_DELAY_MS, signal);
    }

    if (originSucceeded) {
      activeAsinsByOrigin[originType] = Array.from(activeSet);
      checkedOrigins.push(originType);
    }
  }

  return {
    books: Array.from(bookMap.values()),
    activeAsinsByOrigin,
    checkedOrigins,
  };
}

function queryFirst(root, selectors) {
  if (!root || typeof root.querySelector !== "function") return null;
  for (const sel of selectors) {
    const el = root.querySelector(sel);
    if (el) return el;
  }
  return null;
}

function queryAllFirstMatch(root, selectors) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  for (const sel of selectors) {
    const els = root.querySelectorAll(sel);
    if (els && els.length > 0) return Array.from(els);
  }
  return [];
}

function extractAsinFromBookNode(el) {
  const direct = el.getAttribute?.("data-asin") || el.id || el.getAttribute?.("id") || "";
  const match = direct.match(/\b(B[0-9][0-9A-Z]{8}|[0-9]{9}[0-9X])\b/);
  if (match) return match[1];
  const hidden = el.querySelector?.("input[name='asin'], input[id*='asin']");
  const hiddenVal = hidden?.getAttribute?.("value") || hidden?.value || "";
  if (hiddenVal) return hiddenVal.trim();
  return "";
}

function cleanNotebookAuthorText(raw) {
  if (!raw) return [];
  const cleaned = raw.replace(/^著者:\s*|^By:\s*/i, "").trim();
  if (!cleaned) return [];
  return cleaned
    .split(/[,、/]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractNotebookBooks(doc) {
  const nodes = queryAllFirstMatch(doc, NOTEBOOK_SELECTORS.bookListItems);
  const books = [];
  const seen = new Set();

  for (const node of nodes) {
    const asin = extractAsinFromBookNode(node);
    if (!asin || seen.has(asin)) continue;
    seen.add(asin);

    const titleEl = queryFirst(node, NOTEBOOK_SELECTORS.title);
    const authorEl = queryFirst(node, NOTEBOOK_SELECTORS.authors);
    const imgEl = queryFirst(node, NOTEBOOK_SELECTORS.coverImg);
    const dateEl = queryFirst(node, NOTEBOOK_SELECTORS.lastAnnotatedDate);

    const title = (titleEl?.textContent || "").trim() || asin;
    let authorText = (authorEl?.textContent || "").trim();
    if (authorText === title) authorText = "";

    const coverUrl = imgEl?.getAttribute?.("src") || "";
    const lastAnnotatedDate =
      dateEl?.getAttribute?.("value") || dateEl?.value || (dateEl?.textContent || "").trim() || null;

    books.push({
      asin,
      title,
      authors: cleanNotebookAuthorText(authorText),
      coverUrl,
      lastAnnotatedDate,
    });
  }

  return books;
}

function detectHighlightColor(block) {
  const colorEl = queryFirst(block, NOTEBOOK_SELECTORS.highlightColorEl);
  const cls = `${colorEl?.className || ""} ${block.className || ""}`.toLowerCase();
  if (cls.includes("blue")) return "blue";
  if (cls.includes("pink") || cls.includes("red")) return "pink";
  if (cls.includes("orange")) return "orange";
  return "yellow";
}

function parseAnnotationsFromDoc(doc, asin) {
  const items = [];
  const blocks = queryAllFirstMatch(doc, NOTEBOOK_SELECTORS.annotationContainer);

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const highlightEl = queryFirst(block, NOTEBOOK_SELECTORS.highlightText);
    const noteEl = queryFirst(block, NOTEBOOK_SELECTORS.noteText);
    const headerEl = queryFirst(block, NOTEBOOK_SELECTORS.locationHeader);
    const locationInputEl = queryFirst(block, NOTEBOOK_SELECTORS.locationInput);
    const kindleLinkEl = queryFirst(block, NOTEBOOK_SELECTORS.kindleAppLink);

    const text = (highlightEl?.textContent || "").trim();
    const note = (noteEl?.textContent || "").trim();
    if (!text && !note) continue;

    let locationNumber = null;
    const inputLoc = (locationInputEl?.getAttribute?.("value") || locationInputEl?.value || "")
      .replace(/,/g, "")
      .trim();
    if (/^\d+$/.test(inputLoc)) {
      locationNumber = inputLoc;
    } else if (kindleLinkEl) {
      const href = kindleLinkEl.getAttribute?.("href") || "";
      const hrefMatch = href.match(/[?&]location=(\d+)/i);
      if (hrefMatch) locationNumber = hrefMatch[1];
    }

    const headerText = (headerEl?.textContent || "").trim();
    const locMatch = headerText.match(/(?:位置(?:\s*No\.?)?|Location|Page|ページ)\s*[:：]?\s*[0-9,]+/i);
    const location = locMatch
      ? locMatch[0].replace(/\s+/g, " ").trim()
      : headerText || (locationNumber ? `位置: ${locationNumber}` : "");

    const domId =
      block.getAttribute?.("id") ||
      highlightEl?.getAttribute?.("id") ||
      noteEl?.getAttribute?.("id") ||
      "";

    items.push({
      id: domId ? `${asin}_${domId}_${i}` : `${asin}_${items.length}`,
      asin,
      text,
      note,
      location,
      locationNumber,
      color: detectHighlightColor(block),
      updatedAt: Date.now(),
    });
  }

  const nextPageInput = doc.querySelector?.(NOTEBOOK_SELECTORS.nextPageTokenInput);
  const limitStateInput = doc.querySelector?.(NOTEBOOK_SELECTORS.contentLimitStateInput);
  const nextToken = nextPageInput?.getAttribute?.("value")?.trim() || "";
  const contentLimitState = limitStateInput?.getAttribute?.("value")?.trim() || "";

  return { items, nextToken, contentLimitState };
}

async function fetchBookHighlightsDirectly(asin, { signal, fetchImpl, parseHtmlImpl, sleepImpl }) {
  const allItems = [];
  let token = "";
  let contentLimitState = "";

  for (let page = 0; page < MAX_NOTEBOOK_PAGES; page += 1) {
    if (signal?.aborted) {
      throw new Error("SYNC_CANCELLED");
    }

    const params = new URLSearchParams({
      asin,
      contentLimitState,
    });
    if (token) {
      params.set("token", token);
    }

    const url = `${READ_AMAZON_ORIGIN}/notebook?${params.toString()}`;
    let res;
    try {
      res = await fetchImpl(url, { credentials: "include", signal });
    } catch (err) {
      if (isAbortError(err, signal)) {
        throw new Error("SYNC_CANCELLED");
      }
      throw err;
    }

    if (isAuthRedirectResponse(res)) {
      throw new Error("AUTH_REQUIRED");
    }
    if (!res.ok) {
      throw new Error(`HTTP_${res.status}`);
    }

    const html = await res.text();
    const doc = parseHtmlImpl(html);
    if (isSignInDocument(doc, res.url)) {
      throw new Error("AUTH_REQUIRED");
    }

    const parsed = parseAnnotationsFromDoc(doc, asin);
    allItems.push(...parsed.items);

    if (!parsed.nextToken || parsed.nextToken === token) {
      break;
    }
    token = parsed.nextToken;
    contentLimitState = parsed.contentLimitState;

    await sleepImpl(350 + Math.floor(Math.random() * 150), signal);
  }

  return allItems;
}

/**
 * `/notebook` を直接 fetch して書籍一覧とハイライトを差分取得する。
 * @param {object} [options]
 */
export async function syncNotebookDirectly({
  existingDates = {},
  forceFullSync = false,
  signal,
  onProgress,
  fetchImpl = fetch,
  parseHtmlImpl = defaultParseHtml,
  sleepImpl = abortableSleep,
} = {}) {
  if (signal?.aborted) {
    throw new Error("SYNC_CANCELLED");
  }

  let indexRes;
  try {
    indexRes = await fetchImpl(`${READ_AMAZON_ORIGIN}/notebook`, {
      credentials: "include",
      signal,
    });
  } catch (err) {
    if (isAbortError(err, signal)) {
      throw new Error("SYNC_CANCELLED");
    }
    throw new Error("DIRECT_FALLBACK");
  }

  if (isAuthRedirectResponse(indexRes)) {
    throw new Error("AUTH_REQUIRED");
  }
  if (!indexRes.ok) {
    throw new Error("DIRECT_FALLBACK");
  }

  const indexHtml = await indexRes.text();
  const indexDoc = parseHtmlImpl(indexHtml);
  if (isSignInDocument(indexDoc, indexRes.url)) {
    throw new Error("AUTH_REQUIRED");
  }

  const books = extractNotebookBooks(indexDoc);
  if (books.length === 0) {
    throw new Error("DIRECT_FALLBACK");
  }

  const highlightsByAsin = {};
  let fetchedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < books.length; i += 1) {
    if (signal?.aborted) {
      throw new Error("SYNC_CANCELLED");
    }

    const book = books[i];
    const prevDate = existingDates[book.asin];
    const isUnchanged =
      !forceFullSync &&
      Boolean(prevDate) &&
      Boolean(book.lastAnnotatedDate) &&
      prevDate === book.lastAnnotatedDate;

    onProgress?.({
      current: i + 1,
      total: books.length,
      title: book.title,
      skipped: isUnchanged,
    });

    if (isUnchanged) {
      skippedCount += 1;
      continue;
    }

    const items = await fetchBookHighlightsDirectly(book.asin, {
      signal,
      fetchImpl,
      parseHtmlImpl,
      sleepImpl,
    });
    highlightsByAsin[book.asin] = items;
    fetchedCount += 1;

    if (i < books.length - 1) {
      await sleepImpl(450 + Math.floor(Math.random() * 200), signal);
    }
  }

  return {
    books,
    highlightsByAsin,
    stats: {
      totalBooks: books.length,
      fetchedBooks: fetchedCount,
      skippedBooks: skippedCount,
      method: "direct",
    },
  };
}
