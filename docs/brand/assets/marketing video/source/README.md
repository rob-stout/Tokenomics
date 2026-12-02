# Tokenomics intro video — source

The video is a web page animated with the Web Animations API, captured frame by frame, with a soundtrack synthesized from the animation's own cue list, so picture and sound share one clock.

| File | What it does |
|---|---|
| `index.html` | The whole film. Every animation has an absolute start time; `window.__seek(ms)` jumps to any moment, `window.__CUES` lists the sound cues. Add `?square` for the 1080×1080 cut. |
| `get-cues.mjs` | Reads the cue list from the page into `cues.json`. |
| `sound.py` | Builds the soundtrack from `cues.json`. Only three sounds, all synthesized (nothing to license). |
| `render.mjs` | Captures frames through Chrome DevTools and encodes with ffmpeg. `SQUARE=1` renders the square cut. |
| `soundtrack.wav` | The final mix that matches `cues.json`. |

## Re-render

1. Serve this folder: `python3 -m http.server 8765 --bind 127.0.0.1`
2. Start Chromium with `--remote-debugging-port=9222`.
3. `node get-cues.mjs` → `python3 sound.py cues.json soundtrack.wav` (needs numpy)
4. `node render.mjs 30 video-only.mp4` (or `SQUARE=1 node render.mjs 30 video-square.mp4`)
5. `ffmpeg -i video-only.mp4 -i soundtrack.wav -c:v copy -c:a aac -b:a 192k -shortest out.mp4`

## The sound rules

- **Pop** — something starts or appears. Its visual is as quick as the sound (~200 ms).
- **Click** — something finishes or locks into place.
- **Whoosh** — something travels a long way.

Every sound lands exactly on its visual.

## Thumbnails

`node thumbs.mjs` (same server + Chromium as above) renders the two headline thumbnails from the film's own frames. The plain thumbnail is the last frame: `ffmpeg -ss 38.5 -i tokenomics-intro.mp4 -frames:v 1 thumbnail.png`.
