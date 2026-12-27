const $ = (id) => document.getElementById(id);

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  // Na stronie playlisty lub kanału link jest już wpisany.
  if (/^https:\/\/www\.youtube\.com\/(playlist\?|@|channel\/|c\/|user\/|watch\?.*list=)/.test(tab?.url ?? "")) $("link").value = tab.url;

  $("one").addEventListener("click", async () => {
    $("one").disabled = true;
    $("status").textContent = "Pobieram…";
    try {
      const answer = await runInTab(tab.id, "download", { withTimes: $("times").checked });
      $("status").textContent = answer.error ?? answer.status;
    } catch {
      $("status").textContent = "Otwórz film na YouTube lub Vimeo. Jeśli już jest otwarty, odśwież stronę (F5).";
    }
    $("one").disabled = false;
  });
});

// Wybór działa też dla przycisku na stronie i pobierania zbiorczego.
chrome.storage.local.get("language").then(({ language = "" }) => ($("language").value = language));
$("language").addEventListener("change", () => chrome.storage.local.set({ language: $("language").value }));

$("bulk").addEventListener("submit", (event) => {
  event.preventDefault();
  chrome.tabs.create({ url: `bulk.html#${encodeURIComponent($("link").value.trim())}` });
});
