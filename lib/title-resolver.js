/**
 * ローマ字表記（Japanese Edition）や ASIN フォールバックの書籍タイトルを判定し、
 * 日本語タイトル優先のマージや Amazon.co.jp 商品ページ・検索ページからの自動補完を行うユーティリティ。
 */

import { parseHtmlSafely } from "./html-sanitize.js";

const JAPANESE_CHAR_RE =
  /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const ASIN_RE = /^(?:B[0-9][0-9A-Z]{8}|[0-9]{9}[0-9X])$/i;
const JAPANESE_EDITION_SUFFIX_RE = /\s*[\(\[（【]\s*Japanese\s+Edition\s*[\)\]）】]\s*$/i;

const NAMED_HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const INVALID_PRODUCT_TITLES = new Set([
  "amazon.co.jp",
  "amazon",
  "kindleストア",
  "page not found",
  "ページが見つかりません",
  "商品画像",
]);

const IGNORED_AUTHOR_LABELS = new Set(["検索結果", "著者ページ", "amazon"]);

/**
 * 文字列に日本語（ひらがな・カタカナ・漢字）が含まれるか判定する。
 * @param {string} text
 * @returns {boolean}
 */
export function hasJapaneseChars(text) {
  if (typeof text !== "string" || !text) return false;
  return JAPANESE_CHAR_RE.test(text);
}

/**
 * タイトルが空、または ASIN そのもの（フォールバック値）かどうかを判定する。
 * @param {string} title
 * @param {string} [asin]
 * @returns {boolean}
 */
export function isAsinLikeTitle(title, asin = "") {
  if (typeof title !== "string") return true;
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (typeof asin === "string" && asin.trim() && trimmed.toUpperCase() === asin.trim().toUpperCase()) {
    return true;
  }
  return ASIN_RE.test(trimmed);
}

/**
 * 日本語を含まず末尾に `(Japanese Edition)` 等が付くローマ字タイトルかどうかを判定する。
 * @param {string} title
 * @returns {boolean}
 */
export function isRomanizedJapaneseTitle(title) {
  if (typeof title !== "string") return false;
  const trimmed = title.trim();
  if (!trimmed || hasJapaneseChars(trimmed)) return false;
  return JAPANESE_EDITION_SUFFIX_RE.test(trimmed);
}

/**
 * タイトル末尾の `(Japanese Edition)` 等の表記を除去する（除去後に空になる場合は元の文字を保持）。
 * @param {string} title
 * @returns {string}
 */
export function stripJapaneseEditionSuffix(title) {
  if (typeof title !== "string") return "";
  let cleaned = title.trim();
  if (!cleaned) return "";

  while (JAPANESE_EDITION_SUFFIX_RE.test(cleaned)) {
    const next = cleaned.replace(JAPANESE_EDITION_SUFFIX_RE, "").trim();
    if (!next) break;
    cleaned = next;
  }

  return cleaned;
}

/**
 * タイトルの品質ランクを返す（大きいほど優先度が高い）。
 * 0: 空または ASIN, 1: ローマ字 Japanese Edition, 2: 通常の非日本語タイトル, 3: 日本語タイトル
 * @param {string} title
 * @param {string} [asin]
 * @returns {number}
 */
export function titleQualityRank(title, asin = "") {
  if (typeof title !== "string") return 0;
  const trimmed = title.trim();
  if (!trimmed || isAsinLikeTitle(trimmed, asin)) return 0;
  if (isRomanizedJapaneseTitle(trimmed)) return 1;
  if (hasJapaneseChars(trimmed)) return 3;
  return 2;
}

/**
 * 既存タイトルと新規タイトルを比較し、品質が高い方（同等なら新規）を選択する。
 * @param {string | undefined | null} existingTitle
 * @param {string | undefined | null} incomingTitle
 * @param {string} [asin]
 * @returns {string}
 */
export function choosePreferredTitle(existingTitle, incomingTitle, asin = "") {
  const existing = typeof existingTitle === "string" ? existingTitle.trim() : "";
  const incoming = typeof incomingTitle === "string" ? incomingTitle.trim() : "";
  const fallback = typeof asin === "string" ? asin.trim() : "";

  if (!incoming) return existing || fallback;
  if (!existing) return incoming;

  const existingRank = titleQualityRank(existing, fallback);
  const incomingRank = titleQualityRank(incoming, fallback);
  return incomingRank < existingRank ? existing : incoming;
}

/**
 * 既存著者配列と新規著者配列を比較し、日本語著者名を優先して選択する。
 * @param {unknown} existingAuthors
 * @param {unknown} incomingAuthors
 * @returns {string[]}
 */
export function choosePreferredAuthors(existingAuthors, incomingAuthors) {
  const normalize = (list) =>
    Array.isArray(list)
      ? list.map((a) => String(a || "").trim()).filter(Boolean)
      : [];

  const existing = normalize(existingAuthors);
  const incoming = normalize(incomingAuthors);

  if (incoming.length === 0) return existing;
  if (existing.length === 0) return incoming;

  if (existing.some(hasJapaneseChars) && !incoming.some(hasJapaneseChars)) {
    return existing;
  }
  return incoming;
}

/**
 * Amazon.co.jp 商品ページから日本語タイトル補完を試みるべき書籍か判定する。
 * @param {{ asin?: string, title?: string }} book
 * @returns {boolean}
 */
export function needsJapaneseTitleResolution(book) {
  const asin = typeof book?.asin === "string" ? book.asin.trim() : "";
  if (!ASIN_RE.test(asin)) return false;
  if (book?.romanizedTitle && !hasJapaneseChars(book?.title)) return true;
  return isRomanizedJapaneseTitle(book?.title) || isAsinLikeTitle(book?.title, asin);
}

/**
 * 基本的な HTML エンティティをデコードする。
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  if (typeof text !== "string" || !text) return "";
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity) => {
    const lower = entity.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)) {
      return NAMED_HTML_ENTITIES[lower];
    }
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return full;
  });
}

function cleanHtmlText(raw) {
  if (typeof raw !== "string" || !raw) return "";
  const withoutTags = raw.replace(/<[^>]*>/g, " ");
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, " ").trim();
}

function cleanPlainText(raw) {
  if (typeof raw !== "string" || !raw) return "";
  return decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
}

function cleanDocumentTitle(rawTitle) {
  let cleaned = cleanHtmlText(rawTitle);
  const hadPrefix = /^Amazon\.co\.jp\s*[:：\-|]\s*/i.test(cleaned);
  const hadStoreSuffix =
    /\s*(?:\|\s*(?:Kindleストア|本\s*\|\s*通販)\s*\|\s*Amazon(?:\.co\.jp)?|[:：]\s*Kindleストア|\s*[-|]\s*Amazon\.co\.jp)\s*$/i.test(
      cleaned
    );

  cleaned = cleaned.replace(/^Amazon\.co\.jp\s*[:：\-|]\s*/i, "");
  cleaned = cleaned.replace(/\s+(?:eBook|Kindle版)\s*[:：].*$/i, "");
  cleaned = cleaned.replace(/\s*\|\s*Amazon(?:\.co\.jp)?\s*$/i, "");
  cleaned = cleaned.replace(/\s*\|\s*(?:Kindleストア|通販)\s*$/i, "");
  cleaned = cleaned.replace(/\s*\|\s*本\s*$/i, "");
  cleaned = cleaned.replace(/\s*[:：]\s*Kindleストア\s*$/i, "");
  cleaned = cleaned.replace(/\s*[-|]\s*Amazon\.co\.jp\s*$/i, "");

  if ((hadPrefix || hadStoreSuffix) && cleaned.includes(" | ")) {
    const firstSeg = cleaned.split(" | ")[0]?.trim();
    if (firstSeg) {
      cleaned = firstSeg;
    }
  }

  return cleaned.trim();
}

function normalizeCandidateTitle(raw) {
  const cleaned = cleanPlainText(raw);
  if (!cleaned) return null;
  if (INVALID_PRODUCT_TITLES.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

function pickBestTitleCandidate(candidates) {
  let best = null;
  let bestRank = -1;

  for (const raw of candidates) {
    const candidate = normalizeCandidateTitle(raw);
    if (!candidate) continue;
    const rank = titleQualityRank(candidate, "");
    if (rank > bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }

  return best;
}

function isBotOrCaptchaPage(html) {
  if (
    /\/errors\/validateCaptcha/i.test(html) ||
    /Robot Check/i.test(html) ||
    /Type the characters you see/i.test(html) ||
    /Amazon CAPTCHA/i.test(html) ||
    html.includes("申し訳ありませんが、ロボットでないことを確認する必要があります")
  ) {
    return true;
  }

  const hasProductMarker =
    /id=["'](?:productTitle|ebooksProductTitle)["']/i.test(html) ||
    /data-component-type=["']s-search-result["']/i.test(html);
  if (
    !hasProductMarker &&
    html.length < 20000 &&
    /(?:awswaf|challenge\.js|window\.gokuProps)/i.test(html)
  ) {
    return true;
  }

  return false;
}

function isAgeGatePage(html) {
  const hasAgeKeywords =
    /black-curtain/i.test(html) ||
    html.includes("アダルト商品") ||
    html.includes("18歳以上");
  if (!hasAgeKeywords) return false;
  return (
    /black-curtain-yes-button/i.test(html) ||
    html.includes("はい、18歳以上です") ||
    /black-curtain/i.test(html)
  );
}

function extractJsonLdNames(rawJsonText) {
  const names = [];
  if (typeof rawJsonText !== "string" || !rawJsonText.trim()) return names;

  try {
    const parsed = JSON.parse(rawJsonText);
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (typeof node.name === "string" && node.name.trim()) {
        names.push(node.name);
      }
      if (Array.isArray(node["@graph"])) {
        visit(node["@graph"]);
      }
    };
    visit(parsed);
  } catch {
    // JSON-LD が不正な場合は無視
  }

  return names;
}

function extractAuthorsFromProductHtml(html) {
  const authors = [];
  const seen = new Set();
  const spanRe = /<span[^>]*class=["'][^"']*\bauthor\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi;

  let spanMatch;
  while ((spanMatch = spanRe.exec(html)) !== null) {
    const spanInner = spanMatch[1];
    const contribMatch = spanInner.match(
      /<a[^>]*class=["'][^"']*contributorNameID[^"']*["'][^>]*>([\s\S]*?)<\/a>/i
    );
    let candidate = contribMatch ? cleanHtmlText(contribMatch[1]) : "";

    if (!candidate) {
      const anchorRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
      let anchorMatch;
      while ((anchorMatch = anchorRe.exec(spanInner)) !== null) {
        const text = cleanHtmlText(anchorMatch[1]);
        if (text && !IGNORED_AUTHOR_LABELS.has(text.toLowerCase())) {
          candidate = text;
          break;
        }
      }
    }

    if (
      candidate &&
      !IGNORED_AUTHOR_LABELS.has(candidate.toLowerCase()) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate);
      authors.push(candidate);
    }
  }

  return authors;
}

function extractAuthorsFromDoc(doc, html) {
  const authors = [];
  const seen = new Set();
  const spans = doc.querySelectorAll("span.author");

  for (const span of spans) {
    const contrib = span.querySelector("a.contributorNameID");
    let candidate = contrib ? cleanPlainText(contrib.textContent || "") : "";

    if (!candidate) {
      const links = span.querySelectorAll("a");
      for (const link of links) {
        const text = cleanPlainText(link.textContent || "");
        if (text && !IGNORED_AUTHOR_LABELS.has(text.toLowerCase())) {
          candidate = text;
          break;
        }
      }
    }

    if (
      candidate &&
      !IGNORED_AUTHOR_LABELS.has(candidate.toLowerCase()) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate);
      authors.push(candidate);
    }
  }

  return authors.length > 0 ? authors : extractAuthorsFromProductHtml(html);
}

function extractProductTitleCandidatesWithDom(doc) {
  const candidates = [];

  const productTitle = doc.querySelector("#productTitle");
  if (productTitle) candidates.push(productTitle.textContent || "");

  const ebooksTitle = doc.querySelector("#ebooksProductTitle");
  if (ebooksTitle) candidates.push(ebooksTitle.textContent || "");

  const h1Title = doc.querySelector("h1#title");
  if (h1Title) {
    const cloned = h1Title.cloneNode(true);
    for (const sub of cloned.querySelectorAll(
      "#productSubtitle, #bookEdition, .a-color-secondary, #titleEDPTitle"
    )) {
      sub.remove();
    }
    candidates.push(cloned.textContent || "");
  }

  const ogMeta = doc.querySelector('meta[property="og:title"]');
  if (ogMeta) {
    candidates.push(cleanDocumentTitle(ogMeta.getAttribute("content") || ""));
  }

  const nameMeta = doc.querySelector('meta[name="title"]');
  if (nameMeta) {
    candidates.push(cleanDocumentTitle(nameMeta.getAttribute("content") || ""));
  }

  for (const imgSel of ["img#ebooksImgBlkFront", "img#landingImage", "img#imgBlkFront"]) {
    const img = doc.querySelector(imgSel);
    const alt = img?.getAttribute("alt") || "";
    if (alt) candidates.push(alt);
  }

  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    candidates.push(...extractJsonLdNames(script.textContent || ""));
  }

  if (doc.title) {
    candidates.push(cleanDocumentTitle(doc.title));
  }

  return candidates;
}

function extractMetaAttr(html, attrName, attrValue) {
  const re1 = new RegExp(
    `<meta[^>]+${attrName}=["']${attrValue}["'][^>]+content=["']([^"']+)["']`,
    "i"
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrValue}["']`,
    "i"
  );
  return html.match(re1)?.[1] || html.match(re2)?.[1] || "";
}

function extractImgAltById(html, id) {
  const re1 = new RegExp(`<img[^>]+id=["']${id}["'][^>]+alt=["']([^"']+)["']`, "i");
  const re2 = new RegExp(`<img[^>]+alt=["']([^"']+)["'][^>]+id=["']${id}["']`, "i");
  return html.match(re1)?.[1] || html.match(re2)?.[1] || "";
}

function extractProductTitleCandidatesWithRegex(html) {
  const candidates = [];

  const productTitleMatch = html.match(
    /<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (productTitleMatch) candidates.push(cleanHtmlText(productTitleMatch[1]));

  const ebooksTitleMatch = html.match(
    /<span[^>]*id=["']ebooksProductTitle["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (ebooksTitleMatch) candidates.push(cleanHtmlText(ebooksTitleMatch[1]));

  const h1Match = html.match(/<h1[^>]*id=["']title["'][^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    const h1Stripped = h1Match[1]
      .replace(/<span[^>]*id=["'](?:productSubtitle|bookEdition|titleEDPTitle)["'][^>]*>[\s\S]*?<\/span>/gi, " ")
      .replace(/<span[^>]*class=["'][^"']*a-color-secondary[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, " ");
    candidates.push(cleanHtmlText(h1Stripped));
  }

  const ogContent = extractMetaAttr(html, "property", "og:title");
  if (ogContent) candidates.push(cleanDocumentTitle(ogContent));

  const titleMetaContent = extractMetaAttr(html, "name", "title");
  if (titleMetaContent) candidates.push(cleanDocumentTitle(titleMetaContent));

  for (const imgId of ["ebooksImgBlkFront", "landingImage", "imgBlkFront"]) {
    const alt = extractImgAltById(html, imgId);
    if (alt) candidates.push(cleanHtmlText(alt));
  }

  const ldRe = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRe.exec(html)) !== null) {
    candidates.push(...extractJsonLdNames(ldMatch[1]));
  }

  const docTitleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (docTitleMatch) candidates.push(cleanDocumentTitle(docTitleMatch[1]));

  return candidates;
}

/**
 * Amazon.co.jp の商品ページ HTML からタイトル・著者名・CAPTCHA/年齢確認ブロック有無を抽出する。
 * @param {string} html
 * @returns {{ title: string | null, authors: string[], blocked: boolean, ageGated: boolean }}
 */
export function parseAmazonJpProductPage(html) {
  if (typeof html !== "string" || !html) {
    return { title: null, authors: [], blocked: false, ageGated: false };
  }

  if (isBotOrCaptchaPage(html)) {
    return { title: null, authors: [], blocked: true, ageGated: false };
  }

  const ageGated = isAgeGatePage(html);

  let candidates;
  let authors;
  if (typeof DOMParser === "function") {
    const doc = parseHtmlSafely(html);
    candidates = extractProductTitleCandidatesWithDom(doc);
    authors = extractAuthorsFromDoc(doc, html);
  } else {
    candidates = extractProductTitleCandidatesWithRegex(html);
    authors = extractAuthorsFromProductHtml(html);
  }

  const title = pickBestTitleCandidate(candidates);
  return { title, authors, blocked: false, ageGated };
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Amazon.co.jp の検索結果ページ (`/s?k=ASIN`) から対象 ASIN に一致する書籍タイトルを抽出する。
 * @param {string} html
 * @param {string} asin
 * @returns {{ title: string | null, authors: string[], blocked: boolean }}
 */
export function parseAmazonJpSearchPage(html, asin) {
  if (typeof html !== "string" || !html) {
    return { title: null, authors: [], blocked: false };
  }

  if (isBotOrCaptchaPage(html)) {
    return { title: null, authors: [], blocked: true };
  }

  const targetAsin = typeof asin === "string" ? asin.trim().toUpperCase() : "";
  if (!targetAsin) {
    return { title: null, authors: [], blocked: false };
  }

  const candidates = [];

  if (typeof DOMParser === "function") {
    const doc = parseHtmlSafely(html);
    const resultNodes = Array.from(
      doc.querySelectorAll('[data-component-type="s-search-result"][data-asin], [data-asin]')
    ).filter((el) => (el.getAttribute("data-asin") || "").trim().toUpperCase() === targetAsin);

    for (const node of resultNodes) {
      for (const sel of ["h2 a span", "h2 span", "h2"]) {
        const el = node.querySelector(sel);
        if (el?.textContent) candidates.push(el.textContent);
      }
      const img = node.querySelector("img.s-image");
      const alt = img?.getAttribute("alt") || "";
      if (alt) candidates.push(alt);
    }
  } else {
    const asinAttrRe = new RegExp(`data-asin=["']${escapeRegExp(targetAsin)}["']`, "gi");
    let match;
    while ((match = asinAttrRe.exec(html)) !== null) {
      const start = match.index;
      const tail = html.slice(start + match[0].length, start + 10000);
      const nextCardIdx = tail.search(/data-asin=["']/i);
      const block = nextCardIdx >= 0 ? tail.slice(0, nextCardIdx) : tail;

      const h2Re = /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi;
      let h2Match;
      while ((h2Match = h2Re.exec(block)) !== null) {
        candidates.push(cleanHtmlText(h2Match[1]));
      }

      const imgAltMatch =
        block.match(/<img[^>]+class=["'][^"']*s-image[^"']*["'][^>]+alt=["']([^"']+)["']/i) ||
        block.match(/<img[^>]+alt=["']([^"']+)["'][^>]+class=["'][^"']*s-image[^"']*["']/i);
      if (imgAltMatch) {
        candidates.push(cleanHtmlText(imgAltMatch[1]));
      }
    }
  }

  const title = pickBestTitleCandidate(candidates);
  return { title, authors: [], blocked: false };
}

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function isWafBlockedResponse(res) {
  if (!res) return false;
  if (res.status === 202) return true;
  const wafAction = res.headers?.get?.("x-amzn-waf-action");
  if (typeof wafAction === "string") {
    const lower = wafAction.toLowerCase();
    if (lower.includes("challenge") || lower.includes("captcha")) {
      return true;
    }
  }
  return false;
}

const REQUEST_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ja,ja-JP;q=0.9",
};

/**
 * 日本語タイトル補完が必要な書籍を対象に Amazon.co.jp 商品ページ・検索ページから日本語メタデータを取得する。
 * @param {Array<{ asin: string, title?: string }>} books
 * @param {object} [options]
 * @returns {Promise<{ resolvedBooks: Array<object>, attempted: number, resolvedCount: number, failedCount: number, blocked: boolean, aborted: boolean, reasons: Record<string, number>, failures: Array<object> }>}
 */
export async function resolveJapaneseMetadataFromAmazon(
  books,
  {
    fetchImpl = globalThis.fetch,
    delayMs = 800,
    retryDelayMs = 2500,
    maxCount = Infinity,
    useSearchFallback = true,
    onProgress = null,
    signal = null,
  } = {}
) {
  const limit = Number.isFinite(maxCount) && maxCount >= 0 ? maxCount : Infinity;
  const targets = (books || []).filter(needsJapaneseTitleResolution).slice(0, limit);
  const resolvedBooks = [];
  const reasons = {
    notFound: 0,
    stillRomanized: 0,
    ageGated: 0,
    parseFailed: 0,
    networkError: 0,
    blocked: 0,
  };
  const failures = [];

  let attempted = 0;
  let failedCount = 0;
  let blocked = false;
  let aborted = Boolean(signal?.aborted);

  if (targets.length === 0 || typeof fetchImpl !== "function") {
    return {
      resolvedBooks,
      attempted,
      resolvedCount: 0,
      failedCount,
      blocked,
      aborted,
      reasons,
      failures,
    };
  }

  async function fetchWithRetry(url) {
    let res = await fetchImpl(url, {
      credentials: "include",
      signal,
      headers: REQUEST_HEADERS,
    });

    if ((res.status === 429 || res.status === 503) && !signal?.aborted) {
      await sleepAbortable(retryDelayMs, signal);
      if (signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      res = await fetchImpl(url, {
        credentials: "include",
        signal,
        headers: REQUEST_HEADERS,
      });
    }

    return res;
  }

  function nextJitterDelay() {
    if (delayMs <= 0) return 0;
    return delayMs + Math.floor(Math.random() * Math.min(300, delayMs));
  }

  for (let i = 0; i < targets.length; i += 1) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }

    const book = targets[i];
    const currentRank =
      book?.romanizedTitle && !hasJapaneseChars(book?.title)
        ? 1
        : titleQualityRank(book.title, book.asin);
    onProgress?.({
      current: i + 1,
      total: targets.length,
      asin: book.asin,
      title: book.title,
    });

    attempted += 1;

    let dpStatus = null;
    let dpAgeGated = false;
    let extractedTitle = null;
    let hadNetworkError = false;
    let resolved = false;

    try {
      const dpUrl = `https://www.amazon.co.jp/dp/${encodeURIComponent(book.asin)}?language=ja_JP`;
      const res = await fetchWithRetry(dpUrl);
      dpStatus = res.status;

      if (isWafBlockedResponse(res) || res.status === 429 || res.status === 503) {
        blocked = true;
        reasons.blocked += 1;
        break;
      }

      if (res.ok) {
        const html = await res.text();
        const parsed = parseAmazonJpProductPage(html);
        if (parsed.blocked) {
          blocked = true;
          reasons.blocked += 1;
          break;
        }
        dpAgeGated = parsed.ageGated;
        if (parsed.title) {
          extractedTitle = parsed.title;
        }
        if (parsed.title && titleQualityRank(parsed.title, book.asin) > currentRank) {
          resolvedBooks.push({
            asin: book.asin,
            title: stripJapaneseEditionSuffix(parsed.title),
            ...(parsed.authors.length > 0 ? { authors: parsed.authors } : {}),
          });
          resolved = true;
        }
      }
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") {
        aborted = true;
        break;
      }
      hadNetworkError = true;
    }

    if (!resolved && useSearchFallback && !blocked && !signal?.aborted) {
      await sleepAbortable(nextJitterDelay(), signal);
      if (signal?.aborted) {
        aborted = true;
        break;
      }

      try {
        const searchUrl = `https://www.amazon.co.jp/s?k=${encodeURIComponent(book.asin)}&language=ja_JP`;
        const searchRes = await fetchWithRetry(searchUrl);

        if (
          isWafBlockedResponse(searchRes) ||
          searchRes.status === 429 ||
          searchRes.status === 503
        ) {
          blocked = true;
          reasons.blocked += 1;
          break;
        }

        if (searchRes.ok) {
          const searchHtml = await searchRes.text();
          const searchParsed = parseAmazonJpSearchPage(searchHtml, book.asin);
          if (searchParsed.blocked) {
            blocked = true;
            reasons.blocked += 1;
            break;
          }
          if (searchParsed.title && !extractedTitle) {
            extractedTitle = searchParsed.title;
          }
          if (
            searchParsed.title &&
            titleQualityRank(searchParsed.title, book.asin) > currentRank
          ) {
            resolvedBooks.push({
              asin: book.asin,
              title: stripJapaneseEditionSuffix(searchParsed.title),
            });
            resolved = true;
          }
        }
      } catch (err) {
        if (signal?.aborted || err?.name === "AbortError") {
          aborted = true;
          break;
        }
      }
    }

    if (!resolved && !blocked && !aborted) {
      let reason = "parseFailed";
      if (dpStatus === 404 || dpStatus === 410) {
        reason = "notFound";
      } else if (dpAgeGated) {
        reason = "ageGated";
      } else if (extractedTitle) {
        reason = "stillRomanized";
      } else if (hadNetworkError || (dpStatus !== null && dpStatus >= 400)) {
        reason = "networkError";
      }
      failedCount += 1;
      reasons[reason] += 1;
      failures.push({
        asin: book.asin,
        reason,
        status: dpStatus,
        extractedTitle,
      });
    }

    if (i < targets.length - 1 && !signal?.aborted) {
      await sleepAbortable(nextJitterDelay(), signal);
    }
  }

  if (signal?.aborted) {
    aborted = true;
  }

  return {
    resolvedBooks,
    attempted,
    resolvedCount: resolvedBooks.length,
    failedCount,
    blocked,
    aborted,
    reasons,
    failures,
  };
}
