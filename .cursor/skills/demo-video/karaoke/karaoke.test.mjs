// node --test .ruler/skills/demo-video/karaoke/karaoke.test.mjs   (no browser, ffmpeg, whisper or network)
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { beatEntry } from '../timeline.mjs';
import {
  FIRST_WORD_BASE_S,
  FIRST_WORD_S_PER_SYLLABLE,
  EDGE_WORD_S,
  align,
  audioFile,
  beats,
  check,
  config,
  frameState,
  heardWords,
  interp,
  keyId,
  parseSong,
  reserve,
  schedule,
  songPrompt,
  wipeKnots,
  wordTimes,
} from './lib.mjs';

const spec = (lines, extra = {}) => ({ style: 'Hazy synth-rock', lines: lines.map(([t0, t1, text]) => ({ t0, t1, text })), ...extra });
const heard = (...words) => heardWords({ segments: [{ words: words.map(([start, end, w]) => ({ word: ` ${w}`, start, end })) }] });

describe('check', () => {
  test('a singable spec passes', () => {
    const { errors, warnings, rows } = check(spec([[1, 3.5, 'One list for every routine'], [4, 6.5, 'Event holds the signal']]), 10);
    assert.deepEqual([errors, warnings], [[], []]);
    assert.equal(rows.length, 2);
  });

  test('rejects overlaps, lines outside the video and unsingable speed', () => {
    const { errors } = check(
      spec([
        [1, 4, 'One list for every routine'],
        [3.5, 6, 'Overlaps the line before'],
        [6, 7.5, 'Scheduled routines automatically synchronise notifications'],
        [9, 12, 'Runs past the end'],
      ]),
      10,
    );
    assert.ok(errors.some((e) => e.includes('line 2') && e.includes('before line 1 ends')), errors.join('\n'));
    assert.ok(errors.some((e) => e.includes('line 3') && e.includes('too fast')), errors.join('\n'));
    assert.ok(errors.some((e) => e.includes('line 4') && e.includes('outside the video')), errors.join('\n'));
  });

  test('rejects an unknown band and warns without a style', () => {
    const { errors, warnings } = check({ band: 'middle', lines: [{ t0: 1, t1: 3, text: 'Hello there' }] }, 5);
    assert.ok(errors.some((e) => e.includes('band')));
    assert.ok(warnings.some((w) => w.includes('style')));
  });

  test('rapped lines may run faster than sung ones', () => {
    const line = [1, 2.9, 'Check-in, memory review, and a Gmail ping']; // 11 syllables in 1.9 s
    assert.ok(check(spec([line]), 5).errors.some((e) => e.includes('too fast (sung)')));
    const rapped = check(spec([line], { delivery: 'rapped' }), 5);
    assert.deepEqual([rapped.errors, rapped.warnings], [[], []]);
    assert.ok(check(spec([line], { delivery: 'spoken' }), 5).errors.some((e) => e.includes('delivery')));
  });
});

describe('align', () => {
  test('times each line and word from what was sung', () => {
    const r = align(
      [{ text: 'One list for routines' }, { text: 'Check-in is paused' }],
      heard([1, 1.2, 'One'], [1.3, 1.6, 'list'], [1.7, 1.8, 'for'], [1.9, 2.5, 'routines.'], [3, 3.2, 'Check'], [3.2, 3.4, 'in'], [3.5, 3.6, 'is'], [3.7, 4.2, 'paused']),
    );
    assert.deepEqual([r[0].t0, r[0].t1, r[0].match], [1, 2.5, 1]);
    assert.deepEqual(r[1].words[0], [3, 3.4]); // "Check-in" spans both heard tokens
  });

  test('a misheard word times the line but lowers the match', () => {
    const r = align([{ text: 'Next run reads paused' }], heard([5, 5.2, 'Next'], [5.2, 5.4, 'run'], [5.4, 5.7, 'reach'], [5.8, 6.3, 'paused']));
    assert.equal(r[0].match, 0.75);
    assert.deepEqual(r[0].words[2], [5.4, 5.7]);
  });

  test('a word heard merged still gets a time', () => {
    const r = align([{ text: 'Switch check-in off' }], heard([20.1, 20.6, 'Switch'], [20.6, 21, 'checking'], [21, 21.3, 'off']));
    assert.deepEqual(r[0].words, [[20.1, 20.6], [20.6, 21], [21, 21.3]]);
    assert.equal(r[0].match, 0.5);
  });

  test('a first word that swallowed the gap before it keeps only its end', () => {
    const r = align([{ text: 'Its details show' }], heard([25.76, 27.08, 'Its'], [27.08, 27.7, 'details'], [27.7, 28.44, 'show']));
    const start = Math.round((27.08 - FIRST_WORD_BASE_S - FIRST_WORD_S_PER_SYLLABLE) * 1000) / 1000;
    assert.deepEqual(r[0].words[0], [start, 27.08]);
    assert.equal(r[0].t0, start);
  });

  test('a line that was never sung is null and extra words are skipped', () => {
    const r = align(
      [{ text: 'One list' }, { text: 'Totally missing words' }, { text: 'Signals tab' }],
      heard([1, 1.3, 'One'], [1.3, 1.6, 'list'], [2, 2.5, 'oh'], [2.5, 3, 'yeah'], [4, 4.5, 'signals'], [4.5, 5, 'tab']),
    );
    assert.ok(r[0]);
    assert.equal(r[1], null);
    assert.deepEqual([r[2].t0, r[2].match], [4, 1]);
  });
});

describe('drawing', () => {
  test('a planned line spreads its words by length', () => {
    assert.deepEqual(wordTimes(0, 3, ['a', 'bb', 'ccc']).map(([, e]) => Math.round(e * 1000) / 1000), [0.5, 1.5, 3]);
  });

  test('known word times are kept and the gaps between them shared', () => {
    const t = wordTimes(0, 9, ['one', 'two', 'three'], [[1, 1.5], null, [3, 3.5]]);
    assert.deepEqual(t.slice(0, 2), [[1, 1.5], [1.5, 3]]);
  });

  test('words missed at the edges get a short slot outside the known span', () => {
    const t = wordTimes(2, 4, ['lost', 'found', 'lost'], [null, [2, 4], null]);
    assert.deepEqual([t[0], t[2]], [[2 - EDGE_WORD_S, 2], [4, 4 + EDGE_WORD_S]]);
  });

  test('the wipe never runs backwards when sung words overlap', () => {
    const { kt, kx } = wipeKnots([[1, 2], [1.8, 2.5]], [[0, 100], [110, 200]]);
    assert.ok(kt.every((t, i) => i === 0 || t >= kt[i - 1]));
    assert.equal(interp(1.5, kt, kx), 50);
    assert.equal(interp(3, kt, kx), 200);
  });

  test('a line never shows while the one before is still sung, and fades and wipes as it is sung', () => {
    const line = (i, t0, t1) => ({ i, t0, t1, ...wipeKnots([[t0, t1]], [[0, 300]]) });
    const [a, b] = schedule([line(1, 3, 3.5), line(0, 1, 2.8)], 10);
    assert.deepEqual([a.i, b.i], [0, 1]); // sorted by when they are sung
    assert.equal(b.show0, 2.8); // not 3 - 0.7: line 0 is sung until 2.8
    assert.equal(b.rise, false); // it replaces a line on screen rather than appearing from nothing
    assert.deepEqual(frameState([a], 0), []);
    assert.deepEqual(frameState([a], 1.9).map((s) => [s.alpha, s.wipe]), [[1, 150]]);
  });
});

describe('song', () => {
  test('the prompt opens with the length and lists each line at its rounded time', () => {
    const p = songPrompt({ style: 'Warm synth-rock.', lines: [{ t0: 1.2, text: 'One list' }, { t0: 27.8, text: 'Then a storm' }, { t0: 64, text: 'Signals tab' }] }, 70);
    assert.ok(p.startsWith('Create a 70-second track. Warm synth-rock.'));
    assert.ok(p.includes('[0:01] One list\n[0:28] Then a storm\n[1:04] Signals tab'));
    assert.ok(p.includes('Vocals sing only'));
    assert.ok(songPrompt({ style: 'Hip-hop.', delivery: 'rapped', lines: [{ t0: 1, text: 'One' }] }, 10).includes('Vocals rap only'));
  });

  test('parse returns the audio and caption, or why there is none', () => {
    const data = Buffer.from('ID3fake').toString('base64');
    const ok = parseSong({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Synth-rock, 104 BPM' }, { inlineData: { mimeType: 'audio/mpeg', data } }] } }] });
    assert.deepEqual([ok.audio.toString(), ok.mime, ok.texts, ok.reasons, ok.blocked], ['ID3fake', 'audio/mpeg', ['Synth-rock, 104 BPM'], ['STOP'], null]);
    const none = parseSong({ candidates: [{ finishReason: 'RECITATION' }] });
    assert.deepEqual([none.audio, none.reasons], [null, ['RECITATION']]);
  });

  test('the file type comes from the bytes, and raw PCM becomes WAV', () => {
    assert.equal(audioFile(Buffer.from('ID3\x04rest', 'latin1'), 'audio/wav')[0], 'mp3');
    assert.equal(audioFile(Buffer.from([0xff, 0xfb, 0x90, 0x00]))[0], 'mp3');
    assert.equal(audioFile(Buffer.from('RIFF....WAVE'), 'audio/mpeg')[0], 'wav');
    const [ext, wav] = audioFile(Buffer.alloc(960), 'audio/L16;codec=pcm;rate=48000');
    assert.deepEqual([ext, wav.readUInt32LE(24), wav.readUInt32LE(40)], ['wav', 48000, 960]);
  });

  test('settings default to a Gemini API key and the full-song model', () => {
    const c = config({ GEMINI_API_KEY: 'k' });
    assert.deepEqual([c.apiKey, c.model, c.apiUrl, c.dailyLimit, c.whisperModel], ['k', 'lyria-3.5', 'https://generativelanguage.googleapis.com/v1beta', 3, 'turbo']);
    assert.equal(config({ LV_MUSIC_DAILY_LIMIT: '0', LV_MUSIC_API_URL: 'http://proxy/v1beta/' }).apiUrl, 'http://proxy/v1beta');
  });
});

describe('daily limit', () => {
  const key = keyId('secret-key');
  const at = (iso) => new Date(iso);

  test('the call past the limit is refused, and the ledger never holds the key', () => {
    let ledger = { calls: {} };
    for (let n = 1; n <= 3; n++) {
      const r = reserve(ledger, key, at('2026-12-14T09:00:00Z'), 3);
      assert.equal(r.used, n);
      ledger = r.ledger;
    }
    assert.equal(reserve(ledger, key, at('2026-12-14T23:59:00Z'), 3).refused, true);
    assert.ok(!JSON.stringify(ledger).includes('secret-key'));
    assert.equal(reserve(ledger, keyId('other-key'), at('2026-12-14T10:00:00Z'), 3).used, 1);
  });

  test('a new UTC day starts from zero and drops old entries; 0 means no limit', () => {
    const full = { calls: { [key]: ['2026-12-14T01:00:00.000Z', '2026-12-14T02:00:00.000Z', '2026-12-14T03:00:00.000Z'] } };
    const next = reserve(full, key, at('2026-12-15T00:00:01Z'), 3);
    assert.deepEqual([next.used, next.ledger.calls[key].length], [1, 1]);
    assert.equal(reserve(full, key, at('2026-12-14T05:00:00Z'), 0).used, 4);
  });

  test('a corrupt ledger throws instead of resetting', () => {
    assert.throws(() => reserve({ calls: { [key]: 'not a list' } }, key, new Date(), 3));
  });
});

describe('timeline', () => {
  test('captions land in video seconds, end at the next caption, and a hidden take is flagged', () => {
    const marks = [
      { label: 'caption', t: 1, text: 'Before the cut' },
      { label: 'start', t: 2 },
      { label: 'caption', t: 4, text: 'Sixty events arrive', drawn: false },
      { label: 'caption', t: 9, text: '', drawn: false },
      { label: 'card', t: 10, text: 'Calm. One worker' },
    ];
    const b = beatEntry('02-storm', marks, 10, 12);
    assert.deepEqual(b.captions, [
      { t0: 10, t1: 12, text: 'Before the cut' },
      { t0: 12, t1: 17, text: 'Sixty events arrive' },
      { t0: 18, t1: 22, text: 'Calm. One worker', kind: 'card' },
    ]);
    assert.deepEqual([b.start, b.end, b.hidden], [10, 22, true]);
    const listed = beats({ duration: 22, captions_drawn: false, beats: [b] });
    assert.ok(listed.includes('     18.00- 22.00  card: Calm. One worker'));
  });
});
