// Przekazuje kliknięcie ikony dodatku do skryptu działającego na stronie.
chrome.runtime.onMessage.addListener((message) => {
  if (message === "download") document.dispatchEvent(new Event("yt-txt-download"));
});
