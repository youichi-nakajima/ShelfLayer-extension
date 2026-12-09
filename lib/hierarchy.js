/**
 * Obsidian スタイルの `/` 区切り階層パス処理・ツリー構築ユーティリティ。
 */

import { compareJapaneseNatural } from "./natural-sort.js";

export const AUTHOR_TAG_PREFIX = "著者";

/**
 * 著者名配列（または文字列）から重複なしの `著者/<著者名>` タグ配列を生成する。
 * @param {string[] | string} authors
 * @returns {string[]}
 */
export function buildAuthorTags(authors) {
  const list = Array.isArray(authors)
    ? authors
    : typeof authors === "string"
      ? [authors]
      : [];

  const seen = new Set();
  const tags = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "著者不明") continue;
    const sanitized = trimmed.replace(/\s*[\/／]+\s*/g, "・").trim();
    if (!sanitized) continue;
    const tag = normalizeHierarchyPath(`${AUTHOR_TAG_PREFIX}/${sanitized}`);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

/**
 * 階層パスを正規化する（全角スラッシュ統一・前後空白除去・空セグメント除去）。
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeHierarchyPath(rawPath) {
  if (typeof rawPath !== "string") return "";
  return rawPath
    .replace(/／/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter(Boolean)
    .join("/");
}

/**
 * 正規化済み階層パスをセグメント配列に分割する。
 * @param {string} rawPath
 * @returns {string[]}
 */
export function splitHierarchyPath(rawPath) {
  const norm = normalizeHierarchyPath(rawPath);
  return norm ? norm.split("/") : [];
}

/**
 * itemPath が filterPrefix 自身またはその配下に属するかを `/` 境界で判定する。
 * 例: "技術書" は "技術" に一致しない。"技術/設計" は "技術" に一致する。
 * @param {string} itemPath
 * @param {string} filterPrefix
 * @returns {boolean}
 */
export function matchesHierarchyPrefix(itemPath, filterPrefix) {
  const normItem = normalizeHierarchyPath(itemPath).toLowerCase();
  const normPrefix = normalizeHierarchyPath(filterPrefix).toLowerCase();
  if (!normItem || !normPrefix) return false;
  return normItem === normPrefix || normItem.startsWith(`${normPrefix}/`);
}

/**
 * 階層のプレフィックスを一括リネームする。
 * newPrefix が空の場合は該当プレフィックスを取り除く（完全一致時は空文字を返す）。
 * @param {string} itemPath
 * @param {string} oldPrefix
 * @param {string} newPrefix
 * @returns {string}
 */
export function renameHierarchyPrefix(itemPath, oldPrefix, newPrefix) {
  const normItem = normalizeHierarchyPath(itemPath);
  const normOld = normalizeHierarchyPath(oldPrefix);
  const normNew = normalizeHierarchyPath(newPrefix);
  if (!normItem || !normOld) return normItem;

  const lowerItem = normItem.toLowerCase();
  const lowerOld = normOld.toLowerCase();

  if (lowerItem === lowerOld) {
    return normNew;
  }
  if (lowerItem.startsWith(`${lowerOld}/`)) {
    const suffix = normItem.slice(normOld.length + 1);
    return normNew ? `${normNew}/${suffix}` : suffix;
  }
  return normItem;
}

/**
 * `{ path, itemId }` の配列から折りたたみ可能な階層ツリーを構築する。
 * 親ノードの `count` は配下を含むユニーク itemId 数となる。
 * @param {Array<{ path: string, itemId: string }>} entries
 * @returns {Array<object>}
 */
export function buildHierarchyTree(entries) {
  const rootChildrenMap = new Map();

  for (const entry of entries || []) {
    const segments = splitHierarchyPath(entry?.path);
    const itemId = entry?.itemId;
    if (segments.length === 0 || !itemId) continue;

    let currentMap = rootChildrenMap;
    let currentPathParts = [];

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const key = seg.toLowerCase();
      currentPathParts.push(seg);

      let node = currentMap.get(key);
      if (!node) {
        node = {
          name: seg,
          path: currentPathParts.join("/"),
          depth: i + 1,
          itemIds: new Set(),
          directItemIds: new Set(),
          _childrenMap: new Map(),
          children: [],
          count: 0,
          directCount: 0,
        };
        currentMap.set(key, node);
      }

      node.itemIds.add(itemId);
      if (i === segments.length - 1) {
        node.directItemIds.add(itemId);
      }
      currentMap = node._childrenMap;
    }
  }

  function finalize(map) {
    const nodes = Array.from(map.values()).sort((a, b) =>
      compareJapaneseNatural(a.name, b.name)
    );
    for (const node of nodes) {
      node.count = node.itemIds.size;
      node.directCount = node.directItemIds.size;
      node.children = finalize(node._childrenMap);
      delete node._childrenMap;
      delete node.directItemIds;
    }
    return nodes;
  }

  return finalize(rootChildrenMap);
}

/**
 * groupBooksBySeries の出力配列を `/` 階層フォルダツリーへ整理する。
 * 単一階層のシリーズはルートの `groups` にフラット配置し、二重表示を防ぐ。
 * @param {Array<object>} seriesGroups
 * @param {{ sortBy?: "seriesName" | "bookCount" | "highlightCount" | "syncedAt" | "rating" }} [options]
 * @returns {{ groups: Array<object>, children: Array<object>, latestSyncedAt: number, maxRating: number }}
 */
export function buildSeriesFolderTree(seriesGroups, { sortBy = "seriesName" } = {}) {
  const folderKeySet = new Set();

  for (const group of seriesGroups || []) {
    const segments = splitHierarchyPath(group.name);
    for (let i = 1; i < segments.length; i += 1) {
      folderKeySet.add(segments.slice(0, i).join("/").toLowerCase());
    }
  }

  const root = {
    name: "",
    path: "",
    depth: 0,
    groups: [],
    _childrenMap: new Map(),
    children: [],
    totalBooks: 0,
    totalHighlights: 0,
    latestSyncedAt: 0,
    maxRating: 0,
    allAsins: [],
  };

  function ensureFolderNode(segments) {
    let current = root;
    const acc = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      acc.push(seg);
      const key = seg.toLowerCase();
      let child = current._childrenMap.get(key);
      if (!child) {
        child = {
          name: seg,
          path: acc.join("/"),
          depth: i + 1,
          groups: [],
          _childrenMap: new Map(),
          children: [],
          totalBooks: 0,
          totalHighlights: 0,
          latestSyncedAt: 0,
          maxRating: 0,
          allAsins: [],
        };
        current._childrenMap.set(key, child);
      }
      current = child;
    }
    return current;
  }

  for (const group of seriesGroups || []) {
    const segments = splitHierarchyPath(group.name);
    if (segments.length === 0) {
      root.groups.push(group);
      continue;
    }

    const fullKey = segments.join("/").toLowerCase();
    if (folderKeySet.has(fullKey)) {
      const folder = ensureFolderNode(segments);
      folder.groups.push(group);
    } else if (segments.length === 1) {
      root.groups.push(group);
    } else {
      const folder = ensureFolderNode(segments.slice(0, -1));
      folder.groups.push(group);
    }
  }

  function finalizeFolder(node) {
    const children = Array.from(node._childrenMap.values());
    delete node._childrenMap;

    let totalBooks = 0;
    let totalHighlights = 0;
    let latestSyncedAt = 0;
    let maxRating = 0;
    const asins = [];

    for (const g of node.groups) {
      totalBooks += g.books.length;
      totalHighlights += g.totalHighlights || 0;
      if ((g.avgRating || 0) > maxRating) {
        maxRating = g.avgRating || 0;
      }
      for (const b of g.books) {
        asins.push(b.asin);
        const ts = b?.syncedAt || 0;
        if (ts > latestSyncedAt) latestSyncedAt = ts;
      }
    }

    for (const child of children) {
      finalizeFolder(child);
      totalBooks += child.totalBooks;
      totalHighlights += child.totalHighlights;
      if ((child.latestSyncedAt || 0) > latestSyncedAt) {
        latestSyncedAt = child.latestSyncedAt || 0;
      }
      if ((child.maxRating || 0) > maxRating) {
        maxRating = child.maxRating || 0;
      }
      asins.push(...child.allAsins);
    }

    children.sort((a, b) => {
      if (sortBy === "syncedAt") {
        return (b.latestSyncedAt || 0) - (a.latestSyncedAt || 0) || compareJapaneseNatural(a.name, b.name);
      }
      if (sortBy === "bookCount") {
        return (b.totalBooks || 0) - (a.totalBooks || 0) || compareJapaneseNatural(a.name, b.name);
      }
      if (sortBy === "highlightCount") {
        return (b.totalHighlights || 0) - (a.totalHighlights || 0) || compareJapaneseNatural(a.name, b.name);
      }
      if (sortBy === "rating") {
        return (b.maxRating || 0) - (a.maxRating || 0) || compareJapaneseNatural(a.name, b.name);
      }
      return compareJapaneseNatural(a.name, b.name);
    });

    node.children = children;
    node.totalBooks = totalBooks;
    node.totalHighlights = totalHighlights;
    node.latestSyncedAt = latestSyncedAt;
    node.maxRating = maxRating;
    node.allAsins = asins;
    return node;
  }

  return finalizeFolder(root);
}

/**
 * 階層パスの親パスを返す（ルート直下の場合は空文字）。
 * @param {string} rawPath
 * @returns {string}
 */
export function getParentHierarchyPath(rawPath) {
  const segments = splitHierarchyPath(rawPath);
  return segments.length > 1 ? segments.slice(0, -1).join("/") : "";
}

/**
 * buildSeriesFolderTree のツリーから指定パスに一致するフォルダノードを検索する。
 * exact=false の場合、完全一致しないときも最も深く一致した祖先ノードを返す。
 * @param {object | null} rootFolder
 * @param {string} targetPath
 * @param {{ exact?: boolean }} [options]
 * @returns {object | null}
 */
export function findSeriesFolderNode(rootFolder, targetPath, { exact = false } = {}) {
  if (!rootFolder) return null;
  const segments = splitHierarchyPath(targetPath);
  if (segments.length === 0) return rootFolder;

  let current = rootFolder;
  for (const seg of segments) {
    const targetKey = seg.toLowerCase();
    const next = (current.children || []).find(
      (child) => typeof child?.name === "string" && child.name.toLowerCase() === targetKey
    );
    if (!next) {
      return exact ? null : current;
    }
    current = next;
  }
  return current;
}

/**
 * フォルダ配下に含まれるシリーズグループ数（直下・子孫含む）をカウントする。
 * @param {object | null} folderNode
 * @returns {number}
 */
export function countFolderSeriesGroups(folderNode) {
  if (!folderNode) return 0;
  let count = 0;
  for (const group of folderNode.groups || []) {
    if (!group?.isNoSeries) {
      count += 1;
    }
  }
  for (const child of folderNode.children || []) {
    count += countFolderSeriesGroups(child);
  }
  return count;
}
