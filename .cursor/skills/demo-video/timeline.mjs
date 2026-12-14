#!/usr/bin/env node
// Writes <video>.timeline.json after compose.sh: each beat's span in the final video and every caption and card it
// showed (or, recorded with --no-captions, would have shown), in video seconds. Karaoke mode writes its lyrics from it.
// Usage (compose.sh runs it): node timeline.mjs video/launch.mp4 01-calm 02-storm …
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const round = (x) => Math.round(x * 100) / 100;

/**
 * One beat's entry. `marks` are record.mjs's marks; the beat was cut from its "start" mark for `length` seconds and
 * placed at `offset` in the video. A caption lasts until the next caption (caption('') ends it) or the beat's end.
 */
export function beatEntry(id, marks, offset, length) {
  const start = marks.find((m) => m.label === 'start')?.t ?? 0;
  const shown = marks.filter((m) => m.label === 'caption' || m.label === 'card').sort((a, b) => a.t - b.t);
  const captions = [];
  shown.forEach((m, i) => {
    if (!m.text) return;
    const t0 = Math.max(m.t - start, 0);
    const t1 = Math.min((shown[i + 1]?.t ?? Infinity) - start, length);
    if (t1 - t0 > 0.05) captions.push({ t0: round(offset + t0), t1: round(offset + t1), text: m.text, ...(m.label === 'card' && { kind: 'card' }) });
  });
  const hidden = shown.some((m) => m.label === 'caption' && m.drawn === false);
  return { id, start: round(offset), end: round(offset + length), captions, hidden };
}

const seconds = (file) =>
  Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim());

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [out, ...ids] = process.argv.slice(2);
  if (!out || !ids.length) {
    console.error('usage: timeline.mjs <video.mp4> <beat> …');
    process.exit(1);
  }
  let offset = 0;
  const beats = ids.map((id) => {
    const marks = JSON.parse(readFileSync(`video/raw/${id}.marks.json`, 'utf8'));
    const length = seconds(`video/segments/${id}.mp4`);
    const entry = beatEntry(id, marks, offset, length);
    offset += length;
    return entry;
  });
  const timeline = {
    duration: round(seconds(out)),
    captions_drawn: !beats.some((b) => b.hidden),
    beats: beats.map(({ hidden, ...b }) => b),
  };
  writeFileSync(`${out}.timeline.json`, `${JSON.stringify(timeline, null, 1)}\n`);
  console.log(`→ ${out}.timeline.json (${beats.length} beats, ${beats.reduce((n, b) => n + b.captions.length, 0)} captions)`);
}
