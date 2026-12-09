/**
 * 書籍ごとの手動読書状態（積読 / 読書中 / 読了）と星5評価（★1〜5）の正規化・遷移ヘルパー。
 */

export const READING_STATUSES = ["unread", "reading", "finished", "paused"];

export const READING_STATUS_LABELS = {
  unread: "積読",
  reading: "読書中",
  finished: "読了",
  paused: "読み止し",
};

/**
 * 読書状態文字列を `"unread" | "reading" | "finished" | "paused" | null` に正規化する。
 * @param {unknown} value
 * @returns {"unread" | "reading" | "finished" | "paused" | null}
 */
export function normalizeReadingStatus(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return READING_STATUSES.includes(trimmed) ? trimmed : null;
}

/**
 * クリック時の次の読書状態を循環して返す（未設定 → 積読 → 読書中 → 読了 → 読み止し → 未設定）。
 * @param {unknown} current
 * @returns {"unread" | "reading" | "finished" | "paused" | null}
 */
export function getNextReadingStatus(current) {
  const norm = normalizeReadingStatus(current);
  if (norm === null) return "unread";
  if (norm === "unread") return "reading";
  if (norm === "reading") return "finished";
  if (norm === "finished") return "paused";
  return null;
}

/**
 * 星評価を 1〜5 の整数に正規化する。範囲外や未設定は null を返す。
 * @param {unknown} value
 * @returns {number | null}
 */
export function normalizeRating(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 5) {
    return null;
  }
  return num;
}
