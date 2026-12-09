const DEF = { enabled: true, sensitivity: 5, duration: 3, direction: 'right' };
const $ = (id) => document.getElementById(id);
const show = () => { $('sensv').textContent = $('sens').value; $('durv').textContent = $('dur').value + ' s'; };
chrome.storage.sync.get(DEF).then((c) => {
  $('on').checked = c.enabled; $('sens').value = c.sensitivity; $('dur').value = c.duration; $('dir').value = c.direction; show();
});
const save = () => {
  show();
  chrome.storage.sync.set({ enabled: $('on').checked, sensitivity: +$('sens').value, duration: +$('dur').value, direction: $('dir').value });
};
['on', 'sens', 'dur', 'dir'].forEach((id) => $(id).addEventListener('input', save));

const send = async (cmd) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { await chrome.tabs.sendMessage(tab.id, { cmd }); $('msg').textContent = ''; }
  catch (e) { $('msg').textContent = 'Open a Meet, Teams or Zoom tab first, then try again.'; }
};
$('snap').addEventListener('click', () => send('snap'));
$('recap').addEventListener('click', () => send('recapture'));

const status = (s) => { $('status').textContent = 'Models: ' + (s || 'not loaded yet (starts when a call uses the camera)'); };
chrome.storage.local.get('status').then((r) => status(r.status));
chrome.storage.onChanged.addListener((ch) => { if (ch.status) status(ch.status.newValue); });
