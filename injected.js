// Runs in the page (MAIN world). Wraps getUserMedia so the call app receives the processed stream.
(() => {
  if (window.__snapVanish) return;
  window.__snapVanish = true;
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;

  let port = null, lastClick = 0, muted = false, pid = 0;
  let cfg = { enabled: true, sensitivity: 5, duration: 3, direction: 'right' };
  const pipes = new Map(), gains = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let resolveReady;
  const ready = new Promise((r) => { resolveReady = r; setTimeout(r, 3000); });

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.source !== 'snapvanish') return;
    if (d.type === 'port' && e.ports[0]) { port = e.ports[0]; port.onmessage = onPort; resolveReady(); }
    else if (d.type === 'cfg') cfg = d.cfg;
    else if (port && (d.type === 'snap' || d.type === 'recapture')) port.postMessage({ t: 'cmd', name: d.type });
  });

  function setMuted(v) {
    if (v === muted) return;
    muted = v;
    gains.forEach((g) => g.gain.setTargetAtTime(v ? 0 : 1, g.context.currentTime, 0.015));
  }

  function onPort(e) {
    const m = e.data;
    if (m.t !== 'out') return;
    const p = pipes.get(m.id);
    if (!p) { m.bmp.close(); return; }
    p.busy = false;
    if (p.cv.width !== m.bmp.width || p.cv.height !== m.bmp.height) { p.cv.width = m.bmp.width; p.cv.height = m.bmp.height; }
    p.cx.drawImage(m.bmp, 0, 0);
    m.bmp.close();
    p.gotFirst(true);
    setMuted(m.muted);
  }

  async function videoPipe(vt) {
    const id = ++pid;
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.srcObject = new MediaStream([vt]);
    try { await v.play(); } catch (e) {}
    const cv = document.createElement('canvas');
    cv.width = 640; cv.height = 480;
    const p = { cv, cx: cv.getContext('2d'), busy: false, sent: 0, alive: true };
    p.first = new Promise((r) => (p.gotFirst = r));
    pipes.set(id, p);

    const tick = async () => {
      if (!p.alive) return;
      if (p.busy && performance.now() - p.sent > 2000) p.busy = false;
      if (!p.busy && v.videoWidth) {
        p.busy = true; p.sent = performance.now();
        try {
          const bmp = await createImageBitmap(v, { resizeWidth: 640, resizeHeight: Math.round((640 * v.videoHeight) / v.videoWidth) });
          port.postMessage({ t: 'frame', id, bmp, ts: Date.now(), click: lastClick, cfg }, [bmp]);
        } catch (e) { p.busy = false; }
      }
      requestAnimationFrame(tick);
    };
    tick();

    const ok = await Promise.race([p.first, sleep(3000).then(() => false)]);
    if (!ok) { p.alive = false; pipes.delete(id); return null; }
    const track = cv.captureStream(30).getVideoTracks()[0];
    const stop = track.stop.bind(track);
    track.stop = () => { stop(); p.alive = false; pipes.delete(id); vt.stop(); };
    return track;
  }

  async function audioChain(at) {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    await Promise.race([ctx.resume(), sleep(800)]);
    if (ctx.state !== 'running') { ctx.close(); return at; } // never risk a dead mic
    const src = ctx.createMediaStreamSource(new MediaStream([at]));
    const an = ctx.createAnalyser(); an.fftSize = 1024; src.connect(an);
    const g = ctx.createGain(); g.gain.value = muted ? 0 : 1;
    const dst = ctx.createMediaStreamDestination();
    src.connect(g); g.connect(dst); gains.push(g);

    // Click detector: sharp sample-to-sample jumps well above the running noise floor.
    const buf = new Float32Array(an.fftSize);
    let ema = 0.005;
    const timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let pk = 0;
      for (let i = 1; i < buf.length; i++) { const d = Math.abs(buf[i] - buf[i - 1]); if (d > pk) pk = d; }
      const thr = Math.max(0.03, ema * (12 - cfg.sensitivity * 0.9)), now = Date.now();
      if (pk > thr) { if (now - lastClick > 150) lastClick = now; }
      else ema = ema * 0.98 + pk * 0.02;
    }, 8);

    const track = dst.stream.getAudioTracks()[0];
    const stop = track.stop.bind(track);
    track.stop = () => { stop(); clearInterval(timer); at.stop(); gains.splice(gains.indexOf(g), 1); ctx.close(); };
    return track;
  }

  async function wrap(stream) {
    const vt = stream.getVideoTracks()[0], at = stream.getAudioTracks()[0];
    const out = new MediaStream();
    if (vt) {
      const t = await videoPipe(vt);
      if (!t) return stream; // processor unavailable: hand back the untouched stream
      out.addTrack(t);
    }
    if (at) out.addTrack(await audioChain(at));
    return out;
  }

  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async function (constraints) {
    const stream = await orig(constraints);
    try {
      await ready;
      if (!port || !cfg.enabled) return stream;
      return await wrap(stream);
    } catch (err) {
      console.warn('[Snap Vanish] falling back to the normal stream', err);
      return stream;
    }
  };
})();
