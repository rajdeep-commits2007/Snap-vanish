// Runs inside the extension's own hidden frame. Hand tracking, person segmentation,
// background plate, state machine and dust rendering. Nothing leaves the browser.
const W = 640;
let cfg = { enabled: true, sensitivity: 5, duration: 3, direction: 'right' };
let port = null, hands = null, seg = null, mlState = 0; // 0 idle, 1 loading, 2 ready, 3 failed
let H = 0, cam, cx, big, bx, sm, smx, smd, plate, valid, nInvalid = 0, dis, disDir, noiseCells;
let state = 'visible', t0 = 0, req = false, handT = 0, lastTrig = 0, hist = [], P = null;
const WIND = { right: [1, -0.15], left: [-1, -0.15], up: [0.1, -1] };
const setStatus = (s) => { try { chrome.storage.local.set({ status: s }); } catch (e) {} };

window.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'port') { port = e.data.port; port.onmessage = onMsg; }
});

async function initML() {
  if (mlState) return;
  mlState = 1; setStatus('Loading models');
  try {
    const url = (p) => new URL(p, location.href).href;
    const { FilesetResolver, HandLandmarker, ImageSegmenter } = await import('./vendor/vision_bundle.mjs');
    const fs = await FilesetResolver.forVisionTasks(url('vendor/wasm'));
    const make = async (delegate) => {
      hands = await HandLandmarker.createFromOptions(fs, {
        baseOptions: { modelAssetPath: url('vendor/hand_landmarker.task'), delegate }, runningMode: 'VIDEO', numHands: 1 });
      seg = await ImageSegmenter.createFromOptions(fs, {
        baseOptions: { modelAssetPath: url('vendor/selfie_segmenter.tflite'), delegate },
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false });
    };
    try { await make('GPU'); } catch (e) { await make('CPU'); }
    mlState = 2; setStatus('Ready');
  } catch (err) {
    mlState = 3; setStatus('Setup needed: run "node setup.mjs" in the extension folder, then reload it');
    console.warn('[Snap Vanish]', err);
  }
}

function setup(h) {
  H = h;
  cam = new OffscreenCanvas(W, H); cx = cam.getContext('2d', { willReadFrequently: true });
  big = new OffscreenCanvas(W, H); bx = big.getContext('2d', { willReadFrequently: true });
  plate = new Float32Array(W * H * 4); valid = new Uint8Array(W * H); nInvalid = W * H;
  noiseCells = new Float32Array((W / 4 + 2) * (H / 4 + 2)).map(Math.random);
  disDir = null;
}

function resetPlate() { if (valid) { valid.fill(0); nInvalid = W * H; } }

function computeDis() {
  disDir = cfg.direction; dis = new Float32Array(W * H);
  const cw = W / 4 + 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = disDir === 'right' ? x / W : disDir === 'left' ? 1 - x / W : disDir === 'up' ? y / H : 0;
    const n = noiseCells[(y >> 2) * cw + (x >> 2)];
    dis[y * W + x] = Math.min(1, disDir === 'random' ? n : 0.6 * s + 0.4 * n);
  }
}

function dilate(a, w, h, r) {
  const t = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { const v = a[y * w + xx]; if (v > m) m = v; } }
    t[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { const v = t[yy * w + x]; if (v > m) m = v; } }
    a[y * w + x] = m;
  }
}

// Fill never-seen plate pixels from the nearest seen pixel in the same row (fallback only).
const cp = (a, b) => { plate[b * 4] = plate[a * 4]; plate[b * 4 + 1] = plate[a * 4 + 1]; plate[b * 4 + 2] = plate[a * 4 + 2]; };
function smear() {
  for (let y = 0; y < H; y++) {
    const r = y * W; let last = -1;
    for (let x = W - 1; x >= 0; x--) { const i = r + x; if (valid[i]) last = i; else if (last >= 0) cp(last, i); }
    last = -1;
    for (let x = 0; x < W; x++) { const i = r + x; if (valid[i]) last = i; else if (last >= 0) cp(last, i); }
  }
}

// Snap = thumb and middle finger pressed together, then released fast. Needs a mic click to count.
function handLogic(r, ts) {
  const L = r.landmarks && r.landmarks[0];
  if (!L) { hist.length = 0; return; }
  const p = (i) => [L[i].x * W, L[i].y * H];
  const dd = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const d = dd(p(4), p(12)) / (dd(p(0), p(9)) || 1);
  hist.push({ t: ts, d });
  while (hist[0].t < ts - 600) hist.shift();
  const thr = 0.2 + 0.035 * cfg.sensitivity;
  const touching = hist.filter((h) => h.d < thr);
  if (touching.length >= 2 && d > thr + 0.25 && ts - touching[touching.length - 1].t < 300) {
    handT = ts; hist.length = 0;
  }
}

function spawn(f, mk) {
  const step = 3, max = Math.ceil(W / step) * Math.ceil(H / step), wv = WIND[cfg.direction];
  P = { n: 0, x: new Float32Array(max), y: new Float32Array(max), d: new Float32Array(max), dist: new Float32Array(max),
        wx: new Float32Array(max), wy: new Float32Array(max), ph: new Float32Array(max), c: new Uint8Array(max * 3) };
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
    const i = y * W + x;
    if (mk[i * 4] < 128) continue;
    const k = P.n++;
    P.x[k] = x; P.y[k] = y; P.d[k] = dis[i]; P.dist[k] = W * (0.12 + Math.random() * 0.35); P.ph[k] = Math.random() * 6.28;
    if (cfg.direction === 'random') { const a = Math.random() * 6.283; P.wx[k] = Math.cos(a); P.wy[k] = Math.sin(a); }
    else { P.wx[k] = wv[0] + (Math.random() - 0.5) * 0.5; P.wy[k] = wv[1] + (Math.random() - 0.5) * 0.5; }
    P.c[k * 3] = f[i * 4] * 0.72 + 150 * 0.28; P.c[k * 3 + 1] = f[i * 4 + 1] * 0.72 + 132 * 0.28; P.c[k * 3 + 2] = f[i * 4 + 2] * 0.72 + 114 * 0.28;
  }
}

function drawParticles(f, e, D, Ls) {
  if (!P || state === 'gone') return;
  for (let k = 0; k < P.n; k++) {
    const u = (e - P.d[k] * D) / Ls;
    if (u <= 0 || u >= 1) continue;
    const mv = Math.pow(u, 1.5) * P.dist[k], curl = Math.sin(u * 7 + P.ph[k]) * 14 * u;
    const px = (P.x[k] + P.wx[k] * mv - P.wy[k] * curl) | 0, py = (P.y[k] + P.wy[k] * mv + P.wx[k] * curl) | 0;
    const a = (1 - u) * 0.9;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const xx = px + dx, yy = py + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
      const j = (yy * W + xx) * 4;
      f[j] += (P.c[k * 3] - f[j]) * a; f[j + 1] += (P.c[k * 3 + 1] - f[j + 1]) * a; f[j + 2] += (P.c[k * 3 + 2] - f[j + 2]) * a;
    }
  }
}

function process(m) {
  const t = performance.now(), nowW = m.ts;
  const img = cx.getImageData(0, 0, W, H), f = img.data;
  handLogic(hands.detectForVideo(cam, t), nowW);

  let pm = null, mw = 0, mh = 0;
  seg.segmentForVideo(cam, t, (r) => {
    const ms = r.confidenceMasks;
    // Last mask is the "person" channel for the selfie model.
    if (ms && ms.length) { const k = ms[ms.length - 1]; pm = k.getAsFloat32Array().slice(); mw = k.width; mh = k.height; }
  });
  if (!pm) return cam;
  dilate(pm, mw, mh, Math.max(2, Math.round(mw / 80)));
  if (!sm || sm.width !== mw || sm.height !== mh) { sm = new OffscreenCanvas(mw, mh); smx = sm.getContext('2d'); smd = smx.createImageData(mw, mh); }
  for (let i = 0; i < pm.length; i++) { const v = pm[i] * 255; smd.data[i * 4] = v; smd.data[i * 4 + 1] = v; smd.data[i * 4 + 2] = v; smd.data[i * 4 + 3] = 255; }
  smx.putImageData(smd, 0, 0);
  bx.imageSmoothingEnabled = true; bx.drawImage(sm, 0, 0, W, H);
  const mk = bx.getImageData(0, 0, W, H).data;

  // Learn the empty room from every pixel the person is not covering.
  for (let i = 0, j = 0; i < W * H; i++, j += 4) {
    if (mk[j] >= 13) continue;
    if (!valid[i]) { valid[i] = 1; nInvalid--; plate[j] = f[j]; plate[j + 1] = f[j + 1]; plate[j + 2] = f[j + 2]; }
    else { plate[j] += (f[j] - plate[j]) * 0.05; plate[j + 1] += (f[j + 1] - plate[j + 1]) * 0.05; plate[j + 2] += (f[j + 2] - plate[j + 2]) * 0.05; }
  }

  if (!dis || disDir !== cfg.direction) computeDis();
  if (handT && nowW - handT < 700 && Math.abs(handT - m.click) < 400 && nowW - lastTrig > 1500) { handT = 0; lastTrig = nowW; req = true; }
  if (req) {
    req = false;
    if (state === 'visible' || state === 'gone') { state = state === 'visible' ? 'vanishing' : 'returning'; t0 = t; spawn(f, mk); }
  }

  const T = cfg.duration * 1000;
  let e = 0;
  if (state === 'vanishing' || state === 'returning') {
    const el = t - t0;
    if (el >= T) state = state === 'vanishing' ? 'gone' : 'visible';
    else e = state === 'vanishing' ? el : T - el;
  }
  if (state === 'gone') e = T;

  if (state !== 'visible') {
    const D = T * 0.6, Ls = T * 0.4, fade = T * 0.06;
    if (nInvalid > 0) smear();
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      const mv = mk[j] / 255;
      if (mv < 0.04) continue;
      const rem = Math.min(1, Math.max(0, (e - dis[i] * D) / fade));
      const a = Math.min(1, Math.max(0, (mv - 0.1) / 0.5)) * rem;
      if (a > 0) { f[j] += (plate[j] - f[j]) * a; f[j + 1] += (plate[j + 1] - f[j + 1]) * a; f[j + 2] += (plate[j + 2] - f[j + 2]) * a; }
    }
    drawParticles(f, e, D, Ls);
    cx.putImageData(img, 0, 0);
  }
  return cam;
}

async function onMsg(e) {
  const m = e.data;
  if (m.t === 'cmd') { if (m.name === 'snap') req = true; else if (m.name === 'recapture') resetPlate(); return; }
  if (m.t !== 'frame') return;
  cfg = m.cfg || cfg;
  const bmp = m.bmp, h = Math.round((W * bmp.height) / bmp.width);
  if (h !== H) setup(h);
  cx.drawImage(bmp, 0, 0, W, H); bmp.close();
  let out = cam;
  if (cfg.enabled) {
    if (!mlState) initML();
    if (mlState === 2) { try { out = process(m); } catch (err) { console.warn('[Snap Vanish]', err); } }
    else req = false;
  } else { state = 'visible'; req = false; }
  const res = await createImageBitmap(out);
  port.postMessage({ t: 'out', id: m.id, bmp: res, muted: state === 'vanishing' || state === 'gone' }, [res]);
}
