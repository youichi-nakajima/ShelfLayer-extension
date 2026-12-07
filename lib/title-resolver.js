/**
 * ローマ字表記（Japanese Edition）や ASIN フォールバックの書籍タイトルを判定し、
 * 日本語タイトル優先のマージや Amazon.co.jp 商品ページからの自動補完を行うユーティリティ。
 */

const JAPANESE_CHAR_RE =
  /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const ASIN_RE = /^(?:B0[0-9A-Z]{8}|[0-9]{9}[0-9X])$/i;
const ROMANIZED_JP_EDITION_RE = /[\(\[（【]\s*Japanese\s+Edition\s*[\)\]）】]\s*$/i;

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
  "page not found",
  "ページが見つかりません",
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
  return ROMANIZED_JP_EDITION_RE.test(trimmed);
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

function cleanDocumentTitle(rawTitle) {
  let cleaned = cleanHtmlText(rawTitle);
  cleaned = cleaned.replace(/^Amazon\.co\.jp\s*[:：\-|]\s*/i, "");
  cleaned = cleaned.replace(/\s*(?:eBook|Kindle版)\s*[:：].*$/i, "");
  cleaned = cleaned.replace(/\s*[:：]\s*Kindleストア\s*$/i, "");
  cleaned = cleaned.replace(/\s*\|\s*本\s*\|\s*通販\s*\|\s*Amazon\s*$/i, "");
  cleaned = cleaned.replace(/\s*[-|]\s*Amazon\.co\.jp\s*$/i, "");
  return cleaned.trim();
}

function isBotOrCaptchaPage(html) {
  return (
    /\/errors\/validateCaptcha/i.test(html) ||
    /Robot Check/i.test(html) ||
    /Type the characters you see/i.test(html) ||
    /Amazon CAPTCHA/i.test(html) ||
    html.includes("申し訳ありませんが、ロボットでないことを確認する必要があります")
  );
}

function extractProductTitle(html) {
  const productTitleMatch = html.match(
    /<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (productTitleMatch) {
    const t = cleanHtmlText(productTitleMatch[1]);
    if (t) return t;
  }

  const ebooksTitleMatch = html.match(
    /<span[^>]*id=["']ebooksProductTitle["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (ebooksTitleMatch) {
    const t = cleanHtmlText(ebooksTitleMatch[1]);
    if (t) return t;
  }

  const ogTitleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  if (ogTitleMatch) {
    const t = cleanDocumentTitle(ogTitleMatch[1]);
    if (t) return t;
  }

  const docTitleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (docTitleMatch) {
    const t = cleanDocumentTitle(docTitleMatch[1]);
    if (t) return t;
  }

  return null;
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

/**
 * Amazon.co.jp の商品ページ HTML からタイトル・著者名・CAPTCHA ブロック有無を抽出する。
 * @param {string} html
 * @returns {{ title: string | null, authors: string[], blocked: boolean }}
 */
export function parseAmazonJpProductPage(html) {
  if (typeof html !== "string" || !html) {
    return { title: null, authors: [], blocked: false };
  }

  if (isBotOrCaptchaPage(html)) {
    return { title: null, authors: [], blocked: true };
  }

  let title = extractProductTitle(html);
  if (title && INVALID_PRODUCT_TITLES.has(title.toLowerCase())) {
    title = null;
  }

  const authors = extractAuthorsFromProductHtml(html);
  return { title: title || null, authors, blocked: false };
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

/**
 * 日本語タイトル補完が必要な書籍を対象に Amazon.co.jp 商品ページから日本語メタデータを取得する。
 * @param {Array<{ asin: string, title?: string }>} books
 * @param {object} [options]
 * @returns {Promise<{ resolvedBooks: Array<object>, attempted: number, resolvedCount: number, failedCount: number, blocked: boolean, aborted: boolean }>}
 */
export async function resolveJapaneseMetadataFromAmazon(
  books,
  {
    fetchImpl = globalThis.fetch,
    delayMs = 600,
    maxCount = 50,
    onProgress = null,
    signal = null,
  } = {}
) {
  const targets = (books || []).filter(needsJapaneseTitleResolution).slice(0, maxCount);
  const resolvedBooks = [];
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
    };
  }

  for (let i = 0; i < targets.length; i += 1) {
    if (signal?.aborted) {
      aborted = true;
      break;
    }

    const book = targets[i];
    onProgress?.({
      current: i + 1,
      total: targets.length,
      asin: book.asin,
      title: book.title,
    });

    attempted += 1;

    try {
      const url = `https://www.amazon.co.jp/dp/${encodeURIComponent(book.asin)}`;
      const res = await fetchImpl(url, { credentials: "include", signal });

      if (res.status === 429 || res.status === 503) {
        blocked = true;
        break;
      }

      if (!res.ok) {
        failedCount += 1;
      } else {
        const html = await res.text();
        const parsed = parseAmazonJpProductPage(html);
        if (parsed.blocked) {
          blocked = true;
          break;
        }
        if (
          parsed.title &&
          titleQualityRank(parsed.title, book.asin) > titleQualityRank(book.title, book.asin)
        ) {
          resolvedBooks.push({
            asin: book.asin,
            title: parsed.title,
            ...(parsed.authors.length > 0 ? { authors: parsed.authors } : {}),
          });
        } else {
          failedCount += 1;
        }
      }
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") {
        aborted = true;
        break;
      }
      failedCount += 1;
    }

    if (i < targets.length - 1 && !signal?.aborted) {
      await sleepAbortable(delayMs, signal);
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
  };
}
