import {
  ALL_FORMATS, BlobSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MkvOutputFormat, Mp4OutputFormat, Output, StreamTarget,
} from './vendor/mediabunny.min.mjs';

const MAX_OVERLAP = 1; // sekundy

// Fragmenty strumienia potrafią nachodzić na siebie o kilka milisekund, a w MP4 czas
// nie może się cofać ani stać w miejscu. Wyrównujemy małe nakładki; null oznacza pakiet do pominięcia.
function alignAudio(clock, packet, timestamp) {
  const overlap = clock.end - timestamp;
  if (overlap > MAX_OVERLAP) throw new Error('Czas w strumieniu cofa się.');
  // Bez pomijania każda nakładka opóźniałaby dźwięk względem obrazu.
  if (overlap > 0 && overlap >= packet.duration / 2) return null;
  const aligned = Math.max(clock.end, timestamp);
  clock.end = aligned + packet.duration;
  return aligned;
}

function alignVideo(clock, packet, timestamp) {
  if (packet.type === 'key') clock.floor = clock.max;
  if (clock.floor - timestamp > MAX_OVERLAP) throw new Error('Czas w strumieniu cofa się.');
  let aligned = timestamp;
  if (clock.max > 0 && timestamp <= clock.floor) aligned = clock.floor += 0.001;
  clock.max = Math.max(clock.max, aligned);
  return aligned;
}

const split = ({ file, starts }) => starts.map((s, i) => file.slice(s, starts[i + 1] ?? file.size));

async function openTrack(blob, type) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const track = type === 'video' ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack();
  if (!track) return null;
  const sink = new EncodedPacketSink(track);
  const first = await sink.getFirstKeyPacket();
  if (!first) return null;
  return {
    type,
    codec: await track.getCodec(),
    config: await track.getDecoderConfig(),
    start: await track.getFirstTimestamp(),
    // Surowe AAC/MP3 nie ma własnego czasu, zawsze liczy się od zera.
    timeless: /adts|mp3/i.test((await input.getFormat()).name),
    packets: sink.packets(first),
  };
}

// Przepisuje obraz i dźwięk do jednego pliku bez ponownego kodowania, czyli bez utraty jakości.
export async function remux(main, extraAudio, writable, signal, onProgress) {
  const mainParts = split(main);
  let audioParts = extraAudio ? split(extraAudio) : null;
  // Gdy podział obrazu i dźwięku się różni, nie da się ich sparować kawałek po kawałku.
  if (audioParts && audioParts.length !== mainParts.length) {
    throw new Error('Obraz i dźwięk są podzielone w różny sposób.');
  }
  const totalBytes = main.file.size + (extraAudio?.file.size || 0);

  let output = null;
  let sources = null;
  let extension;
  let offset = 0;
  let bytes = 0;
  const clock = { end: 0, floor: 0, max: 0 }; // end: dźwięk, floor i max: obraz

  for (let p = 0; p < mainParts.length; p++) {
    const tracks = (await Promise.all([
      openTrack(mainParts[p], 'video'),
      openTrack(audioParts ? audioParts[p] : mainParts[p], 'audio'),
    ])).filter(Boolean);

    if (!output) {
      if (!tracks.length || tracks.some((t) => !t.codec)) throw new Error('Nieznany format wideo.');
      const mp4 = new Mp4OutputFormat({ fastStart: false });
      const fits = tracks.every((t) => mp4.getSupportedCodecs().includes(t.codec));
      const format = fits ? mp4 : new MkvOutputFormat();
      extension = !fits ? 'mkv' : tracks.some((t) => t.type === 'video') ? 'mp4' : 'm4a';
      output = new Output({ format, target: new StreamTarget(writable, { chunked: true }) });
      sources = {};
      for (const t of tracks) {
        if (t.type === 'video') output.addVideoTrack(sources.video = new EncodedVideoPacketSource(t.codec));
        else output.addAudioTrack(sources.audio = new EncodedAudioPacketSource(t.codec));
      }
      await output.start();
    }

    const usable = tracks.filter((t) => sources[t.type]);
    const starts = usable.map((t) => t.start);
    const shared = !usable.some((t) => t.timeless) && Math.max(...starts) - Math.min(...starts) < 10;
    for (const t of usable) {
      t.base = shared ? Math.min(...starts) : t.start;
      t.next = (await t.packets.next()).value;
    }

    let end = offset;
    while (true) {
      signal.throwIfAborted();
      let track = null;
      for (const t of usable) {
        if (t.next && (!track || t.next.timestamp - t.base < track.next.timestamp - track.base)) track = t;
      }
      if (!track) break;
      const packet = track.next;
      const align = track.type === 'audio' ? alignAudio : alignVideo;
      const timestamp = align(clock, packet, Math.max(0, packet.timestamp - track.base + offset));
      if (timestamp !== null) {
        await sources[track.type].add(packet.clone({ timestamp }), { decoderConfig: track.config });
        end = Math.max(end, timestamp + packet.duration);
      }
      bytes += packet.byteLength;
      onProgress(Math.min(1, bytes / totalBytes));
      track.next = (await track.packets.next()).value;
    }
    offset = end;
  }
  await output.finalize();
  return extension;
}
