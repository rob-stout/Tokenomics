// Renders index.html frame by frame through Chrome DevTools (test Chromium on :9222)
// and stitches an MP4 with ffmpeg. Usage: node render.mjs [fps] [out.mp4]
import fs from 'fs';
import { execFileSync } from 'child_process';
const fps = Number(process.argv[2] || 30);
const out = process.argv[3] || 'tokenomics-intro.mp4';
const SQUARE = process.env.SQUARE === '1';
const CLIP = SQUARE ? { x: 420, y: 0, width: 1080, height: 1080, scale: 1 } : { x: 0, y: 0, width: 1920, height: 1080, scale: 1 };
const dir = new URL('./frames/', import.meta.url).pathname;
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });

const t = await (await fetch('http://127.0.0.1:9222/json/new?http://127.0.0.1:8765/' + (SQUARE ? '%3Fsquare' : '') + '%23render', { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await new Promise((r) => setTimeout(r, 1500));
await evalJs('document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode().catch(()=>0)))).then(() => 1)');
const duration = await evalJs('window.__DURATION');
const frames = Math.ceil((duration / 1000) * fps);
for (let f = 0; f < frames; f++) {
  await evalJs(`window.__seek(${(f * 1000) / fps}); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: CLIP });
  fs.writeFileSync(`${dir}f${String(f).padStart(5, '0')}.png`, Buffer.from(shot.result.data, 'base64'));
  if (f % 100 === 0) console.log(`frame ${f}/${frames}`);
}
await fetch(`http://127.0.0.1:9222/json/close/${t.id}`);
ws.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}f%05d.png`,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'slow', '-movflags', '+faststart', out], { stdio: 'inherit' });
console.log('wrote', out);
