import {
  buildAuthorTags,
  matchesHierarchyPrefix,
  normalizeHierarchyPath,
  renameHierarchyPrefix,
} from "./hierarchy.js";
import { getEffectiveSeriesName, parseSeriesInfo } from "./series.js";
import { choosePreferredAuthors, choosePreferredTitle } from "./title-resolver.js";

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
  const normalizedSeries =
    typeof entry?.customSeries === "string"
      ? normalizeHierarchyPath(entry.customSeries)
      : "";
  const customSeries = normalizedSeries || null;
  const customVolume =
    typeof entry?.customVolume === "number" && Number.isFinite(entry.customVolume)
      ? entry.customVolume
      : null;
  const customVolumeLabel =
    typeof entry?.customVolumeLabel === "string" && entry.customVolumeLabel.trim()
      ? entry.customVolumeLabel.trim()
      : null;
  const memo = typeof entry?.memo === "string" ? entry.memo : "";
  return {
    tags: normalizeTags(entry?.tags),
    customTitle,
    customSeries,
    customVolume,
    customVolumeLabel,
    memo,
    suppressedAutoTags: normalizeTags(entry?.suppressedAutoTags),
  };
}

function isEmptyUserMeta(entry) {
  return (
    entry.tags.length === 0 &&
    !entry.customTitle &&
    !entry.customSeries &&
    entry.customVolume === null &&
    !entry.customVolumeLabel &&
    !entry.memo &&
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
      books: raw[STORAGE_KEYS.BOOKS] && typeof raw[STORAGE_KEYS.BOOKS] === "object" ? raw[STORAGE_KEYS.BOOKS] : {},
      highlights:
        raw[STORAGE_KEYS.HIGHLIGHTS] && typeof raw[STORAGE_KEYS.HIGHLIGHTS] === "object"
          ? raw[STORAGE_KEYS.HIGHLIGHTS]
          : {},
      userMeta:
        raw[STORAGE_KEYS.USER_META] && typeof raw[STORAGE_KEYS.USER_META] === "object"
          ? raw[STORAGE_KEYS.USER_META]
          : {},
      syncLog: {
        ...EMPTY_SYNC_LOG,
        ...(raw[STORAGE_KEYS.SYNC_LOG] || {}),
      },
    };
  }

  /**
   * 同期で取得した書籍を sl_books へマージする。sl_userMeta には一切触れない。
   * @param {Array<object>} incomingBooks
   * @param {"notebook" | "library"} source
   */
  async function mergeSyncedBooks(incomingBooks, source) {
    const area = assertArea();
    const state = await loadAllState();
    const nextBooks = { ...state.books };
    const now = Date.now();

    for (const raw of incomingBooks || []) {
      const asin = typeof raw?.asin === "string" ? raw.asin.trim() : "";
      if (!asin) continue;

      const existing = nextBooks[asin] || {};
      const title = choosePreferredTitle(existing.title, raw.title, asin);
      const incomingAuthors = normalizeAuthors(raw.authors);
      const authors = choosePreferredAuthors(existing.authors, incomingAuthors);
      const coverUrl =
        typeof raw.coverUrl === "string" && raw.coverUrl.trim()
          ? raw.coverUrl.trim()
          : existing.coverUrl || "";
      const lastAnnotatedDate =
        typeof raw.lastAnnotatedDate === "string" && raw.lastAnnotatedDate.trim()
          ? raw.lastAnnotatedDate.trim()
          : existing.lastAnnotatedDate || null;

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
        sources: {
          ...(existing.sources || {}),
          ...(source ? { [source]: true } : {}),
        },
        syncedAt: now,
      };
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

    return { books: nextBooks, userMeta: nextMeta, syncLog: nextSyncLog };
  }

  /**
   * 既存の同期済み書籍全体に対して不足している著者タグを補完する。
   */
  async function syncAuthorTagsForAllBooks() {
    const area = assertArea();
    const state = await loadAllState();
    const { nextMeta, changed } = applyAuthorTagsToMeta(state.userMeta, state.books);
    if (changed) {
      await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
    }
    return nextMeta;
  }

  /**
   * 書籍単位でハイライト配列を sl_highlights に保存する。
   * @param {Record<string, Array<object>>} highlightsByAsin
   */
  async function mergeSyncedHighlights(highlightsByAsin) {
    const area = assertArea();
    const state = await loadAllState();
    const nextHighlights = { ...state.highlights };
    const now = Date.now();

    for (const [asin, items] of Object.entries(highlightsByAsin || {})) {
      if (!asin || !Array.isArray(items)) continue;
      nextHighlights[asin] = items.map((item, idx) => ({
        id: item.id || `${asin}_${idx}`,
        asin,
        text: typeof item.text === "string" ? item.text : "",
        note: typeof item.note === "string" ? item.note : "",
        location: typeof item.location === "string" ? item.location : "",
        locationNumber:
          typeof item.locationNumber === "string" && item.locationNumber.trim()
            ? item.locationNumber.trim()
            : null,
        color: typeof item.color === "string" && item.color ? item.color : "yellow",
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now,
      }));
    }

    await area.set({ [STORAGE_KEYS.HIGHLIGHTS]: nextHighlights });
    return nextHighlights;
  }

  async function updateBookMeta(asin, partialMeta) {
    if (!asin) return null;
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
  }

  async function bulkAddTag(asins, tag) {
    const cleanTag = typeof tag === "string" ? normalizeHierarchyPath(tag) : "";
    if (!cleanTag || !Array.isArray(asins) || asins.length === 0) return null;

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
  }

  async function bulkRemoveTag(asins, tag) {
    const cleanTag = typeof tag === "string" ? normalizeHierarchyPath(tag) : "";
    if (!cleanTag || !Array.isArray(asins) || asins.length === 0) return null;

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
  }

  async function bulkSetCustomSeries(asins, seriesName) {
    if (!Array.isArray(asins) || asins.length === 0) return null;
    const normalized = typeof seriesName === "string" ? normalizeHierarchyPath(seriesName) : "";
    const cleanSeries = normalized || null;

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
  }

  /**
   * 階層シリーズのプレフィックスに一致する全書籍のシリーズ名を一括リネームする。
   * @param {string} oldPrefix
   * @param {string} newPrefix
   */
  async function bulkRenameSeriesPrefix(oldPrefix, newPrefix) {
    const cleanOld = normalizeHierarchyPath(oldPrefix);
    if (!cleanOld) return null;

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
      current.customSeries = renamed || null;
      if (isEmptyUserMeta(current)) {
        delete nextMeta[asin];
      } else {
        nextMeta[asin] = current;
      }
    }

    await area.set({ [STORAGE_KEYS.USER_META]: nextMeta });
    return nextMeta;
  }

  /**
   * 階層タグのプレフィックスに一致するタグを全書籍で一括リネームする。
   * @param {string} oldPrefix
   * @param {string} newPrefix
   */
  async function bulkRenameTagPrefix(oldPrefix, newPrefix) {
    const cleanOld = normalizeHierarchyPath(oldPrefix);
    const cleanNew = normalizeHierarchyPath(newPrefix);
    if (!cleanOld || !cleanNew) return null;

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
  async function importBackup(payload, { mode = "restore_all" } = {}) {
    if (!payload || typeof payload !== "object") {
      throw new Error("不正なバックアップ形式です");
    }
    const area = assertArea();
    const state = await loadAllState();
    const toSave = {};

    const incomingMeta = payload.userMeta && typeof payload.userMeta === "object" ? payload.userMeta : {};
    if (mode === "merge_meta") {
      const mergedMeta = { ...state.userMeta };
      for (const [asin, entry] of Object.entries(incomingMeta)) {
        const existing = normalizeUserMetaEntry(mergedMeta[asin]);
        const incoming = normalizeUserMetaEntry(entry);
        mergedMeta[asin] = {
          tags: normalizeTags([...existing.tags, ...incoming.tags]),
          customTitle: incoming.customTitle ?? existing.customTitle,
          customSeries: incoming.customSeries ?? existing.customSeries,
          customVolume: incoming.customVolume ?? existing.customVolume,
          customVolumeLabel: incoming.customVolumeLabel ?? existing.customVolumeLabel,
          memo: incoming.memo || existing.memo,
          suppressedAutoTags: normalizeTags([
            ...existing.suppressedAutoTags,
            ...incoming.suppressedAutoTags,
          ]),
        };
      }
      toSave[STORAGE_KEYS.USER_META] = mergedMeta;
    } else {
      const sanitizedMeta = {};
      for (const [asin, entry] of Object.entries(incomingMeta)) {
        const normalized = normalizeUserMetaEntry(entry);
        if (!isEmptyUserMeta(normalized)) {
          sanitizedMeta[asin] = normalized;
        }
      }
      toSave[STORAGE_KEYS.USER_META] = sanitizedMeta;

      if (payload.books && typeof payload.books === "object") {
        toSave[STORAGE_KEYS.BOOKS] = payload.books;
      }
      if (payload.highlights && typeof payload.highlights === "object") {
        toSave[STORAGE_KEYS.HIGHLIGHTS] = payload.highlights;
      }
      if (payload.syncLog && typeof payload.syncLog === "object") {
        toSave[STORAGE_KEYS.SYNC_LOG] = { ...EMPTY_SYNC_LOG, ...payload.syncLog };
      }
    }

    await area.set(toSave);
    return loadAllState();
  }

  async function clearAllData() {
    const area = assertArea();
    await area.remove([
      STORAGE_KEYS.BOOKS,
      STORAGE_KEYS.HIGHLIGHTS,
      STORAGE_KEYS.USER_META,
      STORAGE_KEYS.SYNC_LOG,
    ]);
  }

  async function seedDemoData() {
    const area = assertArea();
    const now = Date.now();
    const demoBooks = [
      {
        asin: "DEMO000001",
        title: "風のアルケミスト (1) (少年星雲コミックスDIGITAL)",
        authors: ["蒼井 レン"],
        coverUrl: "",
        lastAnnotatedDate: "2026-11-10",
      },
      {
        asin: "DEMO000002",
        title: "風のアルケミスト（２） (少年星雲コミックスDIGITAL)",
        authors: ["蒼井 レン"],
        coverUrl: "",
        lastAnnotatedDate: "2026-11-12",
      },
      {
        asin: "DEMO000003",
        title: "風のアルケミスト 第3巻",
        authors: ["蒼井 レン"],
        coverUrl: "",
        lastAnnotatedDate: "2026-11-18",
      },
      {
        asin: "DEMO000004",
        title: "実践ブラウザ拡張機能アーキテクチャ",
        authors: ["高橋 健太"],
        coverUrl: "",
        lastAnnotatedDate: "2026-12-01",
      },
      {
        asin: "DEMO000005",
        title: "設計の記録 2025",
        authors: ["佐藤 美咲"],
        coverUrl: "",
        lastAnnotatedDate: "2026-11-28",
      },
      {
        asin: "DEMO000006",
        title: "静かな朝のノート術",
        authors: ["中村 遥"],
        coverUrl: "",
        lastAnnotatedDate: null,
      },
    ];

    const demoHighlights = {
      DEMO000001: [
        {
          id: "demo_h1",
          text: "風向きが変わる瞬間を見逃さない者が、最初に空を掴む。",
          note: "第1話の冒頭フレーズ",
          location: "位置No. 42",
          color: "yellow",
          updatedAt: now,
        },
      ],
      DEMO000003: [
        {
          id: "demo_h2",
          text: "道具を疑うな、測り方を疑え。",
          note: "実験パートで再登場",
          location: "位置No. 318",
          color: "blue",
          updatedAt: now,
        },
      ],
      DEMO000004: [
        {
          id: "demo_h3",
          text: "同期データとユーザー編集データはキー単位で分離しておくと、再同期で設定が失われない。",
          note: "ShelfLayer の設計でも同じ方針を採用",
          location: "位置No. 1104",
          color: "pink",
          updatedAt: now,
        },
        {
          id: "demo_h4",
          text: "Manifest V3 の Service Worker は短命なため、長時間の取得ループは専用タブまたは Content Script 側で制御する。",
          note: "",
          location: "位置No. 1450",
          color: "orange",
          updatedAt: now,
        },
      ],
      DEMO000005: [
        {
          id: "demo_h5",
          text: "小さく作って手で触れる状態にすると、本当に必要な機能だけが残る。",
          note: "プロトタイピングの基本",
          location: "位置No. 210",
          color: "yellow",
          updatedAt: now,
        },
      ],
    };

    const demoMeta = {
      DEMO000001: {
        tags: ["ジャンル/漫画/ファンタジー"],
        customSeries: "漫画/ファンタジー/風のアルケミスト",
        memo: "",
      },
      DEMO000002: {
        tags: ["ジャンル/漫画/ファンタジー"],
        customSeries: "漫画/ファンタジー/風のアルケミスト",
        memo: "",
      },
      DEMO000003: {
        tags: ["ジャンル/漫画/ファンタジー", "読書状態/再読したい"],
        customSeries: "漫画/ファンタジー/風のアルケミスト",
        memo: "",
      },
      DEMO000004: {
        tags: ["技術/フロントエンド/Chrome拡張", "技術/設計"],
        customSeries: "技術書/開発/Chrome拡張",
        memo: "",
      },
      DEMO000005: {
        tags: ["技術/設計", "読書状態/再読したい"],
        customSeries: "技術書/設計",
        memo: "",
      },
      DEMO000006: {
        tags: ["読書状態/積読"],
        customSeries: null,
        memo: "",
      },
    };

    await clearAllData();
    await mergeSyncedBooks(demoBooks, "library");
    await mergeSyncedHighlights(demoHighlights);
    await area.set({ [STORAGE_KEYS.USER_META]: demoMeta });
    await syncAuthorTagsForAllBooks();
    return loadAllState();
  }

  return {
    loadAllState,
    mergeSyncedBooks,
    mergeSyncedHighlights,
    syncAuthorTagsForAllBooks,
    updateBookMeta,
    bulkAddTag,
    bulkRemoveTag,
    bulkSetCustomSeries,
    bulkRenameSeriesPrefix,
    bulkRenameTagPrefix,
    exportBackup,
    importBackup,
    clearAllData,
    seedDemoData,
  };
}

const defaultStorage = createStorage();

export const loadAllState = (...args) => defaultStorage.loadAllState(...args);
export const mergeSyncedBooks = (...args) => defaultStorage.mergeSyncedBooks(...args);
export const mergeSyncedHighlights = (...args) => defaultStorage.mergeSyncedHighlights(...args);
export const syncAuthorTagsForAllBooks = (...args) =>
  defaultStorage.syncAuthorTagsForAllBooks(...args);
export const updateBookMeta = (...args) => defaultStorage.updateBookMeta(...args);
export const bulkAddTag = (...args) => defaultStorage.bulkAddTag(...args);
export const bulkRemoveTag = (...args) => defaultStorage.bulkRemoveTag(...args);
export const bulkSetCustomSeries = (...args) => defaultStorage.bulkSetCustomSeries(...args);
export const bulkRenameSeriesPrefix = (...args) =>
  defaultStorage.bulkRenameSeriesPrefix(...args);
export const bulkRenameTagPrefix = (...args) => defaultStorage.bulkRenameTagPrefix(...args);
export const exportBackup = (...args) => defaultStorage.exportBackup(...args);
export const importBackup = (...args) => defaultStorage.importBackup(...args);
export const clearAllData = (...args) => defaultStorage.clearAllData(...args);
export const seedDemoData = (...args) => defaultStorage.seedDemoData(...args);
