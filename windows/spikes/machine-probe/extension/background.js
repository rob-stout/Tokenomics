// Sends 20 native messages, one process each, and reports timings to the probe script.
(async () => {
  const result = { browser: navigator.userAgent, times: [] };
  try {
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      result.reply = await chrome.runtime.sendNativeMessage('com.tokenomics.probe', { hello: i });
      result.times.push(Math.round(performance.now() - start));
    }
  } catch (e) { result.error = String(e); }
  await fetch('http://127.0.0.1:8123/', { method: 'POST', body: JSON.stringify(result) });
})();
