// Saves the animation's sound cues (window.__CUES) to cues.json via the test Chromium.
import fs from 'fs';
const t = await (await fetch('http://127.0.0.1:9222/json/new?http://127.0.0.1:8765/%23render', { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
await new Promise((r) => setTimeout(r, 1500));
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'JSON.stringify({d: window.__DURATION, cues: window.__CUES})', returnByValue: true } }));
ws.onmessage = async (e) => { const m = JSON.parse(e.data); if (m.id === 1) { fs.writeFileSync(new URL('./cues.json', import.meta.url), m.result.result.value); await fetch(`http://127.0.0.1:9222/json/close/${t.id}`); ws.close(); console.log('cues saved'); process.exit(0); } };
