import { loadResults } from './lib/items.js';
import { cleanTitle } from './lib/title.js';
import { findOnScreen, hasPreview, preview } from './lib/screen.js';
import { formatBytes, formatDuration, openDownloader, sanitizeName } from './lib/util.js';

const OFF_TEXT = 'Szukanie jest wyłączone. Włącz je, gdy chcesz coś pobrać.';
const RULE_BASE = 2_000_000_000;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const key = `tab:${tab.id}`;

const { enabled } = await chrome.storage.session.get('enabled');
$('enabled').checked = !!enabled;
$('audioRow').hidden = !enabled;
$('enabled').onchange = async () => {
  const on = $('enabled').checked;
  await chrome.runtime.sendMessage({ type: 'enabled', enabled: on });
  // Po wyłączeniu lista zostaje do zamknięcia okienka, żeby dało się jeszcze coś z niej pobrać.
  $('audioRow').hidden = !on;
  $('hint').hidden = !on;
  $('empty').hidden = on || !!$('list').children.length;
  $('empty').textContent = OFF_TEXT;
};

$('audio').checked = !!(await chrome.storage.local.get('audio')).audio;
$('audio').onchange = async () => {
  await chrome.runtime.sendMessage({ type: 'audio', enabled: $('audio').checked });
  if ($('audio').checked) $('hint').hidden = false;
  else location.reload();
};
$('reload').onclick = async () => {
  await chrome.tabs.reload(tab.id);
  window.close();
};

$('clear').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: tab.id });
  render([]);
};

// Pobieranie kilku pozycji naraz: zaznaczonych, a gdy nic nie zaznaczono, wszystkich.
let picks = [];
const chosen = () => (picks.some((p) => p.pick.checked) ? picks.filter((p) => p.pick.checked) : picks);
function updateAll() {
  for (const { pick } of picks) pick.hidden = picks.length < 2;
  $('all').hidden = picks.length < 2;
  $('all').textContent = `Pobierz ${picks.some((p) => p.pick.checked) ? 'zaznaczone' : 'wszystkie'} (${chosen().length})`;
}
$('all').onclick = async () => {
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ [`list:${id}`]: chosen().map((p) => p.makeJob()) });
  await chrome.tabs.create({ url: `batch.html?list=${id}` });
  window.close();
};

function card({ item, info, error, title }) {
  const kind = { hls: 'Strumień HLS', dash: 'Strumień DASH', vimeo: 'Vimeo', facebook: `${/instagram/.test(item.url) ? 'Instagram' : 'Facebook'}, ${formatDuration(item.duration)}`, file: `Plik ${item.ext?.toUpperCase()}` }[item.kind];
  const head = [kind, formatBytes(item.kind === 'file' ? item.size : 0)].filter(Boolean).join(', ');
  const name = el('input', { className: 'name', value: sanitizeName(title), title, ariaLabel: 'Tytuł filmu i nazwa pliku' });
  const node = el('div', { className: 'card' },
    el('div', { className: 'head' }, name),
    el('div', { className: 'dim url', textContent: `${head}, ${new URL(item.url).hostname}`, title: item.url }));
  if (error) {
    node.append(el('div', { className: 'bad', textContent: error }));
    return node;
  }

  const row = el('div', { className: 'row' });
  const quality = el('select', { ariaLabel: 'Jakość' });
  const audio = el('select', { ariaLabel: 'Ścieżka dźwiękowa' });
  let audioOptions = [];
  const fillAudio = () => {
    audioOptions = info.audio(info.options[quality.value]);
    audio.replaceChildren(...audioOptions.map((a, i) => el('option', { value: i, textContent: a.label })));
    audio.hidden = audioOptions.length < 2;
  };
  quality.append(...info.options.map((o, i) => el('option', { value: i, textContent: o.label })));
  quality.onchange = fillAudio;
  if (info.options.length) row.append(quality);
  fillAudio();
  row.append(audio);

  const button = el('button', { className: 'primary', textContent: 'Pobierz' });
  const makeJob = () => ({
    item,
    choice: { ...info.options[quality.value]?.choice, ...audioOptions[audio.value]?.choice },
    name: sanitizeName(name.value),
  });
  const pick = el('input', { type: 'checkbox', ariaLabel: 'Zaznacz do pobrania', onchange: updateAll });
  name.before(pick);
  picks.push({ pick, makeJob });
  button.onclick = async () => {
    button.disabled = true;
    const job = makeJob();
    if (item.kind === 'file') {
      await chrome.runtime.sendMessage({ type: 'file', job });
      button.textContent = 'Pobieranie…';
    } else {
      await openDownloader(job);
      window.close();
    }
  };
  row.append(button);
  node.append(row);
  return node;
}

function addPreviews(list, results) {
  for (const [i, { item }] of results.entries()) {
    const node = list.children[i];
    if (hasPreview(item) && !node.querySelector('.preview')) node.prepend(preview(item));
  }
}

function render(results, onScreen = []) {
  const main = onScreen.length ? onScreen : results;
  const others = results.filter((r) => !main.includes(r));
  picks = [];
  $('list').replaceChildren(...main.map(card));
  $('others').hidden = !others.length;
  $('others').open = false;
  $('othersTitle').textContent = `Inne wykryte filmy (${others.length})`;
  $('otherList').replaceChildren(...others.map(card));
  // Miniatury są potrzebne tylko przy wyborze z kilku pozycji, a w zwiniętej liście dopiero po rozwinięciu.
  if (main.length > 1) addPreviews($('list'), main);
  $('others').ontoggle = () => $('others').open && addPreviews($('otherList'), others);
  if (others.length) $('others').append($('all'));
  else $('list').after($('all'));
  updateAll();
  $('clear').hidden = !results.length;
  $('empty').hidden = !!results.length;
  $('empty').textContent = /(^|\.)youtube\.com$/.test(tab.url ? new URL(tab.url).hostname : '')
    ? 'YouTube nie jest obsługiwany.'
    : !$('enabled').checked ? OFF_TEXT
    : 'Nie wykryto jeszcze wideo. Włącz odtwarzanie na stronie i otwórz to okno ponownie. Jeśli to nie pomoże, odśwież stronę.';
}

$('many').hidden = !/^https?:/.test(tab.url || '');
$('many').onclick = async () => {
  await chrome.tabs.create({ url: `batch.html?tab=${tab.id}` });
  window.close();
};

if ((await chrome.storage.session.get(key))[key]) {
  $('empty').textContent = 'Sprawdzam dostępne jakości…';
  $('empty').hidden = false;
}
const results = await loadResults(tab, RULE_BASE);
const { matched, caption } = results.length > 1 || /instagram/.test(tab.url) ? await findOnScreen(tab, results) : { matched: [] };
for (const r of matched) {
  if (/^(Facebook|Instagram)( \d+)?$/.test(r.title)) r.title = cleanTitle(caption) || cleanTitle(tab.title) || r.title;
}
render(results, matched);
