import { cleanTitle } from './title.js';

// Działa wewnątrz strony kursu. Szuka odnośników zbudowanych tak samo jak adres otwartej
// lekcji (np. /c/kurs/sections/1/lessons/2) oraz podstron otwartej strony.
function readLinks() {
  const split = (path) => path.split('/').filter(Boolean);
  const here = split(location.pathname);
  const digit = /\d/;
  const matches = (url) => {
    if (url.origin !== location.origin) return false;
    const there = split(url.pathname);
    if (here.length && there.length > here.length && here.every((s, i) => s === there[i])) return true;
    return there.length > 0 && there.length === here.length && there.every((s, i) =>
      s === here[i] || i === here.length - 1 || (digit.test(s) && digit.test(here[i])));
  };
  // Najdłuższa linia to zwykle tytuł, a pozostałe to numer, czas trwania albo „Ukończono”.
  const label = (a) => (a.innerText || a.textContent || a.title || '').split('\n')
    .map((t) => t.replace(/\s+/g, ' ').trim()).sort((x, y) => y.length - x.length)[0];
  const navigation = /^\W*(następn|poprzedni|next|prev|dalej|wstecz|wróć|powrót|rozpocznij|kontynuuj|przejdź)/i;
  const found = new Map();
  for (const a of document.querySelectorAll('a[href]')) {
    if (!/^https?:$/.test(a.protocol) || a.hasAttribute('download')) continue;
    const url = new URL(a.href);
    url.hash = '';
    if (!matches(url)) continue;
    const title = label(a);
    const score = title && !navigation.test(title) ? title.length : 0;
    const known = found.get(url.href);
    if (!known || score > known.score) {
      found.delete(url.href);
      found.set(url.href, { a, url: url.href, title, score });
    }
  }
  return {
    here: location.href.split('#')[0],
    title: document.title,
    links: [...found.values()]
      .sort((x, y) => (x.a.compareDocumentPosition(y.a) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map(({ url, title }) => ({ url, title })),
  };
}

export async function findLessons(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: readLinks });
  const lessons = result.links.map((l) => ({ url: l.url, title: l.title || l.url }));
  if (!lessons.some((l) => l.url === result.here)) lessons.unshift({ url: result.here, title: cleanTitle(result.title) || result.here });
  return lessons;
}

// Działa w każdej ramce otwartej lekcji. Odtwarzacze często wczytują film dopiero,
// gdy są widoczne albo gdy ktoś włączy odtwarzanie.
function nudge() {
  for (const frame of document.querySelectorAll('iframe[loading="lazy"]')) frame.loading = 'eager';
  document.querySelector('video, iframe[allowfullscreen], iframe[allow*="fullscreen"], iframe[src*="vimeo"]')
    ?.scrollIntoView({ block: 'center' });
  for (const video of document.querySelectorAll('video')) {
    video.muted = true;
    if (video.paused) video.play().catch(() => {});
  }
  if (location.hostname === 'player.vimeo.com') document.querySelector('[data-play-button="true"], button[aria-label^="Play"]')?.click();
}

export const wakePlayers = (tabId) => chrome.scripting.executeScript({
  target: { tabId, allFrames: true }, func: nudge, injectImmediately: true,
}).catch(() => {});
