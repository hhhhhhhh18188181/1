import { parseHls } from './lib/hls.js';
import { parseDash } from './lib/dash.js';
import { parseVimeo } from './lib/vimeo.js';
import { formatBytes, formatDuration, openDownloader, refererRule, sanitizeName } from './lib/util.js';

const RULE_BASE = 2_000_000_000;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const key = `tab:${tab.id}`;
$('name').value = sanitizeName(tab.title);

$('clear').onclick = async () => {
  await chrome.runtime.sendMessage({ type: 'clear', tabId: tab.id });
  render([]);
};

function qualityLabel(v) {
  if (v.audioOnly) return 'Tylko dźwięk';
  const parts = [v.height ? `${v.height}p${v.fps > 30 ? v.fps : ''}` : 'Wideo'];
  if (v.bandwidth) parts.push(`${(v.bandwidth / 1e6).toFixed(1).replace('.', ',')} Mb/s`);
  return parts.join(', ');
}

// Czyta manifest i zwraca listę wyborów oraz adresy, które są tylko jego częściami.
async function inspect(item) {
  if (item.kind === 'file') return { options: [], audio: () => [], parts: [] };
  if (item.kind === 'facebook') {
    const best = (audio) => item.tracks.filter((t) => t.audio === audio).sort((a, b) => b.bandwidth - a.bandwidth);
    const [audio] = best(true);
    return {
      options: best(false).map((t) => ({
        label: `${qualityLabel(t)}${audio ? '' : ' (bez dźwięku)'}`,
        choice: { videoUrl: t.url, audioUrl: audio?.url },
      })),
      audio: () => [],
      parts: [],
    };
  }
  const response = await fetch(item.url, { credentials: 'include', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Serwer odpowiedział błędem ${response.status}.`);
  const text = await response.text();

  if (item.kind !== 'hls') {
    const mpd = (item.kind === 'vimeo' ? parseVimeo : parseDash)(text, response.url);
    if (mpd.drm) throw new Error(mpd.drm);
    if (mpd.live) throw new Error('Transmisje na żywo w formacie DASH nie są obsługiwane.');
    const audio = mpd.audio.map((a, i) => ({ label: `${a.language || 'dźwięk'}, ${Math.round(a.bandwidth / 1000)} kb/s`, choice: { audio: i } }));
    return {
      options: mpd.video.map((v, i) => ({ label: qualityLabel(v), choice: { video: i } })),
      audio: () => audio,
      parts: [...mpd.video, ...mpd.audio].flatMap((t) => t.segments.map((s) => s.url)),
    };
  }

  const hls = parseHls(text, response.url);
  if (hls.drm) throw new Error(hls.drm);
  if (hls.type === 'media') {
    return {
      options: [{ label: hls.endList ? 'Wideo' : 'Transmisja na żywo', choice: { videoUrl: response.url } }],
      audio: () => [],
      parts: hls.segments.map((s) => s.url),
    };
  }
  const variants = [...hls.variants].sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return {
    options: variants.map((v) => ({ label: qualityLabel(v), choice: { videoUrl: v.url }, group: v.audioGroup })),
    audio: (option) => [...(hls.audio[option?.group] || [])]
      .sort((a, b) => b.isDefault - a.isDefault)
      .map((a) => ({ label: a.name, choice: { audioUrl: a.url } })),
    parts: [...variants.map((v) => v.url), ...Object.values(hls.audio).flat().map((a) => a.url)],
  };
}

function card({ item, info, error }) {
  const kind = { hls: 'Strumień HLS', dash: 'Strumień DASH', vimeo: 'Vimeo', facebook: `Facebook, ${formatDuration(item.duration)}`, file: `Plik ${item.ext?.toUpperCase()}` }[item.kind];
  const head = [kind, formatBytes(item.kind === 'file' ? item.size : 0)].filter(Boolean).join(', ');
  const node = el('div', { className: 'card' },
    el('strong', { textContent: head }),
    el('div', { className: 'dim url', textContent: item.url, title: item.url }));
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
  button.onclick = async () => {
    button.disabled = true;
    const choice = { ...info.options[quality.value]?.choice, ...audioOptions[audio.value]?.choice };
    const job = { item, choice, name: sanitizeName($('name').value) };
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

function render(results) {
  $('list').replaceChildren(...results.map(card));
  $('nameLabel').hidden = $('clear').hidden = !results.length;
  $('empty').hidden = !!results.length;
  $('empty').textContent = /(^|\.)youtube\.com$/.test(tab.url ? new URL(tab.url).hostname : '')
    ? 'YouTube nie jest obsługiwany.'
    : 'Nie wykryto jeszcze wideo. Włącz odtwarzanie na stronie i otwórz to okno ponownie. Jeśli to nie pomoże, odśwież stronę.';
}

const items = ((await chrome.storage.session.get(key))[key] || []).reverse()
  .filter((i) => i.kind !== 'facebook' || i.tracks.some((t) => !t.audio));
const addRules = items.filter((i) => i.kind !== 'file' && i.kind !== 'facebook').map((i, n) => refererRule(RULE_BASE + n, i)).filter(Boolean);
await chrome.declarativeNetRequest.updateSessionRules({
  removeRuleIds: Array.from({ length: 100 }, (_, n) => RULE_BASE + n),
  addRules,
});
if (items.length) {
  $('empty').textContent = 'Sprawdzam dostępne jakości…';
  $('empty').hidden = false;
}
const results = await Promise.all(items.map(async (item) => {
  try {
    return { item, info: await inspect(item) };
  } catch (e) {
    return { item, error: e.message };
  }
}));
const parts = new Set(results.flatMap((r) => (r.info?.parts || []).filter((p) => p !== r.item.url)));
const order = { hls: 0, dash: 0, vimeo: 0, facebook: 0, file: 1 };
// Facebook wczytuje na zapas kolejne rolki, więc ta z adresu strony idzie na górę.
const isOpen = ({ item }) => !!item.videoId && tab.url.includes(item.videoId);
render(results.filter((r) => !parts.has(r.item.url)).sort((a, b) => isOpen(b) - isOpen(a) || order[a.item.kind] - order[b.item.kind]));
