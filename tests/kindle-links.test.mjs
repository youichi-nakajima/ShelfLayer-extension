import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildKindleReaderUrl,
  extractKindleLocationNumber,
} from "../lib/kindle-links.js";

describe("extractKindleLocationNumber", () => {
  it("extracts location numbers from Japanese, English, full-width, and numeric formats", () => {
    assert.equal(extractKindleLocationNumber("黄色のハイライト | 位置: 18"), "18");
    assert.equal(extractKindleLocationNumber("ピンクのハイライト | 位置：567"), "567");
    assert.equal(extractKindleLocationNumber("位置: 1,234"), "1234");
    assert.equal(extractKindleLocationNumber("位置No. 42"), "42");
    assert.equal(extractKindleLocationNumber("位置No. 1,104"), "1104");
    assert.equal(extractKindleLocationNumber("Location 318"), "318");
    assert.equal(extractKindleLocationNumber("位置Ｎｏ．１２３"), "123");
    assert.equal(extractKindleLocationNumber("2,048"), "2048");
  });

  it("returns null for page numbers or empty values", () => {
    assert.equal(extractKindleLocationNumber("ページ 15"), null);
    assert.equal(extractKindleLocationNumber("Page 15"), null);
    assert.equal(extractKindleLocationNumber(""), null);
    assert.equal(extractKindleLocationNumber(null), null);
  });
});

describe("buildKindleReaderUrl", () => {
  it("builds Kindle Cloud Reader URL", () => {
    assert.equal(
      buildKindleReaderUrl("B012345678"),
      "https://read.amazon.co.jp/?asin=B012345678"
    );
  });
});
