const CONCURRENCY = 6;
const ATTEMPTS = 5;

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

class HttpError extends Error {
  constructor(status) {
    super(`Serwer odpowiedział błędem ${status}.`);
    this.permanent = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
  }
}

async function withRetry(signal, action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (e) {
      signal.throwIfAborted();
      if (e.permanent || attempt >= ATTEMPTS) {
        throw e instanceof TypeError ? new Error('Nie udało się połączyć z serwerem wideo.') : e;
      }
      await sleep(500 * 2 ** attempt, signal);
    }
  }
}

function fetchBytes(url, range, signal) {
  return withRetry(signal, async () => {
    const headers = range ? { Range: `bytes=${range.start}-${range.end}` } : {};
    const limit = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    const response = await fetch(url, { headers, credentials: 'include', signal: limit });
    if (!response.ok) throw new HttpError(response.status);
    const data = new Uint8Array(await response.arrayBuffer());
    return range && response.status === 200 ? data.subarray(range.start, range.end + 1) : data;
  });
}

export function fetchText(url, signal) {
  return withRetry(signal, async () => {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
    if (!response.ok) throw new HttpError(response.status);
    return { text: await response.text(), url: response.url };
  });
}

function ivBytes(key, sequence) {
  const hex = (key.iv ? key.iv.replace(/^0x/i, '') : sequence.toString(16)).padStart(32, '0');
  return Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
}

// Fragmenty audio w HLS bywają poprzedzone znacznikiem ID3, zbędnym po sklejeniu.
function stripId3(data) {
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return data;
  return data.subarray(10 + ((data[6] << 21) | (data[7] << 14) | (data[8] << 7) | data[9]));
}

// Zaszyfrowane ścieżki MP4 są oznaczone typem "encv" lub "enca".
function isEncrypted(init) {
  const text = new TextDecoder('latin1').decode(init);
  return text.includes('encv') || text.includes('enca');
}

// Pobiera fragmenty równolegle, ale zapisuje je po kolei. Zwraca początki części,
// czyli miejsca, w których strumień zaczyna się od nowa (np. po reklamie).
export async function downloadSegments(segments, writable, signal, onProgress) {
  const cache = new Map();
  const once = (id, load) => {
    if (!cache.has(id)) {
      const promise = load();
      promise.catch(() => {});
      cache.set(id, promise);
    }
    return cache.get(id);
  };
  const decrypt = async (data, key, sequence) => {
    if (!key) return data;
    const cryptoKey = await once(`key ${key.url}`, async () =>
      crypto.subtle.importKey('raw', await fetchBytes(key.url, null, signal), 'AES-CBC', false, ['decrypt']));
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes(key, sequence) }, cryptoKey, data));
  };
  const load = async (segment) => {
    const { map } = segment;
    const [init, data] = await Promise.all([
      map && once(mapId(map), async () => decrypt(await fetchBytes(map.url, map.range, signal), map.key, segment.sequence)),
      fetchBytes(segment.url, segment.range, signal),
    ]);
    if (init && isEncrypted(init)) {
      throw new Error('To wideo jest zabezpieczone DRM. Rozszerzenie nie obsługuje takich materiałów.');
    }
    const plain = await decrypt(data, segment.key, segment.sequence);
    return { segment, init, data: map ? plain : stripId3(plain) };
  };

  const starts = [];
  const pending = [];
  let position = 0;
  let currentMap;
  const flush = async () => {
    const { segment, init, data } = await pending.shift();
    const id = mapId(segment.map);
    if (!starts.length || segment.newPart || id !== currentMap) {
      starts.push(position);
      currentMap = id;
      if (init) {
        await writable.write(init);
        position += init.length;
      }
    }
    await writable.write(data);
    position += data.length;
    onProgress(data.length);
  };

  for await (const segment of segments) {
    signal.throwIfAborted();
    const promise = load(segment);
    promise.catch(() => {});
    pending.push(promise);
    if (pending.length >= CONCURRENCY) await flush();
  }
  while (pending.length) await flush();
  if (!position) throw new Error('Strumień nie zawiera żadnych danych.');
  return starts;
}

const mapId = (map) => (map ? `map ${map.url} ${map.range?.start ?? ''}` : null);

// Pobiera cały plik strumieniowo i po zerwaniu połączenia wznawia od miejsca przerwania.
export async function downloadFile(url, writable, signal, onProgress) {
  let position = 0;
  let total = 0;
  let failures = 0;
  while (true) {
    const before = position;
    try {
      const headers = position ? { Range: `bytes=${position}-` } : {};
      const response = await fetch(url, { headers, credentials: 'include', signal });
      if (!response.ok) throw new HttpError(response.status);
      if (/text\/html/.test(response.headers.get('content-type') || '')) {
        throw Object.assign(new Error('Serwer zwrócił stronę zamiast wideo.'), { permanent: true });
      }
      if (position && response.status !== 206) {
        onProgress(-position, total);
        position = 0;
        await writable.truncate(0);
        await writable.seek(0);
      }
      const encoded = response.headers.has('content-encoding');
      total = encoded ? 0 : position + Number(response.headers.get('content-length')) || 0;
      for await (const chunk of response.body) {
        await writable.write(chunk);
        position += chunk.length;
        onProgress(chunk.length, total);
      }
      if (total && position < total) throw new Error('Połączenie zostało przerwane.');
      if (!position) throw new Error('Serwer zwrócił pusty plik.');
      return [0];
    } catch (e) {
      signal.throwIfAborted();
      failures = position > before ? 1 : failures + 1;
      if (e.permanent || failures >= ATTEMPTS) {
        throw e instanceof TypeError ? new Error('Nie udało się połączyć z serwerem wideo.') : e;
      }
      await sleep(500 * 2 ** failures, signal);
    }
  }
}


