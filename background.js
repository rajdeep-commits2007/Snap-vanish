chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'snap-toggle') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) chrome.tabs.sendMessage(tab.id, { cmd: 'snap' }).catch(() => {});
});
