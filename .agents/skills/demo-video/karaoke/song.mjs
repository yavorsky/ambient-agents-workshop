#!/usr/bin/env node
// Generates the karaoke song: one call to a Lyria music model on the Gemini API, with the video's length, the style
// and the lyrics in order, each line at its time. Lyria has no lyrics field: they go in the prompt, and it may not
// sing them exactly as written (lyrics.mjs align measures what it sang).
//
//   song.mjs <lyrics.json> <out_dir> [--dry-run] [--seconds N] [--attempts N]
//
// Writes <out_dir>/track.<mp3|wav>, prompt.txt, caption.txt (the model's text part: its plan of the song) and
// response.json (without the audio). --dry-run prints the prompt and sends nothing. One attempt by default: an answer
// without audio exits 1 with the reason; change the lyrics or style before trying again.
//
// Env (also read from ./.env):
//   GEMINI_API_KEY         required; a key from https://aistudio.google.com/apikey (music generation is paid)
//   LV_MUSIC_MODEL         default lyria-3.5 (full song); lyria-3-clip-preview is a cheaper 30-second clip
//   LV_MUSIC_API_URL       default https://generativelanguage.googleapis.com/v1beta (any proxy with the same API)
//   LV_MUSIC_DAILY_LIMIT   paid calls per key per UTC day on this machine, default 3; 0 turns the guard off
// The daily limit is a local guard against an agent calling in a loop, not a quota: Google bills every call that
// reaches it. Its ledger, $XDG_CACHE_HOME (or ~/.cache)/demo-video/song-usage.json, keeps a hash of the key only.
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { audioFile, check, config, keyId, loadEnv, loadLyrics, parseSong, reserve, songPrompt, songRequest, withoutAudio } from './lib.mjs';

loadEnv();
const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'dry-run': { type: 'boolean' }, seconds: { type: 'string' }, attempts: { type: 'string', default: '1' } },
});
const [lyricsPath, outDir] = positionals;
const attempts = Number(opts.attempts);
if (!lyricsPath || !outDir) {
  console.error('usage: song.mjs <lyrics.json> <out_dir> [--dry-run] [--seconds N] [--attempts N]');
  process.exit(1);
}

const cfg = config();
const { spec, timeline } = loadLyrics(lyricsPath);
const { errors } = check(spec, timeline.duration);
if (!String(spec.style ?? '').trim()) errors.push('no "style"');
if (errors.length) fail(`fix lyrics.json first (lyrics.mjs check):\n${errors.join('\n')}`);
const seconds = Number(opts.seconds ?? Math.ceil(timeline.duration - 0.01));
const prompt = songPrompt(spec, seconds);
const url = `${cfg.apiUrl}/models/${cfg.model}:generateContent`;
console.log(`${cfg.model} @ ${cfg.apiUrl}, ${seconds}s, ${prompt.length} chars:\n${prompt}\n`);
if (opts['dry-run']) process.exit(0);
if (!cfg.apiKey) fail('GEMINI_API_KEY is not set (in the environment or ./.env); get one at https://aistudio.google.com/apikey');

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'prompt.txt'), `${prompt}\n`);
let resp;
let song;
for (let attempt = 1; attempt <= attempts; attempt++) {
  const used = await countCall(keyId(cfg.apiKey), cfg.dailyLimit).catch((e) => fail(e.message));
  const limit = cfg.dailyLimit > 0 ? `; call ${used} of ${cfg.dailyLimit} today for this key` : '';
  console.log(`calling ${cfg.model} (attempt ${attempt}/${attempts}${limit})…`);
  resp = await call(url, songRequest(prompt), cfg.apiKey);
  writeFileSync(join(outDir, 'response.json'), `${JSON.stringify(withoutAudio(resp), null, 1)}\n`);
  song = parseSong(resp);
  if (song.audio) break;
  const why = song.blocked ? `prompt blocked: ${song.blocked}` : `no audio (finish reason: ${song.reasons.join(', ') || 'none'})`;
  if (attempt === attempts || song.blocked) fail(`${why}; see ${join(outDir, 'response.json')}`);
  console.log(`${why}; asking again`);
}
const [ext, bytes] = audioFile(song.audio, song.mime);
const track = join(outDir, `track.${ext}`);
writeFileSync(track, bytes);
if (song.texts.length) writeFileSync(join(outDir, 'caption.txt'), `${song.texts.join('\n').trim()}\n`);
const got = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', track], { encoding: 'utf8' }).trim());
console.log(`wrote ${track} (${song.mime || ext}, ${bytes.length} bytes, ${got.toFixed(2)}s for ${seconds}s asked; model ${resp.modelVersion ?? cfg.model})`);
if (Math.abs(got - seconds) > 2) console.log(`note: ${got.toFixed(1)}s, not ${seconds}s; karaoke.mjs --song cuts it at the video's end or leaves the tail silent`);
if (song.texts.length) console.log(`caption: ${song.texts.join(' ').trim().slice(0, 600)}`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function call(endpoint, body, apiKey) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok) fail(`HTTP ${res.status} from ${endpoint}: ${text.slice(0, 2000)}`);
  return JSON.parse(text);
}

/** Counts this call in the ledger under a lock file, before anything is sent; exits when today's calls are spent. */
async function countCall(key, limit) {
  const cache = process.env.XDG_CACHE_HOME;
  const dir = join(cache && isAbsolute(cache) ? cache : join(homedir(), '.cache'), 'demo-video');
  const ledgerFile = join(dir, 'song-usage.json');
  const lock = `${ledgerFile}.lock`;
  mkdirSync(dir, { recursive: true });
  for (let waited = 0; ; waited += 100) {
    try {
      closeSync(openSync(lock, 'wx', 0o600));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() - statSync(lock, { throwIfNoEntry: false })?.mtimeMs > 60_000) rmSync(lock, { force: true }); // left by a crash
      if (waited > 30_000) throw new Error(`another run holds ${lock}; delete it if none is running`);
      await sleep(100);
    }
  }
  // Errors are thrown, not process.exit()ed, so the finally below always releases the lock.
  const corrupt = `the song usage ledger ${ledgerFile} is unreadable or corrupt, so today's count is unknown; fix or delete it`;
  try {
    let ledger = { calls: {} };
    try {
      ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(corrupt);
    }
    let result;
    try {
      result = reserve(ledger, key, new Date(), limit);
    } catch {
      throw new Error(corrupt);
    }
    if (result.refused) throw new Error(`daily limit reached: ${limit} song calls today for this key on this machine (resets 00:00 UTC; LV_MUSIC_DAILY_LIMIT sets it). Nothing was sent.`);
    writeFileSync(`${ledgerFile}.tmp`, `${JSON.stringify(result.ledger, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${ledgerFile}.tmp`, ledgerFile);
    return result.used;
  } finally {
    rmSync(lock, { force: true });
  }
}
