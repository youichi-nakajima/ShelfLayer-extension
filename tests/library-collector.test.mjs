import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const SELECTORS_SRC = fs.readFileSync(
  path.resolve("content/kindle-selectors.js"),
  "utf8"
);
const COLLECTOR_SRC = fs.readFileSync(
  path.resolve("content/library-collector.js"),
  "utf8"
);

function createCollectorHarness({ fetchImpl, cards = [], href = "https://read.amazon.co.jp/kindle-library" } = {}) {
  const sentMessages = [];
  let messageListener = null;

  const scroller = {
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 500,
  };

  const doc = {
    scrollingElement: scroller,
    documentElement: scroller,
    querySelector(sel) {
      if (sel === "#library-root") return scroller;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "[data-asin]") return cards;
      return [];
    },
  };

  const windowObj = {
    innerHeight: 500,
  };

  const context = {
    window: windowObj,
    location: { href },
    document: doc,
    URLSearchParams,
    console: {
      warn: () => {},
      error: () => {},
      info: () => {},
    },
    setTimeout: (fn) => {
      queueMicrotask(fn);
      return 1;
    },
    clearTimeout: () => {},
    fetch: fetchImpl,
    chrome: {
      runtime: {
        sendMessage: (msg) => {
          sentMessages.push(msg);
          return Promise.resolve();
        },
        onMessage: {
          addListener: (fn) => {
            messageListener = fn;
          },
        },
      },
    },
  };
  context.globalThis = context;
  windowObj.window = windowObj;

  vm.createContext(context);
  vm.runInContext(SELECTORS_SRC, context);
  vm.runInContext(COLLECTOR_SRC, context);

  async function triggerSync(options) {
    let startedResponse = null;
    const msg = options ? { type: "SYNC_LIBRARY", options } : { type: "SYNC_LIBRARY" };
    messageListener(msg, {}, (res) => {
      startedResponse = res;
    });
    assert.equal(startedResponse?.started, true);

    for (let i = 0; i < 100; i += 1) {
      const done = sentMessages.find(
        (m) => m.type === "SYNC_COMPLETE" || m.type === "SYNC_ERROR"
      );
      if (done) return done;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("Timed out waiting for collector completion");
  }

  function sendCancel() {
    let ok = false;
    messageListener({ type: "CANCEL_SYNC" }, {}, (res) => {
      ok = Boolean(res?.ok);
    });
    return ok;
  }

  return { sentMessages, triggerSync, sendCancel };
}

function createMockDomCard({ asin, title, author, coverUrl }) {
  return {
    getAttribute(attr) {
      if (attr === "data-asin") return asin;
      return null;
    },
    querySelector(sel) {
      if (sel === "[id^='title-']") return title ? { textContent: title } : null;
      if (sel === "[id^='author-']") return author ? { textContent: author } : null;
      if (sel === "img") {
        return coverUrl ? { getAttribute: (a) => (a === "src" ? coverUrl : null) } : null;
      }
      return null;
    },
  };
}

describe("library-collector", () => {
  it("fetches all pages via /kindle-library/search API, deduplicates, and cleans author names", async () => {
    const requestedUrls = [];
    const harness = createCollectorHarness({
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (!url.includes("paginationToken=")) {
          return {
            ok: true,
            status: 200,
            redirected: false,
            url: "https://read.amazon.co.jp/kindle-library/search",
            json: async () => ({
              totalCount: 3,
              paginationToken: "TOKEN_PAGE_2",
              itemsList: [
                {
                  asin: "B000000001",
                  title: "書籍1 (1)",
                  authors: [":蒼井, レン:", "共著, 花子"],
                  productUrl: "https://example.com/c1.jpg",
                },
                {
                  asin: "B123456789",
                  title: "書籍2",
                  authors: ["Martin, Robert"],
                  productUrl: "https://example.com/c2.jpg",
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "https://read.amazon.co.jp/kindle-library/search",
          json: async () => ({
            totalCount: 3,
            itemsList: [
              {
                asin: "B000000001",
                title: "書籍1 (1)",
                authors: [],
                productUrl: "",
              },
              {
                asin: "412345678X",
                title: "書籍3",
                authors: "佐藤:鈴木",
                productUrl: "https://example.com/c3.jpg",
              },
            ],
          }),
        };
      },
    });

    const result = await harness.triggerSync();
    assert.equal(result.type, "SYNC_COMPLETE");
    assert.equal(result.stats.method, "api");
    assert.equal(result.stats.totalBooks, 3);
    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[1].includes("paginationToken=TOKEN_PAGE_2"));

    const byAsin = new Map(result.books.map((b) => [b.asin, b]));
    assert.deepEqual([...byAsin.get("B000000001").authors], ["蒼井 レン", "共著 花子"]);
    assert.deepEqual([...byAsin.get("B123456789").authors], ["Martin, Robert"]);
    assert.deepEqual([...byAsin.get("412345678X").authors], ["佐藤", "鈴木"]);
    assert.equal(byAsin.get("B000000001").coverUrl, "https://example.com/c1.jpg");
  });

  it("emits CANCELLED error when CANCEL_SYNC is requested during API pagination", async () => {
    let harness;
    harness = createCollectorHarness({
      fetchImpl: async () => {
        harness.sendCancel();
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "https://read.amazon.co.jp/kindle-library/search",
          json: async () => ({
            paginationToken: "NEXT_PAGE",
            itemsList: [{ asin: "B000000001", title: "書籍1" }],
          }),
        };
      },
    });

    const result = await harness.triggerSync();
    assert.equal(result.type, "SYNC_ERROR");
    assert.equal(result.code, "CANCELLED");
  });

  it("emits AUTH_REQUIRED without DOM fallback when API redirects to /ap/signin or returns 401", async () => {
    const harness = createCollectorHarness({
      cards: [createMockDomCard({ asin: "B000000099", title: "Should Not Use DOM" })],
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        redirected: true,
        url: "https://www.amazon.co.jp/ap/signin",
      }),
    });

    const result = await harness.triggerSync();
    assert.equal(result.type, "SYNC_ERROR");
    assert.equal(result.code, "AUTH_REQUIRED");
  });

  it("falls back to DOM auto-scroll when API returns 404 or invalid JSON", async () => {
    const harness = createCollectorHarness({
      cards: [
        createMockDomCard({
          asin: "B000000777",
          title: "DOMフォールバック書籍",
          author: "テスト著者",
          coverUrl: "https://example.com/dom.jpg",
        }),
      ],
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        redirected: false,
        url: "https://read.amazon.co.jp/kindle-library/search",
      }),
    });

    const result = await harness.triggerSync();
    assert.equal(result.type, "SYNC_COMPLETE");
    assert.equal(result.stats.method, "dom");
    assert.equal(result.books.length, 1);
    assert.equal(result.books[0].asin, "B000000777");
    assert.equal(result.books[0].title, "DOMフォールバック書籍");
  });

  it("stops early in incremental mode after 2 consecutive all-known pages and returns only new books", async () => {
    const requestedUrls = [];
    const pages = {
      "": {
        paginationToken: "p2",
        itemsList: [
          { asin: "B000000099", title: "新着書籍" },
          { asin: "B000000001", title: "既知書籍1" },
        ],
      },
      p2: {
        paginationToken: "p3",
        itemsList: [{ asin: "B000000002", title: "既知書籍2" }],
      },
      p3: {
        paginationToken: "p4",
        itemsList: [{ asin: "B000000003", title: "既知書籍3" }],
      },
      p4: {
        itemsList: [{ asin: "B000000004", title: "未到達" }],
      },
    };

    const harness = createCollectorHarness({
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const q = url.split("?")[1] || "";
        const token = new URLSearchParams(q).get("paginationToken") || "";
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "https://read.amazon.co.jp/kindle-library/search",
          json: async () => pages[token],
        };
      },
    });

    const result = await harness.triggerSync({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
    });
    assert.equal(result.type, "SYNC_COMPLETE");
    assert.equal(result.stats.method, "api");
    assert.equal(result.stats.mode, "incremental");
    assert.equal(result.stats.stoppedEarly, true);
    assert.equal(result.stats.newBooks, 1);
    assert.equal(requestedUrls.length, 3);
    assert.equal(result.books.length, 1);
    assert.equal(result.books[0].asin, "B000000099");
  });

  it("emits SYNC_COMPLETE without DOM fallback when incremental mode finds zero new books", async () => {
    const harness = createCollectorHarness({
      cards: [],
      fetchImpl: async (url) => {
        const q = url.split("?")[1] || "";
        const token = new URLSearchParams(q).get("paginationToken") || "";
        const pages = {
          "": { paginationToken: "p2", itemsList: [{ asin: "B000000001", title: "既知1" }] },
          p2: { paginationToken: "p3", itemsList: [{ asin: "B000000002", title: "既知2" }] },
          p3: { itemsList: [{ asin: "B000000003", title: "既知3" }] },
        };
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "https://read.amazon.co.jp/kindle-library/search",
          json: async () => pages[token],
        };
      },
    });

    const result = await harness.triggerSync({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
    });
    assert.equal(result.type, "SYNC_COMPLETE");
    assert.equal(result.stats.method, "api");
    assert.equal(result.stats.mode, "incremental");
    assert.equal(result.stats.newBooks, 0);
    assert.equal(result.stats.checkedBooks, 2);
    assert.deepEqual([...result.books], []);
  });

  it("fetches all pages when forceFullSync is true", async () => {
    const requestedUrls = [];
    const pages = {
      "": { paginationToken: "p2", itemsList: [{ asin: "B000000001", title: "既知1" }] },
      p2: { paginationToken: "p3", itemsList: [{ asin: "B000000002", title: "既知2" }] },
      p3: { itemsList: [{ asin: "B000000003", title: "既知3" }] },
    };
    const harness = createCollectorHarness({
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const q = url.split("?")[1] || "";
        const token = new URLSearchParams(q).get("paginationToken") || "";
        return {
          ok: true,
          status: 200,
          redirected: false,
          url: "https://read.amazon.co.jp/kindle-library/search",
          json: async () => pages[token],
        };
      },
    });

    const result = await harness.triggerSync({
      existingAsins: ["B000000001", "B000000002", "B000000003"],
      forceFullSync: true,
    });
    assert.equal(result.type, "SYNC_COMPLETE");
    assert.equal(result.stats.mode, "full");
    assert.equal(result.stats.stoppedEarly, false);
    assert.equal(requestedUrls.length, 3);
    assert.equal(result.books.length, 3);
  });
});
