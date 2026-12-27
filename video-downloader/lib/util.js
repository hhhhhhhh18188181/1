export function sanitizeName(name) {
  const clean = [...(name || '').toWellFormed()
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\p{Noncharacter_Code_Point}\ufffd]/gu, '')
    .trim()].slice(0, 120).join('')
    .replace(/^[. ]+|[. ]+$/g, '');
  // Windows nie pozwala na nazwy takie jak CON czy aux.txt.
  if (/^(con|prn|aux|nul|com\d|lpt\d|clock\$)(\.|$)/i.test(clean)) return `wideo ${clean}`;
  return clean || 'wideo';
}

// Gdy przeglądarka mimo wszystko odrzuci nazwę, film i tak ma się zapisać.
export async function downloadAs(url, name, extension) {
  try {
    return await chrome.downloads.download({ url, filename: `${name}.${extension}` });
  } catch (e) {
    if (!/filename/i.test(e.message)) throw e;
    return chrome.downloads.download({ url, filename: `wideo.${extension}` });
  }
}

export function formatBytes(n) {
  if (!n) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n.toFixed(i < 2 || n >= 100 ? 0 : 1).replace('.', ',')} ${units[i]}`;
}

export function formatDuration(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;
}

// Serwery wideo często sprawdzają nagłówek Referer. Dla żądań tego rozszerzenia
// ustawiamy taki sam, jaki przeglądarka wysłała przy zwykłym odtwarzaniu.
// Bez tabId reguła dotyczy okienka rozszerzenia i tylko serwera danego strumienia.
export function refererRule(id, item, tabId) {
  const requestHeaders = [];
  if (item.referer) requestHeaders.push({ header: 'referer', operation: 'set', value: item.referer });
  if (item.origin) requestHeaders.push({ header: 'origin', operation: 'set', value: item.origin });
  if (!requestHeaders.length) return null;
  const condition = {
    initiatorDomains: [chrome.runtime.id],
    resourceTypes: ['xmlhttprequest', 'media'],
  };
  if (tabId) condition.tabIds = [tabId];
  else condition.requestDomains = [new URL(item.url).hostname];
  return { id, priority: tabId ? 2 : 1, action: { type: 'modifyHeaders', requestHeaders }, condition };
}

export async function storeJob(job) {
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ [`job:${id}`]: job });
  return id;
}

export async function openDownloader(job) {
  const tab = await chrome.tabs.create({ url: `downloader.html?job=${await storeJob(job)}` });
  chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
}
