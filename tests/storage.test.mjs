import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createStorage } from "../lib/storage.js";
import { needsJapaneseTitleResolution } from "../lib/title-resolver.js";
import { getBookOwnershipCategory } from "../lib/ownership.js";
import {
  getNextReadingStatus,
  normalizeRating,
  normalizeReadingStatus,
} from "../lib/reading-progress.js";

function createMockStorageArea() {
  const store = new Map();
  return {
    async get(keys) {
      const result = {};
      for (const key of keys) {
        if (store.has(key)) {
          result[key] = structuredClone(store.get(key));
        }
      }
      return result;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
}

describe("storage", () => {
  it("preserves userMeta tags and customSeries across book and highlight re-syncs", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        {
          asin: "B001",
          title: "テスト技術書 (1)",
          authors: ["著者A"],
          coverUrl: "https://example.com/cover1.jpg",
          lastAnnotatedDate: "2026-10-01",
        },
      ],
      "notebook"
    );

    await storage.updateBookMeta("B001", {
      tags: ["技術書", "再読"],
      customSeries: "マイ特別シリーズ",
    });

    // 再同期でタイトル更新・一部空フィールドが来ても userMeta と既存有効値が壊れないこと
    await storage.mergeSyncedBooks(
      [
        {
          asin: "B001",
          title: "テスト技術書 (1) (改訂版)",
          authors: [],
          coverUrl: "",
        },
      ],
      "library"
    );

    await storage.mergeSyncedHighlights({
      B001: [{ id: "h1", text: "重要な引用", note: "メモ", location: "位置No. 10", color: "yellow" }],
    });

    const state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B001.tags, ["技術書", "再読", "著者/著者A"]);
    assert.equal(state.userMeta.B001.customSeries, "マイ特別シリーズ");
    assert.deepEqual(state.books.B001.authors, ["著者A"]);
    assert.equal(state.books.B001.coverUrl, "https://example.com/cover1.jpg");
    assert.equal(state.books.B001.sources.notebook, true);
    assert.equal(state.books.B001.sources.library, true);
    assert.equal(state.highlights.B001.length, 1);
  });

  it("supports bulk tag operations and JSON backup/restore", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B010", title: "作品A (1)" },
        { asin: "B011", title: "作品A (2)" },
      ],
      "library"
    );

    await storage.bulkAddTag(["B010", "B011"], "漫画");
    await storage.bulkRemoveTag(["B010"], "漫画");

    let state = await storage.loadAllState();
    assert.equal(state.userMeta.B010, undefined);
    assert.deepEqual(state.userMeta.B011.tags, ["漫画"]);

    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();

    state = await storage.loadAllState();
    assert.equal(Object.keys(state.books).length, 0);

    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(Object.keys(state.books).length, 2);
    assert.deepEqual(state.userMeta.B011.tags, ["漫画"]);

    // merge_meta mode merges tags without overwriting existing ones
    await storage.importBackup(
      { userMeta: { B011: { tags: ["完結"], customSeries: null } } },
      { mode: "merge_meta" }
    );
    state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B011.tags, ["漫画", "完結"]);
  });

  it("normalizes hierarchical tags/series and renames series prefixes in bulk", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B100", title: "作品X (1)" },
        { asin: "B101", title: "作品Y (1)" },
        { asin: "B102", title: "作品Z" },
      ],
      "library"
    );

    await storage.bulkAddTag(["B100"], " 技術 ／ 設計 / DDD ");
    await storage.bulkSetCustomSeries(["B100"], "技術書/設計/DDD");
    await storage.bulkSetCustomSeries(["B101"], "技術書/実装");
    await storage.bulkSetCustomSeries(["B102"], "技術書庫/その他");

    await storage.bulkRenameSeriesPrefix("技術書", "Tech");

    const state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B100.tags, ["技術/設計/DDD"]);
    assert.equal(state.userMeta.B100.customSeries, "Tech/設計/DDD");
    assert.equal(state.userMeta.B101.customSeries, "Tech/実装");
    assert.equal(state.userMeta.B102.customSeries, "技術書庫/その他");
  });

  it("auto-tags authors, respects suppressedAutoTags across re-sync, and persists customVolume", async () => {
    const area = createMockStorageArea();
    const storage = createStorage(area);

    await storage.mergeSyncedBooks(
      [
        {
          asin: "B200",
          title: "外伝エピソード",
          authors: ["蒼井 レン", "共著者 B"],
        },
      ],
      "notebook"
    );

    let state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B200.tags, ["著者/蒼井 レン", "著者/共著者 B"]);

    // 巻数・シリーズ設定 + 著者タグの1つを削除（抑止リストに追加）
    await storage.updateBookMeta("B200", {
      customSeries: "風のアルケミスト",
      customVolume: 0,
      customVolumeLabel: "0巻",
      tags: ["著者/蒼井 レン"],
      suppressedAutoTags: ["著者/共著者 B"],
    });

    // 再同期しても抑止した著者タグが復活しないこと
    await storage.mergeSyncedBooks(
      [{ asin: "B200", title: "外伝エピソード", authors: ["蒼井 レン", "共著者 B"] }],
      "library"
    );

    state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B200.tags, ["著者/蒼井 レン"]);
    assert.deepEqual(state.userMeta.B200.suppressedAutoTags, ["著者/共著者 B"]);
    assert.equal(state.userMeta.B200.customVolume, 0);
    assert.equal(state.userMeta.B200.customVolumeLabel, "0巻");

    // 手動で再追加したら suppressedAutoTags から外れること
    await storage.updateBookMeta("B200", {
      tags: ["著者/蒼井 レン", "著者/共著者 B"],
    });
    state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B200.suppressedAutoTags, []);

    // バックアップ・復元で customVolume も往復すること
    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B200.customVolume, 0);
    assert.equal(state.userMeta.B200.customVolumeLabel, "0巻");
  });

  it("backfills author tags for pre-existing books via syncAuthorTagsForAllBooks", async () => {
    const area = createMockStorageArea();
    await area.set({
      sl_books: {
        B300: { asin: "B300", title: "既存本", authors: ["既存 著者"] },
      },
      sl_userMeta: {
        B300: { tags: ["技術"], customSeries: null, memo: "" },
      },
    });

    const storage = createStorage(area);
    await storage.syncAuthorTagsForAllBooks();
    const state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B300.tags, ["技術", "著者/既存 著者"]);
  });

  it("bulk-renames hierarchical tag prefixes, deduplicates, and suppresses renamed auto-author tags", async () => {
    const area = createMockStorageArea();
    const storage = createStorage(area);

    await storage.mergeSyncedBooks(
      [
        { asin: "B400", title: "設計書", authors: ["蒼井 レン"] },
        { asin: "B401", title: "技術書入門", authors: [] },
      ],
      "library"
    );

    await storage.updateBookMeta("B400", {
      tags: ["著者/蒼井 レン", "技術", "技術/設計", "Tech/設計"],
    });
    await storage.updateBookMeta("B401", {
      tags: ["技術書/設計"],
    });

    // 空の newPrefix は無視されること
    const ignored = await storage.bulkRenameTagPrefix("技術", "  ");
    assert.equal(ignored, null);

    // 親プレフィックス "技術" -> "Tech"（境界外の "技術書/設計" は変更されない＆"Tech/設計" 重複排除）
    await storage.bulkRenameTagPrefix("技術", "Tech");

    let state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B400.tags, ["著者/蒼井 レン", "Tech", "Tech/設計"]);
    assert.deepEqual(state.userMeta.B401.tags, ["技術書/設計"]);

    // 自動著者タグ "著者/蒼井 レン" をリネームしたら suppressedAutoTags に旧タグが記録され再同期で復活しないこと
    await storage.bulkRenameTagPrefix("著者/蒼井 レン", "お気に入り著者/蒼井 レン");
    await storage.mergeSyncedBooks(
      [{ asin: "B400", title: "設計書", authors: ["蒼井 レン"] }],
      "notebook"
    );

    state = await storage.loadAllState();
    assert.deepEqual(state.userMeta.B400.tags, [
      "お気に入り著者/蒼井 レン",
      "Tech",
      "Tech/設計",
    ]);
    assert.deepEqual(state.userMeta.B400.suppressedAutoTags, ["著者/蒼井 レン"]);
  });

  it("protects Japanese titles/authors from romanized overwrites, upgrades on Japanese arrival, and persists customTitle", async () => {
    const storage = createStorage(createMockStorageArea());
    const romanized = "kagakunoshikouhou (Japanese Edition)";

    // 1. 蔵書同期で日本語タイトル・著者を取得した後に、ノート同期でローマ字版が来ても上書きされないこと
    await storage.mergeSyncedBooks(
      [{ asin: "B500", title: "科学の思考法 第2巻", authors: ["佐藤 花子"] }],
      "library"
    );
    await storage.mergeSyncedBooks(
      [{ asin: "B500", title: romanized, authors: ["Hanako Sato"] }],
      "notebook"
    );

    let state = await storage.loadAllState();
    assert.equal(state.books.B500.title, "科学の思考法 第2巻");
    assert.deepEqual(state.books.B500.authors, ["佐藤 花子"]);
    assert.equal(state.books.B500.autoSeries, "科学の思考法");
    assert.equal(state.books.B500.volume, 2);

    // 2. 先にローマ字タイトルで保存されていた場合、日本語補完(source: null)でタイトルとシリーズ情報が更新され syncLog は壊れないこと
    await storage.mergeSyncedBooks(
      [{ asin: "B501", title: romanized, authors: ["Taro Yamada"] }],
      "notebook"
    );
    const beforeLog = (await storage.loadAllState()).syncLog;
    await storage.mergeSyncedBooks(
      [{ asin: "B501", title: "実践サンプル入門 (3)", authors: ["山田 太郎"] }],
      null
    );

    state = await storage.loadAllState();
    assert.equal(state.books.B501.title, "実践サンプル入門 (3)");
    assert.deepEqual(state.books.B501.authors, ["山田 太郎"]);
    assert.equal(state.books.B501.autoSeries, "実践サンプル入門");
    assert.equal(state.books.B501.volume, 3);
    assert.deepEqual(state.syncLog, beforeLog);

    // 3. customTitle 単体での保存・バックアップ復元(restore_all / merge_meta)ができること
    await storage.updateBookMeta("B501", { customTitle: "手動設定タイトル" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B501.customTitle, "手動設定タイトル");

    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B501.customTitle, "手動設定タイトル");

    await storage.importBackup(
      { userMeta: { B501: { customTitle: "マージ後タイトル" } } },
      { mode: "merge_meta" }
    );
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B501.customTitle, "マージ後タイトル");
  });

  it("distinguishes blank customSeries ('') from unset (null) across updates, bulk ops, prefix rename, and backup", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B600", title: "シリーズ作品 (1)" },
        { asin: "B601", title: "技術書シリーズ (1)" },
      ],
      "library"
    );

    // updateBookMeta で customSeries: "" を設定すると削除されず保持されること
    await storage.updateBookMeta("B600", { customSeries: "" });
    let state = await storage.loadAllState();
    assert.equal(state.userMeta.B600.customSeries, "");

    // bulkSetCustomSeries で "" を設定しても "" のまま保持されること
    await storage.bulkSetCustomSeries(["B601"], "   ");
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B601.customSeries, "");

    // バックアップ復元 (restore_all / merge_meta) でも "" が維持されること
    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B600.customSeries, "");

    await storage.updateBookMeta("B600", { customSeries: "一時シリーズ" });
    await storage.importBackup(
      { userMeta: { B600: { customSeries: "" } } },
      { mode: "merge_meta" }
    );
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B600.customSeries, "");

    // null に戻すと空の userMeta エントリが削除されること（自動判定に復帰）
    await storage.updateBookMeta("B600", { customSeries: null });
    await storage.bulkSetCustomSeries(["B601"], null);
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B600, undefined);
    assert.equal(state.userMeta.B601, undefined);

    // bulkRenameSeriesPrefix でプレフィックス全体を空にすると ""（シリーズなし）になること
    await storage.bulkSetCustomSeries(["B601"], "技術書");
    await storage.bulkRenameSeriesPrefix("技術書", "");
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B601.customSeries, "");
  });

  it("persists manual readingStatus and 5-star rating across re-syncs, bulk ops, and backups", async () => {
    assert.equal(normalizeReadingStatus("UNREAD"), "unread");
    assert.equal(normalizeReadingStatus("paused"), "paused");
    assert.equal(normalizeReadingStatus("invalid"), null);
    assert.equal(getNextReadingStatus(null), "unread");
    assert.equal(getNextReadingStatus("unread"), "reading");
    assert.equal(getNextReadingStatus("reading"), "finished");
    assert.equal(getNextReadingStatus("finished"), "paused");
    assert.equal(getNextReadingStatus("paused"), null);

    assert.equal(normalizeRating(5), 5);
    assert.equal(normalizeRating("3"), 3);
    assert.equal(normalizeRating(0), null);
    assert.equal(normalizeRating(6), null);
    assert.equal(normalizeRating(3.5), null);
    assert.equal(normalizeRating(null), null);

    const storage = createStorage(createMockStorageArea());
    await storage.mergeSyncedBooks(
      [
        { asin: "B700", title: "テスト本A" },
        { asin: "B701", title: "テスト本B" },
      ],
      "library"
    );

    await storage.updateBookMeta("B700", { readingStatus: "reading", rating: 5 });
    let state = await storage.loadAllState();
    assert.equal(state.userMeta.B700.readingStatus, "reading");
    assert.equal(state.userMeta.B700.rating, 5);

    // 再同期しても userMeta の読書状態・★評価が失われないこと
    await storage.mergeSyncedBooks([{ asin: "B700", title: "テスト本A (改)" }], "library");
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B700.readingStatus, "reading");
    assert.equal(state.userMeta.B700.rating, 5);

    // bulkSetReadingStatus で一括読了＆解除できること
    await storage.bulkSetReadingStatus(["B700", "B701"], "finished");
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B700.readingStatus, "finished");
    assert.equal(state.userMeta.B701.readingStatus, "finished");

    // B701 は他に編集がないため解除すると空の userMeta エントリが削除されること
    await storage.bulkSetReadingStatus(["B701"], null);
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B701, undefined);

    // exportBackup / importBackup (restore_all / merge_meta) で readingStatus と rating が復元されること
    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B700.readingStatus, "finished");
    assert.equal(state.userMeta.B700.rating, 5);

    await storage.importBackup(
      { userMeta: { B701: { readingStatus: "unread", rating: 4 } } },
      { mode: "merge_meta" }
    );
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B701.readingStatus, "unread");
    assert.equal(state.userMeta.B701.rating, 4);
  });

  it("returns only newly added ASINs in mergeSyncedBooks.addedAsins", async () => {
    const storage = createStorage(createMockStorageArea());
    const first = await storage.mergeSyncedBooks(
      [
        { asin: "B800", title: "テスト本1" },
        { asin: "B800", title: "テスト本1 重複" },
        { asin: "B801", title: "テスト本2" },
      ],
      "library"
    );
    assert.deepEqual(first.addedAsins, ["B800", "B801"]);

    const second = await storage.mergeSyncedBooks(
      [
        { asin: "B800", title: "テスト本1 更新" },
        { asin: "B802", title: "テスト本3" },
      ],
      "library"
    );
    assert.deepEqual(second.addedAsins, ["B802"]);

    const third = await storage.mergeSyncedBooks([{ asin: "B801", title: "テスト本2 更新" }], "notebook");
    assert.deepEqual(third.addedAsins, []);
  });

  it("strips (Japanese Edition) on sync merge while preserving romanizedTitle detection", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B900000001", title: "「ぴえん」という病 (Japanese Edition)" },
        { asin: "B900000002", title: "テスト書籍（Japanese Edition）" },
        { asin: "B900000003", title: "aigakaerumentaruherusu (Japanese Edition)" },
      ],
      "library"
    );

    let state = await storage.loadAllState();
    assert.equal(state.books.B900000001.title, "「ぴえん」という病");
    assert.equal(state.books.B900000001.romanizedTitle, undefined);
    assert.equal(needsJapaneseTitleResolution(state.books.B900000001), false);

    assert.equal(state.books.B900000002.title, "テスト書籍");
    assert.equal(state.books.B900000002.romanizedTitle, undefined);

    assert.equal(state.books.B900000003.title, "aigakaerumentaruherusu");
    assert.equal(state.books.B900000003.romanizedTitle, true);
    assert.equal(needsJapaneseTitleResolution(state.books.B900000003), true);

    // 日本語タイトルが来た場合はアップグレードされて romanizedTitle が外れること
    await storage.mergeSyncedBooks(
      [{ asin: "B900000003", title: "AIが変えるメンタルヘルス (Japanese Edition)" }],
      null
    );
    state = await storage.loadAllState();
    assert.equal(state.books.B900000003.title, "AIが変えるメンタルヘルス");
    assert.equal(state.books.B900000003.romanizedTitle, undefined);
    assert.equal(needsJapaneseTitleResolution(state.books.B900000003), false);

    // 再同期でローマ字版が来ても日本語タイトルが保護されること
    await storage.mergeSyncedBooks(
      [{ asin: "B900000003", title: "aigakaerumentaruherusu (Japanese Edition)" }],
      "notebook"
    );
    state = await storage.loadAllState();
    assert.equal(state.books.B900000003.title, "AIが変えるメンタルヘルス");
    assert.equal(state.books.B900000003.romanizedTitle, undefined);
  });

  it("cleans up pre-existing stored book titles via cleanupStoredBookTitles", async () => {
    const area = createMockStorageArea();
    await area.set({
      sl_books: {
        B910000001: {
          asin: "B910000001",
          title: "既存日本語タイトル (2) (Japanese Edition)",
          autoSeries: "既存日本語タイトル (2) (Japanese Edition)",
          volume: null,
          volumeLabel: null,
        },
        B910000002: {
          asin: "B910000002",
          title: "kizonromanized (Japanese Edition)",
          autoSeries: "kizonromanized (Japanese Edition)",
          volume: null,
          volumeLabel: null,
        },
        B910000003: {
          asin: "B910000003",
          title: "日本語アップグレード済み",
          romanizedTitle: true,
        },
        B910000004: {
          asin: "B910000004",
          title: "Clean English Book",
        },
      },
    });

    const storage = createStorage(area);
    await storage.cleanupStoredBookTitles();
    const state = await storage.loadAllState();

    assert.equal(state.books.B910000001.title, "既存日本語タイトル (2)");
    assert.equal(state.books.B910000001.autoSeries, "既存日本語タイトル");
    assert.equal(state.books.B910000001.volume, 2);
    assert.equal(state.books.B910000001.romanizedTitle, undefined);

    assert.equal(state.books.B910000002.title, "kizonromanized");
    assert.equal(state.books.B910000002.romanizedTitle, true);
    assert.equal(needsJapaneseTitleResolution(state.books.B910000002), true);

    assert.equal(state.books.B910000003.title, "日本語アップグレード済み");
    assert.equal(state.books.B910000003.romanizedTitle, undefined);

    assert.equal(state.books.B910000004.title, "Clean English Book");
    assert.equal(state.books.B910000004.romanizedTitle, undefined);
  });

  it("persists trimmed multi-line reading memos across re-syncs and backups, and cleans empty entries", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B920000001", title: "メモテスト本A" },
        { asin: "B920000002", title: "メモテスト本B" },
      ],
      "library"
    );

    await storage.updateBookMeta("B920000001", {
      memo: "  1行目の感想\n2行目の要点  \n",
    });

    let state = await storage.loadAllState();
    assert.equal(state.userMeta.B920000001.memo, "1行目の感想\n2行目の要点");

    // 再同期してもメモが保持されること
    await storage.mergeSyncedBooks([{ asin: "B920000001", title: "メモテスト本A (改)" }], "library");
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B920000001.memo, "1行目の感想\n2行目の要点");

    // バックアップ復元 (restore_all / merge_meta) でメモが往復すること
    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B920000001.memo, "1行目の感想\n2行目の要点");

    await storage.importBackup(
      { userMeta: { B920000002: { memo: "  マージで復元されたメモ  " } } },
      { mode: "merge_meta" }
    );
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B920000002.memo, "マージで復元されたメモ");

    // 空白のみのメモに更新するとトリムされて空の userMeta エントリが削除されること
    await storage.updateBookMeta("B920000001", { memo: "   \n  \t " });
    state = await storage.loadAllState();
    assert.equal(state.userMeta.B920000001, undefined);
  });

  it("preserves existing syncedAt on re-sync while setting syncedAt for new books", async () => {
    const area = createMockStorageArea();
    await area.set({
      sl_books: {
        B930000001: {
          asin: "B930000001",
          title: "既存本",
          authors: ["著者A"],
          coverUrl: "",
          syncedAt: 1000000,
        },
      },
    });
    const storage = createStorage(area);

    await storage.mergeSyncedBooks(
      [
        { asin: "B930000001", title: "既存本" },
        { asin: "B930000002", title: "新着本" },
      ],
      "notebook"
    );
    await storage.mergeSyncedBooks([{ asin: "B930000001", title: "既存本 (改)" }], null);

    const state = await storage.loadAllState();
    assert.equal(state.books.B930000001.syncedAt, 1000000);
    assert.ok(state.books.B930000002.syncedAt > 1000000);
  });

  it("serializes concurrent writes and recovers cleanly after a rejected write", async () => {
    const base = createMockStorageArea();
    const delayedArea = {
      async get(keys) {
        await new Promise((r) => setTimeout(r, 2));
        return base.get(keys);
      },
      async set(obj) {
        await new Promise((r) => setTimeout(r, 2));
        return base.set(obj);
      },
      async remove(keys) {
        return base.remove(keys);
      },
    };
    const storage = createStorage(delayedArea);
    await storage.mergeSyncedBooks([{ asin: "B940000001", title: "並行テスト本" }], "library");

    await Promise.all([
      storage.updateBookMeta("B940000001", { memo: "並行メモ" }),
      storage.updateBookMeta("B940000001", { rating: 5 }),
      storage.bulkAddTag(["B940000001"], "テスト/並行"),
    ]);

    await assert.rejects(() => storage.importBackup({ books: [] }, { mode: "restore_all" }));
    await storage.updateBookMeta("B940000001", { readingStatus: "reading" });

    const state = await storage.loadAllState();
    assert.equal(state.userMeta.B940000001.memo, "並行メモ");
    assert.equal(state.userMeta.B940000001.rating, 5);
    assert.equal(state.userMeta.B940000001.readingStatus, "reading");
    assert.deepEqual(state.userMeta.B940000001.tags, ["テスト/並行"]);
  });

  it("validates backup structures and sanitizes coverUrl schemes", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        {
          asin: "B950000001",
          title: "URLテスト本",
          coverUrl: "javascript:alert(1)",
        },
        {
          asin: "B950000002",
          title: "正常URL本",
          coverUrl: "https://example.com/ok.jpg",
        },
      ],
      "library"
    );

    let state = await storage.loadAllState();
    assert.equal(state.books.B950000001.coverUrl, "");
    assert.equal(state.books.B950000002.coverUrl, "https://example.com/ok.jpg");

    await assert.rejects(() => storage.importBackup({ books: [] }, { mode: "restore_all" }));
    await assert.rejects(() => storage.importBackup({ highlights: "bad" }, { mode: "restore_all" }));
    await assert.rejects(() => storage.importBackup({ userMeta: [] }, { mode: "restore_all" }));
    await assert.rejects(() => storage.importBackup({ syncLog: [] }, { mode: "restore_all" }));

    await storage.importBackup(
      {
        books: {
          BAD_ROW: "not-an-object",
          B950000003: {
            asin: "B950000003",
            title: "復元テスト (2)",
            coverUrl: "javascript:alert(2)",
            sources: { library: true, bogus: "yes" },
          },
        },
        highlights: {
          BAD_HL: "not-an-array",
          B950000003: [{ text: "引用", color: "blue" }],
        },
        userMeta: {
          B950000003: { tags: ["復元タグ"] },
        },
        syncLog: { lastLibrarySyncAt: 12345, lastNotebookSyncAt: "bad" },
      },
      { mode: "restore_all" }
    );

    state = await storage.loadAllState();
    assert.equal(state.books.BAD_ROW, undefined);
    assert.equal(state.books.B950000003.coverUrl, "");
    assert.equal(state.books.B950000003.autoSeries, "復元テスト");
    assert.equal(state.books.B950000003.volume, 2);
    assert.deepEqual(state.books.B950000003.sources, { library: true });
    assert.equal(state.highlights.BAD_HL, undefined);
    assert.equal(state.highlights.B950000003.length, 1);
    assert.deepEqual(state.syncLog, { lastLibrarySyncAt: 12345, lastNotebookSyncAt: null });
  });

  it("tracks originType, reconciles returned Kindle+/Prime books, restores on re-borrow, and preserves in backups", async () => {
    const storage = createStorage(createMockStorageArea());

    await storage.mergeSyncedBooks(
      [
        { asin: "B960000001", title: "購入本", originType: "PURCHASE" },
        { asin: "B960000002", title: "Kindle+本", originType: "KINDLE_UNLIMITED" },
        { asin: "B960000003", title: "Prime本1", originType: "PRIME" },
        { asin: "B960000004", title: "Prime本2", originType: "PRIME" },
      ],
      "library"
    );

    let state = await storage.loadAllState();
    assert.equal(getBookOwnershipCategory(state.books.B960000001), "purchase");
    assert.equal(getBookOwnershipCategory(state.books.B960000002), "kindle_unlimited");
    assert.equal(getBookOwnershipCategory(state.books.B960000003), "prime");
    assert.equal(getBookOwnershipCategory({ asin: "N1", sources: { notebook: true } }), null);
    assert.equal(getBookOwnershipCategory({ asin: "L1", sources: { library: true } }), "purchase");

    // KINDLE_UNLIMITED が 0 件（最後の1冊返却）、PRIME は B960000003 のみ残存
    const rec1 = await storage.reconcileBorrowedBooks({
      activeAsinsByOrigin: { KINDLE_UNLIMITED: [], PRIME: ["B960000003"] },
      checkedOrigins: ["KINDLE_UNLIMITED", "PRIME"],
    });
    assert.equal(rec1.returnedCount, 2);
    assert.equal(rec1.restoredCount, 0);

    state = await storage.loadAllState();
    assert.equal(getBookOwnershipCategory(state.books.B960000001), "purchase");
    assert.equal(getBookOwnershipCategory(state.books.B960000002), "returned");
    assert.equal(getBookOwnershipCategory(state.books.B960000003), "prime");
    assert.equal(getBookOwnershipCategory(state.books.B960000004), "returned");

    // バックアップ復元 (restore_all) でも originType / returned が維持されること
    const backup = await storage.exportBackup({ includeLibraryData: true });
    await storage.clearAllData();
    await storage.importBackup(backup, { mode: "restore_all" });
    state = await storage.loadAllState();
    assert.equal(state.books.B960000002.originType, "KINDLE_UNLIMITED");
    assert.equal(state.books.B960000002.returned, true);
    assert.equal(getBookOwnershipCategory(state.books.B960000004), "returned");

    // 返却済みの Prime 本を購入したら PURCHASE に更新され returned が解除されること
    await storage.mergeSyncedBooks(
      [{ asin: "B960000004", title: "Prime本2", originType: "PURCHASE" }],
      "library"
    );
    state = await storage.loadAllState();
    assert.equal(getBookOwnershipCategory(state.books.B960000004), "purchase");
    assert.equal(state.books.B960000004.returned, undefined);

    // 借り直しが reconcileBorrowedBooks で戻った場合も returned が解除されること
    const rec2 = await storage.reconcileBorrowedBooks({
      activeAsinsByOrigin: { KINDLE_UNLIMITED: ["B960000002"] },
      checkedOrigins: ["KINDLE_UNLIMITED"],
    });
    assert.equal(rec2.restoredCount, 1);
    state = await storage.loadAllState();
    assert.equal(getBookOwnershipCategory(state.books.B960000002), "kindle_unlimited");
    assert.equal(state.books.B960000002.returned, undefined);
    // checkedOrigins に含まれない PRIME は影響を受けないこと
    assert.equal(getBookOwnershipCategory(state.books.B960000003), "prime");
  });
});
