import { loadResults } from './lib/items.js';
import { findLessons, wakePlayers } from './lib/lessons.js';
import { cleanTitle } from './lib/title.js';
import { sanitizeName, storeJob } from './lib/util.js';

const RULE_BASE = 1_900_000_000;
const FIND_TIMEOUT = 40_000;
const SETTLE = 4; // tyle sekund bez nowych filmów oznacza, że lekcja pokazała już wszystko
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const self = await chrome.tabs.getCurrent();

let entries = []; // { title, url } dla lekcji albo { title, job } dla gotowego zadania
let running = false;
let stopped = false;
let windowId = null; // małe okno, w którym otwierają się kolejne lekcje
let lessonTab = null;
let switchOff = false; // szukanie było wyłączone, więc po wszystkim trzeba je wyłączyć

function show(list) {
  entries = list.map((entry) => {
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true, onchange: refreshButtons });
    const label = document.createElement('label');
    label.append(box, entry.title);
    const state = Object.assign(document.createElement('div'), { className: 'state dim' });
    const row = document.createElement('li');
    if (entry.url) row.title = entry.url;
    row.append(label, state);
    return { ...entry, box, row, state };
  });
  $('list').replaceChildren(...entries.map((e) => e.row));
  refreshButtons();
}

function refreshButtons() {
  const count = entries.filter((e) => e.box.checked).length;
  $('toggle').checked = count > 0 && count === entries.length;
  $('toggle').indeterminate = count > 0 && count < entries.length;
  $('start').textContent = `Pobierz zaznaczone (${count})`;
  $('start').disabled = !count;
  $('start').hidden = running || !entries.length;
  $('stop').hidden = !running;
  for (const input of [...entries.map((e) => e.box), $('toggle'), $('numbers'), $('refresh')]) input.disabled = running;
}

function mark(entry, text, bad) {
  entry.state.textContent = text;
  entry.state.className = bad ? 'state bad' : 'state dim';
}

const checkStopped = () => { if (stopped) throw new Error('Zatrzymane.'); };

// Każda lekcja dostaje nową kartę, więc nie zmieszają się w niej filmy z poprzedniej.
async function openLesson(url) {
  const previous = lessonTab;
  if (windowId === null) {
    const created = await chrome.windows.create({ url, width: 900, height: 700 });
    windowId = created.id;
    lessonTab = created.tabs[0].id;
  } else {
    lessonTab = (await chrome.tabs.create({ windowId, url })).id;
    await chrome.tabs.remove(previous).catch(() => {});
  }
  await chrome.tabs.update(lessonTab, { muted: true, autoDiscardable: false });
}

async function findVideos(url) {
  await openLesson(url);
  const key = `tab:${lessonTab}`;
  const deadline = Date.now() + FIND_TIMEOUT;
  let count = 0;
  let quiet = 0;
  for (let tick = 1; Date.now() < deadline && quiet < SETTLE; tick++) {
    await sleep(1000);
    checkStopped();
    const items = ((await chrome.storage.session.get(key))[key] || []).filter((i) => !i.audio);
    quiet = items.length && items.length === count ? quiet + 1 : 0;
    count = items.length;
    if (!count && tick % 3 === 0) await Promise.race([wakePlayers(lessonTab), sleep(2000)]);
  }
  const tab = await chrome.tabs.get(lessonTab);
  const results = (await loadResults(tab, RULE_BASE)).filter((r) => !r.item.audio);
  if (!results.length) throw new Error('Nie znaleziono wideo na tej stronie.');
  return { results, pageTitle: cleanTitle(tab.title) };
}

async function lessonJobs(entry) {
  const { results, pageTitle } = await findVideos(entry.url);
  const good = results.filter((r) => r.info);
  if (!good.length) throw new Error(results[0].error);
  return good.map(({ item, info, title }) => {
    const [option] = info.options;
    // Wiele kursów ma na każdej lekcji ten sam tytuł strony, więc lepsza jest nazwa z listy.
    const own = title && title !== pageTitle && !title.startsWith('Wideo z ') ? title : entry.title;
    return { item, choice: { ...option?.choice, ...info.audio(option)[0]?.choice }, name: own };
  });
}

// Samo pobieranie robi zwykła strona pobierania, osadzona tu w ramce.
async function download(job) {
  const id = await storeJob(job);
  const frame = document.createElement('iframe');
  frame.title = 'Postęp pobierania';
  const result = await new Promise((resolve) => {
    const listener = (e) => {
      if (e.origin !== location.origin || e.data.job !== id) return;
      window.removeEventListener('message', listener);
      resolve(e.data);
    };
    window.addEventListener('message', listener);
    frame.src = `downloader.html?job=${id}`;
    $('frame').replaceChildren(frame);
  });
  frame.remove();
  await chrome.storage.session.remove(`job:${id}`);
  if (!result.ok) throw new Error(result.text);
  return result.note;
}

async function processEntry(entry, prefix) {
  entry.row.classList.add('active');
  entry.row.scrollIntoView({ block: 'nearest' });
  try {
    let jobs = [entry.job];
    if (entry.url) {
      mark(entry, 'Otwieram lekcję i szukam wideo…');
      jobs = await lessonJobs(entry);
    }
    const notes = [];
    for (const [i, job] of jobs.entries()) {
      checkStopped();
      mark(entry, jobs.length > 1 ? `Pobieram film ${i + 1} z ${jobs.length}…` : 'Pobieram…');
      const note = await download({ ...job, name: sanitizeName(prefix + job.name) });
      if (note) notes.push(note);
    }
    mark(entry, ['Gotowe.', ...notes].join(' '));
    entry.box.checked = false; // zostają zaznaczone tylko te do powtórzenia
    return !notes.length;
  } catch (e) {
    console.error(e);
    mark(entry, stopped ? 'Zatrzymane.' : e.message, true);
    return false;
  } finally {
    entry.row.classList.remove('active');
  }
}

async function cleanUp() {
  if (windowId !== null) chrome.windows.remove(windowId).catch(() => {});
  windowId = null;
  lessonTab = null;
  if (switchOff) await chrome.runtime.sendMessage({ type: 'enabled', enabled: false });
  switchOff = false;
}

async function run() {
  const queue = entries.filter((e) => e.box.checked);
  running = true;
  stopped = false;
  refreshButtons();
  let good = 0;
  try {
    if (queue.some((e) => e.url) && !(await chrome.storage.session.get('enabled')).enabled) {
      switchOff = true;
      await chrome.runtime.sendMessage({ type: 'enabled', enabled: true });
    }
    for (const [i, entry] of queue.entries()) {
      if (stopped) break;
      document.title = `${i + 1}/${queue.length} Pobieranie filmów`;
      $('summary').textContent = `Pozycja ${i + 1} z ${queue.length}`;
      const number = String(entries.indexOf(entry) + 1).padStart(String(entries.length).length, '0');
      if (await processEntry(entry, $('numbers').checked ? `${number} - ` : '')) good++;
    }
  } finally {
    await cleanUp();
    running = false;
    refreshButtons();
  }
  if (good === queue.length) {
    if (params.has('list')) await chrome.storage.session.remove(`list:${params.get('list')}`);
    document.title = 'Gotowe';
    $('summary').textContent = 'Gotowe. Pliki są w folderze pobranych, ta karta zaraz się zamknie.';
    setTimeout(() => chrome.tabs.remove(self.id), 2000);
  } else {
    document.title = 'Zakończone z błędami';
    $('summary').textContent = `Pobrano ${good} z ${queue.length}. Zaznaczone pozycje możesz spróbować pobrać jeszcze raz.`;
  }
}

// Blokada chroni kartę w tle przed uśpieniem przez Chrome.
const start = () => navigator.locks.request(`batch-${self.id}`, run);

async function loadLessons() {
  try {
    const lessons = await findLessons(Number(params.get('tab')));
    show(lessons);
    $('intro').textContent = lessons.length > 1
      ? 'Zaznacz lekcje do pobrania. Otworzą się po kolei w małym, wyciszonym oknie. Nie minimalizuj go i nie zasłaniaj, bo Chrome może wtedy wstrzymać odtwarzacz.'
      : 'Nie widzę na tej stronie odnośników do innych lekcji. Rozwiń sekcje kursu na stronie i wczytaj listę ponownie.';
  } catch (e) {
    console.error(e);
    $('intro').textContent = 'Nie udało się odczytać strony kursu. Sprawdź, czy jej karta jest nadal otwarta, i wczytaj listę ponownie.';
  }
  $('options').hidden = false;
}

$('start').onclick = start;
$('refresh').onclick = loadLessons;
$('toggle').onchange = () => {
  for (const e of entries) e.box.checked = $('toggle').checked;
  refreshButtons();
};
$('stop').onclick = () => {
  stopped = true;
  $('stop').hidden = true;
  $('frame').querySelector('iframe')?.contentDocument.getElementById('cancel')?.click();
};
// Chrome pyta o zamknięcie tylko wtedy, gdy ktoś kliknął coś na stronie, a inaczej zapisuje błąd.
window.addEventListener('beforeunload', (e) => { if (running && navigator.userActivation.hasBeenActive) e.preventDefault(); });
window.addEventListener('pagehide', () => { if (running) cleanUp(); });

if (params.has('list')) {
  const key = `list:${params.get('list')}`;
  const jobs = (await chrome.storage.session.get(key))[key];
  if (jobs) {
    $('intro').textContent = 'Nie zamykaj tej karty do końca pobierania. Możesz w tym czasie korzystać z innych kart.';
    show(jobs.map((job) => ({ title: job.name, job })));
    start();
  } else {
    $('intro').textContent = 'Ta lista już nie istnieje. Zacznij pobieranie jeszcze raz ze strony z wideo.';
  }
} else {
  loadLessons();
}
