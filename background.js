// Where a capture goes: the household library server, and nowhere else.
//
// This used to try two destinations — a loopback bridge on this machine and a
// Cloudflare Worker — because a browser away from home could reach only one of
// them. That turned out to be a problem the project does not have: TikTok keeps
// the favorites list server-side, and the capture reads it from TikTok's own
// authenticated API. A capture made at home therefore already includes
// everything favorited anywhere — at school, on a phone, on somebody else's
// wifi. One reachable server is enough, so there is one.
//
// The server is named by its LAN address, because that is the only thing that
// differs between one house and the next. Nothing here is hardcoded to a host.

const SERVER_URL_KEY = 'library_server_url';
const TOKEN_KEY = 'library_token';
const ACCOUNT_KEY = 'library_account';

function readSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get([SERVER_URL_KEY, TOKEN_KEY, ACCOUNT_KEY], (stored) => resolve({
      serverUrl: String(stored[SERVER_URL_KEY] || '').replace(/\/+$/, ''),
      token: String(stored[TOKEN_KEY] || ''),
      account: String(stored[ACCOUNT_KEY] || ''),
    }));
  });
}

/**
 * The favorites order is the capture order: TikTok lists the newest save first,
 * so a video's position in the list is its rank. The same id arrives twice when
 * the feed repeats a page, and a rank is meaningless for a repeat.
 */
function savesFromPayload(payload) {
  const ids = Array.isArray(payload && payload.videoIds) ? payload.videoIds : [];
  const seen = new Set();
  const videos = [];
  for (const raw of ids) {
    const id = String(raw == null ? '' : raw).trim();
    if (!/^\d+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    videos.push({ id, rank: videos.length });
  }
  return videos;
}

/**
 * Posts the capture as the signed-in account. A 401 means the session ran out,
 * so the token is dropped rather than retried forever and the popup can ask for
 * the PIN again.
 */
async function sendCapture(videos, settings) {
  const response = await fetch(`${settings.serverUrl}/v1/saves`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.token}`,
    },
    body: JSON.stringify({ videos }),
  });

  if (response.status === 401) {
    await new Promise((resolve) => chrome.storage.local.remove(TOKEN_KEY, resolve));
    throw new Error('Your sign-in expired. Enter your PIN again.');
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `HTTP ${response.status}`);
  }
  return {
    recorded: Number(body.recorded || 0),
    pending: Number(body.pending || 0),
    account: body.user || settings.account,
  };
}

async function dispatchCapture(payload) {
  const settings = await readSettings();
  if (!settings.serverUrl) {
    return { ok: false, error: 'Set the library address in the extension popup first.' };
  }
  if (!settings.token) {
    return { ok: false, error: 'Sign in with your name and PIN in the extension popup first.' };
  }

  const videos = savesFromPayload(payload);
  if (!videos.length) {
    return { ok: false, error: 'The capture found no videos to send.' };
  }

  try {
    const result = await sendCapture(videos, settings);
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'CAPTURE_FAVORITES') {
    dispatchCapture(message.payload).then((outcome) => {
      sendResponse({ ok: outcome.ok, result: outcome.result, error: outcome.error });
    }).catch((error) => {
      sendResponse({ ok: false, error: String(error) });
    });
    return true;
  }

  if (message.type === 'PING') {
    sendResponse({ ok: true, extension: 'TikTok Favorites Capture' });
    return true;
  }

  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  console.log('TikTok Favorites Capture installed');
});

// The popup and the tests both need these; a service worker has no exports, so
// they hang off the global object where a module loader can find them.
if (typeof globalThis !== 'undefined') {
  globalThis.libraryCapture = {
    SERVER_URL_KEY,
    TOKEN_KEY,
    ACCOUNT_KEY,
    savesFromPayload,
    sendCapture,
    dispatchCapture,
    readSettings,
  };
}
