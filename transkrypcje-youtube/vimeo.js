// Przycisk na vimeo.com. Napisy pochodzą z konfiguracji odtwarzacza Vimeo (pliki WebVTT).
(() => {
  const LABEL = "Pobierz transkrypcję";
  let busy = false;

  // vimeo.com/123, vimeo.com/123/abc (niepubliczny), vimeo.com/channels/x/123, vimeo.com/showcase/1/video/123
  function currentVideo() {
    const match = location.pathname.match(/^\/(?:(?:channels|groups|showcase|album|ondemand)\/.*?\/)?(?:videos?\/)?(\d{5,})(?:\/([0-9a-f]{8,}))?\/?$/);
    return match && { id: match[1], hash: match[2] ?? new URLSearchParams(location.search).get("h") };
  }

  async function load(url) {
    const answer = await chrome.runtime.sendMessage({ command: "vimeo-fetch", url });
    if (answer.error) throw new Error(answer.error);
    return answer.text;
  }

  async function playerConfig({ id, hash }) {
    const direct = `https://player.vimeo.com/video/${id}/config${hash ? `?h=${hash}` : ""}`;
    // Adres użyty przez samą stronę zawiera zgodę na odtwarzanie filmów z ograniczeniami.
    const used = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((url) => url.startsWith(`https://player.vimeo.com/video/${id}/config`));
    for (const url of [...used.reverse(), direct]) {
      try {
        // Najpierw jak strona Vimeo (filmy tylko dla vimeo.com), potem przez dodatek.
        const response = await fetch(url).catch(() => null);
        return response?.ok ? await response.json() : JSON.parse(await load(url));
      } catch {}
    }
    throw new Error("Vimeo nie udostępnia danych tego filmu");
  }

  // Najpierw język przeglądarki, potem język filmu, angielski, na końcu domyślny.
  function chooseTrack(tracks, videoLanguage) {
    const speaks = (language) => (track) =>
      language && track.lang?.toLowerCase().split("-")[0] === language.toLowerCase().split("-")[0];
    return (
      tracks.find(speaks(navigator.language)) ??
      tracks.find(speaks(videoLanguage)) ??
      tracks.find(speaks("en")) ??
      tracks.find((track) => track.default) ??
      tracks[0]
    );
  }

  function parseVtt(vtt) {
    const decoder = document.createElement("textarea");
    const parts = [];
    for (const block of vtt.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
      const lines = block.split("\n");
      const timing = lines.findIndex((line) => line.includes("-->"));
      if (timing < 0) continue;
      const [, hours, minutes, seconds] = lines[timing].match(/(?:(\d+):)?(\d+):(\d+)[.,]\d+\s*-->/) ?? [];
      decoder.innerHTML = lines.slice(timing + 1).join(" ").replace(/<[^>]*>/g, "");
      const text = decoder.value.replace(/\s+/g, " ").trim();
      if (!text || seconds === undefined) continue;
      const time = Number(hours) ? `${Number(hours)}:${minutes}:${seconds}` : `${Number(minutes)}:${seconds}`;
      parts.push({ time, text });
    }
    return parts;
  }

  async function download(withTimes) {
    const video = currentVideo();
    if (!video) return "Otwórz najpierw film";
    if (busy) return "Już pobieram…";
    busy = true;
    button.textContent = "Pobieram…";
    let status;
    try {
      const config = await playerConfig(video);
      const tracks = config.request?.text_tracks ?? [];
      if (!tracks.length) throw new Error("Ten film nie ma transkrypcji");
      const track = chooseTrack(tracks, config.video?.lang);
      const parts = parseVtt(await load(new URL(track.url, "https://player.vimeo.com").href));
      if (!parts.length) throw new Error("Transkrypcja jest pusta");
      const title = config.video?.title || document.title.replace(/ on Vimeo$/, "");
      const link = `https://vimeo.com/${video.id}${video.hash ? `/${video.hash}` : ""}`;
      transcriptText.save(title, transcriptText.file([title, config.video?.owner?.name, link], parts, withTimes));
      status = `Pobrano ✓ (${track.label ?? track.lang})`;
    } catch (error) {
      status = error.message;
    } finally {
      busy = false;
    }
    button.textContent = status;
    setTimeout(() => busy || (button.textContent = LABEL), 3500);
    return status;
  }

  const button = document.createElement("button");
  button.id = "yt-txt-button";
  button.type = "button";
  button.textContent = LABEL;
  button.title = "Pobierz transkrypcję jako .txt (z klawiszem Shift: ze znacznikami czasu)";
  button.style.cssText =
    "position:fixed;right:20px;bottom:20px;z-index:2147483647;height:40px;padding:0 18px;border:0;border-radius:20px;" +
    "cursor:pointer;font:500 14px/40px Arial,sans-serif;color:#fff;background:#111;box-shadow:0 2px 10px rgba(0,0,0,.35)";
  button.addEventListener("click", (event) => download(event.shiftKey));

  const refresh = () => (currentVideo() ? button.isConnected || document.body.append(button) : button.remove());
  refresh();
  setInterval(refresh, 1000); // Vimeo zmienia filmy bez przeładowania strony.

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.command !== "download") return;
    download(message.withTimes).then((status) => reply({ status }));
    return true;
  });
})();
