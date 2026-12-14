---
name: demo-video
description: Record a short launch or demo video of this app — real UI driven by a Playwright script, captions drawn into the page, the dashboard's own music as the soundtrack — and cut it with ffmpeg. Optional karaoke mode adds a generated song whose lyrics describe the video, sung over it as karaoke captions. Use when asked for a launch video, a demo video, a screen recording, a backup recording of the live demo, or a karaoke / song version of one.
---

# Demo video

Needs Playwright (`pnpm add -D playwright && pnpm exec playwright install chromium`) and `ffmpeg`.
Skill dir: `S=.ruler/skills/demo-video`.

1. **Storyboard first.** Write `video/storyboard.md`: 4 to 6 beats, one idea and one caption each, 45 to 90 s
   in total. Every shot is real UI. Say on screen when something is simulated (the storm is).
2. **Seed.** `pnpm wt start <name>` for the instances you need, `pnpm dashboard`, then Reset all so counters
   and the clock start clean.
3. **One script per beat** in `video/beats/NN-name.mjs`. A beat exports one async function and gets helpers:

   ```js
   export default async ({ page, base, caption, mark, wait, startAudio, card }) => {
     await page.goto(`${base}/`);
     await page.click('#sound');           // the dashboard's Web Audio starts here
     await startAudio();                   // records what the page plays, in sync with the video
     mark('start');                        // the cut starts here; everything before is trimmed
     await caption('Sixty events arrive. v0 wakes a worker for every one.');
     await page.click('#storm-all');
     await wait(8000);
   };
   ```

   `card(title, sub, { eyebrow })` replaces the page with an animated title card (`card.html`, no audio): `\n` in
   the title starts a new line, the last of several gets the gradient. It takes about 2.5 s to land, so `wait()` after
   it. `caption('')` hides the caption.
4. **Record** each beat: `node $S/record.mjs video/beats/01-calm.mjs`. It writes `video/raw/<beat>.webm`, the
   page audio next to it, and `marks.json` (every mark, caption and card with its time). Re-shoot a beat rather
   than editing around a glitch.
5. **Cut**: `bash $S/compose.sh video/launch.mp4 01-calm 02-storm 03-filtered …` trims each beat at its
   `start` mark, adds its audio (or silence), and joins them at 1920×1080, 30 fps. It also writes
   `video/launch.mp4.timeline.json`: each beat's span and its captions in video seconds.
6. **Check**: watch it once at 1x, then `ffmpeg -i video/launch.mp4 -vf fps=1/5,scale=480:-1,tile=4x3 sheet.png`
   for a contact sheet. Captions readable at a glance? Nothing in an error state?

## Karaoke mode (optional, only when asked)

A song made for this video, with lyrics that say what happens on screen, sung over it and shown as karaoke
captions: the line being sung in a pill, its words lighting up as they are sung. Use it only when the requester asks
for karaoke, a song with lyrics, or generated music; a normal video keeps the dashboard's music.

Extra needs: a Gemini API key (`GEMINI_API_KEY`, from https://aistudio.google.com/apikey; music generation is paid)
and the whisper CLI (`brew install openai-whisper` or `pipx install openai-whisper`), which times the captions to
the singing. Settings come from the environment or `.env`; only the key is required:

| Variable | Default | What |
|----------|---------|------|
| `GEMINI_API_KEY` | (none) | Key for the Gemini API; the only thing karaoke needs that the rest does not |
| `LV_MUSIC_MODEL` | `lyria-3.5` | Music model. `lyria-3-clip-preview` is a cheaper 30-second clip for trying a style; `lyria-3-pro-preview` is the model these scripts were first proven with |
| `LV_MUSIC_API_URL` | `https://generativelanguage.googleapis.com/v1beta` | Any endpoint with the same `models/<model>:generateContent` API, such as a proxy |
| `LV_MUSIC_DAILY_LIMIT` | `3` | Song calls per key per UTC day on this machine; `0` turns the guard off |
| `LV_WHISPER_MODEL` | `turbo` | Whisper model; `base.en` is faster and hears less |
| `LV_WHISPER_LANGUAGE` | `en` | Language of the lyrics |
| `LV_WHISPER_BIN` | `whisper` | Path to the whisper CLI |

Each song call is billed (about $0.08 a full song and $0.04 a clip on Google's pricing page when this was written;
check it). Finish and check everything else first, then call once. The daily limit is a local guard so an agent in a
loop cannot spend all day; when it refuses, stop and tell the requester rather than working around it.

**Only the lyrics on screen.** Record the beats with `--no-captions`: captions are still recorded (the lyrics are
written from them) but not drawn, so the lyrics are the only text over the product shots. Title cards stay; they are
cards, not captions. With no caption saying so, the PR or post that shares the video is where everything simulated
is stated.

1. **Record and cut** as above, with `node $S/record.mjs video/beats/01-calm.mjs --no-captions` for every beat.
2. **Beats**: `node $S/karaoke/lyrics.mjs beats video/launch.mp4.timeline.json` lists every beat and caption in
   video seconds.
3. **Lyrics**: write `video/lyrics.json` (format in the `lyrics.mjs` header; worked example
   `examples/lyrics.json`). You write them; nothing generates them for you:
   - Walk the beats in order: one line per beat, two for a long one, each timed inside its caption's window so the
     song says what the picture shows. A line can open on the title card; leave the last second or two instrumental.
   - Singable: 4-9 words, 2-4 syllables a second sung, up to about 5 rapped (`"delivery": "rapped"` accepts up to 6
     and asks the model to rap). Plain words that rhyme or scan loosely; use the UI's real labels so viewers
     recognise them.
   - Original: never reuse or paraphrase lines, hooks or titles from existing songs.
   - Style: the house style in `examples/lyrics.json` unless the requester asks for another. Describe the sound
     only: never an artist, band, song, producer, film or game name, in the style, the lyrics or anywhere else. The
     model refuses them, and the track must not imitate a voice or copy a song. "Something like <artist>" becomes its
     genre, tempo, instruments and vocal delivery. Say how it opens and ends. Avoid "pop", "bright", "sun-drenched"
     and "four-on-the-floor" unless asked: they pull it toward generic pop.
   - `node $S/karaoke/lyrics.mjs check video/lyrics.json` until it reports no errors (overlaps, lines outside the
     video, too fast to sing, too long for one pill).
4. **Captions first, on the planned times**: `node $S/karaoke/karaoke.mjs video/lyrics.json video/launch.mp4
   video/karaoke.mp4 --planned`, then a contact sheet. The pill sits bottom centre, where the captions would be
   (`"band": "top"` moves it up; `dx`/`dy` nudge it, for all lines or one).
5. **Song**: `node $S/karaoke/song.mjs video/lyrics.json video/music --dry-run` shows the prompt. Without
   `--dry-run` it makes the one paid call and writes `video/music/track.mp3`, `caption.txt` (the model's plan of the
   song, not proof of what it sang) and `response.json`. If it comes back without audio, report the reason rather
   than retrying; change the lyrics or style before another try.
6. **Time the captions to the singing**: `node $S/karaoke/lyrics.mjs align video/lyrics.json video/music/track.mp3`
   runs whisper on the track (cut to the video's length), writes each line's `sung` word times into lyrics.json,
   and prints what whisper heard, the share of words heard exactly and the offset from the plan.
7. **Final**: `node $S/karaoke/karaoke.mjs video/lyrics.json video/launch.mp4 video/karaoke.mp4 --song
   video/music/track.mp3`. Lines whisper did not find keep their planned times. The song is cut at the video's end
   with a 0.7 s fade (`--fade-out`) and levelled to about -14 LUFS; the dashboard's own audio is dropped unless
   `--page-db -18` keeps it underneath.
8. **Say what is generated**: wherever the video is shared, say the music and vocals are AI-generated from lyrics you
   wrote, give the `align` numbers, and name everything seeded or simulated.

Tests (no browser, network or paid calls): `node --test $S/karaoke/karaoke.test.mjs`.

### What real songs did

From calls to `lyria-3-pro-preview` (11-14 lines each, whisper large-v3-turbo, no lyric prompt):
- Every line came back, in order, nothing added; 88-96% of words heard exactly. Misses were close sounds
  ("Paused" as "past", "check-in" as "checking", "Scheduled" as "Schedule"): whisper mishearing the vocal as often as
  the model changing a word. Lines started within about a second of their prompt times (median 0.1-0.4 s).
- The length can be off either way: 48.3 s for 49 asked, and once 174 s for 46 (a whole song, with every line in
  its first 46 s). `--song` handles both: it cuts at the video's end, and a short tail is silence.

### Gotchas

- Whisper hands the instrumental gap before a line to its first word; `align` keeps that word's end and caps its
  length by syllables, or the wipe would start a second early.
- Whisper merges a hyphenated word ("check-in" heard as "checking"): `align` times it from the merged word but
  counts it as missed; a line with no word heard exactly counts as not found, so ad-libs never stand in for it.
- Past the video's end whisper transcribes repeats and outros, and a line missed early could align to a later
  repeat. `align` cuts the track to the video's length first for this reason.
- `Executable doesn't exist` from Playwright: the installed browser is for another version; run
  `node_modules/.bin/playwright install chromium`.
- When the shell is zsh: `$var:l` is a modifier (write `${var}`), `$var` does not word-split (write `${=var}`).
