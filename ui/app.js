import {
  syncBorrowedBooksDirectly,
  syncLibraryDirectly,
  syncNotebookDirectly,
} from "../lib/direct-sync.js";
import { OWNERSHIP_LABELS, getBookOwnershipCategory } from "../lib/ownership.js";
import { buildKindleReaderUrl } from "../lib/kindle-links.js";
import {
  AUTHOR_TAG_PREFIX,
  buildAuthorTags,
  buildHierarchyTree,
  buildSeriesFolderTree,
  countFolderSeriesGroups,
  findSeriesFolderNode,
  getParentHierarchyPath,
  matchesHierarchyPrefix,
  normalizeHierarchyPath,
  renameHierarchyPrefix,
  splitHierarchyPath,
} from "../lib/hierarchy.js";
import {
  getEffectiveSeriesName,
  getEffectiveTitle,
  getEffectiveVolume,
  groupBooksBySeries,
  parseManualVolumeInput,
} from "../lib/series.js";
import { compareJapaneseNatural } from "../lib/natural-sort.js";
import {
  needsJapaneseTitleResolution,
  resolveJapaneseMetadataFromAmazon,
} from "../lib/title-resolver.js";
import {
  READING_STATUS_LABELS,
  normalizeRating,
  normalizeReadingStatus,
} from "../lib/reading-progress.js";
import {
  bulkAddTag,
  bulkRenameSeriesPrefix,
  bulkRenameTagPrefix,
  bulkSetCustomSeries,
  bulkSetReadingStatus,
  cleanupStoredBookTitles,
  clearAllData,
  exportBackup,
  importBackup,
  loadAllState,
  mergeSyncedBooks,
  mergeSyncedHighlights,
  reconcileBorrowedBooks,
  syncAuthorTagsForAllBooks,
  updateBookMeta,
} from "../lib/storage.js";

const KINDLE_NOTEBOOK_URL = "https://read.amazon.co.jp/notebook";
const KINDLE_LIBRARY_URL = "https://read.amazon.co.jp/kindle-library";
const VIEW_MODE_STORAGE_KEY = "sl_shelfViewMode";

function loadSavedViewMode() {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "grid" ? "grid" : "detail";
  } catch {
    return "detail";
  }
}

function saveViewMode(mode) {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ストレージ無効環境では無視
  }
}

function syncTopbarHeightVar() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  const height = Math.floor(topbar.getBoundingClientRect().height);
  if (height > 0) {
    document.documentElement.style.setProperty("--topbar-height", `${height}px`);
  }
}

function debounce(fn, delayMs = 150) {
  let timerId = null;
  const debounced = (...args) => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(() => {
      timerId = null;
      fn(...args);
    }, delayMs);
  };
  debounced.cancel = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };
  return debounced;
}

const state = {
  books: {},
  highlights: {},
  userMeta: {},
  syncLog: { lastNotebookSyncAt: null, lastLibrarySyncAt: null },

  activeView: "shelf",
  selectedSeriesPrefix: null,
  noSeriesOnly: false,
  selectedTags: new Set(),
  untaggedOnly: false,
  readingStatusFilter: "all",
  ratingFilter: "all",
  ownershipFilter: "all",
  onlySeries: false,
  onlyWithHighlights: false,

  shelfSearch: "",
  shelfSort: "seriesName",
  shelfViewMode: loadSavedViewMode(),
  openedGridFolderPath: null,
  openedGridSeriesKey: null,
  currentGridBasePath: "",
  collapsedSeries: new Set(),
  collapsedSeriesFolders: new Set(),
  collapsedTreeNodes: new Set(),
  selectedAsins: new Set(),
  openedBookDetailAsin: null,
  bookDetailMemoDirty: false,

  highlightSearch: "",
  highlightBookAsin: "",
  highlightColor: "",

  syncing: false,
  syncTabId: null,
  syncTabCreatedBySync: false,
  syncSource: null,
  syncMode: null,
  syncAbortController: null,
};

const els = {
  syncSummaryText: document.getElementById("syncSummaryText"),
  syncNotebookBtn: document.getElementById("syncNotebookBtn"),
  syncLibraryBtn: document.getElementById("syncLibraryBtn"),
  syncLibraryFullBtn: document.getElementById("syncLibraryFullBtn"),
  resolveTitlesBtn: document.getElementById("resolveTitlesBtn"),
  utilityMenu: document.getElementById("utilityMenu"),
  exportJsonBtn: document.getElementById("exportJsonBtn"),
  importJsonBtn: document.getElementById("importJsonBtn"),
  importFileInput: document.getElementById("importFileInput"),
  clearAllBtn: document.getElementById("clearAllBtn"),

  syncBanner: document.getElementById("syncBanner"),
  syncSourceLabel: document.getElementById("syncSourceLabel"),
  syncProgressMessage: document.getElementById("syncProgressMessage"),
  syncProgressBar: document.getElementById("syncProgressBar"),
  cancelSyncBtn: document.getElementById("cancelSyncBtn"),
  toast: document.getElementById("toast"),

  navShelfBtn: document.getElementById("navShelfBtn"),
  navHighlightsBtn: document.getElementById("navHighlightsBtn"),
  bookCountPill: document.getElementById("bookCountPill"),
  highlightCountPill: document.getElementById("highlightCountPill"),
  clearSeriesFilterBtn: document.getElementById("clearSeriesFilterBtn"),
  seriesTreeList: document.getElementById("seriesTreeList"),
  clearTagFilterBtn: document.getElementById("clearTagFilterBtn"),
  tagFilterList: document.getElementById("tagFilterList"),
  readingStatusSection: document.getElementById("readingStatusSection"),
  readingStatusList: document.getElementById("readingStatusList"),
  statusAllCount: document.getElementById("statusAllCount"),
  statusReadingCount: document.getElementById("statusReadingCount"),
  statusUnreadCount: document.getElementById("statusUnreadCount"),
  statusFinishedCount: document.getElementById("statusFinishedCount"),
  statusPausedCount: document.getElementById("statusPausedCount"),
  statusUnsetCount: document.getElementById("statusUnsetCount"),
  ratingFilterSection: document.getElementById("ratingFilterSection"),
  clearRatingFilterBtn: document.getElementById("clearRatingFilterBtn"),
  ratingFilterList: document.getElementById("ratingFilterList"),
  rating5Count: document.getElementById("rating5Count"),
  rating4Count: document.getElementById("rating4Count"),
  rating3Count: document.getElementById("rating3Count"),
  rating2Count: document.getElementById("rating2Count"),
  rating1Count: document.getElementById("rating1Count"),
  ratingUnratedCount: document.getElementById("ratingUnratedCount"),
  shelfOptionsSection: document.getElementById("shelfOptionsSection"),
  ownershipFilterList: document.getElementById("ownershipFilterList"),
  ownershipAllCount: document.getElementById("ownershipAllCount"),
  ownershipPurchaseCount: document.getElementById("ownershipPurchaseCount"),
  ownershipPrimeCount: document.getElementById("ownershipPrimeCount"),
  ownershipKindlePlusCount: document.getElementById("ownershipKindlePlusCount"),
  ownershipReturnedCount: document.getElementById("ownershipReturnedCount"),
  onlySeriesCheck: document.getElementById("onlySeriesCheck"),
  onlyWithHighlightsCheck: document.getElementById("onlyWithHighlightsCheck"),

  shelfView: document.getElementById("shelfView"),
  shelfSearchInput: document.getElementById("shelfSearchInput"),
  shelfSortSelect: document.getElementById("shelfSortSelect"),
  shelfViewModeToggle: document.getElementById("shelfViewModeToggle"),
  expandAllBtn: document.getElementById("expandAllBtn"),
  collapseAllBtn: document.getElementById("collapseAllBtn"),
  bulkBar: document.getElementById("bulkBar"),
  bulkSelectedCount: document.getElementById("bulkSelectedCount"),
  bulkMergeSeriesBtn: document.getElementById("bulkMergeSeriesBtn"),
  bulkAddTagBtn: document.getElementById("bulkAddTagBtn"),
  bulkMarkFinishedBtn: document.getElementById("bulkMarkFinishedBtn"),
  bulkClearBtn: document.getElementById("bulkClearBtn"),
  shelfListContainer: document.getElementById("shelfListContainer"),

  highlightsView: document.getElementById("highlightsView"),
  highlightSearchInput: document.getElementById("highlightSearchInput"),
  highlightBookSelect: document.getElementById("highlightBookSelect"),
  highlightColorSelect: document.getElementById("highlightColorSelect"),
  copyAllMdBtn: document.getElementById("copyAllMdBtn"),
  highlightsMetaInfo: document.getElementById("highlightsMetaInfo"),
  highlightsListContainer: document.getElementById("highlightsListContainer"),

  bookDetailDialog: document.getElementById("bookDetailDialog"),
  bookDetailOpenWebBtn: document.getElementById("bookDetailOpenWebBtn"),
  bookDetailCloseBtn: document.getElementById("bookDetailCloseBtn"),
  bookDetailCoverWrap: document.getElementById("bookDetailCoverWrap"),
  bookDetailTitle: document.getElementById("bookDetailTitle"),
  bookDetailSyncedTitle: document.getElementById("bookDetailSyncedTitle"),
  bookDetailAuthors: document.getElementById("bookDetailAuthors"),
  bookDetailSeriesText: document.getElementById("bookDetailSeriesText"),
  bookDetailVolumeBadge: document.getElementById("bookDetailVolumeBadge"),
  bookDetailOwnershipBadge: document.getElementById("bookDetailOwnershipBadge"),
  bookDetailEditMetaBtn: document.getElementById("bookDetailEditMetaBtn"),
  bookDetailStatusRatingRow: document.getElementById("bookDetailStatusRatingRow"),
  bookDetailTagsRow: document.getElementById("bookDetailTagsRow"),
  bookDetailMemoStatus: document.getElementById("bookDetailMemoStatus"),
  bookDetailMemoInput: document.getElementById("bookDetailMemoInput"),
  bookDetailMemoSaveBtn: document.getElementById("bookDetailMemoSaveBtn"),
  bookDetailHighlightsTitle: document.getElementById("bookDetailHighlightsTitle"),
  bookDetailViewHighlightsBtn: document.getElementById("bookDetailViewHighlightsBtn"),
  bookDetailHighlightsList: document.getElementById("bookDetailHighlightsList"),

  inputDialog: document.getElementById("inputDialog"),
  inputDialogForm: document.getElementById("inputDialogForm"),
  inputDialogTitle: document.getElementById("inputDialogTitle"),
  inputDialogDesc: document.getElementById("inputDialogDesc"),
  inputDialogField: document.getElementById("inputDialogField"),
  inputDialogSuggestions: document.getElementById("inputDialogSuggestions"),
  inputDialogCancel: document.getElementById("inputDialogCancel"),

  seriesEditDialog: document.getElementById("seriesEditDialog"),
  seriesEditForm: document.getElementById("seriesEditForm"),
  seriesEditBookName: document.getElementById("seriesEditBookName"),
  seriesEditTitleField: document.getElementById("seriesEditTitleField"),
  seriesEditTitleHint: document.getElementById("seriesEditTitleHint"),
  seriesEditSeriesField: document.getElementById("seriesEditSeriesField"),
  seriesEditSuggestions: document.getElementById("seriesEditSuggestions"),
  seriesEditVolumeField: document.getElementById("seriesEditVolumeField"),
  seriesEditVolumeHint: document.getElementById("seriesEditVolumeHint"),
  seriesEditResetBtn: document.getElementById("seriesEditResetBtn"),
  seriesEditCancelBtn: document.getElementById("seriesEditCancelBtn"),
};

let toastTimer = null;

function showToast(message, isError = false, durationMs = 4000) {
  els.toast.textContent = message;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, durationMs);
}

function collectTagSuggestions() {
  const set = new Set();
  for (const meta of Object.values(state.userMeta)) {
    for (const tag of meta?.tags || []) {
      const segs = splitHierarchyPath(tag);
      for (let i = 1; i <= segs.length; i += 1) {
        const prefix = segs.slice(0, i).join("/");
        set.add(i < segs.length ? `${prefix}/` : prefix);
      }
    }
  }
  return Array.from(set).sort((a, b) => compareJapaneseNatural(a, b));
}

function collectSeriesSuggestions() {
  const set = new Set();
  for (const book of getAllBooksArray()) {
    const effective = getEffectiveSeriesName(book, state.userMeta[book.asin]);
    const segs = splitHierarchyPath(effective);
    for (let i = 1; i <= segs.length; i += 1) {
      const prefix = segs.slice(0, i).join("/");
      set.add(i < segs.length ? `${prefix}/` : prefix);
    }
  }
  return Array.from(set).sort((a, b) => compareJapaneseNatural(a, b));
}

function openInputDialog({
  title,
  description = "",
  defaultValue = "",
  placeholder = "",
  suggestions = [],
}) {
  return new Promise((resolve) => {
    els.inputDialogTitle.textContent = title;
    els.inputDialogDesc.textContent = description;
    els.inputDialogField.value = defaultValue;
    els.inputDialogField.placeholder = placeholder;

    els.inputDialogSuggestions.replaceChildren();
    for (const item of suggestions) {
      const opt = document.createElement("option");
      opt.value = item;
      els.inputDialogSuggestions.appendChild(opt);
    }

    const cleanup = () => {
      els.inputDialogForm.removeEventListener("submit", onSubmit);
      els.inputDialogCancel.removeEventListener("click", onCancel);
      els.inputDialog.removeEventListener("cancel", onCancel);
    };

    const onSubmit = (e) => {
      e.preventDefault();
      const val = els.inputDialogField.value;
      cleanup();
      els.inputDialog.close();
      resolve(val);
    };

    const onCancel = () => {
      cleanup();
      els.inputDialog.close();
      resolve(null);
    };

    els.inputDialogForm.addEventListener("submit", onSubmit);
    els.inputDialogCancel.addEventListener("click", onCancel);
    els.inputDialog.addEventListener("cancel", onCancel);

    els.inputDialog.showModal();
    els.inputDialogField.focus();
    els.inputDialogField.select();
  });
}

function openSeriesEditDialog(book, meta) {
  return new Promise((resolve) => {
    const syncedTitle = (book.title || book.asin || "").trim();
    const displayTitle = getEffectiveTitle(book, meta);
    const initialSeriesValue =
      typeof meta?.customSeries === "string"
        ? meta.customSeries
        : getEffectiveSeriesName(book, meta);

    els.seriesEditBookName.textContent = displayTitle;
    els.seriesEditTitleField.value = meta?.customTitle || book.title || "";
    els.seriesEditTitleHint.textContent = `同期タイトル: ${syncedTitle}`;
    els.seriesEditSeriesField.value = initialSeriesValue;

    const manualVolValue =
      meta?.customVolumeLabel ||
      (typeof meta?.customVolume === "number" ? String(meta.customVolume) : "");
    els.seriesEditVolumeField.value = manualVolValue;
    els.seriesEditVolumeHint.textContent = book.volumeLabel
      ? `自動判定の巻数: ${book.volumeLabel}`
      : "自動判定の巻数: なし";

    els.seriesEditSuggestions.replaceChildren();
    for (const item of collectSeriesSuggestions()) {
      const opt = document.createElement("option");
      opt.value = item;
      els.seriesEditSuggestions.appendChild(opt);
    }

    const cleanup = () => {
      els.seriesEditForm.removeEventListener("submit", onSubmit);
      els.seriesEditResetBtn.removeEventListener("click", onReset);
      els.seriesEditCancelBtn.removeEventListener("click", onCancel);
      els.seriesEditDialog.removeEventListener("cancel", onCancel);
    };

    const onSubmit = (e) => {
      e.preventDefault();
      const rawTitle = els.seriesEditTitleField.value.trim();
      const customTitle = rawTitle && rawTitle !== (book.title || "").trim() ? rawTitle : null;
      const seriesNormalized = normalizeHierarchyPath(els.seriesEditSeriesField.value);
      const initialSeriesNormalized = normalizeHierarchyPath(initialSeriesValue);
      let customSeries;
      if (seriesNormalized === "") {
        customSeries = "";
      } else if (
        typeof meta?.customSeries !== "string" &&
        seriesNormalized === initialSeriesNormalized
      ) {
        customSeries = null;
      } else {
        customSeries = seriesNormalized;
      }
      const parsedVol = parseManualVolumeInput(els.seriesEditVolumeField.value);
      cleanup();
      els.seriesEditDialog.close();
      resolve({
        customTitle,
        customSeries,
        customVolume: parsedVol.volume,
        customVolumeLabel: parsedVol.volumeLabel,
      });
    };

    const onReset = () => {
      cleanup();
      els.seriesEditDialog.close();
      resolve({
        customTitle: null,
        customSeries: null,
        customVolume: null,
        customVolumeLabel: null,
      });
    };

    const onCancel = () => {
      cleanup();
      els.seriesEditDialog.close();
      resolve(null);
    };

    els.seriesEditForm.addEventListener("submit", onSubmit);
    els.seriesEditResetBtn.addEventListener("click", onReset);
    els.seriesEditCancelBtn.addEventListener("click", onCancel);
    els.seriesEditDialog.addEventListener("cancel", onCancel);

    els.seriesEditDialog.showModal();
    const focusTarget = needsJapaneseTitleResolution(book)
      ? els.seriesEditTitleField
      : els.seriesEditSeriesField;
    focusTarget.focus();
    focusTarget.select();
  });
}

function formatDateTime(ts) {
  if (!ts) return "未同期";
  return new Date(ts).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatLocalTimestampForFilename(date = new Date()) {
  const pad2 = (n) => String(n).padStart(2, "0");
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  return `${yyyy}-${mm}-${dd}_${hh}${min}`;
}

function bookMatchesTagFilter(asin) {
  const tags = state.userMeta[asin]?.tags || [];
  if (state.untaggedOnly) {
    return tags.length === 0;
  }
  if (state.selectedTags.size === 0) return true;
  for (const required of state.selectedTags) {
    if (!tags.some((t) => matchesHierarchyPrefix(t, required))) return false;
  }
  return true;
}

function bookMatchesSeriesFilter(book) {
  const effective = getEffectiveSeriesName(book, state.userMeta[book.asin]);
  if (state.noSeriesOnly) {
    return effective === "";
  }
  if (!state.selectedSeriesPrefix) return true;
  return matchesHierarchyPrefix(effective, state.selectedSeriesPrefix);
}

function bookMatchesReadingStatus(book) {
  if (state.readingStatusFilter === "all") return true;
  const status = normalizeReadingStatus(state.userMeta[book?.asin]?.readingStatus);
  if (state.readingStatusFilter === "unset") return status === null;
  return status === state.readingStatusFilter;
}

function bookMatchesRatingFilter(book) {
  if (state.ratingFilter === "all") return true;
  const rating = normalizeRating(state.userMeta[book?.asin]?.rating);
  if (state.ratingFilter === "unrated") return rating === null;
  const target = normalizeRating(state.ratingFilter);
  if (target !== null) return rating === target;
  return true;
}

function isAuthorTagPath(tag) {
  return tag === AUTHOR_TAG_PREFIX || tag.startsWith(`${AUTHOR_TAG_PREFIX}/`);
}

function getAllBooksArray() {
  return Object.values(state.books);
}

function getTotalHighlightCount() {
  let count = 0;
  for (const list of Object.values(state.highlights)) {
    if (Array.isArray(list)) count += list.length;
  }
  return count;
}

async function refreshStateAndRender() {
  const loaded = await loadAllState();
  state.books = loaded.books;
  state.highlights = loaded.highlights;
  state.userMeta = loaded.userMeta;
  state.syncLog = loaded.syncLog;

  for (const asin of Array.from(state.selectedAsins)) {
    if (!state.books[asin]) state.selectedAsins.delete(asin);
  }

  renderAll();
}

function renderReadingStatusFilter() {
  const allBooks = getAllBooksArray();
  let readingCount = 0;
  let unreadCount = 0;
  let finishedCount = 0;
  let pausedCount = 0;
  let unsetCount = 0;

  for (const book of allBooks) {
    const status = normalizeReadingStatus(state.userMeta[book.asin]?.readingStatus);
    if (status === "reading") readingCount += 1;
    else if (status === "unread") unreadCount += 1;
    else if (status === "finished") finishedCount += 1;
    else if (status === "paused") pausedCount += 1;
    else unsetCount += 1;
  }

  els.statusAllCount.textContent = String(allBooks.length);
  els.statusReadingCount.textContent = String(readingCount);
  els.statusUnreadCount.textContent = String(unreadCount);
  els.statusFinishedCount.textContent = String(finishedCount);
  els.statusPausedCount.textContent = String(pausedCount);
  els.statusUnsetCount.textContent = String(unsetCount);

  for (const btn of els.readingStatusList.querySelectorAll(".status-filter-btn[data-status]")) {
    btn.classList.toggle("active", btn.dataset.status === state.readingStatusFilter);
  }
}

function renderRatingFilter() {
  const allBooks = getAllBooksArray();
  let c5 = 0;
  let c4 = 0;
  let c3 = 0;
  let c2 = 0;
  let c1 = 0;
  let cUnrated = 0;

  for (const book of allBooks) {
    const rating = normalizeRating(state.userMeta[book.asin]?.rating);
    if (rating === null) cUnrated += 1;
    else if (rating === 5) c5 += 1;
    else if (rating === 4) c4 += 1;
    else if (rating === 3) c3 += 1;
    else if (rating === 2) c2 += 1;
    else if (rating === 1) c1 += 1;
  }

  els.rating5Count.textContent = String(c5);
  els.rating4Count.textContent = String(c4);
  els.rating3Count.textContent = String(c3);
  els.rating2Count.textContent = String(c2);
  els.rating1Count.textContent = String(c1);
  els.ratingUnratedCount.textContent = String(cUnrated);
  els.clearRatingFilterBtn.classList.toggle("hidden", state.ratingFilter === "all");

  for (const btn of els.ratingFilterList.querySelectorAll(".rating-filter-btn[data-rating]")) {
    btn.classList.toggle("active", btn.dataset.rating === state.ratingFilter);
  }
}

function bookMatchesOwnershipFilter(book) {
  if (state.ownershipFilter === "all") return true;
  return getBookOwnershipCategory(book) === state.ownershipFilter;
}

function getOwnershipBadgeClass(category) {
  if (category === "kindle_unlimited") return "kindle-plus";
  if (category === "prime") return "prime";
  if (category === "returned") return "returned";
  if (category === "purchase") return "purchase";
  return "";
}

function createOwnershipBadgeElement(book, { includePurchase = false } = {}) {
  const category = getBookOwnershipCategory(book);
  if (!category) return null;
  if (!includePurchase && category === "purchase") return null;

  const badge = document.createElement("span");
  badge.className = `ownership-badge ${getOwnershipBadgeClass(category)}`;
  badge.textContent = OWNERSHIP_LABELS[category];
  return badge;
}

function renderOwnershipFilter() {
  const allBooks = getAllBooksArray();
  let purchaseCount = 0;
  let primeCount = 0;
  let kindlePlusCount = 0;
  let returnedCount = 0;

  for (const book of allBooks) {
    const category = getBookOwnershipCategory(book);
    if (category === "purchase") purchaseCount += 1;
    else if (category === "prime") primeCount += 1;
    else if (category === "kindle_unlimited") kindlePlusCount += 1;
    else if (category === "returned") returnedCount += 1;
  }

  els.ownershipAllCount.textContent = String(allBooks.length);
  els.ownershipPurchaseCount.textContent = String(purchaseCount);
  els.ownershipPrimeCount.textContent = String(primeCount);
  els.ownershipKindlePlusCount.textContent = String(kindlePlusCount);
  els.ownershipReturnedCount.textContent = String(returnedCount);

  for (const btn of els.ownershipFilterList.querySelectorAll(".status-filter-btn[data-ownership]")) {
    btn.classList.toggle("active", btn.dataset.ownership === state.ownershipFilter);
  }
}

function renderAll() {
  renderHeaderStats();
  renderSidebarSeriesTree();
  renderSidebarTags();
  renderReadingStatusFilter();
  renderRatingFilter();
  renderOwnershipFilter();
  renderViewToggle();
  if (state.activeView === "shelf") {
    renderShelfView();
  } else {
    renderHighlightsView();
  }
  if (state.openedBookDetailAsin && els.bookDetailDialog.open) {
    if (state.books[state.openedBookDetailAsin]) {
      renderBookDetailDialog();
    } else {
      closeBookDetailDialog({ skipSave: true });
    }
  }
}

function getKnownLibraryAsins() {
  return Object.values(state.books)
    .filter((b) => b?.sources?.library && typeof b.asin === "string" && !b.asin.startsWith("DEMO"))
    .map((b) => b.asin);
}

function canIncrementalLibrarySync() {
  return Boolean(state.syncLog.lastLibrarySyncAt) && getKnownLibraryAsins().length > 0;
}

function renderHeaderStats() {
  const allBooks = getAllBooksArray();
  const booksCount = allBooks.length;
  const highlightsCount = getTotalHighlightCount();
  els.bookCountPill.textContent = String(booksCount);
  els.highlightCountPill.textContent = String(highlightsCount);

  const nb = formatDateTime(state.syncLog.lastNotebookSyncAt);
  const lib = formatDateTime(state.syncLog.lastLibrarySyncAt);
  els.syncSummaryText.textContent = `書籍 ${booksCount} 冊 / ハイライト ${highlightsCount} 件（ノート: ${nb} / 蔵書: ${lib}）`;

  const unresolvedCount = allBooks.filter(
    (b) => !state.userMeta[b.asin]?.customTitle && needsJapaneseTitleResolution(b)
  ).length;
  els.resolveTitlesBtn.classList.toggle("hidden", unresolvedCount === 0);
  els.resolveTitlesBtn.textContent = `日本語タイトル補完 (${unresolvedCount})`;
  els.resolveTitlesBtn.disabled = state.syncing;

  const canInc = canIncrementalLibrarySync();
  els.syncLibraryBtn.textContent = canInc ? "蔵書同期（差分）" : "蔵書同期";
  els.syncLibraryBtn.title = canInc
    ? "新着の蔵書だけを高速に差分同期します"
    : "Kindle ライブラリから全蔵書を取得します";
  els.syncLibraryFullBtn.classList.toggle("hidden", !canInc);
  els.syncLibraryFullBtn.disabled = state.syncing;

  els.syncNotebookBtn.disabled = state.syncing;
  els.syncLibraryBtn.disabled = state.syncing;
}

function renderViewToggle() {
  const isShelf = state.activeView === "shelf";
  els.navShelfBtn.classList.toggle("active", isShelf);
  els.navHighlightsBtn.classList.toggle("active", !isShelf);
  els.shelfView.classList.toggle("hidden", !isShelf);
  els.highlightsView.classList.toggle("hidden", isShelf);
  els.readingStatusSection.classList.toggle("hidden", !isShelf);
  els.ratingFilterSection.classList.toggle("hidden", !isShelf);
  els.shelfOptionsSection.classList.toggle("hidden", !isShelf);
}

function renderViewModeToggle() {
  for (const btn of els.shelfViewModeToggle.querySelectorAll(".view-mode-btn[data-mode]")) {
    btn.classList.toggle("active", btn.dataset.mode === state.shelfViewMode);
  }
  const isGrid = state.shelfViewMode === "grid";
  els.expandAllBtn.classList.toggle("hidden", isGrid);
  els.collapseAllBtn.classList.toggle("hidden", isGrid);
}

async function openBookInKindleWeb(book) {
  if (!book?.asin || book.asin.startsWith("DEMO")) {
    showToast("デモデータのため Kindle Web ページを開けません（同期した Kindle 本ではブラウザで開きます）");
    return;
  }

  const webUrl = buildKindleReaderUrl(book.asin);
  if (typeof chrome !== "undefined" && chrome?.tabs?.create) {
    await chrome.tabs.create({ url: webUrl, active: true });
    return;
  }
  window.open(webUrl, "_blank", "noopener");
}

function renderTreeNodes(
  container,
  nodes,
  { namespace, labelPrefix = "", isActive, onSelect, onDoubleClick = null, tooltipSuffix = "" }
) {
  for (const node of nodes) {
    const nodeKey = `${namespace}:${node.path.toLowerCase()}`;
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && state.collapsedTreeNodes.has(nodeKey);

    const wrapper = document.createElement("div");
    wrapper.className = "tree-node";

    const row = document.createElement("div");
    row.className = "tree-row";
    row.style.setProperty("--depth", String(node.depth));

    if (hasChildren) {
      const caretBtn = document.createElement("button");
      caretBtn.type = "button";
      caretBtn.className = "tree-caret-btn";
      caretBtn.textContent = isCollapsed ? "▶" : "▼";
      caretBtn.title = isCollapsed ? "展開" : "折りたたむ";
      caretBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.collapsedTreeNodes.has(nodeKey)) {
          state.collapsedTreeNodes.delete(nodeKey);
        } else {
          state.collapsedTreeNodes.add(nodeKey);
        }
        renderAll();
      });
      row.appendChild(caretBtn);
    } else {
      const spacer = document.createElement("span");
      spacer.className = "tree-caret-spacer";
      row.appendChild(spacer);
    }

    const labelBtn = document.createElement("button");
    labelBtn.type = "button";
    labelBtn.className = `tree-label-btn${isActive(node.path) ? " active" : ""}`;
    labelBtn.title = tooltipSuffix ? `${node.path}（${tooltipSuffix}）` : node.path;

    const textSpan = document.createElement("span");
    textSpan.className = "tree-label-text";
    textSpan.textContent = `${labelPrefix}${node.name}`;

    const pillSpan = document.createElement("span");
    pillSpan.className = "count-pill";
    pillSpan.textContent = String(node.count);

    labelBtn.append(textSpan, pillSpan);
    labelBtn.addEventListener("click", () => onSelect(node.path));
    if (typeof onDoubleClick === "function") {
      labelBtn.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        onDoubleClick(node.path);
      });
    }

    row.appendChild(labelBtn);
    wrapper.appendChild(row);

    if (hasChildren) {
      const childrenWrap = document.createElement("div");
      childrenWrap.className = `tree-children${isCollapsed ? " collapsed" : ""}`;
      renderTreeNodes(childrenWrap, node.children, {
        namespace,
        labelPrefix,
        isActive,
        onSelect,
        onDoubleClick,
        tooltipSuffix,
      });
      wrapper.appendChild(childrenWrap);
    }

    container.appendChild(wrapper);
  }
}

function renderSidebarSeriesTree() {
  const entries = [];
  let noSeriesCount = 0;
  for (const book of getAllBooksArray()) {
    const effective = getEffectiveSeriesName(book, state.userMeta[book.asin]);
    if (effective) {
      entries.push({ path: effective, itemId: book.asin });
    } else {
      noSeriesCount += 1;
    }
  }

  els.clearSeriesFilterBtn.classList.toggle(
    "hidden",
    !state.selectedSeriesPrefix && !state.noSeriesOnly
  );

  const container = els.seriesTreeList;
  container.replaceChildren();

  const tree = buildHierarchyTree(entries);
  if (tree.length === 0 && noSeriesCount === 0 && !state.noSeriesOnly) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "tree-empty";
    emptyMsg.textContent = "シリーズはまだありません";
    container.appendChild(emptyMsg);
    return;
  }

  if (noSeriesCount > 0 || state.noSeriesOnly) {
    const noSeriesRow = document.createElement("div");
    noSeriesRow.className = "tree-row";
    noSeriesRow.style.setProperty("--depth", "1");

    const spacer = document.createElement("span");
    spacer.className = "tree-caret-spacer";
    const noSeriesBtn = document.createElement("button");
    noSeriesBtn.type = "button";
    noSeriesBtn.className = `tree-label-btn${state.noSeriesOnly ? " active" : ""}`;
    const noSeriesLabel = document.createElement("span");
    noSeriesLabel.className = "tree-label-text";
    noSeriesLabel.textContent = "シリーズなし";
    const noSeriesPill = document.createElement("span");
    noSeriesPill.className = "count-pill";
    noSeriesPill.textContent = String(noSeriesCount);
    noSeriesBtn.append(noSeriesLabel, noSeriesPill);
    noSeriesBtn.addEventListener("click", () => {
      state.noSeriesOnly = !state.noSeriesOnly;
      if (state.noSeriesOnly) state.selectedSeriesPrefix = null;
      resetGridDrilldown();
      renderAll();
    });
    noSeriesRow.append(spacer, noSeriesBtn);
    container.appendChild(noSeriesRow);
  }

  renderTreeNodes(container, tree, {
    namespace: "series",
    isActive: (path) =>
      !state.noSeriesOnly &&
      Boolean(state.selectedSeriesPrefix) &&
      normalizeHierarchyPath(state.selectedSeriesPrefix).toLowerCase() === path.toLowerCase(),
    onSelect: (path) => {
      const isSame =
        !state.noSeriesOnly &&
        Boolean(state.selectedSeriesPrefix) &&
        normalizeHierarchyPath(state.selectedSeriesPrefix).toLowerCase() === path.toLowerCase();
      state.noSeriesOnly = false;
      state.selectedSeriesPrefix = isSame ? null : path;
      resetGridDrilldown();
      renderAll();
    },
  });
}

function renderSidebarTags() {
  const entries = [];
  let untaggedCount = 0;

  for (const book of getAllBooksArray()) {
    const tags = state.userMeta[book.asin]?.tags || [];
    if (tags.length === 0) {
      untaggedCount += 1;
    } else {
      for (const tag of tags) {
        entries.push({ path: tag, itemId: book.asin });
      }
    }
  }

  els.clearTagFilterBtn.classList.toggle(
    "hidden",
    state.selectedTags.size === 0 && !state.untaggedOnly
  );

  const container = els.tagFilterList;
  container.replaceChildren();

  const untaggedRow = document.createElement("div");
  untaggedRow.className = "tree-row";
  untaggedRow.style.setProperty("--depth", "1");

  const spacer = document.createElement("span");
  spacer.className = "tree-caret-spacer";
  const untaggedBtn = document.createElement("button");
  untaggedBtn.type = "button";
  untaggedBtn.className = `tree-label-btn${state.untaggedOnly ? " active" : ""}`;
  const untaggedLabel = document.createElement("span");
  untaggedLabel.className = "tree-label-text";
  untaggedLabel.textContent = "タグなし";
  const untaggedPill = document.createElement("span");
  untaggedPill.className = "count-pill";
  untaggedPill.textContent = String(untaggedCount);
  untaggedBtn.append(untaggedLabel, untaggedPill);
  untaggedBtn.addEventListener("click", () => {
    state.untaggedOnly = !state.untaggedOnly;
    if (state.untaggedOnly) state.selectedTags.clear();
    renderAll();
  });
  untaggedRow.append(spacer, untaggedBtn);
  container.appendChild(untaggedRow);

  const tree = buildHierarchyTree(entries);
  renderTreeNodes(container, tree, {
    namespace: "tag",
    labelPrefix: "# ",
    tooltipSuffix: "ダブルクリックで一括リネーム",
    isActive: (path) => state.selectedTags.has(path),
    onSelect: (path) => {
      state.untaggedOnly = false;
      if (state.selectedTags.has(path)) {
        state.selectedTags.delete(path);
      } else {
        state.selectedTags.add(path);
      }
      renderAll();
    },
    onDoubleClick: async (path) => {
      const input = await openInputDialog({
        title: "タグを一括リネーム",
        description: `「${path}」および配下のサブタグを全書籍で一括変更します（/ で階層指定可）`,
        defaultValue: path,
        placeholder: "新しいタグ名",
        suggestions: collectTagSuggestions(),
      });
      if (input === null) return;
      const nextPath = normalizeHierarchyPath(input);
      if (!nextPath || nextPath === path) return;

      await bulkRenameTagPrefix(path, nextPath);

      const updatedSelected = new Set();
      for (const sel of state.selectedTags) {
        if (matchesHierarchyPrefix(sel, path)) {
          updatedSelected.add(renameHierarchyPrefix(sel, path, nextPath));
        } else {
          updatedSelected.add(sel);
        }
      }
      state.selectedTags = updatedSelected;
      await refreshStateAndRender();
      showToast(`タグ「${path}」を「${nextPath}」に変更しました`);
    },
  });
}

function createBookCoverElement(book, displayTitle = book.title) {
  if (book.coverUrl) {
    const img = document.createElement("img");
    img.className = "book-cover";
    img.src = book.coverUrl;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      const placeholder = createPlaceholderCover(displayTitle);
      img.replaceWith(placeholder);
    });
    return img;
  }
  return createPlaceholderCover(displayTitle);
}

function createPlaceholderCover(title) {
  const div = document.createElement("div");
  div.className = "book-cover-placeholder";
  div.textContent = (title || "BOOK").slice(0, 6);
  return div;
}

function createBookStatusSelect(
  book,
  displayTitle,
  currentStatus,
  { beforeMutate = null } = {}
) {
  const statusSelect = document.createElement("select");
  statusSelect.className = `reading-status-select ${currentStatus || "unset"}`;
  statusSelect.setAttribute("aria-label", `${displayTitle} の読書状態`);
  for (const [val, label] of [
    ["", "未設定"],
    ["reading", READING_STATUS_LABELS.reading],
    ["unread", READING_STATUS_LABELS.unread],
    ["finished", READING_STATUS_LABELS.finished],
    ["paused", READING_STATUS_LABELS.paused],
  ]) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = label;
    statusSelect.appendChild(opt);
  }
  statusSelect.value = currentStatus || "";
  statusSelect.addEventListener("click", (e) => e.stopPropagation());
  statusSelect.addEventListener("dblclick", (e) => e.stopPropagation());
  statusSelect.addEventListener("change", async () => {
    await beforeMutate?.();
    const nextStatus = normalizeReadingStatus(statusSelect.value);
    await updateBookMeta(book.asin, { readingStatus: nextStatus });
    await refreshStateAndRender();
  });
  return statusSelect;
}

function createBookRatingStars(book, currentRating, { beforeMutate = null } = {}) {
  const starsWrap = document.createElement("div");
  starsWrap.className = "rating-stars";
  for (let star = 1; star <= 5; star += 1) {
    const filled = currentRating !== null && star <= currentRating;
    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = `star-btn${filled ? " filled" : ""}`;
    starBtn.textContent = "★";
    starBtn.setAttribute("aria-label", `★${star} を設定`);
    starBtn.title =
      currentRating === star
        ? `★${star}（クリックで評価を解除）`
        : `★${star} に評価`;
    starBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await beforeMutate?.();
      const nextRating = currentRating === star ? null : star;
      await updateBookMeta(book.asin, { rating: nextRating });
      await refreshStateAndRender();
    });
    starsWrap.appendChild(starBtn);
  }
  return starsWrap;
}

function renderBookTagChips(
  tagsRow,
  book,
  meta,
  displayTitle,
  { beforeMutate = null } = {}
) {
  tagsRow.replaceChildren();
  const autoAuthorTagSet = new Set(buildAuthorTags(book.authors));

  for (const tag of meta.tags || []) {
    const chip = document.createElement("span");
    chip.className = `tag-chip ${isAuthorTagPath(tag) ? "author-tag" : "custom-tag"}`;
    chip.title = "ダブルクリックでタグを編集";
    chip.addEventListener("dblclick", async (e) => {
      if (e.target.closest(".tag-remove-btn")) return;
      e.stopPropagation();
      await beforeMutate?.();

      const input = await openInputDialog({
        title: "タグを編集",
        description: `「${displayTitle}」のタグを編集します（/ で階層指定可。空欄で決定すると削除）`,
        defaultValue: tag,
        placeholder: "タグ名",
        suggestions: collectTagSuggestions(),
      });
      if (input === null) return;

      const nextTag = normalizeHierarchyPath(input);
      if (nextTag === tag) return;

      const latestMeta = state.userMeta[book.asin] || meta;
      const nextSuppressed = new Set(latestMeta.suppressedAutoTags || []);
      let nextTags;
      if (!nextTag) {
        nextTags = (latestMeta.tags || []).filter((t) => t !== tag);
        if (autoAuthorTagSet.has(tag)) nextSuppressed.add(tag);
      } else {
        nextTags = (latestMeta.tags || []).map((t) => (t === tag ? nextTag : t));
        if (autoAuthorTagSet.has(tag)) nextSuppressed.add(tag);
      }

      await updateBookMeta(book.asin, {
        tags: nextTags,
        suppressedAutoTags: Array.from(nextSuppressed),
      });
      await refreshStateAndRender();
    });

    const label = document.createElement("span");
    label.textContent = tag;

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "tag-remove-btn";
    rmBtn.textContent = "×";
    rmBtn.title = `タグ「${tag}」を削除`;
    rmBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await beforeMutate?.();
      const latestMeta = state.userMeta[book.asin] || meta;
      const nextTags = (latestMeta.tags || []).filter((t) => t !== tag);
      const nextSuppressed = new Set(latestMeta.suppressedAutoTags || []);
      if (autoAuthorTagSet.has(tag)) {
        nextSuppressed.add(tag);
      }
      await updateBookMeta(book.asin, {
        tags: nextTags,
        suppressedAutoTags: Array.from(nextSuppressed),
      });
      await refreshStateAndRender();
    });

    chip.append(label, rmBtn);
    tagsRow.appendChild(chip);
  }

  const addTagBtn = document.createElement("button");
  addTagBtn.type = "button";
  addTagBtn.className = "chip-add-btn";
  addTagBtn.textContent = "+ タグ";
  addTagBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    await beforeMutate?.();
    const input = await openInputDialog({
      title: "タグを追加",
      description: `「${displayTitle}」に追加するタグを入力（/ で階層指定、カンマ区切りで複数可）`,
      placeholder: "例: 技術/設計, 読書状態/再読したい",
      suggestions: collectTagSuggestions(),
    });
    if (!input) return;
    const additions = input
      .split(/[,、]/)
      .map((s) => normalizeHierarchyPath(s))
      .filter(Boolean);
    if (additions.length === 0) return;
    const latestMeta = state.userMeta[book.asin] || meta;
    await updateBookMeta(book.asin, { tags: [...(latestMeta.tags || []), ...additions] });
    await refreshStateAndRender();
  });
  tagsRow.appendChild(addTagBtn);
}

function updateBookDetailMemoStatus() {
  if (state.bookDetailMemoDirty) {
    els.bookDetailMemoStatus.textContent = "未保存";
    els.bookDetailMemoStatus.classList.add("dirty");
    els.bookDetailMemoSaveBtn.disabled = false;
    return;
  }
  const hasSavedMemo = Boolean(state.userMeta[state.openedBookDetailAsin]?.memo);
  els.bookDetailMemoStatus.textContent = hasSavedMemo ? "保存済み" : "未記入";
  els.bookDetailMemoStatus.classList.remove("dirty");
  els.bookDetailMemoSaveBtn.disabled = true;
}

async function saveBookDetailMemoIfDirty({ silent = false } = {}) {
  const asin = state.openedBookDetailAsin;
  if (!asin || !state.bookDetailMemoDirty) return false;
  const nextMemo = els.bookDetailMemoInput.value.trim();
  state.bookDetailMemoDirty = false;
  updateBookDetailMemoStatus();
  await updateBookMeta(asin, { memo: nextMemo });
  await refreshStateAndRender();
  if (!silent) {
    showToast("読書メモを保存しました");
  }
  return true;
}

function createBookDetailCoverElement(book, displayTitle) {
  const createDetailPlaceholder = () => {
    const div = document.createElement("div");
    div.className = "book-detail-cover-placeholder";
    div.textContent = (displayTitle || "BOOK").slice(0, 14);
    return div;
  };
  if (book.coverUrl) {
    const img = document.createElement("img");
    img.className = "book-detail-cover";
    img.src = book.coverUrl;
    img.alt = "";
    img.addEventListener("error", () => {
      img.replaceWith(createDetailPlaceholder());
    });
    return img;
  }
  return createDetailPlaceholder();
}

function renderBookDetailDialog() {
  const asin = state.openedBookDetailAsin;
  const book = asin ? state.books[asin] : null;
  if (!book) return;

  const meta = state.userMeta[asin] || { tags: [], customSeries: null };
  const displayTitle = getEffectiveTitle(book, meta);
  const syncedTitle = (book.title || book.asin || "").trim();
  const flushMemo = () => saveBookDetailMemoIfDirty({ silent: true });

  els.bookDetailCoverWrap.replaceChildren(createBookDetailCoverElement(book, displayTitle));
  els.bookDetailTitle.textContent = displayTitle;
  if (meta.customTitle && syncedTitle !== displayTitle) {
    els.bookDetailSyncedTitle.textContent = `同期タイトル: ${syncedTitle}`;
    els.bookDetailSyncedTitle.classList.remove("hidden");
  } else {
    els.bookDetailSyncedTitle.textContent = "";
    els.bookDetailSyncedTitle.classList.add("hidden");
  }

  els.bookDetailAuthors.textContent = book.authors?.length ? book.authors.join(" / ") : "著者不明";

  const effectiveSeries = getEffectiveSeriesName(book, meta);
  els.bookDetailSeriesText.textContent = effectiveSeries
    ? `シリーズ: ${effectiveSeries}`
    : "シリーズなし";

  const effectiveVol = getEffectiveVolume(book, meta);
  if (effectiveVol.volumeLabel) {
    els.bookDetailVolumeBadge.textContent = effectiveVol.volumeLabel;
    els.bookDetailVolumeBadge.className = `volume-badge${effectiveVol.isCustomVolume ? " custom" : ""}`;
    els.bookDetailVolumeBadge.classList.remove("hidden");
  } else {
    els.bookDetailVolumeBadge.textContent = "";
    els.bookDetailVolumeBadge.classList.add("hidden");
  }

  const ownershipCategory = getBookOwnershipCategory(book);
  if (ownershipCategory) {
    els.bookDetailOwnershipBadge.textContent = OWNERSHIP_LABELS[ownershipCategory];
    els.bookDetailOwnershipBadge.className = `ownership-badge ${getOwnershipBadgeClass(ownershipCategory)}`;
    els.bookDetailOwnershipBadge.classList.remove("hidden");
  } else {
    els.bookDetailOwnershipBadge.textContent = "";
    els.bookDetailOwnershipBadge.classList.add("hidden");
  }

  const currentStatus = normalizeReadingStatus(meta.readingStatus);
  const currentRating = normalizeRating(meta.rating);
  els.bookDetailStatusRatingRow.replaceChildren(
    createBookStatusSelect(book, displayTitle, currentStatus, { beforeMutate: flushMemo }),
    createBookRatingStars(book, currentRating, { beforeMutate: flushMemo })
  );

  renderBookTagChips(els.bookDetailTagsRow, book, meta, displayTitle, {
    beforeMutate: flushMemo,
  });

  if (!state.bookDetailMemoDirty) {
    els.bookDetailMemoInput.value = meta.memo || "";
  }
  updateBookDetailMemoStatus();

  const highlightList = state.highlights[asin] || [];
  els.bookDetailHighlightsTitle.textContent = `ハイライト (${highlightList.length})`;
  els.bookDetailViewHighlightsBtn.disabled = highlightList.length === 0;
  els.bookDetailHighlightsList.replaceChildren();

  if (highlightList.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "book-detail-highlights-empty";
    emptyMsg.textContent = "この書籍のハイライトはまだありません。";
    els.bookDetailHighlightsList.appendChild(emptyMsg);
    return;
  }

  for (const item of highlightList) {
    const card = document.createElement("article");
    card.className = `highlight-card color-${item.color || "yellow"}`;

    const textEl = document.createElement("p");
    textEl.className = "highlight-text";
    textEl.textContent = item.text || "(ハイライト本文なし)";
    card.appendChild(textEl);

    if (item.note) {
      const noteEl = document.createElement("p");
      noteEl.className = "highlight-note";
      noteEl.textContent = `メモ: ${item.note}`;
      card.appendChild(noteEl);
    }

    const footer = document.createElement("div");
    footer.className = "highlight-footer";

    const locSpan = document.createElement("span");
    locSpan.textContent = item.location || "";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-small btn-ghost";
    copyBtn.textContent = "Markdown コピー";
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(formatHighlightMarkdown(item, book, meta));
      showToast("ハイライトを Markdown 形式でコピーしました");
    });

    footer.append(locSpan, copyBtn);
    card.appendChild(footer);
    els.bookDetailHighlightsList.appendChild(card);
  }
}

function openBookDetailDialog(asin, { focusMemo = false } = {}) {
  if (!asin || !state.books[asin]) return;
  state.openedBookDetailAsin = asin;
  state.bookDetailMemoDirty = false;
  renderBookDetailDialog();
  if (!els.bookDetailDialog.open) {
    els.bookDetailDialog.showModal();
  }
  if (focusMemo) {
    els.bookDetailMemoInput.focus();
  }
}

async function closeBookDetailDialog({ skipSave = false } = {}) {
  if (!skipSave) {
    await saveBookDetailMemoIfDirty({ silent: true });
  }
  state.openedBookDetailAsin = null;
  state.bookDetailMemoDirty = false;
  if (els.bookDetailDialog.open) {
    els.bookDetailDialog.close();
  }
}

function createBookCard(book) {
  const meta = state.userMeta[book.asin] || { tags: [], customSeries: null };
  const highlightList = state.highlights[book.asin] || [];
  const displayTitle = getEffectiveTitle(book, meta);

  const ownershipCategory = getBookOwnershipCategory(book);
  const card = document.createElement("article");
  card.className = `book-card${state.selectedAsins.has(book.asin) ? " selected" : ""}${ownershipCategory === "returned" ? " is-returned" : ""}`;
  card.title = "ダブルクリックで Kindle Cloud Reader (Web) で開く";
  card.addEventListener("dblclick", (e) => {
    if (e.target.closest("button, input, select, a, .tag-chip")) return;
    openBookInKindleWeb(book);
  });

  const coverCol = document.createElement("div");
  coverCol.className = "book-cover-col";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.selectedAsins.has(book.asin);
  checkbox.setAttribute("aria-label", `${displayTitle} を選択`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) {
      state.selectedAsins.add(book.asin);
    } else {
      state.selectedAsins.delete(book.asin);
    }
    card.classList.toggle("selected", checkbox.checked);
    updateBulkBar();
  });

  coverCol.append(createBookCoverElement(book, displayTitle), checkbox);

  const body = document.createElement("div");
  body.className = "book-body";

  const topRow = document.createElement("div");
  topRow.className = "book-top-row";

  const titleEl = document.createElement("h3");
  titleEl.className = "book-title";
  titleEl.textContent = displayTitle;
  titleEl.title = meta.customTitle
    ? `${displayTitle}\n同期タイトル: ${book.title || book.asin}`
    : displayTitle;
  topRow.appendChild(titleEl);

  const effectiveVol = getEffectiveVolume(book, meta);
  if (effectiveVol.volumeLabel) {
    const volBadge = document.createElement("span");
    volBadge.className = `volume-badge${effectiveVol.isCustomVolume ? " custom" : ""}`;
    volBadge.textContent = effectiveVol.volumeLabel;
    if (effectiveVol.isCustomVolume) {
      volBadge.title = "手動設定の巻数";
    }
    topRow.appendChild(volBadge);
  }

  const ownershipBadge = createOwnershipBadgeElement(book);
  if (ownershipBadge) {
    topRow.appendChild(ownershipBadge);
  }

  const authorsEl = document.createElement("div");
  authorsEl.className = "book-authors";
  authorsEl.textContent = book.authors?.length ? book.authors.join(" / ") : "著者不明";
  authorsEl.title = authorsEl.textContent;

  const statusRatingRow = document.createElement("div");
  statusRatingRow.className = "book-status-rating-row";

  const currentStatus = normalizeReadingStatus(meta.readingStatus);
  const statusSelect = createBookStatusSelect(book, displayTitle, currentStatus);
  const currentRating = normalizeRating(meta.rating);
  const starsWrap = createBookRatingStars(book, currentRating);

  statusRatingRow.append(statusSelect, starsWrap);

  const tagsRow = document.createElement("div");
  tagsRow.className = "book-tags";
  renderBookTagChips(tagsRow, book, meta, displayTitle);

  let memoPreviewBtn = null;
  if (meta.memo) {
    memoPreviewBtn = document.createElement("button");
    memoPreviewBtn.type = "button";
    memoPreviewBtn.className = "book-memo-preview";
    memoPreviewBtn.textContent = meta.memo;
    memoPreviewBtn.title = `${meta.memo}\n（クリックしてメモ・詳細を編集）`;
    memoPreviewBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openBookDetailDialog(book.asin, { focusMemo: true });
    });
  }

  const footer = document.createElement("div");
  footer.className = "book-footer";

  const hlBtn = document.createElement("button");
  hlBtn.type = "button";
  hlBtn.className = "btn btn-small btn-secondary";
  hlBtn.textContent = `ハイライト ${highlightList.length} 件`;
  hlBtn.disabled = highlightList.length === 0;
  hlBtn.addEventListener("click", () => {
    state.activeView = "highlights";
    state.highlightBookAsin = book.asin;
    renderAll();
  });

  const detailBtn = document.createElement("button");
  detailBtn.type = "button";
  detailBtn.className = "btn btn-small btn-ghost";
  detailBtn.textContent = "詳細・メモ";
  detailBtn.addEventListener("click", () => {
    openBookDetailDialog(book.asin);
  });

  const seriesBtn = document.createElement("button");
  seriesBtn.type = "button";
  seriesBtn.className = "btn btn-small btn-ghost";
  seriesBtn.textContent =
    meta.customTitle || typeof meta.customSeries === "string" || effectiveVol.isCustomVolume
      ? "タイトル・シリーズ変更"
      : "タイトル・シリーズ編集";
  seriesBtn.addEventListener("click", async () => {
    const result = await openSeriesEditDialog(book, meta);
    if (!result) return;
    await updateBookMeta(book.asin, result);
    await refreshStateAndRender();
  });

  footer.append(hlBtn, detailBtn, seriesBtn);
  if (memoPreviewBtn) {
    body.append(topRow, authorsEl, statusRatingRow, tagsRow, memoPreviewBtn, footer);
  } else {
    body.append(topRow, authorsEl, statusRatingRow, tagsRow, footer);
  }
  card.append(coverCol, body);
  return card;
}

function updateBulkBar() {
  const count = state.selectedAsins.size;
  els.bulkBar.classList.toggle("hidden", count === 0);
  els.bulkSelectedCount.textContent = `${count} 冊選択中`;
}

function computeGroupMetaStats(group) {
  let finishedCount = 0;
  let readingCount = 0;
  let hasAnyStatus = false;
  let ratingSum = 0;
  let ratingCount = 0;

  for (const b of group.books) {
    const m = state.userMeta[b.asin];
    const st = normalizeReadingStatus(m?.readingStatus);
    if (st !== null) {
      hasAnyStatus = true;
      if (st === "finished") finishedCount += 1;
      else if (st === "reading") readingCount += 1;
    }
    const r = normalizeRating(m?.rating);
    if (r !== null) {
      ratingSum += r;
      ratingCount += 1;
    }
  }

  return {
    finishedCount,
    readingCount,
    hasAnyStatus,
    allFinished: group.books.length > 0 && finishedCount === group.books.length,
    ratingCount,
    avgRating: ratingCount > 0 ? ratingSum / ratingCount : 0,
  };
}

function appendSeriesMetaBadges(targetEl, group, stats) {
  const countBadge = document.createElement("span");
  countBadge.className = "series-badge";
  countBadge.textContent = `${group.books.length} 冊`;
  targetEl.appendChild(countBadge);

  if (group.totalHighlights > 0) {
    const hlBadge = document.createElement("span");
    hlBadge.className = "series-badge";
    hlBadge.textContent = `ハイライト ${group.totalHighlights}`;
    targetEl.appendChild(hlBadge);
  }

  if (group.hasCustomSeries) {
    const customBadge = document.createElement("span");
    customBadge.className = "series-badge custom";
    customBadge.textContent = "手動シリーズ";
    targetEl.appendChild(customBadge);
  }

  if ((group.isSeries || group.books.length >= 2) && stats.hasAnyStatus) {
    const progBadge = document.createElement("span");
    progBadge.className = `series-badge read-progress${stats.allFinished ? " complete" : ""}`;
    progBadge.textContent = `読了 ${stats.finishedCount} / ${group.books.length} 冊`;
    progBadge.title =
      stats.readingCount > 0
        ? `読了 ${stats.finishedCount} 冊 / 読書中 ${stats.readingCount} 冊`
        : `読了 ${stats.finishedCount} / ${group.books.length} 冊`;
    targetEl.appendChild(progBadge);
  }

  if ((group.isSeries || group.books.length >= 2) && stats.ratingCount > 0) {
    const avgBadge = document.createElement("span");
    avgBadge.className = "series-badge rating-avg";
    avgBadge.textContent = `★ ${stats.avgRating.toFixed(1)}`;
    avgBadge.title = `評価平均 ★${stats.avgRating.toFixed(2)}（${stats.ratingCount} 冊評価済み）`;
    targetEl.appendChild(avgBadge);
  }
}

function createSeriesActionButtons(group, stats) {
  const actions = document.createElement("div");
  actions.className = "series-actions";

  const addSeriesTagBtn = document.createElement("button");
  addSeriesTagBtn.type = "button";
  addSeriesTagBtn.className = "btn btn-small btn-ghost";
  addSeriesTagBtn.textContent = "一括タグ";
  addSeriesTagBtn.addEventListener("click", async () => {
    const groupLabel = group.isNoSeries ? "シリーズなし" : group.name;
    const tag = await openInputDialog({
      title: "シリーズにタグを一括追加",
      description: `「${groupLabel}」の ${group.books.length} 冊すべてにタグを追加します（/ で階層指定可）`,
      placeholder: "例: ジャンル/漫画",
      suggestions: collectTagSuggestions(),
    });
    const clean = normalizeHierarchyPath(tag || "");
    if (!clean) return;
    await bulkAddTag(
      group.books.map((b) => b.asin),
      clean
    );
    await refreshStateAndRender();
  });
  actions.appendChild(addSeriesTagBtn);

  if (group.isSeries) {
    const renameSeriesBtn = document.createElement("button");
    renameSeriesBtn.type = "button";
    renameSeriesBtn.className = "btn btn-small btn-ghost";
    renameSeriesBtn.textContent = "シリーズ名変更";
    renameSeriesBtn.addEventListener("click", async () => {
      const nextName = await openInputDialog({
        title: "シリーズ名を変更",
        description: "階層パスも変更できます（/ 区切り）。空欄で決定するとシリーズなしにします",
        defaultValue: group.name,
        placeholder: "新しいシリーズ名",
        suggestions: collectSeriesSuggestions(),
      });
      if (nextName === null) return;
      await bulkSetCustomSeries(
        group.books.map((b) => b.asin),
        normalizeHierarchyPath(nextName)
      );
      await refreshStateAndRender();
    });
    actions.appendChild(renameSeriesBtn);
  }

  if (group.isSeries || group.books.length >= 2) {
    const markSeriesBtn = document.createElement("button");
    markSeriesBtn.type = "button";
    markSeriesBtn.className = "btn btn-small btn-ghost";
    markSeriesBtn.textContent = stats.allFinished ? "読了を解除" : "全巻読了";
    markSeriesBtn.addEventListener("click", async () => {
      await bulkSetReadingStatus(
        group.books.map((b) => b.asin),
        stats.allFinished ? null : "finished"
      );
      await refreshStateAndRender();
      showToast(
        stats.allFinished ? "シリーズの読了状態を解除しました" : "シリーズをすべて「読了」にしました"
      );
    });
    actions.appendChild(markSeriesBtn);
  }

  return actions;
}

function createSeriesGroupElement(group) {
  const isCollapsed = group.isSeries && state.collapsedSeries.has(group.key);

  const section = document.createElement("section");
  section.className = `series-group${isCollapsed ? " collapsed" : ""}${group.isNoSeries ? " no-series" : ""}`;

  const header = document.createElement("div");
  header.className = "series-header";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "series-toggle-btn";
  if (group.isSeries) {
    const caret = document.createElement("span");
    caret.className = "series-caret";
    caret.textContent = isCollapsed ? "▶" : "▼";
    toggleBtn.appendChild(caret);
  }

  const firstWithCover = group.books.find((b) => b.coverUrl);
  if (firstWithCover) {
    const miniImg = document.createElement("img");
    miniImg.className = "series-mini-cover";
    miniImg.src = firstWithCover.coverUrl;
    miniImg.alt = "";
    miniImg.loading = "lazy";
    toggleBtn.appendChild(miniImg);
  }

  if (group.parentPath) {
    const crumb = document.createElement("span");
    crumb.className = "series-parent-crumb";
    crumb.textContent = `${group.parentPath} /`;
    toggleBtn.appendChild(crumb);
  }

  const titleSpan = document.createElement("span");
  titleSpan.className = "series-title";
  titleSpan.textContent = group.isNoSeries ? "シリーズなし" : group.leafName || group.name;
  toggleBtn.appendChild(titleSpan);

  const stats = computeGroupMetaStats(group);
  appendSeriesMetaBadges(toggleBtn, group, stats);

  if (group.isSeries) {
    toggleBtn.addEventListener("click", () => {
      if (state.collapsedSeries.has(group.key)) {
        state.collapsedSeries.delete(group.key);
      } else {
        state.collapsedSeries.add(group.key);
      }
      section.classList.toggle("collapsed");
      const caret = toggleBtn.querySelector(".series-caret");
      if (caret) {
        caret.textContent = section.classList.contains("collapsed") ? "▶" : "▼";
      }
    });
  }

  const actions = createSeriesActionButtons(group, stats);
  header.append(toggleBtn, actions);

  const grid = document.createElement("div");
  grid.className = "books-grid";
  for (const book of group.books) {
    grid.appendChild(createBookCard(book));
  }

  section.append(header, grid);
  return section;
}

function getGroupLatestSyncedAt(group) {
  let maxTs = 0;
  for (const b of group?.books || []) {
    const ts = b?.syncedAt || 0;
    if (ts > maxTs) maxTs = ts;
  }
  return maxTs;
}

function createCoverImageOrPlaceholder(book, displayTitle) {
  const createPlaceholder = () => {
    const div = document.createElement("div");
    div.className = "cover-tile-placeholder";
    div.textContent = (displayTitle || "BOOK").slice(0, 14);
    return div;
  };

  if (book?.coverUrl) {
    const img = document.createElement("img");
    img.className = "cover-tile-img";
    img.src = book.coverUrl;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      img.replaceWith(createPlaceholder());
    });
    return img;
  }
  return createPlaceholder();
}

function createBookCoverTile(book, { showInlineControls = false } = {}) {
  const meta = state.userMeta[book.asin] || { tags: [], customSeries: null };
  const displayTitle = getEffectiveTitle(book, meta);

  const ownershipCategory = getBookOwnershipCategory(book);
  const tile = document.createElement("article");
  tile.className = `cover-tile${state.selectedAsins.has(book.asin) ? " selected" : ""}${ownershipCategory === "returned" ? " is-returned" : ""}`;
  tile.title = `${displayTitle}\n（クリックで詳細・メモ / ダブルクリックで Kindle Web で開く）`;
  let clickTimer = null;
  tile.addEventListener("click", (e) => {
    if (e.target.closest("button, input, select, a")) return;
    if (e.detail > 1) {
      if (clickTimer) {
        clearTimeout(clickTimer);
        clickTimer = null;
      }
      return;
    }
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      clickTimer = null;
      openBookDetailDialog(book.asin);
    }, 220);
  });
  tile.addEventListener("dblclick", (e) => {
    if (e.target.closest("button, input, select, a")) return;
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    openBookInKindleWeb(book);
  });

  const media = document.createElement("div");
  media.className = "cover-tile-media";
  media.appendChild(createCoverImageOrPlaceholder(book, displayTitle));

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "cover-tile-check";
  checkbox.checked = state.selectedAsins.has(book.asin);
  checkbox.setAttribute("aria-label", `${displayTitle} を選択`);
  checkbox.addEventListener("click", (e) => e.stopPropagation());
  checkbox.addEventListener("dblclick", (e) => e.stopPropagation());
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) {
      state.selectedAsins.add(book.asin);
    } else {
      state.selectedAsins.delete(book.asin);
    }
    tile.classList.toggle("selected", checkbox.checked);
    updateBulkBar();
  });
  media.appendChild(checkbox);

  const effectiveVol = getEffectiveVolume(book, meta);
  if (effectiveVol.volumeLabel) {
    const volBadge = document.createElement("span");
    volBadge.className = "cover-vol-badge";
    volBadge.textContent = effectiveVol.volumeLabel;
    media.appendChild(volBadge);
  }

  const currentStatus = normalizeReadingStatus(meta.readingStatus);
  const currentRating = normalizeRating(meta.rating);
  const hasMemo = Boolean(meta.memo);
  const showOwnershipPill =
    ownershipCategory === "prime" ||
    ownershipCategory === "kindle_unlimited" ||
    ownershipCategory === "returned";

  if (
    showOwnershipPill ||
    (!showInlineControls && (currentStatus !== null || currentRating !== null || hasMemo))
  ) {
    const bottomBadges = document.createElement("div");
    bottomBadges.className = "cover-bottom-badges";
    if (showOwnershipPill) {
      const ownershipPill = document.createElement("span");
      ownershipPill.className = `cover-ownership-pill ${getOwnershipBadgeClass(ownershipCategory)}`;
      ownershipPill.textContent = OWNERSHIP_LABELS[ownershipCategory];
      bottomBadges.appendChild(ownershipPill);
    }
    if (!showInlineControls && currentStatus !== null) {
      const statusPill = document.createElement("span");
      statusPill.className = `cover-status-pill ${currentStatus}`;
      statusPill.textContent = READING_STATUS_LABELS[currentStatus];
      bottomBadges.appendChild(statusPill);
    }
    if (!showInlineControls && hasMemo) {
      const memoPill = document.createElement("span");
      memoPill.className = "cover-memo-pill";
      memoPill.textContent = "メモ";
      memoPill.title = meta.memo;
      bottomBadges.appendChild(memoPill);
    }
    if (!showInlineControls && currentRating !== null) {
      const ratingPill = document.createElement("span");
      ratingPill.className = "cover-rating-pill";
      ratingPill.textContent = `★${currentRating}`;
      bottomBadges.appendChild(ratingPill);
    }
    media.appendChild(bottomBadges);
  }

  const titleEl = document.createElement("h3");
  titleEl.className = "cover-tile-title";
  titleEl.textContent = displayTitle;
  titleEl.title = meta.customTitle
    ? `${displayTitle}\n同期タイトル: ${book.title || book.asin}`
    : displayTitle;

  const subEl = document.createElement("div");
  subEl.className = "cover-tile-sub";
  subEl.textContent = book.authors?.length ? book.authors.join(" / ") : "著者不明";
  subEl.title = subEl.textContent;

  tile.append(media, titleEl, subEl);

  if (showInlineControls) {
    const controls = document.createElement("div");
    controls.className = "cover-tile-controls";

    const topControls = document.createElement("div");
    topControls.className = "cover-tile-controls-top";
    const statusSelect = createBookStatusSelect(book, displayTitle, currentStatus);

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-ghost cover-edit-btn";
    editBtn.textContent = "編集";
    editBtn.title = "タイトル・シリーズ・巻数を編集";
    editBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const result = await openSeriesEditDialog(book, meta);
      if (!result) return;
      await updateBookMeta(book.asin, result);
      await refreshStateAndRender();
    });

    topControls.append(statusSelect, editBtn);
    const starsWrap = createBookRatingStars(book, currentRating);
    controls.append(topControls, starsWrap);
    tile.appendChild(controls);
  }

  return tile;
}

function resetGridDrilldown() {
  state.openedGridFolderPath = null;
  state.openedGridSeriesKey = null;
}

function collectFolderBooks(folderNode) {
  if (!folderNode) return [];
  const books = [];
  for (const group of folderNode.groups || []) {
    for (const book of group.books || []) {
      books.push(book);
    }
  }
  for (const child of folderNode.children || []) {
    books.push(...collectFolderBooks(child));
  }
  return books;
}

function getParentGridFolderPath(currentPath, basePath = "") {
  const parent = getParentHierarchyPath(currentPath);
  const normBase = normalizeHierarchyPath(basePath);
  if (
    !parent ||
    (normBase && parent.toLowerCase() === normBase.toLowerCase()) ||
    splitHierarchyPath(parent).length <= splitHierarchyPath(normBase).length
  ) {
    return null;
  }
  return parent;
}

function createDrilldownBreadcrumbs(parentPath, basePath = "", { onNavigate }) {
  const baseSegs = splitHierarchyPath(basePath);
  const parentSegs = splitHierarchyPath(parentPath);

  const nav = document.createElement("nav");
  nav.className = "drilldown-breadcrumb";
  nav.setAttribute("aria-label", "階層パンくず");

  const items = [
    {
      label: baseSegs.length > 0 ? baseSegs[baseSegs.length - 1] : "本棚",
      targetPath: null,
    },
  ];

  for (let i = baseSegs.length; i < parentSegs.length; i += 1) {
    items.push({
      label: parentSegs[i],
      targetPath: parentSegs.slice(0, i + 1).join("/"),
    });
  }

  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "drilldown-crumb-btn";
    btn.textContent = item.label;
    btn.addEventListener("click", () => onNavigate(item.targetPath));

    const sep = document.createElement("span");
    sep.className = "drilldown-crumb-sep";
    sep.textContent = "/";

    nav.append(btn, sep);
  }

  return nav;
}

function createFolderStackTile(folderNode) {
  const allBooks = collectFolderBooks(folderNode);
  const repBook = allBooks.find((b) => b.coverUrl) || allBooks[0];
  const stats = computeGroupMetaStats({ books: allBooks });
  const seriesCount = countFolderSeriesGroups(folderNode);

  const tile = document.createElement("article");
  tile.className = "cover-tile is-stack";
  tile.title = `${folderNode.path}（${folderNode.totalBooks} 冊）\nクリックして階層を開く`;
  tile.addEventListener("click", () => {
    state.openedGridFolderPath = folderNode.path;
    state.openedGridSeriesKey = null;
    renderShelfView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  const media = document.createElement("div");
  media.className = "cover-tile-media";
  media.appendChild(createCoverImageOrPlaceholder(repBook, folderNode.name));

  const countBadge = document.createElement("span");
  countBadge.className = "cover-stack-count";
  countBadge.textContent = `${folderNode.totalBooks} 冊`;
  media.appendChild(countBadge);

  if (stats.hasAnyStatus || stats.ratingCount > 0) {
    const bottomBadges = document.createElement("div");
    bottomBadges.className = "cover-bottom-badges";
    if (stats.hasAnyStatus) {
      const statusPill = document.createElement("span");
      statusPill.className = `cover-status-pill ${stats.allFinished ? "finished" : "reading"}`;
      statusPill.textContent = stats.allFinished
        ? "全巻読了"
        : `読了 ${stats.finishedCount}/${allBooks.length}`;
      bottomBadges.appendChild(statusPill);
    }
    if (stats.ratingCount > 0) {
      const ratingPill = document.createElement("span");
      ratingPill.className = "cover-rating-pill";
      ratingPill.textContent = `★${stats.avgRating.toFixed(1)}`;
      bottomBadges.appendChild(ratingPill);
    }
    media.appendChild(bottomBadges);
  }

  const titleEl = document.createElement("h3");
  titleEl.className = "cover-tile-title";
  titleEl.textContent = folderNode.name;
  titleEl.title = folderNode.path;

  const subEl = document.createElement("div");
  subEl.className = "cover-tile-sub";
  const subParts = [`${folderNode.totalBooks} 冊`];
  if (seriesCount > 0) {
    subParts.push(`${seriesCount} シリーズ`);
  }
  if (folderNode.totalHighlights > 0) {
    subParts.push(`ハイライト ${folderNode.totalHighlights}`);
  }
  subEl.textContent = subParts.join(" ・ ");
  subEl.title = subEl.textContent;

  tile.append(media, titleEl, subEl);
  return tile;
}

function createSeriesStackTile(group, { currentFolderPath = "" } = {}) {
  const repBook = group.books.find((b) => b.coverUrl) || group.books[0];
  const seriesLabel = group.leafName || group.name;
  const stats = computeGroupMetaStats(group);

  const tile = document.createElement("article");
  tile.className = "cover-tile is-stack";
  tile.title = `${group.name}（${group.books.length} 冊）\nクリックして巻一覧を開く`;
  tile.addEventListener("click", () => {
    state.openedGridSeriesKey = group.key;
    renderShelfView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  const media = document.createElement("div");
  media.className = "cover-tile-media";
  media.appendChild(createCoverImageOrPlaceholder(repBook, seriesLabel));

  const countBadge = document.createElement("span");
  countBadge.className = "cover-stack-count";
  countBadge.textContent = `${group.books.length} 冊`;
  media.appendChild(countBadge);

  if (stats.hasAnyStatus || stats.ratingCount > 0) {
    const bottomBadges = document.createElement("div");
    bottomBadges.className = "cover-bottom-badges";
    if (stats.hasAnyStatus) {
      const statusPill = document.createElement("span");
      statusPill.className = `cover-status-pill ${stats.allFinished ? "finished" : "reading"}`;
      statusPill.textContent = stats.allFinished
        ? "全巻読了"
        : `読了 ${stats.finishedCount}/${group.books.length}`;
      bottomBadges.appendChild(statusPill);
    }
    if (stats.ratingCount > 0) {
      const ratingPill = document.createElement("span");
      ratingPill.className = "cover-rating-pill";
      ratingPill.textContent = `★${stats.avgRating.toFixed(1)}`;
      bottomBadges.appendChild(ratingPill);
    }
    media.appendChild(bottomBadges);
  }

  const titleEl = document.createElement("h3");
  titleEl.className = "cover-tile-title";
  titleEl.textContent = seriesLabel;
  titleEl.title = group.name;

  const subEl = document.createElement("div");
  subEl.className = "cover-tile-sub";
  const subParts = [`${group.books.length} 冊`];
  if (group.totalHighlights > 0) {
    subParts.push(`ハイライト ${group.totalHighlights}`);
  }
  if (
    group.parentPath &&
    group.parentPath.toLowerCase() !== normalizeHierarchyPath(currentFolderPath).toLowerCase()
  ) {
    subParts.push(group.parentPath);
  }
  subEl.textContent = subParts.join(" ・ ");
  subEl.title = subEl.textContent;

  tile.append(media, titleEl, subEl);
  return tile;
}

function appendCoverGroupItems(gridEl, group, { currentFolderPath = "" } = {}) {
  if (group.isNoSeries) {
    for (const book of group.books) {
      gridEl.appendChild(createBookCoverTile(book));
    }
    return;
  }
  if (!group.isSeries && group.books.length === 1) {
    gridEl.appendChild(createBookCoverTile(group.books[0]));
    return;
  }
  gridEl.appendChild(createSeriesStackTile(group, { currentFolderPath }));
}

function renderCoverGridLevel(
  gridEl,
  folderNode,
  sortBy = state.shelfSort,
  { showDirectBookControls = false } = {}
) {
  const entries = [];
  const normFolderPath = normalizeHierarchyPath(folderNode?.path || "").toLowerCase();

  for (const child of folderNode?.children || []) {
    const childBooks = collectFolderBooks(child);
    const childStats = computeGroupMetaStats({ books: childBooks });
    let metric = 0;
    if (sortBy === "bookCount") metric = child.totalBooks || 0;
    else if (sortBy === "highlightCount") metric = child.totalHighlights || 0;
    else if (sortBy === "syncedAt") metric = child.latestSyncedAt || 0;
    else if (sortBy === "rating") metric = childStats.avgRating || 0;

    entries.push({
      kind: "folder",
      node: child,
      name: child.name || "",
      isNoSeries: false,
      metric,
    });
  }

  for (const group of folderNode?.groups || []) {
    if (group.isNoSeries) {
      for (const book of group.books || []) {
        const meta = state.userMeta[book.asin];
        let metric = 0;
        if (sortBy === "bookCount") metric = 1;
        else if (sortBy === "highlightCount") metric = state.highlights[book.asin]?.length || 0;
        else if (sortBy === "syncedAt") metric = book.syncedAt || 0;
        else if (sortBy === "rating") metric = normalizeRating(meta?.rating) || 0;

        entries.push({
          kind: "book",
          book,
          name: getEffectiveTitle(book, meta),
          isNoSeries: true,
          metric,
        });
      }
      continue;
    }

    const isDirectFolderGroup =
      Boolean(normFolderPath) &&
      normalizeHierarchyPath(group.name).toLowerCase() === normFolderPath;
    if (isDirectFolderGroup) {
      for (const book of group.books || []) {
        const meta = state.userMeta[book.asin];
        let metric = 0;
        if (sortBy === "bookCount") metric = 1;
        else if (sortBy === "highlightCount") metric = state.highlights[book.asin]?.length || 0;
        else if (sortBy === "syncedAt") metric = book.syncedAt || 0;
        else if (sortBy === "rating") metric = normalizeRating(meta?.rating) || 0;

        entries.push({
          kind: "directBook",
          book,
          name: getEffectiveTitle(book, meta),
          isNoSeries: false,
          metric,
        });
      }
      continue;
    }

    let metric = 0;
    if (sortBy === "bookCount") metric = group.books.length;
    else if (sortBy === "highlightCount") metric = group.totalHighlights || 0;
    else if (sortBy === "syncedAt") metric = getGroupLatestSyncedAt(group);
    else if (sortBy === "rating") metric = group.avgRating || 0;

    entries.push({
      kind: "group",
      node: group,
      name: group.leafName || group.name || "",
      isNoSeries: false,
      metric,
    });
  }

  entries.sort((a, b) => {
    if (sortBy === "seriesName") {
      if (a.isNoSeries !== b.isNoSeries) return a.isNoSeries ? 1 : -1;
      return compareJapaneseNatural(a.name, b.name);
    }
    if (b.metric !== a.metric) {
      return b.metric - a.metric;
    }
    if (a.isNoSeries !== b.isNoSeries) return a.isNoSeries ? 1 : -1;
    return compareJapaneseNatural(a.name, b.name);
  });

  for (const entry of entries) {
    if (entry.kind === "folder") {
      gridEl.appendChild(createFolderStackTile(entry.node));
    } else if (entry.kind === "group") {
      appendCoverGroupItems(gridEl, entry.node, { currentFolderPath: folderNode?.path || "" });
    } else if (entry.kind === "directBook") {
      gridEl.appendChild(
        createBookCoverTile(entry.book, { showInlineControls: showDirectBookControls })
      );
    } else {
      gridEl.appendChild(createBookCoverTile(entry.book));
    }
  }
}

function renderFolderDrilldownView(container, folderNode, { baseFolder, sortBy = state.shelfSort }) {
  const allBooks = collectFolderBooks(folderNode);
  const stats = computeGroupMetaStats({ books: allBooks });
  const basePath = baseFolder?.path || "";
  const parentFolderPath = getParentGridFolderPath(folderNode.path, basePath);

  const header = document.createElement("div");
  header.className = "series-drilldown-header";

  const left = document.createElement("div");
  left.className = "series-drilldown-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn btn-small btn-secondary";
  backBtn.textContent = parentFolderPath === null && !basePath ? "← 本棚に戻る" : "← 戻る";
  backBtn.addEventListener("click", () => {
    state.openedGridFolderPath = parentFolderPath;
    state.openedGridSeriesKey = null;
    renderShelfView();
  });
  left.appendChild(backBtn);

  left.appendChild(
    createDrilldownBreadcrumbs(getParentHierarchyPath(folderNode.path), basePath, {
      onNavigate: (targetPath) => {
        state.openedGridFolderPath = targetPath;
        state.openedGridSeriesKey = null;
        renderShelfView();
      },
    })
  );

  const titleEl = document.createElement("h2");
  titleEl.className = "series-drilldown-title";
  titleEl.textContent = folderNode.name;
  left.appendChild(titleEl);

  const countBadge = document.createElement("span");
  countBadge.className = "series-badge";
  countBadge.textContent = `${folderNode.totalBooks} 冊`;
  left.appendChild(countBadge);

  if (folderNode.totalHighlights > 0) {
    const hlBadge = document.createElement("span");
    hlBadge.className = "series-badge";
    hlBadge.textContent = `ハイライト ${folderNode.totalHighlights}`;
    left.appendChild(hlBadge);
  }

  if (stats.hasAnyStatus) {
    const progBadge = document.createElement("span");
    progBadge.className = `series-badge read-progress${stats.allFinished ? " complete" : ""}`;
    progBadge.textContent = `読了 ${stats.finishedCount} / ${allBooks.length} 冊`;
    left.appendChild(progBadge);
  }

  if (stats.ratingCount > 0) {
    const avgBadge = document.createElement("span");
    avgBadge.className = "series-badge rating-avg";
    avgBadge.textContent = `★ ${stats.avgRating.toFixed(1)}`;
    left.appendChild(avgBadge);
  }

  const actions = document.createElement("div");
  actions.className = "series-actions";

  const addFolderTagBtn = document.createElement("button");
  addFolderTagBtn.type = "button";
  addFolderTagBtn.className = "btn btn-small btn-ghost";
  addFolderTagBtn.textContent = "一括タグ";
  addFolderTagBtn.addEventListener("click", async () => {
    const tag = await openInputDialog({
      title: "階層フォルダにタグを一括追加",
      description: `「${folderNode.path}」配下の ${folderNode.allAsins.length} 冊すべてにタグを追加します（/ で階層指定可）`,
      placeholder: "例: 技術/基礎",
      suggestions: collectTagSuggestions(),
    });
    const clean = normalizeHierarchyPath(tag || "");
    if (!clean) return;
    await bulkAddTag(folderNode.allAsins, clean);
    await refreshStateAndRender();
  });

  const renameFolderBtn = document.createElement("button");
  renameFolderBtn.type = "button";
  renameFolderBtn.className = "btn btn-small btn-ghost";
  renameFolderBtn.textContent = "階層名変更";
  renameFolderBtn.addEventListener("click", async () => {
    const nextPrefix = await openInputDialog({
      title: "シリーズ階層名を変更",
      description: `「${folderNode.path}」および配下の階層パスを一括変更します（空欄でこの階層を外す）`,
      defaultValue: folderNode.path,
      placeholder: "例: 技術書/ソフトウェア",
      suggestions: collectSeriesSuggestions(),
    });
    if (nextPrefix === null) return;
    await bulkRenameSeriesPrefix(folderNode.path, nextPrefix);
    state.openedGridFolderPath = normalizeHierarchyPath(nextPrefix) || null;
    await refreshStateAndRender();
  });

  const markFolderBtn = document.createElement("button");
  markFolderBtn.type = "button";
  markFolderBtn.className = "btn btn-small btn-ghost";
  markFolderBtn.textContent = stats.allFinished ? "読了を解除" : "全巻読了";
  markFolderBtn.addEventListener("click", async () => {
    await bulkSetReadingStatus(
      folderNode.allAsins,
      stats.allFinished ? null : "finished"
    );
    await refreshStateAndRender();
    showToast(
      stats.allFinished ? "階層の読了状態を解除しました" : "階層内の書籍をすべて「読了」にしました"
    );
  });

  actions.append(addFolderTagBtn, renameFolderBtn, markFolderBtn);
  header.append(left, actions);

  const grid = document.createElement("div");
  grid.className = "cover-grid";
  renderCoverGridLevel(grid, folderNode, sortBy, { showDirectBookControls: true });

  container.append(header, grid);
}

function renderSeriesDrilldownView(container, group, { baseFolder = null } = {}) {
  const stats = computeGroupMetaStats(group);
  const basePath = baseFolder?.path || "";

  const header = document.createElement("div");
  header.className = "series-drilldown-header";

  const left = document.createElement("div");
  left.className = "series-drilldown-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn btn-small btn-secondary";
  backBtn.textContent = state.openedGridFolderPath ? "← 戻る" : "← 本棚に戻る";
  backBtn.addEventListener("click", () => {
    state.openedGridSeriesKey = null;
    renderShelfView();
  });
  left.appendChild(backBtn);

  if (
    group.parentPath &&
    splitHierarchyPath(group.parentPath).length > splitHierarchyPath(basePath).length
  ) {
    left.appendChild(
      createDrilldownBreadcrumbs(group.parentPath, basePath, {
        onNavigate: (targetPath) => {
          state.openedGridSeriesKey = null;
          state.openedGridFolderPath = targetPath;
          renderShelfView();
        },
      })
    );
  }

  const titleEl = document.createElement("h2");
  titleEl.className = "series-drilldown-title";
  titleEl.textContent = group.isNoSeries ? "シリーズなし" : group.leafName || group.name;
  left.appendChild(titleEl);

  appendSeriesMetaBadges(left, group, stats);

  const actions = createSeriesActionButtons(group, stats);
  header.append(left, actions);

  const grid = document.createElement("div");
  grid.className = "cover-grid drilldown-grid";
  for (const book of group.books) {
    grid.appendChild(createBookCoverTile(book, { showInlineControls: true }));
  }

  container.append(header, grid);
}

function createSeriesFolderElement(folder, sortBy = state.shelfSort) {
  const folderKey = folder.path.toLowerCase();
  const isCollapsed = state.collapsedSeriesFolders.has(folderKey);

  const section = document.createElement("section");
  section.className = `series-folder${isCollapsed ? " collapsed" : ""}`;

  const header = document.createElement("div");
  header.className = "series-folder-header";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "series-toggle-btn";

  const caret = document.createElement("span");
  caret.className = "series-caret";
  caret.textContent = isCollapsed ? "▶" : "▼";

  const titleSpan = document.createElement("span");
  titleSpan.className = "series-folder-title";
  titleSpan.textContent = folder.name;

  const countBadge = document.createElement("span");
  countBadge.className = "series-badge";
  countBadge.textContent = `${folder.totalBooks} 冊`;

  toggleBtn.append(caret, titleSpan, countBadge);

  if (folder.totalHighlights > 0) {
    const hlBadge = document.createElement("span");
    hlBadge.className = "series-badge";
    hlBadge.textContent = `ハイライト ${folder.totalHighlights}`;
    toggleBtn.appendChild(hlBadge);
  }

  toggleBtn.addEventListener("click", () => {
    if (state.collapsedSeriesFolders.has(folderKey)) {
      state.collapsedSeriesFolders.delete(folderKey);
    } else {
      state.collapsedSeriesFolders.add(folderKey);
    }
    section.classList.toggle("collapsed");
    caret.textContent = section.classList.contains("collapsed") ? "▶" : "▼";
  });

  const actions = document.createElement("div");
  actions.className = "series-actions";

  const addFolderTagBtn = document.createElement("button");
  addFolderTagBtn.type = "button";
  addFolderTagBtn.className = "btn btn-small btn-ghost";
  addFolderTagBtn.textContent = "一括タグ";
  addFolderTagBtn.addEventListener("click", async () => {
    const tag = await openInputDialog({
      title: "階層フォルダにタグを一括追加",
      description: `「${folder.path}」配下の ${folder.allAsins.length} 冊すべてにタグを追加します（/ で階層指定可）`,
      placeholder: "例: 技術/基礎",
      suggestions: collectTagSuggestions(),
    });
    const clean = normalizeHierarchyPath(tag || "");
    if (!clean) return;
    await bulkAddTag(folder.allAsins, clean);
    await refreshStateAndRender();
  });

  const renameFolderBtn = document.createElement("button");
  renameFolderBtn.type = "button";
  renameFolderBtn.className = "btn btn-small btn-ghost";
  renameFolderBtn.textContent = "階層名変更";
  renameFolderBtn.addEventListener("click", async () => {
    const nextPrefix = await openInputDialog({
      title: "シリーズ階層名を変更",
      description: `「${folder.path}」および配下の階層パスを一括変更します（空欄でこの階層を外す）`,
      defaultValue: folder.path,
      placeholder: "例: 技術書/ソフトウェア",
      suggestions: collectSeriesSuggestions(),
    });
    if (nextPrefix === null) return;
    await bulkRenameSeriesPrefix(folder.path, nextPrefix);
    await refreshStateAndRender();
  });

  actions.append(addFolderTagBtn, renameFolderBtn);
  header.append(toggleBtn, actions);

  const body = document.createElement("div");
  body.className = "series-folder-body";
  renderFolderTreeContent(body, folder, sortBy);

  section.append(header, body);
  return section;
}

function getTreeItemSortMetric(item, kind, sortBy) {
  if (sortBy === "syncedAt") {
    return kind === "folder" ? item.latestSyncedAt || 0 : getGroupLatestSyncedAt(item);
  }
  if (sortBy === "bookCount") {
    return kind === "folder" ? item.totalBooks || 0 : item.books.length;
  }
  if (sortBy === "highlightCount") {
    return kind === "folder" ? item.totalHighlights || 0 : item.totalHighlights || 0;
  }
  if (sortBy === "rating") {
    return kind === "folder" ? item.maxRating || 0 : item.avgRating || 0;
  }
  return 0;
}

function renderFolderTreeContent(container, folderNode, sortBy = state.shelfSort) {
  if (sortBy === "seriesName") {
    for (const childFolder of folderNode.children || []) {
      container.appendChild(createSeriesFolderElement(childFolder, sortBy));
    }
    for (const group of folderNode.groups || []) {
      container.appendChild(createSeriesGroupElement(group));
    }
    return;
  }

  const entries = [
    ...(folderNode.children || []).map((node) => ({
      kind: "folder",
      node,
      name: node.name || "",
      metric: getTreeItemSortMetric(node, "folder", sortBy),
    })),
    ...(folderNode.groups || []).map((node) => ({
      kind: "group",
      node,
      name: node.isNoSeries ? "" : node.leafName || node.name || "",
      metric: getTreeItemSortMetric(node, "group", sortBy),
    })),
  ];

  entries.sort((a, b) => {
    if (b.metric !== a.metric) {
      return b.metric - a.metric;
    }
    if (a.kind !== b.kind) {
      return a.kind === "folder" ? -1 : 1;
    }
    return compareJapaneseNatural(a.name, b.name);
  });

  for (const entry of entries) {
    if (entry.kind === "folder") {
      container.appendChild(createSeriesFolderElement(entry.node, sortBy));
    } else {
      container.appendChild(createSeriesGroupElement(entry.node));
    }
  }
}

function renderShelfView() {
  updateBulkBar();
  const query = state.shelfSearch.trim().toLowerCase();

  const allBooks = getAllBooksArray();
  const filteredBooks = allBooks.filter((book) => {
    if (!bookMatchesSeriesFilter(book)) return false;
    if (!bookMatchesTagFilter(book.asin)) return false;
    if (!bookMatchesReadingStatus(book)) return false;
    if (!bookMatchesRatingFilter(book)) return false;
    if (!bookMatchesOwnershipFilter(book)) return false;
    if (state.onlyWithHighlights && !(state.highlights[book.asin]?.length > 0)) {
      return false;
    }
    if (query) {
      const meta = state.userMeta[book.asin];
      const hay = [
        getEffectiveTitle(book, meta),
        book.title,
        ...(book.authors || []),
        book.autoSeries || "",
        getEffectiveSeriesName(book, meta),
        meta?.customSeries || "",
        meta?.memo || "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  let groups = groupBooksBySeries(filteredBooks, state.userMeta, state.highlights);
  if (state.onlySeries) {
    groups = groups.filter((g) => g.isSeries);
  }
  for (const g of groups) {
    let sum = 0;
    let count = 0;
    for (const b of g.books) {
      const r = normalizeRating(state.userMeta[b.asin]?.rating);
      if (r !== null) {
        sum += r;
        count += 1;
      }
    }
    g.avgRating = count > 0 ? sum / count : 0;
  }

  groups.sort((a, b) => {
    if (state.shelfSort === "bookCount") {
      return b.books.length - a.books.length || compareJapaneseNatural(a.name, b.name);
    }
    if (state.shelfSort === "highlightCount") {
      return b.totalHighlights - a.totalHighlights || compareJapaneseNatural(a.name, b.name);
    }
    if (state.shelfSort === "syncedAt") {
      return (
        getGroupLatestSyncedAt(b) - getGroupLatestSyncedAt(a) ||
        compareJapaneseNatural(a.name, b.name)
      );
    }
    if (state.shelfSort === "rating") {
      return (b.avgRating || 0) - (a.avgRating || 0) || compareJapaneseNatural(a.name, b.name);
    }
    if (a.isNoSeries !== b.isNoSeries) {
      return a.isNoSeries ? 1 : -1;
    }
    return compareJapaneseNatural(a.name, b.name);
  });

  if (state.shelfSort === "syncedAt" || state.shelfSort === "rating") {
    for (const group of groups) {
      if (group.isNoSeries && group.books.length > 1) {
        if (state.shelfSort === "rating") {
          group.books.sort(
            (a, b) =>
              (normalizeRating(state.userMeta[b.asin]?.rating) || 0) -
                (normalizeRating(state.userMeta[a.asin]?.rating) || 0) ||
              compareJapaneseNatural(
                getEffectiveTitle(a, state.userMeta[a.asin]),
                getEffectiveTitle(b, state.userMeta[b.asin])
              )
          );
        } else {
          group.books.sort(
            (a, b) =>
              (b.syncedAt || 0) - (a.syncedAt || 0) ||
              compareJapaneseNatural(
                getEffectiveTitle(a, state.userMeta[a.asin]),
                getEffectiveTitle(b, state.userMeta[b.asin])
              )
          );
        }
      }
    }
  }

  const container = els.shelfListContainer;
  container.replaceChildren();

  if (allBooks.length === 0) {
    resetGridDrilldown();
    state.currentGridBasePath = "";
    renderViewModeToggle();
    container.appendChild(createEmptyLibraryState());
    return;
  }

  if (groups.length === 0) {
    resetGridDrilldown();
    state.currentGridBasePath = "";
    renderViewModeToggle();
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "条件に一致する書籍がありません";
    const p = document.createElement("p");
    p.textContent = "検索キーワードやシリーズ・タグフィルタ、表示オプションを見直してください。";
    empty.append(h3, p);
    container.appendChild(empty);
    return;
  }

  if (state.shelfViewMode === "grid") {
    const folderTree = buildSeriesFolderTree(groups, { sortBy: state.shelfSort });
    const baseFolder = state.selectedSeriesPrefix
      ? findSeriesFolderNode(folderTree, state.selectedSeriesPrefix, { exact: false }) || folderTree
      : folderTree;
    state.currentGridBasePath = baseFolder.path || "";

    let activeFolder = baseFolder;
    if (state.openedGridFolderPath) {
      const candidate = findSeriesFolderNode(folderTree, state.openedGridFolderPath, { exact: true });
      if (
        candidate &&
        candidate.depth > baseFolder.depth &&
        (!baseFolder.path || matchesHierarchyPrefix(candidate.path, baseFolder.path))
      ) {
        activeFolder = candidate;
      } else {
        state.openedGridFolderPath = null;
      }
    }

    if (state.openedGridSeriesKey) {
      const openedGroup = groups.find((g) => g.key === state.openedGridSeriesKey);
      if (openedGroup) {
        renderViewModeToggle();
        renderSeriesDrilldownView(container, openedGroup, { baseFolder });
        return;
      }
      state.openedGridSeriesKey = null;
    }

    renderViewModeToggle();
    if (activeFolder !== baseFolder) {
      renderFolderDrilldownView(container, activeFolder, {
        baseFolder,
        sortBy: state.shelfSort,
      });
      return;
    }

    const grid = document.createElement("div");
    grid.className = "cover-grid";
    renderCoverGridLevel(grid, baseFolder, state.shelfSort);
    container.appendChild(grid);
    return;
  }

  renderViewModeToggle();
  const folderTree = buildSeriesFolderTree(groups, { sortBy: state.shelfSort });
  renderFolderTreeContent(container, folderTree, state.shelfSort);
}

function createEmptyLibraryState() {
  const empty = document.createElement("div");
  empty.className = "empty-state";

  const h3 = document.createElement("h3");
  h3.textContent = "まだ書籍データがありません";

  const p = document.createElement("p");
  p.textContent =
    "ブラウザで Kindle（read.amazon.co.jp）にログインした状態で「ハイライト同期」または「蔵書同期」を押すと読み込みが始まります。";

  const actions = document.createElement("div");
  actions.className = "empty-actions";

  const nbBtn = document.createElement("button");
  nbBtn.type = "button";
  nbBtn.className = "btn btn-primary";
  nbBtn.textContent = "ハイライト同期を始める";
  nbBtn.addEventListener("click", () => startSync("notebook"));

  const libBtn = document.createElement("button");
  libBtn.type = "button";
  libBtn.className = "btn btn-secondary";
  libBtn.textContent = "蔵書同期を始める";
  libBtn.addEventListener("click", () => startSync("library", { forceFullSync: false }));

  actions.append(nbBtn, libBtn);
  empty.append(h3, p, actions);
  return empty;
}

function populateHighlightBookOptions() {
  const select = els.highlightBookSelect;
  const currentVal = state.highlightBookAsin;
  select.replaceChildren();

  const allOpt = document.createElement("option");
  allOpt.value = "";
  allOpt.textContent = "すべての書籍";
  select.appendChild(allOpt);

  const booksWithHighlights = getAllBooksArray()
    .filter((b) => (state.highlights[b.asin]?.length || 0) > 0)
    .sort((a, b) =>
      compareJapaneseNatural(
        getEffectiveTitle(a, state.userMeta[a.asin]),
        getEffectiveTitle(b, state.userMeta[b.asin])
      )
    );

  for (const book of booksWithHighlights) {
    const opt = document.createElement("option");
    opt.value = book.asin;
    const displayTitle = getEffectiveTitle(book, state.userMeta[book.asin]);
    opt.textContent = `${displayTitle} (${state.highlights[book.asin].length})`;
    select.appendChild(opt);
  }

  select.value = booksWithHighlights.some((b) => b.asin === currentVal) ? currentVal : "";
  state.highlightBookAsin = select.value;
}

function getFilteredHighlights() {
  const query = state.highlightSearch.trim().toLowerCase();
  const rows = [];

  for (const [asin, items] of Object.entries(state.highlights)) {
    if (!Array.isArray(items) || items.length === 0) continue;
    if (state.highlightBookAsin && asin !== state.highlightBookAsin) continue;
    if (!bookMatchesTagFilter(asin)) continue;

    const book = state.books[asin] || { asin, title: asin, authors: [] };
    if (!bookMatchesSeriesFilter(book)) continue;
    const meta = state.userMeta[asin] || { tags: [] };

    for (const item of items) {
      if (state.highlightColor && item.color !== state.highlightColor) continue;
      if (query) {
        const displayTitle = getEffectiveTitle(book, meta);
        const hay = [
          item.text,
          item.note,
          displayTitle,
          book.title,
          ...(book.authors || []),
          ...(meta.tags || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(query)) continue;
      }
      rows.push({ item, book, meta });
    }
  }

  return rows;
}

function formatHighlightMarkdown(item, book, meta = state.userMeta[book.asin]) {
  const lines = [`> ${item.text || "(本文なし)"}`];
  if (item.note) {
    lines.push(`- メモ: ${item.note}`);
  }
  const metaParts = [getEffectiveTitle(book, meta)];
  if (item.location) metaParts.push(item.location);
  lines.push(`- 出典: ${metaParts.join(" / ")}`);
  return lines.join("\n");
}

function formatGroupedMarkdown(rows) {
  const byBook = new Map();
  for (const row of rows) {
    if (!byBook.has(row.book.asin)) {
      byBook.set(row.book.asin, { book: row.book, meta: row.meta, items: [] });
    }
    byBook.get(row.book.asin).items.push(row.item);
  }

  const sections = [];
  for (const { book, meta, items } of byBook.values()) {
    const lines = [`## ${getEffectiveTitle(book, meta)}`];
    if (book.authors?.length) {
      lines.push(`著者: ${book.authors.join(", ")}`);
    }
    lines.push("");
    for (const item of items) {
      lines.push(`> ${item.text || "(本文なし)"}`);
      if (item.location) lines.push(`- 位置: ${item.location}`);
      if (item.note) lines.push(`- メモ: ${item.note}`);
      lines.push("");
    }
    sections.push(lines.join("\n"));
  }
  return sections.join("\n---\n\n");
}

function renderHighlightsView() {
  populateHighlightBookOptions();
  const rows = getFilteredHighlights();
  const activeFilters = [];
  if (state.noSeriesOnly) {
    activeFilters.push("シリーズ: シリーズなし");
  } else if (state.selectedSeriesPrefix) {
    activeFilters.push(`シリーズ階層: ${state.selectedSeriesPrefix}`);
  }
  if (state.untaggedOnly) {
    activeFilters.push("タグ: タグなし");
  } else if (state.selectedTags.size > 0) {
    activeFilters.push(`タグ: ${Array.from(state.selectedTags).map((t) => `#${t}`).join(" AND ")}`);
  }
  els.highlightsMetaInfo.textContent =
    activeFilters.length > 0
      ? `${rows.length} 件のハイライトを表示中（${activeFilters.join(" / ")}）`
      : `${rows.length} 件のハイライトを表示中`;

  const container = els.highlightsListContainer;
  container.replaceChildren();

  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const h3 = document.createElement("h3");
    h3.textContent = "表示できるハイライトがありません";
    const p = document.createElement("p");
    p.textContent =
      getTotalHighlightCount() === 0
        ? "「ハイライト同期」を実行すると一覧表示されます。"
        : "検索条件や色・タグフィルタを見直してください。";
    empty.append(h3, p);
    container.appendChild(empty);
    return;
  }

  for (const { item, book, meta } of rows) {
    const card = document.createElement("article");
    card.className = `highlight-card color-${item.color || "yellow"}`;

    const textEl = document.createElement("p");
    textEl.className = "highlight-text";
    textEl.textContent = item.text || "(ハイライト本文なし)";
    card.appendChild(textEl);

    if (item.note) {
      const noteEl = document.createElement("p");
      noteEl.className = "highlight-note";
      noteEl.textContent = `メモ: ${item.note}`;
      card.appendChild(noteEl);
    }

    const footer = document.createElement("div");
    footer.className = "highlight-footer";

    const sourceDiv = document.createElement("div");
    sourceDiv.className = "highlight-source";

    const bookNameSpan = document.createElement("strong");
    bookNameSpan.textContent = getEffectiveTitle(book, meta);
    sourceDiv.appendChild(bookNameSpan);

    if (item.location) {
      const locSpan = document.createElement("span");
      locSpan.textContent = item.location;
      sourceDiv.appendChild(locSpan);
    }

    for (const tag of meta.tags || []) {
      const chip = document.createElement("span");
      chip.className = `tag-chip ${isAuthorTagPath(tag) ? "author-tag" : "custom-tag"}`;
      chip.textContent = `#${tag}`;
      sourceDiv.appendChild(chip);
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-small btn-ghost";
    copyBtn.textContent = "Markdown コピー";
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(formatHighlightMarkdown(item, book, meta));
      showToast("ハイライトを Markdown 形式でコピーしました");
    });

    footer.append(sourceDiv, copyBtn);
    card.appendChild(footer);
    container.appendChild(card);
  }
}

/* ---------------- Kindle 同期オーケストレーション ---------------- */

function closeManagedSyncTab() {
  const tabId = state.syncTabId;
  const shouldClose = state.syncTabCreatedBySync;
  state.syncTabId = null;
  state.syncTabCreatedBySync = false;
  if (shouldClose && typeof tabId === "number") {
    chrome.tabs.remove(tabId).catch(() => {});
  }
}

function setSyncUiState(active, { source = null, mode = null, message = "", current = 0, total = null } = {}) {
  state.syncing = active;
  if (!active) {
    state.syncTabId = null;
    state.syncTabCreatedBySync = false;
    state.syncSource = null;
    state.syncMode = null;
    state.syncAbortController = null;
  } else {
    if (source) {
      state.syncSource = source;
    }
    if (mode) {
      state.syncMode = mode;
    }
  }

  els.syncBanner.classList.toggle("hidden", !active);
  if (active) {
    const sourceLabel =
      state.syncSource === "library"
        ? state.syncMode === "incremental"
          ? "蔵書同期（差分）"
          : state.syncMode === "full"
            ? "蔵書同期（全件）"
            : "蔵書同期"
        : state.syncSource === "resolve"
          ? "日本語補完"
          : "ハイライト同期";
    els.syncSourceLabel.textContent = sourceLabel;
    els.syncProgressMessage.textContent = message;
    if (typeof total === "number" && total > 0) {
      els.syncProgressBar.max = total;
      els.syncProgressBar.value = current;
    } else {
      els.syncProgressBar.removeAttribute("value");
    }
  }
  renderHeaderStats();
}

function waitForTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Kindle ページの読み込みがタイムアウトしました"));
    }, timeoutMs);

    const onUpdated = (updatedId, changeInfo, tab) => {
      if (updatedId === tabId && changeInfo.status === "complete") {
        cleanup();
        resolve(tab);
      }
    };

    const onRemoved = (removedId) => {
      if (removedId === tabId) {
        cleanup();
        reject(new Error("同期用タブが閉じられました"));
      }
    };

    function cleanup() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

async function ensureKindleTab(source) {
  const targetUrl = source === "library" ? KINDLE_LIBRARY_URL : KINDLE_NOTEBOOK_URL;
  const queryPattern =
    source === "library"
      ? ["https://read.amazon.co.jp/kindle-library*", "https://read.amazon.co.jp/"]
      : ["https://read.amazon.co.jp/notebook*"];

  const existing = await chrome.tabs.query({ url: queryPattern });
  let tab = existing[0];
  let createdBySync = false;

  if (!tab) {
    tab = await chrome.tabs.create({ url: targetUrl, active: false });
    createdBySync = true;
    tab = await waitForTabComplete(tab.id);
  } else if (tab.status !== "complete") {
    tab = await waitForTabComplete(tab.id);
  }

  const currentUrl = tab.url || "";
  if (!currentUrl.startsWith("https://read.amazon.co.jp/") || currentUrl.includes("/ap/signin")) {
    await chrome.tabs.update(tab.id, { active: true });
    throw new Error("Kindle にログインしてから再度同期してください");
  }

  return { tab, createdBySync };
}

async function openKindleSignInTab(source) {
  const targetUrl = source === "library" ? KINDLE_LIBRARY_URL : KINDLE_NOTEBOOK_URL;
  const queryPattern =
    source === "library"
      ? ["https://read.amazon.co.jp/kindle-library*", "https://read.amazon.co.jp/"]
      : ["https://read.amazon.co.jp/notebook*"];

  const existing = await chrome.tabs.query({ url: queryPattern });
  if (existing[0]) {
    await chrome.tabs.update(existing[0].id, { active: true });
    return;
  }
  await chrome.tabs.create({ url: targetUrl, active: true });
}

async function ensureCollectorReady(tabId, source) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (ping?.ok && ping.collector === source) return;
  } catch {
    // 未注入のためフォールバックで注入する
  }

  const files =
    source === "library"
      ? ["content/kindle-selectors.js", "content/library-collector.js"]
      : ["content/kindle-selectors.js", "content/notebook-collector.js"];

  await chrome.scripting.executeScript({
    target: { tabId },
    files,
  });

  const retry = await chrome.tabs.sendMessage(tabId, { type: "PING" });
  if (!retry?.ok) {
    throw new Error("Kindle ページへのスクリプト注入に失敗しました");
  }
}

function formatResolutionBreakdown(reasons = {}) {
  const parts = [];
  if (reasons.notFound > 0) parts.push(`ページなし ${reasons.notFound}`);
  if (reasons.stillRomanized > 0) parts.push(`Amazon側も英字 ${reasons.stillRomanized}`);
  if (reasons.ageGated > 0) parts.push(`18+確認 ${reasons.ageGated}`);
  if (reasons.parseFailed > 0) parts.push(`抽出不可 ${reasons.parseFailed}`);
  if (reasons.networkError > 0) parts.push(`通信エラー ${reasons.networkError}`);
  return parts.join(" / ");
}

async function runJapaneseTitleResolution(targetBooks, { standalone = false } = {}) {
  if (!Array.isArray(targetBooks) || targetBooks.length === 0) {
    if (standalone) {
      showToast("補完対象の書籍はありません");
    }
    return {
      resolvedBooks: [],
      attempted: 0,
      resolvedCount: 0,
      failedCount: 0,
      blocked: false,
      aborted: false,
      reasons: {},
      failures: [],
    };
  }

  const controller = new AbortController();
  state.syncAbortController = controller;

  if (standalone) {
    setSyncUiState(true, {
      source: "resolve",
      message: "Amazon.co.jp から日本語タイトルを確認中...",
      current: 0,
      total: targetBooks.length,
    });
  }

  let result = {
    resolvedBooks: [],
    attempted: 0,
    resolvedCount: 0,
    failedCount: 0,
    blocked: false,
    aborted: false,
    reasons: {},
    failures: [],
  };

  try {
    result = await resolveJapaneseMetadataFromAmazon(targetBooks, {
      signal: controller.signal,
      maxCount: standalone ? Infinity : 30,
      onProgress: ({ current, total, title }) => {
        if (!state.syncing) return;
        setSyncUiState(true, {
          source: standalone ? "resolve" : state.syncSource,
          message: `日本語タイトル補完中: ${current} / ${total} 冊目 (${title || ""})`,
          current,
          total,
        });
      },
    });

    if (result.resolvedBooks.length > 0) {
      await mergeSyncedBooks(result.resolvedBooks, null);
    }

    if (result.failedCount > 0 || result.blocked) {
      console.info("[ShelfLayer] 日本語タイトル補完結果", {
        attempted: result.attempted,
        resolvedCount: result.resolvedCount,
        failedCount: result.failedCount,
        blocked: result.blocked,
        reasons: result.reasons,
        failures: (result.failures || []).slice(0, 20),
      });
    }

    if (standalone) {
      await refreshStateAndRender();
      if (!result.aborted) {
        const breakdown = formatResolutionBreakdown(result.reasons);
        const detailSuffix = breakdown ? `（${breakdown}）` : "";

        if (result.resolvedCount > 0 && result.blocked) {
          showToast(
            `${result.resolvedCount} 冊を補完しましたが、アクセス制限により途中で中断しました${detailSuffix}`,
            true,
            7000
          );
        } else if (result.resolvedCount > 0 && result.failedCount > 0) {
          showToast(
            `${result.resolvedCount} 冊の日本語タイトルを補完（未補完 ${result.failedCount} 冊${detailSuffix}）`,
            false,
            7000
          );
        } else if (result.resolvedCount > 0) {
          showToast(`${result.resolvedCount} 冊の日本語タイトルを補完しました`);
        } else if (result.blocked) {
          showToast(
            `Amazon.co.jp 側でアクセス制限（CAPTCHA / WAF）が検出されたため中断しました${detailSuffix}`,
            true,
            7000
          );
        } else {
          showToast(
            `日本語タイトルを自動取得できませんでした${detailSuffix}（「タイトル・シリーズ編集」から手動変更できます）`,
            false,
            7000
          );
        }
      }
    }
  } catch (err) {
    if (standalone) {
      showToast(`日本語タイトル補完中にエラーが発生しました: ${err?.message || err}`, true);
    }
  } finally {
    if (state.syncAbortController === controller) {
      state.syncAbortController = null;
    }
    if (standalone) {
      setSyncUiState(false);
    }
  }

  return result;
}

async function finalizeSyncResult({
  source,
  books = [],
  highlightsByAsin = null,
  stats = {},
  borrowedResult = null,
}) {
  try {
    const incomingMap = new Map();
    for (const b of books || []) {
      if (b?.asin) incomingMap.set(b.asin, b);
    }
    for (const b of borrowedResult?.books || []) {
      if (!b?.asin) continue;
      const prev = incomingMap.get(b.asin);
      if (!prev) {
        incomingMap.set(b.asin, b);
      } else {
        incomingMap.set(b.asin, {
          ...prev,
          originType: prev.originType || b.originType,
        });
      }
    }

    const merged = await mergeSyncedBooks(Array.from(incomingMap.values()), source);
    if (highlightsByAsin) {
      await mergeSyncedHighlights(highlightsByAsin);
    }

    let reconcileResult = null;
    if (source === "library" && borrowedResult?.checkedOrigins?.length > 0) {
      reconcileResult = await reconcileBorrowedBooks(borrowedResult);
    }

    const resolutionTargets = (merged.addedAsins || [])
      .map((asin) => merged.books[asin])
      .filter(
        (book) =>
          book &&
          !merged.userMeta[book.asin]?.customTitle &&
          needsJapaneseTitleResolution(book)
      );

    let resolveResult = null;
    if (resolutionTargets.length > 0 && state.syncing) {
      resolveResult = await runJapaneseTitleResolution(resolutionTargets, { standalone: false });
    }

    await refreshStateAndRender();

    if (resolveResult?.aborted) {
      return;
    }

    let summary;
    if (source === "notebook") {
      summary = `ハイライト同期完了（全 ${stats.totalBooks ?? 0} 冊 / 取得 ${stats.fetchedBooks ?? 0} / スキップ ${stats.skippedBooks ?? 0}）`;
    } else if (stats.mode === "incremental") {
      summary =
        stats.newBooks > 0
          ? `蔵書同期（差分）完了（新着 ${stats.newBooks} 冊を追加 / ${stats.checkedBooks ?? stats.newBooks} 冊を確認）`
          : `蔵書同期（差分）完了（新着なし / ${stats.checkedBooks ?? 0} 冊を確認）`;
    } else {
      summary = `蔵書同期（全件）完了（${stats.totalBooks ?? 0} 冊${stats.method === "api" ? "・高速取得" : ""}）`;
    }
    if (reconcileResult?.returnedCount > 0) {
      summary += ` / 返却検出 ${reconcileResult.returnedCount} 冊`;
    }
    if (resolveResult?.resolvedCount > 0) {
      summary += ` / 日本語補完 ${resolveResult.resolvedCount} 冊`;
    }
    if (resolveResult?.blocked) {
      summary += "（一部のタイトル補完はアクセス制限によりスキップ）";
    }
    showToast(summary);
  } catch (err) {
    showToast(`保存エラー: ${err?.message || err}`, true);
  } finally {
    closeManagedSyncTab();
    setSyncUiState(false);
  }
}

async function startTabFallbackSync(source, { forceFullSync = false } = {}) {
  const useIncremental = source === "library" && !forceFullSync && canIncrementalLibrarySync();
  const libraryMode = source === "library" ? (useIncremental ? "incremental" : "full") : null;
  setSyncUiState(true, {
    source,
    mode: libraryMode,
    message: "タブ経由で同期を継続中...",
  });

  try {
    const { tab, createdBySync } = await ensureKindleTab(source);
    state.syncTabId = tab.id;
    state.syncTabCreatedBySync = createdBySync;
    await ensureCollectorReady(tab.id, source);

    if (source === "notebook") {
      const existingDates = {};
      for (const [asin, book] of Object.entries(state.books)) {
        if (book.lastAnnotatedDate) existingDates[asin] = book.lastAnnotatedDate;
      }
      await chrome.tabs.sendMessage(tab.id, {
        type: "SYNC_NOTEBOOK",
        options: { existingDates, forceFullSync: false },
      });
    } else {
      const existingAsins = useIncremental ? getKnownLibraryAsins() : [];
      await chrome.tabs.sendMessage(tab.id, {
        type: "SYNC_LIBRARY",
        options: { existingAsins, forceFullSync: !useIncremental },
      });
    }
  } catch (err) {
    closeManagedSyncTab();
    setSyncUiState(false);
    showToast(err?.message || "同期を開始できませんでした", true);
  }
}

async function startSync(source, { forceFullSync = false } = {}) {
  if (state.syncing) return;

  const useIncremental = source === "library" && !forceFullSync && canIncrementalLibrarySync();
  const libraryMode = source === "library" ? (useIncremental ? "incremental" : "full") : null;
  const controller = new AbortController();
  state.syncAbortController = controller;
  setSyncUiState(true, {
    source,
    mode: libraryMode,
    message:
      source === "library"
        ? useIncremental
          ? "新着蔵書をバックグラウンドで確認中..."
          : "全蔵書をバックグラウンド同期中..."
        : "ハイライトをバックグラウンド同期中...",
  });

  try {
    let result;
    if (source === "notebook") {
      const existingDates = {};
      for (const [asin, book] of Object.entries(state.books)) {
        if (book.lastAnnotatedDate) existingDates[asin] = book.lastAnnotatedDate;
      }
      result = await syncNotebookDirectly({
        existingDates,
        forceFullSync: false,
        signal: controller.signal,
        onProgress: (prog) => {
          if (!state.syncing) return;
          const progressText =
            typeof prog.total === "number"
              ? `${prog.current} / ${prog.total} 冊目: ${prog.title || ""}${prog.skipped ? "（変更なし・スキップ）" : ""}`
              : prog.title || "同期中...";
          setSyncUiState(true, {
            source: "notebook",
            message: progressText,
            current: prog.current || 0,
            total: prog.total ?? null,
          });
        },
      });
    } else {
      const existingAsins = useIncremental ? getKnownLibraryAsins() : [];
      result = await syncLibraryDirectly({
        existingAsins,
        forceFullSync: !useIncremental,
        signal: controller.signal,
        onProgress: (prog) => {
          if (!state.syncing) return;
          setSyncUiState(true, {
            source: "library",
            mode: libraryMode,
            message: prog.title || "蔵書を取得中...",
            current: prog.current || 0,
            total: prog.total ?? null,
          });
        },
      });
    }

    let borrowedResult = null;
    if (source === "library" && !controller.signal.aborted) {
      try {
        borrowedResult = await syncBorrowedBooksDirectly({
          signal: controller.signal,
          onProgress: (prog) => {
            if (!state.syncing) return;
            setSyncUiState(true, {
              source: "library",
              mode: libraryMode,
              message: prog.title || "貸出状況を確認中...",
              current: prog.current || 0,
              total: prog.total ?? null,
            });
          },
        });
      } catch (borrowedErr) {
        if (
          borrowedErr?.message === "SYNC_CANCELLED" ||
          borrowedErr?.message === "AUTH_REQUIRED" ||
          controller.signal.aborted
        ) {
          throw borrowedErr;
        }
        console.warn("[ShelfLayer] 貸出状況の確認をスキップします:", borrowedErr);
      }
    }

    if (state.syncAbortController === controller) {
      state.syncAbortController = null;
    }
    await finalizeSyncResult({ source, ...result, borrowedResult });
  } catch (err) {
    if (state.syncAbortController === controller) {
      state.syncAbortController = null;
    }

    if (err?.message === "SYNC_CANCELLED" || controller.signal.aborted) {
      setSyncUiState(false);
      return;
    }

    if (err?.message === "AUTH_REQUIRED") {
      setSyncUiState(false);
      await openKindleSignInTab(source);
      showToast("Kindle にログインしてから再度同期してください", true);
      return;
    }

    console.warn("[ShelfLayer] 直接同期からタブフォールバックへ切り替えます:", err);
    await startTabFallbackSync(source, { forceFullSync });
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "SYNC_PROGRESS" && state.syncing) {
    const progressText =
      typeof msg.total === "number"
        ? `${msg.current} / ${msg.total} 冊目: ${msg.title || ""}${msg.skipped ? "（変更なし・スキップ）" : ""}`
        : msg.title || "同期中...";
    setSyncUiState(true, {
      source: msg.source,
      message: progressText,
      current: msg.current || 0,
      total: msg.total ?? null,
    });
    return;
  }

  if (msg.type === "SYNC_COMPLETE" && state.syncing) {
    finalizeSyncResult({
      source: msg.source,
      books: msg.books || [],
      highlightsByAsin: msg.highlightsByAsin || null,
      stats: msg.stats || {},
    });
    return;
  }

  if (msg.type === "SYNC_ERROR" && state.syncing) {
    const tabId = state.syncTabId;
    if (msg.code === "AUTH_REQUIRED") {
      state.syncTabCreatedBySync = false;
      setSyncUiState(false);
      if (typeof tabId === "number") {
        chrome.tabs.update(tabId, { active: true }).catch(() => {});
      }
    } else {
      closeManagedSyncTab();
      setSyncUiState(false);
    }
    showToast(msg.message || "同期中にエラーが発生しました", msg.code !== "CANCELLED");
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (state.syncing && state.syncTabId === tabId) {
    setSyncUiState(false);
    showToast("同期中の Kindle タブが閉じられたため中断しました", true);
  }
});

/* ---------------- UI イベント登録 ---------------- */

function bindEvents() {
  els.syncNotebookBtn.addEventListener("click", () => startSync("notebook"));
  els.syncLibraryBtn.addEventListener("click", () => startSync("library", { forceFullSync: false }));
  els.syncLibraryFullBtn.addEventListener("click", () => startSync("library", { forceFullSync: true }));
  els.resolveTitlesBtn.addEventListener("click", () => {
    if (state.syncing) return;
    const targets = getAllBooksArray().filter(
      (b) => !state.userMeta[b.asin]?.customTitle && needsJapaneseTitleResolution(b)
    );
    runJapaneseTitleResolution(targets, { standalone: true });
  });

  els.cancelSyncBtn.addEventListener("click", () => {
    state.syncAbortController?.abort();
    if (typeof state.syncTabId === "number") {
      chrome.tabs.sendMessage(state.syncTabId, { type: "CANCEL_SYNC" }).catch(() => {});
    }
    closeManagedSyncTab();
    setSyncUiState(false);
    showToast("同期をキャンセルしました");
  });

  els.navShelfBtn.addEventListener("click", () => {
    state.activeView = "shelf";
    resetGridDrilldown();
    renderAll();
  });

  els.navHighlightsBtn.addEventListener("click", () => {
    state.activeView = "highlights";
    renderAll();
  });

  els.clearSeriesFilterBtn.addEventListener("click", () => {
    state.selectedSeriesPrefix = null;
    state.noSeriesOnly = false;
    resetGridDrilldown();
    renderAll();
  });

  els.clearTagFilterBtn.addEventListener("click", () => {
    state.selectedTags.clear();
    state.untaggedOnly = false;
    resetGridDrilldown();
    renderAll();
  });

  els.readingStatusList.addEventListener("click", (e) => {
    const btn = e.target.closest(".status-filter-btn[data-status]");
    if (!btn) return;
    const nextStatus = btn.dataset.status || "all";
    if (nextStatus !== "all" && state.readingStatusFilter === nextStatus) {
      state.readingStatusFilter = "all";
    } else {
      state.readingStatusFilter = nextStatus;
    }
    renderReadingStatusFilter();
    renderShelfView();
  });

  els.clearRatingFilterBtn.addEventListener("click", () => {
    state.ratingFilter = "all";
    renderRatingFilter();
    renderShelfView();
  });

  els.ratingFilterList.addEventListener("click", (e) => {
    const btn = e.target.closest(".rating-filter-btn[data-rating]");
    if (!btn) return;
    const nextRating = btn.dataset.rating || "all";
    state.ratingFilter = state.ratingFilter === nextRating ? "all" : nextRating;
    renderRatingFilter();
    renderShelfView();
  });

  els.ownershipFilterList.addEventListener("click", (e) => {
    const btn = e.target.closest(".status-filter-btn[data-ownership]");
    if (!btn) return;
    const nextOwnership = btn.dataset.ownership || "all";
    if (nextOwnership !== "all" && state.ownershipFilter === nextOwnership) {
      state.ownershipFilter = "all";
    } else {
      state.ownershipFilter = nextOwnership;
    }
    resetGridDrilldown();
    renderOwnershipFilter();
    renderShelfView();
  });

  els.onlySeriesCheck.addEventListener("change", () => {
    state.onlySeries = els.onlySeriesCheck.checked;
    renderShelfView();
  });

  els.onlyWithHighlightsCheck.addEventListener("change", () => {
    state.onlyWithHighlights = els.onlyWithHighlightsCheck.checked;
    renderShelfView();
  });

  const debouncedRenderShelf = debounce(() => renderShelfView(), 150);
  els.shelfSearchInput.addEventListener("input", () => {
    state.shelfSearch = els.shelfSearchInput.value;
    if (!state.shelfSearch) {
      debouncedRenderShelf.cancel();
      renderShelfView();
      return;
    }
    debouncedRenderShelf();
  });

  els.shelfSortSelect.addEventListener("change", () => {
    state.shelfSort = els.shelfSortSelect.value;
    renderShelfView();
  });

  els.shelfViewModeToggle.addEventListener("click", (e) => {
    const btn = e.target.closest(".view-mode-btn[data-mode]");
    if (!btn) return;
    const mode = btn.dataset.mode === "grid" ? "grid" : "detail";
    if (
      state.shelfViewMode === mode &&
      state.openedGridSeriesKey === null &&
      state.openedGridFolderPath === null
    ) {
      return;
    }
    state.shelfViewMode = mode;
    resetGridDrilldown();
    saveViewMode(mode);
    renderShelfView();
  });

  els.expandAllBtn.addEventListener("click", () => {
    state.collapsedSeries.clear();
    state.collapsedSeriesFolders.clear();
    renderShelfView();
  });

  els.collapseAllBtn.addEventListener("click", () => {
    const groups = groupBooksBySeries(getAllBooksArray(), state.userMeta, state.highlights);
    for (const g of groups) {
      if (g.isSeries) state.collapsedSeries.add(g.key);
      const segs = splitHierarchyPath(g.name);
      for (let i = 1; i < segs.length; i += 1) {
        state.collapsedSeriesFolders.add(segs.slice(0, i).join("/").toLowerCase());
      }
    }
    renderShelfView();
  });

  els.bulkMergeSeriesBtn.addEventListener("click", async () => {
    const asins = Array.from(state.selectedAsins);
    if (asins.length === 0) return;
    const name = await openInputDialog({
      title: "選択した本をシリーズにまとめる",
      description: `${asins.length} 冊に設定するシリーズ名を入力してください（/ で階層指定可・空欄でシリーズなし）`,
      placeholder: "例: 漫画/ファンタジー/作品名",
      suggestions: collectSeriesSuggestions(),
    });
    if (name === null) return;
    const clean = normalizeHierarchyPath(name);
    await bulkSetCustomSeries(asins, clean);
    state.selectedAsins.clear();
    await refreshStateAndRender();
    showToast(
      clean
        ? `「${clean}」シリーズにまとめました`
        : `${asins.length} 冊をシリーズなしに設定しました`
    );
  });

  els.bulkAddTagBtn.addEventListener("click", async () => {
    const asins = Array.from(state.selectedAsins);
    if (asins.length === 0) return;
    const tag = await openInputDialog({
      title: "選択した本にタグを一括追加",
      description: `${asins.length} 冊に追加するタグを入力してください（/ で階層指定可）`,
      placeholder: "例: 技術/設計",
      suggestions: collectTagSuggestions(),
    });
    const clean = normalizeHierarchyPath(tag || "");
    if (!clean) return;
    await bulkAddTag(asins, clean);
    await refreshStateAndRender();
    showToast(`タグ「${clean}」を追加しました`);
  });

  els.bulkMarkFinishedBtn.addEventListener("click", async () => {
    const asins = Array.from(state.selectedAsins);
    if (asins.length === 0) return;
    await bulkSetReadingStatus(asins, "finished");
    state.selectedAsins.clear();
    await refreshStateAndRender();
    showToast(`${asins.length} 冊を「読了」にしました`);
  });

  els.bulkClearBtn.addEventListener("click", () => {
    state.selectedAsins.clear();
    renderShelfView();
  });

  const debouncedRenderHighlights = debounce(() => renderHighlightsView(), 150);
  els.highlightSearchInput.addEventListener("input", () => {
    state.highlightSearch = els.highlightSearchInput.value;
    if (!state.highlightSearch) {
      debouncedRenderHighlights.cancel();
      renderHighlightsView();
      return;
    }
    debouncedRenderHighlights();
  });

  els.highlightBookSelect.addEventListener("change", () => {
    state.highlightBookAsin = els.highlightBookSelect.value;
    renderHighlightsView();
  });

  els.highlightColorSelect.addEventListener("change", () => {
    state.highlightColor = els.highlightColorSelect.value;
    renderHighlightsView();
  });

  els.copyAllMdBtn.addEventListener("click", async () => {
    const rows = getFilteredHighlights();
    if (rows.length === 0) {
      showToast("コピー対象のハイライトがありません", true);
      return;
    }
    await navigator.clipboard.writeText(formatGroupedMarkdown(rows));
    showToast(`${rows.length} 件のハイライトを Markdown 形式でコピーしました`);
  });

  els.exportJsonBtn.addEventListener("click", async () => {
    els.utilityMenu.open = false;
    const payload = await exportBackup({ includeLibraryData: true });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shelflayer-backup-${formatLocalTimestampForFilename(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("バックアップ JSON を書き出しました");
  });

  els.importJsonBtn.addEventListener("click", () => {
    els.utilityMenu.open = false;
    els.importFileInput.click();
  });

  els.importFileInput.addEventListener("change", async () => {
    const file = els.importFileInput.files?.[0];
    els.importFileInput.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      await importBackup(json, { mode: "restore_all" });
      await cleanupStoredBookTitles();
      await refreshStateAndRender();
      showToast("バックアップ JSON を復元しました");
    } catch (err) {
      showToast(`JSON の読み込みに失敗しました: ${err?.message || err}`, true);
    }
  });

  els.clearAllBtn.addEventListener("click", async () => {
    els.utilityMenu.open = false;
    if (!confirm("保存されている書籍・ハイライト・タグをすべて削除しますか？")) return;
    await clearAllData();
    state.selectedAsins.clear();
    state.selectedSeriesPrefix = null;
    state.noSeriesOnly = false;
    state.selectedTags.clear();
    state.untaggedOnly = false;
    state.readingStatusFilter = "all";
    state.ratingFilter = "all";
    state.ownershipFilter = "all";
    resetGridDrilldown();
    state.currentGridBasePath = "";
    await closeBookDetailDialog({ skipSave: true });
    await refreshStateAndRender();
    showToast("すべてのデータを削除しました");
  });

  els.bookDetailCloseBtn.addEventListener("click", () => {
    closeBookDetailDialog();
  });

  els.bookDetailDialog.addEventListener("click", (e) => {
    if (e.target === els.bookDetailDialog) {
      closeBookDetailDialog();
    }
  });

  els.bookDetailDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closeBookDetailDialog();
  });

  els.bookDetailOpenWebBtn.addEventListener("click", () => {
    const book = state.openedBookDetailAsin ? state.books[state.openedBookDetailAsin] : null;
    if (book) openBookInKindleWeb(book);
  });

  els.bookDetailEditMetaBtn.addEventListener("click", async () => {
    const asin = state.openedBookDetailAsin;
    const book = asin ? state.books[asin] : null;
    if (!book) return;
    await saveBookDetailMemoIfDirty({ silent: true });
    const meta = state.userMeta[asin] || {};
    const result = await openSeriesEditDialog(book, meta);
    if (!result) return;
    await updateBookMeta(asin, result);
    await refreshStateAndRender();
  });

  els.bookDetailMemoInput.addEventListener("input", () => {
    state.bookDetailMemoDirty = true;
    updateBookDetailMemoStatus();
  });

  els.bookDetailMemoInput.addEventListener("blur", () => {
    saveBookDetailMemoIfDirty({ silent: true });
  });

  els.bookDetailMemoInput.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      saveBookDetailMemoIfDirty();
    }
  });

  els.bookDetailMemoSaveBtn.addEventListener("click", () => {
    saveBookDetailMemoIfDirty();
  });

  els.bookDetailViewHighlightsBtn.addEventListener("click", async () => {
    const asin = state.openedBookDetailAsin;
    if (!asin) return;
    await closeBookDetailDialog();
    state.activeView = "highlights";
    state.highlightBookAsin = asin;
    renderAll();
  });

  document.addEventListener("click", (e) => {
    if (els.utilityMenu.open && !els.utilityMenu.contains(e.target)) {
      els.utilityMenu.open = false;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (els.utilityMenu.open) {
      els.utilityMenu.open = false;
      return;
    }
    if (
      !els.bookDetailDialog.open &&
      !els.inputDialog.open &&
      !els.seriesEditDialog.open &&
      state.activeView === "shelf" &&
      state.shelfViewMode === "grid" &&
      (state.openedGridSeriesKey || state.openedGridFolderPath)
    ) {
      if (state.openedGridSeriesKey) {
        state.openedGridSeriesKey = null;
      } else if (state.openedGridFolderPath) {
        state.openedGridFolderPath = getParentGridFolderPath(
          state.openedGridFolderPath,
          state.currentGridBasePath || ""
        );
      }
      renderShelfView();
    }
  });
  window.addEventListener("resize", syncTopbarHeightVar);
  if (typeof ResizeObserver === "function") {
    const topbarEl = document.querySelector(".topbar");
    if (topbarEl) {
      const topbarObserver = new ResizeObserver(syncTopbarHeightVar);
      topbarObserver.observe(topbarEl);
    }
  }
}

syncTopbarHeightVar();
bindEvents();
(async () => {
  await cleanupStoredBookTitles();
  await syncAuthorTagsForAllBooks();
  await refreshStateAndRender();
  syncTopbarHeightVar();
})();
