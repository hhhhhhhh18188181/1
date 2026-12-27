// Pobieranie zbiorcze. Pracuje przez jedną kartę YouTube w tle, film po filmie, z przerwami.
const $ = (id) => document.getElementById(id);
const PAUSE = 1200; // ms między filmami, żeby YouTube nie uznał tego za atak
const RETRY = [5000, 20000]; // ms przed kolejną próbą po błędzie
const GIVE_UP_AFTER = 3; // tyle błędów z rzędu oznacza, że YouTube nas wstrzymał

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => ($("status").textContent = text);

let workerTab = null;
let source = null; // { kind, title, url }
let items = []; // { id, title, box, state, done }
let running = false;
let stopping = false;

function sourceUrl(link) {
  if (link.startsWith("@")) link = `www.youtube.com/${link}`;
  let url;
  try {
    url = new URL(/^https?:/.test(link) ? link : `https://${link}`);
  } catch {
    return null;
  }
  if (!/^((www|m|music)\.)?(youtube\.com|youtu\.be)$/.test(url.hostname)) return null;
  const list = url.searchParams.get("list");
  if (list) return `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}`;
  const channel = url.pathname.match(/^\/(@[^/]+|(?:channel|c|user)\/[^/]+)/);
  return channel ? `https://www.youtube.com/${channel[1]}` : null;
}

async function openWorker(url) {
  await closeWorker();
  const tab = await chrome.tabs.create({ url, active: false });
  workerTab = tab.id;
  await chrome.tabs.update(tab.id, { muted: true, autoDiscardable: false });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const { status } = await chrome.tabs.get(tab.id);
    if (status === "complete") return;
  }
}

async function closeWorker() {
  const id = workerTab;
  workerTab = null;
  if (id !== null) await chrome.tabs.remove(id).catch(() => {});
}

async function askTab(message) {
  if (workerTab === null) await openWorker(source.url);
  let answer;
  try {
    answer = await chrome.tabs.sendMessage(workerTab, message);
  } catch {
    workerTab = null; // karta zamknięta lub przekierowana, następna próba otworzy nową
    throw new Error("Karta YouTube nie odpowiada");
  }
  if (!answer) throw new Error("Karta YouTube nie odpowiada");
  if (answer.error) throw new Error(answer.error);
  return answer;
}

// --- Lista filmów ---

$("find").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running) return;
  const url = sourceUrl($("link").value.trim());
  if (!url) return say("To nie jest link do playlisty ani kanału YouTube.");
  $("find").querySelector("button").disabled = true;
  $("result").hidden = true;
  say("Szukam filmów…");
  try {
    source = { url };
    await openWorker(url);
    const found = await askTab({ command: "list", shorts: $("shorts").checked });
    source = { url, kind: found.kind, title: found.title };
    showList(found.videos);
  } catch (error) {
    say(`Nie udało się: ${error.message}. Prywatne playlisty i miksy mogą nie działać.`);
  }
  await closeWorker();
  $("find").querySelector("button").disabled = false;
});

function showList(videos) {
  items = videos.map(({ id, title }) => {
    const row = document.createElement("li");
    const label = document.createElement("label");
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
    const name = Object.assign(document.createElement("span"), { className: "title", textContent: title || id });
    const state = Object.assign(document.createElement("span"), { className: "state" });
    label.append(box, name, state);
    row.append(label);
    box.addEventListener("change", refresh);
    return { id, title: title || id, row, box, state, done: false };
  });
  $("list").replaceChildren(...items.map((item) => item.row));
  $("result").hidden = !items.length;
  $("progress").value = 0;
  say(items.length ? `${source.kind} „${source.title}”: ${items.length} filmów` : "Nie ma tu żadnych filmów.");
  refresh();
}

const waiting = () => items.filter((item) => item.box.checked && !item.done);

function refresh() {
  const count = waiting().length;
  $("start").textContent = `Pobierz (${count})`;
  $("start").disabled = running || !count;
  $("stop").disabled = !running;
  $("toggle").disabled = $("times").disabled = running;
  $("toggle").textContent = items.some((item) => item.box.checked) ? "Odznacz wszystkie" : "Zaznacz wszystkie";
  for (const item of items) item.box.disabled = running;
}

$("toggle").addEventListener("click", () => {
  const checked = !items.some((item) => item.box.checked);
  for (const item of items) item.box.checked = checked;
  refresh();
});

$("stop").addEventListener("click", () => {
  stopping = true;
  say("Zatrzymuję…");
});

// --- Pobieranie ---

function mark(item, text, bad = false) {
  item.state.textContent = text;
  item.state.classList.toggle("bad", bad);
}

async function fetchTranscript(item) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await askTab({ command: "transcript", videoId: item.id });
    } catch (error) {
      if (attempt >= RETRY.length || stopping) throw error;
      mark(item, "ponawiam…");
      await sleep(RETRY[attempt]);
    }
  }
}

// Plik nazywa się jak film. Id dochodzi tylko wtedy, gdy dwa filmy na liście mają ten sam tytuł.
function fileName(item) {
  const name = transcriptText.name(item.title);
  const same = (other) => other !== item && transcriptText.name(other.title).toLowerCase() === name.toLowerCase();
  return `${name}${items.some(same) ? ` (${item.id})` : ""}.txt`;
}

async function saveFile(item, parts) {
  const header = [item.title, `${source.kind}: ${source.title}`, `https://www.youtube.com/watch?v=${item.id}`];
  const text = transcriptText.file(header, parts, $("times").checked);
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const folder = `Transkrypcje/${transcriptText.name(source.title, 60)}`;
  const id = await chrome.downloads.download({
    url,
    filename: `${folder}/${fileName(item)}`,
    conflictAction: "overwrite",
    saveAs: false,
  });
  for (let i = 0; i < 100; i++) {
    const [file] = await chrome.downloads.search({ id });
    if (file?.state === "complete") return URL.revokeObjectURL(url);
    if (file?.state === "interrupted") throw new Error("Chrome nie zapisał pliku");
    await sleep(100);
  }
  throw new Error("Chrome nie zapisał pliku");
}

$("start").addEventListener("click", async () => {
  const queue = waiting();
  running = true;
  stopping = false;
  refresh();
  $("progress").max = queue.length;
  $("progress").value = 0;
  let saved = 0, empty = 0, failed = 0, inRow = 0, position = 0;

  for (const item of queue) {
    if (stopping || inRow >= GIVE_UP_AFTER) break;
    say(`Pobieram ${++position} z ${queue.length}…`);
    mark(item, "pobieram…");
    try {
      const { parts, incomplete } = await fetchTranscript(item);
      inRow = 0;
      if (parts.length) {
        await saveFile(item, parts);
        mark(item, incomplete ? "może być niepełna" : "✓", incomplete);
        saved++;
      } else {
        mark(item, "brak transkrypcji");
        empty++;
      }
      item.done = true;
    } catch (error) {
      mark(item, error.message, true);
      failed++;
      inRow++;
    }
    $("progress").value = position;
    await sleep(PAUSE);
  }

  running = false;
  await closeWorker();
  refresh();
  const summary = `Zapisano: ${saved}, bez transkrypcji: ${empty}, błędy: ${failed}.`;
  const folder = saved ? ` Pliki są w folderze Pobrane/Transkrypcje/${transcriptText.name(source.title, 60)}.` : "";
  if (inRow >= GIVE_UP_AFTER) say(`YouTube przestał odpowiadać, więc przerwałem. Odczekaj godzinę i kliknij Pobierz, dokończę resztę. ${summary}${folder}`);
  else say(`${stopping ? "Zatrzymano" : "Gotowe"}. ${summary}${folder}`);
});

window.addEventListener("beforeunload", (event) => {
  if (running) event.preventDefault();
});
window.addEventListener("pagehide", () => void closeWorker());

if (location.hash.length > 1) {
  $("link").value = decodeURIComponent(location.hash.slice(1));
  $("find").requestSubmit();
}
