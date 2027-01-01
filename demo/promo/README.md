# Tessra promo video

A 20-second highlight cut: 2560×1440, 60fps, H.264 + AAC stereo (−14 LUFS).

- `tessra-promo.mp4` / `tessra-promo-poster.jpg`: the rendered video and its poster frame (the settled end card). `render.cjs` writes both.
- `tessra-promo.html`: the composition, cut on a 120 BPM grid. Intro (0–2s), four footage beats (2–16s: compose & send, switch environments, run the collection and rerun failures, stream server-sent events), manifesto (16–18s), end card (18–20s). The beats are **real footage** of the extension recorded in VS Code. Open with `?play` to preview in a browser, or `?t=12.5` to view one moment (needs the capture below).
- `capture/`: Playwright script that packages this repo as a VSIX, installs it into a clean VS Code 1.99.3 (so the title bar reads like a normal install, not a development host), seeds a demo collection plus `local` / `staging` environments, runs two tiny local APIs (`capture/demoServer.ts`, including a finite `GET /events` SSE feed), and records the window with a CDP screencast. Besides timing marks it records the on-screen boxes of the request bar, responses, Command Palette, runner and SSE pane; the composition frames its camera from those boxes.
- `render.cjs`: renders the HTML frame by frame (Playwright + ffmpeg), then muxes the soundtrack. Output above the 1920×1080 layout size renders at a higher device scale factor rather than upscaling. `--audio-only` reuses the last picture and rebuilds only the sound.
- `check-camera.cjs`: projects each recorded camera target through the composition's camera at the moment it is framed, saves those frames, and fails if a target crosses the footage viewport.
- `soundtrack.cjs`: synthesizes the music and UI sound effects in code from the video's cue sheet (`window.TIMELINE`). There are no third-party audio assets, so there are no licensing concerns. The drop lands on the first footage frame, every cut gets a fill and crash, and key ticks, clicks and success/failure chimes follow the recorded events that stay in the edit.

## Rebuild

```bash
npm run build
npx playwright test -c demo/promo/capture/playwright.config.ts
node demo/promo/check-camera.cjs
node demo/promo/render.cjs
```

The capture writes a JPEG frame sequence plus timing marks to `demo/promo/.capture/session/` (git-ignored; a 39s capture at 30fps is about 250MB). The composition reads those marks from `clip.js`, so captions, camera, the pointer and key hints stay in sync after a re-record. A full render takes a while: 1,200 frames at 2560×1440. `ffmpeg` needs libx264 (`scoop install ffmpeg` on Windows).

## Local preview and camera checks

Keep unpublished media under the ignored `.capture/preview/` directory.

To reuse an existing VSIX without invoking package/build again (PowerShell). Point `PROMO_VSIX` at the VSIX from the [installed VSIX smoke](../../docs/testing.md#installed-vsix-smoke) (`tmp/tessra-smoke.vsix`), or at `demo/promo/.capture/tessra-promo.vsix` that an earlier capture packaged, when you re-record from the same source:

```powershell
$env:PROMO_VSIX = (Resolve-Path 'demo/promo/.capture/tessra-promo.vsix').Path
npx playwright test -c demo/promo/capture/playwright.config.ts
Remove-Item Env:PROMO_VSIX
node demo/promo/check-camera.cjs
node demo/promo/render.cjs --preview
```

`PROMO_VSIX` must name an existing `.vsix` file; an invalid value fails instead of falling back to a rebuild. Without it, the original packaging workflow still applies.

`--preview` writes `demo/promo/.capture/preview/tessra-promo-preview.mp4` at 1280×720 / 15fps with the full timeline and soundtrack. Use `--fps 30 --width 1920` for a sharper preview. `--stills 2.5,7,11,14.5` writes PNGs under `.capture/preview/stills/`; override with `--stills-dir` if needed. Review the geometry JSON and the camera frames before separately deploying media and changing public README links.

## What is real, what is added

- Everything inside the VS Code frame is the running extension: the `{{variable}}` autocomplete, the responses, the environment switch from the Command Palette, Collection Runner → Rerun Failed, and the SSE event list. Status codes and results are the real ones.
- The demo APIs are local. `DELETE /users/7` returns 503 on its first call so the runner has a failure to rerun. `GET /events` sends ten events about 190ms apart and closes.
- Added in post: the soundtrack, captions, the 3D tilt and light sweeps, camera zoom and pan, a pointer drawn at the recorded click positions (the screencast doesn't capture the OS cursor), and key hints. Typing and waiting are sped up (up to about 2–3×) with eased speed ramps; results play near real time. Nothing is reordered, and steps between beats (opening the SSE tab) are cut.

Claims are limited to what `PRODUCT.md` confirms. `demo/**` is excluded by `.vscodeignore`, so none of this ships in the VSIX.

## Marketplace embed

The Marketplace keeps `<video>` with an absolute https `src`, but its sanitizer strips `muted`, `playsinline`, and `controls` (only `src`, `poster`, `autoplay`, `loop`, and `width` survive). Chrome and Edge only autoplay muted media, and a video without an audio track still needs `muted`, so a README video can never autoplay there. Relative paths are not rewritten either (microsoft/vsmarketplace#494), and GitHub `user-attachments` URLs only play for signed-in GitHub users.

So the README uses two pieces, both hosted in `frozenvoice/frozenvoice-assets` under `tessra/video/` and served through jsDelivr for correct content types. Since 2027-01-02 they hold the route line cut (`v3/`, below), the same video as the dtype.one page:

- `tessra-demo.webp`: an animated WebP at the top, encoded from the MP4 by `encode-webp.py`. Images animate without a click everywhere, including VS Code's extension page and GitHub. It links to the MP4.
- `tessra-demo.mp4` with `tessra-demo-poster.jpg`: the full video with sound, as a `<video controls>` in the Screenshots section.

Rebuild the WebP after a new render:

```bash
python3 demo/promo/encode-webp.py demo/promo/.capture/v3/tessra-promo-v3.mp4 tessra-demo.webp
```

Do not use ffmpeg's `libwebp_anim` for this. It writes one keyframe and then only lossy sub-frame deltas, so errors build up across the loop: earlier text ghosts behind later panels and the dark gradients turn into blocks. `encode-webp.py` uses Pillow's WebPAnimEncoder and forces a keyframe every 10–20 frames (`--kmin` / `--kmax`). Its defaults are 1280px, 20fps and quality 82. It needs `ffmpeg`, plus Pillow with WebP support and numpy (`pip install pillow numpy`). Encoding takes several minutes. The Marketplace renders the README text packaged in the VSIX, so text changes wait for the next publish; the media load from the absolute jsDelivr `@main` URLs, so a new WebP, MP4 or poster shows there as soon as the CDN serves it.

## Site cut (v2)

`tessra-promo-v2.html` is a second composition of the same capture for the dtype.one project page: flat footage on a paper background with a request log that types each real event when it is on screen, and `soundtrack-v2.cjs` (half-time groove, no risers). Render it with:

```bash
node demo/promo/render-v2.cjs --html tessra-promo-v2.html --soundtrack ./soundtrack-v2.cjs --out demo/promo/.capture/v2/tessra-promo-v2.mp4
```

It is published twice in `frozenvoice/frozenvoice-assets`: `tessra/site-v2/` for the dtype.one page, and `tessra/video/` (MP4, animated WebP and poster) for the README. After uploading to `tessra/video/`, purge jsDelivr's `@main` cache for the three files (`https://purge.jsdelivr.net/gh/frozenvoice/frozenvoice-assets@main/tessra/video/<file>`). The Marketplace page loads the same URLs, so it shows the new media without a new VSIX (checked 2026-10-11: it served the new WebP and poster). `tessra-promo.mp4` here remains the first cut.

## Route line cut (v3)

`v3/` is a 30-second film of Tessra 1.4.0: 2560×1440, 60 fps, H.264 High + AAC stereo, −14 LUFS. A request leaves in its method color and lands in its result color, so the whole background takes the color the app shows at that moment. The view is fixed to the top right corner of the request panel, where the URL row continues into the background. The line at the bottom is the progress.

| Time | Scene | Shown |
| --- | --- | --- |
| 0:00 | Opening | GET leaves, 200 arrives |
| 0:03 | Send | Variable autocomplete, 200 OK |
| 0:08.5 | Tabs | POST, PUT, PATCH and DELETE tabs, then the layout button |
| 0:13 | Environments | local to staging, the same request again |
| 0:17 | Collections | Six requests, one 503, Rerun Failed |
| 0:22 | Streams | Ten server-sent events |
| 0:26 | Close | No login, cloud sync or telemetry; the install command |

`v3/film.js` holds every time, word and color. `v3/record.capture.ts` records the installed extension at 3200×1800 with the harness in `capture/`, `v3/soundtrack.cjs` synthesizes the sound, and `v3/render.cjs` draws the frames in headless Edge or Chrome and encodes them with NVENC. Check the printed renderer name: it must be the NVIDIA GPU. `--gpu` selects the NVENC device.

```bash
npm run package -- -o demo/promo/.capture/tessra-1.4.0.vsix
PROMO_VSIX=demo/promo/.capture/tessra-1.4.0.vsix npx playwright test -c demo/promo/v3/playwright.config.ts record
node demo/promo/v3/render.cjs --sheet 1     # contact sheet
node demo/promo/v3/render.cjs               # .capture/v3/tessra-promo-v3.mp4 and the poster
```

On Windows, run the capture through `scripts/run-in-background-desktop.ps1` so its window does not take focus. Everything inside the app view is the running extension. Typing and waiting are sped up, and steps between scenes are cut. The background, captions, line, pointer and sound are added.

`v3/stills.capture.ts` takes the four README screenshots from the same VSIX and demo data. It writes 2720×1530 PNGs to `.capture/stills/`; run it with `PROMO_VSIX` set as above and `stills` instead of `record`.

Published in `frozenvoice/frozenvoice-assets`: `tessra/site-v3/` is pinned by commit on dtype.one, `tessra/video/` and `tessra/images/` are what the README and the Marketplace page load. Replace those two only after the version they show is live, then purge jsDelivr for the three video files.
