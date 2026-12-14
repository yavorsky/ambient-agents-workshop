#!/usr/bin/env node
// Karaoke lyrics: list the beats to write from, check lyrics.json, and align it to what the song really sings.
//
//   lyrics.mjs beats <video.mp4.timeline.json>   every beat and caption in video seconds (compose.sh writes the file)
//   lyrics.mjs check <lyrics.json>               timing against the video and singability; exits 1 on an error
//   lyrics.mjs align <lyrics.json> <track.mp3>   runs whisper on the track (cut to the video's length), matches the
//                                                words it heard to the lyrics, and writes each line's "sung" times
//                                                into lyrics.json. Give whisper's .json instead of audio to skip it.
//
// lyrics.json (paths relative to it):
//   { "timeline": "launch.mp4.timeline.json",
//     "style": "Cinematic progressive electronic …",   // song.mjs: sound only, never an artist, song or film name
//     "delivery": "sung",                              // or "rapped": faster lines pass, the song asks for rap
//     "band": "bottom",                                // karaoke.mjs: "bottom" or "top"; "dx"/"dy" nudge it
//     "lines": [{ "t0": 4.0, "t1": 7.2, "text": "Sixty events and every one wakes" }] }   // video seconds, in order
//
// Env: LV_WHISPER_BIN (default whisper), LV_WHISPER_MODEL (default turbo), LV_WHISPER_LANGUAGE (default en).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { align, beats, check, config, heardWords, loadEnv, loadLyrics, tokens } from './lib.mjs';

loadEnv();
const [cmd, ...args] = process.argv.slice(2);
const usage = () => {
  console.error('usage: lyrics.mjs beats <timeline.json> | check <lyrics.json> | align <lyrics.json> <track.mp3|whisper.json>');
  process.exit(1);
};

if (cmd === 'beats' && args[0]) {
  console.log(beats(JSON.parse(readFileSync(args[0], 'utf8'))).join('\n'));
} else if (cmd === 'check' && args[0]) {
  const { spec, timeline } = loadLyrics(args[0]);
  const { errors, warnings, rows } = check(spec, timeline.duration);
  for (const r of rows) {
    console.log(`${String(r.i).padStart(3)}  ${r.t0.toFixed(2).padStart(6)}-${r.t1.toFixed(2).padStart(6)}  ${String(r.words).padStart(2)} words ${String(r.syl).padStart(2)} syl ${r.rate.toFixed(1).padStart(4)}/s  ${r.text}`);
  }
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  console.log(`${rows.length} lines, ${timeline.duration.toFixed(2)}s video: ${errors.length} errors, ${warnings.length} warnings`);
  process.exit(errors.length ? 1 : 0);
} else if (cmd === 'align' && args[1]) {
  const { spec, file, timeline } = loadLyrics(args[0]);
  const whisperJson = extname(args[1]) === '.json' ? resolve(args[1]) : listen(resolve(args[1]), timeline.duration);
  const heard = heardWords(JSON.parse(readFileSync(whisperJson, 'utf8')));
  const results = align(spec.lines, heard);
  let total = 0;
  let exact = 0;
  const offsets = [];
  spec.lines.forEach((ln, k) => {
    const r = results[k];
    const n = tokens(ln.text).length;
    total += n;
    const head = `${String(k + 1).padStart(3)}  planned ${ln.t0.toFixed(2).padStart(6)}-${ln.t1.toFixed(2).padStart(6)}`;
    if (!r) {
      delete ln.sung;
      console.log(`${head}  not found        ${ln.text}`);
      return;
    }
    ln.sung = r;
    exact += Math.round(r.match * n);
    offsets.push(Math.abs(r.t0 - ln.t0));
    const off = r.t0 - ln.t0;
    console.log(`${head}  sung ${r.t0.toFixed(2).padStart(6)}-${r.t1.toFixed(2).padStart(6)}  ${`${Math.round(r.match * 100)}%`.padStart(4)}  ${off >= 0 ? '+' : ''}${off.toFixed(2)}s  ${ln.text}\n${' '.repeat(49)}heard: ${r.heard}`);
  });
  spec.aligned = { from: whisperJson, word_recall: Math.round((exact / Math.max(total, 1)) * 1000) / 1000 };
  writeFileSync(file, `${JSON.stringify(spec, null, 1)}\n`);
  offsets.sort((a, b) => a - b);
  const median = offsets.length ? offsets[Math.floor((offsets.length - 1) / 2)] : NaN;
  console.log(`words heard exactly ${exact}/${total} (${Math.round((exact / Math.max(total, 1)) * 100)}%); lines found ${offsets.length}/${results.length}; median |start offset| ${median.toFixed(2)}s; heard ${heard.length} words in all`);
  console.log(`wrote sung times into ${file}`);
} else usage();

/** Transcribes the track with word times, cut to the video's length (past it whisper hears repeats and outros). */
function listen(track, duration) {
  const { whisper, whisperModel, language } = config();
  const dir = join(dirname(track), 'heard');
  mkdirSync(dir, { recursive: true });
  const cut = join(dir, `${basename(track, extname(track))}.wav`);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', track, '-t', String(duration), '-ac', '1', '-ar', '16000', cut]);
  console.log(`whisper (${whisperModel}, ${language}) on ${cut}…`);
  try {
    // No --initial_prompt: it would bias the transcript toward the lyrics and hide what was really sung.
    execFileSync(whisper, [cut, '--model', whisperModel, '--language', language, '--word_timestamps', 'True', '--output_format', 'json', '--output_dir', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`${whisper} not found: install openai-whisper (brew install openai-whisper, or pipx install openai-whisper) or set LV_WHISPER_BIN`);
    throw e;
  }
  const out = cut.replace(/\.wav$/, '.json');
  if (!existsSync(out)) throw new Error(`whisper wrote no ${out}`);
  return out;
}
