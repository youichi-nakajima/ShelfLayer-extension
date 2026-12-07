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
  resolveJapaneseMetadataFromAmazon,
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

  it("detects CAPTCHA / robot check pages", () => {
    const captchaHtml = `<html><form action="/errors/validateCaptcha"><title>Robot Check</title></form></html>`;
    const parsed = parseAmazonJpProductPage(captchaHtml);
    assert.equal(parsed.blocked, true);
    assert.equal(parsed.title, null);
  });
});

describe("resolveJapaneseMetadataFromAmazon", () => {
  it("resolves eligible books and stops early on CAPTCHA or 503", async () => {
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
      { fetchImpl: mockFetch, delayMs: 0 }
    );

    assert.deepEqual(requestedUrls, [
      "https://www.amazon.co.jp/dp/B000000001",
      "https://www.amazon.co.jp/dp/B000000002",
    ]);
    assert.equal(res.resolvedCount, 1);
    assert.equal(res.blocked, true);
    assert.equal(res.resolvedBooks[0].title, "日本語タイトル1");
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
});
