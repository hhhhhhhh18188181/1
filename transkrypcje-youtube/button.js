// Jedyny kod obecny na stronie na stałe: sam przycisk. Reszta wczytuje się po kliknięciu (run.js).
(() => {
  const LABEL = "Pobierz transkrypcję";
  const youtube = location.hostname === "www.youtube.com";
  let busy = false;

  const button = document.createElement("button");
  button.id = "yt-txt-button";
  button.type = "button";
  button.textContent = LABEL;
  button.title = "Pobierz transkrypcję jako .txt (z klawiszem Shift: ze znacznikami czasu)";
  button.style.cssText = youtube
    ? "flex:none;height:36px;padding:0 16px;margin-right:8px;border:0;border-radius:18px;cursor:pointer;white-space:nowrap;" +
      "font:500 14px/36px Roboto,Arial,sans-serif;color:var(--yt-spec-text-primary,#0f0f0f);" +
      "background:var(--yt-spec-badge-chip-background,rgba(128,128,128,.2))"
    : "position:fixed;right:20px;bottom:20px;z-index:2147483647;height:40px;padding:0 18px;border:0;border-radius:20px;" +
      "cursor:pointer;font:500 14px/40px Arial,sans-serif;color:#fff;background:#111;box-shadow:0 2px 10px rgba(0,0,0,.35)";

  button.addEventListener("click", async (event) => {
    if (busy) return;
    busy = true;
    button.textContent = "Pobieram…";
    let answer;
    try {
      answer = await chrome.runtime.sendMessage({ command: "download", withTimes: event.shiftKey });
    } catch {
      answer = { error: "Odśwież stronę (F5)" }; // dodatek zaktualizowano, a karta jest stara
    }
    busy = false;
    button.textContent = answer.error ?? answer.status;
    setTimeout(() => busy || (button.textContent = LABEL), 3500);
  });

  function place() {
    if (youtube) {
      if (location.pathname !== "/watch" || button.isConnected) return;
      const row =
        document.querySelector("ytd-watch-metadata #actions-inner ytd-menu-renderer") ??
        document.querySelector("ytd-watch-metadata #actions-inner");
      row?.prepend(button);
    } else if (/\/\d{5,}(\/[0-9a-f]{8,})?\/?$/.test(location.pathname)) {
      if (!button.isConnected) document.body.append(button);
    } else {
      button.remove();
    }
  }

  // Kilka prób po otwarciu filmu, bo strona rysuje się stopniowo. Potem żadnej pracy w tle.
  let timers = [];
  function placeSoon() {
    timers.forEach(clearTimeout);
    timers = [0, 500, 1500, 3000, 6000, 12000].map((delay) => setTimeout(place, delay));
  }
  placeSoon();
  if (youtube) document.addEventListener("yt-navigate-finish", placeSoon);
  else window.navigation?.addEventListener("currententrychange", placeSoon);
})();
