(function initShelfLayerSelectors() {
  if (window.ShelfLayerSelectors) return;

  window.ShelfLayerSelectors = {
    authIndicators: [
      'form[name="signIn"]',
      'input#ap_email',
      'input#ap_password',
    ],

    notebook: {
      bookListItems: [
        "#kp-notebook-library .kp-notebook-library-each-book",
        ".kp-notebook-library-each-book",
        "[id^='B'][class*='kp-notebook-library']",
      ],
      title: [
        "h2.kp-notebook-searchable",
        ".kp-notebook-searchable",
        "h2",
        "[id$='-title']",
      ],
      authors: [
        "p.kp-notebook-searchable",
        ".kp-notebook-metadata",
        "p",
      ],
      coverImg: [
        "img.kp-notebook-cover-image",
        "img",
      ],
      lastAnnotatedDate: [
        "input[id^='kp-notebook-annotated-date-']",
        "[id^='kp-notebook-annotated-date-']",
      ],
      annotationContainer: [
        "#kp-notebook-annotations > div",
        ".kp-notebook-row-separator",
        "#kp-notebook-annotations .a-row.a-spacing-base",
      ],
      highlightText: [
        "#highlight",
        "[id='highlight']",
        ".kp-notebook-highlight",
        "span[id^='highlight']",
      ],
      noteText: [
        "#note",
        "[id='note']",
        ".kp-notebook-note",
        "span[id^='note']",
      ],
      locationHeader: [
        "#annotationHighlightHeader",
        "#annotationNoteHeader",
        ".kp-notebook-metadata",
      ],
      locationInput: [
        "#kp-annotation-location",
        "input[id^='kp-annotation-location']",
      ],
      kindleAppLink: [
        "a[href^='kindle://']",
      ],
      highlightColorEl: [
        ".kp-notebook-highlight",
        "[class*='kp-notebook-highlight-']",
      ],
      nextPageTokenInput: "input.kp-notebook-annotations-next-page-start",
      contentLimitStateInput: "input.kp-notebook-content-limit-state",
    },

    library: {
      scrollContainerCandidates: [
        "#library-root",
        "[data-testid='library-grid']",
        "main",
        "[role='main']",
      ],
      bookCardCandidates: [
        "[data-asin]",
        "li[id^='library-item-']",
        "[id^='library-item-']",
        "[data-testid*='book']",
        "[role='listitem']",
      ],
      titleCandidates: [
        "[id^='title-']",
        "[data-testid='title']",
        "[class*='title']",
        "h2",
        "h3",
        "p",
      ],
      authorCandidates: [
        "[id^='author-']",
        "[data-testid='author']",
        "[class*='author']",
      ],
      coverImgCandidates: [
        "img",
      ],
      asinPattern: /\b(B[0-9][0-9A-Z]{8}|[0-9]{9}[0-9X])\b/,
    },
  };
})();
