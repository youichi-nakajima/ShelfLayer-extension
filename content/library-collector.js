(function initLibraryCollector() {
  if (window.__shelfLayerLibraryLoaded) return;
  window.__shelfLayerLibraryLoaded = true;

  const S = window.ShelfLayerSelectors;
  let cancelRequested = false;

  const QUERY_SIZE = 50;
  const MAX_API_PAGES = 500;
  const API_PAGE_DELAY_MS = 120;
  const INCREMENTAL_STAGNANT_PAGES = 2;
  const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isSignInPage() {
    if (location.href.includes("/ap/signin")) return true;
    return S.authIndicators.some((sel) => Boolean(document.querySelector(sel)));
  }

  function extractAsinFromCard(card) {
    const directAttrs = [
      card.getAttribute("data-asin"),
      card.getAttribute("id"),
      card.getAttribute("aria-labelledby"),
    ];
    for (const val of directAttrs) {
      if (!val) continue;
      const m = val.match(S.library.asinPattern);
      if (m) return m[1];
    }

    const innerCandidates =
      typeof card.querySelectorAll === "function"
        ? Array.from(card.querySelectorAll("[data-asin], a[href*='asin='], [id]"))
        : [card.querySelector("[data-asin], [id*='B'], a[href*='asin=']")].filter(Boolean);

    for (const innerMatch of innerCandidates) {
      for (const candidate of [
        innerMatch.getAttribute?.("data-asin"),
        innerMatch.getAttribute?.("href"),
        innerMatch.getAttribute?.("id"),
      ]) {
        if (!candidate) continue;
        const m = candidate.match(S.library.asinPattern);
        if (m) return m[1];
      }
    }
    return "";
  }

  function firstText(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      const txt = (el?.textContent || "").trim();
      if (txt) return txt;
    }
    return "";
  }

  function extractCoverUrl(card) {
    for (const sel of S.library.coverImgCandidates) {
      const img = card.querySelector(sel);
      const src = img?.getAttribute("src") || "";
      if (src && !src.startsWith("data:image/gif")) {
        return src;
      }
    }
    return "";
  }

  function mergeBookIntoMap(bookMap, book) {
    if (!book?.asin) return 0;
    const originType =
      typeof book.originType === "string" && book.originType.trim()
        ? book.originType.trim().toUpperCase()
        : null;
    const existing = bookMap.get(book.asin);
    if (!existing) {
      bookMap.set(book.asin, {
        asin: book.asin,
        title: book.title || book.asin,
        authors: Array.isArray(book.authors) ? book.authors : [],
        coverUrl: book.coverUrl || "",
        ...(originType ? { originType } : {}),
      });
      return 1;
    }
    if ((!existing.title || existing.title === book.asin) && book.title) {
      existing.title = book.title;
    }
    if (existing.authors.length === 0 && Array.isArray(book.authors) && book.authors.length > 0) {
      existing.authors = book.authors;
    }
    if (!existing.coverUrl && book.coverUrl) {
      existing.coverUrl = book.coverUrl;
    }
    if (originType && (!existing.originType || (existing.originType !== "PURCHASE" && originType === "PURCHASE"))) {
      existing.originType = originType;
    }
    return 0;
  }

  function normalizeApiAuthors(rawAuthors) {
    const list = Array.isArray(rawAuthors)
      ? rawAuthors
      : typeof rawAuthors === "string"
        ? [rawAuthors]
        : [];
    const seen = new Set();
    const cleaned = [];

    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.replace(/^[:：\s]+|[:：\s]+$/g, "");
      if (!trimmed) continue;

      for (const segment of trimmed.split(/[:：]+/)) {
        const normalized = segment
          .replace(
            /([\u3040-\u309F\u30A0-\u30FF\u3005\u30FC\u3400-\u4DBF\u4E00-\u9FFF])\s*,\s*([\u3040-\u309F\u30A0-\u30FF\u3005\u30FC\u3400-\u4DBF\u4E00-\u9FFF])/g,
            "$1 $2"
          )
          .replace(/\s+/g, " ")
          .trim();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        cleaned.push(normalized);
      }
    }

    return cleaned;
  }

  function extractBookFromApiItem(item) {
    const asin = String(item?.asin || "").trim();
    if (!asin) return null;
    const title = String(item?.title || "").trim() || asin;
    const authors = normalizeApiAuthors(item?.authors);
    const coverUrl = String(item?.productUrl || item?.coverUrl || "").trim();
    const originType =
      typeof item?.originType === "string" && item.originType.trim()
        ? item.originType.trim().toUpperCase()
        : null;
    return {
      asin,
      title,
      authors,
      coverUrl,
      ...(originType ? { originType } : {}),
    };
  }

  function sendProgress(payload) {
    chrome.runtime.sendMessage({ type: "SYNC_PROGRESS", source: "library", ...payload }).catch(() => {});
  }

  async function fetchApiWithRetry(url) {
    const options = {
      credentials: "include",
      headers: { Accept: "application/json, text/plain, */*" },
    };
    let res = await fetch(url, options);

    if (RETRYABLE_HTTP_STATUSES.has(res.status)) {
      await sleep(1000);
      if (cancelRequested) {
        throw new Error("SYNC_CANCELLED");
      }
      res = await fetch(url, options);
    }

    return res;
  }

  async function fetchLibraryViaApi({
    existingAsins = [],
    forceFullSync = false,
    maxConsecutiveKnownPages = INCREMENTAL_STAGNANT_PAGES,
  } = {}) {
    const knownAsinSet = new Set(
      Array.from(existingAsins || [], (a) => (typeof a === "string" ? a.trim() : "")).filter(Boolean)
    );
    const isIncremental = !forceFullSync && knownAsinSet.size > 0;
    const bookMap = new Map();
    const newBookMap = new Map();
    const seenTokens = new Set();
    let paginationToken = "";
    let consecutiveKnownPages = 0;
    let stoppedEarly = false;

    for (let page = 0; page < MAX_API_PAGES; page += 1) {
      if (cancelRequested) {
        throw new Error("SYNC_CANCELLED");
      }

      const params = new URLSearchParams({
        query: "",
        libraryType: "BOOKS",
        sortType: "recency",
        querySize: String(QUERY_SIZE),
      });
      if (paginationToken) {
        params.set("paginationToken", paginationToken);
      }

      const url = `/kindle-library/search?${params.toString()}`;
      const res = await fetchApiWithRetry(url);

      if ((res.redirected && res.url && res.url.includes("/ap/signin")) || res.status === 401) {
        throw new Error("AUTH_REQUIRED");
      }

      if (!res.ok) {
        if (page === 0 || bookMap.size === 0) {
          throw new Error("API_UNAVAILABLE");
        }
        console.warn(`[ShelfLayer] API ページ ${page + 1} で HTTP ${res.status} が返ったため取得を終了します`);
        break;
      }

      let data;
      try {
        data = await res.json();
      } catch {
        if (page === 0 || bookMap.size === 0) {
          throw new Error("API_UNAVAILABLE");
        }
        console.warn(`[ShelfLayer] API ページ ${page + 1} の JSON 解析に失敗したため取得を終了します`);
        break;
      }

      if (!data || !Array.isArray(data.itemsList)) {
        if (page === 0 || bookMap.size === 0) {
          throw new Error("API_UNAVAILABLE");
        }
        console.warn(`[ShelfLayer] API ページ ${page + 1} の応答形式が想定外のため取得を終了します`);
        break;
      }

      let pageValidCount = 0;
      let pageNewCount = 0;
      for (const item of data.itemsList) {
        const book = extractBookFromApiItem(item);
        if (book) {
          pageValidCount += 1;
          const alreadyInRun = bookMap.has(book.asin);
          mergeBookIntoMap(bookMap, book);
          if (!knownAsinSet.has(book.asin)) {
            mergeBookIntoMap(newBookMap, book);
            if (!alreadyInRun) {
              pageNewCount += 1;
            }
          }
        }
      }

      if (isIncremental) {
        if (pageValidCount > 0 && pageNewCount === 0) {
          consecutiveKnownPages += 1;
        } else if (pageNewCount > 0) {
          consecutiveKnownPages = 0;
        }
      }

      const totalCount = typeof data.totalCount === "number" ? data.totalCount : null;
      if (isIncremental) {
        sendProgress({
          current: bookMap.size,
          total: null,
          title: `新着蔵書を確認中 (${bookMap.size} 冊確認 / 新着 ${newBookMap.size} 冊)`,
        });
      } else {
        sendProgress({
          current: bookMap.size,
          total: totalCount,
          title: `蔵書を高速取得中 (${bookMap.size} 冊検出)`,
        });
      }

      const nextToken = typeof data.paginationToken === "string" ? data.paginationToken.trim() : "";
      if (!nextToken || seenTokens.has(nextToken)) {
        break;
      }
      if (isIncremental && consecutiveKnownPages >= maxConsecutiveKnownPages) {
        stoppedEarly = true;
        break;
      }
      seenTokens.add(nextToken);
      paginationToken = nextToken;

      await sleep(API_PAGE_DELAY_MS);
    }

    const resultBooks = isIncremental ? Array.from(newBookMap.values()) : Array.from(bookMap.values());
    return {
      books: resultBooks,
      checkedBooks: bookMap.size,
      newBooks: newBookMap.size,
      mode: isIncremental ? "incremental" : "full",
      stoppedEarly,
    };
  }

  function collectVisibleCards(bookMap) {
    const seenEls = new Set();
    let added = 0;

    for (const sel of S.library.bookCardCandidates) {
      const cards = document.querySelectorAll(sel);
      for (const card of cards) {
        if (seenEls.has(card)) continue;
        seenEls.add(card);

        const asin = extractAsinFromCard(card);
        if (!asin) continue;

        const title = firstText(card, S.library.titleCandidates) || card.getAttribute("aria-label") || "";
        const authorRaw = firstText(card, S.library.authorCandidates);
        const coverUrl = extractCoverUrl(card);

        if (!title && !coverUrl) continue;

        const authors =
          authorRaw && authorRaw !== title
            ? authorRaw.split(/[,、/]/).map((s) => s.trim()).filter(Boolean)
            : [];

        added += mergeBookIntoMap(bookMap, {
          asin,
          title: title || asin,
          authors,
          coverUrl,
        });
      }
    }
    return added;
  }

  function findScrollContainer() {
    for (const sel of S.library.scrollContainerCandidates) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 100) {
        return el;
      }
    }
    return document.scrollingElement || document.documentElement;
  }

  async function collectLibraryViaDomScroll() {
    const bookMap = new Map();
    const scroller = findScrollContainer();
    const initialScrollTop = scroller.scrollTop;

    collectVisibleCards(bookMap);
    sendProgress({
      current: bookMap.size,
      total: null,
      title: `${bookMap.size} 冊を検出中...`,
    });

    let stagnantSteps = 0;
    let bottomStagnant = 0;
    const MAX_STEPS = 2000;
    const MAX_STAGNANT = 10;
    const MAX_BOTTOM_STAGNANT = 6;

    try {
      for (let step = 0; step < MAX_STEPS; step += 1) {
        if (cancelRequested) {
          throw new Error("SYNC_CANCELLED");
        }

        const viewportHeight =
          scroller === document.scrollingElement || scroller === document.documentElement
            ? window.innerHeight
            : scroller.clientHeight;
        const delta = Math.max(400, Math.floor(viewportHeight * 0.75));
        const prevTop = scroller.scrollTop;
        scroller.scrollTop = prevTop + delta;

        await sleep(600);
        if (cancelRequested) {
          throw new Error("SYNC_CANCELLED");
        }

        let added = collectVisibleCards(bookMap);

        const reachedBottom =
          scroller.scrollTop + viewportHeight >= scroller.scrollHeight - 20 ||
          scroller.scrollTop === prevTop;

        if (reachedBottom && added === 0) {
          await sleep(1000);
          if (cancelRequested) {
            throw new Error("SYNC_CANCELLED");
          }
          added += collectVisibleCards(bookMap);
        }

        sendProgress({
          current: bookMap.size,
          total: null,
          title: `蔵書スキャン中 (${bookMap.size} 冊検出)`,
        });

        if (added === 0) {
          stagnantSteps += 1;
          if (reachedBottom) {
            bottomStagnant += 1;
          }
        } else {
          stagnantSteps = 0;
          bottomStagnant = 0;
        }

        if (reachedBottom && bottomStagnant >= MAX_BOTTOM_STAGNANT) break;
        if (stagnantSteps >= MAX_STAGNANT) break;
      }
    } finally {
      scroller.scrollTop = initialScrollTop;
    }

    return Array.from(bookMap.values());
  }

  async function runLibrarySync(options = {}) {
    cancelRequested = false;

    try {
      if (isSignInPage()) {
        chrome.runtime.sendMessage({
          type: "SYNC_ERROR",
          source: "library",
          code: "AUTH_REQUIRED",
          message: "Kindle にログインしてから再度同期してください。",
        });
        return;
      }

      let apiResult = null;

      try {
        apiResult = await fetchLibraryViaApi(options);
      } catch (err) {
        if (err?.message === "AUTH_REQUIRED" || err?.message === "SYNC_CANCELLED") {
          throw err;
        }
        console.warn("[ShelfLayer] API 取得に失敗したため DOM スクロール方式へ切り替えます:", err);
        apiResult = null;
      }

      if (apiResult && apiResult.checkedBooks > 0) {
        chrome.runtime.sendMessage({
          type: "SYNC_COMPLETE",
          source: "library",
          books: apiResult.books,
          stats: {
            totalBooks: apiResult.books.length,
            checkedBooks: apiResult.checkedBooks,
            newBooks: apiResult.newBooks,
            method: "api",
            mode: apiResult.mode,
            stoppedEarly: apiResult.stoppedEarly,
          },
        });
        return;
      }

      sendProgress({
        current: 0,
        total: null,
        title: "DOM スクロール方式で蔵書をスキャン中...",
      });
      const books = await collectLibraryViaDomScroll();

      if (books.length === 0) {
        chrome.runtime.sendMessage({
          type: "SYNC_ERROR",
          source: "library",
          code: "NO_BOOKS_FOUND",
          message:
            "ライブラリ画面から書籍カードを検出できませんでした。Kindle ライブラリページが表示されているか確認するか、content/kindle-selectors.js のセレクタを調整してください。",
        });
        return;
      }

      chrome.runtime.sendMessage({
        type: "SYNC_COMPLETE",
        source: "library",
        books,
        stats: {
          totalBooks: books.length,
          checkedBooks: books.length,
          newBooks: books.length,
          method: "dom",
          mode: "full",
          stoppedEarly: false,
        },
      });
    } catch (err) {
      const code =
        err?.message === "AUTH_REQUIRED"
          ? "AUTH_REQUIRED"
          : err?.message === "SYNC_CANCELLED"
            ? "CANCELLED"
            : "UNEXPECTED_ERROR";
      const message =
        code === "AUTH_REQUIRED"
          ? "Kindle のログインセッションが切れています。ログインし直してから同期してください。"
          : code === "CANCELLED"
            ? "蔵書同期をキャンセルしました。"
            : `蔵書同期中にエラーが発生しました: ${err?.message || err}`;

      chrome.runtime.sendMessage({
        type: "SYNC_ERROR",
        source: "library",
        code,
        message,
      });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "PING") {
      sendResponse({ ok: true, collector: "library", url: location.href });
      return false;
    }

    if (msg.type === "CANCEL_SYNC") {
      cancelRequested = true;
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "SYNC_LIBRARY") {
      sendResponse({ started: true });
      runLibrarySync(msg.options || {});
      return false;
    }

    return false;
  });
})();
