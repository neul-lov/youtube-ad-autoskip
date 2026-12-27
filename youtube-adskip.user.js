// ==UserScript==
// @name         YouTube 광고 자동스킵
// @namespace    https://github.com/neul-lov/youtube-ad-autoskip
// @version      1.7.2
// @description  광고 동안 음소거하고 광고 끝으로 넘기며, 광고가 끝나면 소리와 재생 속도를 되돌립니다.
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  // 스킵 버튼은 누르지 않습니다. YouTube는 스크립트가 만든 클릭(isTrusted=false)을 스킵으로 처리하지 않고
  // 비정상 활동(onAbnormalityDetected)으로 기록합니다.
  const OVERLAY_CLOSE = ".ytp-ad-overlay-close-button";
  // 광고 영상이 끝난 뒤 나오는 엔드캡("사이트 방문" + "건너뛰기")입니다. 영상과 상관없는 자체 타이머로 돌아가서
  // 영상을 넘겨도 끝나지 않습니다. 화면 종류가 두 가지(카드형, 가운데 정렬형)이고, 둘 다 건너뛰기 버튼이 있습니다.
  const ENDCAP = [
    ".ytp-ad-action-interstitial",
    ".ytp-video-interstitial-buttoned-centered-layout",
    ".ytp-skip-ad-button",
    ".ytp-ad-skip-button",
    ".ytp-ad-skip-button-modern",
  ].join(",");
  const ENDCAP_RETRY_MS = 500;
  // 광고 영상이 끝 지점에 와 있는데도 이 시간이 지나도록 광고가 안 끝나면 플레이어에 스킵을 직접 요청합니다.
  const STUCK_AT_END_MS = 300;
  // 최후의 수단: 스킵을 요청했는데도 이 시간이 지나도록 광고가 남아 있으면, 같은 영상을 광고 직전 위치부터 새로 엽니다.
  const RELOAD_AFTER_MS = 8000;
  // 새로 연 뒤에도 또 막히면 새로고침이 반복될 수 있으므로, 같은 영상은 10분에 한 번만,
  // 자동 재생으로 영상이 바뀌어도 10분에 모두 3번까지만 새로 엽니다.
  const RELOAD_WINDOW_MS = 600000;
  const MAX_RELOADS_PER_WINDOW = 3;
  const RELOAD_KEY = "youtube-adskip-reloads";
  // 새 영상이 시작되면 이 시간 뒤에 페이지를 처음부터 한 번 다시 엽니다.
  const START_RELOAD_MS = 100;
  // 새로고침한 영상을 기록해 같은 영상을 다시 새로고침하지 않습니다. 영상이 저절로 계속 바뀌는 경우에 대비해
  // 30초 안에 10번을 넘으면 새로고침을 건너뜁니다.
  const START_RELOAD_KEY = "youtube-adskip-start-reload";
  const START_RELOAD_WINDOW_MS = 30000;
  const MAX_START_RELOADS = 10;
  // 주소가 바뀌어도 이전 영상이 0.5초쯤 더 재생됩니다. 영상 소스가 바뀌기를 기다리되, 이 시간이 지나면 더 기다리지 않습니다.
  const START_WAIT_MS = 3000;
  // 본편이 재생 중인데 이 시간 동안 화면도 다운로드도 나아가지 않거나, 오류 화면이 이 시간 동안 남아 있으면 새로 엽니다.
  const STALL_RELOAD_MS = 10000;
  const ERROR_RELOAD_MS = 3000;
  // 광고를 넘긴 직후 본편 데이터가 한참 뒤에야 오는 경우가 있습니다. 이때 새로 열면 처음부터 다시 기다리게 되므로 더 오래 기다립니다.
  const FIRST_DATA_RELOAD_MS = 25000;
  // 확인 간격이 이보다 벌어졌다면 Mac이 잠들었거나 창이 멈춰 있던 것이므로 처음부터 다시 셉니다.
  const STALL_CHECK_MS = 450;
  const STALL_CHECK_GAP_MS = 3000;
  const LEAVE_TIMEOUT_MS = 10000;
  const MINIPLAYER = "ytd-miniplayer[active], ytd-app[miniplayer-is-active], #movie_player.ytp-player-minimized";
  const PLAYER_ERROR = ".ytp-error";
  // YouTube가 일부러 재생을 막은 화면에서는 새로고침하지 않습니다.
  const BLOCKED_NOTICE = "ytd-enforcement-message-view-model";
  const AD_RATE = 16;
  // 플레이어가 광고를 곧바로 다시 멈추면 play/pause가 끝없이 반복되므로 play() 사이에 간격을 둡니다.
  const PLAY_RETRY_MS = 500;
  // Safari는 데이터가 들어오는 중에 이동하면 seeking 상태로 멈춰 있을 때가 있어, 이 시간이 지나면 다시 이동합니다.
  const SEEK_RETRY_MS = 500;
  // 창이 가려지거나 백그라운드에 있으면 브라우저가 타이머를 1초 이상으로 늦춥니다.
  // 그래서 타이머 대신 영상 이벤트와 클래스 변화 감지로 바로 반응합니다.
  // pause/waiting/seeking/ratechange/volumechange는 광고가 멈추거나 YouTube가 속도·소리를 되돌린 경우를 잡습니다.
  const VIDEO_EVENTS = [
    "loadstart", "loadedmetadata", "loadeddata", "durationchange", "canplay",
    "play", "playing", "pause", "waiting", "seeking", "seeked", "timeupdate", "ended",
    "ratechange", "volumechange",
  ];

  // 광고가 아닐 때 마지막으로 본 재생 속도와 음소거 상태입니다. 광고가 끝나면 이 값으로 되돌립니다.
  let content = null;
  let inAd = false;
  let restorePending = false;
  let lastPlayAt = -Infinity;
  let lastSeekAt = -Infinity;
  let lastSeekTarget = NaN;
  let watchedPlayer = null;
  let playerObserver = null;
  let endcapObserver = null;
  let watchedVideo = null;
  let scheduled = false;
  let bridgeInjected = false;
  let lastEndcapAt = -Infinity;
  let atEndSince = NaN;
  let skipRequestedSince = NaN;
  let adSource = "";
  let startReloadFor = null;
  let reloading = false;
  let previousSource = "";
  let startRecord = null;
  let lastHref = "";
  let lastVideoId = null;
  let waitingFor = null;
  let waitingSince = NaN;
  let stallSince = NaN;
  let stallCheckedAt = NaN;
  let stallMark = "";
  let lastPosition = null;
  let startReloadOff = false;

  // 이벤트가 한꺼번에 몰려도 한 번만 처리합니다.
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      tick();
    });
  }

  function tick() {
    forgetVideoWhenLeft();
    const player = document.querySelector("#movie_player");
    const video = player && player.querySelector("video");
    if (!player || !video) return;
    watch(player, video);
    injectBridge();
    // 곧 새로고침할 영상의 광고는 건드리지 않습니다. 여기서 음소거하면 YouTube가 그 상태를 저장해
    // 새로고침한 뒤에도 소리가 꺼져 있을 수 있습니다.
    if (reloadOnStart(player, video)) return;

    const overlayClose = player.querySelector(OVERLAY_CLOSE);
    if (overlayClose) attempt(() => overlayClose.click());
    // 엔드캡의 건너뛰기 버튼도 스크립트 클릭은 무시됩니다. 대신 버튼이 내부적으로 부르는 플레이어 API
    // onAdUxClicked("skip-button", 엔드캡 layoutId)를 페이지 쪽에서 직접 부릅니다.
    const endcap = endcapVisible(player);
    if (endcap) requestSkip();
    const adActive = endcap || player.classList.contains("ad-showing");
    reloadIfSkipFails(video, adActive);
    reloadIfStalled(player, video, adActive);
    // 방금 새로 열기로 했다면 되돌려 둔 소리와 속도를 다시 바꾸지 않습니다.
    if (reloading) return;

    if (player.classList.contains("ad-showing")) {
      if (!inAd) {
        inAd = true;
        restorePending = true;
        lastPlayAt = -Infinity;
        lastSeekAt = -Infinity;
        lastSeekTarget = NaN;
        atEndSince = NaN;
        // 첫 영상 앞 광고처럼 본편 상태를 아직 못 봤다면 지금 값을 기억합니다.
        // 이때 보이는 재생 위치는 광고의 것이므로 기억하지 않습니다.
        if (!content) {
          remember(video);
          content.time = 0;
        }
      }
      skipAd(video);
    } else {
      inAd = false;
      if (restorePending) restore(video);
      else remember(video);
    }
  }

  // 동작 하나가 실패해도 나머지는 계속합니다.
  function skipAd(video) {
    if (!video.muted) attempt(() => { video.muted = true; });
    if (video.playbackRate !== AD_RATE) attempt(() => { video.playbackRate = AD_RATE; });
    seekToEnd(video);
    resume(video);
    skipIfStuckAtEnd(video);
  }

  // 광고 재생 바가 끝에 와 있는데 YouTube가 광고를 끝내지 않는 경우가 있습니다. 이때는 건너뛰기 버튼이 나와도
  // 스크립트 클릭이 무시되므로, 버튼이 부르는 스킵 요청을 직접 보냅니다.
  function skipIfStuckAtEnd(video) {
    const duration = video.duration;
    const atEnd = video.ended || (isFinite(duration) && duration > 0 && video.currentTime >= duration - 0.25);
    if (!atEnd) {
      atEndSince = NaN;
      return;
    }
    const now = performance.now();
    if (isNaN(atEndSince)) atEndSince = now;
    if (now - atEndSince >= STUCK_AT_END_MS) requestSkip();
  }

  function seekToEnd(video) {
    // 광고 길이를 아직 모르면 loadedmetadata/durationchange 때 다시 시도합니다.
    const duration = video.duration;
    if (!isFinite(duration) || duration <= 0) return;
    // 재생 중인 광고는 끝 직전으로 보내면 YouTube가 다음 timeupdate에서 바로 끝냅니다.
    // 멈춘 광고는 timeupdate가 나지 않으므로 정확히 끝에 놓아 재생 없이 ended가 나게 합니다.
    const target = video.paused ? duration : duration - 0.1;
    const now = performance.now();
    if (video.seeking) {
      if (now - lastSeekAt > SEEK_RETRY_MS) seek(video, target, now);
      return;
    }
    // 데이터가 하나도 없을 때 이동하면 Safari에서 seeking 상태로 계속 멈춰 있을 수 있어 loadeddata를 기다립니다.
    if (video.readyState < 2) return;
    // 끝으로 보낸 뒤 길이가 아주 조금 늘어나 끝에 못 미치는 경우가 있어, 늘어난 끝으로 바로 다시 보냅니다.
    const behind = video.currentTime < (video.paused ? duration : duration - 0.2);
    const repeat = target === lastSeekTarget && now - lastSeekAt < SEEK_RETRY_MS;
    if (behind && !repeat) seek(video, target, now);
  }

  function seek(video, target, now) {
    lastSeekAt = now;
    lastSeekTarget = target;
    attempt(() => { video.currentTime = target; });
  }

  function resume(video) {
    // 끝에 도달한 영상에 play()를 부르면 처음부터 다시 재생되므로 부르지 않습니다.
    if (!video.paused || video.ended) return;
    const now = performance.now();
    if (now - lastPlayAt < PLAY_RETRY_MS) return;
    lastPlayAt = now;
    attempt(() => {
      const p = video.play();
      if (p) p.catch(() => {});
    });
  }

  function endcapVisible(player) {
    for (const el of player.querySelectorAll(ENDCAP)) if (isVisible(el)) return true;
    return false;
  }

  function requestSkip() {
    const now = performance.now();
    if (isNaN(skipRequestedSince)) skipRequestedSince = now;
    if (now - lastEndcapAt < ENDCAP_RETRY_MS) return;
    lastEndcapAt = now;
    document.dispatchEvent(new CustomEvent("adskip-endcap"));
  }

  // 유저스크립트는 페이지와 분리된 공간에서 돌아 movie_player의 API를 부를 수 없으므로, 작은 스크립트를 페이지에 넣습니다.
  // YouTube의 CSP(nonce)와 Trusted Types를 통과하도록 페이지의 nonce와 TrustedScript를 씁니다. 막히면 아무 일도 일어나지 않습니다.
  function injectBridge() {
    if (bridgeInjected) return;
    bridgeInjected = true;
    attempt(() => {
      let code = `(${pageBridge})();`;
      if (window.trustedTypes && trustedTypes.createPolicy) {
        code = trustedTypes.createPolicy("youtube-adskip", { createScript: (s) => s }).createScript(code);
      }
      const script = document.createElement("script");
      const nonced = document.querySelector("script[nonce]");
      if (nonced && nonced.nonce) script.nonce = nonced.nonce;
      script.textContent = code;
      (document.head || document.documentElement).append(script);
      script.remove();
    });
  }

  // 페이지 안에서 실행되는 코드입니다. 이 함수는 문자열로 바뀌어 들어가므로 바깥 변수를 쓰면 안 됩니다.
  function pageBridge() {
    if (window.__youtubeAdskipBridge) return;
    window.__youtubeAdskipBridge = true;
    document.documentElement.dataset.adskipBridge = "ready";

    // 광고 응답에서 광고 화면의 layoutId를 모두 모읍니다. 엔드캡의 종류마다 layoutId가 있는 위치가 달라 넓게 모으고,
    // 실제로 보이는 화면만 자기 layoutId와 맞는 호출에 반응합니다.
    function collect(node, ids, depth) {
      if (!node || typeof node !== "object" || depth > 40) return;
      if (Array.isArray(node)) {
        for (const item of node) collect(item, ids, depth + 1);
        return;
      }
      if (typeof node.inPlayerLayoutId === "string") ids.add(node.inPlayerLayoutId);
      const meta = node.adLayoutMetadata;
      if (meta && typeof meta.layoutId === "string") ids.add(meta.layoutId);
      for (const key in node) collect(node[key], ids, depth + 1);
    }

    // 광고는 페이지 HTML이 아니라 나중에 받는 플레이어 응답(/youtubei/v1/player, …/ad_break)에 들어 있으므로,
    // 그 응답을 받을 때 함께 모아 둡니다. YouTube는 fetch와 XHR을 둘 다 쓰므로 둘 다 봅니다.
    const seen = new Set();
    try { collect(window.ytInitialPlayerResponse, seen, 0); } catch (e) {}
    const isPlayerUrl = (url) => String(url).includes("/youtubei/v1/player");
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      try {
        if (isPlayerUrl(url)) {
          this.addEventListener("load", () => {
            try {
              const json = this.responseType === "json" ? this.response : JSON.parse(String(this.responseText).replace(")]}'", ""));
              collect(json, seen, 0);
            } catch (e) {}
          });
        }
      } catch (e) {}
      return originalOpen.call(this, method, url, ...rest);
    };
    const originalFetch = window.fetch;
    window.fetch = function (...args) {
      const result = originalFetch.apply(this, args);
      try {
        const url = String(args[0] && args[0].url || args[0]);
        if (isPlayerUrl(url)) {
          result.then((res) => res.clone().text()).then((text) => collect(JSON.parse(text.replace(")]}'", "")), seen, 0)).catch(() => {});
        }
      } catch (e) {}
      return result;
    };

    document.addEventListener("adskip-endcap", () => {
      const player = document.getElementById("movie_player");
      if (!player || typeof player.onAdUxClicked !== "function") return;
      const ids = new Set(seen);
      try { collect(player.getPlayerResponse && player.getPlayerResponse(), ids, 0); } catch (e) {}
      try { collect(window.ytInitialPlayerResponse, ids, 0); } catch (e) {}
      // layoutId가 다른 광고 화면은 이 호출을 무시하므로, 찾은 후보를 모두 넘깁니다.
      // 일반 영상 광고의 스킵 처리는 layoutId를 확인하지 않을 때도 있어, layoutId 없이 한 번 더 보냅니다.
      ids.add("");
      for (const id of ids) {
        try { player.onAdUxClicked("skip-button", id); } catch (e) {}
      }
      document.documentElement.dataset.adskipEndcap = String(ids.size);
    });
  }

  function restore(video) {
    if (content) {
      // 광고 속도(16배)나 새 영상을 불러올 때 초기화된 기본 속도로 남아 있으면 본편 속도로 되돌립니다.
      // 그 밖의 값은 YouTube가 이미 정한 것이므로 건드리지 않습니다.
      const rate = video.playbackRate;
      if (rate !== content.rate && (rate === AD_RATE || rate === video.defaultPlaybackRate)) {
        attempt(() => { video.playbackRate = content.rate; });
      }
      if (video.muted !== content.muted) attempt(() => { video.muted = content.muted; });
    }
    // 본편을 불러오며 YouTube가 값을 덮어쓸 수 있어, 본편이 실제로 재생될 때까지 확인합니다.
    if (!video.paused && video.playbackRate !== AD_RATE) restorePending = false;
  }

  // 새로고침을 기다리는 중이면 true를 돌려줍니다.
  function reloadOnStart(player, video) {
    if (reloading) return true;
    if (startReloadOff) return false;
    const videoId = watchVideoId();
    const record = readStartReloads();
    if (!record) return false;
    if (!videoId || record.videoId === videoId) {
      previousSource = video.currentSrc;
      waitingFor = null;
      return false;
    }
    if (startReloadFor === videoId) return true;
    const now = performance.now();
    if (waitingFor !== videoId) {
      waitingFor = videoId;
      waitingSince = now;
    }
    // 광고든 본편이든 새 영상의 재생이 시작될 때까지 기다립니다. 이전 영상이 아직 나오는 중에 새로고침하면
    // 새 영상은 시작된 뒤 새로고침되지 않은 셈이 됩니다.
    if (video.paused && !player.classList.contains("ad-showing")) return true;
    const started = video.currentSrc && video.currentSrc !== previousSource && video.readyState >= 2;
    if (!started && now - waitingSince < START_WAIT_MS) return true;
    startReloadFor = videoId;
    // 이전 영상의 광고 도중에 넘어왔다면 음소거와 속도를 먼저 되돌립니다.
    if (restorePending) restore(video);
    setTimeout(() => {
      startReloadFor = null;
      // 기다리는 사이 다른 영상으로 옮겨 갔다면 그 영상에서 다시 셉니다.
      if (watchVideoId() !== videoId) return;
      const now = Date.now();
      const times = record.times.filter((at) => now - at >= 0 && now - at < START_RELOAD_WINDOW_MS);
      const allowed = times.length < MAX_START_RELOADS;
      if (allowed) times.push(now);
      // 기록을 남길 수 없으면 반복을 막을 수 없으므로 새로고침하지 않습니다.
      try {
        writeStartReloads({ videoId, times });
      } catch (e) {
        startReloadOff = true;
        return;
      }
      if (!allowed) return;
      leavePage(openFresh);
    }, START_RELOAD_MS);
    return true;
  }

  // 새로고침(reload)은 이전 페이지의 상태(history.state)를 이어받습니다. 대신 주소를 새로 입력해 연 것처럼
  // 필요한 값만 남긴 주소로 처음부터 엽니다.
  function openFresh() {
    const current = new URL(location.href);
    const fresh = new URL("/watch", location.origin);
    for (const key of ["v", "list", "index", "t"]) {
      const value = current.searchParams.get(key);
      if (value) fresh.searchParams.set(key, value);
    }
    attempt(() => history.replaceState(null, ""));
    location.replace(fresh.toString());
  }

  // 페이지가 바뀌는 동안에는 아무것도 하지 않습니다. 이동이 취소되면 잠시 뒤 다시 동작합니다.
  function leavePage(go) {
    reloading = true;
    setTimeout(() => { reloading = false; }, LEAVE_TIMEOUT_MS);
    go();
  }

  // 영상 페이지를 떠났다가 같은 영상을 다시 열면 새로 시작한 것으로 봅니다. 미니 플레이어로 이어 보는 중이면 그대로 둡니다.
  function forgetVideoWhenLeft() {
    if (watchVideoId()) return;
    const record = readStartReloads();
    if (!record || !record.videoId || document.querySelector(MINIPLAYER)) return;
    attempt(() => writeStartReloads({ videoId: null, times: record.times }));
  }

  // 이 기록은 이 스크립트만 쓰므로 한 번 읽은 뒤에는 저장소를 다시 읽지 않습니다.
  function readStartReloads() {
    if (startRecord) return startRecord;
    try {
      const record = JSON.parse(sessionStorage.getItem(START_RELOAD_KEY) || "{}") || {};
      startRecord = { videoId: record.videoId, times: Array.isArray(record.times) ? record.times : [] };
      return startRecord;
    } catch (e) {
      return null;
    }
  }

  function writeStartReloads(record) {
    sessionStorage.setItem(START_RELOAD_KEY, JSON.stringify(record));
    startRecord = record;
  }

  function watchVideoId() {
    const href = location.href;
    if (href !== lastHref) {
      const url = new URL(href);
      lastHref = href;
      lastVideoId = url.pathname === "/watch" ? url.searchParams.get("v") : null;
    }
    return lastVideoId;
  }

  function reloadIfSkipFails(video, adActive) {
    if (!adActive) {
      skipRequestedSince = NaN;
      return;
    }
    // 광고가 여러 개 이어질 때 다음 광고로 넘어갔다면 스킵이 된 것이므로 기다림을 처음부터 다시 셉니다.
    const source = video.currentSrc;
    if (source !== adSource) {
      adSource = source;
      skipRequestedSince = NaN;
    }
    if (isNaN(skipRequestedSince) || performance.now() - skipRequestedSince < RELOAD_AFTER_MS) return;
    skipRequestedSince = NaN;
    reopenVideo(video, content);
  }

  // 본편이 멈춰서 나아가지 않거나 오류 화면이 뜬 경우입니다. 사용자가 일시정지한 영상은 건드리지 않습니다.
  function reloadIfStalled(player, video, adActive) {
    const now = performance.now();
    const gap = now - stallCheckedAt;
    // 초 단위로 재는 일이라 이벤트마다 볼 필요가 없습니다.
    if (gap < STALL_CHECK_MS) return;
    stallCheckedAt = now;
    const failed = isVisible(player.querySelector(PLAYER_ERROR));
    // 끝까지 본 영상은 ended가 늦게 나도 멈춘 것으로 보지 않습니다.
    const finished = video.ended || video.currentTime >= video.duration - 0.5;
    const waiting = !finished && (!video.paused ||
      (player.classList.contains("buffering-mode") && !player.classList.contains("paused-mode")));
    if (
      !(gap < STALL_CHECK_GAP_MS) || !(failed || waiting) || !navigator.onLine || adActive
    ) {
      stallSince = NaN;
      return;
    }
    // 재생 위치나 받아 둔 분량이 늘고 있으면 느릴 뿐 멈춘 것이 아닙니다.
    const buffered = video.buffered;
    const loaded = buffered.length ? buffered.end(buffered.length - 1) : 0;
    const mark = failed ? "error" : `${video.currentSrc}|${video.currentTime}|${loaded}`;
    if (mark !== stallMark || isNaN(stallSince)) {
      stallMark = mark;
      stallSince = now;
      // 오류가 나면 위치가 0으로 돌아갈 수 있어, 정상일 때의 위치를 따로 기억합니다. 생방송은 위치를 쓰지 않습니다.
      if (!failed && video.currentTime > 0) {
        lastPosition = { videoId: watchVideoId(), time: isFinite(video.duration) ? video.currentTime : 0 };
      }
      return;
    }
    const limit = failed ? ERROR_RELOAD_MS : video.readyState === 0 ? FIRST_DATA_RELOAD_MS : STALL_RELOAD_MS;
    if (now - stallSince < limit) return;
    stallSince = NaN;
    if (document.querySelector(BLOCKED_NOTICE)) return;
    reopenVideo(video, lastPosition);
  }

  function isVisible(el) {
    return Boolean(el) && el.getClientRects().length > 0;
  }

  // 같은 영상을 기억해 둔 위치부터 새로 엽니다. 횟수 제한은 광고 스킵 실패와 재생 멈춤이 함께 씁니다.
  function reopenVideo(video, position) {
    const url = new URL(location.href);
    const videoId = url.searchParams.get("v");
    if (url.pathname !== "/watch" || !videoId) return;
    // 기록을 남길 수 없으면 반복을 막을 수 없으므로 새로 열지 않습니다.
    try {
      const now = Date.now();
      let history = JSON.parse(sessionStorage.getItem(RELOAD_KEY) || "[]");
      if (!Array.isArray(history)) history = [];
      history = history.filter((h) => h && now - h.at >= 0 && now - h.at < RELOAD_WINDOW_MS);
      if (history.some((h) => h.videoId === videoId) || history.length >= MAX_RELOADS_PER_WINDOW) return;
      history.push({ videoId, at: now });
      sessionStorage.setItem(RELOAD_KEY, JSON.stringify(history));
    } catch (e) {
      return;
    }
    const resumeAt = position && position.videoId === videoId ? Math.floor(position.time) : 0;
    // 본편을 아직 보지 못했다면 링크에 원래 있던 시작 위치(t)를 그대로 둡니다.
    if (resumeAt > 0) url.searchParams.set("t", `${resumeAt}s`);
    // 광고 때문에 음소거한 상태가 새로 연 페이지까지 이어지지 않게 먼저 되돌립니다.
    if (restorePending) restore(video);
    leavePage(() => location.replace(url.toString()));
  }

  function remember(video) {
    content = { rate: video.playbackRate, muted: video.muted, time: video.currentTime, videoId: watchVideoId() };
  }

  function watch(player, video) {
    if (player !== watchedPlayer) {
      if (playerObserver) playerObserver.disconnect();
      if (endcapObserver) endcapObserver.disconnect();
      watchedPlayer = player;
      // 광고 상태(ad-showing class)는 플레이어 자신의 class만 보면 됩니다. 재생 바나 버튼의 class 변화까지 보면
      // 마우스만 움직여도 계속 깨어납니다.
      playerObserver = new MutationObserver(schedule);
      playerObserver.observe(player, { attributes: true, attributeFilter: ["class"] });
      // 엔드캡은 플레이어 안쪽에 새로 생깁니다. 창이 가려져 타이머가 느려져도 바로 알 수 있게 따로 지켜봅니다.
      endcapObserver = new MutationObserver(schedule);
      endcapObserver.observe(player, { childList: true, subtree: true });
    }
    if (video !== watchedVideo) {
      if (watchedVideo) for (const ev of VIDEO_EVENTS) watchedVideo.removeEventListener(ev, schedule);
      watchedVideo = video;
      for (const ev of VIDEO_EVENTS) video.addEventListener(ev, schedule);
    }
  }

  function attempt(fn) {
    try {
      fn();
    } catch (e) {
      // 한 동작이 막혀도 다른 스킵 시도는 계속되어야 합니다.
    }
  }

  // 플레이어가 아직 없을 때와 멈춘 seek를 다시 시도하기 위한 보조 확인입니다.
  setInterval(tick, 100);

  // 첫 광고 응답을 놓치지 않도록, 페이지에 nonce가 붙은 스크립트가 생기는 대로 바로 브리지를 넣습니다.
  if (document.querySelector("script[nonce]")) {
    injectBridge();
  } else {
    const early = new MutationObserver(() => {
      if (!document.querySelector("script[nonce]")) return;
      early.disconnect();
      injectBridge();
    });
    early.observe(document, { childList: true, subtree: true });
  }
})();
