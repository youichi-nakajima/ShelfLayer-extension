import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isAuthRedirectResponse,
  isSignInDocument,
  syncBorrowedBooksDirectly,
  syncLibraryDirectly,
  syncNotebookDirectly,
} from "../lib/direct-sync.js";

function createJsonResponse(body, { status = 200, redirected = false, url = "" } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected,
    url,
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function createHtmlResponse(html, { status = 200, redirected = false, url = "" } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected,
    url,
    async text() {
      return html;
    },
  };
}

describe("auth detection helpers", () => {
  it("detects signin redirects, 401 responses, and signin forms", () => {
    assert.equal(isAuthRedirectResponse({ status: 401 }), true);
    assert.equal(
      isAuthRedirectResponse({ status: 200, redirected: true, url: "https://read.amazon.co.jp/ap/signin?foo=1" }),
      true
    );
    assert.equal(
      isAuthRedirectResponse({ status: 200, redirected: false, url: "https://read.amazon.co.jp/notebook" }),
      false
    );

    assert.equal(isSignInDocument(null, "https://read.amazon.co.jp/ap/signin"), true);
    assert.equal(
      isSignInDocument(
        { querySelector: (sel) => (sel === 'form[name="signIn"]' ? {} : null) },
        "https://read.amazon.co.jp/notebook"
      ),
      true
    );
    assert.equal(
      isSignInDocument({ querySelector: () => null }, "https://read.amazon.co.jp/notebook"),
      false
    );
  });
});

describe("syncLibraryDirectly", () => {
  it("fetches paginated library items, normalizes authors, retries 503, and reports progress", async () => {
    const calls = [];
    const progresses = [];
    let attempt = 0;

    const fetchImpl = async (url) => {
      calls.push(url);
      attempt += 1;
      if (attempt === 1) {
        return createJsonResponse({}, { status: 503 });
      }
      if (!url.includes("paginationToken=")) {
        return createJsonResponse({
          totalCount: 3,
          paginationToken: "tok2",
          itemsList: [
            {
              asin: "B000000001",
              title: "テスト本 (1)",
              authors: ["蒼井, レン:蒼井, レン"],
              productUrl: "https://example.com/c1.jpg",
            },
            {
              asin: "B000000002",
              title: "テスト本 (2)",
              authors: ["佐藤 美咲"],
            },
          ],
        });
      }
      return createJsonResponse({
        totalCount: 3,
        itemsList: [
          {
            asin: "B000000003",
            title: "テスト本 (3)",
            authors: ["著者C"],
          },
        ],
      });
    };

    const res = await syncLibraryDirectly({
      fetchImpl,
      sleepImpl: async () => {},
      onProgress: (p) => progresses.push(p),
    });

    assert.equal(calls.length, 3);
    assert.equal(res.stats.method, "api");
    assert.equal(res.stats.totalBooks, 3);
    assert.deepEqual(res.books[0].authors, ["蒼井 レン"]);
    assert.equal(res.books[0].coverUrl, "https://example.com/c1.jpg");
    assert.equal(progresses.length, 2);
    assert.equal(progresses[1].current, 3);
  });

  it("throws AUTH_REQUIRED on 401 or signin redirect", async () => {
    await assert.rejects(
      () =>
        syncLibraryDirectly({
          fetchImpl: async () => createJsonResponse({}, { status: 401 }),
          sleepImpl: async () => {},
        }),
      { message: "AUTH_REQUIRED" }
    );

    await assert.rejects(
      () =>
        syncLibraryDirectly({
          fetchImpl: async () =>
            createJsonResponse({}, { status: 200, redirected: true, url: "https://read.amazon.co.jp/ap/signin" }),
          sleepImpl: async () => {},
        }),
      { message: "AUTH_REQUIRED" }
    );
  });

  it("throws API_UNAVAILABLE on page 0 HTTP error or invalid JSON", async () => {
    await assert.rejects(
      () =>
        syncLibraryDirectly({
          fetchImpl: async () => createJsonResponse({}, { status: 404 }),
          sleepImpl: async () => {},
        }),
      { message: "API_UNAVAILABLE" }
    );

    await assert.rejects(
      () =>
        syncLibraryDirectly({
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            redirected: false,
            url: "",
            async json() {
              throw new SyntaxError("Unexpected token <");
            },
          }),
          sleepImpl: async () => {},
        }),
      { message: "API_UNAVAILABLE" }
    );
  });

  it("aborts cleanly with SYNC_CANCELLED when signal aborts", async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        syncLibraryDirectly({
          signal: controller.signal,
          fetchImpl: async () => {
            throw new Error("should not fetch after abort");
          },
        }),
      { message: "SYNC_CANCELLED" }
    );
  });

  it("stops early in incremental mode after 2 consecutive all-known pages and returns only new books", async () => {
    const requestedUrls = [];
    const progresses = [];
    const pages = {
      "": {
        totalCount: 10,
        paginationToken: "p2",
        itemsList: [
          { asin: "B000000099", title: "新着本", authors: ["著者N"] },
          { asin: "B000000001", title: "既知本1", authors: ["著者A"] },
        ],
      },
      p2: {
        totalCount: 10,
        paginationToken: "p3",
        itemsList: [
          { asin: "B000000002", title: "既知本2", authors: ["著者B"] },
          { asin: "B000000003", title: "既知本3", authors: ["著者C"] },
        ],
      },
      p3: {
        totalCount: 10,
        paginationToken: "p4",
        itemsList: [
          { asin: "B000000004", title: "既知本4", authors: ["著者D"] },
        ],
      },
      p4: {
        totalCount: 10,
        itemsList: [
          { asin: "B000000005", title: "呼ばれないはずのページ", authors: ["著者E"] },
        ],
      },
    };

    const res = await syncLibraryDirectly({
      existingAsins: ["B000000001", "B000000002", "B000000003", "B000000004"],
      sleepImpl: async () => {},
      onProgress: (p) => progresses.push(p),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const token = new URL(url).searchParams.get("paginationToken") || "";
        return createJsonResponse(pages[token]);
      },
    });

    assert.equal(requestedUrls.length, 3);
    assert.equal(res.stats.mode, "incremental");
    assert.equal(res.stats.stoppedEarly, true);
    assert.equal(res.stats.newBooks, 1);
    assert.equal(res.stats.checkedBooks, 5);
    assert.equal(res.books.length, 1);
    assert.equal(res.books[0].asin, "B000000099");
    assert.ok(progresses[0].title.includes("新着 1 冊"));
  });

  it("resets the consecutive-known counter when a new book appears on a later page", async () => {
    const requestedUrls = [];
    const pages = {
      "": {
        paginationToken: "p2",
        itemsList: [{ asin: "B000000001", title: "既知本1" }],
      },
      p2: {
        paginationToken: "p3",
        itemsList: [{ asin: "B000000088", title: "あとから見つかった新着本" }],
      },
      p3: {
        paginationToken: "p4",
        itemsList: [{ asin: "B000000002", title: "既知本2" }],
      },
      p4: {
        paginationToken: "p5",
        itemsList: [{ asin: "B000000003", title: "既知本3" }],
      },
      p5: {
        itemsList: [{ asin: "B000000004", title: "未到達" }],
      },
    };

    const res = await syncLibraryDirectly({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const token = new URL(url).searchParams.get("paginationToken") || "";
        return createJsonResponse(pages[token]);
      },
    });

    assert.equal(requestedUrls.length, 4);
    assert.equal(res.stats.stoppedEarly, true);
    assert.equal(res.stats.newBooks, 1);
    assert.equal(res.books[0].asin, "B000000088");
  });

  it("returns empty books array cleanly when incremental mode finds zero new books", async () => {
    const pages = {
      "": {
        paginationToken: "p2",
        itemsList: [{ asin: "B000000001", title: "既知本1" }],
      },
      p2: {
        paginationToken: "p3",
        itemsList: [{ asin: "B000000002", title: "既知本2" }],
      },
      p3: {
        itemsList: [{ asin: "B000000003", title: "既知本3" }],
      },
    };

    const res = await syncLibraryDirectly({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        const token = new URL(url).searchParams.get("paginationToken") || "";
        return createJsonResponse(pages[token]);
      },
    });

    assert.equal(res.stats.mode, "incremental");
    assert.equal(res.stats.newBooks, 0);
    assert.equal(res.stats.checkedBooks, 2);
    assert.equal(res.stats.stoppedEarly, true);
    assert.deepEqual(res.books, []);
  });

  it("fetches all pages when forceFullSync is true even if existingAsins are provided", async () => {
    const requestedUrls = [];
    const pages = {
      "": {
        paginationToken: "p2",
        itemsList: [{ asin: "B000000001", title: "既知本1" }],
      },
      p2: {
        paginationToken: "p3",
        itemsList: [{ asin: "B000000002", title: "既知本2" }],
      },
      p3: {
        itemsList: [{ asin: "B000000003", title: "既知本3" }],
      },
    };

    const res = await syncLibraryDirectly({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
      forceFullSync: true,
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const token = new URL(url).searchParams.get("paginationToken") || "";
        return createJsonResponse(pages[token]);
      },
    });

    assert.equal(requestedUrls.length, 3);
    assert.equal(res.stats.mode, "full");
    assert.equal(res.stats.stoppedEarly, false);
    assert.equal(res.books.length, 3);
  });
});

function createMockNotebookDoc(spec) {
  return {
    querySelector(sel) {
      if (spec.isSignIn && sel === 'form[name="signIn"]') return {};
      if (sel === "input.kp-notebook-annotations-next-page-start") {
        return spec.nextToken ? { getAttribute: (a) => (a === "value" ? spec.nextToken : null) } : null;
      }
      if (sel === "input.kp-notebook-content-limit-state") {
        return spec.limitState ? { getAttribute: (a) => (a === "value" ? spec.limitState : null) } : null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "#kp-notebook-library .kp-notebook-library-each-book") {
        return (spec.books || []).map((b) => ({
          getAttribute: (a) => (a === "data-asin" ? b.asin : null),
          querySelector(innerSel) {
            if (innerSel === "h2.kp-notebook-searchable") return { textContent: b.title };
            if (innerSel === "p.kp-notebook-searchable") return { textContent: b.author || "" };
            if (innerSel === "img.kp-notebook-cover-image") {
              return b.coverUrl ? { getAttribute: (a) => (a === "src" ? b.coverUrl : null) } : null;
            }
            if (innerSel === "input[id^='kp-notebook-annotated-date-']") {
              return b.date ? { getAttribute: (a) => (a === "value" ? b.date : null) } : null;
            }
            return null;
          },
        }));
      }
      if (sel === "#kp-notebook-annotations > div") {
        return (spec.annotations || []).map((a) => ({
          className: a.colorClass || "",
          getAttribute: (attr) => (attr === "id" ? a.id || "" : null),
          querySelector(innerSel) {
            if (innerSel === "#highlight") return a.text ? { textContent: a.text, getAttribute: () => null } : null;
            if (innerSel === "#note") return a.note ? { textContent: a.note, getAttribute: () => null } : null;
            if (innerSel === "#annotationHighlightHeader") {
              return a.header ? { textContent: a.header } : null;
            }
            if (innerSel === "#kp-annotation-location") {
              return a.locInput ? { getAttribute: (attr) => (attr === "value" ? a.locInput : null) } : null;
            }
            if (innerSel === ".kp-notebook-highlight") {
              return { className: a.colorClass || "" };
            }
            return null;
          },
        }));
      }
      return [];
    },
  };
}

describe("syncNotebookDirectly", () => {
  it("extracts books, skips unchanged ones, and fetches paginated highlights", async () => {
    const docs = new Map([
      [
        "INDEX",
        {
          books: [
            { asin: "B000000010", title: "スキップ本", author: "著者X", date: "2026-11-01" },
            { asin: "B000000011", title: "更新本", author: "著者Y", date: "2026-12-01", coverUrl: "https://c/1.jpg" },
          ],
        },
      ],
      [
        "B11_P1",
        {
          nextToken: "p2",
          limitState: "ls1",
          annotations: [
            {
              id: "a1",
              text: "ハイライト1",
              note: "メモ1",
              header: "黄色のハイライト | 位置: 18",
              colorClass: "kp-notebook-highlight-yellow",
            },
          ],
        },
      ],
      [
        "B11_P2",
        {
          annotations: [
            {
              id: "a2",
              text: "ハイライト2",
              note: "",
              header: "青のハイライト | ページ: 15",
              locInput: "312",
              colorClass: "kp-notebook-highlight-blue",
            },
          ],
        },
      ],
    ]);

    const progresses = [];
    const fetchImpl = async (url) => {
      if (url === "https://read.amazon.co.jp/notebook") {
        return createHtmlResponse("INDEX", { url });
      }
      if (url.includes("asin=B000000011") && !url.includes("token=p2")) {
        return createHtmlResponse("B11_P1", { url });
      }
      if (url.includes("asin=B000000011") && url.includes("token=p2")) {
        return createHtmlResponse("B11_P2", { url });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await syncNotebookDirectly({
      existingDates: { B000000010: "2026-11-01", B000000011: "2026-10-01" },
      fetchImpl,
      parseHtmlImpl: (key) => createMockNotebookDoc(docs.get(key) || {}),
      sleepImpl: async () => {},
      onProgress: (p) => progresses.push(p),
    });

    assert.equal(res.stats.method, "direct");
    assert.equal(res.stats.totalBooks, 2);
    assert.equal(res.stats.skippedBooks, 1);
    assert.equal(res.stats.fetchedBooks, 1);
    assert.equal(res.highlightsByAsin.B000000010, undefined);
    assert.equal(res.highlightsByAsin.B000000011.length, 2);
    assert.equal(res.highlightsByAsin.B000000011[0].color, "yellow");
    assert.equal(res.highlightsByAsin.B000000011[1].color, "blue");
    assert.equal(res.highlightsByAsin.B000000011[1].locationNumber, "312");
    assert.equal(progresses[0].skipped, true);
    assert.equal(progresses[1].skipped, false);
  });

  it("throws AUTH_REQUIRED on signin redirect or signin form", async () => {
    await assert.rejects(
      () =>
        syncNotebookDirectly({
          fetchImpl: async () =>
            createHtmlResponse("", {
              status: 200,
              redirected: true,
              url: "https://read.amazon.co.jp/ap/signin",
            }),
          parseHtmlImpl: () => createMockNotebookDoc({}),
          sleepImpl: async () => {},
        }),
      { message: "AUTH_REQUIRED" }
    );

    await assert.rejects(
      () =>
        syncNotebookDirectly({
          fetchImpl: async () => createHtmlResponse("SIGNIN", { url: "https://read.amazon.co.jp/notebook" }),
          parseHtmlImpl: () => createMockNotebookDoc({ isSignIn: true }),
          sleepImpl: async () => {},
        }),
      { message: "AUTH_REQUIRED" }
    );
  });

  it("throws DIRECT_FALLBACK when notebook HTML contains zero books", async () => {
    await assert.rejects(
      () =>
        syncNotebookDirectly({
          fetchImpl: async () => createHtmlResponse("EMPTY", { url: "https://read.amazon.co.jp/notebook" }),
          parseHtmlImpl: () => createMockNotebookDoc({ books: [] }),
          sleepImpl: async () => {},
        }),
      { message: "DIRECT_FALLBACK" }
    );
  });

  it("extracts non-B0 ASINs such as B1... from notebook book nodes", async () => {
    const res = await syncNotebookDirectly({
      fetchImpl: async (url) => {
        if (url === "https://read.amazon.co.jp/notebook") {
          return createHtmlResponse("INDEX", { url });
        }
        return createHtmlResponse("H", { url });
      },
      parseHtmlImpl: (key) =>
        key === "INDEX"
          ? createMockNotebookDoc({
              books: [{ asin: "B1ABCD2345", title: "非B0のASIN本", author: "著者Z", date: "2026-12-01" }],
            })
          : createMockNotebookDoc({ annotations: [] }),
      sleepImpl: async () => {},
    });

    assert.equal(res.books.length, 1);
    assert.equal(res.books[0].asin, "B1ABCD2345");
  });
});

describe("syncBorrowedBooksDirectly", () => {
  it("preserves originType in syncLibraryDirectly and treats empty KINDLE_UNLIMITED as checked", async () => {
    const libRes = await syncLibraryDirectly({
      fetchImpl: async () =>
        createJsonResponse({
          itemsList: [
            {
              asin: "B000000050",
              title: "購入本",
              originType: "purchase",
            },
            {
              asin: "B000000051",
              title: "プライム本",
              originType: "PRIME",
            },
          ],
        }),
      sleepImpl: async () => {},
    });
    assert.equal(libRes.books[0].originType, "PURCHASE");
    assert.equal(libRes.books[1].originType, "PRIME");

    const borrowedCalls = [];
    const borrowedRes = await syncBorrowedBooksDirectly({
      fetchImpl: async (url) => {
        borrowedCalls.push(url);
        if (url.includes("originType=KINDLE_UNLIMITED")) {
          return createJsonResponse({ itemsList: [] });
        }
        return createJsonResponse({
          itemsList: [
            { asin: "B000000051", title: "プライム本1", originType: "PRIME" },
            { asin: "B000000052", title: "プライム本2" },
          ],
        });
      },
      sleepImpl: async () => {},
    });

    assert.equal(borrowedCalls.length, 2);
    assert.deepEqual(borrowedRes.checkedOrigins, ["KINDLE_UNLIMITED", "PRIME"]);
    assert.deepEqual(borrowedRes.activeAsinsByOrigin.KINDLE_UNLIMITED, []);
    assert.deepEqual(borrowedRes.activeAsinsByOrigin.PRIME, ["B000000051", "B000000052"]);
    assert.equal(borrowedRes.books.length, 2);
    assert.equal(borrowedRes.books[1].originType, "PRIME");
  });

  it("skips failed originTypes from checkedOrigins and throws AUTH_REQUIRED on 401", async () => {
    const partialRes = await syncBorrowedBooksDirectly({
      fetchImpl: async (url) => {
        if (url.includes("originType=KINDLE_UNLIMITED")) {
          return createJsonResponse({}, { status: 500 });
        }
        return createJsonResponse({
          itemsList: [{ asin: "B000000060", title: "プライム本", originType: "PRIME" }],
        });
      },
      sleepImpl: async () => {},
    });
    assert.deepEqual(partialRes.checkedOrigins, ["PRIME"]);
    assert.equal(partialRes.activeAsinsByOrigin.KINDLE_UNLIMITED, undefined);

    await assert.rejects(
      () =>
        syncBorrowedBooksDirectly({
          fetchImpl: async () => createJsonResponse({}, { status: 401 }),
          sleepImpl: async () => {},
        }),
      { message: "AUTH_REQUIRED" }
    );
  });
});
