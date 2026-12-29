(() => {
  const SCRIPT_ID = 'tiktok-favorites-capture-script';
  const PROCESSED_KEY = 'tiktok_favorites_processed_ids';
  const API_BRIDGE_CHANNEL = 'tiktok-favorites-api-bridge-v1';

  function dedupe(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function cleanUrl(rawUrl) {
    if (!rawUrl) return null;
    try {
      const url = new URL(rawUrl, window.location.origin);
      return url.href;
    } catch (error) {
      return rawUrl;
    }
  }

  function getVideoId(rawUrl) {
    if (!rawUrl) return null;
    const match = rawUrl.match(/tiktok\.com\/[^/]+\/video\/(\d+)/i);
    if (match) return match[1];
    const matchAlt = rawUrl.match(/tiktok\.com\/(?:[^/]+\/)?video\/(\d+)/i);
    if (matchAlt) return matchAlt[1];
    return null;
  }

  function isFavoritesPageUrl(url) {
    if (!url) return false;
    return /\/favorites(?:$|[/?#])|\/saved(?:$|[/?#])|\/bookmarks(?:$|[/?#])/i.test(url);
  }

  function getSelectedCollectionTab() {
    const tabCandidates = Array.from(document.querySelectorAll('a, button, [role="tab"], span'));
    for (const node of tabCandidates) {
      const text = (node.textContent || '').trim();
      const normalized = text.toLowerCase();
      const ariaSelected = node.getAttribute('aria-selected');
      const ariaCurrent = node.getAttribute('aria-current');
      const className = (node.getAttribute('class') || '').toLowerCase();
      const label = (node.getAttribute('aria-label') || '').toLowerCase();
      const isVisible = typeof node.checkVisibility === 'function' ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
      const isTabLike = /favorites|saved|bookmarks|liked|videos/i.test(text) || /favorites|saved|bookmarks|liked|videos/.test(label);
      const isSelected = ariaSelected === 'true' || ariaCurrent === 'page' || /(?:^|[\s_-])(active|selected|current)(?:$|[\s_-])/i.test(className) || /selected/i.test(label);

      if (!isVisible || !isTabLike || !isSelected) continue;

      if (normalized === 'liked' || /liked/i.test(label) || /liked/i.test(text)) return 'liked';
      if (['favorites', 'saved', 'bookmarks', 'favourite', 'favourites'].includes(normalized) || /favorites|saved|bookmarks|favourite|favourites/i.test(label) || /favorites|saved|bookmarks|favourite|favourites/i.test(text)) return 'favorites';
      if (normalized === 'videos' || /videos/i.test(label) || /videos/i.test(text)) return 'videos';
    }

    if (/tiktok favorites/i.test(document.title)) return 'favorites';
    return null;
  }

  function getCollectionState(url = window.location.href) {
    if (/\/liked(?:$|[/?#])/i.test(url)) return 'liked';
    if (isFavoritesPageUrl(url)) return 'favorites';

    const selectedTab = getSelectedCollectionTab();
    if (selectedTab === 'liked') return 'liked';
    if (selectedTab === 'favorites') return 'favorites';
    if (document.title && /tiktok favorites/i.test(document.title)) return 'favorites';

    return 'unknown';
  }

  function isPrivateAccountPage() {
    const bodyText = document.body ? document.body.innerText || '' : '';
    return /This account is private|Follow this account/i.test(bodyText);
  }

  function extractVideoLinks() {
    const links = [];
    document.querySelectorAll('a[href*="/video/"]').forEach((element) => {
      if (typeof element.checkVisibility === 'function' && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
      let ancestor = element;
      while (ancestor && ancestor !== document.documentElement) {
        const style = window.getComputedStyle(ancestor);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return;
        ancestor = ancestor.parentElement;
      }
      const href = cleanUrl(element.getAttribute('href'));
      if (href && /tiktok\.com\/.*\/video\/\d+/i.test(href)) links.push(href);
    });
    return dedupe(links);
  }

  function addVideoLinks(videoLinksById, links) {
    let added = 0;
    links.forEach((link) => {
      const id = getVideoId(link);
      if (!id || videoLinksById.has(id)) return;
      videoLinksById.set(id, link);
      added += 1;
    });
    return added;
  }

  const LATEST_VIDEO_ID_KEY = 'tiktok_favorites_latest_video_id';

  async function getProcessedIds() {
    return new Promise((resolve) => {
      chrome.storage.local.get(PROCESSED_KEY, (result) => {
        const ids = result[PROCESSED_KEY] || [];
        resolve(new Set(Array.isArray(ids) ? ids.map((id) => String(id)) : []));
      });
    });
  }

  async function getLatestVideoId() {
    return new Promise((resolve) => {
      chrome.storage.local.get(LATEST_VIDEO_ID_KEY, (result) => {
        const value = result[LATEST_VIDEO_ID_KEY];
        resolve(value || null);
      });
    });
  }

  async function saveProcessedIds(ids) {
    const unique = dedupe([...ids]);
    await new Promise((resolve) => {
      chrome.storage.local.set({ [PROCESSED_KEY]: unique }, () => resolve());
    });
  }

  async function saveLatestVideoId(id) {
    if (!id) return;
    await new Promise((resolve) => {
      chrome.storage.local.set({ [LATEST_VIDEO_ID_KEY]: id }, () => resolve());
    });
  }

  async function mergeProcessedIds(idsToAdd) {
    const processed = await getProcessedIds();
    idsToAdd.forEach((id) => processed.add(id));
    await saveProcessedIds([...processed]);
    return processed;
  }

  function filterIdsForNewCapture(videoIds, processedIds, latestVideoId) {
    const boundary = new Set([
      ...Array.from(processedIds || []),
      ...(latestVideoId ? [String(latestVideoId)] : []),
    ]);

    if (!videoIds || videoIds.length === 0) return [];
    const knownIndex = videoIds.findIndex((id) => boundary.has(String(id)));
    if (knownIndex === -1) {
      return videoIds.slice(0, 250);
    }
    return videoIds.slice(0, Math.max(0, knownIndex));
  }

  function captureDomMetadata(videoLinks = extractVideoLinks()) {
    const textContent = document.body ? document.body.innerText || '' : '';
    const scripts = [...document.querySelectorAll('script')].map((script) => script.textContent || '').join('\n');
    const videoIds = dedupe(videoLinks.map(getVideoId).filter(Boolean));
    return {
      url: window.location.href,
      title: document.title,
      isFavoritesPage: getCollectionState() === 'favorites',
      selectedCollection: getCollectionState(),
      isPrivateAccountPage: isPrivateAccountPage(),
      timestamp: new Date().toISOString(),
      videoLinks,
      videoIds,
      textLength: textContent.length,
      htmlLength: document.documentElement ? document.documentElement.outerHTML.length : 0,
      scriptLength: scripts.length,
      pageSource: 'content-script'
    };
  }

  function requestFavoritesFromPageApi(captureId, onProgress, boundaryIds = []) {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        window.removeEventListener('message', onMessage);
        reject(new Error('Timed out waiting for TikTok’s Favorites API capture.'));
      }, 120000);

      function onMessage(event) {
        const response = event.data;
        if (event.source !== window || event.origin !== window.location.origin) return;
        if (!response || response.channel !== API_BRIDGE_CHANNEL || response.requestId !== requestId) return;
        if (response.type === 'CAPTURE_PROGRESS') {
          onProgress(response.progress);
          return;
        }
        if (response.type !== 'CAPTURE_RESULT') return;
        clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        if (!response.ok) {
          const error = new Error(response.error || 'TikTok Favorites API capture failed.');
          error.debug = response.debug || null;
          reject(error);
          return;
        }
        resolve(response.payload);
      }

      window.addEventListener('message', onMessage);
      window.postMessage({
        channel: API_BRIDGE_CHANNEL,
        type: 'CAPTURE_FAVORITES',
        requestId,
        captureId,
        boundaryIds,
      }, window.location.origin);
    });
  }

  function sendCaptureProgress(captureId, progress) {
    chrome.runtime.sendMessage({
      type: 'CAPTURE_PROGRESS',
      captureId,
      progress,
    }, () => {
      if (chrome.runtime.lastError) {
        // The popup may have closed while the capture continues.
      }
    });
  }

  // Where the capture goes is the background worker's decision, not this
  // script's: it posts to the household library server the popup is signed in to.
  function sendCaptureToLibrary(payload) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out while saving the Favorites capture.')), 120000);
      chrome.runtime.sendMessage({ type: 'CAPTURE_FAVORITES', payload }, (saved) => {
        clearTimeout(timeout);
        if (chrome.runtime.lastError) {
          reject(new Error(`Could not hand the capture to the extension: ${chrome.runtime.lastError.message}`));
          return;
        }
        if (!saved || !saved.ok) {
          reject(new Error(saved?.error || 'The capture was not saved anywhere.'));
          return;
        }
        resolve(saved.result);
      });
    });
  }

  async function captureAndSaveFavorites(message) {
    const collectionState = getCollectionState();
    if (collectionState !== 'favorites') {
      throw new Error(collectionState === 'liked'
        ? 'Liked tab is selected; capture blocked.'
        : 'Favorites tab could not be verified. Select the Favorites tab before capturing.');
    }

    const mode = (message.mode || 'all').toLowerCase() === 'new' ? 'new' : 'all';
    const latestVideoId = String(message.latestVideoId || (await getLatestVideoId()) || '').trim();
    const captureId = String(message.captureId || '');
    const processed = await getProcessedIds();
    const boundaryIds = mode === 'new'
      ? [...new Set([...processed, ...(latestVideoId ? [latestVideoId] : [])])]
      : [];
    const captureResult = await requestFavoritesFromPageApi(captureId, (progress) => {
      sendCaptureProgress(captureId, progress);
    }, boundaryIds);
    const payload = captureDomMetadata(captureResult.videoLinks);
    payload.isFavoritesPage = true;
    payload.selectedCollection = 'favorites';
    payload.mode = mode;
    payload.latestVideoId = latestVideoId || null;
    payload.captureMethod = 'tiktok-favorites-api';
    payload.apiCapture = captureResult.apiCapture;
    payload.expectedFavoritesCount = captureResult.expectedFavoritesCount;
    payload.expectedFavoritesCountDisplay = captureResult.expectedFavoritesCountDisplay;
    payload.expectedFavoritesCountApproximate = captureResult.expectedFavoritesCountApproximate;

    if (mode === 'new') {
      const newIds = captureResult.apiCapture.stoppedAtBoundary
        ? (payload.videoIds || [])
        : filterIdsForNewCapture(payload.videoIds || [], processed, latestVideoId);
      payload.videoIds = newIds;
      payload.videoLinks = (payload.videoLinks || []).filter((link) => {
        const id = getVideoId(link);
        return !id || newIds.includes(id);
      });
      payload.newVideoIds = newIds;
      payload.paginationStoppedBecause = captureResult.apiCapture.stopReason;
    } else {
      payload.newVideoIds = (payload.videoIds || []).filter((id) => !processed.has(id));
      payload.paginationStoppedBecause = captureResult.apiCapture.stopReason;
    }

    if (payload.videoIds && payload.videoIds.length) {
      await saveLatestVideoId(payload.videoIds[0]);
    }

    payload.scrollStats = {
      performedScrolls: 0,
      stopReason: captureResult.apiCapture.stopReason,
      uniqueVideoCount: captureResult.apiCapture.uniqueVideoCount,
      requestPages: captureResult.apiCapture.requestPages,
    };
    sendCaptureProgress(captureId, {
      phase: 'saving',
      pagesCompleted: captureResult.apiCapture.requestPages,
      itemCount: captureResult.apiCapture.itemCount,
      uniqueVideoCount: captureResult.apiCapture.uniqueVideoCount,
      expectedFavoritesCount: captureResult.expectedFavoritesCount,
      expectedFavoritesCountDisplay: captureResult.expectedFavoritesCountDisplay,
    });
    const saved = await sendCaptureToLibrary(payload);
    return { ok: true, payload, saved };
  }

  function handleMessages(message, sender, sendResponse) {
    if (message && message.type === 'PING') {
      sendResponse({ ok: true, injected: true });
      return true;
    }

    if (message && message.type === 'CAPTURE') {
      sendResponse({ ok: true, payload: captureDomMetadata() });
      return true;
    }

    if (message && ['CAPTURE_WITH_SCROLL', 'CAPTURE_FAVORITES_API'].includes(message.type)) {
      captureAndSaveFavorites(message)
        .then(sendResponse)
        .catch((error) => sendResponse({
          ok: false,
          error: `Favorites capture failed: ${error && error.message ? error.message : String(error)}`,
          debug: error && error.debug ? error.debug : null,
        }));
      return true;
    }

    return false;
  }

  if (!window[SCRIPT_ID]) {
    window[SCRIPT_ID] = true;
    chrome.runtime.onMessage.addListener(handleMessages);
  }
})();
