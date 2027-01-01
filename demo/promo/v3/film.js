// 요청은 메서드 색으로 출발해 결과 색으로 도착한다. 배경 전체가 앱과 같은 순간에 같은 색으로 바뀐다.
// 시각은 모두 이 파일에 있다. 그림, 소리, 포스터가 window.TIMELINE을 함께 읽는다.
'use strict';
const C = window.CLIP;
const $ = (id) => document.getElementById(id);
const cl = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const P = (t, a, b) => cl((t - a) / (b - a));
const out = (x) => 1 - Math.pow(1 - x, 4);
const io = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const mix = (a, b, x) => a + (b - a) * x;
const M = (name) => { const m = C.marks[name]; if (!m) throw new Error(`capture has no mark "${name}"`); return m.t; };

const DURATION = 30, BEAT = 0.5;
// DESIGN.md의 어두운 테마 색면과 같은 값이다.
const GET = '#10539c', POST = '#8a4a0c', PUT = '#6c3689', PATCH = '#066166', DELETE = '#872465', WAIT = '#445160', OK = '#1e6534', FAIL = '#94221f';
const CUTS = [3, 8.5, 13, 17, 22, 26];
const STOPS = ['Send', 'Tabs', 'Environments', 'Collections', 'Streams'];

// [영상 시각, 녹화 시각]. 입력과 대기는 빠르게, 결과는 거의 실제 속도로 지나간다. 순서는 바꾸지 않는다.
const BEATS = [
  [[3, M('click-url') - 0.25], [5.75, M('send-1:down')], [6, M('arrive-1') + 0.05], [8.5, M('arrive-1') + 2]],
  [[8.5, M('tab-POST')], [9, M('tab-POST:down') + 0.03], [9.5, M('tab-PUT:down') + 0.03], [10, M('tab-PATCH:down') + 0.03], [10.5, M('tab-DELETE:down') + 0.03], [11.5, M('layout:down') + 0.03], [13, M('tabs-end') - 0.05]],
  [[13, M('palette') - 0.1], [14.5, M('pick-staging:down')], [14.75, M('env-switched') + 0.25], [15.25, M('send-2:down')], [15.5, M('arrive-2') + 0.05], [17, M('arrive-2') + 1.5]],
  [[17, M('menu')], [17.45, M('menu:down') + 0.05], [18, M('runner-open') + 0.1], [18.75, M('runner-go:down')], [19.5, M('runner-failed') + 0.05], [20.75, M('rerun:down')], [21, M('runner-passed') + 0.1], [22, M('runner-passed') + 1.1]],
  [[22, M('sse-send')], [22.5, M('sse-send:down')], [24.5, M('sse-done') + 0.05], [26, M('sse-done') + 1.6]],
];
// 단조 3차 보간(Fritsch–Carlson). 속도가 바뀌는 곳에서도 시간이 거꾸로 가지 않는다.
const SPLINES = BEATS.map((k) => {
  for (let i = 1; i < k.length; i++) k[i][1] = Math.max(k[i][1], k[i - 1][1] + 0.01);
  const n = k.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((k[i + 1][1] - k[i][1]) / (k[i + 1][0] - k[i][0]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = 3 * (d[i - 1] + d[i]) / ((2 * d[i] + d[i - 1]) / d[i - 1] + (d[i] + 2 * d[i - 1]) / d[i]);
  return { k, m };
});
const sceneAt = (t) => { for (let i = 0; i < 5; i++) if (t >= CUTS[i] && t < CUTS[i + 1]) return i; return -1; };
function clipIn(b, v) {
  const { k, m } = SPLINES[b];
  if (v <= k[0][0]) return k[0][1];
  for (let i = 0; i < k.length - 1; i++) {
    const [x0, y0] = k[i], [x1, y1] = k[i + 1];
    if (v > x1) continue;
    const h = x1 - x0, s = (v - x0) / h, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * y0 + (s3 - 2 * s2 + s) * h * m[i] + (3 * s2 - 2 * s3) * y1 + (s3 - s2) * h * m[i + 1];
  }
  return k[k.length - 1][1];
}
/** 녹화 시각이 영상의 몇 초에 보이는지. 잘린 구간이면 null이다. */
function filmAt(c) {
  for (let b = 0; b < 5; b++) {
    const k = SPLINES[b].k;
    if (c < k[0][1] || c > k[k.length - 1][1]) continue;
    let lo = CUTS[b], hi = CUTS[b + 1];
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (clipIn(b, mid) < c) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  return null;
}

// 배경색. 새 색이 노선을 따라 왼쪽에서 오른쪽으로 덮는다.
const FIELD = [[0, GET, 0], [1, OK, 0.5], [2.4, GET, 0.6],
  [6, OK, 0.55], [8.5, GET, 0.001], [9, POST, 0.3], [9.5, PUT, 0.3], [10, PATCH, 0.3], [10.5, DELETE, 0.3],
  [13, GET, 0.35], [15.5, OK, 0.55], [17, GET, 0.35], [18, WAIT, 0.35], [19.5, FAIL, 0.45], [21, OK, 0.55],
  [22, GET, 0.35], [22.6, WAIT, 0.4], [24.5, OK, 0.55], [26, GET, 0.6]];

const TITLES = [[3.1, 'It leaves in the method’s color.'], [6, 'It lands in the result’s color.'], [8.6, 'A color for every method.'], [11.5, 'Tabs on the side. Or on top.'],
  [13.1, 'Same request, new environment.'], [17.1, 'Run the whole collection.'], [19.5, 'One failed.'], [20.75, 'Rerun just that one.'], [22.1, 'Streams, as they arrive.'], [25.85, '']];
$('title').innerHTML = TITLES.map(([, text]) => `<div>${text}</div>`).join('');

// 카메라는 패널의 오른쪽 위 모서리에 붙어 있다. [영상 시각, 배율, 위쪽 y]
const VIEW = { w: 1728, h: 780 }, PANEL = C.regions.panel, RIGHT = PANEL.x + PANEL.width, TOP = PANEL.y;
const FULL = VIEW.w / PANEL.width;
const CAM = [
  [[3, FULL, TOP]],
  [[8.5, FULL, TOP]],
  [[13, FULL, 0], [14.55, FULL, 0], [15.1, FULL, TOP]],
  [[17, 1.08, TOP], [17.95, 1.08, TOP], [18.5, FULL, TOP]],
  [[22, FULL, TOP]],
];
function camAt(t, b) {
  const k = CAM[b];
  if (t <= k[0][0]) return k[0].slice(1);
  for (let i = 1; i < k.length; i++) if (t <= k[i][0]) { const e = io(P(t, k[i - 1][0], k[i][0])); return [mix(k[i - 1][1], k[i][1], e), mix(k[i - 1][2], k[i][2], e)]; }
  return k[k.length - 1].slice(1);
}

const CLICKS = Object.entries(C.marks).filter(([, m]) => m.x !== undefined).map(([name, m]) => ({ t: m.t, down: M(`${name}:down`), x: m.x, y: m.y })).sort((a, b) => a.t - b.t);
function pointerAt(c) {
  let x = 1000, y = 420, down = null;
  for (const k of CLICKS) {
    if (c < k.t) break;
    const e = io(P(c, k.t + 0.02, k.down - 0.06));
    x = mix(x, k.x, e); y = mix(y, k.y, e);
    down = c >= k.down ? k.down : null;
  }
  return { x, y, since: down === null ? null : c - down };
}

// 노선도. 처음에는 화면 가운데의 선이고, 본편에서는 아래로 내려가 진행 표시가 된다.
const X0 = 150, X1 = 1770, LOW = 992, NS = 'http://www.w3.org/2000/svg';
const stopX = (i) => 300 + i * 330;
const node = (name, attrs) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); $('map').append(n); return n; };
const set = (n, attrs) => { for (const k in attrs) n.setAttribute(k, attrs[k]); };
const rest = node('line', { stroke: '#fff', 'stroke-width': 14, 'stroke-opacity': 0.3 });
const line = node('line', { stroke: '#fff', 'stroke-width': 14 });
const ends = [0, 1].map(() => node('circle', { fill: GET, stroke: '#fff', 'stroke-width': 14, r: 0 }));
const stops = STOPS.map((name, i) => {
  const dot = node('circle', { cx: stopX(i), r: 15, stroke: '#fff', 'stroke-width': 8 });
  const label = node('text', { x: stopX(i), 'text-anchor': 'middle', 'font-size': 29 });
  label.textContent = name;
  return { dot, label };
});
const head = node('circle', { r: 0, fill: '#fff' });

let shown = -1;
function showFrame(i) {
  if (i === shown) return Promise.resolve();
  shown = i;
  $('frame').src = `../.capture/session-v3/${String(i).padStart(5, '0')}.jpg`;
  return $('frame').decode();
}
const place = (id, opacity, x = 0, y = 0) => { const s = $(id).style; s.opacity = opacity; s.transform = `translate(${x}px,${y}px)`; };

function seek(t) {
  let at = 0;
  for (let i = 0; i < FIELD.length; i++) if (t >= FIELD[i][0]) at = i;
  const [start, color, spread] = FIELD[at], edge = at ? io(P(t, start, start + spread)) : 1;
  const before = at ? FIELD[at - 1][1] : color;
  $('under').style.background = before;
  $('over').style.background = color;
  $('over').style.clipPath = `inset(0 ${(1 - edge) * 100}% 0 0)`;
  const fieldAt = (x) => (x <= edge * 1920 ? color : before);

  // 제목: 앞 제목이 위로 빠지고 다음 제목이 아래에서 올라온다.
  [...$('title').children].forEach((d, i) => {
    const a = TITLES[i][0], z = TITLES[i + 1] ? TITLES[i + 1][0] : DURATION;
    const on = out(P(t, a, a + 0.4)), off = P(t, z - 0.12, z);
    d.style.opacity = t < a || t >= z ? 0 : Math.min(1, on * 1.6) * (1 - off);
    d.style.transform = `translateY(${(1 - on) * 60 - off * 24}px)`;
  });

  // 앱 화면
  const b = sceneAt(t);
  let pending = Promise.resolve();
  const enter = out(P(t, 2.75, 3.35)), leave = io(P(t, 25.8, 26.25));
  $('view').style.visibility = t >= 2.75 && t < 26.25 ? 'visible' : 'hidden';
  $('view').style.transform = `translateY(${(1 - enter) * 1000 + leave * 1000}px)`;
  if (t >= 2.75 && t < 26.25) {
    const scene = b < 0 ? (t < 3 ? 0 : 4) : b, c = clipIn(scene, t);
    pending = showFrame(cl(Math.floor(c * C.fps + 1e-6), 0, C.frames - 1));
    const [s, top] = camAt(t, scene);
    $('cam').style.transform = `scale(${s}) translate(${-(RIGHT - VIEW.w / s)}px,${-top}px)`;
    const p = pointerAt(c);
    $('pointer').style.transformOrigin = '2px 2px';
    $('pointer').style.transform = `translate(${p.x - 2}px,${p.y - 2}px) scale(${1.55 / s})`;
    const r = p.since === null ? 1 : P(p.since, 0, 0.45);
    $('ripple').style.opacity = r < 1 ? (1 - r) * 0.9 : 0;
    $('ripple').style.transform = `translate(${p.x}px,${p.y}px) scale(${(0.35 + 1.5 * out(r)) / s})`;
  }

  // 여는 장면: GET에서 200까지 선이 달린다.
  const gone = io(P(t, 2.3, 2.8));
  const y = mix(mix(600, LOW, gone), 660, io(P(t, 26, 26.7)));
  const run = io(P(t, 0.35, 1.15));
  const w0 = out(P(t, 0.08, 0.45)), w1 = out(P(t, 1.05, 1.4));
  place('w0', w0 * (1 - gone), 0, (1 - w0) * 60);
  place('w1', w1 * (1 - gone), 0, (1 - w1) * 60);

  // 본편에서는 현재 장면의 진행만큼 선이 밝아진다. 끝 장면에서는 선 전체가 이어진다.
  const main = t >= 2.3;
  let reach;
  if (!main) reach = mix(X0, X1, run);
  else if (t < 3) reach = mix(X1, stopX(0), gone);
  else if (b >= 0) reach = mix(stopX(b), b < 4 ? stopX(b + 1) : X1, io(P(t, CUTS[b + 1] - 0.6, CUTS[b + 1] - 0.02)));
  else reach = X1;
  const left = main ? mix(X0, -20, gone) : X0, right = main ? mix(X1, 1940, gone) : X1;
  const shownEnd = b === -1 && t >= 26 ? mix(X1, 1940, out(P(t, 26, 26.5))) : reach;
  set(line, { x1: left, x2: shownEnd, y1: y, y2: y, opacity: t < 0.05 ? 0 : 1 });
  set(rest, { x1: left, x2: right, y1: y, y2: y, opacity: main ? gone : 0 });
  const big = [out(P(t, 0, 0.3)), out(P(t, 1, 1.3))];
  ends.forEach((n, i) => set(n, { cx: i ? X1 : X0, cy: y, r: 34 * big[i] * (1 - gone), fill: fieldAt(i ? X1 : X0), opacity: big[i] > 0 && gone < 1 ? 1 : 0 }));
  const bye = out(P(t, 26, 26.4));
  stops.forEach(({ dot, label }, i) => {
    const on = out(P(t, 2.7 + i * 0.05, 3.05 + i * 0.05)) * (1 - bye), passed = b >= i, here = b === i;
    set(dot, { cy: y, r: 15 * on, fill: passed ? '#fff' : fieldAt(stopX(i)), opacity: on });
    set(label, { y: y + 56, opacity: on * (here ? 1 : 0.72), 'font-weight': here ? 700 : 400 });
  });
  const beat = (t / BEAT) % 1;
  const live = b >= 0 && reach === stopX(b);
  set(head, { cx: reach, cy: y, r: b >= 0 ? (live ? 20 + 16 * out(beat) : 20) : 0, opacity: live ? 0.34 * (1 - beat) : 1 });

  // 닫는 장면: 세 문장, 이름, 설치 명령
  [0, 1, 2].forEach((i) => {
    const a = out(P(t, 26.25 + i * 0.25, 26.6 + i * 0.25)), z = io(P(t, 27.75, 28.1));
    place(`n${i}`, a * (1 - z), (1 - a) * -50, 0);
  });
  const n = out(P(t, 28, 28.5)), g = out(P(t, 28.25, 28.7)), d = out(P(t, 28.5, 28.95));
  Object.assign($('mark').style, { left: '70px', top: '226px', width: '270px', height: '270px', opacity: n, transform: `translateY(${(1 - n) * 50}px)` });
  Object.assign($('name').style, { left: '350px', top: '258px' }); place('name', n, 0, (1 - n) * 50);
  Object.assign($('tag').style, { left: '100px', top: '540px' }); place('tag', g, 0, (1 - g) * 24);
  Object.assign($('cmd').style, { left: '100px', top: '744px' }); place('cmd', d, 0, (1 - d) * 24);
  return pending;
}

const on = (names) => names.map((name) => filmAt(M(name))).filter((v) => v !== null);
window.seek = seek;
window.TIMELINE = {
  duration: DURATION, beat: BEAT, cuts: CUTS, poster: 7.4,
  fields: FIELD.slice(1).map(([at, color]) => ({ at, color })),
  tabs: on(['tab-POST:down', 'tab-PUT:down', 'tab-PATCH:down', 'tab-DELETE:down']),
  keys: C.keys.map(filmAt).filter((v) => v !== null),
  clicks: CLICKS.map((k) => filmAt(k.down)).filter((v) => v !== null),
  success: [...on(['arrive-1', 'arrive-2', 'runner-passed', 'sse-done'])],
  failure: on(['runner-failed']), layout: on(['layout:down']), events: on(['sse-first', 'sse-done']),
  nos: [26.25, 26.5, 26.75], name: 28,
  chapters: CUTS.slice(0, 5).map((at, i) => ({ at, name: STOPS[i] })),
};
const q = new URLSearchParams(location.search);
seek(Number(q.get('t') || 0));
if (q.has('play')) { const from = performance.now(); (function loop() { seek(((performance.now() - from) / 1000) % DURATION); requestAnimationFrame(loop); })(); }
