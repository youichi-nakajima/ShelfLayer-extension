/**
 * 拡張ページ内で外部 HTML を DOMParser 解析する際、Chrome の CSP 違反ログ
 * （Executing inline event handler violates...）を防ぐため、
 * 開始タグ内の on* インラインイベント属性のみを O(n) で除去するユーティリティ。
 */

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

/**
 * HTML 文字列から開始タグ内のインラインイベント属性（onclick, onload 等）を除去する。
 * <script> / <style> の中身や HTML コメント、data-onload などの通常属性はそのまま保持する。
 * @param {string} html
 * @returns {string}
 */
export function stripInlineEventHandlers(html) {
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

    if (lt > i) {
      chunks.push(html.slice(i, lt));
    }

    // HTML コメント: <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      const end = endComment === -1 ? len : endComment + 3;
      chunks.push(html.slice(lt, end));
      i = end;
      continue;
    }

    const nextChar = html[lt + 1] || "";

    // 閉じタグや宣言・処理命令: </...>, <!...>, <?...>
    if (nextChar === "/" || nextChar === "!" || nextChar === "?") {
      const gt = html.indexOf(">", lt + 2);
      const end = gt === -1 ? len : gt + 1;
      chunks.push(html.slice(lt, end));
      i = end;
      continue;
    }

    // 開始タグでなければ '<' を文字のまま出力
    if (!isAsciiAlpha(nextChar)) {
      chunks.push("<");
      i = lt + 1;
      continue;
    }

    // タグ名を読む
    let cursor = lt + 1;
    while (cursor < len && isTagNameChar(html[cursor])) {
      cursor += 1;
    }
    const tagName = html.slice(lt + 1, cursor);
    const lowerTag = tagName.toLowerCase();

    const tagParts = ["<", tagName];
    let closedProperly = false;
    let selfClosing = false;

    while (cursor < len) {
      const wsStart = cursor;
      while (cursor < len && isAsciiWhitespace(html[cursor])) {
        cursor += 1;
      }

      if (cursor >= len) break;

      if (html[cursor] === ">") {
        if (cursor > wsStart) {
          tagParts.push(html.slice(wsStart, cursor));
        }
        tagParts.push(">");
        cursor += 1;
        closedProperly = true;
        break;
      }

      if (html[cursor] === "/" && html[cursor + 1] === ">") {
        if (cursor > wsStart) {
          tagParts.push(html.slice(wsStart, cursor));
        }
        tagParts.push("/>");
        cursor += 2;
        closedProperly = true;
        selfClosing = true;
        break;
      }

      // 単独の '/' 等（不正な属性区切り）をスキップ
      if (html[cursor] === "/") {
        cursor += 1;
        continue;
      }

      // 属性名を読む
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
      while (scanAfterName < len && isAsciiWhitespace(html[scanAfterName])) {
        scanAfterName += 1;
      }

      if (scanAfterName < len && html[scanAfterName] === "=") {
        cursor = scanAfterName + 1;
        while (cursor < len && isAsciiWhitespace(html[cursor])) {
          cursor += 1;
        }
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
        if (attrStart > wsStart) {
          tagParts.push(html.slice(wsStart, attrStart));
        } else {
          tagParts.push(" ");
        }
        tagParts.push(html.slice(attrStart, cursor));
      }
    }

    chunks.push(tagParts.join(""));
    i = cursor;

    // <script> / <style> の本文（JSON-LD など）はそのまま保持し、対応する終了タグまで進める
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

/**
 * インラインイベント属性を除去してから DOMParser で安全に HTML Document を生成する。
 * @param {string} html
 * @param {typeof DOMParser | null} [ParserCtor]
 * @returns {Document}
 */
export function parseHtmlSafely(
  html,
  ParserCtor = typeof DOMParser === "function" ? DOMParser : null
) {
  if (typeof ParserCtor !== "function") {
    throw new Error("DOMParser が利用できません");
  }
  return new ParserCtor().parseFromString(stripInlineEventHandlers(html), "text/html");
}
