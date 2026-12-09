import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseHtmlSafely, stripInlineEventHandlers } from "../lib/html-sanitize.js";

describe("stripInlineEventHandlers", () => {
  it("strips double-quoted, single-quoted, unquoted, and mixed-case inline event handlers", () => {
    const input = [
      '<div id="main" onclick="alert(1)" ONMOUSEOVER=\'foo()\' data-onload="keep" onchange=doChange()>',
      '<img src="cover.jpg" onerror="this.remove()" alt="テスト書籍" />',
      '<a href="https://example.com" onfocus=bar()>link</a>',
      "</div>",
    ].join("");

    const output = stripInlineEventHandlers(input);
    assert.ok(!/\bonclick=/i.test(output));
    assert.ok(!/\bonmouseover=/i.test(output));
    assert.ok(!/\bonchange=/i.test(output));
    assert.ok(!/\bonerror=/i.test(output));
    assert.ok(!/\bonfocus=/i.test(output));
    assert.ok(output.includes('id="main"'));
    assert.ok(output.includes('data-onload="keep"'));
    assert.ok(output.includes('src="cover.jpg"'));
    assert.ok(output.includes('alt="テスト書籍"'));
    assert.ok(output.includes('href="https://example.com"'));
  });

  it("handles '>' inside quoted event handler attributes without corrupting subsequent attributes", () => {
    const input = '<img src="x.jpg" onload="if (this.width > 0) { markLoaded(); }" alt="書名" data-flag>';
    const output = stripInlineEventHandlers(input);
    assert.equal(output, '<img src="x.jpg" alt="書名" data-flag>');
  });

  it("preserves <script type='application/ld+json'> body while stripping on* attrs on script tag", () => {
    const input =
      '<script type="application/ld+json" onload="track()">{"name":"<オンデマンド> 書籍","onclick":"keep-in-json"}</script><p onclick="bad()">OK</p>';
    const output = stripInlineEventHandlers(input);
    assert.ok(output.includes('type="application/ld+json"'));
    assert.ok(output.includes('{"name":"<オンデマンド> 書籍","onclick":"keep-in-json"}'));
    assert.ok(!output.includes('onload="track()"'));
    assert.ok(!output.includes('onclick="bad()"'));
    assert.ok(output.includes("<p>OK</p>"));
  });

  it("preserves HTML comments and self-closing tags", () => {
    const input = '<!-- comment with onclick="x" --><input type="hidden" value="abc" onblur="noop()" />';
    const output = stripInlineEventHandlers(input);
    assert.ok(output.includes('<!-- comment with onclick="x" -->'));
    assert.ok(output.includes('type="hidden"'));
    assert.ok(output.includes('value="abc"'));
    assert.ok(!output.includes("onblur"));
  });
});

describe("parseHtmlSafely", () => {
  it("passes stripped HTML to ParserCtor.parseFromString", () => {
    const calls = [];
    class MockParser {
      parseFromString(str, type) {
        calls.push({ str, type });
        return { ok: true, str };
      }
    }

    const doc = parseHtmlSafely('<h1 id="title" onload="evil()">タイトル</h1>', MockParser);
    assert.equal(doc.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, "text/html");
    assert.equal(calls[0].str, '<h1 id="title">タイトル</h1>');
  });
});
