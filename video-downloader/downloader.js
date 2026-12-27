import { parseHls } from './lib/hls.js';
import { parseDash } from './lib/dash.js';
import { parseVimeo } from './lib/vimeo.js';
import { downloadFile, downloadSegments, fetchText, sleep } from './lib/fetcher.js';
import { remux } from './lib/remux.js';
import { downloadAs, formatBytes, refererRule } from './lib/util.js';

const $ = (id) => document.getElementById(id);
const jobId = new URLSearchParams(location.search).get('job');
const jobKey = `job:${jobId}`;
const abort = new AbortController();
const stopRecording = new AbortController();
const { signal } = abort;
let running = true;
// Przy pobieraniu wielu filmów ta strona działa jako ramka na stronie batch.html.
const embedded = window !== window.parent;
if (embedded) document.body.classList.add('embedded');

const setStatus = (text) => { $('status').textContent = text; };
function setProgress(fraction) {
  if (fraction === null) {
    $('bar').removeAttribute('value');
    document.title = 'Pobieranie wideo';
  } else {
    $('bar').value = fraction;
    document.title = `${Math.floor(fraction * 100)}% Pobieranie wideo`;
  }
}

const progress = { bytes: 0, done: 0, total: 0, shown: 0, started: performance.now() };
function report(force) {
  const now = performance.now();
  if (!force && now - progress.shown < 200) return;
  progress.shown = now;
  setProgress(progress.total ? Math.min(1, progress.done / progress.total) : null);
  const speed = progress.bytes / ((now - progress.started) / 1000);
  $('details').textContent = `Pobrano ${formatBytes(progress.bytes) || '0 B'}, średnio ${formatBytes(speed) || '0 B'}/s`;
}

// Transmisja na żywo: lista fragmentów jest odświeżana, aż stream się skończy
// albo użytkownik zakończy nagrywanie.
async function* liveSegments(url, playlist) {
  let last = -1;
  let first = true;
  while (true) {
    const fresh = playlist.segments.filter((s) => s.sequence > last);
    if (last >= 0 && fresh.length && fresh[0].sequence > last + 1) fresh[0].newPart = true;
    for (const segment of first ? fresh.slice(-3) : fresh) {
      if (stopRecording.signal.aborted) return;
      yield segment;
      last = segment.sequence;
    }
    first = false;
    if (playlist.endList || stopRecording.signal.aborted) return;
    try {
      await sleep(Math.max(1, playlist.targetDuration / 2) * 1000, AbortSignal.any([signal, stopRecording.signal]));
    } catch {
      signal.throwIfAborted();
      return;
    }
    const response = await fetchText(url, signal);
    playlist = parseHls(response.text, response.url);
    if (playlist.drm) throw new Error(playlist.drm);
  }
}

async function hlsTrack(url) {
  const response = await fetchText(url, signal);
  const playlist = parseHls(response.text, response.url);
  if (playlist.drm) throw new Error(playlist.drm);
  if (playlist.type === 'master') {
    const best = [...playlist.variants].sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)[0];
    return hlsTrack(best.url);
  }
  if (playlist.endList) return { segments: playlist.segments };
  return { segments: liveSegments(url, playlist), live: true };
}

async function resolveTracks({ item, choice }) {
  if (item.kind === 'file') return [{ file: item.url }];
  if (item.kind === 'facebook') return [choice.videoUrl, choice.audioUrl].filter(Boolean).map((file) => ({ file }));
  if (item.kind === 'hls') {
    return Promise.all([choice.videoUrl || item.url, choice.audioUrl].filter(Boolean).map(hlsTrack));
  }
  const response = await fetchText(item.url, signal);
  const mpd = (item.kind === 'vimeo' ? parseVimeo : parseDash)(response.text, response.url);
  if (mpd.drm) throw new Error(mpd.drm);
  const tracks = [mpd.video[choice.video ?? 0], mpd.audio[choice.audio ?? 0]].filter(Boolean);
  if (!tracks.length) throw new Error('Manifest nie zawiera wideo.');
  return tracks;
}

async function downloadTrack(track, handle, tracks) {
  const writable = await handle.createWritable();
  try {
    let starts;
    if (track.file) {
      let known = 0;
      starts = await downloadFile(track.file, writable, signal, (n, total) => {
        progress.bytes += n;
        // Postęp w bajtach ma sens tylko wtedy, gdy wszystkie ścieżki są plikami.
        if (tracks.every((t) => t.file)) {
          progress.done += n;
          progress.total += total - known;
          known = total;
        }
        report();
      });
    } else {
      if (!track.live) progress.total += track.segments.length;
      starts = await downloadSegments(track.segments, writable, signal, (n) => {
        progress.bytes += n;
        progress.done++;
        report();
      });
    }
    await writable.close();
    return { file: await handle.getFile(), starts };
  } catch (e) {
    await writable.abort().catch(() => {});
    throw e;
  }
}

async function save(file, name, extension) {
  // Bez podanego typu Chrome uznaje plik za tekst i zmienia końcówkę na .txt.
  const url = URL.createObjectURL(file.slice(0, file.size, 'application/octet-stream'));
  try {
    const id = await downloadAs(url, name, extension);
    await new Promise((resolve, reject) => {
      const check = async () => {
        const [d] = await chrome.downloads.search({ id });
        if (!d || d.state === 'in_progress') return;
        chrome.downloads.onChanged.removeListener(check);
        if (d.state === 'complete') resolve();
        else reject(new Error(d.error === 'USER_CANCELED' ? 'Zapis został anulowany.' : `Nie udało się zapisać pliku (${d.error}).`));
      };
      chrome.downloads.onChanged.addListener(check);
      check();
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function rawExtension(file) {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0x47) return 'ts';
  if (head[0] === 0x1a && head[1] === 0x45) return 'webm';
  if (head[0] === 0xff) return 'aac';
  return 'mp4';
}

async function run(job, folder) {
  const tracks = await resolveTracks(job);
  if (tracks.some((t) => t.live)) {
    if (embedded) throw new Error('To transmisja na żywo. Pobierz ją osobno.');
    setStatus('Nagrywam transmisję na żywo…');
    $('stop').hidden = false;
  } else {
    setStatus('Pobieram…');
  }
  let files;
  try {
    files = await Promise.all(tracks.map(async (t, i) =>
      downloadTrack(t, await folder.getFileHandle(`track${i}`, { create: true }), tracks)));
  } catch (e) {
    abort.abort(e); // zatrzymaj drugą ścieżkę
    throw e;
  }
  report(true);
  $('stop').hidden = true;

  if (job.item.kind === 'file') {
    setStatus('Zapisuję…');
    await save(files[0].file, job.name, job.item.ext);
    return '';
  }

  setStatus('Składam plik wideo…');
  setProgress(0);
  const handle = await folder.getFileHandle('output', { create: true });
  const writable = await handle.createWritable();
  let extension;
  try {
    extension = await remux(files[0], files[1], writable, signal, setProgress);
  } catch (e) {
    await writable.abort().catch(() => {});
    signal.throwIfAborted();
    console.error('Składanie nie powiodło się', e);
    setStatus('Zapisuję…');
    for (const [i, { file }] of files.entries()) {
      await save(file, `${job.name}${i ? ' (dźwięk)' : ''}`, await rawExtension(file));
    }
    return files.length > 1
      ? 'Nie udało się połączyć obrazu z dźwiękiem, więc zapisałem je jako dwa osobne pliki.'
      : 'Nie udało się przerobić strumienia na MP4, więc zapisałem go w oryginalnej postaci. Otworzy go np. VLC.';
  }
  setStatus('Zapisuję…');
  await save(await handle.getFile(), job.name, extension);
  return '';
}

// Pliki robocze po kartach zamkniętych w trakcie pobierania.
async function cleanLeftovers(root) {
  const { held } = await navigator.locks.query();
  const active = new Set(held.map((l) => l.name));
  for await (const name of root.keys()) {
    if (name !== jobId && !active.has(name)) await root.removeEntry(name, { recursive: true }).catch(() => {});
  }
}

$('cancel').onclick = () => (running ? abort.abort(new Error('Pobieranie anulowane.')) : window.close());
$('stop').onclick = () => { stopRecording.abort(); $('stop').disabled = true; };
$('retry').onclick = () => location.reload();
// Chrome pyta o zamknięcie tylko wtedy, gdy ktoś kliknął coś na stronie, a inaczej zapisuje błąd.
window.addEventListener('beforeunload', (e) => { if (running && navigator.userActivation.hasBeenActive) e.preventDefault(); });

// Blokada chroni też kartę w tle przed uśpieniem przez Chrome.
await navigator.locks.request(jobId || 'none', async () => {
  const root = await navigator.storage.getDirectory();
  const tab = await chrome.tabs.getCurrent();
  let result;
  try {
    const job = (await chrome.storage.session.get(jobKey))[jobKey];
    if (!job) throw new Error('To zadanie już nie istnieje. Zacznij pobieranie jeszcze raz ze strony z wideo.');
    $('title').textContent = job.name;
    await cleanLeftovers(root);
    const rule = refererRule(tab.id, job.item, tab.id);
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tab.id], addRules: rule ? [rule] : [] });
    const note = await run(job, await root.getDirectoryHandle(jobId, { create: true }));
    result = { ok: true, note };
    await chrome.storage.session.remove(jobKey);
    setProgress(1);
    document.title = 'Gotowe';
    setStatus(note ? `Gotowe. ${note}` : 'Gotowe. Plik jest w folderze pobranych, ta karta zaraz się zamknie.');
    $('hint').hidden = true;
  } catch (e) {
    console.error(e);
    result = { ok: false };
    setProgress(0);
    document.title = 'Błąd pobierania';
    $('status').className = 'bad';
    setStatus(e.name === 'QuotaExceededError' ? 'Zabrakło miejsca na dysku.' : e.message);
    $('retry').hidden = false;
    $('hint').hidden = true;
  } finally {
    running = false;
    $('stop').hidden = true;
    $('cancel').textContent = 'Zamknij kartę';
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tab.id] }).catch(() => {});
    if (jobId) await root.removeEntry(jobId, { recursive: true }).catch(() => {});
    if (embedded) window.parent.postMessage({ job: jobId, ...result, text: $('status').textContent }, location.origin);
    else if (result.ok && !result.note) setTimeout(() => chrome.tabs.remove(tab.id), 2000);
  }
});
