// V3 영상을 한 장씩 그려 ffmpeg로 넘긴다.
//   node demo/promo/v3/render.cjs --stills 1,7.4     PNG 몇 장
//   node demo/promo/v3/render.cjs --sheet 1          일정 간격 확인용 한 장
//   node demo/promo/v3/render.cjs --preview          1280x720, 30fps
//   node demo/promo/v3/render.cjs                    2560x1440, 60fps 최종본과 포스터
'use strict';
const { chromium } = require('playwright');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');
const { renderSoundtrack } = require('./soundtrack.cjs');

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const work = path.join(__dirname, '..', '.capture', 'v3');
const preview = flag('preview'), sheet = value('sheet'), stills = value('stills');
const width = Number(value('width', preview || sheet ? 1280 : 2560)), fps = Number(value('fps', preview ? 30 : 60));
const gpu = value('gpu', '0');
const TARGET_LUFS = -14;

/** 전체에 같은 세기를 곱해 목표 음량을 맞춘다. 한 번에 처리하는 loudnorm은 구간마다 세기를 바꿔 첫 박자가 튄다. */
function loudnessFilter(wav) {
  const limit = 'alimiter=limit=0.79:level=false:attack=2:release=60';
  let gain = 0;
  for (let pass = 0; pass < 4; pass++) {
    const log = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', wav, '-af', `highpass=f=25,volume=${gain}dB,${limit},ebur128`, '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true }).stderr;
    gain += TARGET_LUFS - Number(/Integrated loudness:\s+I:\s+(-?[\d.]+)/.exec(log)[1]);
  }
  return `highpass=f=25,volume=${gain.toFixed(2)}dB,${limit}`;
}

function run(tool, list) {
  const done = spawnSync(tool, list, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  if (done.status !== 0) throw new Error(`${tool} failed (${done.status})`);
}

async function main() {
  fs.mkdirSync(work, { recursive: true });
  const options = { headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--force-color-profile=srgb'] };
  const browser = await chromium.launch({ ...options, channel: 'msedge' }).catch(() => chromium.launch({ ...options, channel: 'chrome' }));
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: width / 1920 });
  page.on('pageerror', (error) => console.error('page:', error.message));
  await page.goto(pathToFileURL(path.join(__dirname, 'index.html')).href);
  await page.evaluate(() => document.fonts.ready);
  console.log('renderer:', await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'none';
  }));
  const timeline = await page.evaluate(() => window.TIMELINE);
  const cdp = await page.context().newCDPSession(page);
  const shot = async (t) => {
    await page.evaluate((at) => window.seek(at), t);
    return Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64');
  };

  if (stills || sheet) {
    const times = stills ? stills.split(',').map(Number) : Array.from({ length: Math.ceil(timeline.duration / Number(sheet)) }, (_, i) => i * Number(sheet) + Number(value('offset', 0)));
    const dir = path.join(work, stills ? 'stills' : 'sheet');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const [i, t] of times.entries()) fs.writeFileSync(path.join(dir, stills ? `t${t}.png` : `${String(i).padStart(4, '0')}.png`), await shot(t));
    await browser.close();
    if (sheet) run('ffmpeg', ['-v', 'error', '-y', '-i', path.join(dir, '%04d.png'), '-vf', `scale=640:-1:flags=lanczos,tile=5x${Math.ceil(times.length / 5)}:padding=6:color=white`, '-frames:v', '1', path.join(work, 'sheet.png')]);
    return;
  }

  const wav = path.join(work, 'soundtrack.wav');
  renderSoundtrack(timeline, wav);
  const out = path.resolve(value('out', path.join(work, preview ? 'tessra-promo-v3-preview.mp4' : 'tessra-promo-v3.mp4')));
  // 플레이어는 BT.709로 읽으므로 변환과 태그를 모두 BT.709로 맞춘다. 장면 시작에는 키프레임을 둔다.
  const color = `scale=${width}:-2:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv`;
  const encode = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', '-', '-i', wav,
    '-vf', color, '-c:v', 'h264_nvenc', '-gpu', gpu, '-preset', 'p7', '-tune', 'hq', '-profile:v', 'high', '-rc', 'vbr', '-cq', preview ? '24' : value('cq', '18'), '-b:v', '0',
    '-spatial-aq', '1', '-temporal-aq', '1', '-rc-lookahead', '32', '-bf', '3', '-g', String(fps * 2), '-force_key_frames', timeline.chapters.map((c) => c.at).join(','),
    '-af', loudnessFilter(wav), '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-t', String(timeline.duration), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  const finished = new Promise((resolve, reject) => { encode.on('error', reject); encode.on('close', (code) => (code ? reject(new Error(`ffmpeg failed (${code})`)) : resolve())); });
  const total = Math.round(timeline.duration * fps), started = Date.now();
  for (let f = 0; f < total; f++) {
    if (!encode.stdin.write(await shot(f / fps))) await new Promise((resolve) => encode.stdin.once('drain', resolve));
    if (f % (fps * 5) === 0) console.log(`frame ${f}/${total}, ${((Date.now() - started) / 1000).toFixed(0)} s`);
  }
  encode.stdin.end();
  await finished;
  if (!preview) fs.writeFileSync(out.replace(/\.mp4$/i, '-poster.png'), await shot(timeline.poster));
  fs.writeFileSync(path.join(work, 'timeline.json'), JSON.stringify(timeline, null, 2));
  await browser.close();
  console.log(`wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(2)} MB, ${((Date.now() - started) / 1000).toFixed(0)} s)`);
}
main().catch((error) => { console.error(error); process.exit(1); });
