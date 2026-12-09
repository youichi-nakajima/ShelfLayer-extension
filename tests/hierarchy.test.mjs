import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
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

describe("normalizeHierarchyPath & splitHierarchyPath", () => {
  it("normalizes full-width slashes, extra spaces, and empty segments", () => {
    assert.equal(
      normalizeHierarchyPath(" 技術 ／ 設計 // アーキテクチャ/ "),
      "技術/設計/アーキテクチャ"
    );
    assert.deepEqual(splitHierarchyPath("  漫画 / SF / "), ["漫画", "SF"]);
    assert.deepEqual(splitHierarchyPath(" / / "), []);
  });
});

describe("matchesHierarchyPrefix", () => {
  it("matches exact path and descendants on slash boundaries only", () => {
    assert.equal(matchesHierarchyPrefix("技術", "技術"), true);
    assert.equal(matchesHierarchyPrefix("技術/設計", "技術"), true);
    assert.equal(matchesHierarchyPrefix("技術/設計/DDD", "技術/設計"), true);
    assert.equal(matchesHierarchyPrefix("技術書", "技術"), false);
    assert.equal(matchesHierarchyPrefix("技術書/設計", "技術"), false);
  });
});

describe("renameHierarchyPrefix", () => {
  it("renames exact and descendant prefixes and preserves unrelated paths", () => {
    assert.equal(renameHierarchyPrefix("技術/設計", "技術", "Tech"), "Tech/設計");
    assert.equal(renameHierarchyPrefix("技術", "技術", "Tech"), "Tech");
    assert.equal(renameHierarchyPrefix("技術/設計/DDD", "技術/設計", ""), "DDD");
    assert.equal(renameHierarchyPrefix("技術書/設計", "技術", "Tech"), "技術書/設計");
  });
});

describe("buildHierarchyTree", () => {
  it("counts unique itemIds across parent nodes", () => {
    const tree = buildHierarchyTree([
      { path: "技術/設計", itemId: "B1" },
      { path: "技術/実装", itemId: "B1" },
      { path: "技術/設計", itemId: "B2" },
      { path: "漫画/ファンタジー", itemId: "B3" },
    ]);

    const tech = tree.find((n) => n.name === "技術");
    assert.ok(tech);
    assert.equal(tech.count, 2);
    assert.equal(tech.directCount, 0);
    assert.equal(tech.children.length, 2);
    const design = tech.children.find((n) => n.name === "設計");
    assert.equal(design.count, 2);
    assert.equal(design.directCount, 2);
  });
});

describe("buildSeriesFolderTree", () => {
  it("places flat series at root, nested series in folders, and avoids duplicating parent-named groups", () => {
    const groups = [
      { key: "単巻", name: "単巻", books: [{ asin: "B0" }], totalHighlights: 0 },
      { key: "技術書", name: "技術書", books: [{ asin: "B1" }], totalHighlights: 2 },
      {
        key: "技術書/設計",
        name: "技術書/設計",
        books: [{ asin: "B2" }, { asin: "B3" }],
        totalHighlights: 5,
      },
      {
        key: "漫画/sf/銀河",
        name: "漫画/SF/銀河",
        books: [{ asin: "B4" }],
        totalHighlights: 1,
      },
    ];

    const tree = buildSeriesFolderTree(groups);
    // ルート直下のグループには「単巻」のみ（「技術書」はフォルダ側へ入るため二重表示されない）
    assert.deepEqual(
      tree.groups.map((g) => g.name),
      ["単巻"]
    );

    const techFolder = tree.children.find((c) => c.path === "技術書");
    assert.ok(techFolder);
    assert.equal(techFolder.totalBooks, 3);
    assert.equal(techFolder.totalHighlights, 7);
    assert.deepEqual(
      techFolder.groups.map((g) => g.name),
      ["技術書", "技術書/設計"]
    );

    const mangaFolder = tree.children.find((c) => c.path === "漫画");
    assert.ok(mangaFolder);
    assert.equal(mangaFolder.children[0].path, "漫画/SF");
    assert.equal(mangaFolder.children[0].groups[0].name, "漫画/SF/銀河");
  });

  it("aggregates latestSyncedAt and sorts folders by syncedAt, bookCount, highlightCount, and rating", () => {
    const groups = [
      {
        key: "あ/古い",
        name: "あ/古い",
        books: [{ asin: "B1", syncedAt: 100 }, { asin: "B2", syncedAt: 150 }],
        totalHighlights: 10,
        avgRating: 3.5,
      },
      {
        key: "か/中堅",
        name: "か/中堅",
        books: [{ asin: "B3", syncedAt: 200 }],
        totalHighlights: 20,
        avgRating: 5,
      },
      {
        key: "さ/最新",
        name: "さ/最新",
        books: [{ asin: "B4", syncedAt: 500 }, { asin: "B5", syncedAt: 550 }, { asin: "B6", syncedAt: 600 }],
        totalHighlights: 5,
        avgRating: 4,
      },
    ];

    const bySynced = buildSeriesFolderTree(groups, { sortBy: "syncedAt" });
    assert.equal(bySynced.latestSyncedAt, 600);
    assert.deepEqual(
      bySynced.children.map((c) => c.name),
      ["さ", "か", "あ"]
    );
    assert.equal(bySynced.children[0].latestSyncedAt, 600);
    assert.equal(bySynced.children[1].latestSyncedAt, 200);
    assert.equal(bySynced.children[2].latestSyncedAt, 150);

    const byBookCount = buildSeriesFolderTree(groups, { sortBy: "bookCount" });
    assert.deepEqual(
      byBookCount.children.map((c) => c.name),
      ["さ", "あ", "か"]
    );

    const byHighlightCount = buildSeriesFolderTree(groups, { sortBy: "highlightCount" });
    assert.deepEqual(
      byHighlightCount.children.map((c) => c.name),
      ["か", "あ", "さ"]
    );

    const byRating = buildSeriesFolderTree(groups, { sortBy: "rating" });
    assert.equal(byRating.maxRating, 5);
    assert.deepEqual(
      byRating.children.map((c) => c.name),
      ["か", "さ", "あ"]
    );
  });
});

describe("getParentHierarchyPath, findSeriesFolderNode & countFolderSeriesGroups", () => {
  it("resolves parent paths, searches folder nodes with exact/fallback mode, and counts nested series", () => {
    assert.equal(getParentHierarchyPath("漫画 ／ SF / 銀河"), "漫画/SF");
    assert.equal(getParentHierarchyPath("漫画/SF"), "漫画");
    assert.equal(getParentHierarchyPath("単巻"), "");
    assert.equal(getParentHierarchyPath(""), "");

    const groups = [
      { key: "__no_series__", name: "", isNoSeries: true, books: [{ asin: "B0" }], totalHighlights: 0 },
      { key: "単巻", name: "単巻", books: [{ asin: "B1" }], totalHighlights: 0 },
      { key: "技術書", name: "技術書", books: [{ asin: "B2" }], totalHighlights: 1 },
      { key: "技術書/設計", name: "技術書/設計", books: [{ asin: "B3" }], totalHighlights: 2 },
      { key: "漫画/sf/銀河", name: "漫画/SF/銀河", books: [{ asin: "B4" }], totalHighlights: 0 },
      { key: "漫画/sf/星界", name: "漫画/SF/星界", books: [{ asin: "B5" }], totalHighlights: 0 },
      { key: "漫画/日常/ねこ", name: "漫画/日常/ねこ", books: [{ asin: "B6" }], totalHighlights: 0 },
    ];
    const tree = buildSeriesFolderTree(groups);

    assert.equal(findSeriesFolderNode(tree, "", { exact: true }), tree);
    assert.equal(findSeriesFolderNode(tree, "漫画/sf", { exact: true })?.path, "漫画/SF");
    assert.equal(findSeriesFolderNode(tree, "漫画/SF/銀河", { exact: true }), null);
    assert.equal(findSeriesFolderNode(tree, "漫画/SF/銀河", { exact: false })?.path, "漫画/SF");
    assert.equal(findSeriesFolderNode(tree, "存在しない階層", { exact: true }), null);
    assert.equal(findSeriesFolderNode(tree, "存在しない階層", { exact: false }), tree);

    const mangaFolder = findSeriesFolderNode(tree, "漫画", { exact: true });
    const techFolder = findSeriesFolderNode(tree, "技術書", { exact: true });
    assert.equal(countFolderSeriesGroups(mangaFolder), 3);
    assert.equal(countFolderSeriesGroups(techFolder), 2);
    assert.equal(countFolderSeriesGroups(tree), 6);
  });
});

describe("buildAuthorTags", () => {
  it("builds deduplicated 著者/<name> tags and ignores unknown or empty authors", () => {
    assert.deepEqual(
      buildAuthorTags(["蒼井 レン", "著者不明", "", "A / B", "蒼井 レン"]),
      ["著者/蒼井 レン", "著者/A・B"]
    );
    assert.deepEqual(buildAuthorTags("佐藤 美咲"), ["著者/佐藤 美咲"]);
    assert.deepEqual(buildAuthorTags([]), []);
  });
});
