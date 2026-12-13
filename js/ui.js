/* NEON STRIKE — связка интерфейса, платформы и игры */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var UI = {
    bestScore: 0,
    bestWave: 0,
    soundMuted: false,
    saveDirty: false,
    saveTimer: null,
    advPausedGame: false,
    pausedByPlatform: false,
    toastTimer: null,
    overlay: 'screenLoading',
    lastAdAt: 0,
    lastBannerWave: 0,
    lastNoAmmoAt: 0,
    firing: false
  };

  var SCREENS = ['screenLoading', 'screenMenu', 'screenPause', 'screenOver', 'screenLeaders', 'screenHowto'];
  var AD_COOLDOWN_MS = 60000;

  /* ═══════════════ СОХРАНЕНИЯ ═══════════════ */

  function normalize(data) {
    var out = { bestScore: 0, bestWave: 0, muted: false, version: 1 };
    if (!data || typeof data !== 'object') return out;
    var s = Number(data.bestScore);
    if (isFinite(s) && s > 0) out.bestScore = Math.min(99999999, Math.floor(s));
    var w = Number(data.bestWave);
    if (isFinite(w) && w > 0) out.bestWave = Math.min(9999, Math.floor(w));
    out.muted = !!data.muted;
    return out;
  }

  function applySave(data) {
    var d = normalize(data);
    UI.bestScore = d.bestScore;
    UI.bestWave = d.bestWave;
    UI.soundMuted = d.muted;
    Sound.setMuted(d.muted);
    Game.setBest(d.bestScore, d.bestWave);
    updateMenuStats();
    syncSoundBtn();
  }

  /**
   * Слияние двух сохранений по полям: рекорд и лучшая волна берутся по
   * максимуму, настройка звука — из более «свежего» источника (облако),
   * если он вообще что-то содержит.
   */
  function mergeSaves(cloud, local) {
    var c = normalize(cloud);
    var l = normalize(local);
    var hasCloud = !!(cloud && typeof cloud === 'object');
    return {
      bestScore: Math.max(c.bestScore, l.bestScore),
      bestWave: Math.max(c.bestWave, l.bestWave),
      muted: hasCloud ? c.muted : l.muted,
      version: 1,
      updated: Date.now()
    };
  }

  function scheduleSave() {
    UI.saveDirty = true;
    if (UI.saveTimer) clearTimeout(UI.saveTimer);
    UI.saveTimer = setTimeout(flushSave, 700);
  }

  function flushSave() {
    if (!UI.saveDirty) return;
    UI.saveDirty = false;
    var payload = {
      bestScore: UI.bestScore,
      bestWave: UI.bestWave,
      muted: UI.soundMuted,
      version: 1,
      updated: Date.now()
    };
    /* flush=true: запись обязана уйти на сервер немедленно — saveData
       вызывается на выходе из игры, когда ждать дебаунс уже некому */
    Platform.saveData(payload, true);
  }

  /* ═══════════════ ЭКРАНЫ ═══════════════ */

  function show(id) {
    for (var i = 0; i < SCREENS.length; i++) {
      var node = $(SCREENS[i]);
      if (node) node.classList.toggle('hidden', SCREENS[i] !== id);
    }
    setHudVisible(false);
    setCrosshairVisible(false);
    setMobileVisible(false);
    UI.overlay = id || 'screenMenu';
  }

  function setHudVisible(v) {
    var hud = $('hud');
    if (hud) {
      hud.classList.toggle('hidden', !v);
      hud.setAttribute('aria-hidden', v ? 'false' : 'true');
    }
  }

  function setCrosshairVisible(v) {
    var ch = $('crosshair');
    if (ch) ch.classList.toggle('hidden', !v);
  }

  function setMobileVisible(v) {
    var mc = $('mobileCtrl');
    if (mc) {
      mc.classList.toggle('hidden', !v);
      /* кнопки внутри контейнера доступны только когда он виден */
      mc.setAttribute('aria-hidden', v ? 'false' : 'true');
    }
    Input.showMobile(v);
  }

  function showGame() {
    for (var i = 0; i < SCREENS.length; i++) {
      var node = $(SCREENS[i]);
      if (node) node.classList.add('hidden');
    }
    setHudVisible(true);
    setCrosshairVisible(true);
    setMobileVisible(Input.detectTouch());
    UI.overlay = null;
  }

  /**
   * Снять экран загрузки и открыть меню. Идемпотентно: если игрок уже в бою
   * (например, успел нажать «В БОЙ» до ответа платформы), меню не навязываем —
   * иначе бой шёл бы под висящим меню без HUD.
   */
  var menuRevealed = false;

  function revealMenu() {
    if (menuRevealed) return;
    menuRevealed = true;
    var loading = $('screenLoading');
    if (loading) loading.classList.add('hidden');
    if (Game.getState() !== 'playing') show('screenMenu');
  }

  function toast(text, ms) {
    var t = $('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('show');
    if (UI.toastTimer) clearTimeout(UI.toastTimer);
    UI.toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 1800);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ═══════════════ HUD ═══════════════ */

  function updateMenuStats() {
    $('menuBestWave').textContent = String(UI.bestWave);
    $('menuBestScore').textContent = String(UI.bestScore);
  }

  function onScore(p) { $('scoreNum').textContent = String(p.score); }

  function onHealth(p) {
    var hp = Math.max(0, Math.round(p.hp));
    var armor = Math.max(0, Math.round(p.armor || 0));
    $('hpNum').textContent = String(hp);
    $('hpFill').style.width = Math.max(0, Math.min(100, hp)) + '%';
    $('armorNum').textContent = String(armor);
    $('armorFill').style.width = Math.max(0, Math.min(100, armor)) + '%';
    document.querySelector('.vitals').classList.toggle('hp-low', hp <= 30);
  }

  function onAmmo(p) {
    $('ammoNum').textContent = String(p.ammo);
    $('ammoRes').textContent = p.reserve === Infinity ? '∞' : String(p.reserve);
    var box = $('ammoBox');
    box.classList.toggle('ammo-empty', p.ammo === 0);
    if (p.weapon && p.weapon.title) $('weaponName').textContent = p.weapon.title;
    renderWeaponSlots(p.list);
    var btn = $('btnReload');
    if (btn) btn.classList.toggle('hidden', p.ammo > 0);
  }

  function renderWeaponSlots(list) {
    var wrap = $('weaponSlots');
    if (!wrap || !list) return;
    if (wrap.children.length !== list.length) {
      wrap.innerHTML = '';
      for (var i = 0; i < list.length; i++) {
        var chip = document.createElement('span');
        chip.className = 'w-slot';
        wrap.appendChild(chip);
      }
    }
    for (var j = 0; j < list.length; j++) {
      var node = wrap.children[j];
      var w = list[j];
      node.textContent = w.ammo;
      node.classList.toggle('active', !!w.active);
      node.classList.toggle('empty', w.ammo === 0);
      node.setAttribute('title', w.title);
    }
  }

  function onWeapon(p) {
    if (p && p.weapon) {
      $('weaponName').textContent = p.weapon.title;
      $('ammoNum').textContent = String(p.weapon.ammo);
      /*
       * Патроны и кнопка перезарядки зависят от ТЕКУЩЕГО ствола: у PULSE
       * магазин 30, у BREACHER — 6. Без синхронизации здесь кнопка
       * «ПЕРЕЗАРЯДКА» оставалась висеть на полном дробовике (и не работала,
       * т.к. startReload выходит при ammo === magSize), а индикатор патронов
       * оставался красным «пусто».
       */
      $('ammoRes').textContent = p.weapon.reserve === Infinity ? '∞' : String(p.weapon.reserve);
      var ammoBox = $('ammoBox');
      if (ammoBox) ammoBox.classList.toggle('ammo-empty', p.weapon.ammo === 0);
      var reloadBtn = $('btnReload');
      if (reloadBtn) reloadBtn.classList.toggle('hidden', p.weapon.ammo > 0);
    }
    renderWeaponSlots(p && p.list);
    var box = $('ammoBox');
    if (box) {
      box.classList.remove('weapon-flash');
      void box.offsetWidth;
      box.classList.add('weapon-flash');
    }
  }

  /* ─────────── босс ─────────── */

  function onBoss(p) {
    var bar = $('bossBar');
    if (!bar) return;
    var active = !!(p && p.active);
    bar.classList.toggle('hidden', !active);
    if (active) {
      if (p.title) $('bossTitle').textContent = p.title;
      if (p.maxHp) $('bossFill').style.width = '100%';
    } else {
      $('bossFill').style.width = '0%';
    }
  }

  function onBossHp(p) {
    if (!p || !p.maxHp) return;
    var k = Math.max(0, Math.min(1, p.hp / p.maxHp));
    var fill = $('bossFill');
    if (fill) fill.style.width = (k * 100) + '%';
    var num = $('bossHpNum');
    if (num) num.textContent = Math.max(0, Math.round(p.hp)) + ' / ' + Math.round(p.maxHp);
  }

  /* ─────────── комбо ─────────── */

  var comboTimer = null;

  function onCombo(p) {
    var tag = $('comboTag');
    if (!tag) return;
    var mult = (p && p.mult) || 1;
    $('comboMult').textContent = String(mult);
    if (mult <= 1) {
      tag.classList.add('hidden');
      return;
    }
    tag.classList.remove('hidden');
    tag.style.animation = 'none';
    void tag.offsetWidth;
    tag.style.animation = '';
    if (comboTimer) clearTimeout(comboTimer);
    comboTimer = setTimeout(function () { tag.classList.add('hidden'); }, 1400);
  }

  function onWave(p) {
    if (p.wave > 0) $('waveNum').textContent = String(p.wave);
    $('enemiesLeft').textContent = String(p.left || 0);

    /* баннер о начале волны: боссовая волна объявляется отдельно */
    if (!p.between && p.wave > 0 && p.wave !== UI.lastBannerWave) {
      UI.lastBannerWave = p.wave;
      if (p.boss) {
        showWaveBanner(I18N.t('bossIncoming'), I18N.t('wave') + ' ' + p.wave);
      } else {
        showWaveBanner(I18N.t('waveIncoming') + ' ' + p.wave, '');
      }
    }
  }

  function onEnemies(p) { $('enemiesLeft').textContent = String(p.left); }

  function showWaveBanner(title, sub) {
    var b = $('waveBanner');
    $('wbTitle').textContent = title;
    $('wbSub').textContent = sub || '';
    b.classList.remove('hidden');
    b.style.animation = 'none';
    void b.offsetWidth;
    b.style.animation = '';
    if (UI.bannerTimer) clearTimeout(UI.bannerTimer);
    UI.bannerTimer = setTimeout(function () { b.classList.add('hidden'); }, 1700);
  }

  function onHitmarker(p) {
    var hm = $('hitmarker');
    if (!hm) return;
    hm.classList.remove('show', 'kill');
    void hm.offsetWidth;
    hm.classList.add(p && p.kill ? 'kill' : 'show');
    setTimeout(function () { hm.classList.remove('show', 'kill'); }, 110);
  }

  function onDamage() {
    var f = $('damageFlash');
    if (!f) return;
    f.classList.add('on');
    setTimeout(function () { f.classList.remove('on'); }, 90);
  }

  function onReloadStart(p) {
    var btn = $('btnReload');
    if (btn) btn.classList.add('hidden');
    var fill = $('reloadFill');
    if (!fill) return;
    var start = performance.now();
    var dur = (p.duration || 1.5) * 1000;
    if (UI.reloadRaf) cancelAnimationFrame(UI.reloadRaf);
    var tick = function () {
      var k = Math.min(1, (performance.now() - start) / dur);
      fill.style.width = (k * 100) + '%';
      if (k < 1) UI.reloadRaf = requestAnimationFrame(tick);
      else fill.style.width = '0%';
    };
    UI.reloadRaf = requestAnimationFrame(tick);
  }

  function onReloadNeeded() {
    var btn = $('btnReload');
    if (btn && Input.touchEnabled) btn.classList.remove('hidden');
    /*
     * Магазин пуст: игрок жмёт огонь и не понимает, почему нет выстрелов.
     * Строка noAmmo была переведена, но никогда не показывалась. Подсказку
     * показываем не чаще раза в 1.5 с: пустой магазин «щёлкает» каждые 0.25 с.
     */
    var now = Date.now();
    if (now - UI.lastNoAmmoAt < 1500) return;
    UI.lastNoAmmoAt = now;
    toast(I18N.t('noAmmo'), 900);
  }

  function syncSoundBtn() {
    var b = $('btnSound');
    if (!b) return;
    b.classList.toggle('muted', UI.soundMuted);
  }

  /* ═══════════════ ИГРОВОЙ ПОТОК ═══════════════ */

  function startGame() {
    Sound.unlock();
    Platform.tryFullscreen();
    showGame();
    Game.start();
    /*
     * GameplayAPI.start() оставлен здесь явно: это ЕДИНСТВЕННЫЙ путь старта
     * забега, и он не меняет состояние через Game.start()→resume. Дублировать
     * его внутри Game.start() нельзя — там ещё нет «боя» в смысле площадки
     * (экран мог не смениться). Остальные пути (пауза/продолжение/смерть)
     * синхронизируются из game.js, чтобы их нельзя было забыть.
     */
    Platform.gameplayStart();

    if (!Input.touchEnabled) {
      Input.requestLock();
    }
  }

  function onGameOver(info) {
    Platform.gameplayStop();
    Input.exitLock();

    if (info.score > UI.bestScore) UI.bestScore = info.score;
    if (info.wave > UI.bestWave) UI.bestWave = info.wave;

    $('overScore').textContent = String(info.score);
    $('overWave').textContent = String(info.wave);
    $('overKills').textContent = String(info.kills);
    $('overAcc').textContent = info.accuracy + '%';
    $('overCombo').textContent = 'x' + (info.bestCombo || 1);
    $('recordBadge').classList.toggle('hidden', !info.isRecord);

    updateMenuStats();
    scheduleSave();

    if (Platform.available) {
      Platform.submitScore(info.score);
      if (info.isRecord && info.score >= Platform.CONFIG.askReviewAfterScore) {
        Platform.requestReview();
      }
    }

    var reviveBtn = $('btnRevive');
    reviveBtn.disabled = false;
    reviveBtn.classList.toggle('hidden', !(Platform.available && info.revives < 1 && info.wave >= 2));

    show('screenOver');
  }

  function doRevive() {
    var btn = $('btnRevive');
    if (btn) btn.disabled = true;
    Platform.showRewarded({
      onRewarded: function () {
        if (btn) btn.disabled = false;
        if (Game.revive()) {
          showGame();
          Platform.gameplayStart();
          Sound.unlock();
          Sound.setMusicVolume(0.4);
          if (!Input.touchEnabled) Input.requestLock();
          toast(I18N.t('revived'));
        }
      },
      onError: function () {
        if (btn) btn.disabled = false;
        toast(I18N.t('advFail'));
      }
    });
  }

  function quitToMenu() {
    Platform.gameplayStop();
    Input.exitLock();
    Game.backToMenu();
    show('screenMenu');
    updateMenuStats();
    Sound.setMusicVolume(0.4);
    Sound.startMusic();
  }

  /* ═══════════════ РЕЙТИНГ ═══════════════ */

  function openLeaderboard() {
    show('screenLeaders');
    var list = $('leadersList');
    var note = $('leadersNote');
    list.innerHTML = '';
    note.textContent = '';

    if (!Platform.available) {
      list.innerHTML = '<div class="leader-empty">' + esc(I18N.t('leaderLocal')) + '</div>';
      return;
    }
    /*
     * Гость без авторизации в рейтинг не попадает, поэтому ему нужно прямо
     * сказать, как это исправить. Раньше строка leaderNote не выводилась
     * никогда, и неавторизованный игрок видел только «Рейтинг пока пуст».
     */
    if (!Platform.isAuthorized()) note.textContent = I18N.t('leaderNote');
    list.innerHTML = '<div class="leader-empty">' + esc(I18N.t('loading')) + '</div>';

    Platform.fetchLeaderboard()
      .then(renderLeaderboard)
      .catch(function () {
        list.innerHTML = '<div class="leader-empty">' + esc(I18N.t('leaderError')) + '</div>';
      });
  }

  function renderLeaderboard(res) {
    var list = $('leadersList');
    list.innerHTML = '';
    var entries = (res && res.entries) || [];
    if (!entries.length) {
      list.innerHTML = '<div class="leader-empty">' + esc(I18N.t('leaderEmpty')) + '</div>';
      return;
    }
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var rank = e.rank || (i + 1);
      var name = (e.player && (e.player.publicName || e.player.name)) || I18N.t('leaderYou');
      var row = document.createElement('div');
      row.className = 'leader-row' + (res.userRank && rank === res.userRank ? ' me' : '');
      row.innerHTML =
        '<span class="leader-rank">' + rank + '</span>' +
        '<span class="leader-name">' + esc(String(name)) + '</span>' +
        '<span class="leader-score">' + (e.score != null ? Math.floor(e.score) : 0) + '</span>';
      list.appendChild(row);
    }
  }

  /* ═══════════════ СОБЫТИЯ ═══════════════ */

  function bindUi() {
    $('btnPlay').addEventListener('click', function () { Sound.play('click'); startGame(); });
    $('btnAgain').addEventListener('click', function () {
      Sound.play('click');
      var btn = $('btnAgain');
      btn.disabled = true;
      var now = Date.now();
      if (Platform.available && now - UI.lastAdAt >= AD_COOLDOWN_MS) {
        UI.lastAdAt = now;
        Platform.showFullscreen({
          onClose: function () { btn.disabled = false; startGame(); }
        });
      } else {
        btn.disabled = false;
        startGame();
      }
    });

    $('btnMenu').addEventListener('click', function () { Sound.play('click'); quitToMenu(); });

    $('btnPause').addEventListener('click', function () {
      Sound.play('click');
      if (Game.getState() === 'playing') {
        /* Game.pause() сам вызовет Platform.gameplayStop() — см. game.js */
        Game.pause();
        Input.exitLock();
        show('screenPause');
      }
    });

    $('btnResume').addEventListener('click', function () {
      Sound.play('click');
      if (Game.getState() !== 'paused') return;
      /* Game.resume() сам вызовет Platform.gameplayStart() */
      Game.resume();
      showGame();
      if (!Input.touchEnabled) Input.requestLock();
    });

    $('btnRestart').addEventListener('click', function () { Sound.play('click'); startGame(); });
    $('btnPauseMenu').addEventListener('click', function () { Sound.play('click'); quitToMenu(); });

    $('btnReload').addEventListener('click', function () { Player.startReload(); });

    /* смена оружия на телефоне */
    var switchBtn = $('btnSwitch');
    if (switchBtn) {
      switchBtn.addEventListener('click', function (e) {
        e.preventDefault();
        Sound.play('click');
        Game.nextWeapon();
      });
    }

    $('btnSound').addEventListener('click', function () {
      UI.soundMuted = !UI.soundMuted;
      Sound.setMuted(UI.soundMuted);
      syncSoundBtn();
      if (!UI.soundMuted) { Sound.play('click'); Sound.unlock(); }
      toast(UI.soundMuted ? I18N.t('soundOff') : I18N.t('soundOn'), 1300);
      scheduleSave();
    });

    $('btnLeaderboard').addEventListener('click', function () { Sound.play('click'); openLeaderboard(); });
    $('btnLeadersClose').addEventListener('click', function () { Sound.play('click'); show('screenMenu'); });
    $('btnHowto').addEventListener('click', function () { Sound.play('click'); show('screenHowto'); });
    $('btnHowtoClose').addEventListener('click', function () { Sound.play('click'); show('screenMenu'); });

    $('btnRevive').addEventListener('click', function () { Sound.play('click'); doRevive(); });

    /* клавиши */
    window.addEventListener('keydown', function (e) {
      if (e.code === 'KeyR' && Game.getState() === 'playing') Player.startReload();
      if (Game.getState() === 'playing') {
        if (e.code === 'Digit1') Game.switchWeapon(0);
        else if (e.code === 'Digit2') Game.switchWeapon(1);
        else if (e.code === 'KeyQ') Game.nextWeapon();
      }
      if (e.code === 'Escape') {
        if (Game.getState() === 'playing') {
          Game.pause();
          Input.exitLock();
          show('screenPause');
        }
      }
      if (e.code === 'Enter') {
        if (UI.overlay === 'screenMenu' || UI.overlay === 'screenOver') {
          e.preventDefault();
          startGame();
        }
      }
    });

    /*
     * ОГОНЬ.
     *
     * Раньше здесь крутился setTimeout с шагом 20 мс: он опрашивал
     * Player.tryFire() пятьдесят раз в секунду в дополнение к тому, что
     * player.js УЖЕ вызывает tryFire() каждый кадр при Input.isFiring().
     *
     * Два пути к одному выстрелу давали лишнюю задержку до 20 мс (пока
     * таймер не сработает), продолжали тикать после паузы и могли оставить
     * UI.firing = true, если mouseup пришёл вне окна. Теперь источник
     * выстрела один — игровой цикл, а здесь только немедленный первый
     * выстрел по факту нажатия: реакция не ждёт даже следующего кадра
     * логики.
     */
    function startFiring() {
      if (UI.firing) return;
      UI.firing = true;
      if (Game.getState() === 'playing') Player.tryFire();
    }
    function stopFiring() {
      UI.firing = false;
    }

    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      /*
       * Клик по кнопке интерфейса (пауза, перезарядка, смена оружия) не
       * должен стрелять: раньше нажатие «‖» во время боя давало выстрел
       * в спину убегающему врагу.
       */
      if (e.target && e.target.closest && e.target.closest('button')) return;
      /* стреляем всегда, когда идёт бой: если мышь ещё не захвачена,
         первый клик одновременно захватит её и даст выстрел.
         Повторный опрос не нужен: Player.tryFire соблюдает свой темп. */
      if (Game.getState() === 'playing') startFiring();
    });
    document.addEventListener('mouseup', function (e) {
      if (e.button !== 0) return;
      stopFiring();
    });

    /* тач: огонь по кнопке */
    var fireBtn = $('btnFire');
    if (fireBtn) {
      fireBtn.addEventListener('touchstart', function (e) { e.preventDefault(); startFiring(); }, { passive: false });
      fireBtn.addEventListener('touchend', function (e) { e.preventDefault(); stopFiring(); }, { passive: false });
      /* системный жест прервал касание (звонок, свайп от края экрана) —
         без этого огонь продолжался бы сам по себе */
      fireBtn.addEventListener('touchcancel', function () { stopFiring(); }, { passive: true });
      fireBtn.addEventListener('mousedown', function (e) { e.preventDefault(); startFiring(); });
      fireBtn.addEventListener('mouseup', stopFiring);
    }

    /* клик по канвасу в игре — захват мыши */
    var canvas = $('game');
    canvas.addEventListener('click', function () {
      if (Game.getState() === 'playing' && !Input.touchEnabled && !Input.locked) {
        Input.requestLock();
      }
    });

    Input.on('unlock', function () {
      if (Game.getState() === 'playing' && !Input.touchEnabled) {
        Game.pause();
        show('screenPause');
      }
    });

    window.addEventListener('pagehide', flushSave);
    window.addEventListener('beforeunload', flushSave);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        flushSave();
        Sound.stopMusic();
        stopFiring();
      }
    });

    /* реклама ставит игру и звук на паузу (п. 4.7) */
    Platform.onAdvState(function (ev) {
      if (ev.state === 'open') {
        if (Game.getState() === 'playing') {
          UI.advPausedGame = true;
          Game.pause();
        }
        Sound.setMusicVolume(0.0);
        stopFiring();
      } else if (ev.state === 'close') {
        Sound.setMusicVolume(0.4);
        if (UI.advPausedGame) {
          UI.advPausedGame = false;
          /*
           * Условие UI.overlay === null здесь не выполнялось НИКОГДА:
           * Game.pause() выше поднимает событие 'pause', а его обработчик
           * сразу показывает экран паузы и выставляет overlay =
           * 'screenPause'. Из-за этого после полноэкранной рекламы игра
           * оставалась на паузе, и игрок должен был сам нажимать
           * «Продолжить» — площадка при этом ждала GameplayAPI.start().
           *
           * Правильно: вернуть бой тем же путём, что и обычное продолжение —
           * снять паузу, показать HUD и сообщить площадке о старте.
           */
          if (Game.getState() === 'paused') {
            Game.resume();
            Sound.startMusic();
            if (!Input.touchEnabled) Input.requestLock();
          }
        }
      }
    });

    Platform.on('pause', function () {
      Sound.stopMusic();
      stopFiring();
      if (Game.getState() === 'playing') {
        Game.pause();
        Input.exitLock();
        show('screenPause');
        /* запоминаем, что паузу поставила платформа: по её сигналу
           возобновления мы обязаны снять паузу сами (см. ниже) */
        UI.pausedByPlatform = true;
      }
    });

    Platform.on('resume', function () {
      /*
       * game_api_resume — единственный сигнал о том, что стартовая
       * полноэкранная реклама площадки, окно покупок или сворачивание
       * вкладки закончились. Если паузу поставили мы по game_api_pause,
       * обязаны снять её сами: иначе игрок навсегда остаётся на экране
       * «ПАУЗА», а площадка ждёт GameplayAPI.start().
       */
      if (UI.pausedByPlatform) {
        UI.pausedByPlatform = false;
        if (Game.getState() === 'paused' && UI.overlay === 'screenPause') {
          Game.resume();
          Sound.setMusicVolume(0.4);
          Sound.startMusic();
          showGame();
          if (!Input.touchEnabled) Input.requestLock();
          return;
        }
      }
      if (UI.overlay === 'screenMenu') Sound.startMusic();
    });

    /* Поздний подъём SDK: переводим интерфейс на язык площадки и
       подтягиваем сохранения, которые не успели загрузиться в офлайне. */
    Platform.on('sdkLate', function (p) {
      if (p && p.lang) I18N.setLang(p.lang);
      Platform.initPlayer()
        .then(function () { return Platform.loadData(); })
        .then(function (cloud) {
          if (!cloud) return;
          var c = normalize(cloud);
          if (c.bestScore > UI.bestScore || c.bestWave > UI.bestWave) applySave(cloud);
        })
        .catch(function () { /* офлайн-режим продолжается */ });
    });
  }

  /* ═══════════════ СТАРТ ═══════════════ */

  /**
   * Аварийный выход из загрузки: 3D не поднялось. Показываем игроку
   * человеческий текст вместо вечного «Загрузка…» и всё равно вызываем
   * LoadingAPI.ready() — площадка не должна ждать нас бесконечно.
   */
  function bootFailed(err) {
    try {
      var box = $('loadingText');
      if (box) box.textContent = I18N.t('noWebgl');
      var spin = $('loadingSpin');
      if (spin) spin.classList.add('hidden');
    } catch (e) { /* разметка могла не дойти — сообщаем хотя бы в консоль */ }
    try { console.error('NEON STRIKE: не удалось запустить 3D', err); } catch (e) { /* noop */ }
    try { Platform.gameReady(); } catch (e) { /* noop */ }
  }

  function boot() {
    I18N.apply();

    Game.on('score', onScore);
    Game.on('health', onHealth);
    Game.on('ammo', onAmmo);
    Game.on('wave', onWave);
    Game.on('enemies', onEnemies);
    Game.on('hit', onHitmarker);
    Game.on('hitmarker', onHitmarker);
    Game.on('damage', onDamage);
    Game.on('reloadStart', onReloadStart);
    Game.on('reloadNeeded', onReloadNeeded);
    /*
     * Перезарядку отменили (смена оружия, смерть) — полоску нужно остановить,
     * иначе она дотягивала до 100 %, хотя магазин не наполнился.
     */
    Game.on('reloadCancel', function () {
      if (UI.reloadRaf) { cancelAnimationFrame(UI.reloadRaf); UI.reloadRaf = null; }
      var fill = $('reloadFill');
      if (fill) fill.style.width = '0%';
    });
    Game.on('weapon', onWeapon);
    Game.on('boss', onBoss);
    Game.on('bossHp', onBossHp);
    Game.on('combo', onCombo);
    /* строка «ТИТАН УНИЧТОЖЕН» уже была переведена, но её никто не показывал */
    Game.on('bossDown', function (p) {
      showWaveBanner(I18N.t('bossDown'), '+' + ((p && p.score) || 0));
    });
    Game.on('gameover', onGameOver);
    Game.on('pickup', function (p) { toast(p.text, 1100); });
    Game.on('waveCleared', function (p) {
      showWaveBanner(I18N.t('waveCleared'), '+' + p.bonus + ' · ' + I18N.t('prepare'));
    });

    /*
     * Экраны следуют за состоянием игры, а не за тем, кто именно нажал кнопку.
     * Раньше show('screenPause')/showGame() вызывались вручную в каждом месте
     * (Esc, pointerlock, SDK-пауза), и любой новый путь — например, пауза от
     * площадки — мог оставить игрока без экрана или, наоборот, с HUD поверх
     * паузы. Теперь источник правды один: события самой игры.
     */
    /*
     * Новый забег: сбрасываем «одноразовые» элементы HUD. Баннер волны от
     * прошлого забега живёт 1.7 с своим таймером, поэтому при быстром
     * перезапуске он «переезжал» на новую игру, а lastBannerWave не давал
     * показать баннер первой волны нового забега.
     */
    Game.on('start', function () {
      UI.lastBannerWave = 0;
      if (UI.bannerTimer) { clearTimeout(UI.bannerTimer); UI.bannerTimer = null; }
      var wb = $('waveBanner');
      if (wb) wb.classList.add('hidden');
      if (comboTimer) { clearTimeout(comboTimer); comboTimer = null; }
      var tag = $('comboTag');
      if (tag) tag.classList.add('hidden');
      showGame();
    });
    Game.on('pause', function () { show('screenPause'); });
    Game.on('resume', function () { showGame(); });
    Game.on('menu', function () { show('screenMenu'); updateMenuStats(); });

    /* Input.init ОБЯЗАТЕЛЬНО до Game.init: именно он навешивает
       слушатели клавиатуры и мыши. Без него игрок стоит на месте. */
    Input.init($('game'));
    /*
     * Инициализация 3D может упасть: WebGL выключен, драйвер упал, контекст
     * не создался. Раньше исключение оставляло игрока на вечном экране
     * «Загрузка…», а площадка не получала Game Ready. Теперь показываем
     * понятное сообщение и всё равно сообщаем о готовности.
     */
    try {
      Game.init($('game'));
    } catch (err) {
      bootFailed(err);
      return;
    }
    bindUi();

    /*
     * Меню показываем СРАЗУ, не дожидаясь платформы.
     *
     * Раньше показа меню ждал Platform.init(), а тот ждёт загрузчик /sdk.js:
     * с холодным кэшем это до 6 секунд экрана «Загрузка…», в течение которых
     * кнопка «В БОЙ» ещё скрыта и нажать её невозможно (её габариты нулевые).
     * Игра не должна зависеть от скорости чужого скрипта — меню доступно
     * сразу, а SDK подключается фоном и уточняет язык, устройство и рейтинг.
     */
    revealMenu();

    Platform.init().then(function (res) {
      I18N.setLang((res && res.lang) || I18N.detect());
      /*
       * Тип устройства от площадки точнее, чем эвристика по указателю:
       * на ноутбуке с тачскрином виден и тач, и мышь. Если SDK назвал
       * устройство — доверяем ему и переключаем управление.
       */
      if (res && res.deviceType && typeof Input.setTouchEnabled === 'function') {
        Input.setTouchEnabled(res.deviceType !== 'desktop');
      }
      syncSoundBtn();

      var local = Platform.readLocal();
      if (local) applySave(local);

      return Platform.initPlayer()
        .then(function () { return Platform.loadData(); })
        .then(function (cloud) {
          /*
           * Слияние облака и локального кэша ПО ПОЛЯМ.
           *
           * Раньше сравнивался только bestScore: если локальный рекорд был
           * выше облачного, локальный сейв перезаписывал облако целиком и
           * bestWave из облака терялся. Теперь берём максимум по каждому
           * полю, а объединённый результат отправляем наверх.
           */
          var merged = mergeSaves(normalize(cloud), normalize(local));
          applySave(merged);
          Platform.saveData(merged);
        });
    }).catch(function () {
      /* офлайн — продолжаем */
    }).then(function () {
      Sound.setMuted(UI.soundMuted);
      syncSoundBtn();
      updateMenuStats();
      Platform.gameReady();

      var unlock = function () {
        Sound.unlock();
        document.removeEventListener('pointerdown', unlock);
        document.removeEventListener('keydown', unlock);
      };
      document.addEventListener('pointerdown', unlock);
      document.addEventListener('keydown', unlock);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
