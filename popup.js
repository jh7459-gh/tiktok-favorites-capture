const captureAllBtn = document.getElementById('captureAllBtn');
const captureNewBtn = document.getElementById('captureNewBtn');
const latestVideoIdLabel = document.getElementById('latestVideoIdLabel');
const statusEl = document.getElementById('status');
const versionLabel = document.getElementById('versionLabel');
const diagnosticsEl = document.getElementById('diagnostics');
const diagnosticsText = document.getElementById('diagnosticsText');
const STORAGE_KEY = 'tiktok_favorites_latest_video_id';
const FALLBACK_LATEST_ID = '7694075369086930206';
let activeCaptureId = null;
let activeCaptureTabId = null;

versionLabel.textContent = `Version ${chrome.runtime.getManifest().version}`;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.style.color = isError ? '#fca5a5' : '#a7f3d0';
}

function setDiagnostics(details) {
  if (!details) {
    diagnosticsEl.hidden = true;
    diagnosticsText.textContent = '';
    return;
  }
  diagnosticsText.textContent = JSON.stringify(details, null, 2);
  diagnosticsEl.hidden = false;
  diagnosticsEl.open = true;
}

function formatProgress(progress) {
  const uniqueCount = Number(progress.uniqueVideoCount || 0).toLocaleString();
  const expected = progress.expectedFavoritesCount;
  const expectedLabel = expected !== null && expected !== undefined
    ? ` / ${progress.expectedFavoritesCountDisplay || Number(expected).toLocaleString()} on TikTok`
    : '';

  if (progress.phase === 'retrying') {
    return `Retrying Favorites page ${progress.page} (attempt ${progress.attempt})… ${uniqueCount} unique videos collected${expectedLabel}.`;
  }
  if (progress.phase === 'saving') {
    return `Read ${Number(progress.pagesCompleted || 0).toLocaleString()} pages (${uniqueCount} unique videos${expectedLabel}); saving capture…`;
  }
  if (progress.phase === 'complete') {
    if (progress.stoppedAtBoundary) {
      return `Found known video ${progress.boundaryVideoId} after ${Number(progress.pagesCompleted || 0).toLocaleString()} pages; saving ${uniqueCount} new videos…`;
    }
    return `Read ${Number(progress.pagesCompleted || 0).toLocaleString()} Favorites pages (${uniqueCount} unique videos${expectedLabel}); preparing save…`;
  }
  return `Fetching Favorites page ${progress.page}… ${uniqueCount} unique videos collected${expectedLabel}.`;
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'CAPTURE_PROGRESS'
    || message.captureId !== activeCaptureId
    || sender.tab?.id !== activeCaptureTabId
    || !message.progress) return false;
  setStatus(formatProgress(message.progress));
  return false;
});

function setLatestKnownId(id) {
  if (!id) {
    latestVideoIdLabel.textContent = `Latest known ID: ${FALLBACK_LATEST_ID}`;
    return;
  }
  latestVideoIdLabel.textContent = `Latest known ID: ${id}`;
}

async function getLatestVideoId() {
  return new Promise((resolve) => {
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      const storedValue = String(result[STORAGE_KEY] || '').trim();
      const value = storedValue || FALLBACK_LATEST_ID;
      setLatestKnownId(value);
      resolve(value);
    });
  });
}

function sendCaptureMessage(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const runtimeError = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
      resolve({ response, error: runtimeError });
    });
  });
}

async function injectCaptureScripts(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['favorites_api_page.js'],
    world: 'MAIN',
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
    world: 'ISOLATED',
  });
}

async function captureCurrentTab(mode = 'all') {
  if (activeCaptureId) return;
  setDiagnostics(null);
  setStatus(mode === 'new' ? 'Checking for new favorites...' : 'Checking current tab...');
  let captureStarted = false;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];

    if (!activeTab || !activeTab.id) {
      setStatus('No active tab found.', true);
      return;
    }

    activeCaptureId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    activeCaptureTabId = activeTab.id;
    captureStarted = true;
    captureAllBtn.disabled = true;
    captureNewBtn.disabled = true;

    const latestVideoId = (await getLatestVideoId()).trim();
    const captureRequest = {
      type: 'CAPTURE_FAVORITES_API',
      captureId: activeCaptureId,
      mode,
      latestVideoId: mode === 'new' ? latestVideoId : undefined,
    };

    let { response, error } = await sendCaptureMessage(activeTab.id, captureRequest);
    if (error) {
      try {
        await injectCaptureScripts(activeTab.id);
        ({ response, error } = await sendCaptureMessage(activeTab.id, captureRequest));
      } catch (injectionError) {
        setStatus(`Couldn't initialize capture on this tab: ${injectionError.message || injectionError}`, true);
        return;
      }
    }

    if (error) {
      setStatus(`TikTok capture script did not respond: ${error}`, true);
      return;
    }
    if (!response || !response.ok) {
      setDiagnostics(response?.debug
        ? { extensionVersion: chrome.runtime.getManifest().version, ...response.debug }
        : null);
      setStatus(response?.error || 'Capture request failed.', true);
      return;
    }

    const payload = response.payload || {};
    if (payload.isPrivateAccountPage) {
      setStatus('This is a private account page; no favorites are visible.', true);
      return;
    }
    if (!payload.isFavoritesPage) {
      setStatus('This is not a Favorites page. Select the Favorites tab first.', true);
      return;
    }

    const sent = response.saved || null;
    const count = payload.videoIds?.length ?? 0;
    const apiCount = payload.apiCapture?.uniqueVideoCount ?? count;
    const expected = payload.expectedFavoritesCount;
    const approximate = payload.expectedFavoritesCountApproximate ? '~' : '';
    const countNote = expected !== null && expected !== undefined
      && !(mode === 'new' && payload.apiCapture?.stoppedAtBoundary)
      ? `; TikTok shows ${approximate}${payload.expectedFavoritesCountDisplay} posts${expected > apiCount ? ` (${expected - apiCount} not returned by the feed)` : ''}`
      : '';
    const pages = payload.apiCapture?.requestPages;
    setDiagnostics({
      extensionVersion: chrome.runtime.getManifest().version,
      captureMethod: payload.captureMethod,
      apiCapture: payload.apiCapture,
      expectedFavoritesCount: payload.expectedFavoritesCount,
      expectedFavoritesCountDisplay: payload.expectedFavoritesCountDisplay,
      sent,
    });
    setStatus(`${mode === 'new' ? 'New favorites' : 'Favorites'} saved (${count} unique videos${pages ? `, ${pages} API pages` : ''}; no scrolling)${countNote}.${describeResult(sent)}`);
  } catch (error) {
    setDiagnostics({ extensionVersion: chrome.runtime.getManifest().version, error: String(error) });
    setStatus(String(error), true);
  } finally {
    if (captureStarted) {
      activeCaptureId = null;
      activeCaptureTabId = null;
      captureAllBtn.disabled = false;
      captureNewBtn.disabled = false;
    }
  }
}

captureAllBtn.addEventListener('click', () => captureCurrentTab('all'));
captureNewBtn.addEventListener('click', () => captureCurrentTab('new'));

getLatestVideoId();

// ----------------------------------------------------- the library server
//
// One address: the Mac on the home network. Signing in here stores a session
// token, and the background worker posts every capture to that one place.

const SERVER_URL_KEY = 'library_server_url';
const TOKEN_KEY = 'library_token';
const ACCOUNT_KEY = 'library_account';

const serverUrlInput = document.getElementById('serverUrl');
const accountNameInput = document.getElementById('accountName');
const accountPinInput = document.getElementById('accountPin');
const signInBtn = document.getElementById('signIn');
const signOutBtn = document.getElementById('signOut');
const serverStateEl = document.getElementById('serverState');
const testBtn = document.getElementById('testServer');

const readStored = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
const writeStored = (values) => new Promise((resolve) => chrome.storage.local.set(values, resolve));
const removeStored = (keys) => new Promise((resolve) => chrome.storage.local.remove(keys, resolve));

/** Accepts "192.168.1.20:8765" as well as a full URL, because that is what a
 *  person reads off the server's own startup line. */
function normalizeServerUrl(value) {
  let text = String(value || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    if (!url.port && url.protocol === 'http:') url.port = '8765';
    return url.origin;
  } catch (error) {
    return '';
  }
}

function describeResult(result) {
  if (!result) return '';
  const recorded = Number(result.recorded || 0).toLocaleString();
  const pending = Number(result.pending || 0);
  const waiting = pending
    ? ` ${pending.toLocaleString()} still need downloading and summarizing.`
    : ' Everything in it is already summarized.';
  return ` Recorded ${recorded} favorites for ${result.account || 'you'}.${waiting}`;
}

async function renderServerState() {
  const stored = await readStored([SERVER_URL_KEY, TOKEN_KEY, ACCOUNT_KEY]);
  serverUrlInput.value = stored[SERVER_URL_KEY] || '';
  const signedIn = Boolean(stored[TOKEN_KEY]);
  signOutBtn.hidden = !signedIn;
  signInBtn.textContent = signedIn ? 'Sign in again' : 'Sign in';
  if (signedIn) accountNameInput.value = String(stored[ACCOUNT_KEY] || '');

  if (!stored[SERVER_URL_KEY]) {
    serverStateEl.textContent = 'No library address yet. Ask for the one the Mac prints when it starts, for example 192.168.1.20:8765.';
    return;
  }
  serverStateEl.textContent = signedIn
    ? `Signed in as ${stored[ACCOUNT_KEY] || 'this account'}. Captures go to ${stored[SERVER_URL_KEY]}.`
    : `Not signed in to ${stored[SERVER_URL_KEY]}.`;
}

/** A server on a host the manifest does not list has to be granted first. */
async function ensureHostAccess(url) {
  let origin;
  try {
    origin = `${new URL(url).origin}/*`;
  } catch (error) {
    return false;
  }
  if (await chrome.permissions.contains({ origins: [origin] })) return true;
  return chrome.permissions.request({ origins: [origin] });
}

async function testServer() {
  const url = normalizeServerUrl(serverUrlInput.value);
  if (!url) {
    setStatus('That does not look like an address.', true);
    return;
  }
  testBtn.disabled = true;
  try {
    if (!await ensureHostAccess(url)) {
      setStatus('Chrome did not grant access to that address.', true);
      return;
    }
    const response = await fetch(`${url}/healthz`);
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) {
      setStatus(`Reached ${url} but it is not the library.`, true);
      return;
    }
    await writeStored({ [SERVER_URL_KEY]: url });
    await renderServerState();
    setStatus(`Found the library at ${url}.`);
  } catch (error) {
    setStatus(`Could not reach ${url}. Is the Mac awake and on the same network?`, true);
  } finally {
    testBtn.disabled = false;
  }
}

async function signIn() {
  const url = normalizeServerUrl(serverUrlInput.value);
  const displayName = accountNameInput.value.trim();
  const pin = accountPinInput.value.trim();
  if (!url || !displayName || !pin) {
    setStatus('An address, your name and your PIN are all needed.', true);
    return;
  }

  signInBtn.disabled = true;
  try {
    if (!await ensureHostAccess(url)) {
      setStatus('Chrome did not grant access to that address.', true);
      return;
    }
    const response = await fetch(`${url}/v1/auth/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName, pin }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.token) {
      setStatus(body.error || `Sign-in failed (HTTP ${response.status}).`, true);
      return;
    }
    await writeStored({
      [SERVER_URL_KEY]: url,
      [TOKEN_KEY]: body.token,
      [ACCOUNT_KEY]: (body.user && body.user.displayName) || displayName,
    });
    // The PIN is not kept anywhere: the session token replaces it.
    accountPinInput.value = '';
    await renderServerState();
    setStatus(`Signed in as ${(body.user && body.user.displayName) || displayName}.`);
  } catch (error) {
    setStatus(`Could not reach that library: ${error.message || error}`, true);
  } finally {
    signInBtn.disabled = false;
  }
}

async function signOut() {
  await removeStored([TOKEN_KEY, ACCOUNT_KEY]);
  accountPinInput.value = '';
  await renderServerState();
  setStatus('Signed out.');
}

signInBtn.addEventListener('click', signIn);
signOutBtn.addEventListener('click', signOut);
testBtn.addEventListener('click', testServer);

renderServerState();
