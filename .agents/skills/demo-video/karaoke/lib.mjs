// Karaoke mode: everything that is pure (no ffmpeg, browser or network), so it can be tested on its own.
// lyrics.mjs, song.mjs and karaoke.mjs are the commands; this file is what they share.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// ---- Settings: env vars with defaults. The scripts read .env from the current directory when it exists. ----

export function loadEnv(file = '.env') {
  if (existsSync(file)) process.loadEnvFile(file); // never overrides a variable that is already set
}

export function config(env = process.env) {
  return {
    apiKey: env.GEMINI_API_KEY || '',
    model: env.LV_MUSIC_MODEL || 'lyria-3.5',
    apiUrl: (env.LV_MUSIC_API_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
    dailyLimit: env.LV_MUSIC_DAILY_LIMIT === undefined || env.LV_MUSIC_DAILY_LIMIT === '' ? 3 : Number(env.LV_MUSIC_DAILY_LIMIT),
    whisper: env.LV_WHISPER_BIN || 'whisper',
    whisperModel: env.LV_WHISPER_MODEL || 'turbo',
    language: env.LV_WHISPER_LANGUAGE || 'en',
  };
}

// ---- lyrics.json ----

export const MIN_LINE_S = 1.2; // shorter lines can't be sung or read
export const LONG_LINE_S = 8;
export const MAX_CHARS = 56; // one pill at 40 px
export const LONG_CHARS = 42;
// Syllables per second (fast above the first, too fast above the second). Sung lines hold notes; rap runs 4-6 a second.
export const SYLLABLE_RATES = { sung: [4, 5.5], rapped: [6, 7.5] };

/** { spec, dir, timeline } for a lyrics.json; its "timeline" path is relative to the file. */
export function loadLyrics(path) {
  const file = resolve(path);
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  if (!spec.timeline) throw new Error(`${file}: needs "timeline" (the <video>.timeline.json compose.sh wrote)`);
  const dir = dirname(file);
  const timeline = JSON.parse(readFileSync(resolve(dir, spec.timeline), 'utf8'));
  return { spec, dir, file, timeline };
}

/** A line's display words, as lyric.html splits them. */
export const words = (text) => String(text).trim().split(/\s+/).filter(Boolean);

/** Rough English syllable count: vowel groups, minus a silent final e. Digits count one each. */
export function syllables(word) {
  const lower = word.toLowerCase();
  const digits = (lower.match(/\d/g) ?? []).length;
  const w = lower.replace(/[^a-z]/g, '');
  if (!w) return digits;
  let n = (w.match(/[aeiouy]+/g) ?? []).length;
  if (w.endsWith('e') && n > 1 && !/(le|ee|ye)$/.test(w)) n -= 1;
  return Math.max(n, 1) + digits;
}

/** { errors, warnings, rows } for a lyrics spec against the video's length. */
export function check(spec, duration) {
  const errors = [];
  const warnings = [];
  const rows = [];
  const lines = spec.lines ?? [];
  if (!lines.length) errors.push('no lines');
  if (!String(spec.style ?? '').trim()) warnings.push('no "style": song.mjs needs one (genre, tempo, voice, instruments, how it opens and ends)');
  if (spec.band !== undefined && !['top', 'bottom'].includes(spec.band)) errors.push(`band ${JSON.stringify(spec.band)}: use "top" or "bottom"`);
  const delivery = spec.delivery ?? 'sung';
  if (!SYLLABLE_RATES[delivery]) errors.push(`delivery ${JSON.stringify(delivery)}: use "sung" or "rapped"`);
  const [fast, tooFast] = SYLLABLE_RATES[delivery] ?? SYLLABLE_RATES.sung;
  let prevEnd = 0;
  lines.forEach((ln, idx) => {
    const i = idx + 1;
    const { t0, t1 } = ln;
    const text = String(ln.text ?? '').trim();
    if (typeof t0 !== 'number' || typeof t1 !== 'number') return errors.push(`line ${i}: t0 and t1 must be numbers (video seconds)`);
    if (!text || text.includes('\n')) return errors.push(`line ${i}: text must be one non-empty line`);
    const dur = t1 - t0;
    const syl = words(text).reduce((n, w) => n + syllables(w), 0);
    const rate = dur > 0 ? syl / dur : Infinity;
    rows.push({ i, t0, t1, words: words(text).length, syl, rate, text });
    if (t0 < 0 || t1 > duration + 0.05) errors.push(`line ${i}: ${t0.toFixed(2)}-${t1.toFixed(2)} is outside the video (0-${duration.toFixed(2)})`);
    if (t0 < prevEnd - 0.01) errors.push(`line ${i}: starts at ${t0.toFixed(2)}, before line ${i - 1} ends (${prevEnd.toFixed(2)})`);
    if (dur < MIN_LINE_S) errors.push(`line ${i}: ${dur.toFixed(2)}s is too short to sing (min ${MIN_LINE_S}s)`);
    else if (dur > LONG_LINE_S) warnings.push(`line ${i}: ${dur.toFixed(1)}s is long for one line; split it`);
    if (text.length > MAX_CHARS) errors.push(`line ${i}: ${text.length} characters won't fit one pill (max ${MAX_CHARS})`);
    else if (text.length > LONG_CHARS) warnings.push(`line ${i}: ${text.length} characters; shorter lines read and sing better`);
    if (rate > tooFast) errors.push(`line ${i}: ${syl} syllables in ${dur.toFixed(1)}s (${rate.toFixed(1)}/s) is too fast (${delivery}); cut words or give it time`);
    else if (rate > fast) warnings.push(`line ${i}: ${rate.toFixed(1)} syllables/s is fast for ${delivery} lines; aim for ${fast} or less`);
    prevEnd = Math.max(prevEnd, t1);
  });
  return { errors, warnings, rows };
}

/** Printable lines: every beat with its span in the video, and its captions and cards. */
export function beats(timeline) {
  const out = [`duration ${timeline.duration.toFixed(2)}s`];
  if (!timeline.captions_drawn) out.push('(recorded with --no-captions: none of these captions is on screen; the lyrics carry them)');
  for (const b of timeline.beats) {
    out.push(`${b.start.toFixed(2).padStart(6)}-${b.end.toFixed(2).padStart(6)}  ${b.id}`);
    for (const c of b.captions) out.push(`    ${c.t0.toFixed(2).padStart(6)}-${c.t1.toFixed(2).padStart(6)}  ${c.kind === 'card' ? 'card: ' : ''}${c.text}`);
  }
  return out;
}

// ---- Aligning the lyrics to what the song sings (whisper word timestamps) ----

// Whisper gives the instrumental gap before a line to its first word ("Its" 25.76-27.08 when sung at about 26.8):
// a first word longer than this keeps its end and loses the rest of its start.
export const FIRST_WORD_BASE_S = 0.3;
export const FIRST_WORD_S_PER_SYLLABLE = 0.25;

/** Lowercase word tokens for matching: apostrophes dropped, hyphenated words split. */
export function tokens(text) {
  return text.toLowerCase().replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
}

/** [[start, end, token]] from whisper's word-timestamp JSON. */
export function heardWords(whisper) {
  const out = [];
  for (const seg of whisper.segments ?? []) {
    for (const w of seg.words ?? []) for (const t of tokens(w.word)) out.push([Number(w.start), Number(w.end), t]);
  }
  return out;
}

/** Longest-common-subsequence matching of two token lists, as opcodes like Python's difflib: [op, i1, i2, j1, j2]. */
export function opcodes(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  const ops = [];
  let i = 0;
  let j = 0;
  const gap = (i2, j2) => {
    if (i < i2 && j < j2) ops.push(['replace', i, i2, j, j2]);
    else if (i < i2) ops.push(['delete', i, i2, j, j]);
    else if (j < j2) ops.push(['insert', i, i, j, j2]);
  };
  for (const [pi, pj] of pairs) {
    gap(pi, pj);
    const last = ops.at(-1);
    if (last?.[0] === 'equal' && last[2] === pi && last[4] === pj) {
      last[2]++;
      last[4]++;
    } else ops.push(['equal', pi, pi + 1, pj, pj + 1]);
    i = pi + 1;
    j = pj + 1;
  }
  gap(n, m);
  return ops;
}

/**
 * Where each lyric line was sung: { t0, t1, match, words, heard }, or null when it was not found.
 * Lyric and heard tokens are matched in order; a substitution times a word but does not count toward "match"
 * (the share of the line's tokens heard exactly). A line with no word heard exactly is not found, so ad-libs never
 * stand in for it. "words" holds [start, end] per display word, or null.
 */
export function align(lines, heard) {
  const lyric = [];
  lines.forEach((ln, li) => words(ln.text).forEach((w, wi) => tokens(w).forEach((tok) => lyric.push([li, wi, tok]))));
  const hit = new Map(); // lyric token index -> [heard token index, exact]
  for (const [op, i1, i2, j1, j2] of opcodes(lyric.map((x) => x[2]), heard.map((x) => x[2]))) {
    if (op !== 'equal' && op !== 'replace') continue;
    // A substitution maps in proportion, so a merged or split word ("check in" heard as "checking") still gets a time.
    for (let k = 0; k < i2 - i1; k++) hit.set(i1 + k, [j1 + Math.floor((k * (j2 - j1)) / (i2 - i1)), op === 'equal']);
  }
  const round = (x) => Math.round(x * 1000) / 1000;
  return lines.map((ln, li) => {
    const idx = lyric.flatMap((x, k) => (x[0] === li ? [k] : []));
    const found = idx.filter((k) => hit.has(k)).map((k) => hit.get(k));
    if (!found.some(([, exact]) => exact)) return null;
    const display = words(ln.text);
    const spans = display.map((_, wi) => {
      const js = idx.filter((k) => lyric[k][1] === wi && hit.has(k)).map((k) => hit.get(k)[0]);
      return js.length ? [round(heard[Math.min(...js)][0]), round(heard[Math.max(...js)][1])] : null;
    });
    if (spans[0]) {
      const cap = FIRST_WORD_BASE_S + FIRST_WORD_S_PER_SYLLABLE * syllables(display[0]);
      spans[0][0] = Math.max(spans[0][0], round(spans[0][1] - cap));
    }
    const timed = spans.filter(Boolean);
    const js = found.map(([j]) => j);
    return {
      t0: timed[0][0],
      t1: Math.max(...timed.map((w) => w[1])),
      match: round(found.filter(([, exact]) => exact).length / idx.length),
      words: spans,
      heard: heard.slice(Math.min(...js), Math.max(...js) + 1).map((x) => x[2]).join(' '),
    };
  });
}

// ---- Drawing: when each line shows and how its sung colour wipes across it ----

export const LEAD = 0.7; // a line appears this long before it is sung
export const TAIL = 0.4; // and stays this long after
export const FADE = 0.25;
export const RISE = 14; // px a line rises as it appears from nothing
export const EDGE_WORD_S = 0.25; // a word whisper missed at a line's start or end gets this long

/** [start, end] per word. Known times are kept; each run of unknown words shares the gap around it by word length. */
export function wordTimes(t0, t1, words, known) {
  const n = words.length;
  const out = known ? known.map((w) => (w ? [...w] : null)) : Array(n).fill(null);
  const anyKnown = out.some(Boolean);
  for (let i = 0; i < n; ) {
    if (out[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !out[j]) j++;
    let a = i > 0 ? out[i - 1][1] : t0;
    let b = j < n ? out[j][0] : t1;
    if (anyKnown && i === 0) a = b - EDGE_WORD_S * (j - i);
    if (anyKnown && j === n) b = a + EDGE_WORD_S * (j - i);
    b = Math.max(a, b);
    const weights = words.slice(i, j).map((w) => Math.max(w.length, 1));
    const total = weights.reduce((s, x) => s + x, 0);
    let t = a;
    for (let k = i; k < j; k++) {
      const d = ((b - a) * weights[k - i]) / total;
      out[k] = [t, t + d];
      t += d;
    }
    i = j;
  }
  return out;
}

/** Knots for the wipe: each word lights from its left to its right edge over its time; time never runs backwards. */
export function wipeKnots(times, xs) {
  const kt = [];
  const kx = [];
  let last = -Infinity;
  times.forEach(([s0, e0], k) => {
    const s = Math.max(s0, last);
    const e = Math.max(e0, s);
    kt.push(s, e);
    kx.push(xs[k][0], xs[k][1]);
    last = e;
  });
  return { kt, kx };
}

/** Linear interpolation like numpy.interp: clamps outside the knots. */
export function interp(t, kt, kx) {
  if (t <= kt[0]) return kx[0];
  if (t >= kt.at(-1)) return kx.at(-1);
  let i = 1;
  while (kt[i] < t) i++;
  const span = kt[i] - kt[i - 1];
  return span <= 0 ? kx[i] : kx[i - 1] + ((t - kt[i - 1]) / span) * (kx[i] - kx[i - 1]);
}

export const ease = (p) => {
  const x = Math.min(Math.max(p, 0), 1);
  return x * x * (3 - 2 * x);
};

/** Show windows for every line, sorted by when it is sung: never on screen while the previous line is still sung. */
export function schedule(lines, duration) {
  const out = [...lines].sort((a, b) => a.t0 - b.t0);
  out.forEach((ln, i) => {
    ln.show0 = Math.max(ln.t0 - LEAD, i ? out[i - 1].t1 : 0, 0);
  });
  out.forEach((ln, i) => {
    const next = i + 1 < out.length ? out[i + 1].show0 : Infinity;
    ln.show1 = Math.min(ln.t1 + TAIL, next + FADE, duration);
    ln.rise = i === 0 || out[i - 1].show1 < ln.show0;
  });
  return out;
}

/** What to draw at time t: [{ i, alpha, dy, wipe }] for the lines on screen (wipe in px from the line's left edge). */
export function frameState(lines, t) {
  return lines.flatMap((ln) => {
    if (t < ln.show0 || t > ln.show1) return [];
    const fadeIn = ease((t - ln.show0) / FADE);
    const alpha = Math.min(fadeIn, ease((ln.show1 - t) / FADE));
    return [{ i: ln.i, alpha: Math.round(alpha * 100) / 100, dy: ln.rise ? Math.round((1 - fadeIn) * RISE) : 0, wipe: Math.round(interp(t, ln.kt, ln.kx)) }];
  });
}

// ---- The song: one generateContent call to a Lyria model on the Gemini API ----

const mmss = (t) => {
  // Lyria starts a line within about half a second of the time it is given, so round rather than floor.
  const s = Math.round(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** The prompt: the length first (Lyria follows the length only there), then the style, then each line at its time. */
export function songPrompt(spec, seconds) {
  const lines = spec.lines.map((ln) => `[${mmss(ln.t0)}] ${ln.text.trim()}`).join('\n');
  return (
    `Create a ${seconds}-second track. ${String(spec.style).trim()}\n` +
    `Vocals ${spec.delivery === 'rapped' ? 'rap' : 'sing'} only these lyrics, in this order, ` +
    'each line starting at the time shown (minutes:seconds), ' +
    `every word clear; instrumental between lines and after the last one:\n${lines}`
  );
}

export const songRequest = (prompt) => ({
  contents: [{ role: 'user', parts: [{ text: prompt }] }],
  generationConfig: { responseModalities: ['AUDIO', 'TEXT'] },
});

/** { audio (Buffer or null), mime, texts, reasons, blocked } from a generateContent response. */
export function parseSong(resp) {
  let audio = null;
  let mime = '';
  const texts = [];
  for (const cand of resp.candidates ?? []) {
    for (const part of cand.content?.parts ?? []) {
      if (part.inlineData && !audio) {
        audio = Buffer.from(part.inlineData.data, 'base64');
        mime = part.inlineData.mimeType ?? '';
      } else if (part.text) texts.push(part.text);
    }
  }
  const reasons = (resp.candidates ?? []).map((c) => c.finishReason || 'unspecified');
  return { audio, mime, texts, reasons, blocked: resp.promptFeedback?.blockReason ?? null };
}

/** [extension, bytes] from the magic bytes, else the mime type; raw PCM (audio/L16) is wrapped as WAV. */
export function audioFile(raw, mime = '') {
  const sync = raw.length > 1 && raw[0] === 0xff && (raw[1] & 0xe0) === 0xe0; // MPEG frame sync
  if (raw.subarray(0, 3).toString('latin1') === 'ID3' || (sync && ((raw[1] >> 1) & 3) === 1)) return ['mp3', raw];
  if (sync && ((raw[1] >> 1) & 3) === 0) return ['aac', raw];
  for (const [magic, ext] of [['RIFF', 'wav'], ['fLaC', 'flac'], ['OggS', 'ogg']]) {
    if (raw.subarray(0, 4).toString('latin1') === magic) return [ext, raw];
  }
  const m = mime.toLowerCase();
  if (m.startsWith('audio/l16') || m.startsWith('audio/pcm')) {
    const rate = Number(m.match(/rate=(\d+)/)?.[1] ?? 24000);
    const channels = Number(m.match(/channels=(\d+)/)?.[1] ?? 1);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0, 'latin1');
    h.writeUInt32LE(36 + raw.length, 4);
    h.write('WAVEfmt ', 8, 'latin1');
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(channels, 22);
    h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * channels * 2, 28);
    h.writeUInt16LE(channels * 2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36, 'latin1');
    h.writeUInt32LE(raw.length, 40);
    return ['wav', Buffer.concat([h, raw])];
  }
  throw new Error(`unrecognised audio (${mime || 'no mime type'}, starts ${raw.subarray(0, 8).toString('hex')})`);
}

/** The response with each audio payload replaced by its length, to keep next to the track. */
export function withoutAudio(resp) {
  const out = structuredClone(resp);
  for (const cand of out.candidates ?? []) {
    for (const part of cand.content?.parts ?? []) {
      if (part.inlineData) part.inlineData.data = `<${String(part.inlineData.data ?? '').length} base64 chars removed>`;
    }
  }
  return out;
}

// ---- Daily limit on paid song calls (a local guard against loops, not a server quota) ----

/** What the ledger stores for an API key: a short hash, never the key. */
export const keyId = (apiKey) => createHash('sha256').update(apiKey).digest('hex').slice(0, 16);

/**
 * Counts one call for the key on the UTC day of `now`. Returns { ledger, used } with the new ledger to write, or
 * { refused } when the key already made `limit` calls that day. limit 0 means no limit. Old days are dropped.
 */
export function reserve(ledger, key, now, limit) {
  const day = now.toISOString().slice(0, 10);
  const calls = {};
  for (const [k, times] of Object.entries(ledger.calls ?? {})) {
    if (!Array.isArray(times)) throw new Error('corrupt ledger');
    const kept = times.filter((t) => typeof t === 'string' && t.startsWith(day));
    if (kept.length) calls[k] = kept;
  }
  const mine = calls[key] ?? [];
  if (limit > 0 && mine.length >= limit) return { refused: true, used: mine.length };
  calls[key] = [...mine, now.toISOString()];
  return { ledger: { calls }, used: calls[key].length };
}
