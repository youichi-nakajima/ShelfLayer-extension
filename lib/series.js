/**
 * 日本語 Kindle タイトル向けのシリーズ抽出・グルーピングユーティリティ。
 */
import { normalizeHierarchyPath, splitHierarchyPath } from "./hierarchy.js";
import {
  KANJI_NUMERAL_CLASS,
  compareJapaneseNatural,
  parseKanjiNumber,
  parseRomanNumeral,
  parseSeasonVolume,
} from "./natural-sort.js";

export { compareJapaneseNatural, parseKanjiNumber, parseRomanNumeral };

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

const VOLUME_INSIDE_PAREN_RE = new RegExp(
  `^(?:第?\\s*\\d+(?:\\.\\d+)?\\s*巻?|第?\\s*[${KANJI_NUMERAL_CLASS}]+\\s*巻?|(?:其の|其ノ|その)\\s*(?:\\d+|[${KANJI_NUMERAL_CLASS}]+)\\s*巻?|vol\\.?\\s*(?:\\d+(?:\\.\\d+)?|[IVX]+)|[IVX]+|[上中下]巻?|前編|後編|完結|[春夏秋冬](?:の巻|巻|編|の章|号)?)$`,
  "i"
);

const TRAILING_NOISE_BRACKET_RE = /\s*(?:\(([^()]*)\)|\[([^\[\]]*)\]|【([^【】]*)】)\s*$/;
const LEADING_PROMO_TAG_RE = /^(?:【[^【】]*】\s*)+/;

const DAI_KANJI_RE = new RegExp(`^(.*?)\\s*(?:\\(|\\[)?第\\s*([${KANJI_NUMERAL_CLASS}]+)\\s*巻(?:\\)|\\])?\\s*$`);
const DAI_ROMAN_RE = /^(.*?)\s*(?:\(|\[)?第\s*([IVX]+)\s*巻(?:\)|\])?\s*$/;
const SONO_VOL_RE = new RegExp(
  `^(.*?)\\s*(?:\\(|\\[)?((?:其の|其ノ|その)\\s*(?:(\\d+)|([${KANJI_NUMERAL_CLASS}]+))\\s*巻?)(?:\\)|\\])?\\s*$`
);
const VOL_ROMAN_RE = /^(.*?)\s*(?:\(|\[)?vol\.?\s*([IVX]+)(?:\)|\])?\s*$/i;
const PAREN_KANJI_RE = new RegExp(`^(.*?)\\s*[(\\[]\\s*([${KANJI_NUMERAL_CLASS}]+)\\s*[)\\]]\\s*$`);
const PAREN_ROMAN_RE = /^(.*?)\s*[(\[]\s*([IVX]+)\s*[)\]]\s*$/;
const PAREN_SEASON_RE = /^(.*?)\s*[(\[]\s*((?:春|夏|秋|冬)(?:の巻|巻|編|の章|号)?)\s*[)\]]\s*$/;
const KANJI_KAN_RE = new RegExp(`^(.*?)\\s*([${KANJI_NUMERAL_CLASS}]+)\\s*巻\\s*$`);
const EXPLICIT_SEASON_RE = /^(.*?)\s*(?:\(|\[)?((?:春|夏|秋|冬)(?:の巻|巻|編|の章|号))(?:\)|\])?\s*$/;
const DELIMITED_SEASON_RE = /^(.*?)[\s\-:：/・]+(春|夏|秋|冬)\s*$/;
const DELIMITED_KANJI_RE = new RegExp(`^(.*?)[\\s\\-:：/・]+([${KANJI_NUMERAL_CLASS}]+)\\s*$`);
const DELIMITED_ROMAN_RE = /^(.*?)[\s\-:：/・]+([IVX]+)\s*$/;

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
  if (num >= 1900 && num <= 2099 && String(rawNum).length === 4) return true;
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

  // 3a-2. 第(漢数字)巻
  m = title.match(DAI_KANJI_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseKanjiNumber(m[2]);
    if (vol !== null && vol > 0) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: `第${m[2]}巻`,
      };
    }
  }

  // 3a-3. 第(大文字ローマ数字)巻
  m = title.match(DAI_ROMAN_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseRomanNumeral(m[2], { strictUppercase: true, allowL: false });
    if (vol !== null) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: `第${m[2]}巻`,
      };
    }
  }

  // 3a-4. 其の一 / 其ノ二 / その3
  m = title.match(SONO_VOL_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = m[3] ? Number(m[3]) : parseKanjiNumber(m[4]);
    if (vol !== null && Number.isFinite(vol) && vol > 0) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: m[2].replace(/\s+/g, ""),
      };
    }
  }

  // 3b. Vol.N / Vol.III
  m = title.match(/^(.*?)\s*(?:\(|\[)?vol\.?\s*(\d+(?:\.\d+)?)(?:\)|\])?\s*$/i);
  if (m && cleanSeriesTail(m[1])) {
    const vol = Number(m[2]);
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: vol,
      volumeLabel: `Vol.${m[2]}`,
    };
  }

  m = title.match(VOL_ROMAN_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseRomanNumeral(m[2], { strictUppercase: true, allowL: false });
    if (vol !== null) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: `Vol.${m[2]}`,
      };
    }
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

  // 3c-2. 末尾の (漢数字) / [漢数字]
  m = title.match(PAREN_KANJI_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseKanjiNumber(m[2]);
    if (vol !== null && !isLikelyYearOrNonVolume(vol, m[2])) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: m[2],
      };
    }
  }

  // 3c-3. 末尾の (ローマ数字) / [ローマ数字]
  m = title.match(PAREN_ROMAN_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseRomanNumeral(m[2], { strictUppercase: true, allowL: false });
    if (vol !== null) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: m[2],
      };
    }
  }

  // 3c-4. 末尾の (季節) / [季節]
  m = title.match(PAREN_SEASON_RE);
  if (m && cleanSeriesTail(m[1])) {
    const season = parseSeasonVolume(m[2]);
    if (season) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: season.volume,
        volumeLabel: season.label,
      };
    }
  }

  // 3d. 末尾の N巻 / (漢数字)巻
  m = title.match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*巻\s*$/);
  if (m && cleanSeriesTail(m[1])) {
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: Number(m[2]),
      volumeLabel: `${m[2]}巻`,
    };
  }

  m = title.match(KANJI_KAN_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseKanjiNumber(m[2]);
    if (vol !== null && vol > 0 && !isLikelyYearOrNonVolume(vol, m[2])) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: `${m[2]}巻`,
      };
    }
  }

  // 3d-2. 末尾の 季節+接尾辞（春の巻, 夏編 等）
  m = title.match(EXPLICIT_SEASON_RE);
  if (m && cleanSeriesTail(m[1])) {
    const season = parseSeasonVolume(m[2]);
    if (season) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: season.volume,
        volumeLabel: season.label,
      };
    }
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

  // 3e-2. 末尾の区切り文字 + 季節単独（春/夏/秋/冬。青春・真夏などは除外）
  m = title.match(DELIMITED_SEASON_RE);
  if (m && cleanSeriesTail(m[1])) {
    const season = parseSeasonVolume(m[2]);
    if (season) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: season.volume,
        volumeLabel: season.label,
      };
    }
  }

  // 3f. 末尾の区切り文字 + 数字 / 漢数字 / 大文字ローマ数字（4桁西暦は除外）
  m = title.match(/^(.*?)[\s\-:：/]+(\d+(?:\.\d+)?)\s*$/);
  if (m && cleanSeriesTail(m[1]) && !isLikelyYearOrNonVolume(Number(m[2]), m[2])) {
    return {
      autoSeries: cleanSeriesTail(m[1]),
      volume: Number(m[2]),
      volumeLabel: `${m[2]}巻`,
    };
  }

  m = title.match(DELIMITED_KANJI_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseKanjiNumber(m[2]);
    if (vol !== null && !isLikelyYearOrNonVolume(vol, m[2])) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: m[2],
      };
    }
  }

  m = title.match(DELIMITED_ROMAN_RE);
  if (m && cleanSeriesTail(m[1])) {
    const vol = parseRomanNumeral(m[2], { strictUppercase: true, allowL: false });
    if (vol !== null) {
      return {
        autoSeries: cleanSeriesTail(m[1]),
        volume: vol,
        volumeLabel: m[2],
      };
    }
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
  const stripped = normalized.replace(/^[(\[【]\s*(.*?)\s*[)\]】]$/, "$1").trim() || normalized;

  // 1. 純粋な数値（例: "1", "2.5", "0"）
  if (/^\d+(?:\.\d+)?$/.test(stripped)) {
    return {
      volume: Number(stripped),
      volumeLabel: `${stripped}巻`,
    };
  }

  // 2. 第N巻 / Vol.N / N巻
  let m = stripped.match(/^第\s*(\d+(?:\.\d+)?)\s*巻$/);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `第${m[1]}巻` };
  }
  m = stripped.match(/^vol\.?\s*(\d+(?:\.\d+)?)$/i);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `Vol.${m[1]}` };
  }
  m = stripped.match(/^(\d+(?:\.\d+)?)\s*巻$/);
  if (m) {
    return { volume: Number(m[1]), volumeLabel: `${m[1]}巻` };
  }

  // 3. 其の一 / 其ノ二 / その3
  const sonoRe = new RegExp(`^(?:其の|其ノ|その)\\s*(?:(\\d+)|([${KANJI_NUMERAL_CLASS}]+))\\s*(巻)?$`);
  m = stripped.match(sonoRe);
  if (m) {
    const vol = m[1] ? Number(m[1]) : parseKanjiNumber(m[2]);
    if (vol !== null && Number.isFinite(vol) && vol >= 0) {
      return { volume: vol, volumeLabel: stripped.replace(/\s+/g, "") };
    }
  }

  // 4. 第(漢数字)巻 / (漢数字)巻 / 漢数字のみ（大字含む）
  const daiKanjiManualRe = new RegExp(`^第\\s*([${KANJI_NUMERAL_CLASS}]+)\\s*巻$`);
  m = stripped.match(daiKanjiManualRe);
  if (m) {
    const vol = parseKanjiNumber(m[1]);
    if (vol !== null && vol >= 0) {
      return { volume: vol, volumeLabel: `第${m[1]}巻` };
    }
  }
  const kanjiKanManualRe = new RegExp(`^([${KANJI_NUMERAL_CLASS}]+)\\s*巻$`);
  m = stripped.match(kanjiKanManualRe);
  if (m) {
    const vol = parseKanjiNumber(m[1]);
    if (vol !== null && vol >= 0) {
      return { volume: vol, volumeLabel: `${m[1]}巻` };
    }
  }
  const kanjiBare = parseKanjiNumber(stripped);
  if (kanjiBare !== null && kanjiBare >= 0) {
    return { volume: kanjiBare, volumeLabel: stripped };
  }

  // 5. ローマ数字（第III巻, Vol.IV, III, iv）
  m = stripped.match(/^第\s*([IVXLivxl]+)\s*巻$/);
  if (m) {
    const vol = parseRomanNumeral(m[1], { strictUppercase: false, allowL: true });
    if (vol !== null) {
      return { volume: vol, volumeLabel: `第${m[1].toUpperCase()}巻` };
    }
  }
  m = stripped.match(/^vol\.?\s*([IVXLivxl]+)$/i);
  if (m) {
    const vol = parseRomanNumeral(m[1], { strictUppercase: false, allowL: true });
    if (vol !== null) {
      return { volume: vol, volumeLabel: `Vol.${m[1].toUpperCase()}` };
    }
  }
  const romanBare = parseRomanNumeral(stripped, { strictUppercase: false, allowL: true });
  if (romanBare !== null) {
    return { volume: romanBare, volumeLabel: stripped.toUpperCase() };
  }

  // 6. 上/中/下/前編/後編
  const mapped = VOLUME_LABEL_MAP.get(stripped);
  if (mapped) {
    return { volume: mapped.volume, volumeLabel: mapped.label };
  }

  // 7. 四季（春/夏/秋/冬 + 接尾辞任意）
  const season = parseSeasonVolume(stripped);
  if (season) {
    return { volume: season.volume, volumeLabel: season.label };
  }

  // 8. その他の任意ラベル（例: "外伝", "番外編"）
  return { volume: null, volumeLabel: stripped };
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

  if (autoNum === null && typeof book?.title === "string" && book.title.trim()) {
    const parsedFromTitle = parseSeriesInfo(book.title);
    if (
      (typeof parsedFromTitle.volume === "number" && Number.isFinite(parsedFromTitle.volume)) ||
      parsedFromTitle.volumeLabel
    ) {
      return {
        volume: parsedFromTitle.volume,
        volumeLabel: parsedFromTitle.volumeLabel,
        isCustomVolume: false,
      };
    }
  }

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
 * @param {{ title?: string, autoSeries?: string, volume?: number | null }} book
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
  const hasAutoVol = typeof book?.volume === "number" && Number.isFinite(book.volume);
  if (!hasAutoVol && typeof book?.title === "string" && book.title.trim()) {
    const parsed = parseSeriesInfo(book.title);
    if (parsed.volume !== null && parsed.autoSeries) {
      return parsed.autoSeries;
    }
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
      return compareJapaneseNatural(aTitle, bTitle);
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
