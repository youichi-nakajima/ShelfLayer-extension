/**
 * Kindle Cloud Reader (Web) 向けリンク生成・位置No.抽出ユーティリティ。
 */

/**
 * ハイライトの位置表記（例: "位置: 18", "位置No. 1,104", "Location 318"）から数値文字列を抽出する。
 * ページ表記（"ページ 15", "Page 15"）は位置No.ではないため null を返す。
 * @param {string | number | null | undefined} locationText
 * @returns {string | null}
 */
export function extractKindleLocationNumber(locationText) {
  if (locationText === null || locationText === undefined) return null;
  const normalized = String(locationText).normalize("NFKC").trim();
  if (!normalized) return null;

  const labeledMatch = normalized.match(/(?:位置(?:\s*No\.?)?|Location)\s*[:：]?\s*([0-9][0-9,]*)/i);
  if (labeledMatch) {
    const digits = labeledMatch[1].replace(/,/g, "");
    return digits || null;
  }

  if (/^[0-9][0-9,]*$/.test(normalized)) {
    return normalized.replace(/,/g, "");
  }

  return null;
}

/**
 * Kindle Cloud Reader (Web) で書籍を開く URL を返す。
 * @param {string} asin
 * @returns {string}
 */
export function buildKindleReaderUrl(asin) {
  return `https://read.amazon.co.jp/?asin=${encodeURIComponent(asin)}`;
}
