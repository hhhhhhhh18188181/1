// Działa wewnątrz strony: opisuje film, który zajmuje najwięcej miejsca na ekranie.
function readScreen() {
  const visible = (v) => {
    const r = v.getBoundingClientRect();
    return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0))
      * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
  };
  const [video] = [...document.querySelectorAll('video')].filter((v) => visible(v) > 10_000)
    .sort((a, b) => visible(b) - visible(a) || a.paused - b.paused);
  if (!video) return null;

  // Opis rolki leży obok filmu, w największym bloku, który nie obejmuje jeszcze innego filmu.
  let caption = '';
  if (/(^|\.)(facebook|instagram)\.com$/.test(location.hostname)) {
    let block = video;
    for (let i = 0; i < 25 && block && !caption; i++, block = block.parentElement) {
      if (block.querySelectorAll('video').length > 1) break;
      caption = [...block.querySelectorAll('h1, span[dir="auto"], div[dir="auto"]')]
        .filter((e) => !e.closest('a, button, [role="button"]'))
        .map((e) => e.textContent.replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 8 && t.includes(' ') && /\p{L}{3}/u.test(t) && !/\S{40}/.test(t))
        .sort((a, b) => b.length - a.length)[0] || '';
    }
  }
  return {
    src: video.currentSrc,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
    videoId: video.closest('[data-video-id]')?.dataset.videoId || '',
    caption,
  };
}

// Podgląd filmu. Przeglądarka wczytuje tylko początek pliku.
export function preview(item) {
  const url = item.kind === 'facebook'
    ? item.tracks.filter((t) => !t.audio).sort((a, b) => a.bandwidth - b.bandwidth)[0].url
    : item.url;
  const video = document.createElement('video');
  Object.assign(video, { className: 'preview', muted: true, preload: 'metadata', src: `${url}#t=0.5` });
  video.onerror = () => video.remove();
  return video;
}

export const hasPreview = (item) => !item.audio && (item.kind === 'file' || item.kind === 'facebook');

function readDuration(item) {
  return new Promise((resolve) => {
    const video = preview(item);
    const finish = () => {
      resolve(video.duration || 0);
      video.removeAttribute('src');
      video.load(); // przerywa wczytywanie
    };
    video.onloadedmetadata = finish;
    video.onerror = () => resolve(0);
    setTimeout(finish, 4000);
  });
}

// Serwisy z rolkami wczytują na zapas wiele filmów. Zwraca te, które pasują do filmu
// widocznego na ekranie. Pusta lista oznacza, że nie da się tego ustalić.
export async function findOnScreen(tab, results) {
  let screen = null;
  try {
    [{ result: screen }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readScreen });
  } catch { /* strona nie pozwala na skrypty */ }
  if (!screen) return { matched: [], caption: '' };

  const tests = [
    ({ item }) => item.videoId && item.videoId === screen.videoId,
    ({ item }) => item.url === screen.src,
    ({ item }) => item.videoId && tab.url.includes(item.videoId),
  ];
  let matched = [];
  for (const test of tests) {
    if (!matched.length) matched = results.filter(test);
  }
  if (!matched.length && screen.duration) {
    // Na końcu dokładna długość: dwie różne rolki rzadko mają ją taką samą.
    const likely = results.filter(({ item }) => hasPreview(item)
      && (!item.duration || Math.abs(item.duration - screen.duration) <= 1.5));
    const lengths = await Promise.all(likely.map(({ item }) => readDuration(item)));
    matched = likely.filter((_, i) => Math.abs(lengths[i] - screen.duration) < 0.15);
    if (!matched.length) matched = likely.filter(({ item }) => item.duration);
  }
  return { matched, caption: screen.caption };
}
