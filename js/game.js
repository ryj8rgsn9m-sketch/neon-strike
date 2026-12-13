/* NEON STRIKE — игровой цикл, волны, стрельба, счёт */
var Game = (function () {
  'use strict';

  var THREE = null;
  var renderer = null;
  var scene = null;
  var camera = null;
  var raycaster = null;
  var canvas = null;

  var state = 'idle'; /* idle | playing | paused | over */
  var listeners = {};

  var wave = 0;
  var waveActive = false;
  var waveEnemiesLeft = 0;
  var spawnQueue = [];
  var spawnTimer = 0;
  var betweenWaves = 0;
  var kills = 0;
  var shotsFired = 0;
  var shotsHit = 0;
  var score = 0;
  var bestScore = 0;
  var bestWave = 0;
  var revivesUsed = 0;
  var gameTime = 0;
  var lastTime = 0;
  var rafId = 0;
  var damageFlashTimer = 0;
  var deathTimer = 0;
  var started = false;
  var damageTaken = 0;
  var hitsTaken = 0;
  /* счётчик отрисованных кадров: монотонно растёт, удобен для замеров */
  var frameCount = 0;

  /*
   * Статистика кадра. Обновляется в игровом цикле, читается в __debug.
   * maxFrameMs — худший кадр за забег: именно он превращается в «рывок»,
   * который игрок чувствует как залипание управления.
   */
  var stat = {
    frames: 0,
    updateMs: 0,
    renderMs: 0,
    lastFrameMs: 0,
    maxFrameMs: 0,
    maxUpdateMs: 0,
    maxRenderMs: 0,
    reset: function () {
      this.frames = 0;
      this.updateMs = this.renderMs = this.lastFrameMs = 0;
      this.maxFrameMs = this.maxUpdateMs = this.maxRenderMs = 0;
    }
  };

  /* комбо: серия убийств без паузы дольше COMBO_WINDOW секунд */
  var COMBO_WINDOW = 3.0;
  var COMBO_STEP = 3;
  var comboStreak = 0;
  var comboTimer = 0;
  var comboMult = 1;
  var bestCombo = 1;

  var bossActive = false;
  var bossHp = 0;
  var bossMaxHp = 0;
  var bossHudTimer = 0;

  function on(name, fn) { (listeners[name] || (listeners[name] = [])).push(fn); }
  function emit(name, p) {
    var a = listeners[name];
    if (!a) return;
    for (var i = 0; i < a.length; i++) { try { a[i](p); } catch (e) { /* noop */ } }
  }

  /* ═══════════ ИНИЦИАЛИЗАЦИЯ ═══════════ */
  function init(canvasEl) {
    canvas = canvasEl;

    THREE = THREE_NS;
    World.setThree(THREE);
    Entities.setThree(THREE);
    Player.setThree(THREE);

    renderer = new THREE.WebGLRenderer({
      canvas: canvasEl,
      antialias: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.42;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(76, 1, 0.06, 260);
    /* камера не в сцене, но модель оружия висит на ней — добавляем,
       чтобы она попадала в рендер */
    scene.add(camera);

    World.build(scene);
    Entities.setScene(scene);
    Player.init(camera, scene);

    raycaster = new THREE.Raycaster();

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () { setTimeout(resize, 140); });

    Entities.setCallbacks({
      onPlayerHit: function (dmg) {
        if (state !== 'playing') return;
        damageTaken += dmg;
        hitsTaken++;
        Player.takeDamage(dmg);
        flashDamage();
      },
      onEnemyKilled: function (e) {
        /*
         * Камикадзе, подорвавшийся о сам игрок, волну закрывает, но убийством
         * не считается: ни очков, ни комбо. Поэтому счётчик убийств растёт
         * только в ветке обычной смерти — иначе подрыв попадал в «Убито».
         */
        if (e.selfDestruct) {
          waveEnemiesLeft--;
          emit('enemies', { left: Math.max(0, waveEnemiesLeft) });
          checkWaveComplete();
          return;
        }
        kills++;
        registerKill(e);
        waveEnemiesLeft--;
        if (e.isBoss) {
          bossActive = false;
          bossHp = 0;
          emit('bossDown', { wave: wave, score: e.score });
        }
        emit('score', { score: score, kills: kills });
        emit('enemies', { left: Math.max(0, waveEnemiesLeft) });
        emit('kill', { type: e.type, boss: !!e.isBoss });
        Sound.play(e.isBoss ? 'bossDown' : 'kill');
        maybeSpawnPickup(e);
        checkWaveComplete();
      }
    });

    Player.setCallbacks({
      onAmmoChanged: function (ammo, reserve, weapon, list) {
        emit('ammo', { ammo: ammo, reserve: reserve, weapon: weapon, list: list });
      },
      onHealthChanged: function (hp, armor) { emit('health', { hp: hp, armor: armor }); },
      onDamaged: function (dmg, hp, armor) {
        emit('health', { hp: hp, armor: armor });
        flashDamage();
      },
      onDeath: function () { onPlayerDeath(); },
      onReloadStart: function (duration) { emit('reloadStart', { duration: duration }); },
      onReloadNeeded: function () { emit('reloadNeeded'); },
      onReloadCancel: function () { emit('reloadCancel'); },
      onWeaponChanged: function (index, weapon, list) {
        emit('weapon', { index: index, weapon: weapon, list: list });
      },
      /* каждый реально сделанный выстрел превращается в рейкаст */
      onShoot: function (weapon) { fireRay(weapon); }
    });

    startLoop();
  }

  function resize() {
    if (!renderer || !camera) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /* ═══════════ ЖИЗНЕННЫЙ ЦИКЛ ═══════════ */
  function start() {
    Entities.clear();
    Player.reset();
    Entities.clearPickups();

    wave = 0;
    waveActive = false;
    waveEnemiesLeft = 0;
    spawnQueue.length = 0;
    spawnTimer = 0;
    betweenWaves = 2.0;
    kills = 0;
    shotsFired = 0;
    shotsHit = 0;
    score = 0;
    revivesUsed = 0;
    gameTime = 0;
    damageFlashTimer = 0;
    deathTimer = 0;
    damageTaken = 0;
    hitsTaken = 0;
    comboStreak = 0;
    comboTimer = 0;
    comboMult = 1;
    bestCombo = 1;
    bossActive = false;
    bossHp = 0;
    bossMaxHp = 0;
    started = true;
    state = 'playing';
    /* статистика кадра считается от начала забега, а не от старта страницы */
    stat.reset();

    emit('start');
    emit('combo', { mult: 1, streak: 0 });
    emit('boss', { active: false });
    emit('score', { score: 0, kills: 0 });
    emit('health', { hp: Player.hp, armor: Player.armor });
    emit('ammo', {
      ammo: Player.weapon.ammo, reserve: Player.weapon.reserve,
      weapon: Player.weapon, list: Player.listWeapons()
    });
    emit('wave', { wave: 0, left: 0, between: true });
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    Sound.setMusicVolume(0.08);
    /*
     * GameplayAPI.stop() ЗДЕСЬ, а не только в обработчиках кнопок.
     *
     * Раньше пункт 1.19.3 соблюдался «вручную»: каждый путь паузы (кнопка,
     * Esc, pointer lock, сигнал площадки, реклама) по отдельности вызывал
     * Platform.gameplayStop(). Один путь — пауза при потере фокуса окна —
     * вызов забывал, и площадка продолжала считать, что игрок в игре, хотя
     * он уже смотрел на экран паузы. Проверка с моком SDK это поймала.
     *
     * Теперь синхронизация живёт там, где меняется состояние: забыть её
     * на новом пути паузы уже нельзя. Повторный вызов безопасен — площадка
     * принимает stop() идемпотентно.
     */
    Platform.gameplayStop();
    emit('pause');
  }

  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    lastTime = performance.now();
    Sound.setMusicVolume(0.4);
    Platform.gameplayStart();
    emit('resume');
  }

  function backToMenu() {
    state = 'idle';
    started = false;
    Entities.clear();
    bossActive = false;
    emit('boss', { active: false });
    emit('menu');
  }

  /* ═══════════ КОМБО ═══════════ */
  function registerKill(enemy) {
    comboStreak++;
    comboTimer = COMBO_WINDOW;
    var next = Math.min(5, 1 + Math.floor(comboStreak / COMBO_STEP));
    if (next !== comboMult) comboMult = next;
    if (comboMult > bestCombo) bestCombo = comboMult;

    var gained = Math.round((enemy.score || 100) * comboMult);
    score += gained;
    emit('combo', { mult: comboMult, streak: comboStreak, gained: gained });
  }

  function updateCombo(dt) {
    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) {
        comboTimer = 0;
        comboStreak = 0;
        if (comboMult !== 1) {
          comboMult = 1;
          emit('combo', { mult: 1, streak: 0, reset: true });
        }
      }
    }
  }

  /* ═══════════ ВОЛНЫ ═══════════ */
  function isBossWave(n) {
    return n > 0 && n % 5 === 0;
  }

  function startWave() {
    wave++;
    waveActive = true;
    betweenWaves = 0;

    var droneCount, bruteCount, sparkCount, bossCount = 0;

    if (wave === 1) {
      droneCount = 4; bruteCount = 0; sparkCount = 0;
    } else if (wave === 2) {
      droneCount = 6; bruteCount = 1; sparkCount = 0;
    } else if (wave === 3) {
      droneCount = 6; bruteCount = 1; sparkCount = 2;
    } else if (wave === 4) {
      droneCount = 8; bruteCount = 2; sparkCount = 3;
    } else if (isBossWave(wave)) {
      bossCount = wave >= 15 ? 2 : 1;
      droneCount = 3 + Math.floor(wave / 5);
      bruteCount = 1;
      sparkCount = 1;
    } else {
      droneCount = Math.min(20, 6 + wave * 2);
      bruteCount = Math.min(9, Math.floor(wave * 0.7));
      sparkCount = Math.min(8, Math.max(0, Math.floor((wave - 3) * 0.8)));
    }

    waveEnemiesLeft = droneCount + bruteCount + sparkCount + bossCount;
    spawnQueue.length = 0;

    for (var d = 0; d < droneCount; d++) spawnQueue.push('drone');
    for (var b = 0; b < bruteCount; b++) spawnQueue.push('brute');
    for (var s = 0; s < sparkCount; s++) spawnQueue.push('spark');

    /*
     * Боссы идут первыми, обычные враги — вперемешку.
     *
     * Здесь была ошибка: очередь уже содержала bossCount титанов, потом один
     * титан вырезался через splice, а в начало добавлялись ВСЕ bossCount
     * заново. На 15-й волне (bossCount = 2) в очередь попадало 3 титана, а
     * счётчик волны оставался на 2 — «Врагов: 0» появлялся, когда один босс
     * был ещё жив, и волна выглядела зависшей.
     */
    for (var i = spawnQueue.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = spawnQueue[i];
      spawnQueue[i] = spawnQueue[j];
      spawnQueue[j] = tmp;
    }
    if (bossCount > 0) {
      for (var t = 0; t < bossCount; t++) spawnQueue.unshift('titan');
    }

    /* счётчик врагов считаем по фактической очереди — источник правды один */
    waveEnemiesLeft = spawnQueue.length;

    spawnTimer = bossCount > 0 ? 0.1 : 0.35;
    Sound.play(bossCount > 0 ? 'bossIncoming' : 'waveStart');
    Sound.setIntensity(Math.min(1, 0.2 + wave * 0.09));

    emit('wave', { wave: wave, left: waveEnemiesLeft, between: false, boss: bossCount > 0 });
    emit('enemies', { left: waveEnemiesLeft });
  }

  function checkWaveComplete() {
    if (!waveActive) return;
    if (spawnQueue.length > 0) return;
    if (Entities.enemies.length > 0) return;

    waveActive = false;
    betweenWaves = 4.5;

    var bonus = 200 * wave;
    score += bonus;
    Sound.play('waveClear');
    emit('score', { score: score, kills: kills });
    emit('waveCleared', { wave: wave, bonus: bonus });
    emit('wave', { wave: wave, left: 0, between: true });

    /* бонусные пикапы между волнами */
    var spots = [
      { x: -10, z: 0 }, { x: 10, z: 0 }, { x: 0, z: -12 }, { x: 0, z: 12 }
    ];
    /* оставляем 2 пикапа: аптечку и броню, чередуя */
    Entities.spawnPickup('health', spots[wave % spots.length]);
    Entities.spawnPickup(wave % 2 === 0 ? 'armor' : 'ammo', spots[(wave + 2) % spots.length]);
  }

  function maybeSpawnPickup(enemy) {
    /* 18% дроны, 55% бруты, 100% босс роняют пикап */
    var chance = enemy.isBoss ? 1 : (enemy.type === 'brute' ? 0.55 : 0.18);
    if (Math.random() > chance) return;
    var kind = 'health';
    var r = Math.random();
    if (enemy.isBoss) {
      Entities.spawnPickup('health', { x: enemy.pos.x, z: enemy.pos.z });
      Entities.spawnPickup('armor', { x: enemy.pos.x + 1.6, z: enemy.pos.z });
      Entities.spawnPickup('ammo', { x: enemy.pos.x - 1.6, z: enemy.pos.z });
      return;
    }
    if (enemy.type === 'brute') kind = r < 0.5 ? 'health' : (r < 0.8 ? 'armor' : 'ammo');
    else kind = r < 0.55 ? 'ammo' : (r < 0.85 ? 'health' : 'armor');
    Entities.spawnPickup(kind, { x: enemy.pos.x, z: enemy.pos.z });
  }

  /* ═══════════ СТРЕЛЬБА ═══════════ */

  /*
   * Переиспользуемые объекты хитскана.
   *
   * Раньше КАЖДЫЙ выстрел создавал новые Vector3 (origin, направление,
   * точка прицела, начало трассера) и заново обходил сцену на КАЖДУЮ дробину
   * дробовика — то есть 8 полных `traverse` по всем врагам и 8 фильтров
   * scene.children на один выстрел. На PULSE (10 выстрелов в секунду) это
   * давало постоянный мусор и паузы сборщика мусора.
   */
  var _origin = null;
  var _dir = null;
  var _target = null;
  var tracerStart = { x: 0, y: 0, z: 0 };   /* точка вылета трассера (дуло) */
  var _enemyMeshes = [];
  var _meshToEnemy = {};
  var _worldMeshes = [];

  /**
   * Один раз на выстрел собираем списки: меши врагов (и карту меш→враг) и
   * меши стен. Результат лежит в _enemyMeshes/_meshToEnemy/_worldMeshes.
   */
  function collectTargets() {
    _enemyMeshes.length = 0;
    _worldMeshes.length = 0;
    for (var k in _meshToEnemy) { if (_meshToEnemy.hasOwnProperty(k)) delete _meshToEnemy[k]; }

    var enemies = Entities.enemies;
    for (var i = 0; i < enemies.length; i++) {
      var e = enemies[i];
      if (e.dead) continue;
      var parts = e.group.children;
      for (var c = 0; c < parts.length; c++) {
        var child = parts[c];
        if (child.isMesh) {
          _enemyMeshes.push(child);
          _meshToEnemy[child.uuid] = e;
        }
      }
    }

    /* стены/укрытия: плоские BoxGeometry в корне сцены, кроме мешей врагов */
    var nodes = scene.children;
    for (var n = 0; n < nodes.length; n++) {
      var o = nodes[n];
      if (o.isMesh && o.geometry && o.geometry.type === 'BoxGeometry' && !_meshToEnemy[o.uuid]) {
        _worldMeshes.push(o);
      }
    }
  }

  function fireRay(weapon) {
    if (state !== 'playing' || Player.dead) return;

    var w = weapon || Player.weapon;
    shotsFired++;

    var origin = Player.getCameraPos();
    var pellets = w.pellets || 1;
    var spreadBase = w.spread;
    if (Input.isSprinting()) spreadBase *= 1.9;

    if (!_origin) {
      _origin = new THREE.Vector3();
      _target = new THREE.Vector3();
    }

    /*
     * Трассер рисуем ОТ ДУЛА, а рейкаст считаем из камеры.
     *
     * Если пустить трассер из камеры, он идёт из-под подбородка и разброс
     * между стволом и линией огня читается как «пули летят снизу». Взять за
     * основу дуло для ХИТСКАНА нельзя: тогда на близкой дистанции прицел
     * перестанет совпадать с попаданием. Поэтому дуло — только для картинки.
     */
    var muzzle = Player.getMuzzlePos();
    if (muzzle) {
      tracerStart.x = muzzle.x;
      tracerStart.y = muzzle.y;
      tracerStart.z = muzzle.z;
    } else {
      tracerStart.x = origin.x;
      tracerStart.y = origin.y - 0.12;
      tracerStart.z = origin.z;
    }

    /* цели собираем один раз на выстрел, а не на каждую дробину */
    collectTargets();

    var hitAny = false;
    var lastPoint = null;
    var hitSomething = false;    /* попадание хотя бы одной дробины в этом выстреле */
    var hitHead = false;

    for (var p = 0; p < pellets; p++) {
      /* на каждый шарик — свой разброс: для дробовика это и есть «картечь» */
      var dir = Player.getAimDirection();
      var sx = (Math.random() - 0.5) * spreadBase;
      var sy = (Math.random() - 0.5) * spreadBase;
      var sz = (Math.random() - 0.5) * spreadBase;
      dir.x += sx; dir.y += sy; dir.z += sz;
      dir.normalize();

      _target.set(origin.x + dir.x * 90, origin.y + dir.y * 90, origin.z + dir.z * 90);
      var targetPoint = _target;

      _origin.set(origin.x, origin.y, origin.z);
      raycaster.set(_origin, dir);
      raycaster.far = 90;

      var hits = [];
      if (_enemyMeshes.length) hits = raycaster.intersectObjects(_enemyMeshes, false);

      /* проверяем стены, чтобы не стрелять сквозь */
      var worldHits = [];
      if (_worldMeshes.length) worldHits = raycaster.intersectObjects(_worldMeshes, false);

      var hitEnemy = hits.length ? hits[0] : null;
      var hitWorld = worldHits.length ? worldHits[0] : null;

      var finalPoint = targetPoint;

      if (hitEnemy && (!hitWorld || hitEnemy.distance < hitWorld.distance)) {
        var enemy = _meshToEnemy[hitEnemy.object.uuid];
        if (enemy && !enemy.dead) {
          var dmg = w.damage;
          var isHead = hitEnemy.object === enemy.eye;
          if (isHead) dmg *= w.headshotMult;
          /* на дистанции картечь слабее — поощряем ближний бой с дробовиком */
          if (pellets > 1) {
            var falloff = Math.max(0.35, 1 - hitEnemy.distance / 46);
            dmg *= falloff;
          }

          finalPoint = hitEnemy.point.clone();
          Entities.damageEnemy(enemy, dmg, finalPoint);
          hitAny = true;

          /*
           * Отметку и звук попадания выдаём ОДИН раз на выстрел, а не на
           * каждую дробину: у дробовика 8 дробин, и в бою получалось
           * 8 щелчков и 8 миганий прицела за один выстрел.
           */
          if (isHead) hitHead = true;
          hitSomething = true;
        }
      } else if (hitWorld) {
        finalPoint = hitWorld.point.clone();
        Entities.spawnImpact(hitWorld.point);
      }

      Entities.spawnTracer(tracerStart, finalPoint, 0x9ff6ff);
      lastPoint = finalPoint;
    }

    if (hitAny) shotsHit++;
    /* один звук и одна отметка на выстрел, независимо от числа дробин */
    if (hitSomething) {
      if (hitHead) emit('hitmarker', { headshot: true });
      else emit('hit', { kill: false, headshot: false });
      Sound.play('hit');
    }
    emit('fired', { hit: hitAny, pellets: pellets, weapon: w.id });
  }

  function flashDamage() {
    damageFlashTimer = 0.28;
    emit('damage');
  }

  /* ═══════════ СМЕРТЬ ═══════════ */
  function onPlayerDeath() {
    state = 'over';
    Sound.play('death');
    Sound.stopMusic();

    var acc = shotsFired > 0 ? Math.round(shotsHit / shotsFired * 100) : 0;
    var isRecord = score > bestScore;
    if (isRecord) bestScore = score;
    if (wave > bestWave) bestWave = wave;

    emit('gameover', {
      score: score,
      wave: wave,
      kills: kills,
      accuracy: acc,
      isRecord: isRecord,
      bestScore: bestScore,
      bestWave: bestWave,
      revives: revivesUsed,
      bestCombo: bestCombo
    });
  }

  function revive() {
    if (state !== 'over') return false;
    if (revivesUsed >= 1) return false;
    revivesUsed++;
    Player.revive();
    state = 'playing';
    lastTime = performance.now();
    Sound.startMusic();
    Sound.setMusicVolume(0.4);

    /*
     * Расчищаем ближних врагов, чтобы не убило сразу.
     *
     * ВАЖНО: засчитываем их как «изъятых из боя», а НЕ как убитых. Раньше
     * здесь вызывался Entities.damageEnemy, который начислял очки, комбо и
     * мог закрыть волну с бонусом 200×номер — возрождение давало бесплатные
     * очки поверх уже показанного на экране смерти счёта (он же уходил в
     * лидерборд). Теперь враги просто исчезают.
     */
    var removed = Entities.clearNearby(Player.pos, 90, { skipBoss: true });
    waveEnemiesLeft = Math.max(0, waveEnemiesLeft - removed);
    var enemies = Entities.enemies.slice();
    void enemies;

    /* комбо после смерти не продолжается — начинаем серию заново */
    comboStreak = 0;
    comboTimer = 0;
    comboMult = 1;
    emit('combo', { mult: 1, streak: 0, reset: true });
    emit('enemies', { left: waveEnemiesLeft });
    checkWaveComplete();

    emit('revive');
    /*
     * 'revive' не переводит интерфейс в бой — это делают вызывающие (UI после
     * рекламы). Но состояние игры уже 'playing', и любой другой путь
     * (например, автоматическое продолжение) обязан снять экран смерти.
     * Источник правды — событие 'resume': по нему UI показывает HUD.
     */
    emit('resume');
    emit('health', { hp: Player.hp, armor: Player.armor });
    emit('ammo', {
      ammo: Player.weapon.ammo, reserve: Player.weapon.reserve,
      weapon: Player.weapon, list: Player.listWeapons()
    });
    return true;
  }

  /* ═══════════ ЦИКЛ ═══════════ */
  function startLoop() {
    lastTime = performance.now();

    var loop = function (now) {
      rafId = requestAnimationFrame(loop);
      var dt = (now - lastTime) / 1000;
      lastTime = now;
      if (dt > 0.08) dt = 0.08;
      if (dt < 0) dt = 0;

      /*
       * Разбивка кадра: сколько заняла логика (update) и сколько рендер.
       *
       * Нужна, чтобы отличать «игра тормозит из-за кода» от «тормозит GPU».
       * Без неё просадки списываются на рендер, хотя виноват обход сцены за
       * хитскан, и наоборот. Счётчики только читаются в __debug и на игру не
       * влияют (два вызова performance.now на кадр — пренебрежимо мало).
       */
      var tUpdate0 = performance.now();
      update(dt, now / 1000);
      var tUpdate1 = performance.now();
      render();
      var tRender1 = performance.now();

      stat.updateMs = tUpdate1 - tUpdate0;
      stat.renderMs = tRender1 - tUpdate1;
      stat.lastFrameMs = tRender1 - tUpdate0;
      stat.frames++;
      if (stat.lastFrameMs > stat.maxFrameMs) stat.maxFrameMs = stat.lastFrameMs;
      if (stat.updateMs > stat.maxUpdateMs) stat.maxUpdateMs = stat.updateMs;
      if (stat.renderMs > stat.maxRenderMs) stat.maxRenderMs = stat.renderMs;
    };
    rafId = requestAnimationFrame(loop);
  }

  function update(dt, t) {
    if (state === 'playing') gameTime += dt;

    var inputEnabled = state === 'playing' && !Player.dead;
    Player.update(dt, t, inputEnabled);
    World.update(t, dt);

    if (state === 'playing') {
      Entities.update(dt, t, Player.pos, Player.getBodyHeight);
      updateCombo(dt);

      /* здоровье босса — в HUD */
      var boss = Entities.getBoss();
      if (boss) {
        if (!bossActive) {
          bossActive = true;
          bossMaxHp = boss.maxHp;
          bossHudTimer = 0;
          emit('boss', { active: true, hp: boss.hp, maxHp: boss.maxHp, title: 'TITAN' });
        }
        bossHp = boss.hp;
        /* полосу обновляем не чаще 12 раз в секунду — незачем трогать DOM каждый кадр */
        bossHudTimer -= dt;
        if (bossHudTimer <= 0) {
          bossHudTimer = 0.08;
          emit('bossHp', { hp: boss.hp, maxHp: boss.maxHp });
        }
      } else if (bossActive) {
        bossActive = false;
        emit('boss', { active: false });
      }

      /* спавн врагов из очереди */
      if (spawnQueue.length > 0) {
        spawnTimer -= dt;
        if (spawnTimer <= 0) {
          var kind = spawnQueue.shift();
          var spot = World.randomFreeSpot(1.4, { x: Player.pos.x, z: Player.pos.z }, 16);
          var waveScale = 1 + (wave - 1) * 0.16;
          Entities.spawnEnemy(kind, spot, waveScale);
          spawnTimer = Math.max(0.18, 0.75 - wave * 0.04);
        }
      }

      /* подбираем пикапы */
      var pickups = Entities.pickups;
      for (var i = pickups.length - 1; i >= 0; i--) {
        var pk = pickups[i];
        var dx = pk.pos.x - Player.pos.x;
        var dz = pk.pos.z - Player.pos.z;
        if (dx * dx + dz * dz < 2.6) {
          var kind = Entities.collectPickup(pk);
          if (kind === 'health') {
            Player.addHealth(25);
            Sound.play('pickHealth');
            emit('pickup', { kind: 'health', text: I18N.t('pickHealth') });
          } else if (kind === 'armor') {
            Player.addArmor(25);
            Sound.play('pickArmor');
            emit('pickup', { kind: 'armor', text: I18N.t('pickArmor') });
          } else if (kind === 'ammo') {
            Player.addAmmo(30);
            Sound.play('pickAmmo');
            emit('pickup', { kind: 'ammo', text: I18N.t('pickAmmo') });
          }
        }
      }

      /* между волнами */
      if (!waveActive) {
        betweenWaves -= dt;
        if (betweenWaves <= 0) startWave();
      }
    } else if (state === 'over') {
      deathTimer += dt;
      /*
       * На экране смерти враги должны замереть. Раньше Entities.update
       * продолжал работать: снаряды летели, камикадзе подрывались, а через
       * onEnemyKilled → checkWaveComplete мог начислиться бонус за волну уже
       * ПОСЛЕ смерти. Итог на экране и счёт, ушедший в лидерборд, расходились.
       * Теперь обновляем только визуальные эффекты, без врагов и урона.
       */
      Entities.updateEffects(dt);
    }

    if (damageFlashTimer > 0) {
      damageFlashTimer -= dt;
      if (damageFlashTimer <= 0) emit('damageEnd');
    }
  }

  function render() {
    if (renderer && scene && camera) renderer.render(scene, camera);
    frameCount++;
  }

  /* стрельба вызывается из UI/Input, когда игрок нажал огонь */
  function requestFire() {
    if (state !== 'playing' || Player.dead) return;
    Player.tryFire();
  }

  function switchWeapon(index) {
    if (state !== 'playing') return false;
    return Player.setWeapon(index);
  }

  function nextWeapon() {
    if (state !== 'playing') return false;
    return Player.cycleWeapon();
  }

  /* ═══════════ API ═══════════ */
  return {
    init: init,
    on: on,
    start: start,
    pause: pause,
    resume: resume,
    backToMenu: backToMenu,
    revive: revive,
    requestFire: requestFire,
    switchWeapon: switchWeapon,
    nextWeapon: nextWeapon,
    resize: resize,
    setBest: function (s, w) { bestScore = s || 0; bestWave = w || 0; },
    getBest: function () { return { score: bestScore, wave: bestWave }; },
    getState: function () { return state; },
    getScore: function () { return score; },
    getWave: function () { return wave; },
    getKills: function () { return kills; },
    getCombo: function () { return comboMult; },
    getName: function () { return 'NEON STRIKE'; },
    __debug: function () {
      return {
        state: state,
        wave: wave,
        waveActive: waveActive,
        enemies: Entities.enemies.length,
        spawnQueue: spawnQueue.length,
        betweenWaves: betweenWaves,
        score: score,
        kills: kills,
        shotsFired: shotsFired,
        shotsHit: shotsHit,
        hitsTaken: hitsTaken,
        damageTaken: damageTaken,
        combo: comboMult,
        bestCombo: bestCombo,
        boss: bossActive,
        bossHp: bossHp,
        bossMaxHp: bossMaxHp,
        weapon: Player.weapon.id,
        weaponIndex: Player.weaponIndex,
        playerPos: { x: Player.pos.x, y: Player.pos.y, z: Player.pos.z },
        playerHp: Player.hp,
        ammo: Player.weapon.ammo,
        pickups: Entities.pickups.length,
        renderCalls: renderer ? renderer.info.render.calls : 0,
        triangles: renderer ? renderer.info.render.triangles : 0,
        frame: frameCount,
        /* счётчики памяти Three.js: по ним видно утечки геометрий/текстур */
        memGeometries: renderer ? renderer.info.memory.geometries : 0,
        memTextures: renderer ? renderer.info.memory.textures : 0,
        sceneObjects: scene ? scene.children.length : 0,
        /*
         * Диагностика рендера. Считаем источники света и программы шейдеров:
         * в forward-рендере число источников входит в шейдер, поэтому его
         * изменение в кадре заставляет Three.js перекомпилировать все
         * материалы сцены — это и есть рывок, который чувствуется как
         * «управление зависло». Значения только читаются, на игру не влияют.
         */
        pointLights: countLights(),
        programs: renderer && renderer.info.programs ? renderer.info.programs.length : 0,
        /* разбивка кадра: логика против рендера и худший кадр за забег */
        frameUpdateMs: +stat.updateMs.toFixed(2),
        frameRenderMs: +stat.renderMs.toFixed(2),
        frameTotalMs: +stat.lastFrameMs.toFixed(2),
        maxFrameMs: +stat.maxFrameMs.toFixed(2),
        maxUpdateMs: +stat.maxUpdateMs.toFixed(2),
        maxRenderMs: +stat.maxRenderMs.toFixed(2),
        framesMeasured: stat.frames
      };
    }
  };

  /** Число активных источников света в сцене (обходим граф один раз). */
  function countLights() {
    if (!scene) return 0;
    var n = 0;
    scene.traverse(function (o) { if (o.isLight) n++; });
    return n;
  }
})();
