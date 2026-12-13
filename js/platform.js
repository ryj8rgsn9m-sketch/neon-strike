/* NEON STRIKE — интеграция с Yandex Games SDK v2 + офлайн-фолбэк.
   Документация: https://yandex.ru/dev/games/doc/ru/sdk/sdk-about
   Скрипт SDK подключается в index.html как <script src="/sdk.js"> — его отдаёт платформа. */
var Platform = (function () {
  'use strict';

  var CONFIG = {
    /* «Техническое название» лидерборда из консоли разработчика */
    leaderboardName: 'highscore',
    /* ключ облачного сохранения */
    saveKey: 'neonStrikeSave',
    /* минимальный счёт, после которого предлагаем оценить игру */
    askReviewAfterScore: 5000,
    fallbackLang: 'en',
    /* сколько ждать загрузчик /sdk.js перед стартом в офлайне (мс) */
    sdkTimeoutMs: 6000,
    /* сколько после этого ещё следить за поздним появлением SDK (мс) */
    sdkRetryMs: 30000
  };

  var ysdk = null;
  var player = null;
  var leaderboards = null;
  var ready = false;
  var sdkAvailable = false;
  var authorized = false;
  var lang = 'ru';
  var deviceType = 'desktop';
  var isDesktop = true;
  var listeners = {};
  var advShowing = false;
  var reviewAsked = false;
  var sdkRetryStarted = false;

  function emit(name, payload) {
    var arr = listeners[name];
    if (!arr) return;
    for (var i = 0; i < arr.length; i++) {
      try { arr[i](payload); } catch (e) { /* noop */ }
    }
  }

  function on(name, fn) {
    (listeners[name] || (listeners[name] = [])).push(fn);
  }

  function hasSdk() {
    return typeof window.YaGames !== 'undefined' && window.YaGames && typeof window.YaGames.init === 'function';
  }

  /**
   * Ожидание загрузчика /sdk.js.
   *
   * Раньше здесь был жёсткий обрыв через 2.5 с: если скрипт не успевал
   * (холодный кэш, медленная сеть), игра НАВСЕГДА уходила в офлайн — без
   * рекламы, рейтинга и LoadingAPI.ready(). Теперь:
   *   - ждём до CONFIG.sdkTimeoutMs;
   *   - если не дождались, всё равно запускаем игру, но продолжаем следить
   *     за появлением YaGames и при первой возможности поднимаем SDK
   *     (см. scheduleSdkRetry) — сессия больше не хоронится навсегда.
   */
  function waitForSdk(timeoutMs) {
    return new Promise(function (resolve) {
      if (hasSdk()) { resolve(true); return; }
      var started = Date.now();
      var t = setInterval(function () {
        if (hasSdk()) { clearInterval(t); resolve(true); return; }
        if (Date.now() - started > timeoutMs) { clearInterval(t); resolve(false); }
      }, 50);
    });
  }

  /**
   * Поздний подъём SDK: если игра стартовала офлайн, но загрузчик всё-таки
   * доехал, инициализируем платформу задним числом — включатся реклама,
   * рейтинг, облачные сохранения и LoadingAPI.ready().
   */
  function scheduleSdkRetry() {
    if (sdkAvailable || sdkRetryStarted) return;
    sdkRetryStarted = true;
    var started = Date.now();
    var t = setInterval(function () {
      if (sdkAvailable) { clearInterval(t); return; }
      if (Date.now() - started > CONFIG.sdkRetryMs) { clearInterval(t); return; }
      if (!hasSdk()) return;
      clearInterval(t);
      initSdk().then(function (res) {
        if (!res || !res.available) return;
        lang = res.lang;
        deviceType = res.deviceType;
        sdkAvailable = true;
        emit('sdkLate', { lang: lang, deviceType: deviceType });
        gameReady();   // п. 1.19.2: теперь площадка получит Game Ready
      });
    }, 1000);
  }

  function normalizeLang(code) {
    var c = String(code || '').toLowerCase();
    if (c.indexOf('ru') === 0) return 'ru';
    if (c.indexOf('en') === 0) return 'en';
    return CONFIG.fallbackLang;
  }

  function init() {
    return waitForSdk(CONFIG.sdkTimeoutMs).then(function (loaded) {
      if (!loaded) {
        var offline = finishOffline('sdk-missing');
        scheduleSdkRetry();
        return offline;
      }
      return initSdk();
    });
  }

  function initSdk() {
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (res) { if (!done) { done = true; resolve(res); } };
      var timer = setTimeout(function () { finish(finishOffline('init-timeout')); }, 8000);

      var p;
      try { p = window.YaGames.init(); } catch (e) { clearTimeout(timer); finish(finishOffline('init-throw')); return; }
      if (!p || typeof p.then !== 'function') { clearTimeout(timer); finish(finishOffline('init-no-promise')); return; }

      p.then(function (sdk) {
        clearTimeout(timer);
        if (done) return;
        ysdk = sdk;
        sdkAvailable = true;

        try {
          lang = normalizeLang(ysdk.environment && ysdk.environment.i18n && ysdk.environment.i18n.lang);
        } catch (e) { lang = normalizeLang(navigator.language); }

        try {
          deviceType = (ysdk.deviceInfo && typeof ysdk.deviceInfo.type === 'string')
            ? ysdk.deviceInfo.type
            : ((ysdk.environment && ysdk.environment.deviceInfo && ysdk.environment.deviceInfo.type) || 'desktop');
        } catch (e) { deviceType = 'desktop'; }
        isDesktop = deviceType !== 'mobile' && deviceType !== 'tablet' && deviceType !== 'tv';

        bindSdkEvents();
        ready = true;
        emit('ready', { lang: lang, deviceType: deviceType });
        finish({ available: true, lang: lang, deviceType: deviceType });
      }, function () {
        clearTimeout(timer);
        finish(finishOffline('init-rejected'));
      });
    });
  }

  function finishOffline(reason) {
    sdkAvailable = false;
    ready = true;
    lang = normalizeLang(navigator.language || (navigator.languages && navigator.languages[0]));
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    isDesktop = !coarse;
    deviceType = coarse ? 'mobile' : 'desktop';
    emit('ready', { lang: lang, deviceType: deviceType, offline: true, reason: reason });
    return { available: false, lang: lang, deviceType: deviceType, offline: true, reason: reason };
  }

  function bindSdkEvents() {
    try {
      if (!ysdk || typeof ysdk.on !== 'function') return;
      ysdk.on('game_api_pause', function () { emit('pause'); });
      ysdk.on('game_api_resume', function () { emit('resume'); });
    } catch (e) { /* noop */ }
  }

  /* ─────────── LoadingAPI / GameplayAPI (обязательно, п. 1.19) ─────────── */
  function featureGroup(name) {
    try { return ysdk && ysdk.features ? ysdk.features[name] : null; } catch (e) { return null; }
  }

  function gameReady() {
    var api = featureGroup('LoadingAPI');
    if (api && typeof api.ready === 'function') { try { api.ready(); } catch (e) {} }
  }

  function gameplayStart() {
    var api = featureGroup('GameplayAPI');
    if (api && typeof api.start === 'function') { try { api.start(); } catch (e) {} }
  }

  function gameplayStop() {
    var api = featureGroup('GameplayAPI');
    if (api && typeof api.stop === 'function') { try { api.stop(); } catch (e) {} }
  }

  /* ─────────── игрок и сохранения ─────────── */
  function initPlayer() {
    if (!ysdk || typeof ysdk.getPlayer !== 'function') return Promise.resolve(null);
    return Promise.resolve()
      .then(function () { return ysdk.getPlayer(); })
      .then(function (p) {
        player = p;
        try { authorized = typeof p.isAuthorized === 'function' ? !!p.isAuthorized() : false; } catch (e) { authorized = false; }
        return player;
      })
      .catch(function () { player = null; authorized = false; return null; });
  }

  function loadData() {
    return new Promise(function (resolve) {
      if (!player || typeof player.getData !== 'function') { resolve(null); return; }
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      setTimeout(function () { finish(null); }, 5000);
      try {
        player.getData([CONFIG.saveKey])
          .then(function (data) { finish((data && data[CONFIG.saveKey]) || null); })
          .catch(function () { finish(null); });
      } catch (e) { finish(null); }
    });
  }

  /**
   * Сохранение прогресса. flush=true — писать на сервер немедленно
   * (нужно на выходе из игры, когда ждать дебаунс уже некому).
   */
  function saveData(payload, flush) {
    return new Promise(function (resolve) {
      var localOk = writeLocal(payload);
      if (!player || typeof player.setData !== 'function') { resolve({ ok: localOk, cloud: false }); return; }
      var done = false;
      var finish = function (cloudOk) { if (!done) { done = true; resolve({ ok: cloudOk || localOk, cloud: cloudOk }); } };
      setTimeout(function () { finish(false); }, 5000);
      try {
        var obj = {};
        obj[CONFIG.saveKey] = payload;
        player.setData(obj, !!flush)
          .then(function () { finish(true); })
          .catch(function () { finish(false); });
      } catch (e) { finish(false); }
    });
  }

  var LS_KEY = 'neonstrike.save.v1';

  function writeLocal(payload) {
    try { window.localStorage.setItem(LS_KEY, JSON.stringify(payload)); return true; }
    catch (e) { return false; }
  }

  function readLocal() {
    try {
      var raw = window.localStorage.getItem(LS_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (e) { return null; }
  }

  /* ─────────── реклама ─────────── */
  function advModule() {
    try { return ysdk && ysdk.adv ? ysdk.adv : null; } catch (e) { return null; }
  }

  function showFullscreen(ctx) {
    ctx = ctx || {};
    var adv = advModule();
    if (!adv || typeof adv.showFullscreenAdv !== 'function' || advShowing) {
      if (ctx.onClose) ctx.onClose(false);
      return;
    }
    advShowing = true;
    emit('adv', { type: 'fullscreen', state: 'open' });

    var closed = false;
    var done = function (wasShown) {
      if (closed) return;
      closed = true;
      advShowing = false;
      emit('adv', { type: 'fullscreen', state: 'close', shown: !!wasShown });
      if (ctx.onClose) ctx.onClose(!!wasShown);
    };

    try {
      adv.showFullscreenAdv({
        callbacks: {
          onOpen: function () { emit('adv', { type: 'fullscreen', state: 'open' }); },
          onClose: function (wasShown) { done(wasShown !== false); },
          onError: function () { done(false); }
        }
      });
    } catch (e) { done(false); }
  }

  function showRewarded(ctx) {
    ctx = ctx || {};
    var adv = advModule();
    if (!adv || typeof adv.showRewardedVideo !== 'function') {
      if (ctx.onError) ctx.onError(new Error('no-sdk'));
      return;
    }
    if (advShowing) { if (ctx.onError) ctx.onError(new Error('busy')); return; }
    advShowing = true;
    emit('adv', { type: 'rewarded', state: 'open' });

    var rewarded = false;
    var finished = false;
    var finish = function (ok) {
      if (finished) return;
      finished = true;
      advShowing = false;
      emit('adv', { type: 'rewarded', state: 'close', rewarded: ok });
      if (ok) { if (ctx.onRewarded) ctx.onRewarded(); }
      else if (ctx.onError) ctx.onError(new Error('not-rewarded'));
      if (ctx.onClose) ctx.onClose(ok);
    };

    try {
      adv.showRewardedVideo({
        callbacks: {
          onOpen: function () { emit('adv', { type: 'rewarded', state: 'open' }); },
          onRewarded: function () { rewarded = true; },
          onClose: function () { finish(rewarded); },
          onError: function () { finish(false); }
        }
      });
    } catch (e) { finish(false); }
  }

  function onAdvState(fn) { on('adv', fn); }

  function bannerSupported() {
    var adv = advModule();
    return !!(adv && typeof adv.showBannerAdv === 'function');
  }

  /* ─────────── лидерборды ─────────── */
  function initLeaderboard() {
    if (!ysdk) return Promise.resolve(null);
    if (ysdk.leaderboards) { leaderboards = ysdk.leaderboards; return Promise.resolve(leaderboards); }
    if (typeof ysdk.getLeaderboards === 'function') {
      return Promise.resolve()
        .then(function () { return ysdk.getLeaderboards(); })
        .then(function (lb) { leaderboards = lb; return lb; })
        .catch(function () { leaderboards = null; return null; });
    }
    return Promise.resolve(null);
  }

  function callLb(methodNew, methodOld, args) {
    if (!leaderboards) return null;
    if (typeof leaderboards[methodNew] === 'function') return leaderboards[methodNew].apply(leaderboards, args);
    if (typeof leaderboards[methodOld] === 'function') return leaderboards[methodOld].apply(leaderboards, args);
    return null;
  }

  function submitScore(score) {
    return initLeaderboard().then(function () {
      if (!leaderboards) return false;
      var p = callLb('setScore', 'setLeaderboardScore', [CONFIG.leaderboardName, Math.max(0, Math.floor(score))]);
      if (!p || typeof p.then !== 'function') return false;
      return p.then(function () { return true; }).catch(function () { return false; });
    });
  }

  function fetchLeaderboard() {
    return initLeaderboard().then(function () {
      if (!leaderboards) throw new Error('no-leaderboard');
      var p = callLb('getEntries', 'getLeaderboardEntries', [CONFIG.leaderboardName, {
        includeUser: true, quantityTop: 10, quantityAround: 3
      }]);
      if (!p || typeof p.then !== 'function') throw new Error('no-entries-method');
      return p;
    });
  }

  /* ─────────── оценка игры ─────────── */
  function canReview() {
    return !!(ysdk && ysdk.feedback && typeof ysdk.feedback.canReview === 'function');
  }

  function requestReview() {
    if (reviewAsked || !canReview()) return Promise.resolve(false);
    reviewAsked = true;
    return Promise.resolve()
      .then(function () { return ysdk.feedback.canReview(); })
      .then(function (res) {
        if (!res || !res.value) return false;
        return ysdk.feedback.requestReview().then(function (r) { return !!(r && r.feedbackSent); });
      })
      .catch(function () { return false; });
  }

  function getLang() { return lang; }
  function isMobile() { return !isDesktop; }

  function tryFullscreen() {
    try {
      var fs = ysdk && ysdk.screen ? ysdk.screen.fullscreen : null;
      if (!fs || !fs.request) return;
      if (fs.status === 'off') fs.request.catch(function () { /* noop */ });
    } catch (e) { /* noop */ }
  }

  return {
    CONFIG: CONFIG,
    init: init,
    on: on,
    gameReady: gameReady,
    gameplayStart: gameplayStart,
    gameplayStop: gameplayStop,
    initPlayer: initPlayer,
    loadData: loadData,
    saveData: saveData,
    readLocal: readLocal,
    writeLocal: writeLocal,
    showFullscreen: showFullscreen,
    showRewarded: showRewarded,
    onAdvState: onAdvState,
    submitScore: submitScore,
    fetchLeaderboard: fetchLeaderboard,
    canReview: canReview,
    requestReview: requestReview,
    bannerSupported: bannerSupported,
    tryFullscreen: tryFullscreen,
    getLang: getLang,
    isMobile: isMobile,
    isAuthorized: function () { return authorized; },
    get available() { return sdkAvailable; },
    get ready() { return ready; },
    get deviceType() { return deviceType; }
  };
})();
