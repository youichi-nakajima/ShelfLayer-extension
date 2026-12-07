import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorTags,
  buildHierarchyTree,
  buildSeriesFolderTree,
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
