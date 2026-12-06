/**
 * AAC helpers: AudioSpecificConfig (ASC) construction/parsing and ADTS framing.
 *
 * WebCodecs `AudioEncoder` (codec 'mp4a.40.2', default `aac.format: 'aac'`)
 * emits raw AAC frames and gives the ASC in `decoderConfig.description`, so
 * the browser fast path needs none of this. ADTS parsing is for encoders that
 * emit ADTS (ffmpeg.wasm fallback, the Node test harness).
 */

/** MPEG-4 sampling frequency index table (ISO/IEC 14496-3, 1.6.3.4). */
export const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
] as const;

/**
 * Build a 2-byte AudioSpecificConfig.
 * @param objectType 2 = AAC-LC (the only profile Bindery uses).
 * @param channels 1..7 (channelConfiguration).
 */
export function buildAudioSpecificConfig(sampleRate: number, channels: number, objectType = 2): Uint8Array {
  const idx = AAC_SAMPLE_RATES.indexOf(sampleRate as (typeof AAC_SAMPLE_RATES)[number]);
  if (idx < 0) throw new Error(`Unsupported AAC sample rate ${sampleRate}`);
  if (channels < 1 || channels > 7) throw new Error(`Unsupported channel count ${channels}`);
  // 5 bits objectType | 4 bits freqIndex | 4 bits channelConfig | 3 bits (frameLength=1024, no core coder, no ext)
  const v = (objectType << 11) | (idx << 7) | (channels << 3);
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}

export interface AudioSpecificConfigInfo {
  objectType: number;
  sampleRate: number;
  channels: number;
}

/** Parse the basic fields of an AudioSpecificConfig (no explicit-rate / SBR extensions). */
export function parseAudioSpecificConfig(asc: Uint8Array): AudioSpecificConfigInfo {
  if (asc.length < 2) throw new Error('AudioSpecificConfig too short');
  const objectType = asc[0] >> 3;
  const idx = ((asc[0] & 0x07) << 1) | (asc[1] >> 7);
  const channels = (asc[1] >> 3) & 0x0f;
  if (objectType === 31 || idx === 15) throw new Error('Extended AudioSpecificConfig not supported');
  return { objectType, sampleRate: AAC_SAMPLE_RATES[idx], channels };
}

export interface AdtsFrame {
  /** Raw AAC payload (ADTS header and CRC stripped). A view into the input buffer. */
  data: Uint8Array;
  objectType: number;
  sampleRate: number;
  channels: number;
}

/**
 * Iterate the ADTS frames in `buf`. Yields raw access units (header removed).
 * Stops at the first incomplete frame; returns how many bytes were consumed via
 * the `consumed` field of the optional state object (for streaming use).
 */
export function* parseAdts(buf: Uint8Array, state: { consumed: number } = { consumed: 0 }): Generator<AdtsFrame> {
  let o = 0;
  while (o + 7 <= buf.length) {
    if (buf[o] !== 0xff || (buf[o + 1] & 0xf6) !== 0xf0) throw new Error(`ADTS sync lost at byte ${o}`);
    const protectionAbsent = buf[o + 1] & 0x01;
    const profile = buf[o + 2] >> 6; // objectType - 1
    const idx = (buf[o + 2] >> 2) & 0x0f;
    const channels = ((buf[o + 2] & 0x01) << 2) | (buf[o + 3] >> 6);
    const frameLength = ((buf[o + 3] & 0x03) << 11) | (buf[o + 4] << 3) | (buf[o + 5] >> 5);
    const rawBlocks = buf[o + 6] & 0x03;
    if (rawBlocks !== 0) throw new Error('ADTS frames with multiple raw data blocks are not supported');
    if (o + frameLength > buf.length) break;
    const headerLen = protectionAbsent ? 7 : 9;
    yield {
      data: buf.subarray(o + headerLen, o + frameLength),
      objectType: profile + 1,
      sampleRate: AAC_SAMPLE_RATES[idx],
      channels,
    };
    o += frameLength;
    state.consumed = o;
  }
}
