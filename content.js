// Isolated-world bridge: settings, commands, and the private channel to the processor frame.
(() => {
  const DEF = { enabled: true, sensitivity: 5, duration: 3, direction: 'right' };
  const post = (type, extra = {}, transfer = []) =>
    window.postMessage({ source: 'snapvanish', type, ...extra }, '*', transfer);
  const sendCfg = () => chrome.storage.sync.get(DEF).then((cfg) => post('cfg', { cfg }));

  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('processor.html');
  frame.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0;pointer-events:none;border:0';
  frame.addEventListener('load', () => {
    const ch = new MessageChannel();
    frame.contentWindow.postMessage({ type: 'port', port: ch.port2 }, '*', [ch.port2]);
    post('port', {}, [ch.port1]);
    sendCfg();
  });
  document.documentElement.appendChild(frame);

  chrome.storage.onChanged.addListener(sendCfg);
  chrome.runtime.onMessage.addListener((m) => {
    if (m && (m.cmd === 'snap' || m.cmd === 'recapture')) post(m.cmd);
  });
})();
