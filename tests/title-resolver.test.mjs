import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  choosePreferredAuthors,
  choosePreferredTitle,
  decodeHtmlEntities,
  hasJapaneseChars,
  isAsinLikeTitle,
  isRomanizedJapaneseTitle,
  needsJapaneseTitleResolution,
  parseAmazonJpProductPage,
  parseAmazonJpSearchPage,
  resolveJapaneseMetadataFromAmazon,
  stripJapaneseEditionSuffix,
} from "../lib/title-resolver.js";

const SAMPLE_ROMANIZED_TITLE =
  "guuguruanchigurabitiishuuekikanokyoukasho: hienjiniademotsukuttaapuriwookanenikaerueiaikaihatsufukugyouroodomappu guuguruanchigurabitinokyoukashoshiriizu (Japanese Edition)";

describe("title-resolver classifiers", () => {
  it("detects Japanese characters and ASIN-like fallback titles", () => {
    assert.equal(hasJapaneseChars("Google Antigravity 収益化の教科書"), true);
    assert.equal(hasJapaneseChars(SAMPLE_ROMANIZED_TITLE), false);

    assert.equal(isAsinLikeTitle("B0F1234567", "B0F1234567"), true);
    assert.equal(isAsinLikeTitle("b0f1234567", "B0F1234567"), true);
    assert.equal(isAsinLikeTitle("412345678X", "412345678X"), true);
    assert.equal(isAsinLikeTitle("", "B0F1234567"), true);
    assert.equal(isAsinLikeTitle("Clean Architecture", "B0F1234567"), false);
  });

  it("detects romanized Japanese Edition titles and skips genuine English or demo books", () => {
    assert.equal(isRomanizedJapaneseTitle(SAMPLE_ROMANIZED_TITLE), true);
    assert.equal(isRomanizedJapaneseTitle("Test Title 【Japanese Edition】"), true);
    assert.equal(isRomanizedJapaneseTitle("日本語タイトル (Japanese Edition)"), false);
    assert.equal(isRomanizedJapaneseTitle("Designing Data-Intensive Applications"), false);

    assert.equal(
      needsJapaneseTitleResolution({ asin: "B0ABCDEF12", title: SAMPLE_ROMANIZED_TITLE }),
      true
    );
    assert.equal(
      needsJapaneseTitleResolution({ asin: "B0ABCDEF12", title: "B0ABCDEF12" }),
      true
    );
    assert.equal(
      needsJapaneseTitleResolution({ asin: "DEMO000001", title: SAMPLE_ROMANIZED_TITLE }),
      false
    );
    assert.equal(
      needsJapaneseTitleResolution({ asin: "B0ABCDEF12", title: "日本語の書籍" }),
      false
    );
    assert.equal(
      needsJapaneseTitleResolution({ asin: "B0ABCDEF12", title: "Designing Data-Intensive Applications" }),
      false
    );
    assert.equal(
      needsJapaneseTitleResolution({
        asin: "B0ABCDEF12",
        title: "guuguruanchigurabiti",
        romanizedTitle: true,
      }),
      true
    );
    assert.equal(
      needsJapaneseTitleResolution({
        asin: "B0ABCDEF12",
        title: "日本語タイトル",
        romanizedTitle: true,
      }),
      false
    );
  });

  it("strips trailing Japanese Edition suffixes safely", () => {
    assert.equal(stripJapaneseEditionSuffix("Title (Japanese Edition)"), "Title");
    assert.equal(stripJapaneseEditionSuffix("タイトル（Japanese Edition）"), "タイトル");
    assert.equal(stripJapaneseEditionSuffix("Title [japanese edition]"), "Title");
    assert.equal(stripJapaneseEditionSuffix("タイトル【　Japanese　Edition　】"), "タイトル");
    assert.equal(
      stripJapaneseEditionSuffix("Title (Japanese Edition) [Japanese Edition]"),
      "Title"
    );
    assert.equal(
      stripJapaneseEditionSuffix("Foo (Japanese Edition) Vol.2"),
      "Foo (Japanese Edition) Vol.2"
    );
    assert.equal(stripJapaneseEditionSuffix("(Japanese Edition)"), "(Japanese Edition)");
    assert.equal(stripJapaneseEditionSuffix(""), "");
    assert.equal(stripJapaneseEditionSuffix(null), "");
  });
});

describe("choosePreferredTitle & choosePreferredAuthors", () => {
  it("protects Japanese titles from romanized or ASIN overwrites and allows upgrades", () => {
    // Japanese title is preserved when romanized or ASIN arrives
    assert.equal(
      choosePreferredTitle("Google Antigravity 収益化の教科書", SAMPLE_ROMANIZED_TITLE, "B0ABCDEF12"),
      "Google Antigravity 収益化の教科書"
    );
    assert.equal(
      choosePreferredTitle("Google Antigravity 収益化の教科書", "B0ABCDEF12", "B0ABCDEF12"),
      "Google Antigravity 収益化の教科書"
    );

    // Genuine English title is protected from ASIN fallback
    assert.equal(
      choosePreferredTitle("Clean Code", "B0ABCDEF12", "B0ABCDEF12"),
      "Clean Code"
    );

    // Romanized or ASIN title is upgraded when Japanese title arrives
    assert.equal(
      choosePreferredTitle(SAMPLE_ROMANIZED_TITLE, "Google Antigravity 収益化の教科書", "B0ABCDEF12"),
      "Google Antigravity 収益化の教科書"
    );
    assert.equal(
      choosePreferredTitle("B0ABCDEF12", SAMPLE_ROMANIZED_TITLE, "B0ABCDEF12"),
      SAMPLE_ROMANIZED_TITLE
    );

    // Same-tier update still replaces existing title
    assert.equal(
      choosePreferredTitle("テスト技術書 (1)", "テスト技術書 (1) (改訂版)", "B001"),
      "テスト技術書 (1) (改訂版)"
    );
  });

  it("prefers Japanese authors over romanized authors", () => {
    assert.deepEqual(
      choosePreferredAuthors(["山田 太郎"], ["Taro Yamada"]),
      ["山田 太郎"]
    );
    assert.deepEqual(
      choosePreferredAuthors(["Taro Yamada"], ["山田 太郎"]),
      ["山田 太郎"]
    );
    assert.deepEqual(
      choosePreferredAuthors(["山田 太郎"], []),
      ["山田 太郎"]
    );
  });
});

describe("parseAmazonJpProductPage", () => {
  it("decodes HTML entities and extracts title and authors from #productTitle", () => {
    const html = `
      <html>
        <head><title>Ignored Title</title></head>
        <body>
          <span id="productTitle">Google Antigravity 収益化の教科書 &amp; 実践ガイド (1)</span>
          <span class="author notFaded">
            <a class="a-link-normal contributorNameID" href="/author">蒼井 レン</a>
          </span>
          <span class="author notFaded">
            <a class="a-link-normal" href="/s?k=foo">共著者&#x3000;B</a>
          </span>
        </body>
      </html>
    `;
    const parsed = parseAmazonJpProductPage(html);
    assert.equal(parsed.blocked, false);
    assert.equal(parsed.title, "Google Antigravity 収益化の教科書 & 実践ガイド (1)");
    assert.deepEqual(parsed.authors, ["蒼井 レン", "共著者 B"]);
  });

  it("falls back to #ebooksProductTitle, og:title, and cleaned <title>", () => {
    const ebooksHtml = `<span id="ebooksProductTitle">電子書籍タイトル (2)</span>`;
    assert.equal(parseAmazonJpProductPage(ebooksHtml).title, "電子書籍タイトル (2)");

    const ogHtml = `<meta content="Amazon.co.jp: 日本語タイトルA eBook : 著者X: Kindleストア" property="og:title">`;
    assert.equal(parseAmazonJpProductPage(ogHtml).title, "日本語タイトルA");

    const titleHtml = `<title>日本語タイトルB : Kindleストア</title>`;
    assert.equal(parseAmazonJpProductPage(titleHtml).title, "日本語タイトルB");

    assert.equal(decodeHtmlEntities("&#12354;&amp;&#x3044;"), "あ&い");
  });

  it("detects CAPTCHA / robot check pages and AWS WAF shells", () => {
    const captchaHtml = `<html><form action="/errors/validateCaptcha"><title>Robot Check</title></form></html>`;
    const parsed = parseAmazonJpProductPage(captchaHtml);
    assert.equal(parsed.blocked, true);
    assert.equal(parsed.title, null);

    const wafHtml = `<html><head><script src="https://example.com/awswaf.js"></script></head><body><script>window.gokuProps={};</script></body></html>`;
    assert.equal(parseAmazonJpProductPage(wafHtml).blocked, true);

    // Full product page containing awswaf script must not false-positive as blocked
    const validWithWafScript = `<html><head><script src="/awswaf.js"></script></head><body><span id="productTitle">正常な日本語タイトル</span></body></html>`;
    const validParsed = parseAmazonJpProductPage(validWithWafScript);
    assert.equal(validParsed.blocked, false);
    assert.equal(validParsed.title, "正常な日本語タイトル");
  });

  it("extracts titles from <title dir='ltr'>, meta[name='title'], h1#title, img alt, JSON-LD, and prefers Japanese candidates", () => {
    const dirTitleHtml = `<html><head><title dir="ltr">設計入門ガイド | 山田太郎 | Kindleストア | Amazon</title></head></html>`;
    assert.equal(parseAmazonJpProductPage(dirTitleHtml).title, "設計入門ガイド");

    const metaTitleHtml = `<html><head><meta name="title" content="Amazon.co.jp: メタタイトル書籍 (1) eBook : 著者A: Kindleストア"></head></html>`;
    assert.equal(parseAmazonJpProductPage(metaTitleHtml).title, "メタタイトル書籍 (1)");

    const h1Html = `<h1 id="title"><span id="titleText">H1タイトル本体</span><span id="productSubtitle">Kindle版</span></h1>`;
    assert.equal(parseAmazonJpProductPage(h1Html).title, "H1タイトル本体");

    const imgAltHtml = `<img id="ebooksImgBlkFront" alt="表紙ALTタイトル">`;
    assert.equal(parseAmazonJpProductPage(imgAltHtml).title, "表紙ALTタイトル");

    const ldJsonHtml = `<script type="application/ld+json">{"@type":"Book","name":"JSON-LD 書籍タイトル"}</script>`;
    assert.equal(parseAmazonJpProductPage(ldJsonHtml).title, "JSON-LD 書籍タイトル");

    const mixedHtml = `
      <html>
        <head><title>日本語タイトル優先版 : Kindleストア</title></head>
        <body><span id="productTitle">${SAMPLE_ROMANIZED_TITLE}</span></body>
      </html>
    `;
    assert.equal(parseAmazonJpProductPage(mixedHtml).title, "日本語タイトル優先版");
  });

  it("detects 18+ age-gate pages", () => {
    const ageHtml = `<html><body><div id="black-curtain">アダルト商品 18歳以上 はい、18歳以上です</div></body></html>`;
    const parsed = parseAmazonJpProductPage(ageHtml);
    assert.equal(parsed.blocked, false);
    assert.equal(parsed.ageGated, true);
  });
});

describe("parseAmazonJpSearchPage", () => {
  it("extracts title only from matching data-asin search result and ignores sponsored/other ASINs", () => {
    const searchHtml = `
      <div data-component-type="s-search-result" data-asin="B999999999">
        <h2><span>スポンサー書籍（無関係）</span></h2>
      </div>
      <div data-component-type="s-search-result" data-asin="B000000010">
        <h2><a href="/dp/B000000010"><span>検索結果から取得した日本語タイトル</span></a></h2>
        <img class="s-image" alt="検索画像ALT" />
      </div>
    `;
    const matched = parseAmazonJpSearchPage(searchHtml, "B000000010");
    assert.equal(matched.blocked, false);
    assert.equal(matched.title, "検索結果から取得した日本語タイトル");

    const missing = parseAmazonJpSearchPage(searchHtml, "B000000099");
    assert.equal(missing.title, null);
  });
});

describe("resolveJapaneseMetadataFromAmazon", () => {
  it("resolves eligible books and stops early on CAPTCHA or persistent 503", async () => {
    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url.includes("B000000001")) {
        return {
          ok: true,
          status: 200,
          text: async () => `<span id="productTitle">日本語タイトル1</span>`,
        };
      }
      return {
        ok: false,
        status: 503,
        text: async () => "",
      };
    };

    const res = await resolveJapaneseMetadataFromAmazon(
      [
        { asin: "DEMO000001", title: SAMPLE_ROMANIZED_TITLE },
        { asin: "B000000001", title: SAMPLE_ROMANIZED_TITLE },
        { asin: "B000000002", title: SAMPLE_ROMANIZED_TITLE },
        { asin: "B000000003", title: SAMPLE_ROMANIZED_TITLE },
      ],
      { fetchImpl: mockFetch, delayMs: 0, retryDelayMs: 0 }
    );

    assert.deepEqual(requestedUrls, [
      "https://www.amazon.co.jp/dp/B000000001?language=ja_JP",
      "https://www.amazon.co.jp/dp/B000000002?language=ja_JP",
      "https://www.amazon.co.jp/dp/B000000002?language=ja_JP",
    ]);
    assert.equal(res.resolvedCount, 1);
    assert.equal(res.blocked, true);
    assert.equal(res.reasons.blocked, 1);
    assert.equal(res.resolvedBooks[0].title, "日本語タイトル1");
  });

  it("retries transient 503, detects HTTP 202 / WAF header, falls back to search on age-gate, and tracks failure reasons without 50-book cap", async () => {
    let transientCalls = 0;
    const res1 = await resolveJapaneseMetadataFromAmazon(
      [{ asin: "B000000011", title: SAMPLE_ROMANIZED_TITLE }],
      {
        delayMs: 0,
        retryDelayMs: 0,
        fetchImpl: async () => {
          transientCalls += 1;
          if (transientCalls === 1) {
            return { ok: false, status: 503, text: async () => "" };
          }
          return {
            ok: true,
            status: 200,
            text: async () => `<span id="productTitle">リトライ成功タイトル</span>`,
          };
        },
      }
    );
    assert.equal(res1.resolvedCount, 1);
    assert.equal(res1.blocked, false);
    assert.equal(res1.resolvedBooks[0].title, "リトライ成功タイトル");

    // HTTP 202 / x-amzn-waf-action detection
    const resWaf = await resolveJapaneseMetadataFromAmazon(
      [{ asin: "B000000012", title: SAMPLE_ROMANIZED_TITLE }],
      {
        delayMs: 0,
        retryDelayMs: 0,
        fetchImpl: async () => ({
          ok: true,
          status: 202,
          headers: { get: (name) => (name === "x-amzn-waf-action" ? "challenge" : null) },
          text: async () => "",
        }),
      }
    );
    assert.equal(resWaf.blocked, true);
    assert.equal(resWaf.reasons.blocked, 1);

    // 18+ age-gate falls back to /s?k=ASIN
    const resAge = await resolveJapaneseMetadataFromAmazon(
      [{ asin: "B000000013", title: SAMPLE_ROMANIZED_TITLE }],
      {
        delayMs: 0,
        retryDelayMs: 0,
        fetchImpl: async (url) => {
          if (url.includes("/dp/")) {
            return {
              ok: true,
              status: 200,
              text: async () => `<div id="black-curtain">18歳以上 はい、18歳以上です</div>`,
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () => `<div data-asin="B000000013"><h2><span>検索フォールバック成功</span></h2></div>`,
          };
        },
      }
    );
    assert.equal(resAge.resolvedCount, 1);
    assert.equal(resAge.resolvedBooks[0].title, "検索フォールバック成功");

    // Failure reason classification (notFound, stillRomanized, parseFailed) & > 50 books processed
    const manyBooks = Array.from({ length: 55 }, (_, idx) => ({
      asin: `B0000001${String(idx).padStart(2, "0")}`,
      title: SAMPLE_ROMANIZED_TITLE,
    }));
    const resMany = await resolveJapaneseMetadataFromAmazon(manyBooks, {
      delayMs: 0,
      retryDelayMs: 0,
      useSearchFallback: false,
      fetchImpl: async (url) => {
        if (url.includes("B000000100")) {
          return { ok: false, status: 404, text: async () => "" };
        }
        if (url.includes("B000000101")) {
          return { ok: true, status: 200, text: async () => `<span id="productTitle">${SAMPLE_ROMANIZED_TITLE}</span>` };
        }
        if (url.includes("B000000102")) {
          return { ok: true, status: 200, text: async () => `<html><body>空のページ</body></html>` };
        }
        return { ok: true, status: 200, text: async () => `<span id="productTitle">日本語タイトル</span>` };
      },
    });
    assert.equal(resMany.attempted, 55);
    assert.equal(resMany.resolvedCount, 52);
    assert.equal(resMany.failedCount, 3);
    assert.equal(resMany.reasons.notFound, 1);
    assert.equal(resMany.reasons.stillRomanized, 1);
    assert.equal(resMany.reasons.parseFailed, 1);
  });

  it("handles AbortSignal cancellation", async () => {
    const controller = new AbortController();
    const res = await resolveJapaneseMetadataFromAmazon(
      [
        { asin: "B000000001", title: SAMPLE_ROMANIZED_TITLE },
        { asin: "B000000002", title: SAMPLE_ROMANIZED_TITLE },
      ],
      {
        signal: controller.signal,
        delayMs: 0,
        retryDelayMs: 0,
        fetchImpl: async () => {
          controller.abort();
          return {
            ok: true,
            status: 200,
            text: async () => `<span id="productTitle">日本語タイトル1</span>`,
          };
        },
      }
    );

    assert.equal(res.attempted, 1);
    assert.equal(res.aborted, true);
  });

  it("resolves books flagged with romanizedTitle and strips Japanese Edition suffix from resolved titles", async () => {
    const res = await resolveJapaneseMetadataFromAmazon(
      [
        { asin: "B000000020", title: "romanized book", romanizedTitle: true },
        { asin: "B000000021", title: "still romanized book", romanizedTitle: true },
        { asin: "B000000022", title: "age gated book", romanizedTitle: true },
      ],
      {
        delayMs: 0,
        retryDelayMs: 0,
        useSearchFallback: true,
        fetchImpl: async (url) => {
          if (url.includes("B000000020")) {
            return {
              ok: true,
              status: 200,
              text: async () => `<span id="productTitle">日本語タイトル20 (Japanese Edition)</span>`,
            };
          }
          if (url.includes("B000000021")) {
            return {
              ok: true,
              status: 200,
              text: async () => `<span id="productTitle">still romanized book (Japanese Edition)</span>`,
            };
          }
          if (url.includes("/dp/B000000022")) {
            return {
              ok: true,
              status: 200,
              text: async () => `<div id="black-curtain">18歳以上 はい、18歳以上です</div>`,
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              `<div data-asin="B000000022"><h2><span>検索結果タイトル22（Japanese Edition）</span></h2></div>`,
          };
        },
      }
    );

    assert.equal(res.attempted, 3);
    assert.equal(res.resolvedCount, 2);
    assert.equal(res.failedCount, 1);
    assert.equal(res.reasons.stillRomanized, 1);
    assert.deepEqual(res.resolvedBooks, [
      { asin: "B000000020", title: "日本語タイトル20" },
      { asin: "B000000022", title: "検索結果タイトル22" },
    ]);
  });
});
