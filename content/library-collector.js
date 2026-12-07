(function initLibraryCollector() {
  if (window.__shelfLayerLibraryLoaded) return;
  window.__shelfLayerLibraryLoaded = true;

  const S = window.ShelfLayerSelectors;
  let cancelRequested = false;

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

    const innerMatch = card.querySelector("[data-asin], [id*='B0'], a[href*='asin=']");
    if (innerMatch) {
      const candidate =
        innerMatch.getAttribute("data-asin") ||
        innerMatch.getAttribute("id") ||
        innerMatch.getAttribute("href") ||
        "";
      const m = candidate.match(S.library.asinPattern);
      if (m) return m[1];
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

        const authors = authorRaw && authorRaw !== title
          ? authorRaw.split(/[,、/]/).map((s) => s.trim()).filter(Boolean)
          : [];

        const existing = bookMap.get(asin);
        if (!existing) {
          bookMap.set(asin, {
            asin,
            title: title || asin,
            authors,
            coverUrl,
          });
          added += 1;
        } else {
          if (!existing.title || existing.title === asin) existing.title = title || existing.title;
          if (existing.authors.length === 0 && authors.length > 0) existing.authors = authors;
          if (!existing.coverUrl && coverUrl) existing.coverUrl = coverUrl;
        }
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

  function sendProgress(payload) {
    chrome.runtime.sendMessage({ type: "SYNC_PROGRESS", source: "library", ...payload }).catch(() => {});
  }

  async function runLibrarySync() {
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
      const MAX_STEPS = 60;
      const MAX_STAGNANT = 4;

      for (let step = 0; step < MAX_STEPS; step += 1) {
        if (cancelRequested) {
          chrome.runtime.sendMessage({
            type: "SYNC_ERROR",
            source: "library",
            code: "CANCELLED",
            message: "蔵書同期をキャンセルしました。",
          });
          return;
        }

        const viewportHeight =
          scroller === document.scrollingElement || scroller === document.documentElement
            ? window.innerHeight
            : scroller.clientHeight;
        const delta = Math.max(400, Math.floor(viewportHeight * 0.75));
        const prevTop = scroller.scrollTop;
        scroller.scrollTop = prevTop + delta;

        await sleep(500);

        const added = collectVisibleCards(bookMap);
        sendProgress({
          current: bookMap.size,
          total: null,
          title: `蔵書スキャン中 (${bookMap.size} 冊検出)`,
        });

        const reachedBottom =
          scroller.scrollTop + viewportHeight >= scroller.scrollHeight - 20 ||
          scroller.scrollTop === prevTop;

        if (added === 0) {
          stagnantSteps += 1;
        } else {
          stagnantSteps = 0;
        }

        if (reachedBottom && stagnantSteps >= 2) break;
        if (stagnantSteps >= MAX_STAGNANT) break;
      }

      scroller.scrollTop = initialScrollTop;

      const books = Array.from(bookMap.values());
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
        },
      });
    } catch (err) {
      chrome.runtime.sendMessage({
        type: "SYNC_ERROR",
        source: "library",
        code: "UNEXPECTED_ERROR",
        message: `蔵書同期中にエラーが発生しました: ${err?.message || err}`,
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
      runLibrarySync();
      return false;
    }

    return false;
  });
})();
