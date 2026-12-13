/* NEON STRIKE — ввод: клавиатура, мышь с pointer lock, тач-джойстик */
var Input = (function () {
  'use strict';

  var keys = {};
  var mouse = { dx: 0, dy: 0, down: false, locked: false };
  var touch = {
    enabled: false,
    moveX: 0, moveY: 0,
    lookDx: 0, lookDy: 0,
    firing: false
  };
  var canvas = null;
  var listeners = {};
  var lockTarget = null;
  var wantLock = false;
  var stickId = null;
  var stickOrigin = { x: 0, y: 0 };
  var lookId = null;
  var lookLast = { x: 0, y: 0 };
  var stickEl = null, knobEl = null;
  var forcedTouch = null;      /* тип устройства, если его назвала платформа */

  function on(name, fn) { (listeners[name] || (listeners[name] = [])).push(fn); }
  function emit(name, p) {
    var a = listeners[name];
    if (!a) return;
    for (var i = 0; i < a.length; i++) { try { a[i](p); } catch (e) {} }
  }

  function init(canvasEl) {
    canvas = canvasEl;
    lockTarget = canvasEl;

    window.addEventListener('keydown', function (e) {
      keys[e.code] = true;
      if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
      emit('keydown', e.code);
    });
    window.addEventListener('keyup', function (e) { keys[e.code] = false; });

    window.addEventListener('blur', function () {
      /*
       * ВАЖНО: объект keys НЕ пересоздаём.
       *
       * Input.keys отдаётся наружу по ссылке (js/player.js читает Input.keys),
       * поэтому `keys = {}` разрывал связь: keydown продолжал писать в новый
       * объект, а игрок навсегда видел старый. После первого alt-tab (пауза
       * SDK, реклама, потеря фокуса) прыжок по Space переставал работать, а
       * зажатый до blur Space оставался «нажатым» и игрок прыгал бесконечно.
       */
      for (var k in keys) { if (keys.hasOwnProperty(k)) keys[k] = false; }
      mouse.down = false;
      touch.firing = false;
    });

    document.addEventListener('pointerlockchange', function () {
      mouse.locked = document.pointerLockElement === lockTarget;
      emit(mouse.locked ? 'lock' : 'unlock');
    });
    document.addEventListener('pointerlockerror', function () {
      mouse.locked = false;
      emit('lockfail');
    });

    document.addEventListener('mousemove', function (e) {
      if (mouse.locked) {
        mouse.dx += e.movementX || 0;
        mouse.dy += e.movementY || 0;
        return;
      }
      /* Фолбэк: если pointer lock недоступен (некоторые браузеры/встраивания
         его запрещают), обзор работает перетаскиванием с зажатой ЛКМ. */
      if (mouse.down) {
        var mx = (typeof e.movementX === 'number') ? e.movementX : 0;
        var my = (typeof e.movementY === 'number') ? e.movementY : 0;
        if (!mx && !my && mouse.lastX != null) {
          mx = e.clientX - mouse.lastX;
          my = e.clientY - mouse.lastY;
        }
        mouse.lastX = e.clientX;
        mouse.lastY = e.clientY;
        mouse.dx += mx;
        mouse.dy += my;
      }
    });

    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      /*
       * Клик по элементу интерфейса — НЕ выстрел.
       *
       * Здесь была настоящая причина «стрельбы по кнопкам»: ui.js проверял
       * e.target.closest('button') и свой обработчик не запускал, но Input
       * независимо ставил mouse.down = true. Игрок в player.js каждый кадр
       * вызывает tryFire() при Input.isFiring(), поэтому нажатие «‖» (пауза),
       * «ПЕРЕЗАРЯДКА» или смены оружия тратило патрон, а при пустом магазине
       * ещё и запускало перезарядку.
       *
       * Проверка должна быть там, где рождается состояние ввода, — тогда о
       * ней не забудет ни один потребитель.
       */
      var t = e.target;
      if (t && t.closest && t.closest('button, a, input, select, textarea, .screen')) {
        mouse.down = false;
        return;
      }
      mouse.down = true;
      mouse.lastX = e.clientX;
      mouse.lastY = e.clientY;
    });
    document.addEventListener('mouseup', function (e) {
      if (e.button !== 0) return;
      mouse.down = false;
      mouse.lastX = null;
      mouse.lastY = null;
    });

    canvasEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    setupTouch();
    detectTouch();
  }

  function detectTouch() {
    var hasTouch = 'ontouchstart' in window && navigator.maxTouchPoints > 0;
    /*
     * Смотрим на ГЛАВНЫЙ указатель: ноутбук с тачскрином имеет и тач, и мышь
     * (any-pointer: fine), поэтому раньше на нём включались экранный стик и
     * кнопка огня, а захват мыши не запрашивался — играть мышью было неудобно.
     * Тип устройства от SDK уточняется отдельно (Input.setTouchEnabled).
     */
    var hasFine = window.matchMedia && window.matchMedia('(any-pointer: fine)').matches;
    touch.enabled = hasTouch && !hasFine;
    if (forcedTouch !== null) touch.enabled = forcedTouch;
    return touch.enabled;
  }

  /** Платформа сообщила тип устройства: это самый надёжный признак. */
  function setTouchEnabled(v) {
    forcedTouch = !!v;
    touch.enabled = forcedTouch;
    return touch.enabled;
  }

  /*
   * Повторный запрос захвата «на следующий жест».
   *
   * requestPointerLock требует ЖЕСТА ПОЛЬЗОВАТЕЛЯ. Когда игру возобновляет
   * платформа (game_api_resume после рекламы, окна покупок или сворачивания
   * вкладки), наш вызов идёт из промиса и браузер его отклоняет — молча.
   * Раньше это оставляло игрока в бою без управления мышью: экран паузы уже
   * убран, а камера не крутится, пока он сам не догадается кликнуть.
   *
   * Теперь намерение (wantLock) запоминается, и первый же клик или нажатие
   * клавиши доводит захват до конца.
   */
  var retryArmed = false;

  function armLockRetry() {
    if (retryArmed) return;
    retryArmed = true;
    var retry = function () {
      disarmLockRetry();
      if (wantLock && !mouse.locked) requestLock();
    };
    document.addEventListener('pointerdown', retry, true);
    document.addEventListener('keydown', retry, true);
    pendingRetry = retry;
  }

  var pendingRetry = null;

  function disarmLockRetry() {
    if (pendingRetry) {
      document.removeEventListener('pointerdown', pendingRetry, true);
      document.removeEventListener('keydown', pendingRetry, true);
      pendingRetry = null;
    }
    retryArmed = false;
  }

  function requestLock() {
    wantLock = true;
    if (!lockTarget || mouse.locked) return;
    try {
      var p = lockTarget.requestPointerLock();
      if (p && p.then) {
        p.then(function () { disarmLockRetry(); }, function () { armLockRetry(); });
      } else if (p && p.catch) {
        p.catch(function () { armLockRetry(); });
      }
    } catch (e) {
      armLockRetry();
    }
    /*
     * Если промис не вернули вовсе (старые браузеры), проверяем результат
     * чуть позже: не захватили — значит нужен жест.
     */
    setTimeout(function () {
      if (wantLock && !mouse.locked) armLockRetry();
    }, 350);
  }

  function exitLock() {
    wantLock = false;
    disarmLockRetry();
    if (document.pointerLockElement) {
      try { document.exitPointerLock(); } catch (e) {}
    }
    mouse.locked = false;
  }

  /* ─────────── тач-управление ─────────── */
  function setupTouch() {
    stickEl = document.getElementById('stickZone');
    knobEl = document.getElementById('stickKnob');
    var fireBtn = document.getElementById('btnFire');
    if (!stickEl) return;

    stickEl.addEventListener('touchstart', function (e) {
      e.preventDefault();
      var t = e.changedTouches[0];
      stickId = t.identifier;
      var r = stickEl.getBoundingClientRect();
      stickOrigin.x = r.left + r.width / 2;
      stickOrigin.y = r.top + r.height / 2;
      updateStick(t.clientX, t.clientY, r.width / 2);
    }, { passive: false });

    document.addEventListener('touchmove', function (e) {
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        if (t.identifier === stickId) {
          var r = stickEl.getBoundingClientRect();
          updateStick(t.clientX, t.clientY, r.width / 2);
        } else if (t.identifier === lookId) {
          touch.lookDx += (t.clientX - lookLast.x) * 1.6;
          touch.lookDy += (t.clientY - lookLast.y) * 1.6;
          lookLast.x = t.clientX;
          lookLast.y = t.clientY;
        }
      }
    }, { passive: true });

    function releaseTouches(e) {
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        if (t.identifier === stickId) {
          stickId = null;
          touch.moveX = 0; touch.moveY = 0;
          if (knobEl) knobEl.style.transform = 'translate(0,0)';
        } else if (t.identifier === lookId) {
          lookId = null;
        }
      }
    }

    document.addEventListener('touchend', releaseTouches, { passive: true });
    /*
     * touchcancel приходит, когда жест прервала система (звонок, уведомление,
     * свайп от края экрана). Без него stickId/lookId оставались «занятыми»,
     * и игрок продолжал бежать в последнем направлении с залипшим стиком.
     */
    document.addEventListener('touchcancel', releaseTouches, { passive: true });

    /* обзор свайпом по правой части экрана */
    canvas.addEventListener('touchstart', function (e) {
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        if (t.clientX > window.innerWidth * 0.42 && lookId === null) {
          lookId = t.identifier;
          lookLast.x = t.clientX;
          lookLast.y = t.clientY;
          break;
        }
      }
    }, { passive: true });

    if (fireBtn) {
      fireBtn.addEventListener('touchstart', function (e) {
        e.preventDefault();
        touch.firing = true;
      }, { passive: false });
      fireBtn.addEventListener('touchend', function (e) {
        e.preventDefault();
        touch.firing = false;
      }, { passive: false });
      fireBtn.addEventListener('touchcancel', function () { touch.firing = false; });
      fireBtn.addEventListener('mousedown', function () { touch.firing = true; });
      fireBtn.addEventListener('mouseup', function () { touch.firing = false; });
    }
  }

  function updateStick(x, y, radius) {
    var dx = x - stickOrigin.x;
    var dy = y - stickOrigin.y;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var max = radius * 0.88;
    if (dist > max) { dx = dx / dist * max; dy = dy / dist * max; dist = max; }
    touch.moveX = dx / max;
    touch.moveY = dy / max;
    if (knobEl) knobEl.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
  }

  /* ─────────── состояние для игры ─────────── */
  function consumeMouse() {
    var d = { dx: mouse.dx, dy: mouse.dy };
    mouse.dx = 0;
    mouse.dy = 0;
    return d;
  }

  function consumeTouchLook() {
    var d = { dx: touch.lookDx, dy: touch.lookDy };
    touch.lookDx = 0;
    touch.lookDy = 0;
    return d;
  }

  function moveVector() {
    var x = 0, z = 0;
    if (keys['KeyW'] || keys['ArrowUp']) z -= 1;
    if (keys['KeyS'] || keys['ArrowDown']) z += 1;
    if (keys['KeyA'] || keys['ArrowLeft']) x -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) x += 1;
    if (touch.enabled) {
      x += touch.moveX;
      z += touch.moveY;
    }
    var len = Math.sqrt(x * x + z * z);
    if (len > 1) { x /= len; z /= len; }
    return { x: x, z: z };
  }

  function isFiring() {
    return mouse.down || touch.firing;
  }

  function isSprinting() {
    return !!(keys['ShiftLeft'] || keys['ShiftRight']);
  }

  function showMobile(show) {
    var el = document.getElementById('mobileCtrl');
    if (el) el.classList.toggle('hidden', !show);
    touch.enabled = show;
  }

  return {
    init: init,
    on: on,
    keys: keys,
    requestLock: requestLock,
    exitLock: exitLock,
    consumeMouse: consumeMouse,
    consumeTouchLook: consumeTouchLook,
    moveVector: moveVector,
    isFiring: isFiring,
    isSprinting: isSprinting,
    showMobile: showMobile,
    detectTouch: detectTouch,
    setTouchEnabled: setTouchEnabled,
    get locked() { return mouse.locked; },
    get touchEnabled() { return touch.enabled; }
  };
})();
