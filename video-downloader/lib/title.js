// Ta funkcja działa wewnątrz strony, więc nie może korzystać z niczego spoza siebie.
function readPage(videoId, duration) {
  const text = (node) => node?.textContent.replace(/\s+/g, ' ').trim() || '';

  // Facebook: film ma w kodzie strony swój numer, a opis leży w najbliższym wspólnym bloku.
  let facebook = '';
  let block = videoId && document.querySelector(`[data-video-id="${CSS.escape(videoId)}"]`);
  while (block && !facebook) {
    block = block.parentElement;
    if (!block || block.querySelectorAll('[data-video-id]').length > 1) break;
    facebook = [...block.querySelectorAll('span[dir="auto"], div[dir="auto"]')].map(text)
      .filter((t) => t.length > 15 && !/\S{40}/.test(t)).sort((a, b) => b.length - a.length)[0] || '';
  }

  // Na profilach numeru brakuje, więc film rozpoznajemy po długości.
  const sameLength = videoId ? [...document.querySelectorAll('video')]
    .filter((v) => !v.closest('[data-video-id]') && Math.abs(v.duration - duration) <= 1) : [];
  if (!facebook && sameLength.length === 1) {
    let around = sameLength[0];
    for (let i = 0; i < 16 && around && !facebook; i++, around = around.parentElement) {
      if (around.querySelectorAll('video').length > 1) break;
      facebook = [...around.querySelectorAll('h2, h3, a, span[dir="auto"], div[dir="auto"]')].map(text)
        .find((t) => t.length > 15 && /\p{L}{3}/u.test(t) && !document.title.includes(t)) || '';
    }
  }

  // TikTok i X: opis wpisu, w którym jest film widoczny najbliżej środka ekranu.
  const distance = (v) => {
    const r = v.getBoundingClientRect();
    return r.width ? Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) : Infinity;
  };
  const video = [...document.querySelectorAll('video')].sort((a, b) => distance(a) - distance(b))[0];
  const captions = '[data-testid="tweetText"], [data-e2e="video-desc"], [data-e2e="browse-video-desc"]';
  let post = video;
  while (post && !post.querySelector(captions)) {
    post = post.parentElement;
    if (post?.querySelectorAll('video').length > 1) post = null; // to już blok z kilkoma wpisami
  }
  // W odpowiedzi na X nad filmem jest też wpis, do którego się odnosi. Właściwy opis to ostatni przed filmem.
  const texts = [...(post?.querySelectorAll(captions) || [])];
  const before = texts.filter((t) => t.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING);
  return {
    facebook,
    post: text(before.at(-1) || texts[0]),
    // Tytuł, który odtwarzacz podaje systemowi (np. na ekranie blokady).
    media: navigator.mediaSession?.metadata?.title,
    title: document.title,
    site: document.querySelector('meta[property="og:site_name"]')?.content,
  };
}

const GENERIC = /^(video|wideo|player|embed(ded)?|iframe|index|untitled|home|twitter embed|x|twitter|facebook|instagram|vimeo|tiktok|log in|zaloguj się|tiktok - make your day)$|\b(player|odtwarzacz)$/i;

export function cleanTitle(title, site) {
  let clean = (title || '').replace(/\s+/g, ' ').trim()
    .replace(/\s*(?:…|\.{3})\s*(?:Wyświetl więcej|Zobacz więcej|więcej|See more|more)$/i, '')
    .replace(/^\(\d+\+?\)\s*/, '') // licznik powiadomień: "(3) Tytuł"
    .replace(/ from (?:(?! from ).)+ on Vimeo$/, '') // "Tytuł from Autor on Vimeo"
    .replace(/\s(?:on Vimeo|\/ X|\/ Twitter)$|\s\|\s(?:Facebook|TikTok|Vimeo)$/i, '');
  for (const separator of site ? [' - ', ' | ', ' – ', ' — ', ' · ', ' :: '] : []) {
    if (clean.toLowerCase().endsWith((separator + site).toLowerCase())) clean = clean.slice(0, -(separator + site).length);
  }
  clean = clean.trim();
  return GENERIC.test(clean) || clean.toLowerCase() === site?.toLowerCase() ? '' : clean;
}

async function read(tabId, target, item) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId, ...target }, func: readPage, args: [item.videoId || '', item.duration || 0],
    });
    if (item.videoId) return { title: cleanTitle(result.facebook) };
    if (result.post) return { title: result.post, post: true };
    return { title: result.media?.trim() || cleanTitle(result.title, result.site) };
  } catch {
    return { title: '' }; // ramka już nie istnieje albo strona nie pozwala na skrypty
  }
}

// Najpierw tytuł z ramki, w której gra film (np. osadzone Vimeo), potem z całej strony.
export async function findTitle(tabId, item) {
  if (item.frameId) {
    const inFrame = await read(tabId, { documentIds: [item.documents[0]] }, item);
    if (inFrame.title) return inFrame;
  }
  return read(tabId, { frameIds: [0] }, item);
}
