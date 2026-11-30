import { matchDead, type DeadFp } from './guard';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

async function check(tabId: number, url?: string, title?: string) {
  if (!url) return;
  const { dead = [] } = (await chrome.storage.local.get('dead')) as { dead?: DeadFp[] };
  const hit = dead.length ? matchDead(dead, url, title ?? '') : null;
  await chrome.action.setBadgeText({ tabId, text: hit ? '!' : '' });
  if (hit) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#B91C1C' });
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' || info.title) check(tabId, tab.url, tab.title);
});
