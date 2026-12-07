const APP_PATH = "ui/app.html";

/**
 * 既存の ShelfLayer タブにフォーカスを移すか、なければ新規タブで開く。
 */
async function openOrFocusAppTab() {
  const appUrl = chrome.runtime.getURL(APP_PATH);
  const existingTabs = await chrome.tabs.query({ url: appUrl });

  if (existingTabs.length > 0) {
    const targetTab = existingTabs[0];
    await chrome.tabs.update(targetTab.id, { active: true });
    if (typeof targetTab.windowId === "number") {
      await chrome.windows.update(targetTab.windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url: appUrl });
}

chrome.action.onClicked.addListener(() => {
  openOrFocusAppTab().catch((err) => {
    console.error("[ShelfLayer] Failed to open UI tab:", err);
  });
});
