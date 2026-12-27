// Działa wewnątrz strony YouTube. Pyta YouTube o transkrypcję tak, jak robi to panel „Transkrypcja".
// Gdy to zawiedzie, otwiera ten panel i odczytuje odpowiedź, którą dostała strona.
(() => {
  const text = window.transcriptText; // z text.js
  const BUTTON_ID = "yt-txt-button";
  const LABEL = "Pobierz transkrypcję";
  const OPEN_BUTTON = "ytd-watch-flexy ytd-video-description-transcript-section-renderer button";
  const OPEN_PANEL =
    'ytd-engagement-panel-section-list-renderer[target-id*="transcript"][visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';

  const transcripts = new Map(); // id filmu -> transkrypcja, którą pokazała sama strona (np. w wybranym języku)
  let busy = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const currentVideoId = () =>
    location.pathname === "/watch"
      ? new URLSearchParams(location.search).get("v")
      : location.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/)?.[1] ?? null;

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

  // Gdyby YouTube przysłał tylko początek, użytkownik ma o tym wiedzieć.
  const isIncomplete = (data) => JSON.stringify(data).includes('"continuationItem');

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
            parts.incomplete = isIncomplete(data);
            if (parts.some((part) => part.text)) transcripts.set(responseVideoId(data) ?? id, parts);
          })
          .catch(() => {});
      }
    } catch {}
    return result;
  };

  // --- Zapytania do YouTube ---

  async function ask(endpoint, body) {
    const context = await waitFor(() => window.ytcfg?.get?.("INNERTUBE_CONTEXT"), 10000);
    if (!context) throw new Error("Strona YouTube się nie wczytała");
    const response = await originalFetch.call(window, `/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context, ...body }),
    });
    if (!response.ok) throw Object.assign(new Error(`YouTube: błąd ${response.status}`), { status: response.status });
    return response.json();
  }

  // Pusta lista = film nie ma transkrypcji. Wyjątek = YouTube nie odpowiedział.
  async function askTranscript(id) {
    const params = btoa(`\xaa\x09\x0f\x0a\x0b${id}\x18\x01`);
    const data = await ask("get_panel", { panelId: "PAmodern_transcript_view", params });
    const parts = parse(data);
    if (!parts.some((part) => part.text)) return [];
    parts.incomplete = isIncomplete(data);
    return parts;
  }

  async function openPanel(id) {
    const openButton = document.querySelector(OPEN_BUTTON);
    if (!openButton) return null;
    const wasOpen = Boolean(document.querySelector(OPEN_PANEL));
    openButton.click();
    const parts = await waitFor(() => transcripts.get(id), 15000);
    if (!wasOpen) {
      const panel = await waitFor(() => document.querySelector(OPEN_PANEL), 2000);
      panel?.querySelector("#visibility-button button")?.click();
    }
    return parts;
  }

  // --- Playlisty i kanały ---

  function scanList(node, found = { videos: [], next: null }, inContinuation = false) {
    if (Array.isArray(node)) {
      for (const item of node) scanList(item, found, inContinuation);
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "lockupViewModel") {
          if (value.contentType === "LOCKUP_CONTENT_TYPE_VIDEO")
            found.videos.push({ id: value.contentId, title: clean(value.metadata?.lockupMetadataViewModel?.title) });
        } else if (key === "playlistVideoRenderer") {
          found.videos.push({ id: value.videoId, title: clean(value.title) });
        } else if (key === "token" && inContinuation) {
          found.next = value;
        } else {
          scanList(value, found, inContinuation || key.startsWith("continuationItem"));
        }
      }
    }
    return found;
  }

  async function readList(listId, firstPage) {
    const first = firstPage ?? (await ask("browse", { browseId: `VL${listId}` }));
    let page = scanList(first.contents);
    const videos = [...page.videos];
    while (page.next) {
      const data = await ask("browse", { continuation: page.next });
      page = scanList(data.onResponseReceivedActions);
      if (!page.videos.length) break;
      videos.push(...page.videos);
    }
    return videos;
  }

  // Karta jest otwarta na stronie playlisty albo kanału.
  async function listVideos({ shorts }) {
    const page = await waitFor(() => window.ytInitialData, 10000);
    const listId = new URLSearchParams(location.search).get("list");
    let kind, title, videos;
    if (location.pathname === "/playlist" && listId) {
      kind = "Playlista";
      title = clean(page?.metadata?.playlistMetadataRenderer?.title) || document.title.replace(/ - YouTube$/, "");
      videos = await readList(listId, page?.contents ? page : undefined);
    } else {
      const channel = page?.metadata?.channelMetadataRenderer;
      if (!channel?.externalId) throw new Error("Pod tym linkiem nie ma playlisty ani kanału YouTube");
      kind = "Kanał";
      title = clean(channel.title);
      videos = [];
      // Osobne listy YouTube: zwykłe filmy, transmisje, Shorts.
      for (const prefix of ["UULF", "UULV", ...(shorts ? ["UUSH"] : [])]) {
        try {
          videos.push(...(await readList(prefix + channel.externalId.slice(2))));
        } catch (error) {
          if (error.status !== 404 && error.status !== 400) throw error; // 404: kanał nie ma takich filmów
        }
      }
    }
    const unique = [...new Map(videos.map((video) => [video.id, video])).values()];
    return { kind, title, videos: unique };
  }

  // --- Przycisk ---

  function setLabel(text) {
    const button = document.getElementById(BUTTON_ID);
    if (button) button.textContent = text;
  }

  async function videoTitle(id) {
    if (location.pathname === "/watch") {
      // Po przejściu na inny film stary tytuł znika dopiero po chwili.
      await waitFor(() => document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") === id, 8000);
      const heading = document.querySelector("ytd-watch-metadata h1")?.textContent.trim();
      if (heading) return heading;
    }
    return document.title.replace(/^\(\d+\) /, "").replace(/ - YouTube$/, "");
  }

  async function download(withTimes) {
    const id = currentVideoId();
    if (!id) return "Otwórz najpierw film";
    if (busy) return "Już pobieram…";
    busy = true;
    setLabel("Pobieram…");
    let status;
    try {
      const title = await videoTitle(id);
      let failure;
      let parts = transcripts.get(id);
      if (!parts) parts = await askTranscript(id).catch((error) => void (failure = error));
      if (!parts?.length) parts = await openPanel(id);
      if (!parts?.length) throw failure ?? new Error("Ten film nie ma transkrypcji");
      if (currentVideoId() !== id) throw new Error("Zmieniono film, kliknij ponownie");
      const channel = document.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent.trim();
      const link = `https://www.youtube.com/watch?v=${id}`;
      text.save(title, text.file([title, channel, link], parts, withTimes));
      status = parts.incomplete ? "Pobrano, ale tekst może być niepełny" : "Pobrano ✓";
    } catch (error) {
      status = error.message;
    } finally {
      busy = false;
    }
    setLabel(status);
    setTimeout(() => busy || setLabel(LABEL), 3500);
    return status;
  }

  function addButton() {
    if (location.pathname !== "/watch" || document.getElementById(BUTTON_ID)) return;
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

  // --- Polecenia z okien dodatku (przez bridge.js) ---

  const commands = {
    download: async ({ withTimes }) => ({ status: await download(withTimes) }),
    list: listVideos,
    transcript: async ({ videoId }) => {
      const parts = await askTranscript(videoId);
      return { parts, incomplete: Boolean(parts.incomplete) };
    },
  };
  document.addEventListener("yt-txt-request", async (event) => {
    const { id, command, ...options } = JSON.parse(event.detail);
    let result;
    try {
      result = await commands[command](options);
    } catch (error) {
      result = { error: error.message };
    }
    document.dispatchEvent(new CustomEvent("yt-txt-reply", { detail: JSON.stringify({ id, result }) }));
  });

  // YouTube przebudowuje stronę bez przeładowania, więc przycisk trzeba pilnować.
  setInterval(addButton, 1000);
})();
