import {
  buildAuthorTags,
  matchesHierarchyPrefix,
  normalizeHierarchyPath,
  renameHierarchyPrefix,
} from "./hierarchy.js";
import { getEffectiveSeriesName, parseSeriesInfo } from "./series.js";
import {
  choosePreferredAuthors,
  choosePreferredTitle,
  hasJapaneseChars,
  isRomanizedJapaneseTitle,
  stripJapaneseEditionSuffix,
} from "./title-resolver.js";
import { normalizeRating, normalizeReadingStatus } from "./reading-progress.js";
import { normalizeOriginType } from "./ownership.js";

export const STORAGE_KEYS = {
  BOOKS: "sl_books",
  HIGHLIGHTS: "sl_highlights",
  USER_META: "sl_userMeta",
  SYNC_LOG: "sl_syncLog",
};

const EMPTY_SYNC_LOG = {
  lastNotebookSyncAt: null,
  lastLibrarySyncAt: null,
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeCoverUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? trimmed : "";
  } catch {
    return "";
  }
}

function normalizeHighlightItem(asin, item, idx, fallbackNow) {
  return {
    id: typeof item?.id === "string" && item.id.trim() ? item.id.trim() : `${asin}_${idx}`,
    asin,
    text: typeof item?.text === "string" ? item.text : "",
    note: typeof item?.note === "string" ? item.note : "",
    location: typeof item?.location === "string" ? item.location : "",
    locationNumber:
      typeof item?.locationNumber === "string" && item.locationNumber.trim()
        ? item.locationNumber.trim()
        : null,
    color: typeof item?.color === "string" && item.color ? item.color : "yellow",
    updatedAt:
      typeof item?.updatedAt === "number" && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : fallbackNow,
  };
}

function sanitizeBooksMap(rawBooks, fallbackNow) {
  const sanitized = {};
  for (const [key, raw] of Object.entries(rawBooks)) {
    if (!isPlainObject(raw)) continue;
    const asin =
      (typeof raw.asin === "string" && raw.asin.trim()) ||
      (typeof key === "string" ? key.trim() : "");
    if (!asin) continue;

    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : asin;
    const seriesInfo = parseSeriesInfo(title);
    const sources = {};
    if (isPlainObject(raw.sources)) {
      for (const [srcKey, srcVal] of Object.entries(raw.sources)) {
        if (srcVal === true) {
          sources[srcKey] = true;
        }
      }
    }

    sanitized[asin] = {
      asin,
      title,
      authors: normalizeAuthors(raw.authors),
      coverUrl: sanitizeCoverUrl(raw.coverUrl),
      autoSeries: typeof raw.autoSeries === "string" ? raw.autoSeries : seriesInfo.autoSeries,
      volume:
        typeof raw.volume === "number" && Number.isFinite(raw.volume)
          ? raw.volume
          : seriesInfo.volume,
      volumeLabel:
        typeof raw.volumeLabel === "string" && raw.volumeLabel.trim()
          ? raw.volumeLabel.trim()
          : seriesInfo.volumeLabel,
      lastAnnotatedDate:
        typeof raw.lastAnnotatedDate === "string" && raw.lastAnnotatedDate.trim()
          ? raw.lastAnnotatedDate.trim()
          : null,
      ...(raw.romanizedTitle === true && !hasJapaneseChars(title) ? { romanizedTitle: true } : {}),
      ...(normalizeOriginType(raw.originType)
        ? { originType: normalizeOriginType(raw.originType) }
        : {}),
      ...(raw.returned === true ? { returned: true } : {}),
      sources,
      syncedAt:
        typeof raw.syncedAt === "number" && Number.isFinite(raw.syncedAt)
          ? raw.syncedAt
          : fallbackNow,
    };
  }
  return sanitized;
}

function sanitizeHighlightsMap(rawHighlights, fallbackNow) {
  const sanitized = {};
  for (const [key, items] of Object.entries(rawHighlights)) {
    const asin = typeof key === "string" ? key.trim() : "";
    if (!asin || !Array.isArray(items)) continue;
    sanitized[asin] = items
      .filter(isPlainObject)
      .map((item, idx) => normalizeHighlightItem(asin, item, idx, fallbackNow));
  }
  return sanitized;
}

function sanitizeSyncLog(rawSyncLog) {
  return {
    lastNotebookSyncAt:
      typeof rawSyncLog?.lastNotebookSyncAt === "number" &&
      Number.isFinite(rawSyncLog.lastNotebookSyncAt)
        ? rawSyncLog.lastNotebookSyncAt
        : null,
    lastLibrarySyncAt:
      typeof rawSyncLog?.lastLibrarySyncAt === "number" &&
      Number.isFinite(rawSyncLog.lastLibrarySyncAt)
        ? rawSyncLog.lastLibrarySyncAt
        : null,
  };
}

function getDefaultStorageArea() {
  if (typeof chrome !== "undefined" && chrome?.storage?.local) {
    return chrome.storage.local;
  }
  return null;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const cleaned = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const tag = normalizeHierarchyPath(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    cleaned.push(tag);
  }
  return cleaned;
}

function normalizeUserMetaEntry(entry) {
  const customTitle =
    typeof entry?.customTitle === "string" && entry.customTitle.trim()
      ? entry.customTitle.trim()
      : null;
  const customSeries =
    typeof entry?.customSeries === "string"
      ? normalizeHierarchyPath(entry.customSeries)
      : null;
  const customVolume =
    typeof entry?.customVolume === "number" && Number.isFinite(entry.customVolume)
      ? entry.customVolume
      : null;
  const customVolumeLabel =
    typeof entry?.customVolumeLabel === "string" && entry.customVolumeLabel.trim()
      ? entry.customVolumeLabel.trim()
      : null;
  const memo = typeof entry?.memo === "string" ? entry.memo.trim() : "";
  const readingStatus = normalizeReadingStatus(entry?.readingStatus);
  const rating = normalizeRating(entry?.rating);
  return {
    tags: normalizeTags(entry?.tags),
    customTitle,
    customSeries,
    customVolume,
    customVolumeLabel,
    memo,
    readingStatus,
    rating,
    suppressedAutoTags: normalizeTags(entry?.suppressedAutoTags),
  };
}

function isEmptyUserMeta(entry) {
  return (
    entry.tags.length === 0 &&
    !entry.customTitle &&
    entry.customSeries === null &&
    entry.customVolume === null &&
    !entry.customVolumeLabel &&
    !entry.memo &&
    !entry.readingStatus &&
    entry.rating === null &&
    entry.suppressedAutoTags.length === 0
  );
}

function applyAuthorTagsToMeta(metaMap, booksMap) {
  const nextMeta = { ...metaMap };
  let changed = false;

  for (const [asin, book] of Object.entries(booksMap || {})) {
    const authorTags = buildAuthorTags(book?.authors);
    if (authorTags.length === 0) continue;

    const current = normalizeUserMetaEntry(nextMeta[asin]);
    const suppressedSet = new Set(current.suppressedAutoTags);
    const missing = authorTags.filter(
      (tag) => !suppressedSet.has(tag) && !current.tags.includes(tag)
    );
    if (missing.length === 0) continue;

    current.tags = normalizeTags([...current.tags, ...missing]);
    nextMeta[asin] = current;
    changed = true;
  }

  return { nextMeta, changed };
}

function normalizeAuthors(authors) {
  if (Array.isArray(authors)) {
    return authors.map((a) => String(a || "").trim()).filter(Boolean);
  }
  if (typeof authors === "string" && authors.trim()) {
    return [authors.trim()];
  }
  return [];
}

/**
 * chrome.storage.local 互換インターフェースを受け取るストレージ操作ファクトリ。
 * 単体テストではモックストレージを注入できる。
 * @param {object | null} storageArea
 */
export function createStorage(storageArea = getDefaultStorageArea()) {
  let writeQueue = Promise.resolve();

  function enqueueWrite(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function assertArea() {
    if (!storageArea) {
      throw new Error("chrome.storage.local が利用できません");
    }
    return storageArea;
  }

  async function loadAllState() {
    const area = assertArea();
    const raw = await area.get([
      STORAGE_KEYS.BOOKS,
      STORAGE_KEYS.HIGHLIGHTS,
      STORAGE_KEYS.USER_META,
      STORAGE_KEYS.SYNC_LOG,
    ]);
    return {
      books: isPlainObject(raw[STORAGE_KEYS.BOOKS]) ? raw[STORAGE_KEYS.BOOKS] : {},
      highlights: isPlainObject(raw[STORAGE_KEYS.HIGHLIGHTS]) ? raw[STORAGE_KEYS.HIGHLIGHTS] : {},
      userMeta: isPlainObject(raw[STORAGE_KEYS.USER_META]) ? raw[STORAGE_KEYS.USER_META] : {},
      syncLog: {
        ...EMPTY_SYNC_LOG,
        ...(isPlainObject(raw[STORAGE_KEYS.SYNC_LOG]) ? raw[STORAGE_KEYS.SYNC_LOG] : {}),
      },
    };
  }

  /**
   * 同期で取得した書籍を sl_books へマージする。sl_userMeta には一切触れない。
   * @param {Array<object>} incomingBooks
   * @param {"notebook" | "library" | null} source
   */
  function mergeSyncedBooks(incomingBooks, source) {
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextBooks = { ...state.books };
      const addedAsins = [];
      const now = Date.now();

      for (const raw of incomingBooks || []) {
        const asin = typeof raw?.asin === "string" ? raw.asin.trim() : "";
        if (!asin) continue;

        const isNew = !Object.prototype.hasOwnProperty.call(nextBooks, asin);
        const existing = nextBooks[asin] || {};
        const existingTitleForCompare =
          existing.romanizedTitle && existing.title && !hasJapaneseChars(existing.title)
            ? `${existing.title} (Japanese Edition)`
            : existing.title;
        const preferredRawTitle = choosePreferredTitle(existingTitleForCompare, raw.title, asin);
        const romanizedTitle = isRomanizedJapaneseTitle(preferredRawTitle);
        const title = stripJapaneseEditionSuffix(preferredRawTitle) || asin;
        const incomingAuthors = normalizeAuthors(raw.authors);
        const authors = choosePreferredAuthors(existing.authors, incomingAuthors);
        const coverUrl =
          sanitizeCoverUrl(raw.coverUrl) || sanitizeCoverUrl(existing.coverUrl);
        const lastAnnotatedDate =
          typeof raw.lastAnnotatedDate === "string" && raw.lastAnnotatedDate.trim()
            ? raw.lastAnnotatedDate.trim()
            : existing.lastAnnotatedDate || null;
        const originType =
          normalizeOriginType(raw.originType) || normalizeOriginType(existing.originType);
        const returned = source === "library" ? false : Boolean(existing.returned);

        const seriesInfo = parseSeriesInfo(title);

        nextBooks[asin] = {
          asin,
          title,
          authors,
          coverUrl,
          autoSeries: seriesInfo.autoSeries,
          volume: seriesInfo.volume,
          volumeLabel: seriesInfo.volumeLabel,
          lastAnnotatedDate,
          ...(romanizedTitle ? { romanizedTitle: true } : {}),
          ...(originType ? { originType } : {}),
          ...(returned ? { returned: true } : {}),
          sources: {
            ...(existing.sources || {}),
            ...(source ? { [source]: true } : {}),
          },
          syncedAt:
            !isNew && typeof existing.syncedAt === "number" && Number.isFinite(existing.syncedAt)
              ? existing.syncedAt
              : now,
        };
        if (isNew) {
          addedAsins.push(asin);
        }
      }

      const nextSyncLog = {
        ...state.syncLog,
        ...(source === "notebook" ? { lastNotebookSyncAt: now } : {}),
        ...(source === "library" ? { lastLibrarySyncAt: now } : {}),
      };

      const { nextMeta } = applyAuthorTagsToMeta(state.userMeta, nextBooks);

      await area.set({
        [STORAGE_KEYS.BOOKS]: nextBooks,
        [STORAGE_KEYS.USER_META]: nextMeta,
        [STORAGE_KEYS.SYNC_LOG]: nextSyncLog,
      });

      return { books: nextBooks, userMeta: nextMeta, syncLog: nextSyncLog, addedAsins };
    });
  }

  /**
   * 取得に成功したレンタル系 originType の現在一覧と既存蔵書を突き合わせ、
   * 消えた本を返却済み（returned: true）にし、再登場した本の返却済みフラグを解除する。
   * @param {{ activeAsinsByOrigin?: Record<string, string[]>, checkedOrigins?: string[] }} [params]
   */
  function reconcileBorrowedBooks({ activeAsinsByOrigin = {}, checkedOrigins = [] } = {}) {
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const checkedSet = new Set((checkedOrigins || []).map(normalizeOriginType).filter(Boolean));
      if (checkedSet.size === 0) {
        return { books: state.books, returnedCount: 0, restoredCount: 0 };
      }

      const activeMap = new Map();
      for (const origin of checkedSet) {
        const list = activeAsinsByOrigin?.[origin];
        const set = new Set(
          Array.isArray(list)
            ? list.map((a) => (typeof a === "string" ? a.trim() : "")).filter(Boolean)
            : []
        );
        activeMap.set(origin, set);
      }

      const nextBooks = { ...state.books };
      let returnedCount = 0;
      let restoredCount = 0;
      let changed = false;

      for (const [asin, book] of Object.entries(nextBooks)) {
        if (!isPlainObject(book)) continue;
        const origin = normalizeOriginType(book.originType);
        if (!origin || !checkedSet.has(origin)) continue;

        const activeSet = activeMap.get(origin) || new Set();
        const isActive = activeSet.has(asin);

        if (!isActive && book.returned !== true) {
          nextBooks[asin] = { ...book, returned: true };
          returnedCount += 1;
          changed = true;
        } else if (isActive && book.returned === true) {
          const updated = { ...book };
          delete updated.returned;
          nextBooks[asin] = updated;
          restoredCount += 1;
          changed = true;
        }
      }

      if (changed) {
        await area.set({ [STORAGE_KEYS.BOOKS]: nextBooks });
      }
      return { books: nextBooks, returnedCount, restoredCount };
    });
  }

  /**
   * 複数書籍の読書状態を一括設定する。
   * @param {string[]} asins
   * @param {"unread" | "reading" | "finished" | "paused" | null} readingStatus
   */
  function bulkSetReadingStatus(asins, readingStatus) {
    if (!Array.isArray(asins) || asins.length === 0) return Promise.resolve(null);
    const cleanStatus = normalizeReadingStatus(readingStatus);

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };

      for (const asin of asins) {
        if (!asin) continue;
        const current = normalizeUserMetaEntry(nextMeta[asin]);
        current.readingStatus = cleanStatus;
        if (isEmptyUserMeta(current)) {
          delete nextMeta[asin];
        } else {
          nextMeta[asin] = current;
        }
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  /**
   * 既存の同期済み書籍全体に対して不足している著者タグを補完する。
   */
  function syncAuthorTagsForAllBooks() {
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const { nextMeta, changed } = applyAuthorTagsToMeta(state.userMeta, state.books);
      if (changed) {
        await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      }
      return nextMeta;
    });
  }

  /**
   * 既存の保存済み書籍タイトルから末尾の `(Japanese Edition)` 等を除去し、ローマ字判定フラグを整理する。
   */
  function cleanupStoredBookTitles() {
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextBooks = { ...state.books };
      let changed = false;

      for (const [asin, book] of Object.entries(nextBooks)) {
        if (!book || typeof book !== "object") continue;
        const rawTitle = typeof book?.title === "string" ? book.title : "";
        const cleanedTitle = stripJapaneseEditionSuffix(rawTitle);
        const titleChanged = Boolean(cleanedTitle) && cleanedTitle !== rawTitle;
        const hasJp = hasJapaneseChars(cleanedTitle || rawTitle);
        const shouldMarkRomanized =
          !hasJp && (isRomanizedJapaneseTitle(rawTitle) || Boolean(book?.romanizedTitle));
        const flagChanged = Boolean(book?.romanizedTitle) !== shouldMarkRomanized;

        if (!titleChanged && !flagChanged) continue;

        const updated = { ...book };
        if (titleChanged) {
          const seriesInfo = parseSeriesInfo(cleanedTitle);
          updated.title = cleanedTitle;
          updated.autoSeries = seriesInfo.autoSeries;
          updated.volume = seriesInfo.volume;
          updated.volumeLabel = seriesInfo.volumeLabel;
        }
        if (shouldMarkRomanized) {
          updated.romanizedTitle = true;
        } else {
          delete updated.romanizedTitle;
        }
        nextBooks[asin] = updated;
        changed = true;
      }

      if (changed) {
        await area.set({ [STORAGE_KEYS.BOOKS]: nextBooks });
      }
      return nextBooks;
    });
  }

  /**
   * 書籍単位でハイライト配列を sl_highlights に保存する。
   * @param {Record<string, Array<object>>} highlightsByAsin
   */
  function mergeSyncedHighlights(highlightsByAsin) {
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextHighlights = { ...state.highlights };
      const now = Date.now();

      for (const [asin, items] of Object.entries(highlightsByAsin || {})) {
        if (!asin || !Array.isArray(items)) continue;
        nextHighlights[asin] = items
          .filter(isPlainObject)
          .map((item, idx) => normalizeHighlightItem(asin, item, idx, now));
      }

      await area.set({ [STORAGE_KEYS.HIGHLIGHTS]: nextHighlights });
      return nextHighlights;
    });
  }

  function updateBookMeta(asin, partialMeta) {
    if (!asin) return Promise.resolve(null);
    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const current = normalizeUserMetaEntry(state.userMeta[asin]);
      const updated = normalizeUserMetaEntry({
        ...current,
        ...partialMeta,
      });

      if (Array.isArray(partialMeta?.tags)) {
        const addedBack = new Set(updated.tags);
        updated.suppressedAutoTags = updated.suppressedAutoTags.filter(
          (tag) => !addedBack.has(tag)
        );
      }

      const nextMeta = { ...state.userMeta };
      if (isEmptyUserMeta(updated)) {
        delete nextMeta[asin];
      } else {
        nextMeta[asin] = updated;
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  function bulkAddTag(asins, tag) {
    const cleanTag = typeof tag === "string" ? normalizeHierarchyPath(tag) : "";
    if (!cleanTag || !Array.isArray(asins) || asins.length === 0) return Promise.resolve(null);

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };

      for (const asin of asins) {
        if (!asin) continue;
        const current = normalizeUserMetaEntry(nextMeta[asin]);
        current.tags = normalizeTags([...current.tags, cleanTag]);
        current.suppressedAutoTags = current.suppressedAutoTags.filter((t) => t !== cleanTag);
        nextMeta[asin] = current;
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  function bulkRemoveTag(asins, tag) {
    const cleanTag = typeof tag === "string" ? normalizeHierarchyPath(tag) : "";
    if (!cleanTag || !Array.isArray(asins) || asins.length === 0) return Promise.resolve(null);

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };

      for (const asin of asins) {
        if (!asin || !nextMeta[asin]) continue;
        const current = normalizeUserMetaEntry(nextMeta[asin]);
        current.tags = current.tags.filter((t) => t !== cleanTag);
        if (isEmptyUserMeta(current)) {
          delete nextMeta[asin];
        } else {
          nextMeta[asin] = current;
        }
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  function bulkSetCustomSeries(asins, seriesName) {
    if (!Array.isArray(asins) || asins.length === 0) return Promise.resolve(null);
    const cleanSeries =
      typeof seriesName === "string" ? normalizeHierarchyPath(seriesName) : null;

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };

      for (const asin of asins) {
        if (!asin) continue;
        const current = normalizeUserMetaEntry(nextMeta[asin]);
        current.customSeries = cleanSeries;
        if (isEmptyUserMeta(current)) {
          delete nextMeta[asin];
        } else {
          nextMeta[asin] = current;
        }
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  /**
   * 階層シリーズのプレフィックスに一致する全書籍のシリーズ名を一括リネームする。
   * @param {string} oldPrefix
   * @param {string} newPrefix
   */
  function bulkRenameSeriesPrefix(oldPrefix, newPrefix) {
    const cleanOld = normalizeHierarchyPath(oldPrefix);
    if (!cleanOld) return Promise.resolve(null);

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };
      const allAsins = new Set([
        ...Object.keys(state.books),
        ...Object.keys(state.userMeta),
      ]);

      for (const asin of allAsins) {
        const book = state.books[asin] || { asin };
        const current = normalizeUserMetaEntry(nextMeta[asin]);
        const effective = getEffectiveSeriesName(book, current);
        if (!matchesHierarchyPrefix(effective, cleanOld)) continue;

        const renamed = renameHierarchyPrefix(effective, cleanOld, newPrefix);
        current.customSeries = renamed;
        if (isEmptyUserMeta(current)) {
          delete nextMeta[asin];
        } else {
          nextMeta[asin] = current;
        }
      }

      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      return nextMeta;
    });
  }

  /**
   * 階層タグのプレフィックスに一致するタグを全書籍で一括リネームする。
   * @param {string} oldPrefix
   * @param {string} newPrefix
   */
  function bulkRenameTagPrefix(oldPrefix, newPrefix) {
    const cleanOld = normalizeHierarchyPath(oldPrefix);
    const cleanNew = normalizeHierarchyPath(newPrefix);
    if (!cleanOld || !cleanNew) return Promise.resolve(null);

    return enqueueWrite(async () => {
      const area = assertArea();
      const state = await loadAllState();
      const nextMeta = { ...state.userMeta };
      let changed = false;

      for (const [asin, rawEntry] of Object.entries(nextMeta)) {
        const current = normalizeUserMetaEntry(rawEntry);
        let entryChanged = false;

        const replacedTags = current.tags.map((tag) => {
          if (!matchesHierarchyPrefix(tag, cleanOld)) return tag;
          const renamed = renameHierarchyPrefix(tag, cleanOld, cleanNew);
          if (renamed !== tag) entryChanged = true;
          return renamed;
        });

        if (!entryChanged) continue;

        const nextTags = normalizeTags(replacedTags);
        const book = state.books[asin];
        const autoTags = buildAuthorTags(book?.authors);
        const suppressedSet = new Set(current.suppressedAutoTags);

        for (const autoTag of autoTags) {
          if (!nextTags.includes(autoTag) && current.tags.includes(autoTag)) {
            suppressedSet.add(autoTag);
          } else if (nextTags.includes(autoTag)) {
            suppressedSet.delete(autoTag);
          }
        }

        current.tags = nextTags;
        current.suppressedAutoTags = normalizeTags(Array.from(suppressedSet));
        if (isEmptyUserMeta(current)) {
          delete nextMeta[asin];
        } else {
          nextMeta[asin] = current;
        }
        changed = true;
      }

      if (changed) {
        await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
      }
      return nextMeta;
    });
  }

  async function exportBackup({ includeLibraryData = true } = {}) {
    const state = await loadAllState();
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      userMeta: state.userMeta,
    };
    if (includeLibraryData) {
      payload.books = state.books;
      payload.highlights = state.highlights;
      payload.syncLog = state.syncLog;
    }
    return payload;
  }

  /**
   * JSON バックアップを復元する。
   * mode: "merge_meta" (userMeta のみマージ) | "restore_all" (含まれるデータを復元・置換)
   */
  function importBackup(payload, { mode = "restore_all" } = {}) {
    return enqueueWrite(async () => {
      if (!isPlainObject(payload)) {
        throw new Error("不正なバックアップ形式です");
      }
      if (payload.userMeta !== undefined && !isPlainObject(payload.userMeta)) {
        throw new Error("不正なバックアップ形式です（userMeta が不正です）");
      }
      const area = assertArea();
      const state = await loadAllState();
      const toSave = {};
      const now = Date.now();

      const incomingMeta = payload.userMeta || {};
      if (mode === "merge_meta") {
        const mergedMeta = { ...state.userMeta };
        for (const [asin, entry] of Object.entries(incomingMeta)) {
          if (!isPlainObject(entry)) continue;
          const existing = normalizeUserMetaEntry(mergedMeta[asin]);
          const incoming = normalizeUserMetaEntry(entry);
          mergedMeta[asin] = {
            tags: normalizeTags([...existing.tags, ...incoming.tags]),
            customTitle: incoming.customTitle ?? existing.customTitle,
            customSeries: incoming.customSeries ?? existing.customSeries,
            customVolume: incoming.customVolume ?? existing.customVolume,
            customVolumeLabel: incoming.customVolumeLabel ?? existing.customVolumeLabel,
            memo: incoming.memo || existing.memo,
            readingStatus: incoming.readingStatus ?? existing.readingStatus,
            rating: incoming.rating ?? existing.rating,
            suppressedAutoTags: normalizeTags([
              ...existing.suppressedAutoTags,
              ...incoming.suppressedAutoTags,
            ]),
          };
        }
        toSave[STORAGE_KEYS.USER_META] = mergedMeta;
      } else {
        if (payload.books !== undefined && !isPlainObject(payload.books)) {
          throw new Error("不正なバックアップ形式です（books が不正です）");
        }
        if (payload.highlights !== undefined && !isPlainObject(payload.highlights)) {
          throw new Error("不正なバックアップ形式です（highlights が不正です）");
        }
        if (payload.syncLog !== undefined && !isPlainObject(payload.syncLog)) {
          throw new Error("不正なバックアップ形式です（syncLog が不正です）");
        }

        const sanitizedMeta = {};
        for (const [asin, entry] of Object.entries(incomingMeta)) {
          if (!isPlainObject(entry)) continue;
          const normalized = normalizeUserMetaEntry(entry);
          if (!isEmptyUserMeta(normalized)) {
            sanitizedMeta[asin] = normalized;
          }
        }
        toSave[STORAGE_KEYS.USER_META] = sanitizedMeta;

        if (payload.books !== undefined) {
          toSave[STORAGE_KEYS.BOOKS] = sanitizeBooksMap(payload.books, now);
        }
        if (payload.highlights !== undefined) {
          toSave[STORAGE_KEYS.HIGHLIGHTS] = sanitizeHighlightsMap(payload.highlights, now);
        }
        if (payload.syncLog !== undefined) {
          toSave[STORAGE_KEYS.SYNC_LOG] = sanitizeSyncLog(payload.syncLog);
        }
      }

      await area.set(toSave);
      return loadAllState();
    });
  }

  function clearAllData() {
    return enqueueWrite(async () => {
      const area = assertArea();
      await area.remove([
        STORAGE_KEYS.BOOKS,
        STORAGE_KEYS.HIGHLIGHTS,
        STORAGE_KEYS.USER_META,
        STORAGE_KEYS.SYNC_LOG,
      ]);
    });
  }

  return {
    loadAllState,
    mergeSyncedBooks,
    mergeSyncedHighlights,
    reconcileBorrowedBooks,
    syncAuthorTagsForAllBooks,
    cleanupStoredBookTitles,
    updateBookMeta,
    bulkAddTag,
    bulkRemoveTag,
    bulkSetCustomSeries,
    bulkSetReadingStatus,
    bulkRenameSeriesPrefix,
    bulkRenameTagPrefix,
    exportBackup,
    importBackup,
    clearAllData,
  };
}

const defaultStorage = createStorage();

export const loadAllState = (...args) => defaultStorage.loadAllState(...args);
export const mergeSyncedBooks = (...args) => defaultStorage.mergeSyncedBooks(...args);
export const mergeSyncedHighlights = (...args) => defaultStorage.mergeSyncedHighlights(...args);
export const reconcileBorrowedBooks = (...args) => defaultStorage.reconcileBorrowedBooks(...args);
export const syncAuthorTagsForAllBooks = (...args) =>
  defaultStorage.syncAuthorTagsForAllBooks(...args);
export const cleanupStoredBookTitles = (...args) =>
  defaultStorage.cleanupStoredBookTitles(...args);
export const updateBookMeta = (...args) => defaultStorage.updateBookMeta(...args);
export const bulkAddTag = (...args) => defaultStorage.bulkAddTag(...args);
export const bulkRemoveTag = (...args) => defaultStorage.bulkRemoveTag(...args);
export const bulkSetCustomSeries = (...args) => defaultStorage.bulkSetCustomSeries(...args);
export const bulkSetReadingStatus = (...args) => defaultStorage.bulkSetReadingStatus(...args);
export const bulkRenameSeriesPrefix = (...args) =>
  defaultStorage.bulkRenameSeriesPrefix(...args);
export const bulkRenameTagPrefix = (...args) => defaultStorage.bulkRenameTagPrefix(...args);
export const exportBackup = (...args) => defaultStorage.exportBackup(...args);
export const importBackup = (...args) => defaultStorage.importBackup(...args);
export const clearAllData = (...args) => defaultStorage.clearAllData(...args);
