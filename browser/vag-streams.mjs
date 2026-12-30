// The 989snd driver's VAG streams (music, voice lines), which the console runs on its I/O processor.
// VagStreams answers the game's stream commands; WebAudioStreams plays them in the page.
//
// What each command does was read from the driver on the disc (989snd.irx, module 8 of the boot
// archive), by static decompilation. Addresses below are that module's:
//   0x2C play (0xeacc): { location, second location, offset 1 | volume << 16, offset 2 | pan << 16,
//        group, queue handle, flags }. Flags: 1 start paused, 4 loop at the end, 0x10 give up when
//        the queue handle is dead, 0x20 play a mono stream centred (left and right alike).
//        With a live queue handle nothing new starts: the segment is appended to that stream, begins
//        when the current one ends (0xf134), keeps its handle, and the reply is 1.
//   0x2D pause (0xf5bc), 0x2E continue (0xf7ec): the position is held while paused.
//   0x15 stop, 0x34 stop every stream, 0x18 stop everything.
//   0x16 / 0x17 pause / continue the groups in a bit mask (0xcd2c, 0xce74).
//   0x19 still playing (0xb278): the handle while alive, else 0. 0x4F buffered (0x108f8): 1 or 0,
//        -1 for a dead handle. 0x32 time left (0x107e0): 1024 per second, 0 for a looping stream.
//   0x21 set parameters (0xb428): { handle, mask, volume, pan, ... }, mask bit 0 = volume; replies the
//        handle (0 when dead).
//   0x09 group volume (0x16300): { group, 0 .. 0x400 }.
// A voice's level is the square of (volume * group volume) (0x16dcc).
// Not modelled: a second location (stereo pairs) and file offsets; every call in the game passes 0.

const FULL = 0x400;
const FLAG = { paused: 1, loop: 4, queueOnly: 0x10 };
const FIRST_HANDLE = 0x100, LAST_HANDLE = 0x7FFFFF;
export const STREAM_COMMANDS = new Set([0x09, 0x15, 0x16, 0x17, 0x18, 0x19, 0x21, 0x2D, 0x2E, 0x32, 0x34, 0x4F]);

const clampVolume = (volume) => Math.min(FULL, Math.max(0, volume));

export class VagStreams {
  // clock: () => seconds. output: null (Node: streams are timed, not heard) or a WebAudioStreams.
  constructor({ clock, output = null }) {
    this.clock = clock;
    this.output = output;
    this.streams = new Map();
    this.groupVolumes = new Map();
    this.nextHandle = FIRST_HANDLE;
  }

  // words: the request's seven words. bytes, rate: from the file's VAGp header; 0 when it has none,
  // which the driver treats as an error and stops.
  play(words, bytes, rate) {
    const [location, , volumeWord, , group, queueHandle, flags] = words;
    if (location <= 0 || bytes <= 0 || rate <= 0) return 0;
    const segment = { location, bytes, rate, seconds: Math.floor(bytes / 16) * 28 / rate, loop: (flags & FLAG.loop) !== 0 };
    if (queueHandle) {
      const target = this.live(queueHandle);
      if (target) {
        target.segments.push(segment);
        this.output?.queue(queueHandle, segment, this.gain(target));
        return 1;
      }
      if (flags & FLAG.queueOnly) return 0;
    }
    const handle = this.nextHandle;
    this.nextHandle = handle === LAST_HANDLE ? FIRST_HANDLE : handle + 1;
    const stream = { segments: [segment], group: group & 31, volume: clampVolume(volumeWord >> 16),
      paused: (flags & FLAG.paused) !== 0, ready: !this.output, position: 0, since: this.clock() };
    this.streams.set(handle, stream);
    // The stream's time starts when its first sample is due, not when it was asked for.
    this.output?.start(handle, segment, { paused: stream.paused, gain: this.gain(stream) }, (delay) => {
      stream.ready = true;
      stream.since = this.clock() + delay;
    });
    return handle;
  }

  command(command, words) {
    const [handle] = words;
    switch (command) {
      case 0x09: this.setGroupVolume(words[0], words[1]); return 0;
      case 0x15: this.stop(handle); return 0;
      case 0x18: case 0x34: for (const h of [...this.streams.keys()]) this.stop(h); return 0;
      case 0x2D: this.setPaused(handle, true); return 0;
      case 0x2E: this.setPaused(handle, false); return 0;
      case 0x16: case 0x17:
        for (const [h, stream] of [...this.streams]) if (words[0] & (1 << stream.group)) this.setPaused(h, command === 0x16);
        return 0;
      case 0x19: return handle === -1 ? -1 : this.live(handle) ? handle : 0;
      case 0x4F: { const stream = this.live(handle); return stream ? Number(stream.ready) : -1; }
      case 0x32: {
        const stream = this.live(handle);
        if (!stream || stream.segments[0].loop) return 0;
        return Math.floor((stream.segments[0].seconds - this.positionAt(stream)) * 1024);
      }
      case 0x21: {
        const stream = this.live(handle);
        if (!stream) return 0;
        if (words[1] & 1) { stream.volume = clampVolume(words[2]); this.output?.setGain(handle, this.gain(stream)); }
        return handle;
      }
      default: return 0;
    }
  }

  gain(stream) {
    const volume = (stream.volume * 0x7F >> 10) / 0x7F;
    return (volume * (this.groupVolumes.get(stream.group) ?? FULL) / FULL) ** 2;
  }

  setGroupVolume(group, volume) {
    this.groupVolumes.set(group, clampVolume(volume));
    for (const [handle, stream] of this.streams) if (stream.group === group) this.output?.setGain(handle, this.gain(stream));
  }

  positionAt(stream) {
    return stream.paused || !stream.ready ? stream.position : stream.position + Math.max(0, this.clock() - stream.since);
  }

  // The stream if it is still alive, moved on to the segment that is playing now.
  live(handle) {
    const stream = this.streams.get(handle);
    if (!stream) return null;
    let position = this.positionAt(stream);
    while (position >= stream.segments[0].seconds) {
      const { seconds, loop } = stream.segments[0];
      if (loop) { position %= seconds; break; }
      position -= seconds;
      stream.segments.shift();
      if (!stream.segments.length) { this.streams.delete(handle); return null; }
    }
    if (stream.ready && !stream.paused && this.clock() >= stream.since) {
      stream.position = position;
      stream.since = this.clock();
    }
    return stream;
  }

  setPaused(handle, paused) {
    const stream = this.live(handle);
    if (!stream || stream.paused === paused) return;
    stream.position = this.positionAt(stream);
    stream.since = this.clock();
    stream.paused = paused;
    this.output?.setPaused(handle, paused);
  }

  stop(handle) {
    if (this.streams.delete(handle)) this.output?.stop(handle);
  }
}

// Seconds that pass with the audio while it runs. Before the browser allows sound the page's own
// clock stands in, so a scene waiting for a voice line still goes on.
export function audioClock(context, pageSeconds = () => performance.now() / 1000) {
  let seconds = 0, lastAudio = context?.currentTime ?? 0, lastPage = pageSeconds();
  return () => {
    const audio = context?.currentTime ?? 0, page = pageSeconds();
    // Capped: a page in the background is stopped, and that time does not count.
    seconds += context?.state === 'running' ? audio - lastAudio : Math.min(0.1, page - lastPage);
    lastAudio = audio; lastPage = page;
    return seconds;
  };
}

// PS2 SPU ADPCM, one channel, continuing from `history` (the last two samples) so consecutive
// chunks of one stream decode as one. Same filter table as ps2-adpcm.mjs. A block whose flags byte
// has bit 0 set is the last one.
const ADPCM_F0 = [0, 60, 115, 98, 122], ADPCM_F1 = [0, 0, -52, -55, -60];
export function decodeAdpcmChunk(data, history) {
  const blocks = Math.floor(data.length / 16), out = new Float32Array(blocks * 28);
  let n = 0, ended = false;
  for (let b = 0; b < blocks && !ended; b++) {
    const at = b * 16, predictor = Math.min(data[at] >> 4, 4), shift = data[at] & 15;
    for (let i = 0; i < 28; i++) {
      const byte = data[at + 2 + (i >> 1)];
      let nibble = (i & 1 ? byte >> 4 : byte & 15) << 12;
      if (nibble & 0x8000) nibble -= 0x10000;
      let v = (nibble >> shift) + ((history[0] * ADPCM_F0[predictor] + history[1] * ADPCM_F1[predictor]) >> 6);
      v = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      history[1] = history[0]; history[0] = v;
      out[n++] = v / 32768;
    }
    ended = (data[at + 1] & 1) !== 0;
  }
  return { samples: out.subarray(0, n), ended };
}

const SECTOR = 2048, HEADER_BYTES = 0x30;
const CHUNK_BYTES = 0x10000; // about 2.6 s at 44.1 kHz
const AHEAD_SECONDS = 4;

export class WebAudioStreams {
  constructor({ context, reader, log = () => {} }) {
    this.context = context;
    this.reader = reader;
    this.log = log;
    this.voices = new Map();
  }

  start(handle, segment, { paused, gain }, onStarted) {
    const node = this.context.createGain();
    node.gain.value = gain;
    node.connect(this.context.destination);
    const voice = { node, paused, stopped: false, segments: [segment], chunks: [], next: 0, pumping: false, onStarted };
    this.voices.set(handle, voice);
    this.pump(handle, voice);
  }

  queue(handle, segment, gain) {
    const voice = this.voices.get(handle);
    if (!voice) { this.start(handle, segment, { paused: false, gain }); return; } // its last sample has just played
    voice.segments.push(segment);
    this.pump(handle, voice);
  }

  setGain(handle, gain) {
    const voice = this.voices.get(handle);
    if (voice) voice.node.gain.value = gain;
  }

  setPaused(handle, paused) {
    const voice = this.voices.get(handle);
    if (!voice || voice.paused === paused) return;
    voice.paused = paused;
    if (!paused) { for (const chunk of voice.chunks) this.schedule(handle, voice, chunk); return; }
    const now = this.context.currentTime;
    for (const chunk of voice.chunks) {
      if (!chunk.source) continue;
      chunk.source.onended = null;
      chunk.source.stop();
      chunk.source = null;
      chunk.offset += Math.max(0, now - chunk.at);
    }
    voice.chunks = voice.chunks.filter((chunk) => chunk.offset < chunk.buffer.duration);
    voice.next = 0;
  }

  stop(handle) {
    const voice = this.voices.get(handle);
    if (!voice) return;
    voice.stopped = true;
    for (const { source } of voice.chunks) { if (source) { source.onended = null; source.stop(); } }
    voice.node.disconnect();
    this.voices.delete(handle);
  }

  schedule(handle, voice, chunk) {
    const source = this.context.createBufferSource();
    source.buffer = chunk.buffer;
    source.connect(voice.node);
    chunk.source = source;
    chunk.at = Math.max(voice.next, this.context.currentTime + 0.02);
    source.start(chunk.at, chunk.offset);
    voice.next = chunk.at + chunk.buffer.duration - chunk.offset;
    source.onended = () => {
      voice.chunks = voice.chunks.filter((other) => other !== chunk);
      if (!voice.chunks.length && !voice.segments.length && !voice.pumping) this.stop(handle);
    };
  }

  // Reads and decodes the voice's segments in order, a few seconds ahead of what is heard.
  async pump(handle, voice) {
    if (voice.pumping) return;
    voice.pumping = true;
    try {
      while (voice.segments.length && !voice.stopped) {
        const segment = voice.segments[0];
        await this.pumpSegment(handle, voice, segment);
        if (!segment.loop) voice.segments.shift();
      }
    } catch (error) {
      this.log(`stream could not be read: ${error.message}`);
      this.stop(handle);
    } finally {
      voice.pumping = false;
      this.started(voice, 0);
      if (!voice.chunks.length) this.stop(handle);
    }
  }

  started(voice, delay) {
    voice.onStarted?.(delay);
    voice.onStarted = null;
  }

  async pumpSegment(handle, voice, { location, bytes, rate }) {
    const history = [0, 0];
    for (let at = 0, ended = false; at < bytes && !ended && !voice.stopped;) {
      const take = Math.min(CHUNK_BYTES, bytes - at), start = HEADER_BYTES + at, skip = start % SECTOR;
      const raw = await this.reader.readSectors(location + Math.floor(start / SECTOR), Math.ceil((skip + take) / SECTOR));
      if (voice.stopped) return;
      const decoded = decodeAdpcmChunk(raw.subarray(skip, skip + take), history);
      at += take;
      ended = decoded.ended;
      if (!decoded.samples.length) throw new Error('no audio data');
      const buffer = this.context.createBuffer(1, decoded.samples.length, rate);
      buffer.copyToChannel(decoded.samples, 0);
      const chunk = { buffer, offset: 0, at: 0, source: null };
      voice.chunks.push(chunk);
      if (!voice.paused) this.schedule(handle, voice, chunk);
      this.started(voice, voice.paused ? 0 : chunk.at - this.context.currentTime);
      while (!voice.stopped && this.buffered(voice) > AHEAD_SECONDS) await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  buffered(voice) {
    if (!voice.paused) return voice.next - this.context.currentTime;
    return voice.chunks.reduce((total, { buffer, offset }) => total + buffer.duration - offset, 0);
  }
}
