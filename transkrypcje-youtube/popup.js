const $ = (id) => document.getElementById(id);

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  // Na stronie playlisty lub kanału link jest już wpisany.
  if (/^https:\/\/www\.youtube\.com\/(playlist\?|@|channel\/|c\/|user\/|watch\?.*list=)/.test(tab?.url ?? "")) $("link").value = tab.url;

  $("one").addEventListener("click", async () => {
    $("one").disabled = true;
    $("status").textContent = "Pobieram…";
    try {
      const { status } = await chrome.tabs.sendMessage(tab.id, { command: "download", withTimes: $("times").checked });
      $("status").textContent = status;
    } catch {
      $("status").textContent = "Otwórz film na YouTube lub Vimeo. Jeśli już jest otwarty, odśwież stronę (F5).";
    }
    $("one").disabled = false;
  });
});

$("bulk").addEventListener("submit", (event) => {
  event.preventDefault();
  chrome.tabs.create({ url: `bulk.html#${encodeURIComponent($("link").value.trim())}` });
});
