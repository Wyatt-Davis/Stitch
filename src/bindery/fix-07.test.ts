import assert from "node:assert/strict";
import test from "node:test";
import { chooseOutputFormat, type SourceFormat } from "../../packages/engine/src/defaults.ts";

function files(sampleRate: number, count: number, durationSeconds: number): SourceFormat[] {
  return Array.from({ length: count }, () => ({ sampleRate, channels: 1, durationSeconds }));
}

test("one file each at 8/11.025/16/22.05/48 kHz gives 48 kHz", () => {
  const sources = [8000, 11025, 16000, 22050, 48000].map((sampleRate) => ({ sampleRate, channels: 1 as const, durationSeconds: 60 }));
  assert.equal(chooseOutputFormat(sources).sampleRate, 48000);
});

test("2×22.05 kHz plus 2×44.1 kHz, all the same length, gives 44.1 kHz", () => {
  const sources = [...files(22050, 2, 60), ...files(44100, 2, 60)];
  assert.equal(chooseOutputFormat(sources).sampleRate, 44100);
});

test("6×44.1 kHz plus 2×22.05 kHz gives 44.1 kHz", () => {
  const sources = [...files(44100, 6, 60), ...files(22050, 2, 60)];
  assert.equal(chooseOutputFormat(sources).sampleRate, 44100);
});

test("a 10-hour 22.05 kHz file plus a 1-minute 44.1 kHz intro gives 22.05 kHz", () => {
  const sources = [...files(22050, 1, 10 * 60 * 60), ...files(44100, 1, 60)];
  assert.equal(chooseOutputFormat(sources).sampleRate, 22050);
});
