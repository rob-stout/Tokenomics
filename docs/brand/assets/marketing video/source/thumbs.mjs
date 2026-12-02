// Renders YouTube thumbnail variants from the film's own frames: node thumbs.mjs
import fs from 'fs';
const SHOTS = [
  { name: 'thumb-every-limit', at: 9000, stage: 'translate(144px,-25px) scale(0.85)',
    head: 'Every AI limit. <span style="color:var(--blue)">One place.</span>', top: 790, fade: false },
  { name: 'thumb-mid-thought', at: 16000, stage: 'translate(-672px,-470px) scale(1.7)',
    head: 'Cut off <span style="color:var(--orange)">mid-thought?</span>', top: 800, fade: true },
];
const t = await (await fetch('http://127.0.0.1:9222/json/new?http://127.0.0.1:8765/%23render', { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await new Promise((r) => setTimeout(r, 1500));
await evalJs('document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode().catch(()=>0)))).then(() => 1)');
for (const s of SHOTS) {
  await evalJs(`(() => {
    window.__seek(${s.at});
    document.documentElement.style.background = document.body.style.background = '#F3EFE5';
    document.querySelectorAll('.caption').forEach(c => c.style.visibility = 'hidden');
    const st = document.getElementById('stage'); st.style.transform = ${JSON.stringify(s.stage)};
    let h = document.getElementById('thumbhead');
    if (!h) { h = document.createElement('div'); h.id = 'thumbhead'; document.body.appendChild(h); }
    h.style.cssText = 'position:fixed;left:0;width:1920px;top:${s.top}px;text-align:center;font:700 128px/1.05 "DM Sans";letter-spacing:-0.035em;color:#0E334D;z-index:9';
    h.innerHTML = ${JSON.stringify(s.head)};
    let f = document.getElementById('thumbfade');
    if (!f) { f = document.createElement('div'); f.id = 'thumbfade'; document.body.appendChild(f); }
    f.style.cssText = 'position:fixed;left:0;top:620px;width:1920px;height:460px;z-index:8;background:linear-gradient(rgba(243,239,230,0),rgba(243,239,230,.6) 22%,#F3EFE6 50%);display:${s.fade ? 'block' : 'none'}';
    return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  })()`);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1920, height: 1080, scale: 1 } });
  fs.writeFileSync(`${s.name}.png`, Buffer.from(shot.result.data, 'base64'));
  console.log('wrote', s.name);
}
await fetch(`http://127.0.0.1:9222/json/close/${t.id}`); ws.close();
