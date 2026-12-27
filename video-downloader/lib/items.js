import { parseHls } from './hls.js';
import { parseDash } from './dash.js';
import { parseVimeo } from './vimeo.js';
import { cleanTitle, findTitle } from './title.js';
import { refererRule } from './util.js';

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

async function titleOf(tab, item) {
  const { hostname } = new URL(tab.url);
  // Tytuł strony Instagrama dotyczy najwyżej filmu na ekranie, a nie tych wczytanych na zapas.
  if (/(^|\.)instagram\.com$/.test(hostname)) return `Instagram ${item.group || ''}`.trim();
  if (item.post) return item.title || `Kolejny film z ${hostname}`;
  // Dopóki strona się nie zmieniła, aktualny tytuł jest pewniejszy od zapamiętanego.
  const live = !item.page || item.page === tab.url ? (await findTitle(tab.id, item)).title : '';
  if (live || item.title) return live || item.title;
  if (item.kind === 'facebook') return `Facebook ${item.videoId || item.group}`;
  return cleanTitle(tab.title) || `Wideo z ${hostname}`;
}

// To samo wideo na Vimeo bywa wczytywane kilka razy, pod adresami różniącymi się tylko podpisem.
function vimeoId({ item }) {
  const { hostname, pathname } = new URL(item.url);
  return hostname.endsWith('.vimeocdn.com') ? /\/([0-9a-f]{8}-[0-9a-f-]{27})\//.exec(pathname)?.[1] : null;
}

// Materiały wykryte w karcie, z tytułami i jakościami, od najważniejszych. Numery reguł od ruleBase
// muszą być inne dla każdej strony rozszerzenia, żeby nie kasowały sobie nawzajem nagłówków.
export async function loadResults(tab, ruleBase) {
  const key = `tab:${tab.id}`;
  const items = ((await chrome.storage.session.get(key))[key] || []).reverse()
    .filter((i) => i.kind !== 'facebook' || i.tracks.some((t) => !t.audio));
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: Array.from({ length: 100 }, (_, n) => ruleBase + n),
    addRules: items.filter((i) => i.kind !== 'facebook').map((i, n) => refererRule(ruleBase + n, i)).filter(Boolean),
  });
  const results = await Promise.all(items.map(async (item) => {
    const title = await titleOf(tab, item);
    try {
      return { item, title, info: await inspect(item) };
    } catch (e) {
      return { item, title, error: e.message };
    }
  }));
  const parts = new Set(results.flatMap((r) => (r.info?.parts || []).filter((p) => p !== r.item.url)));
  const order = { hls: 0, dash: 0, vimeo: 0, facebook: 0, file: 1 };
  const rank = ({ item }) => (item.audio ? 2 : order[item.kind]);
  // Facebook wczytuje na zapas kolejne rolki, więc ta z adresu strony idzie na górę.
  const isOpen = ({ item }) => !!item.videoId && tab.url.includes(item.videoId);
  const seen = new Set(); // lista idzie od najnowszych, więc zostaje najświeższy link
  const unique = results.filter((r) => {
    const id = !r.error && vimeoId(r);
    if (parts.has(r.item.url) || (id && seen.has(id))) return false;
    if (id) seen.add(id);
    return true;
  });
  return unique.sort((a, b) => isOpen(b) - isOpen(a) || rank(a) - rank(b));
}
