#!/usr/bin/env node
// Burns karaoke lyrics over the composed video: the line being sung in a pill, its words lighting up as they are sung,
// and with --song, the song as the soundtrack.
//
//   karaoke.mjs <lyrics.json> <in.mp4> <out.mp4> [--planned] [--song track.mp3] [--page-db N] [--fade-out S]
//
// Words light on their "sung" times (lyrics.mjs align), else evenly over each line's planned t0-t1; --planned
// ignores "sung". A line appears 0.7 s before it is sung (never while the previous one is still sung), stays 0.4 s
// after, and crossfades into the next. On a video recorded with --no-captions the pill sits where the captions would
// ("band" defaults to "bottom"); with captions drawn it defaults to "top", and "bottom" sits just above them.
// "dx"/"dy" nudge it, for all lines or one. The pills are karaoke/lyric.html, rendered by Playwright.
// --song lays the track under the video, cut at its end with a --fade-out (default 0.7 s), loudness -14 LUFS. The
// page's own audio is dropped unless --page-db keeps it, that many dB down (e.g. -18). Without --song the video's
// audio is copied as it is.
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { check, frameState, loadEnv, loadLyrics, schedule, wipeKnots, words as split, wordTimes } from './lib.mjs';

loadEnv();
const W = 1920;
const H = 1080;
const FPS = 30;
const CAPTION_BOTTOM = 56; // record.mjs draws its caption pill this far from the bottom…
const CAPTION_HEIGHT = 68; // …about this tall
const GAP = 16;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    planned: { type: 'boolean' },
    song: { type: 'string' },
    'page-db': { type: 'string' },
    'fade-out': { type: 'string', default: '0.7' },
  },
});
const [lyricsPath, input, output] = positionals;
if (!lyricsPath || !input || !output) {
  console.error('usage: karaoke.mjs <lyrics.json> <in.mp4> <out.mp4> [--planned] [--song track.mp3] [--page-db N] [--fade-out S]');
  process.exit(1);
}

const { spec, timeline } = loadLyrics(lyricsPath);
const { errors } = check(spec, timeline.duration);
if (errors.length) {
  console.error(`fix lyrics.json first (lyrics.mjs check):\n${errors.join('\n')}`);
  process.exit(1);
}
const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', input], { encoding: 'utf8' }));
const video = streams.streams.find((s) => s.codec_type === 'video');
const hasAudio = streams.streams.some((s) => s.codec_type === 'audio');
if (video.width !== W || video.height !== H) throw new Error(`${input} is ${video.width}x${video.height}; compose.sh makes ${W}x${H}`);
const duration = Number(streams.format.duration);
if (opts['page-db'] !== undefined && !hasAudio) throw new Error(`--page-db: ${input} has no audio`);

const drawn = timeline.captions_drawn;
const band = spec.band ?? (drawn ? 'top' : 'bottom');
const offset = band === 'top' ? { top: 40 } : { bottom: drawn ? CAPTION_BOTTOM + CAPTION_HEIGHT + GAP : CAPTION_BOTTOM };

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(pathToFileURL(fileURLToPath(new URL('lyric.html', import.meta.url))).href);
  const texts = spec.lines.map((ln) => ({ text: ln.text, dx: ln.dx ?? spec.dx ?? 0, dy: ln.dy ?? spec.dy ?? 0 }));
  const { boxes, clip } = await page.evaluate((arg) => window.setup(arg), { texts, offset });

  const lines = schedule(
    spec.lines.map((ln, i) => {
      const words = split(ln.text);
      let sung = opts.planned ? null : ln.sung;
      if (sung && sung.words?.length !== words.length) {
        console.log(`warning: ${JSON.stringify(ln.text)} changed after align; using its planned times`);
        sung = null;
      }
      const times = sung ? wordTimes(sung.t0, sung.t1, words, sung.words) : wordTimes(ln.t0, ln.t1, words);
      return { i, text: ln.text, t0: times[0][0], t1: times.at(-1)[1], ...wipeKnots(times, boxes[i]) };
    }),
    duration,
  );
  for (const ln of lines) console.log(`${ln.show0.toFixed(2).padStart(6)}-${ln.show1.toFixed(2).padStart(6)} shown, sung ${ln.t0.toFixed(2).padStart(6)}-${ln.t1.toFixed(2).padStart(6)}  ${ln.text}`);

  const ff = spawn('ffmpeg', ['-y', '-v', 'error', ...ffmpegArgs(clip.y)], { stdio: ['pipe', 'inherit', 'inherit'] });
  const exited = new Promise((done) => ff.on('close', done));
  const write = async (buf) => {
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  };
  const shot = () => page.screenshot({ clip, omitBackground: true });
  await page.evaluate(() => window.draw([]));
  const empty = await shot();
  const frames = Math.round(duration * FPS);
  let lastKey = '';
  let last = empty;
  let rendered = 0;
  for (let f = 0; f < frames; f++) {
    const state = frameState(lines, f / FPS);
    const key = JSON.stringify(state);
    if (key !== lastKey) {
      // Held notes and gaps repeat the previous frame; only frames that change are rendered.
      if (state.length) {
        await page.evaluate((s) => window.draw(s), state);
        last = await shot();
        rendered++;
      } else last = empty;
      lastKey = key;
    }
    await write(last);
  }
  ff.stdin.end();
  if ((await exited) !== 0) throw new Error('ffmpeg failed');
  console.log(`wrote ${output}: ${duration.toFixed(2)}s, ${lines.length} lines (${rendered} of ${frames} frames rendered)${opts.song ? `, song ${opts.song}` : ''}`);
} finally {
  await browser.close();
}

/** ffmpeg arguments: the video, the lyric band as a PNG stream laid over it at y, and the audio. */
function ffmpegArgs(y) {
  const inputs = ['-i', input, '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-'];
  const graph = [`[1:v]format=rgba[lyrics]`, `[0:v][lyrics]overlay=0:${y}:format=auto,format=yuv420p[v]`];
  let audio = hasAudio ? ['-map', '0:a', '-c:a', 'copy'] : [];
  if (opts.song) {
    inputs.push('-i', opts.song);
    const fade = Number(opts['fade-out']);
    graph.push(`[2:a]aresample=48000,apad,atrim=0:${duration},afade=t=out:st=${Math.max(duration - fade, 0)}:d=${fade}[song]`);
    if (opts['page-db'] !== undefined) {
      graph.push(`[0:a]aresample=48000,volume=${Number(opts['page-db'])}dB[page]`, `[song][page]amix=inputs=2:normalize=0:duration=first[mix]`);
    } else graph.push('[song]anull[mix]');
    graph.push('[mix]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[a]');
    audio = ['-map', '[a]', '-c:a', 'aac', '-b:a', '256k'];
  }
  return [...inputs, '-filter_complex', graph.join(';'), '-map', '[v]', ...audio, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(FPS), '-movflags', '+faststart', output];
}
