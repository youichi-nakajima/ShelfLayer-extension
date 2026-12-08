/**
 * 日本語 Kindle タイトル向けのシリーズ抽出・グルーピングユーティリティ。
 */
import { normalizeHierarchyPath, splitHierarchyPath } from "./hierarchy.js";

/**
 * 全角英数・括弧・スペースなどを半角に統一し、余分な空白を整理する。
 * @param {string} str
 * @returns {string}
 */
export function normalizeText(str) {
  if (typeof str !== "string") return "";
  return str
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212\u30fc\uff0d]/g, (ch) => (ch === "\u30fc" ? ch : "-"))
    .replace(/\s+/g, " ")
    .trim();
}

const VOLUME_INSIDE_PAREN_RE = /^(?:第?\s*\d+(?:\.\d+)?\s*巻?|vol\.?\s*\d+(?:\.\d+)?|[上中下]巻?|前編|後編|完結)$/i;

const TRAILING_NOISE_BRACKET_RE = /\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^【】]*)】)\s*$/;
const LEADING_PROMO_TAG_RE = /^(?:【[^【】]*】\s*)+/;

const VOLUME_LABEL_MAP = new Map([
  ["上", { volume: 1, label: "上" }],
  ["上巻", { volume: 1, label: "上巻" }],
  ["中", { volume: 2, label: "中" }],
  ["中巻", { volume: 2, label: "中巻" }],
  ["下", { volume: 3, label: "下" }],
  ["下巻", { volume: 3, label: "下巻" }],
  ["前編", { volume: 1, label: "前編" }],
  ["後編", { volume: 2, label: "後編" }],
]);

/**
 * 4桁の西暦（1900〜2099）など、巻数ではない数字かどうかを判定する。
 * @param {number} num
 * @param {string} rawNum
 * @returns {boolean}
 */
function isLikelyYearOrNonVolume(num, rawNum) {
  if (!Number.isFinite(num) || num <= 0) return true;
  if (/^(?:19|20)\d{2}$/.test(rawNum)) return true;
  return false;
}

/**
 * タイトル末尾の区切り記号を掃除する。
 * @param {string} str
 * @returns {string}
 */
function cleanSeriesTail(str) {
  return str.replace(/[\s\-:：/・,~〜]+$/g, "").trim();
}

/**
 * Kindle 書籍タイトルからシリーズ名と巻数情報を抽出する。
 * @param {string} rawTitle
 * @returns {{ autoSeries: string, volume: number | null, volumeLabel: string | null }}
 */
export function parseSeriesInfo(rawTitle) {
  let title = normalizeText(rawTitle);
  if (!title) {
    return { autoSeries: "", volume: null, volumeLabel: null };
  }

  // 1. 先頭の販促・仕様タグ 【...】 を除去
  title = title.replace(LEADING_PROMO_TAG_RE, "").trim();

  // 2. 末尾のレーベル・電子版表記などの括弧を繰り返し除去（巻数・上下巻括弧は保持）
  while (true) {
    const match = title.match(TRAILING_NOISE_BRACKET_RE);
    if (!match) break;
    const inner = normalizeText(match[1] ?? match[2] ?? match[3] ?? "");
    if (!inner || VOLUME_INSIDE_PAREN_RE.test(inner)) {
      break;
    }
    title = title.slice(0, match.index).trim();
  }

  const fallbackSeries = cleanSeriesTail(title) || normalizeText(rawTitle);

  // 3. 巻数抽出（優先順）
  // 3a. 第N巻（括弧内またはそのまま）
  let m = title.match(/(?:\(|\[)?第\s*(\d+(?:\.\d+)?)\s*巻(?:\)|\])?(?:\s+.*)?$/);
  if (m && title.indexOf(m[0]) > 0) {
    // 末尾側の第N巻を優先して切り離す
    const tailMatch = title.match(/^(.*?)\s*(?:\(|\[)?第\s*(\d+(?:\.\d+)?)\s*巻(?:\)|\])?\s*$/);
    if (tailMatch && cleanSeriesTail(tailMatch[1])) {
      const vol = Number(tailMatch[2]);
      return {
        autoSeries: cleanSeriesTail(tailMatch[1]),
        volume: vol,
        volumeLabel: `第${tailMatch[2]}巻`,
      };
    }
  }

  // 3b. Vol.N
  m = title.match(/^(.*?)\s*(?:\(|\[)?vol\.?\s*(\d+(?:\.\d+)?)(?:\)|\])?\s*$/i);
  if (m && cleanSeriesTail(m[1])) {
    const vol = Number(m[2]);
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: vol,
      volumeLabel: `Vol.${m[2]}`,
    };
  }

  // 3c. 末尾の (N) / [N]
  m = title.match(/^(.*?)\s*[(\[]\s*(\d+(?:\.\d+)?)\s*[)\]]\s*$/);
  if (m && cleanSeriesTail(m[1]) && !isLikelyYearOrNonVolume(Number(m[2]), m[2])) {
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: Number(m[2]),
      volumeLabel: `${m[2]}巻`,
    };
  }

  // 3d. 末尾の N巻
  m = title.match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*巻\s*$/);
  if (m && cleanSeriesTail(m[1])) {
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: Number(m[2]),
      volumeLabel: `${m[2]}巻`,
    };
  }

  // 3e. 末尾の 上/中/下/上巻/中巻/下巻/前編/後編（括弧付き含む）
  m = title.match(/^(.*?)\s*(?:\(|\[)?(上巻|中巻|下巻|前編|後編|上|中|下)(?:\)|\])?\s*$/);
  if (m && cleanSeriesTail(m[1])) {
    const token = m[2];
    const mapped = VOLUME_LABEL_MAP.get(token);
    if (mapped) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: mapped.volume,
        volumeLabel: mapped.label,
      };
    }
  }

  // 3f. 末尾の区切り文字 + 数字（4桁西暦 19xx / 20xx は誤判定防止のため除外）
  m = title.match(/^(.*?)[\s\-:：/]+(\d+(?:\.\d+)?)\s*$/);
  if (m && cleanSeriesTail(m[1]) && !isLikelyYearOrNonVolume(Number(m[2]), m[2])) {
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: Number(m[2]),
      volumeLabel: `${m[2]}巻`,
    };
  }

  return {
    autoSeries: fallbackSeries,
    volume: null,
    volumeLabel: null,
  };
}

/**
 * 手動入力された巻数文字列を `{ volume, volumeLabel }` にパースする。
 * @param {string | number | null | undefined} rawInput
 * @returns {{ volume: number | null, volumeLabel: string | null }}
 */
export function parseManualVolumeInput(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    return { volume: null, volumeLabel: null };
  }
  const normalized = normalizeText(String(rawInput));
  if (!normalized) {
    return { volume: null, volumeLabel: null };
  }

  // 1. 純粋な数値（例: "1", "2.5", "0"）
  if (/^\d+(?:\.\d+)?$/.test(normalized)) {
    return {
      volume: Number(normalized),
      volumeLabel: `${normalized}巻`,
    };
  }

  // 2. 第N巻 / Vol.N / N巻
  let m = normalized.match(/^第\s*(\d+(?:\.\d+)?)\s*巻$/);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `第${m[1]}巻` };
  }
  m = normalized.match(/^vol\.?\s*(\d+(?:\.\d+)?)$/i);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `Vol.${m[1]}` };
  }
  m = normalized.match(/^(\d+(?:\.\d+)?)\s*巻$/);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `${m[1]}巻` };
  }

  // 3. 上/中/下/前編/後編
  const mapped = VOLUME_LABEL_MAP.get(normalized);
  if (mapped) {
    return { volume: mapped.volume, volumeLabel: mapped.label };
  }

  // 4. その他の任意ラベル（例: "外伝", "番外編"）
  return { volume: null, volumeLabel: normalized };
}

/**
 * ユーザーの手動表示タイトル設定を優先して有効なタイトルを返す。
 * @param {{ title?: string, asin?: string }} book
 * @param {{ customTitle?: string | null } | undefined} userMeta
 * @returns {string}
 */
export function getEffectiveTitle(book, userMeta) {
  if (typeof userMeta?.customTitle === "string" && userMeta.customTitle.trim()) {
    return userMeta.customTitle.trim();
  }
  return book?.title?.trim() || book?.asin?.trim() || "タイトル未設定";
}

/**
 * ユーザーの手動巻数指定を優先して有効な巻数情報を返す。
 * customTitle が設定されている場合は、そのタイトルから解析した巻数も自動判定として利用する。
 * @param {{ volume?: number | null, volumeLabel?: string | null }} book
 * @param {{ customTitle?: string | null, customVolume?: number | null, customVolumeLabel?: string | null } | undefined} userMeta
 * @returns {{ volume: number | null, volumeLabel: string | null, isCustomVolume: boolean }}
 */
export function getEffectiveVolume(book, userMeta) {
  const hasCustomNum =
    typeof userMeta?.customVolume === "number" && Number.isFinite(userMeta.customVolume);
  const customLabel =
    typeof userMeta?.customVolumeLabel === "string" && userMeta.customVolumeLabel.trim()
      ? userMeta.customVolumeLabel.trim()
      : null;

  if (hasCustomNum || customLabel) {
    return {
      volume: hasCustomNum ? userMeta.customVolume : null,
      volumeLabel: customLabel || (hasCustomNum ? `${userMeta.customVolume}巻` : null),
      isCustomVolume: true,
    };
  }

  if (typeof userMeta?.customTitle === "string" && userMeta.customTitle.trim()) {
    const parsedFromCustomTitle = parseSeriesInfo(userMeta.customTitle);
    if (
      (typeof parsedFromCustomTitle.volume === "number" &&
        Number.isFinite(parsedFromCustomTitle.volume)) ||
      parsedFromCustomTitle.volumeLabel
    ) {
      return {
        volume: parsedFromCustomTitle.volume,
        volumeLabel: parsedFromCustomTitle.volumeLabel,
        isCustomVolume: false,
      };
    }
  }

  const autoNum =
    typeof book?.volume === "number" && Number.isFinite(book.volume) ? book.volume : null;
  const autoLabel =
    typeof book?.volumeLabel === "string" && book.volumeLabel.trim()
      ? book.volumeLabel.trim()
      : null;

  return {
    volume: autoNum,
    volumeLabel: autoLabel,
    isCustomVolume: false,
  };
}

export const NO_SERIES_GROUP_KEY = "__no_series__";

/**
 * ユーザーの手動シリーズ設定を優先して有効なシリーズ名を返す。
 * customSeries が空文字 `""` の場合は「シリーズなし」として `""` を返す。
 * customTitle が設定されている場合は、そのタイトルから抽出したシリーズ名を利用する。
 * @param {{ title?: string, autoSeries?: string }} book
 * @param {{ customTitle?: string | null, customSeries?: string | null } | undefined} userMeta
 * @returns {string}
 */
export function getEffectiveSeriesName(book, userMeta) {
  if (typeof userMeta?.customSeries === "string") {
    return normalizeHierarchyPath(userMeta.customSeries);
  }
  if (typeof userMeta?.customTitle === "string" && userMeta.customTitle.trim()) {
    const parsed = parseSeriesInfo(userMeta.customTitle);
    if (parsed.autoSeries) return parsed.autoSeries;
  }
  return book?.autoSeries?.trim() || book?.title?.trim() || "タイトル未設定";
}

/**
 * シリーズグルーピング用の比較キーを生成する。
 * `/` 階層構造を保ったまま各セグメントを正規化し、`a/bc` と `ab/c` の衝突を防ぐ。
 * @param {string} name
 * @returns {string}
 */
export function makeSeriesKey(name) {
  const segments = splitHierarchyPath(name);
  if (segments.length === 0) return "";
  return segments
    .map((seg) => normalizeText(seg).toLowerCase().replace(/\s+/g, ""))
    .filter(Boolean)
    .join("/");
}

/**
 * 書籍配列をシリーズごとにグルーピングし、巻数順にソートする。
 * @param {Array<object>} books
 * @param {Record<string, { customSeries?: string | null, tags?: string[] }>} userMetaMap
 * @param {Record<string, Array<object>>} highlightsByAsin
 * @returns {Array<{ key: string, name: string, books: Array<object>, isSeries: boolean, isNoSeries: boolean, hasCustomSeries: boolean, totalHighlights: number }>}
 */
export function groupBooksBySeries(books, userMetaMap = {}, highlightsByAsin = {}) {
  const groups = new Map();

  for (const book of books) {
    const meta = userMetaMap?.[book.asin];
    const effectiveName = getEffectiveSeriesName(book, meta);
    const isNoSeries = effectiveName === "";
    const key = isNoSeries ? NO_SERIES_GROUP_KEY : makeSeriesKey(effectiveName) || book.asin;
    const isCustom = Boolean(typeof meta?.customSeries === "string" && meta.customSeries.trim());

    if (!groups.has(key)) {
      groups.set(key, {
        key,
        name: effectiveName,
        books: [],
        isNoSeries,
        hasCustomSeries: isCustom,
        totalHighlights: 0,
      });
    }

    const group = groups.get(key);
    group.books.push(book);
    if (isCustom) {
      group.hasCustomSeries = true;
      group.name = effectiveName;
    }
    group.totalHighlights += highlightsByAsin?.[book.asin]?.length ?? 0;
  }

  const result = [];
  for (const group of groups.values()) {
    group.books.sort((a, b) => {
      const aVol = getEffectiveVolume(a, userMetaMap?.[a.asin]).volume;
      const bVol = getEffectiveVolume(b, userMetaMap?.[b.asin]).volume;
      const aHasVol = typeof aVol === "number" && Number.isFinite(aVol);
      const bHasVol = typeof bVol === "number" && Number.isFinite(bVol);
      if (aHasVol && bHasVol && aVol !== bVol) {
        return aVol - bVol;
      }
      if (aHasVol !== bHasVol) {
        return aHasVol ? -1 : 1;
      }
      const aTitle = getEffectiveTitle(a, userMetaMap?.[a.asin]);
      const bTitle = getEffectiveTitle(b, userMetaMap?.[b.asin]);
      return aTitle.localeCompare(bTitle, "ja");
    });

    const segments = splitHierarchyPath(group.name);
    const leafName = segments.length > 0 ? segments[segments.length - 1] : group.name;
    const parentPath = segments.length > 1 ? segments.slice(0, -1).join("/") : "";

    result.push({
      ...group,
      segments,
      leafName,
      parentPath,
      isSeries: !group.isNoSeries && (group.books.length >= 2 || group.hasCustomSeries),
    });
  }

  return result;
}
