const DRM_MESSAGE = 'To wideo jest zabezpieczone DRM. Rozszerzenie nie obsługuje takich materiałów.';

const children = (el, name) => [...el.children].filter((c) => c.localName === name);
const child = (el, name) => children(el, name)[0] || null;

function seconds(iso) {
  const m = /^P(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(iso || '');
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
}

function range(text) {
  if (!text) return null;
  const [start, end] = text.split('-').map(Number);
  return { start, end };
}

function fill(template, vars) {
  return template.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (all, name, width) => {
    if (!name) return '$';
    if (!(name in vars)) return all;
    return String(vars[name]).padStart(Number(width) || 0, '0');
  });
}

// Zwraca ścieżki obrazu i dźwięku. Kolejne okresy (Period) są doklejane do ścieżki,
// która najlepiej odpowiada tej z pierwszego okresu.
export function parseDash(text, manifestUrl) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.documentElement;
  if (mpd.localName !== 'MPD') throw new Error('Serwer nie zwrócił poprawnego manifestu DASH.');

  const base = (el, parent) => {
    const b = child(el, 'BaseURL');
    return b ? new URL(b.textContent.trim(), parent).href : parent;
  };
  const drm = doc.getElementsByTagNameNS('*', 'ContentProtection').length ? DRM_MESSAGE : null;
  const live = mpd.getAttribute('type') === 'dynamic';
  const total = seconds(mpd.getAttribute('mediaPresentationDuration'));
  const mpdBase = base(mpd, manifestUrl);
  const periods = children(mpd, 'Period');

  const parsed = periods.map((period, i) => {
    const start = seconds(period.getAttribute('start'));
    const next = periods[i + 1]?.getAttribute('start');
    const duration = seconds(period.getAttribute('duration')) || (next ? seconds(next) : total) - start;
    const periodBase = base(period, mpdBase);
    const video = [];
    const audio = [];
    for (const set of children(period, 'AdaptationSet')) {
      const setBase = base(set, periodBase);
      for (const rep of children(set, 'Representation')) {
        const attr = (n) => rep.getAttribute(n) ?? set.getAttribute(n);
        const type = `${attr('contentType') || ''} ${attr('mimeType') || ''}`;
        const list = /video/.test(type) ? video : /audio/.test(type) ? audio : null;
        if (!list) continue;
        const [num, den] = (attr('frameRate') || '').split('/').map(Number);
        list.push({
          width: Number(attr('width')) || 0,
          height: Number(attr('height')) || 0,
          fps: Math.round(num / (den || 1)) || 0,
          bandwidth: Number(attr('bandwidth')) || 0,
          language: set.getAttribute('lang') || '',
          codecs: attr('codecs') || '',
          ...(live ? { segments: [] } : media(rep, [rep, set, period], base(rep, setBase), duration)),
        });
      }
    }
    return { video, audio };
  }).filter((p) => p.video.length || p.audio.length);

  const merge = (kind) => (parsed[0]?.[kind] || []).map((first) => {
    const track = { ...first };
    for (const p of parsed.slice(1)) {
      const score = (r) => (r.language === first.language ? 0 : 1e12) + Math.abs(r.height - first.height) * 1e8
        + Math.abs(r.bandwidth - first.bandwidth);
      const match = [...p[kind]].sort((a, b) => score(a) - score(b))[0];
      if (match) track.segments = track.segments.concat(match.segments.map((s, i) => ({ ...s, newPart: i === 0 })));
    }
    // Pojedynczy plik bez podziału na fragmenty pobieramy strumieniowo.
    if (track.segments.length === 1 && track.segments[0].whole) track.file = track.segments[0].url;
    return track;
  }).sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);

  return { live, drm, video: merge('video'), audio: merge('audio') };
}

function media(rep, levels, baseUrl, periodDuration) {
  const abs = (u) => new URL(u, baseUrl).href;
  const templates = levels.map((l) => child(l, 'SegmentTemplate')).filter(Boolean);
  if (templates.length) return { segments: fromTemplate(rep, templates, abs, periodDuration) };

  const list = levels.map((l) => child(l, 'SegmentList')).find(Boolean);
  if (list) {
    const init = child(list, 'Initialization');
    const map = init && { url: abs(init.getAttribute('sourceURL') || ''), range: range(init.getAttribute('range')) };
    return {
      segments: children(list, 'SegmentURL').map((s) => ({
        url: abs(s.getAttribute('media') || ''),
        range: range(s.getAttribute('mediaRange')),
        map,
      })),
    };
  }
  return { segments: [{ url: baseUrl, whole: true }] };
}

function fromTemplate(rep, templates, abs, periodDuration) {
  const get = (n) => templates.map((t) => t.getAttribute(n)).find((v) => v !== null);
  const vars = { RepresentationID: rep.getAttribute('id'), Bandwidth: rep.getAttribute('bandwidth') };
  const timescale = Number(get('timescale')) || 1;
  const startNumber = Number(get('startNumber') ?? 1);
  const initialization = get('initialization');
  const map = initialization ? { url: abs(fill(initialization, vars)), range: null } : null;
  const mediaTemplate = get('media');
  const add = (Number_, Time) => ({ url: abs(fill(mediaTemplate, { ...vars, Number: Number_, Time })), map });

  const segments = [];
  const timeline = templates.map((t) => child(t, 'SegmentTimeline')).find(Boolean);
  if (timeline) {
    const offset = Number(get('presentationTimeOffset')) || 0;
    const entries = children(timeline, 'S');
    let time = 0;
    entries.forEach((s, i) => {
      if (s.hasAttribute('t')) time = Number(s.getAttribute('t'));
      const d = Number(s.getAttribute('d'));
      let repeat = Number(s.getAttribute('r')) || 0;
      if (repeat < 0) {
        const next = entries[i + 1]?.getAttribute('t');
        const end = next ? Number(next) : offset + periodDuration * timescale;
        repeat = Math.ceil((end - time) / d - 1e-6) - 1;
      }
      for (let k = 0; k <= repeat; k++, time += d) segments.push(add(startNumber + segments.length, time));
    });
  } else {
    const d = Number(get('duration'));
    if (!d) return [{ url: abs(fill(mediaTemplate, vars)), map }];
    const count = Math.ceil((periodDuration * timescale) / d - 1e-6);
    for (let i = 0; i < count; i++) segments.push(add(startNumber + i, i * d));
  }
  return segments;
}
