/**
 * 漢数字（大字含む）・ローマ数字・春夏秋冬・上中下の巻数解析および
 * 日本語自然順ソート用ユーティリティ。
 */

export const KANJI_NUMERAL_CLASS = "〇零一二三四五六七八九十百千壱弐参拾";

const KANJI_ONLY_RE = new RegExp(`^[${KANJI_NUMERAL_CLASS}]+$`);
const KANJI_UNIT_RE = /[十拾百千]/;

const KANJI_DIGITS = new Map([
  ["〇", 0],
  ["零", 0],
  ["一", 1],
  ["壱", 1],
  ["二", 2],
  ["弐", 2],
  ["三", 3],
  ["参", 3],
  ["四", 4],
  ["五", 5],
  ["六", 6],
  ["七", 7],
  ["八", 8],
  ["九", 9],
]);

const KANJI_UNITS = new Map([
  ["十", 10],
  ["拾", 10],
  ["百", 100],
  ["千", 1000],
]);

const SEASON_VOLUME_MAP = new Map([
  ["春", 1],
  ["夏", 2],
  ["秋", 3],
  ["冬", 4],
]);

const KO_TSU_CHU_GE_MAP = new Map([
  ["上", 1],
  ["中", 2],
  ["下", 3],
]);

const ZEN_GO_MAP = new Map([
  ["前編", 1],
  ["後編", 2],
]);

const ROMAN_VALUES = new Map([
  ["I", 1],
  ["V", 5],
  ["X", 10],
  ["L", 50],
]);

const ROMAN_WITH_L_RE = /^(?:L?X{0,3})(?:IX|IV|V?I{0,3})$/;
const ROMAN_NO_L_RE = /^(?:X{0,3})(?:IX|IV|V?I{0,3})$/;

function isFourDigitYear(num, raw) {
  return num >= 1900 && num <= 2099 && String(raw).length === 4;
}

/**
 * 漢数字（大字 `壱/弐/参/拾` や位取り表記 `一〇/二〇二五` を含む）を数値へ変換する。
 * 不正な組み合わせ（`十十`, `十百`, `一二十` 等）は `null` を返す。
 * @param {string} raw
 * @returns {number | null}
 */
export function parseKanjiNumber(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !KANJI_ONLY_RE.test(trimmed)) return null;

  if (!KANJI_UNIT_RE.test(trimmed)) {
    let val = 0;
    for (const ch of trimmed) {
      const d = KANJI_DIGITS.get(ch);
      if (d === undefined) return null;
      val = val * 10 + d;
    }
    return val;
  }

  let total = 0;
  let lastUnit = Infinity;
  let pendingDigit = null;

  for (const ch of trimmed) {
    if (KANJI_DIGITS.has(ch)) {
      if (pendingDigit !== null) return null;
      pendingDigit = KANJI_DIGITS.get(ch);
      continue;
    }
    const unit = KANJI_UNITS.get(ch);
    if (!unit || unit >= lastUnit) return null;
    lastUnit = unit;
    const coeff = pendingDigit === null ? 1 : pendingDigit;
    if (coeff === 0) return null;
    total += coeff * unit;
    pendingDigit = null;
  }

  if (pendingDigit !== null) {
    total += pendingDigit;
  }

  return total;
}

/**
 * ローマ数字（Unicode 合成文字 `Ⅰ〜Ⅻ` も NFKC 正規化で対応）を数値へ変換する。
 * @param {string} raw
 * @param {{ strictUppercase?: boolean, allowL?: boolean }} [options]
 * @returns {number | null}
 */
export function parseRomanNumeral(raw, { strictUppercase = false, allowL = true } = {}) {
  if (typeof raw !== "string") return null;
  const normalized = raw.normalize("NFKC").trim();
  if (!normalized) return null;
  if (strictUppercase && /[a-z]/.test(normalized)) return null;

  const upper = normalized.toUpperCase();
  const pattern = allowL ? ROMAN_WITH_L_RE : ROMAN_NO_L_RE;
  if (!pattern.test(upper)) return null;

  let total = 0;
  for (let i = 0; i < upper.length; i += 1) {
    const curr = ROMAN_VALUES.get(upper[i]);
    const next = ROMAN_VALUES.get(upper[i + 1]) || 0;
    if (!curr) return null;
    if (curr < next) {
      total -= curr;
    } else {
      total += curr;
    }
  }
  return total > 0 ? total : null;
}

/**
 * 四季表記（`春/夏/秋/冬` + `の巻/巻/編/の章/号`）を `{ volume, label }` へ変換する。
 * @param {string} raw
 * @returns {{ volume: number, label: string } | null}
 */
export function parseSeasonVolume(raw) {
  if (typeof raw !== "string") return null;
  const normalized = raw.normalize("NFKC").trim();
  if (!normalized) return null;
  const m = normalized.match(/^(春|夏|秋|冬)(?:の巻|巻|編|の章|号)?$/);
  if (!m) return null;
  const volume = SEASON_VOLUME_MAP.get(m[1]);
  return volume ? { volume, label: normalized } : null;
}

function padNum(n) {
  return String(n).padStart(5, "0");
}

const RE_DAI_KANJI_KAN = new RegExp(`第\\s*([${KANJI_NUMERAL_CLASS}]+)\\s*巻`, "g");
const RE_DAI_ROMAN_KAN = /第\s*([IVX]+)\s*巻/g;
const RE_SONO_NUM = new RegExp(`(?:其の|其ノ|その)\\s*([${KANJI_NUMERAL_CLASS}]+|\\d+)`, "g");
const RE_VOL_ROMAN = /vol\.?\s*([IVX]+)(?=[)\]】\s\-:：/・]|$)/gi;
const RE_KANJI_WITH_SUFFIX = new RegExp(`([${KANJI_NUMERAL_CLASS}]+)(?=[巻章部話集編])`, "g");
const RE_DELIMITED_KANJI = new RegExp(
  `(^|[(\\[【\\s\\-:：/・])([${KANJI_NUMERAL_CLASS}]+)(?=[)\\]】\\s\\-:：/・]|$)`,
  "g"
);
const RE_DELIMITED_SEASON =
  /(^|[(\[【\s\-:：/・])(春|夏|秋|冬)(?:の巻|巻|編|の章|号)?(?=[)\]】\s\-:：/・]|$)/g;
const RE_SUFFIX_SEASON = /(春|夏|秋|冬)(?:の巻|巻|編|の章|号)/g;
const RE_DELIMITED_JOGE = /(^|[(\[【\s\-:：/・])(上|中|下)巻?(?=[)\]】\s\-:：/・]|$)/g;
const RE_ZEN_GO = /(前編|後編)/g;
const RE_PAREN_ROMAN = /([(\[【])\s*([IVX]+)\s*([)\]】])/g;
const RE_DELIMITED_ROMAN = /([\s\-:：/・])([IVX]+)(?=([)\]】\-:：/・\s])|$)/g;

/**
 * 比較用の自然順ソートキー文字列を生成する。
 * 通常の日本語語彙（青春・真夏・唯一・二〇二五 等）や英文先頭の `I ` は誤変換しない。
 * @param {string} str
 * @returns {string}
 */
export function buildNaturalSortKey(str) {
  let key = String(str ?? "").normalize("NFKC");
  if (!key) return "";

  // 1. 第(漢数字)巻
  key = key.replace(RE_DAI_KANJI_KAN, (full, k) => {
    const n = parseKanjiNumber(k);
    return n !== null && n > 0 ? `第${padNum(n)}巻` : full;
  });

  // 2. 第(大文字ローマ数字)巻
  key = key.replace(RE_DAI_ROMAN_KAN, (full, r) => {
    const n = parseRomanNumeral(r, { strictUppercase: true, allowL: false });
    return n !== null ? `第${padNum(n)}巻` : full;
  });

  // 3. 其の一 / 其ノ二 / その3
  key = key.replace(RE_SONO_NUM, (full, raw) => {
    const n = /^\d+$/.test(raw) ? Number(raw) : parseKanjiNumber(raw);
    return n !== null && Number.isFinite(n) && n > 0 ? `其の${padNum(n)}` : full;
  });

  // 4. Vol.(大文字ローマ数字)
  key = key.replace(RE_VOL_ROMAN, (full, r) => {
    const n = parseRomanNumeral(r, { strictUppercase: true, allowL: false });
    return n !== null ? `vol.${padNum(n)}` : full;
  });

  // 5. 漢数字 + 巻/章/部/話/集/編
  key = key.replace(RE_KANJI_WITH_SUFFIX, (full, k) => {
    const n = parseKanjiNumber(k);
    return n !== null && n > 0 && !isFourDigitYear(n, k) ? padNum(n) : full;
  });

  // 6. 区切りに囲まれた漢数字（単独語の中は除外）
  key = key.replace(RE_DELIMITED_KANJI, (full, pre, k) => {
    const n = parseKanjiNumber(k);
    return n !== null && n >= 0 && !isFourDigitYear(n, k) ? `${pre}${padNum(n)}` : full;
  });

  // 7. 区切りに囲まれた季節（春/夏/秋/冬 + 接尾辞任意）
  key = key.replace(RE_DELIMITED_SEASON, (full, pre, s) => {
    const n = SEASON_VOLUME_MAP.get(s);
    return n ? `${pre}${padNum(n)}` : full;
  });

  // 8. 接尾辞付き季節（春の巻, 夏編 等）
  key = key.replace(RE_SUFFIX_SEASON, (full, s) => {
    const n = SEASON_VOLUME_MAP.get(s);
    return n ? padNum(n) : full;
  });

  // 9. 上中下 / 前編後編
  key = key.replace(RE_DELIMITED_JOGE, (full, pre, w) => {
    const n = KO_TSU_CHU_GE_MAP.get(w);
    return n ? `${pre}${padNum(n)}` : full;
  });
  key = key.replace(RE_ZEN_GO, (full, w) => {
    const n = ZEN_GO_MAP.get(w);
    return n ? padNum(n) : full;
  });

  // 10. 括弧内の大文字ローマ数字
  key = key.replace(RE_PAREN_ROMAN, (full, open, r, close) => {
    const n = parseRomanNumeral(r, { strictUppercase: true, allowL: false });
    return n !== null ? `${open}${padNum(n)}${close}` : full;
  });

  // 11. 区切り文字に続く大文字ローマ数字（英文の "I am" 等の単独 "I " は除外）
  key = key.replace(RE_DELIMITED_ROMAN, (full, pre, r, follow, offset, source) => {
    const n = parseRomanNumeral(r, { strictUppercase: true, allowL: false });
    if (n === null) return full;
    if (r.length === 1 && follow && /\s/.test(follow)) {
      const afterPos = offset + pre.length + r.length + 1;
      const nextWordChar = source[afterPos] || "";
      if (!nextWordChar || /^[a-z]/.test(nextWordChar)) {
        return full;
      }
    }
    return `${pre}${padNum(n)}`;
  });

  return key;
}

/**
 * 算用数字・漢数字（大字含む）・ローマ数字・四季・上中下を考慮した日本語自然順比較関数。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareJapaneseNatural(a, b) {
  const strA = String(a ?? "");
  const strB = String(b ?? "");
  const keyA = buildNaturalSortKey(strA);
  const keyB = buildNaturalSortKey(strB);
  return keyA.localeCompare(keyB, "ja", { numeric: true }) || strA.localeCompare(strB, "ja", { numeric: true });
}
