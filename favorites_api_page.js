(() => {
  const CHANNEL = 'tiktok-favorites-api-bridge-v1';
  const API_PATH = '/api/user/collect/item_list/';
  const PAGE_SIZE = 30;
  const MAX_PAGES = 200;
  const REQUEST_DELAY_MS = 250;
  const MAX_PAGE_RETRIES = 2;
  const TEMPLATE_KEY = '__tiktokFavoritesApiRequestTemplate';
  const PROFILE_TEMPLATE_KEY = '__tiktokFavoritesProfileRequestTemplate';
  const PROFILE_POST_PATH = '/api/post/item_list/';

  function rememberTemplate(entryOrUrl) {
    try {
      const rawUrl = typeof entryOrUrl === 'string' ? entryOrUrl : entryOrUrl.name;
      const url = new URL(rawUrl, window.location.href);
      if (url.pathname === API_PATH) window[TEMPLATE_KEY] = url.href;
      else if (url.pathname === PROFILE_POST_PATH) window[PROFILE_TEMPLATE_KEY] = url.href;
    } catch (error) {
      // Ignore unrelated or malformed resource entries.
    }
  }

  function findRequestTemplate() {
    if (window[TEMPLATE_KEY]) return new URL(window[TEMPLATE_KEY]);
    const entries = window.performance.getEntriesByType('resource');
    let profileTemplate = window[PROFILE_TEMPLATE_KEY] ? new URL(window[PROFILE_TEMPLATE_KEY]) : null;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const url = new URL(entries[index].name, window.location.href);
      if (url.pathname === API_PATH) return url;
      if (!profileTemplate && url.pathname === PROFILE_POST_PATH) profileTemplate = url;
    }
    if (profileTemplate) {
      profileTemplate.pathname = API_PATH;
      return profileTemplate;
    }
    return null;
  }

  function getProfileSecUid() {
    const stateScript = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__');
    if (!stateScript) return null;
    try {
      const state = JSON.parse(stateScript.textContent || '{}');
      const scope = state.__DEFAULT_SCOPE__ || {};
      return scope['webapp.app-context']?.user?.secUid
        || scope['webapp.user-detail']?.userInfo?.user?.secUid
        || null;
    } catch (error) {
      return null;
    }
  }

  function getDisplayedFavoritesCount() {
    const text = (document.body && document.body.innerText) || '';
    const match = text.match(/\bPosts\s+([\d,.]+\s*[kKmM]?)/);
    if (!match) return null;
    const display = match[1].replace(/\s+/g, '');
    const amount = Number(display.replace(/,/g, '').replace(/[kKmM]$/, ''));
    if (!Number.isFinite(amount)) return null;
    const suffix = display.slice(-1).toLowerCase();
    const multiplier = suffix === 'k' ? 1000 : suffix === 'm' ? 1000000 : 1;
    return {
      display,
      count: Math.round(amount * multiplier),
      approximate: multiplier > 1,
    };
  }

  function canonicalVideoUrl(item) {
    const id = String(item && item.id || '').trim();
    if (!/^\d+$/.test(id)) return null;
    const username = String(item.author && item.author.uniqueId || '').trim();
    // A TikTok handle is already URL-safe, so percent-encoding one only mattered when
    // the field held something a handle cannot contain, such as a display name with
    // spaces. That produced "@The%20Perfect%20Jean", which yt-dlp rejects as an
    // unsupported URL. Strip the handle to what a handle may hold instead; the video
    // id is what resolves the download.
    const handle = username.replace(/[^\w.-]/g, '');
    if (!handle) return `https://www.tiktok.com/@unknown/video/${id}`;
    return `https://www.tiktok.com/@${handle}/video/${id}`;
  }

  function requestDiagnostics(url, cursor) {
    return {
      method: 'GET',
      endpoint: API_PATH,
      cursor: String(cursor),
      count: url.searchParams.get('count'),
      queryParameterNames: [...url.searchParams.keys()].sort(),
      credentials: 'include',
      signingMode: 'TikTok frontend fetch middleware',
      staleSignatureParametersRemoved: ['X-Bogus', 'X-Gnarly', 'X-Dynosaur', 'msToken'],
    };
  }

  function captureFailure(message, debug) {
    const error = new Error(message);
    error.debug = debug;
    console.warn('[TikTok Favorites capture]', debug);
    return error;
  }

  function makeRequestUrl(template, secUid, cursor) {
    const url = new URL(template.href);
    if (!url.searchParams.has('aid')) url.searchParams.set('aid', '1988');
    url.searchParams.set('count', String(PAGE_SIZE));
    url.searchParams.set('cursor', String(cursor));
    if (!url.searchParams.has('secUid')) url.searchParams.set('secUid', secUid);
    if (!url.searchParams.has('from_page')) url.searchParams.set('from_page', 'user');
    if (!url.searchParams.has('needPinnedItemIds')) url.searchParams.set('needPinnedItemIds', 'true');
    if (!url.searchParams.has('post_item_list_request_type')) url.searchParams.set('post_item_list_request_type', '0');
    // TikTok's fetch middleware generates fresh X-Bogus, X-Gnarly, X-Dynosaur,
    // and msToken values. Carrying these from a previous cursor makes TikTok
    // return HTTP 200 with an empty body, so leave them out of the input URL.
    ['X-Bogus', 'X-Gnarly', 'X-Dynosaur', 'msToken'].forEach((key) => url.searchParams.delete(key));
    return url;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchFavoritesPage(requestUrl, cursor, onProgress) {
    for (let attempt = 1; attempt <= MAX_PAGE_RETRIES + 1; attempt += 1) {
      if (attempt > 1) {
        onProgress({ phase: 'retrying', attempt, cursor: String(cursor) });
      }
      let response;
      let responseText;
      try {
        response = await window.fetch(requestUrl.href, { credentials: 'include' });
        responseText = await response.text();
      } catch (error) {
        if (attempt <= MAX_PAGE_RETRIES) {
          await wait(REQUEST_DELAY_MS * attempt);
          continue;
        }
        throw captureFailure('The Favorites request failed before TikTok returned a readable response.', {
          ...requestDiagnostics(requestUrl, cursor),
          failure: 'fetch or response-body read threw an error',
          errorName: String(error && error.name || 'Error'),
          attempts: attempt,
        });
      }

      const responseDebug = {
        ...requestDiagnostics(requestUrl, cursor),
        attempts: attempt,
        response: {
          status: response.status,
          ok: response.ok,
          type: response.type || 'unknown',
          redirected: Boolean(response.redirected),
          urlPath: (() => {
            try { return new URL(response.url || requestUrl.href).pathname; } catch (error) { return 'unknown'; }
          })(),
          contentType: response.headers.get('content-type') || 'unknown',
          contentLengthHeader: response.headers.get('content-length') || null,
          bodyCharacters: responseText.length,
          bodyKind: (() => {
            const bodyStart = responseText.trimStart();
            if (!bodyStart) return 'empty';
            if (bodyStart.startsWith('<')) return 'html-or-xml';
            if (bodyStart.startsWith('{') || bodyStart.startsWith('[')) return 'json-like';
            return 'text-or-binary';
          })(),
        },
      };

      let result;
      try {
        result = JSON.parse(responseText);
      } catch (error) {
        if (attempt <= MAX_PAGE_RETRIES && response.status >= 200 && response.status < 300) {
          console.warn('[TikTok Favorites capture] Empty or non-JSON page; retrying with fresh TikTok signatures.', responseDebug);
          await wait(REQUEST_DELAY_MS * attempt);
          continue;
        }
        const contentType = responseDebug.response.contentType;
        const responseKind = responseText.length === 0 ? 'an empty response body' : 'a non-JSON response body';
        throw captureFailure(`TikTok returned ${responseKind} (HTTP ${response.status}, ${contentType}).`, {
          ...responseDebug,
          failure: 'response body could not be parsed as JSON',
        });
      }

      const statusCode = result.statusCode ?? result.status_code;
      if (response.ok && statusCode === 0 && Array.isArray(result.itemList)) {
        return { result, responseDebug };
      }

      const retryableShapeFailure = response.status >= 200 && response.status < 300
        && statusCode === 0 && !Array.isArray(result.itemList);
      const retryableTikTokCode = statusCode === 100001;
      if (attempt <= MAX_PAGE_RETRIES && (response.status >= 500 || retryableShapeFailure || retryableTikTokCode)) {
        console.warn('[TikTok Favorites capture] TikTok rejected a page; retrying the same cursor with fresh signatures.', {
          ...responseDebug,
          apiStatusCode: statusCode ?? null,
          apiStatusMessage: String(result.status_msg ?? result.statusMsg ?? '').slice(0, 240),
        });
        await wait(REQUEST_DELAY_MS * attempt);
        continue;
      }
      throw captureFailure(`TikTok rejected a Favorites page (HTTP ${response.status}, code ${statusCode ?? 'unknown'}).`, {
        ...responseDebug,
        failure: 'API response status or shape was invalid',
        apiStatusCode: statusCode ?? null,
        apiStatusMessage: String(result.status_msg ?? result.statusMsg ?? '').slice(0, 240),
        responseKeys: Object.keys(result),
        itemListLength: Array.isArray(result.itemList) ? result.itemList.length : null,
      });
    }

    throw captureFailure('TikTok did not return a usable Favorites page after retries.', {
      ...requestDiagnostics(requestUrl, cursor),
      failure: 'retry limit exhausted',
      attempts: MAX_PAGE_RETRIES + 1,
    });
  }

  async function captureFavorites(onProgress, boundaryIds = []) {
    const secUid = getProfileSecUid();
    if (!secUid) throw new Error('TikTok did not expose the signed-in profile ID on this page.');

    const template = findRequestTemplate();
    if (!template) {
      throw new Error('Could not find TikTok’s Favorites request template. Open the Favorites tab and wait for its posts to load, then try again.');
    }

    const displayedCount = getDisplayedFavoritesCount();
    const linksById = new Map();
    const boundary = new Set(boundaryIds.map((id) => String(id).trim()).filter(Boolean));
    const seenCursors = new Set();
    let cursor = '0';
    let hasMore = true;
    let pages = 0;
    let itemCount = 0;
    let stoppedAtBoundary = false;
    let boundaryVideoId = null;
    let upstreamHasMore = false;

    onProgress({
      phase: 'fetching',
      pagesCompleted: pages,
      page: pages + 1,
      itemCount,
      uniqueVideoCount: linksById.size,
      expectedFavoritesCount: displayedCount?.count ?? null,
      expectedFavoritesCountDisplay: displayedCount?.display ?? null,
    });

    while (hasMore && pages < MAX_PAGES) {
      const requestUrl = makeRequestUrl(template, secUid, cursor);
      const { result, responseDebug } = await fetchFavoritesPage(requestUrl, cursor, (retry) => {
        onProgress({
          ...retry,
          pagesCompleted: pages,
          page: pages + 1,
          itemCount,
          uniqueVideoCount: linksById.size,
          expectedFavoritesCount: displayedCount?.count ?? null,
          expectedFavoritesCountDisplay: displayedCount?.display ?? null,
        });
      });

      pages += 1;
      itemCount += result.itemList.length;
      for (const item of result.itemList) {
        const url = canonicalVideoUrl(item);
        if (!url) continue;
        const id = String(item.id);
        if (boundary.has(id)) {
          stoppedAtBoundary = true;
          boundaryVideoId = id;
          break;
        }
        if (!linksById.has(id)) linksById.set(id, url);
      }

      upstreamHasMore = Boolean(result.hasMore);
      hasMore = upstreamHasMore && !stoppedAtBoundary;
      const nextCursor = String(result.cursor ?? '');
      if (hasMore && (!nextCursor || nextCursor === cursor || seenCursors.has(nextCursor))) {
        throw captureFailure('TikTok’s Favorites cursor stopped advancing; capture was not saved as complete.', {
          ...responseDebug,
          failure: 'pagination cursor stopped advancing',
          hasMore: true,
          nextCursorPresent: Boolean(nextCursor),
        });
      }
      if (hasMore) seenCursors.add(nextCursor);
      cursor = nextCursor;
      onProgress({
        phase: hasMore ? 'fetching' : 'complete',
        pagesCompleted: pages,
        page: hasMore ? pages + 1 : pages,
        itemCount,
        uniqueVideoCount: linksById.size,
        stoppedAtBoundary,
        boundaryVideoId,
        expectedFavoritesCount: displayedCount?.count ?? null,
        expectedFavoritesCountDisplay: displayedCount?.display ?? null,
      });
      if (hasMore) {
        await wait(REQUEST_DELAY_MS);
      }
    }

    if (hasMore) {
      throw new Error(`Stopped after ${MAX_PAGES} API pages while TikTok still reported more Favorites.`);
    }

    const videoIds = [...linksById.keys()];
    return {
      videoLinks: [...linksById.values()],
      videoIds,
      expectedFavoritesCount: displayedCount?.count ?? null,
      expectedFavoritesCountDisplay: displayedCount?.display ?? null,
      expectedFavoritesCountApproximate: displayedCount?.approximate ?? false,
      apiCapture: {
        endpoint: API_PATH,
        pageSize: PAGE_SIZE,
        requestPages: pages,
        itemCount,
        uniqueVideoCount: videoIds.length,
        hasMore: false,
        upstreamHasMore: stoppedAtBoundary ? upstreamHasMore : false,
        stoppedAtBoundary,
        boundaryVideoId,
        stopReason: stoppedAtBoundary
          ? `Known video ${boundaryVideoId} reached`
          : 'TikTok API returned hasMore=false',
      },
    };
  }

  const SCRIPT_MARKER = '__tiktokFavoritesApiPageBridgeInstalled';
  if (window[SCRIPT_MARKER]) return;
  window[SCRIPT_MARKER] = true;

  try {
    const observer = new PerformanceObserver((list) => {
      list.getEntries().forEach(rememberTemplate);
    });
    observer.observe({ type: 'resource', buffered: true });
  } catch (error) {
    // The performance resource list is also checked when a capture is requested.
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (!message || message.channel !== CHANNEL || message.type !== 'CAPTURE_FAVORITES') return;

    const onProgress = (progress) => {
      window.postMessage({
        channel: CHANNEL,
        type: 'CAPTURE_PROGRESS',
        requestId: message.requestId,
        captureId: message.captureId,
        progress,
      }, window.location.origin);
    };

    captureFavorites(onProgress, Array.isArray(message.boundaryIds) ? message.boundaryIds : []).then((payload) => {
      window.postMessage({ channel: CHANNEL, type: 'CAPTURE_RESULT', requestId: message.requestId, ok: true, payload }, window.location.origin);
    }).catch((error) => {
      window.postMessage({
        channel: CHANNEL,
        type: 'CAPTURE_RESULT',
        requestId: message.requestId,
        ok: false,
        error: String(error.message || error),
        debug: error.debug || null,
      }, window.location.origin);
    });
  });
})();
