import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NO_SERIES_GROUP_KEY,
  getEffectiveSeriesName,
  getEffectiveTitle,
  getEffectiveVolume,
  groupBooksBySeries,
  makeSeriesKey,
  normalizeText,
  parseManualVolumeInput,
  parseSeriesInfo,
} from "../lib/series.js";

describe("normalizeText", () => {
  it("normalizes full-width characters and extra spaces", () => {
    assert.equal(normalizeText("　Ｖｏｌ．１０　（テスト）　"), "Vol.10 (テスト)");
  });
});

describe("parseSeriesInfo", () => {
  it("strips leading promo tags and trailing label brackets while extracting volume", () => {
    const res = parseSeriesInfo("【期間限定無料】サンプル漫画 (1) (ジャンプコミックスDIGITAL)");
    assert.equal(res.autoSeries, "サンプル漫画");
    assert.equal(res.volume, 1);
    assert.equal(res.volumeLabel, "1巻");
  });

  it("handles full-width parentheses and digits", () => {
    const res = parseSeriesInfo("サンプル漫画（２） （少年星雲コミックス）");
    assert.equal(res.autoSeries, "サンプル漫画");
    assert.equal(res.volume, 2);
  });

  it("handles 第N巻 format", () => {
    const res = parseSeriesInfo("星海戦記 第12巻 (角川文庫)");
    assert.equal(res.autoSeries, "星海戦記");
    assert.equal(res.volume, 12);
    assert.equal(res.volumeLabel, "第12巻");
  });

  it("handles Vol.N format", () => {
    const res = parseSeriesInfo("TypeScript入門 Vol.3");
    assert.equal(res.autoSeries, "TypeScript入門");
    assert.equal(res.volume, 3);
    assert.equal(res.volumeLabel, "Vol.3");
  });

  it("handles 上/中/下 and 前編/後編", () => {
    const upper = parseSeriesInfo("歴史物語 上 (岩波文庫)");
    const lower = parseSeriesInfo("歴史物語 (下)");
    assert.equal(upper.autoSeries, "歴史物語");
    assert.equal(upper.volume, 1);
    assert.equal(upper.volumeLabel, "上");
    assert.equal(lower.autoSeries, "歴史物語");
    assert.equal(lower.volume, 3);
    assert.equal(lower.volumeLabel, "下");
  });

  it("does not misclassify 4-digit years like 2025 as volume numbers", () => {
    const res = parseSeriesInfo("設計の記録 2025");
    assert.equal(res.autoSeries, "設計の記録 2025");
    assert.equal(res.volume, null);
    assert.equal(res.volumeLabel, null);
  });

  it("handles Kanji numerals, daiji, 其の一, Roman numerals, and seasons", () => {
    assert.deepEqual(parseSeriesInfo("竜馬がゆく（一） (文春文庫)"), {
      autoSeries: "竜馬がゆく",
      volume: 1,
      volumeLabel: "一",
    });
    assert.deepEqual(parseSeriesInfo("三国志 第三巻"), {
      autoSeries: "三国志",
      volume: 3,
      volumeLabel: "第三巻",
    });
    assert.deepEqual(parseSeriesInfo("作品名 十二巻"), {
      autoSeries: "作品名",
      volume: 12,
      volumeLabel: "十二巻",
    });
    assert.deepEqual(parseSeriesInfo("銀河英雄伝説 二"), {
      autoSeries: "銀河英雄伝説",
      volume: 2,
      volumeLabel: "二",
    });

    assert.deepEqual(parseSeriesInfo("作品 壱"), { autoSeries: "作品", volume: 1, volumeLabel: "壱" });
    assert.deepEqual(parseSeriesInfo("作品（弐）"), { autoSeries: "作品", volume: 2, volumeLabel: "弐" });
    assert.deepEqual(parseSeriesInfo("作品 参"), { autoSeries: "作品", volume: 3, volumeLabel: "参" });

    assert.deepEqual(parseSeriesInfo("鬼平犯科帳 其の一"), {
      autoSeries: "鬼平犯科帳",
      volume: 1,
      volumeLabel: "其の一",
    });
    assert.deepEqual(parseSeriesInfo("作品（その二）"), {
      autoSeries: "作品",
      volume: 2,
      volumeLabel: "その二",
    });

    assert.deepEqual(parseSeriesInfo("星の物語 Ⅰ"), {
      autoSeries: "星の物語",
      volume: 1,
      volumeLabel: "I",
    });
    assert.deepEqual(parseSeriesInfo("星の物語（Ⅲ）"), {
      autoSeries: "星の物語",
      volume: 3,
      volumeLabel: "III",
    });
    assert.deepEqual(parseSeriesInfo("作品 Vol.II"), {
      autoSeries: "作品",
      volume: 2,
      volumeLabel: "Vol.II",
    });
    assert.deepEqual(parseSeriesInfo("作品 第Ⅳ巻"), {
      autoSeries: "作品",
      volume: 4,
      volumeLabel: "第IV巻",
    });

    assert.deepEqual(parseSeriesInfo("歳時記 春"), {
      autoSeries: "歳時記",
      volume: 1,
      volumeLabel: "春",
    });
    assert.deepEqual(parseSeriesInfo("歳時記（夏）"), {
      autoSeries: "歳時記",
      volume: 2,
      volumeLabel: "夏",
    });
    assert.deepEqual(parseSeriesInfo("歳時記 秋の巻"), {
      autoSeries: "歳時記",
      volume: 3,
      volumeLabel: "秋の巻",
    });
    assert.deepEqual(parseSeriesInfo("歳時記 冬編"), {
      autoSeries: "歳時記",
      volume: 4,
      volumeLabel: "冬編",
    });
    assert.deepEqual(parseSeriesInfo("歳時記 春号"), {
      autoSeries: "歳時記",
      volume: 1,
      volumeLabel: "春号",
    });
  });

  it("avoids false positives on ordinary season words, Kanji compounds, and Kanji years", () => {
    for (const title of ["青春の門", "真夏の方程式", "唯一の方法", "設計の記録 二〇二五"]) {
      const res = parseSeriesInfo(title);
      assert.equal(res.volume, null, `expected null volume for ${title}`);
      assert.equal(res.volumeLabel, null, `expected null volumeLabel for ${title}`);
    }
  });
});

describe("groupBooksBySeries", () => {
  it("groups volumes, respects customSeries, and sorts volumes ascending", () => {
    const books = [
      {
        asin: "B3",
        title: "風のアルケミスト 第3巻",
        autoSeries: "風のアルケミスト",
        volume: 3,
      },
      {
        asin: "B1",
        title: "風のアルケミスト (1)",
        autoSeries: "風のアルケミスト",
        volume: 1,
      },
      {
        asin: "B_EXTRA",
        title: "アルケミスト外伝",
        autoSeries: "アルケミスト外伝",
        volume: null,
      },
    ];

    const userMeta = {
      B_EXTRA: { tags: [], customSeries: "風のアルケミスト" },
    };

    const highlights = {
      B1: [{ id: "h1" }],
      B3: [{ id: "h2" }, { id: "h3" }],
    };

    assert.equal(getEffectiveSeriesName(books[2], userMeta.B_EXTRA), "風のアルケミスト");

    const groups = groupBooksBySeries(books, userMeta, highlights);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].isSeries, true);
    assert.equal(groups[0].hasCustomSeries, true);
    assert.equal(groups[0].totalHighlights, 3);
    assert.deepEqual(
      groups[0].books.map((b) => b.asin),
      ["B1", "B3", "B_EXTRA"]
    );
  });

  it("keeps hierarchy segments distinct in makeSeriesKey and exposes leaf/parent metadata", () => {
    assert.notEqual(makeSeriesKey("a/bc"), makeSeriesKey("ab/c"));
    assert.equal(makeSeriesKey(" 技術書 ／ 設計 "), "技術書/設計");

    const groups = groupBooksBySeries(
      [{ asin: "B10", title: "設計入門", autoSeries: "設計入門", volume: null }],
      { B10: { tags: [], customSeries: "技術書 ／ 設計 / 基礎" } },
      {}
    );
    assert.equal(groups[0].name, "技術書/設計/基礎");
    assert.equal(groups[0].leafName, "基礎");
    assert.equal(groups[0].parentPath, "技術書/設計");
    assert.deepEqual(groups[0].segments, ["技術書", "設計", "基礎"]);
  });

  it("sorts books using manual customVolume override when present", () => {
    const books = [
      { asin: "B1", title: "シリーズ (1)", autoSeries: "シリーズ", volume: 1, volumeLabel: "1巻" },
      { asin: "B2", title: "シリーズ (2)", autoSeries: "シリーズ", volume: 2, volumeLabel: "2巻" },
      { asin: "B_PRE", title: "シリーズ 第0話", autoSeries: "シリーズ", volume: null, volumeLabel: null },
    ];
    const userMeta = {
      B_PRE: { customSeries: "シリーズ", customVolume: 0, customVolumeLabel: "0巻" },
      B1: { customVolume: 10, customVolumeLabel: "10巻" },
    };

    const groups = groupBooksBySeries(books, userMeta, {});
    assert.deepEqual(
      groups[0].books.map((b) => b.asin),
      ["B_PRE", "B2", "B1"]
    );
  });

  it("groups and sorts Kanji, 其の一, Roman, season, and legacy pre-synced books", () => {
    const legacyBooks = [
      { asin: "L10", title: "竜馬がゆく（十）", autoSeries: "竜馬がゆく（十）", volume: null },
      { asin: "L2", title: "竜馬がゆく（二）", autoSeries: "竜馬がゆく（二）", volume: null },
      { asin: "L1", title: "竜馬がゆく（一）", autoSeries: "竜馬がゆく（一）", volume: null },
    ];
    const legacyGroups = groupBooksBySeries(legacyBooks, {}, {});
    assert.equal(legacyGroups.length, 1);
    assert.equal(legacyGroups[0].name, "竜馬がゆく");
    assert.equal(legacyGroups[0].isSeries, true);
    assert.deepEqual(
      legacyGroups[0].books.map((b) => b.asin),
      ["L1", "L2", "L10"]
    );

    const seasonBooks = [
      { asin: "S4", title: "歳時記 冬", autoSeries: "歳時記", volume: 4, volumeLabel: "冬" },
      { asin: "S2", title: "歳時記 夏", autoSeries: "歳時記", volume: 2, volumeLabel: "夏" },
      { asin: "S1", title: "歳時記 春", autoSeries: "歳時記", volume: 1, volumeLabel: "春" },
      { asin: "S3", title: "歳時記 秋", autoSeries: "歳時記", volume: 3, volumeLabel: "秋" },
    ];
    const seasonGroups = groupBooksBySeries(seasonBooks, {}, {});
    assert.deepEqual(
      seasonGroups[0].books.map((b) => b.asin),
      ["S1", "S2", "S3", "S4"]
    );
  });
});

describe("parseManualVolumeInput & getEffectiveVolume", () => {
  it("parses numeric, formatted, kanji, and free-text volume inputs", () => {
    assert.deepEqual(parseManualVolumeInput("２．５"), { volume: 2.5, volumeLabel: "2.5巻" });
    assert.deepEqual(parseManualVolumeInput("第4巻"), { volume: 4, volumeLabel: "第4巻" });
    assert.deepEqual(parseManualVolumeInput("vol.7"), { volume: 7, volumeLabel: "Vol.7" });
    assert.deepEqual(parseManualVolumeInput("下巻"), { volume: 3, volumeLabel: "下巻" });
    assert.deepEqual(parseManualVolumeInput("十二"), { volume: 12, volumeLabel: "十二" });
    assert.deepEqual(parseManualVolumeInput("参"), { volume: 3, volumeLabel: "参" });
    assert.deepEqual(parseManualVolumeInput("其の一"), { volume: 1, volumeLabel: "其の一" });
    assert.deepEqual(parseManualVolumeInput("Ⅲ"), { volume: 3, volumeLabel: "III" });
    assert.deepEqual(parseManualVolumeInput("iv"), { volume: 4, volumeLabel: "IV" });
    assert.deepEqual(parseManualVolumeInput("春"), { volume: 1, volumeLabel: "春" });
    assert.deepEqual(parseManualVolumeInput("冬の巻"), { volume: 4, volumeLabel: "冬の巻" });
    assert.deepEqual(parseManualVolumeInput("外伝"), { volume: null, volumeLabel: "外伝" });
    assert.deepEqual(parseManualVolumeInput(""), { volume: null, volumeLabel: null });

    const book = { volume: 1, volumeLabel: "1巻" };
    assert.deepEqual(getEffectiveVolume(book, undefined), {
      volume: 1,
      volumeLabel: "1巻",
      isCustomVolume: false,
    });
    assert.deepEqual(
      getEffectiveVolume(book, { customVolume: 5, customVolumeLabel: "第5巻" }),
      { volume: 5, volumeLabel: "第5巻", isCustomVolume: true }
    );
  });
});

describe("customTitle overrides in series helpers", () => {
  it("resolves effective title, series, volume, and sort order from customTitle", () => {
    const bookA = {
      asin: "B10",
      title: "romanized title a (Japanese Edition)",
      autoSeries: "romanized title a (Japanese Edition)",
      volume: null,
      volumeLabel: null,
    };
    const bookB = {
      asin: "B11",
      title: "romanized title b (Japanese Edition)",
      autoSeries: "romanized title b (Japanese Edition)",
      volume: null,
      volumeLabel: null,
    };

    const userMeta = {
      B10: { customTitle: "あいうえおシリーズ (2)" },
      B11: { customTitle: "あいうえおシリーズ (1)" },
    };

    assert.equal(getEffectiveTitle(bookA, userMeta.B10), "あいうえおシリーズ (2)");
    assert.equal(getEffectiveSeriesName(bookA, userMeta.B10), "あいうえおシリーズ");
    assert.deepEqual(getEffectiveVolume(bookA, userMeta.B10), {
      volume: 2,
      volumeLabel: "2巻",
      isCustomVolume: false,
    });

    const groups = groupBooksBySeries([bookA, bookB], userMeta, {});
    assert.equal(groups.length, 1);
    assert.equal(groups[0].name, "あいうえおシリーズ");
    assert.deepEqual(
      groups[0].books.map((b) => b.asin),
      ["B11", "B10"]
    );
  });

  it("treats customSeries === '' as no-series and groups them without marking as a series", () => {
    const books = [
      { asin: "B1", title: "単発本A (1)", autoSeries: "単発本A", volume: 1 },
      { asin: "B2", title: "単発本B (2)", autoSeries: "単発本B", volume: 2 },
      { asin: "B3", title: "通常シリーズ (1)", autoSeries: "通常シリーズ", volume: 1 },
    ];
    const userMeta = {
      B1: { customSeries: "", customTitle: "カスタムタイトル (1)" },
      B2: { customSeries: "" },
    };

    assert.equal(getEffectiveSeriesName(books[0], userMeta.B1), "");
    assert.equal(getEffectiveSeriesName(books[2], undefined), "通常シリーズ");

    const groups = groupBooksBySeries(books, userMeta, {});
    const noSeriesGroup = groups.find((g) => g.key === NO_SERIES_GROUP_KEY);
    assert.ok(noSeriesGroup);
    assert.equal(noSeriesGroup.name, "");
    assert.equal(noSeriesGroup.isNoSeries, true);
    assert.equal(noSeriesGroup.isSeries, false);
    assert.equal(noSeriesGroup.hasCustomSeries, false);
    assert.deepEqual(
      noSeriesGroup.books.map((b) => b.asin),
      ["B1", "B2"]
    );
  });
});
