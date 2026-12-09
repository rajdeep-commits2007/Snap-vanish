// One-time setup: downloads MediaPipe (hand tracking + person segmentation) into ./vendor.
// Needs Node 18 or newer. After this the extension works offline.
import { mkdir, writeFile } from 'node:fs/promises';
const V = '0.10.14';
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${V}`;
const GCS = 'https://storage.googleapis.com/mediapipe-models';
const files = {
  'vendor/vision_bundle.mjs': `${CDN}/vision_bundle.mjs`,
  'vendor/wasm/vision_wasm_internal.js': `${CDN}/wasm/vision_wasm_internal.js`,
  'vendor/wasm/vision_wasm_internal.wasm': `${CDN}/wasm/vision_wasm_internal.wasm`,
  'vendor/wasm/vision_wasm_nosimd_internal.js': `${CDN}/wasm/vision_wasm_nosimd_internal.js`,
  'vendor/wasm/vision_wasm_nosimd_internal.wasm': `${CDN}/wasm/vision_wasm_nosimd_internal.wasm`,
  'vendor/hand_landmarker.task': `${GCS}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
  'vendor/selfie_segmenter.tflite': `${GCS}/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite`,
};
await mkdir('vendor/wasm', { recursive: true });
for (const [path, url] of Object.entries(files)) {
  process.stdout.write(`Downloading ${path} ... `);
  const r = await fetch(url);
  if (!r.ok) { console.log(`failed (${r.status}) from ${url}`); process.exit(1); }
  await writeFile(path, Buffer.from(await r.arrayBuffer()));
  console.log('ok');
}
console.log('\nDone. Now load this folder in chrome://extensions (Developer mode, Load unpacked).');
