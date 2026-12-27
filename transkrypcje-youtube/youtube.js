// Wczytywane na stronę YouTube po kliknięciu. Pyta YouTube o transkrypcję tak, jak robi to panel „Transkrypcja".
// Gdy to zawiedzie, otwiera ten panel i odczytuje odpowiedź, którą dostała strona.
(() => {
  const text = window.transcriptText; // z text.js
  const OPEN_BUTTON = "ytd-watch-flexy ytd-video-description-transcript-section-renderer button";
  const OPEN_PANEL =
    'ytd-engagement-panel-section-list-renderer[target-id*="transcript"][visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';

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

  // --- Zapytania do YouTube ---

  async function ask(endpoint, body) {
    const context = await waitFor(() => window.ytcfg?.get?.("INNERTUBE_CONTEXT"), 10000);
    if (!context) throw new Error("Strona YouTube się nie wczytała");
    const response = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context, ...body }),
    });
    if (!response.ok) throw Object.assign(new Error(`YouTube: błąd ${response.status}`), { status: response.status });
    return response.json();
  }

  // track wskazuje napisy: ".pl" to dodane przez autora, "a.pl" automatyczne. Bez niego wybiera YouTube.
  async function askPanel(id, track) {
    const { fromCharCode: byte } = String;
    const video = `\x0a\x0b${id}\x18\x01${track ? `\x32${byte(track.length)}${track}` : ""}`;
    const params = btoa(`\xaa\x09${byte(video.length)}${video}`);
    const data = await ask("get_panel", { panelId: "PAmodern_transcript_view", params });
    return Object.assign(parse(data), { incomplete: isIncomplete(data) });
  }

  // Pusta lista = film nie ma transkrypcji. Wyjątek = YouTube nie odpowiedział.
  async function askTranscript(id, language) {
    const regional = { en: [".en-US", ".en-GB"], es: [".es-419"] }[language] ?? [];
    const tracks = language ? [`.${language}`, ...regional, `a.${language}`] : [null];
    let first;
    for (const track of tracks) {
      const parts = await askPanel(id, track);
      if (!parts.some((part) => part.text)) return [];
      // Gdy film nie ma tych napisów, YouTube bez uprzedzenia oddaje domyślne.
      if (!language || text.isLanguage(parts, language)) return parts;
      first ??= parts;
    }
    return Object.assign(first, { languageMissing: true });
  }

  // Droga zapasowa. Zapytania strony podglądamy tylko przez te kilka sekund.
  async function openPanel(id) {
    const openButton = document.querySelector(OPEN_BUTTON);
    if (!openButton) return null;
    let parts = null;
    const pageFetch = window.fetch;
    window.fetch = function (...args) {
      const result = pageFetch.apply(this, args);
      if (/\/youtubei\/v1\/(get_panel|get_transcript)\b/.test(String(args[0]?.url ?? args[0])))
        result
          .then((response) => response.clone().json())
          .then((data) => {
            const found = parse(data);
            if (!found.some((part) => part.text) || (responseVideoId(data) ?? id) !== id) return;
            found.incomplete = isIncomplete(data);
            parts = found;
          })
          .catch(() => {});
      return result;
    };
    try {
      const wasOpen = Boolean(document.querySelector(OPEN_PANEL));
      openButton.click();
      await waitFor(() => parts, 15000);
      if (!wasOpen) {
        const panel = await waitFor(() => document.querySelector(OPEN_PANEL), 2000);
        panel?.querySelector("#visibility-button button")?.click();
      }
    } finally {
      window.fetch = pageFetch;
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

  // --- Pojedynczy film ---

  async function videoTitle(id) {
    if (location.pathname === "/watch") {
      // Po przejściu na inny film stary tytuł znika dopiero po chwili.
      await waitFor(() => document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") === id, 8000);
      const heading = document.querySelector("ytd-watch-metadata h1")?.textContent.trim();
      if (heading) return heading;
    }
    return document.title.replace(/^\(\d+\) /, "").replace(/ - YouTube$/, "");
  }

  async function download({ withTimes, language }) {
    const id = currentVideoId();
    if (!id) throw new Error("Otwórz najpierw film");
    const title = await videoTitle(id);
    let failure;
    let parts = await askTranscript(id, language).catch((error) => void (failure = error));
    if (!parts?.length) parts = await openPanel(id);
    if (!parts?.length) throw failure ?? new Error("Ten film nie ma transkrypcji");
    if (currentVideoId() !== id) throw new Error("Zmieniono film, kliknij ponownie");
    const channel = document.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent.trim();
    const link = `https://www.youtube.com/watch?v=${id}`;
    text.save(title, text.file([title, channel, link], parts, withTimes));
    if (parts.incomplete) return { status: "Pobrano, ale tekst może być niepełny" };
    return { status: parts.languageMissing ? "Pobrano ✓ (nie ma wybranego języka)" : "Pobrano ✓" };
  }

  window.transcriptCommands = {
    download,
    list: listVideos,
    async transcript({ videoId, language }) {
      const parts = await askTranscript(videoId, language);
      return { parts: [...parts], incomplete: parts.incomplete, languageMissing: Boolean(parts.languageMissing) };
    },
  };
})();
