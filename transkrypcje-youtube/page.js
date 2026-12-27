// Transkrypcję pobiera sam YouTube, gdy otwiera się jego panel „Transkrypcja".
// Dodatek otwiera ten panel, odczytuje odpowiedź serwera i zapisuje ją jako .txt.
(() => {
  const BUTTON_ID = "yt-txt-button";
  const LABEL = "Pobierz transkrypcję";
  const OPEN_BUTTON = "ytd-watch-flexy ytd-video-description-transcript-section-renderer button";
  const OPEN_PANEL =
    'ytd-engagement-panel-section-list-renderer[target-id*="transcript"][visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';

  const transcripts = new Map(); // id filmu -> [{ heading } | { time, text }]
  let busy = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const currentVideoId = () =>
    location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null;

  async function waitFor(check, timeout) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() > end) return null;
      await sleep(150);
    }
  }

  // --- Odczyt odpowiedzi YouTube ---

  const plain = (value) =>
    typeof value === "string"
      ? value
      : value?.simpleText ?? value?.content ?? value?.runs?.map((run) => run.text).join("") ?? "";
  const clean = (value) => plain(value).replace(/\s+/g, " ").trim();

  function parse(node, out = []) {
    if (Array.isArray(node)) {
      for (const item of node) parse(item, out);
    } else if (node && typeof node === "object") {
      // Nagłówek rozdziału bywa w danych po treści, a w pliku ma stać przed nią.
      const entries = Object.entries(node).sort(([a], [b]) => (b === "header") - (a === "header"));
      for (const [key, value] of entries) {
        if (key === "transcriptSegmentViewModel") {
          out.push({ time: clean(value.timestamp), text: clean(value.simpleText ?? value.text) });
        } else if (key === "transcriptSegmentRenderer") {
          out.push({ time: clean(value.startTimeText), text: clean(value.snippet) });
        } else if (key === "timelineChapterViewModel") {
          out.push({ heading: clean(value.title) });
        } else if (key === "transcriptSectionHeaderRenderer") {
          out.push({ heading: clean(value.sectionHeader?.sectionHeaderViewModel?.headline ?? value.title) });
        } else {
          parse(value, out);
        }
      }
    }
    return out;
  }

  // Odpowiedź sama mówi, którego filmu dotyczy; adres strony mógł się już zmienić.
  function responseVideoId(data) {
    return JSON.stringify(data.content ?? null).match(/"watchEndpoint":\{"videoId":"([\w-]{11})"/)?.[1];
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = originalFetch.apply(this, args);
    try {
      const url = String(args[0]?.url ?? args[0]);
      const id = currentVideoId();
      if (id && /\/youtubei\/v1\/(get_panel|get_transcript)\b/.test(url)) {
        result
          .then((response) => response.clone().json())
          .then((data) => {
            const parts = parse(data);
            // Gdyby YouTube przysłał tylko początek, użytkownik ma o tym wiedzieć.
            parts.incomplete = JSON.stringify(data).includes('"continuationItem');
            if (parts.some((part) => part.text)) transcripts.set(responseVideoId(data) ?? id, parts);
          })
          .catch(() => {});
      }
    } catch {}
    return result;
  };

  async function getTranscript(id) {
    if (transcripts.has(id)) return transcripts.get(id);

    const pageReady = () =>
      document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") === id &&
      document.querySelector(OPEN_BUTTON);
    const openButton = await waitFor(pageReady, 6000);
    if (!openButton) throw new Error("Ten film nie ma transkrypcji");

    const wasOpen = Boolean(document.querySelector(OPEN_PANEL));
    openButton.click();
    const parts = await waitFor(() => transcripts.get(id), 20000);
    if (!wasOpen) {
      const panel = await waitFor(() => document.querySelector(OPEN_PANEL), 2000);
      panel?.querySelector("#visibility-button button, ytd-engagement-panel-title-header-renderer #visibility-button button")?.click();
    }
    if (!parts) throw new Error("YouTube nie oddał transkrypcji, odśwież stronę");
    return parts;
  }

  // --- Plik .txt ---

  // Bez znaczników czasu: zwykłe akapity, dzielone na końcu zdania lub po ok. 900 znakach.
  function toParagraphs(parts) {
    const blocks = [];
    let paragraph = "";
    const flush = () => {
      if (paragraph) blocks.push(paragraph);
      paragraph = "";
    };
    for (const part of parts) {
      if (part.heading) {
        flush();
        blocks.push(`## ${part.heading}`);
      } else if (part.text) {
        paragraph += (paragraph && " ") + part.text;
        if (paragraph.length > 900 || (paragraph.length > 500 && /[.!?…]["”)]?$/.test(paragraph))) flush();
      }
    }
    flush();
    return blocks.join("\n\n");
  }

  const toTimedLines = (parts) =>
    parts
      .filter((part) => part.heading || part.text)
      .map((part) => (part.heading ? `\n## ${part.heading}` : `[${part.time}] ${part.text}`))
      .join("\n")
      .trim();

  function save(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  const fileName = (title) =>
    (title.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).replace(/[. ]+$/, "") ||
      "transkrypcja") + ".txt";

  // --- Przycisk ---

  function setLabel(text) {
    const button = document.getElementById(BUTTON_ID);
    if (button) button.textContent = text;
  }

  async function download(withTimes) {
    const id = currentVideoId();
    if (!id || busy) return;
    busy = true;
    setLabel("Pobieram…");
    try {
      const parts = await getTranscript(id);
      if (currentVideoId() !== id) return;
      const text = (selector) => document.querySelector(selector)?.textContent.trim() ?? "";
      const title = text("ytd-watch-metadata h1") || document.title.replace(/ - YouTube$/, "");
      const header = [title, text("ytd-watch-metadata ytd-channel-name a"), `https://www.youtube.com/watch?v=${id}`]
        .filter(Boolean)
        .join("\n");
      save(fileName(title), `${header}\n\n${withTimes ? toTimedLines(parts) : toParagraphs(parts)}\n`);
      setLabel(parts.incomplete ? "Pobrano, ale tekst może być niepełny" : "Pobrano ✓");
    } catch (error) {
      setLabel(error.message);
    } finally {
      busy = false;
      setTimeout(() => busy || setLabel(LABEL), 3500);
    }
  }

  function addButton() {
    if (!currentVideoId() || document.getElementById(BUTTON_ID)) return;
    const row =
      document.querySelector("ytd-watch-metadata #actions-inner ytd-menu-renderer") ??
      document.querySelector("ytd-watch-metadata #actions-inner");
    if (!row) return;
    const button = document.createElement("button");
    button.id = BUTTON_ID;
    button.type = "button";
    button.textContent = LABEL;
    button.title = "Pobierz transkrypcję jako .txt (z klawiszem Shift: ze znacznikami czasu)";
    button.style.cssText =
      "flex:none;height:36px;padding:0 16px;margin-right:8px;border:0;border-radius:18px;cursor:pointer;white-space:nowrap;" +
      "font:500 14px/36px Roboto,Arial,sans-serif;color:var(--yt-spec-text-primary,#0f0f0f);" +
      "background:var(--yt-spec-badge-chip-background,rgba(128,128,128,.2))";
    button.addEventListener("click", (event) => download(event.shiftKey));
    row.prepend(button);
  }

  document.addEventListener("yt-txt-download", () => download(false));
  // YouTube przebudowuje stronę bez przeładowania, więc przycisk trzeba pilnować.
  setInterval(addButton, 1000);
})();
