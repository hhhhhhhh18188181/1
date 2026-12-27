import { downloadAs, openDownloader } from './lib/util.js';
import { findTitle } from './lib/title.js';

const MAX_ITEMS = 100;
const FILTER = { urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'object', 'other'] };
const MIN_XHR_SIZE = 1_000_000; // mniejsze pliki pobierane skryptem to zwykle fragmenty strumienia

// Service worker może zostać uśpiony, więc stan żyje w storage.session,
// a zmiany idą jedna po drugiej, żeby się nie nadpisywały.
let queue = Promise.resolve();
function update(tabId, change) {
  queue = queue.then(async () => {
    const key = `tab:${tabId}`;
    const items = (await chrome.storage.session.get(key))[key] || [];
    const next = change(items);
    if (!next) return;
    if (next.length) await chrome.storage.session.set({ [key]: next });
    else await chrome.storage.session.remove(key);
    await chrome.action.setBadgeText({ tabId, text: next.length ? String(next.length) : null }); // null: zostaje ogólne „wł.”
  }).catch(() => {}); // karta mogła zostać w międzyczasie zamknięta
}

// Szukanie włącza użytkownik i działa ono najdłużej do zamknięcia przeglądarki (storage.session).
// Przy wyłączonym audio dźwięki są od razu odrzucane i nic po nich nie zostaje w pamięci.
let enabled = false;
let audioEnabled = false;
const settingsReady = Promise.all([
  chrome.storage.session.get('enabled'), chrome.storage.local.get('audio'),
]).then(([session, local]) => {
  enabled = !!session.enabled;
  audioEnabled = !!local.audio;
  if (!enabled) stopListening();
});

async function filterStored(keep) {
  for (const key of Object.keys(await chrome.storage.session.get(null))) {
    if (key.startsWith('tab:')) update(Number(key.slice(4)), (items) => items.filter(keep));
  }
  await queue;
}

async function setEnabled(value) {
  await settingsReady;
  enabled = value;
  await chrome.storage.session.set({ enabled });
  await chrome.action.setBadgeText({ text: enabled ? 'wł.' : '' });
  if (enabled) return listen();
  stopListening();
  sent.clear();
  await filterStored(() => false);
}

async function setAudio(value) {
  await settingsReady;
  audioEnabled = value;
  await chrome.storage.local.set({ audio: value });
  if (!value) await filterStored((i) => !i.audio);
}

// Gdy lista jest pełna, najpierw wypada audio, żeby odgłosy z gry nie wypchnęły filmów.
function addItem(items, item) {
  const next = [...items, item];
  if (next.length > MAX_ITEMS) next.splice(Math.max(0, next.findIndex((i) => i.audio)), 1);
  return next;
}

chrome.action.setBadgeBackgroundColor({ color: '#1f6feb' });

const sent = new Map();
function onSendHeaders(d) {
  if (d.tabId < 0) return;
  const header = (n) => d.requestHeaders.find((h) => h.name.toLowerCase() === n)?.value;
  sent.set(d.requestId, { referer: header('referer'), origin: header('origin') });
  if (sent.size > 2000) sent.delete(sent.keys().next().value);
}

const forget = (d) => { sent.delete(d.requestId); };

// Facebook i Instagram wysyłają obraz i dźwięk jako osobne pliki, pobierane kawałkami przez
// parametry bytestart i byteend. Opis pliku jest w parametrze efg.
function facebookTrack(address) {
  const url = new URL(address);
  if (!/\.(fbcdn\.net|cdninstagram\.com)$/.test(url.hostname) || !url.searchParams.has('bytestart')) return null;
  try {
    const info = JSON.parse(atob(url.searchParams.get('efg').replace(/-/g, '+').replace(/_/g, '/')));
    const group = String(info.xpv_asset_id || info.video_id || '');
    if (!group) return null;
    const id = url.pathname;
    url.searchParams.delete('bytestart');
    url.searchParams.delete('byteend');
    return {
      group,
      videoId: String(info.video_id || ''),
      duration: info.duration_s || 0,
      track: { id, url: url.href, audio: /audio/.test(info.vencode_tag || ''), bandwidth: info.bitrate || 0 },
    };
  } catch {
    return null;
  }
}

function addFacebookTrack(items, { group, videoId, duration, track }, request) {
  const index = items.findIndex((i) => i.kind === 'facebook' && i.group === group);
  if (index < 0) return addItem(items, { kind: 'facebook', group, videoId, duration, url: track.url, tracks: [track], ...request });
  const item = items[index];
  if (item.tracks.some((t) => t.id === track.id)) return null;
  return items.with(index, { ...item, tracks: [...item.tracks, track] });
}

function classify(url, contentType, requestType, size) {
  const { pathname, hostname } = new URL(url);
  if (hostname.endsWith('.googlevideo.com')) return null; // YouTube: nieobsługiwane
  if (hostname.endsWith('.vimeocdn.com')) {
    if (/\/(playlist|master)\.json$/.test(pathname)) return { kind: 'vimeo' };
    if (requestType !== 'media' && !/mpegurl|dash\+xml/.test(contentType)) return null; // fragmenty strumienia
  }
  if (/tiktokcdn/.test(hostname) && pathname.includes('/webapp-desktop/')) return null; // klip techniczny strony
  const ext = /\.([a-z0-9]{2,5})$/i.exec(pathname)?.[1].toLowerCase() || '';
  if (/mpegurl/.test(contentType) || ext === 'm3u8') return { kind: 'hls' };
  if (/dash\+xml/.test(contentType) || ext === 'mpd') return { kind: 'dash' };
  if (/mp2t|iso\.segment/.test(contentType) || /^(ts|m4s|m4f|cmfv|cmfa)$/.test(ext)) return null;

  const fromType = /^(?:video|audio)\/(mp4|webm|ogg|quicktime|x-matroska|x-flv|x-m4v|mpeg|mp3|x-m4a|aac|wav)/.exec(contentType)?.[1];
  const known = /^(mp4|webm|ogv|ogg|mov|mkv|flv|m4v|mp3|m4a|aac|wav)$/.test(ext);
  if (!fromType && !(known && /octet-stream|^$/.test(contentType))) return null;
  // TikTok pobiera skryptem całe filmy, także krótkie.
  const sound = /^audio\/(mpeg|mp3|ogg|wav)/.test(contentType); // to nie są formaty fragmentów
  const wholeFiles = hostname.endsWith('.tiktok.com');
  if (requestType !== 'media' && !wholeFiles && !sound && size < MIN_XHR_SIZE) return null;
  const audio = contentType.startsWith('audio/') || (!contentType.startsWith('video/') && /^(mp3|m4a|aac|wav)$/.test(ext));
  const byType = {
    quicktime: 'mov', 'x-matroska': 'mkv', 'x-flv': 'flv', 'x-m4v': 'm4v', 'x-m4a': 'm4a', mpeg: 'mp3', ogg: 'ogg',
  };
  let extension = known ? ext : byType[fromType] || fromType;
  if (contentType.startsWith('video/mpeg')) extension = 'mpg';
  else if (!known && contentType.startsWith('audio/mp4')) extension = 'm4a';
  return { kind: 'file', ext: extension, audio };
}

// Tytuł zapamiętujemy przy wykryciu filmu: na stronach z wieloma lekcjami lub wpisami
// zmienia się on po przejściu dalej. Chwila zwłoki daje stronie czas na jego ustawienie.
function rememberTitle(tabId, url) {
  setTimeout(async () => {
    const key = `tab:${tabId}`;
    const item = (await chrome.storage.session.get(key))[key]?.find((i) => i.url === url);
    if (!item || item.page) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    const { title, post } = await findTitle(tabId, item);
    update(tabId, (items) => {
      // Ten sam opis wpisu po raz drugi oznacza film wczytany na zapas, którego jeszcze nie widać.
      const preloaded = post && items.some((i) => i.url !== url && i.post && i.title === title);
      return items.map((i) => (i.url === url ? { ...i, title: preloaded ? '' : title, post, page: tab.url } : i));
    });
  }, 1500);
}

function onHeadersReceived(d) {
  if (d.tabId < 0 || d.statusCode < 200 || d.statusCode >= 300) return;
  if (d.initiator === location.origin) return;
  const request = { frameId: d.frameId, documents: [d.documentId, d.parentDocumentId], ...sent.get(d.requestId) };
  const facebook = facebookTrack(d.url);
  if (facebook) {
    settingsReady.then(() => {
      if (!enabled) return;
      update(d.tabId, (items) => addFacebookTrack(items, facebook, request));
      rememberTitle(d.tabId, facebook.track.url);
    });
    return;
  }
  const header = (n) => d.responseHeaders.find((h) => h.name.toLowerCase() === n)?.value || '';
  const contentType = header('content-type').toLowerCase();
  const size = Number(/\/(\d+)$/.exec(header('content-range'))?.[1] || header('content-length')) || 0;
  const match = classify(d.url, contentType, d.type, size);
  if (!match) return;
  const item = { ...match, url: d.url, size, ...request };
  settingsReady.then(() => {
    if (enabled && (audioEnabled || !item.audio)) remember(d.tabId, item);
  });
}

function remember(tabId, item) {
  update(tabId, (items) => (items.some((i) => i.url === item.url) ? null : addItem(items, item)));
  rememberTitle(tabId, item.url);
}

function onCommitted(d) {
  // Nowa strona mogła już zacząć pobierać wideo, zanim dotarło to zdarzenie.
  if (d.frameId === 0) update(d.tabId, (items) => items.filter((i) => i.documents.includes(d.documentId)));
}
const onRemoved = (tabId) => update(tabId, () => []);

// Nasłuch trzeba założyć od razu przy starcie, bo inaczej zdarzenie, które obudziło
// rozszerzenie, by przepadło. Gdy szukanie jest wyłączone, settingsReady go zaraz zdejmuje,
// a wtedy ruch na stronach w ogóle nie budzi rozszerzenia.
const LISTENERS = [
  [chrome.webRequest.onSendHeaders, onSendHeaders, FILTER, ['requestHeaders', 'extraHeaders']],
  [chrome.webRequest.onHeadersReceived, onHeadersReceived, FILTER, ['responseHeaders']],
  [chrome.webRequest.onCompleted, forget, FILTER],
  [chrome.webRequest.onErrorOccurred, forget, FILTER],
  [chrome.webNavigation.onCommitted, onCommitted],
  [chrome.tabs.onRemoved, onRemoved],
];
function listen() {
  for (const [event, handler, ...options] of LISTENERS) event.addListener(handler, ...options);
}
function stopListening() {
  for (const [event, handler] of LISTENERS) event.removeListener(handler);
}
listen();

// Zwykłe pliki pobiera sama przeglądarka. Gdy serwer odmówi (bo np. wymaga
// nagłówka Referer), przejmuje to strona pobierania rozszerzenia.
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.type === 'clear') {
    update(message.tabId, () => []);
    queue.then(() => reply(true));
    return true;
  }
  if (message.type === 'enabled') {
    setEnabled(message.enabled).then(() => reply(true));
    return true;
  }
  if (message.type === 'audio') {
    setAudio(message.enabled).then(() => reply(true));
    return true;
  }
  if (message.type === 'file') {
    startFile(message.job).then(() => reply(true));
    return true;
  }
});

async function startFile(job) {
  try {
    const id = await downloadAs(job.item.url, job.name, job.item.ext);
    await chrome.storage.session.set({ [`download:${id}`]: job });
    const [state] = await chrome.downloads.search({ id });
    if (state && state.state !== 'in_progress') await finishFile(id, state.state, state.error);
  } catch {
    await openDownloader(job);
  }
}

// O końcu pobierania może poinformować i startFile, i zdarzenie onChanged, a obsłużyć trzeba je raz.
const finished = new Set();
async function finishFile(id, state, error) {
  const key = `download:${id}`;
  const job = (await chrome.storage.session.get(key))[key];
  if (!job || finished.has(id)) return;
  finished.add(id);
  await chrome.storage.session.remove(key);
  if (state === 'interrupted' && /^SERVER_/.test(error || '')) {
    await chrome.downloads.erase({ id });
    await openDownloader(job);
  }
}

chrome.downloads.onChanged.addListener((d) => {
  if (d.state && d.state.current !== 'in_progress') finishFile(d.id, d.state.current, d.error?.current);
});
