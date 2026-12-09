import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildNaturalSortKey,
  compareJapaneseNatural,
  parseKanjiNumber,
  parseRomanNumeral,
  parseSeasonVolume,
} from "../lib/natural-sort.js";

describe("parseKanjiNumber", () => {
  it("parses single digits, positional numerals, compound Kanji numerals, and formal daiji", () => {
    assert.equal(parseKanjiNumber("〇"), 0);
    assert.equal(parseKanjiNumber("零"), 0);
    assert.equal(parseKanjiNumber("一"), 1);
    assert.equal(parseKanjiNumber("十"), 10);
    assert.equal(parseKanjiNumber("十一"), 11);
    assert.equal(parseKanjiNumber("二十"), 20);
    assert.equal(parseKanjiNumber("二十三"), 23);
    assert.equal(parseKanjiNumber("九十九"), 99);
    assert.equal(parseKanjiNumber("百"), 100);
    assert.equal(parseKanjiNumber("百五"), 105);
    assert.equal(parseKanjiNumber("百二十三"), 123);
    assert.equal(parseKanjiNumber("二百"), 200);
    assert.equal(parseKanjiNumber("千二百三十四"), 1234);

    // 大字（壱・弐・参・拾）
    assert.equal(parseKanjiNumber("壱"), 1);
    assert.equal(parseKanjiNumber("弐"), 2);
    assert.equal(parseKanjiNumber("参"), 3);
    assert.equal(parseKanjiNumber("拾弐"), 12);
    assert.equal(parseKanjiNumber("弐拾参"), 23);

    // 位取り表記（一〇, 一二, 二〇二五）
    assert.equal(parseKanjiNumber("一〇"), 10);
    assert.equal(parseKanjiNumber("一二"), 12);
    assert.equal(parseKanjiNumber("二〇二五"), 2025);
  });

  it("rejects invalid Kanji numeral combinations", () => {
    assert.equal(parseKanjiNumber(""), null);
    assert.equal(parseKanjiNumber("十十"), null);
    assert.equal(parseKanjiNumber("十百"), null);
    assert.equal(parseKanjiNumber("一二十"), null);
    assert.equal(parseKanjiNumber("あ"), null);
  });
});

describe("parseRomanNumeral", () => {
  it("parses Unicode Roman numerals and ASCII numerals with strictUppercase/allowL options", () => {
    assert.equal(parseRomanNumeral("Ⅰ"), 1);
    assert.equal(parseRomanNumeral("Ⅲ"), 3);
    assert.equal(parseRomanNumeral("Ⅳ"), 4);
    assert.equal(parseRomanNumeral("Ⅸ"), 9);
    assert.equal(parseRomanNumeral("Ⅻ"), 12);
    assert.equal(parseRomanNumeral("XXXIX", { allowL: false }), 39);
    assert.equal(parseRomanNumeral("LXXXIX", { allowL: true }), 89);
    assert.equal(parseRomanNumeral("LXXXIX", { allowL: false }), null);
    assert.equal(parseRomanNumeral("iv", { strictUppercase: false }), 4);
    assert.equal(parseRomanNumeral("iv", { strictUppercase: true }), null);
  });

  it("rejects malformed Roman numerals", () => {
    assert.equal(parseRomanNumeral(""), null);
    assert.equal(parseRomanNumeral("IIII"), null);
    assert.equal(parseRomanNumeral("VV"), null);
    assert.equal(parseRomanNumeral("ABC"), null);
  });
});

describe("parseSeasonVolume", () => {
  it("parses seasons with optional suffixes and rejects ordinary compound words", () => {
    assert.deepEqual(parseSeasonVolume("春"), { volume: 1, label: "春" });
    assert.deepEqual(parseSeasonVolume("夏"), { volume: 2, label: "夏" });
    assert.deepEqual(parseSeasonVolume("秋"), { volume: 3, label: "秋" });
    assert.deepEqual(parseSeasonVolume("冬"), { volume: 4, label: "冬" });
    assert.deepEqual(parseSeasonVolume("春の巻"), { volume: 1, label: "春の巻" });
    assert.deepEqual(parseSeasonVolume("夏編"), { volume: 2, label: "夏編" });
    assert.deepEqual(parseSeasonVolume("秋の章"), { volume: 3, label: "秋の章" });
    assert.deepEqual(parseSeasonVolume("冬巻"), { volume: 4, label: "冬巻" });
    assert.deepEqual(parseSeasonVolume("冬号"), { volume: 4, label: "冬号" });

    assert.equal(parseSeasonVolume("青春"), null);
    assert.equal(parseSeasonVolume("春夏秋冬"), null);
  });
});

describe("compareJapaneseNatural", () => {
  it("sorts Kanji, daiji, 其の一, Roman, seasons, 上中下, and Arabic numbers naturally", () => {
    const kanji = ["物語 十二", "物語 三", "物語 十", "物語 一", "物語 二"];
    kanji.sort(compareJapaneseNatural);
    assert.deepEqual(kanji, ["物語 一", "物語 二", "物語 三", "物語 十", "物語 十二"]);

    const daiji = ["巻 参", "巻 壱", "巻 弐"];
    daiji.sort(compareJapaneseNatural);
    assert.deepEqual(daiji, ["巻 壱", "巻 弐", "巻 参"]);

    const sono = ["鬼平 其の十", "鬼平 其の二", "鬼平 其の一"];
    sono.sort(compareJapaneseNatural);
    assert.deepEqual(sono, ["鬼平 其の一", "鬼平 其の二", "鬼平 其の十"]);

    const roman = ["シリーズ Ⅹ", "シリーズ Ⅳ", "シリーズ Ⅰ", "シリーズ Ⅴ", "シリーズ Ⅱ", "シリーズ Ⅲ"];
    roman.sort(compareJapaneseNatural);
    assert.deepEqual(roman, [
      "シリーズ Ⅰ",
      "シリーズ Ⅱ",
      "シリーズ Ⅲ",
      "シリーズ Ⅳ",
      "シリーズ Ⅴ",
      "シリーズ Ⅹ",
    ]);

    const seasons = ["歳時記 冬", "歳時記 秋", "歳時記 夏", "歳時記 春"];
    seasons.sort(compareJapaneseNatural);
    assert.deepEqual(seasons, ["歳時記 春", "歳時記 夏", "歳時記 秋", "歳時記 冬"]);

    const seasonVols = ["歳時記 冬の巻", "歳時記 夏の巻", "歳時記 秋の巻", "歳時記 春の巻"];
    seasonVols.sort(compareJapaneseNatural);
    assert.deepEqual(seasonVols, ["歳時記 春の巻", "歳時記 夏の巻", "歳時記 秋の巻", "歳時記 冬の巻"]);

    const joge = ["本 下", "本 上", "本 中"];
    joge.sort(compareJapaneseNatural);
    assert.deepEqual(joge, ["本 上", "本 中", "本 下"]);

    const arabic = ["本 10", "本 2", "本 1"];
    arabic.sort(compareJapaneseNatural);
    assert.deepEqual(arabic, ["本 1", "本 2", "本 10"]);
  });

  it("does not corrupt ordinary words or English sentences", () => {
    assert.equal(buildNaturalSortKey("青春の門"), "青春の門");
    assert.equal(buildNaturalSortKey("真夏の方程式"), "真夏の方程式");
    assert.equal(buildNaturalSortKey("唯一の方法"), "唯一の方法");
    assert.equal(buildNaturalSortKey("I am a Cat"), "I am a Cat");
  });
});
