const DRM_MESSAGE = 'To wideo jest zabezpieczone DRM. Rozszerzenie nie obsługuje takich materiałów.';

function parseAttributes(text) {
  const out = {};
  for (const m of text.matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) out[m[1]] = m[3] ?? m[2].trim();
  return out;
}

// "długość@początek"; bez początku zakres zaczyna się tam, gdzie skończył się poprzedni.
function parseRange(text, previousEnd = 0) {
  const [length, start] = text.split('@').map(Number);
  const from = Number.isFinite(start) ? start : previousEnd;
  return { start: from, end: from + length - 1 };
}

export function parseHls(text, baseUrl) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Serwer nie zwrócił poprawnej listy HLS.');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const abs = (u) => new URL(u, baseUrl).href;
  return lines.some((l) => l.startsWith('#EXT-X-STREAM-INF')) ? parseMaster(lines, abs) : parseMedia(lines, abs);
}

function parseMaster(lines, abs) {
  const variants = [];
  const audio = {};
  let drm = null;
  let pending = null;
  for (const line of lines) {
    const attrs = parseAttributes(line.slice(line.indexOf(':') + 1));
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = attrs;
    } else if (line.startsWith('#EXT-X-MEDIA:') && attrs.TYPE === 'AUDIO') {
      (audio[attrs['GROUP-ID']] ??= []).push({
        url: attrs.URI ? abs(attrs.URI) : null,
        name: attrs.NAME || attrs.LANGUAGE || 'dźwięk',
        isDefault: attrs.DEFAULT === 'YES',
      });
    } else if (line.startsWith('#EXT-X-SESSION-KEY:') && isDrmKey(attrs)) {
      drm = DRM_MESSAGE;
    } else if (!line.startsWith('#') && pending) {
      const [width, height] = (pending.RESOLUTION || '').split('x').map(Number);
      const codecs = pending.CODECS || '';
      variants.push({
        url: abs(line),
        width: width || 0,
        height: height || 0,
        fps: Math.round(Number(pending['FRAME-RATE'])) || 0,
        bandwidth: Number(pending['AVERAGE-BANDWIDTH'] || pending.BANDWIDTH) || 0,
        audioOnly: !height && /mp4a|ac-3|ec-3|opus/i.test(codecs) && !/avc|hvc|hev|vp0?9|av01/i.test(codecs),
        audioGroup: pending.AUDIO || null,
      });
      pending = null;
    }
  }
  return { type: 'master', variants, audio, drm };
}

function isDrmKey(attrs) {
  if (!attrs.METHOD || attrs.METHOD === 'NONE') return false;
  return attrs.METHOD !== 'AES-128' || (attrs.KEYFORMAT && attrs.KEYFORMAT !== 'identity');
}

function parseMedia(lines, abs) {
  const segments = [];
  let sequence = 0;
  let targetDuration = 6;
  let endList = false;
  let drm = null;
  let key = null;
  let map = null;
  let range = null;
  let rangeEnd = 0;
  let duration = 0;
  let discontinuity = false;
  let gap = false;

  for (const line of lines) {
    const value = line.slice(line.indexOf(':') + 1);
    if (line.startsWith('#EXTINF:')) duration = parseFloat(value) || 0;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(value) || 0;
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) targetDuration = Number(value) || 6;
    else if (line === '#EXT-X-ENDLIST') endList = true;
    else if (line === '#EXT-X-DISCONTINUITY') discontinuity = true;
    else if (line === '#EXT-X-GAP') gap = true;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = parseRange(value, rangeEnd);
    else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(value);
      if (isDrmKey(attrs)) drm = DRM_MESSAGE;
      key = attrs.METHOD === 'AES-128' && attrs.URI ? { url: abs(attrs.URI), iv: attrs.IV || null } : null;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(value);
      map = { url: abs(attrs.URI), range: attrs.BYTERANGE ? parseRange(attrs.BYTERANGE) : null, key };
    } else if (!line.startsWith('#')) {
      if (range) rangeEnd = range.end + 1;
      if (!gap) segments.push({ url: abs(line), range, key, map, duration, sequence, newPart: discontinuity });
      sequence++;
      range = null;
      gap = false;
      discontinuity = false;
    }
  }
  return { type: 'media', segments, endList, targetDuration, drm };
}
