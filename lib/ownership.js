/**
 * 書籍の取得形態（購入済み / Prime Reading / Kindle+ / 返却済み）の正規化・判定ヘルパー。
 */

export const BORROWED_ORIGIN_TYPES = ["KINDLE_UNLIMITED", "PRIME"];

export const OWNERSHIP_FILTER_VALUES = [
  "all",
  "purchase",
  "prime",
  "kindle_unlimited",
  "returned",
];

export const OWNERSHIP_LABELS = {
  purchase: "購入済み",
  prime: "Prime",
  kindle_unlimited: "Kindle+",
  returned: "返却済み",
};

/**
 * Kindle API の `originType` を大文字トリム文字列に正規化する。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeOriginType(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toUpperCase();
  return trimmed || null;
}

/**
 * 書籍の所有形態カテゴリを返す。
 * 返却済みフラグが立っている場合は `returned` を最優先で返す。
 * @param {{ originType?: string | null, returned?: boolean, sources?: { library?: boolean } } | null | undefined} book
 * @returns {"returned" | "kindle_unlimited" | "prime" | "purchase" | null}
 */
export function getBookOwnershipCategory(book) {
  if (!book || typeof book !== "object") return null;
  if (book.returned === true) return "returned";

  const origin = normalizeOriginType(book.originType);
  if (origin === "KINDLE_UNLIMITED") return "kindle_unlimited";
  if (origin === "PRIME") return "prime";
  if (origin === "PURCHASE" || (!origin && Boolean(book.sources?.library))) {
    return "purchase";
  }
  return null;
}
