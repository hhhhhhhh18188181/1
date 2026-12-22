// Vimeo opisuje strumień własnym plikiem playlist.json zamiast HLS lub DASH.
// Wynik ma ten sam kształt co parseDash.
export function parseVimeo(text, manifestUrl) {
  const json = JSON.parse(text);
  if (!Array.isArray(json.video) && !Array.isArray(json.audio)) throw new Error('Nieznany format listy Vimeo.');
  const base = new URL(json.base_url || '', manifestUrl);

  const track = (rep) => {
    const repBase = new URL(rep.base_url || '', base);
    const abs = (u) => new URL(u, repBase).href;
    const map = rep.init_segment_url ? { url: abs(rep.init_segment_url), range: null }
      : rep.init_segment ? { url: `data:video/mp4;base64,${rep.init_segment}`, range: null } : null;
    return {
      width: rep.width || 0,
      height: rep.height || 0,
      fps: Math.round(rep.framerate) || 0,
      bandwidth: rep.avg_bitrate || rep.bitrate || 0,
      language: rep.language || '',
      codecs: rep.codecs || '',
      segments: (rep.segments || []).map((s) => ({ url: abs(s.url), range: null, map })),
    };
  };
  const tracks = (list) => (list || []).map(track).filter((t) => t.segments.length)
    .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  return { live: false, drm: null, video: tracks(json.video), audio: tracks(json.audio) };
}
