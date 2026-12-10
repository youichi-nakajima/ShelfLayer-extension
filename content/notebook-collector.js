(function initNotebookCollector() {
  if (window.__shelfLayerNotebookLoaded) return;
  window.__shelfLayerNotebookLoaded = true;

  const S = window.ShelfLayerSelectors;
  let cancelRequested = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function queryFirst(root, selectors) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function queryAllFirstMatch(root, selectors) {
    for (const sel of selectors) {
      const els = root.querySelectorAll(sel);
      if (els && els.length > 0) return Array.from(els);
    }
    return [];
  }

  function isSignInDocument(doc, url) {
    if (typeof url === "string" && url.includes("/ap/signin")) return true;
    return S.authIndicators.some((sel) => Boolean(doc.querySelector(sel)));
  }

  const ASIN_PATTERN = S?.library?.asinPattern || /\b(B[0-9][0-9A-Z]{8}|[0-9]{9}[0-9X])\b/;
  const INLINE_EVENT_ATTR_RE = /^on[a-z]+$/i;
  const RAW_TEXT_TAGS = new Set(["script", "style"]);

  function isAsciiWhitespace(ch) {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
  }

  function isTagNameChar(ch) {
    const code = ch.charCodeAt(0);
    return (
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      ch === "-" ||
      ch === ":" ||
      ch === "_"
    );
  }

  function isAsciiAlpha(ch) {
    const code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  }

  function stripInlineEventHandlers(html) {
    if (typeof html !== "string" || !html) return "";
    const len = html.length;
    const lowerHtml = html.toLowerCase();
    const chunks = [];
    let i = 0;

    while (i < len) {
      const lt = html.indexOf("<", i);
      if (lt === -1) {
        chunks.push(html.slice(i));
        break;
      }
      if (lt > i) chunks.push(html.slice(i, lt));
      if (html.startsWith("<!--", lt)) {
        const endComment = html.indexOf("-->", lt + 4);
        const end = endComment === -1 ? len : endComment + 3;
        chunks.push(html.slice(lt, end));
        i = end;
        continue;
      }
      const nextChar = html[lt + 1] || "";
      if (nextChar === "/" || nextChar === "!" || nextChar === "?") {
        const gt = html.indexOf(">", lt + 2);
        const end = gt === -1 ? len : gt + 1;
        chunks.push(html.slice(lt, end));
        i = end;
        continue;
      }
      if (!isAsciiAlpha(nextChar)) {
        chunks.push("<");
        i = lt + 1;
        continue;
      }

      let cursor = lt + 1;
      while (cursor < len && isTagNameChar(html[cursor])) cursor += 1;
      const tagName = html.slice(lt + 1, cursor);
      const lowerTag = tagName.toLowerCase();
      const tagParts = ["<", tagName];
      let closedProperly = false;
      let selfClosing = false;

      while (cursor < len) {
        const wsStart = cursor;
        while (cursor < len && isAsciiWhitespace(html[cursor])) cursor += 1;
        if (cursor >= len) break;

        if (html[cursor] === ">") {
          if (cursor > wsStart) tagParts.push(html.slice(wsStart, cursor));
          tagParts.push(">");
          cursor += 1;
          closedProperly = true;
          break;
        }
        if (html[cursor] === "/" && html[cursor + 1] === ">") {
          if (cursor > wsStart) tagParts.push(html.slice(wsStart, cursor));
          tagParts.push("/>");
          cursor += 2;
          closedProperly = true;
          selfClosing = true;
          break;
        }
        if (html[cursor] === "/") {
          cursor += 1;
          continue;
        }

        const attrStart = cursor;
        while (
          cursor < len &&
          !isAsciiWhitespace(html[cursor]) &&
          html[cursor] !== "=" &&
          html[cursor] !== ">" &&
          !(html[cursor] === "/" && html[cursor + 1] === ">")
        ) {
          cursor += 1;
        }
        const attrName = html.slice(attrStart, cursor);
        let scanAfterName = cursor;
        while (scanAfterName < len && isAsciiWhitespace(html[scanAfterName])) scanAfterName += 1;
        if (scanAfterName < len && html[scanAfterName] === "=") {
          cursor = scanAfterName + 1;
          while (cursor < len && isAsciiWhitespace(html[cursor])) cursor += 1;
          if (cursor < len && (html[cursor] === '"' || html[cursor] === "'")) {
            const quote = html[cursor];
            const closeQuote = html.indexOf(quote, cursor + 1);
            cursor = closeQuote === -1 ? len : closeQuote + 1;
          } else {
            while (cursor < len && !isAsciiWhitespace(html[cursor]) && html[cursor] !== ">") {
              cursor += 1;
            }
          }
        }
        if (!INLINE_EVENT_ATTR_RE.test(attrName)) {
          tagParts.push(attrStart > wsStart ? html.slice(wsStart, attrStart) : " ");
          tagParts.push(html.slice(attrStart, cursor));
        }
      }

      chunks.push(tagParts.join(""));
      i = cursor;

      if (closedProperly && !selfClosing && RAW_TEXT_TAGS.has(lowerTag)) {
        const closeMarker = `</${lowerTag}`;
        let searchFrom = i;
        let matchedEnd = -1;
        while (searchFrom < len) {
          const relIdx = lowerHtml.indexOf(closeMarker, searchFrom);
          if (relIdx === -1) break;
          const afterNamePos = relIdx + closeMarker.length;
          const afterCh = lowerHtml[afterNamePos] || "";
          if (afterCh === ">" || isAsciiWhitespace(afterCh) || afterCh === "/") {
            const gtPos = html.indexOf(">", afterNamePos);
            matchedEnd = gtPos === -1 ? len : gtPos + 1;
            break;
          }
          searchFrom = afterNamePos;
        }
        if (matchedEnd === -1) {
          chunks.push(html.slice(i));
          i = len;
        } else {
          chunks.push(html.slice(i, matchedEnd));
          i = matchedEnd;
        }
      }
    }

    return chunks.join("");
  }

  function extractAsinFromBookNode(el) {
    const direct = el.getAttribute("data-asin") || el.id || "";
    const match = direct.match(ASIN_PATTERN);
    if (match) return match[1];
    const hidden = el.querySelector("input[name='asin'], input[id*='asin']");
    if (hidden?.value) return hidden.value.trim();
    return "";
  }

  function cleanAuthorText(raw) {
    if (!raw) return [];
    const cleaned = raw.replace(/^著者:\s*|^By:\s*/i, "").trim();
    if (!cleaned) return [];
    return cleaned
      .split(/[,、/]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function extractBookListFromDom() {
    const nodes = queryAllFirstMatch(document, S.notebook.bookListItems);
    const books = [];
    const seen = new Set();

    for (const node of nodes) {
      const asin = extractAsinFromBookNode(node);
      if (!asin || seen.has(asin)) continue;
      seen.add(asin);

      const titleEl = queryFirst(node, S.notebook.title);
      const authorEl = queryFirst(node, S.notebook.authors);
      const imgEl = queryFirst(node, S.notebook.coverImg);
      const dateEl = queryFirst(node, S.notebook.lastAnnotatedDate);

      const title = (titleEl?.textContent || "").trim() || asin;
      let authorText = (authorEl?.textContent || "").trim();
      if (authorText === title) authorText = "";

      const coverUrl = imgEl?.getAttribute("src") || "";
      const lastAnnotatedDate =
        dateEl?.getAttribute("value") || dateEl?.value || (dateEl?.textContent || "").trim() || null;

      books.push({
        asin,
        title,
        authors: cleanAuthorText(authorText),
        coverUrl,
        lastAnnotatedDate,
      });
    }

    return books;
  }

  function detectHighlightColor(block) {
    const colorEl = queryFirst(block, S.notebook.highlightColorEl);
    const cls = `${colorEl?.className || ""} ${block.className || ""}`.toLowerCase();
    if (cls.includes("blue")) return "blue";
    if (cls.includes("pink") || cls.includes("red")) return "pink";
    if (cls.includes("orange")) return "orange";
    return "yellow";
  }

  function parseAnnotationsFromDoc(doc, asin) {
    const items = [];
    const blocks = queryAllFirstMatch(doc, S.notebook.annotationContainer);

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const highlightEl = queryFirst(block, S.notebook.highlightText);
      const noteEl = queryFirst(block, S.notebook.noteText);
      const headerEl = queryFirst(block, S.notebook.locationHeader);
      const locationInputEl = queryFirst(block, S.notebook.locationInput);
      const kindleLinkEl = queryFirst(block, S.notebook.kindleAppLink);

      const text = (highlightEl?.textContent || "").trim();
      const note = (noteEl?.textContent || "").trim();
      if (!text && !note) continue;

      let locationNumber = null;
      const inputLoc = (locationInputEl?.getAttribute("value") || locationInputEl?.value || "").replace(/,/g, "").trim();
      if (/^\d+$/.test(inputLoc)) {
        locationNumber = inputLoc;
      } else if (kindleLinkEl) {
        const href = kindleLinkEl.getAttribute("href") || "";
        const hrefMatch = href.match(/[?&]location=(\d+)/i);
        if (hrefMatch) locationNumber = hrefMatch[1];
      }

      const headerText = (headerEl?.textContent || "").trim();
      const locMatch = headerText.match(/(?:位置(?:\s*No\.?)?|Location|Page|ページ)\s*[:：]?\s*[0-9,]+/i);
      const location = locMatch
        ? locMatch[0].replace(/\s+/g, " ").trim()
        : headerText || (locationNumber ? `位置: ${locationNumber}` : "");

      const domId =
        block.getAttribute("id") ||
        highlightEl?.getAttribute("id") ||
        noteEl?.getAttribute("id") ||
        "";

      items.push({
        id: domId ? `${asin}_${domId}_${i}` : `${asin}_${items.length}`,
        asin,
        text,
        note,
        location,
        locationNumber,
        color: detectHighlightColor(block),
        updatedAt: Date.now(),
      });
    }

    const nextPageInput = doc.querySelector(S.notebook.nextPageTokenInput);
    const limitStateInput = doc.querySelector(S.notebook.contentLimitStateInput);
    const nextToken = nextPageInput?.getAttribute("value")?.trim() || "";
    const contentLimitState = limitStateInput?.getAttribute("value")?.trim() || "";

    return { items, nextToken, contentLimitState };
  }

  async function fetchBookHighlights(asin) {
    const allItems = [];
    const parser = new DOMParser();
    let token = "";
    let contentLimitState = "";
    const MAX_PAGES = 20;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (cancelRequested) {
        throw new Error("SYNC_CANCELLED");
      }

      const params = new URLSearchParams({
        asin,
        contentLimitState,
      });
      if (token) {
        params.set("token", token);
      }

      const url = `/notebook?${params.toString()}`;
      const res = await fetch(url, { credentials: "include" });

      if (res.redirected && res.url.includes("/ap/signin")) {
        throw new Error("AUTH_REQUIRED");
      }
      if (!res.ok) {
        throw new Error(`HTTP_${res.status}`);
      }

      const html = await res.text();
      const doc = parser.parseFromString(stripInlineEventHandlers(html), "text/html");
      if (isSignInDocument(doc, res.url)) {
        throw new Error("AUTH_REQUIRED");
      }

      const parsed = parseAnnotationsFromDoc(doc, asin);
      allItems.push(...parsed.items);

      if (!parsed.nextToken || parsed.nextToken === token) {
        break;
      }
      token = parsed.nextToken;
      contentLimitState = parsed.contentLimitState;

      await sleep(350 + Math.floor(Math.random() * 150));
    }

    return allItems;
  }

  function sendProgress(payload) {
    chrome.runtime.sendMessage({ type: "SYNC_PROGRESS", source: "notebook", ...payload }).catch(() => {});
  }

  async function runNotebookSync(options = {}) {
    cancelRequested = false;
    const existingDates = options.existingDates || {};
    const forceFullSync = Boolean(options.forceFullSync);

    try {
      if (isSignInDocument(document, location.href)) {
        chrome.runtime.sendMessage({
          type: "SYNC_ERROR",
          source: "notebook",
          code: "AUTH_REQUIRED",
          message: "Kindle にログインしてから再度同期してください。",
        });
        return;
      }

      const books = extractBookListFromDom();
      if (books.length === 0) {
        chrome.runtime.sendMessage({
          type: "SYNC_ERROR",
          source: "notebook",
          code: "NO_BOOKS_FOUND",
          message:
            "メモとハイライト一覧から書籍を検出できませんでした。Kindle の表示構造が変わった可能性があります（content/kindle-selectors.js を確認してください）。",
        });
        return;
      }

      const highlightsByAsin = {};
      let fetchedCount = 0;
      let skippedCount = 0;

      for (let i = 0; i < books.length; i += 1) {
        if (cancelRequested) {
          chrome.runtime.sendMessage({
            type: "SYNC_ERROR",
            source: "notebook",
            code: "CANCELLED",
            message: "同期をキャンセルしました。",
          });
          return;
        }

        const book = books[i];
        const prevDate = existingDates[book.asin];
        const isUnchanged =
          !forceFullSync &&
          Boolean(prevDate) &&
          Boolean(book.lastAnnotatedDate) &&
          prevDate === book.lastAnnotatedDate;

        sendProgress({
          current: i + 1,
          total: books.length,
          title: book.title,
          skipped: isUnchanged,
        });

        if (isUnchanged) {
          skippedCount += 1;
          continue;
        }

        const items = await fetchBookHighlights(book.asin);
        highlightsByAsin[book.asin] = items;
        fetchedCount += 1;

        if (i < books.length - 1) {
          await sleep(450 + Math.floor(Math.random() * 200));
        }
      }

      chrome.runtime.sendMessage({
        type: "SYNC_COMPLETE",
        source: "notebook",
        books,
        highlightsByAsin,
        stats: {
          totalBooks: books.length,
          fetchedBooks: fetchedCount,
          skippedBooks: skippedCount,
        },
      });
    } catch (err) {
      const code = err?.message === "AUTH_REQUIRED"
        ? "AUTH_REQUIRED"
        : err?.message === "SYNC_CANCELLED"
          ? "CANCELLED"
          : "UNEXPECTED_ERROR";
      const message =
        code === "AUTH_REQUIRED"
          ? "Kindle のログインセッションが切れています。ログインし直してから同期してください。"
          : code === "CANCELLED"
            ? "同期をキャンセルしました。"
            : `ハイライト同期中にエラーが発生しました: ${err?.message || err}`;

      chrome.runtime.sendMessage({
        type: "SYNC_ERROR",
        source: "notebook",
        code,
        message,
      });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "PING") {
      sendResponse({ ok: true, collector: "notebook", url: location.href });
      return false;
    }

    if (msg.type === "CANCEL_SYNC") {
      cancelRequested = true;
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "SYNC_NOTEBOOK") {
      sendResponse({ started: true });
      runNotebookSync(msg.options || {});
      return false;
    }

    return false;
  });
})();
