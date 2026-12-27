chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.tabs.sendMessage(tab.id, "download");
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  } catch {
    // Karta spoza YouTube albo otwarta jeszcze przed instalacją dodatku.
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    await chrome.action.setTitle({
      tabId: tab.id,
      title: "Otwórz film na YouTube. Jeśli już jest otwarty, odśwież stronę (F5).",
    });
  }
});
