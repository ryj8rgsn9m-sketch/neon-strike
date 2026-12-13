/* NEON STRIKE — игрок: движение, камера, оружие */
var Player = (function () {
  'use strict';

  var THREE = null;
  var camera = null;
  var scene = null;

  var WALK_SPEED = 7.4;
  var SPRINT_SPEED = 11.2;
  var JUMP_VELOCITY = 7.2;
  var GRAVITY = 22;
  var EYE_HEIGHT = 1.62;
  var BODY_RADIUS = 0.55;

  var pos = { x: 0, y: 0, z: 8 };
  var vy = 0;
  var onGround = true;
  var yaw = Math.PI;
  var pitch = 0;
  var bobPhase = 0;
  var bobAmount = 0;
  var recoil = 0;
  var recoilKick = 0;

  /* ═══════════ ОРУЖИЕ ═══════════
     Два слота: импульсная винтовка и дробовик. У каждого свой магазин,
     темп, разброс и число дробин за выстрел. Резерв бесконечный — так
     забег не превращается в поиск патронов, но перезарядка остаётся
     частью ритма боя. */
  function makeWeapons() {
    return [
      {
        id: 'pulse',
        title: 'PULSE',
        magSize: 30, ammo: 30, reserve: Infinity,
        reloading: false, reloadTime: 1.55, reloadLeft: 0,
        fireRate: 0.105, cooldown: 0,
        damage: 26, headshotMult: 2.4, spread: 0.012,
        pellets: 1, kick: 0.75, auto: true,
        accent: 0x22e6ff
      },
      {
        id: 'breacher',
        title: 'BREACHER',
        magSize: 6, ammo: 6, reserve: Infinity,
        reloading: false, reloadTime: 2.05, reloadLeft: 0,
        fireRate: 0.62, cooldown: 0,
        damage: 12, headshotMult: 2.0, spread: 0.055,
        /* множитель крита ниже, чем у PULSE: у дробовика 8 дробин, и ×2.4 по
           глазу в упор выносило брута одной картечью */
        pellets: 8, kick: 1.85, auto: true,
        accent: 0xffd166
      }
    ];
  }

  var weapons = makeWeapons();
  var weaponIndex = 0;

  var models = [];
  var flashes = [];
  var lights = [];
  var viewRoot = null;
  var muzzleTimer = 0;
  var activeFlash = null;
  var activeLight = null;

  var hp = 100;
  var armor = 0;
  var maxHp = 100;
  /* броня на старте: даёт запас на ошибки в первых волнах */
  var START_ARMOR = 50;
  var maxArmor = 100;
  var dead = false;

  var callbacks = {};
  var godMode = false;

  function setThree(T) { THREE = T; }
  function setCallbacks(c) { callbacks = c || {}; }

  function cur() { return weapons[weaponIndex]; }

  function init(cameraRef, sceneRef) {
    camera = cameraRef;
    scene = sceneRef;
    buildViewModel();
    reset();
  }

  function reset() {
    pos = { x: 0, y: 0, z: 8 };
    vy = 0;
    onGround = true;
    yaw = Math.PI;
    pitch = 0;
    bobPhase = 0;
    recoil = 0;
    recoilKick = 0;
    hp = maxHp;
    armor = START_ARMOR;
    dead = false;
    muzzleTimer = 0;
    /* гасим вспышку ствола: если игрок погиб в момент выстрела, таймер
       замирает, и вспышка остаётся зажжённой до возрождения */
    if (activeFlash) activeFlash.material.opacity = 0;
    if (activeLight) activeLight.intensity = 0;

    for (var i = 0; i < weapons.length; i++) {
      var w = weapons[i];
      w.ammo = w.magSize;
      w.reloading = false;
      w.reloadLeft = 0;
      w.cooldown = 0;
    }
    setWeapon(0, true);
    updateCamera(0);
  }

  /* ─────────── модели оружия в руках ─────────── */
  function buildViewModel() {
    viewRoot = new THREE.Group();
    camera.add(viewRoot);

    models[0] = buildPulseModel();
    models[1] = buildBreacherModel();

    for (var i = 0; i < models.length; i++) {
      viewRoot.add(models[i].group);
      models[i].group.visible = i === weaponIndex;
      flashes[i] = models[i].flash;
      lights[i] = models[i].light;
    }
    activeFlash = flashes[weaponIndex];
    activeLight = lights[weaponIndex];
  }

  function makeMuzzle(group, x, y, z, color) {
    var flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 8, 8),
      new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0 })
    );
    flash.position.set(x, y, z);
    group.add(flash);

    var light = new THREE.PointLight(color, 0, 12, 2);
    light.position.set(x, y, z + 0.02);
    group.add(light);

    return { flash: flash, light: light };
  }

  function buildPulseModel() {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({ color: 0x1a2130, roughness: 0.45, metalness: 0.85 });
    var accentMat = new THREE.MeshStandardMaterial({
      color: 0x0d1420, emissive: 0x22e6ff, emissiveIntensity: 0.85, roughness: 0.35, metalness: 0.8
    });

    var body = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, 0.62), bodyMat);
    body.position.set(0.2, -0.17, -0.42);
    group.add(body);

    var barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.5, 8), accentMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0.2, -0.155, -0.85);
    group.add(barrel);

    var strip = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.02, 0.4), new THREE.MeshBasicMaterial({ color: 0x22e6ff }));
    strip.position.set(0.2, -0.118, -0.45);
    group.add(strip);

    var mag = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.2, 0.13), bodyMat);
    mag.position.set(0.2, -0.28, -0.34);
    group.add(mag);

    var stock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.1, 0.2), bodyMat);
    stock.position.set(0.2, -0.16, -0.1);
    group.add(stock);

    var sight = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.03), accentMat);
    sight.position.set(0.2, -0.075, -0.7);
    group.add(sight);

    var m = makeMuzzle(group, 0.2, -0.155, -1.12, 0x9ff6ff);
    return { group: group, flash: m.flash, light: m.light };
  }

  function buildBreacherModel() {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.55, metalness: 0.8 });
    var accentMat = new THREE.MeshStandardMaterial({
      color: 0x2a1f10, emissive: 0xffd166, emissiveIntensity: 0.7, roughness: 0.4, metalness: 0.75
    });

    /* толстый корпус */
    var body = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.16, 0.55), bodyMat);
    body.position.set(0.22, -0.18, -0.4);
    group.add(body);

    /* двуствольный блок */
    var barrelL = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.038, 0.42, 8), accentMat);
    barrelL.rotation.x = Math.PI / 2;
    barrelL.position.set(0.19, -0.165, -0.82);
    group.add(barrelL);

    var barrelR = barrelL.clone();
    barrelR.position.x = 0.25;
    group.add(barrelR);

    /* цевьё */
    var pump = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.26), bodyMat);
    pump.position.set(0.22, -0.26, -0.62);
    group.add(pump);

    /* полоса-индикатор */
    var strip = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.022, 0.3), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
    strip.position.set(0.22, -0.1, -0.4);
    group.add(strip);

    var stock = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, 0.22), bodyMat);
    stock.position.set(0.22, -0.16, -0.06);
    group.add(stock);

    var m = makeMuzzle(group, 0.22, -0.165, -1.02, 0xffe6a0);
    return { group: group, flash: m.flash, light: m.light };
  }

  /* ─────────── переключение оружия ─────────── */
  function setWeapon(index, silent) {
    if (index < 0 || index >= weapons.length) return false;
    if (index === weaponIndex && !silent) return false;

    var prev = weapons[weaponIndex];
    if (prev && prev.reloading) {
      prev.reloading = false;
      prev.reloadLeft = 0;
      if (callbacks.onReloadCancel) callbacks.onReloadCancel();
    }

    weaponIndex = index;
    for (var i = 0; i < models.length; i++) {
      if (models[i]) models[i].group.visible = i === weaponIndex;
    }
    activeFlash = flashes[weaponIndex];
    activeLight = lights[weaponIndex];

    /* при смене сбрасываем характер отдачи, чтобы камера не дёргалась */
    recoilKick = Math.min(recoilKick, 0.4);

    if (!silent) {
      Sound.play('switch');
      if (callbacks.onWeaponChanged) {
        callbacks.onWeaponChanged(weaponIndex, cur(), listWeapons());
      }
    }
    return true;
  }

  function cycleWeapon() {
    return setWeapon((weaponIndex + 1) % weapons.length);
  }

  function listWeapons() {
    var out = [];
    for (var i = 0; i < weapons.length; i++) {
      out.push({
        id: weapons[i].id,
        title: weapons[i].title,
        ammo: weapons[i].ammo,
        magSize: weapons[i].magSize,
        active: i === weaponIndex
      });
    }
    return out;
  }

  /* ─────────── обновление ─────────── */
  function update(dt, t, enabled) {
    if (dead) { updateCamera(dt); return; }

    /*
     * Кулдаун выстрела и перезарядка не должны тикать, когда игрок не
     * управляет персонажем (пауза, меню, реклама). Иначе после снятия паузы
     * магазин уже полон и «пауза» давала бесплатное преимущество.
     */
    var combatActive = !!enabled;

    /* обзор */
    if (enabled) {
      var m = Input.consumeMouse();
      if (Input.touchEnabled) {
        var tm = Input.consumeTouchLook();
        m.dx += tm.dx;
        m.dy += tm.dy;
      }
      var sens = 0.0022;
      yaw -= m.dx * sens;
      pitch -= m.dy * sens;
      pitch = Math.max(-1.35, Math.min(1.35, pitch));
    } else {
      Input.consumeMouse();
      Input.consumeTouchLook();
    }

    /* движение */
    var mv = enabled ? Input.moveVector() : { x: 0, z: 0 };
    var sprinting = enabled && Input.isSprinting();
    var speed = sprinting ? SPRINT_SPEED : WALK_SPEED;

    var sinY = Math.sin(yaw);
    var cosY = Math.cos(yaw);
    var worldX = mv.x * cosY + mv.z * sinY;
    var worldZ = -mv.x * sinY + mv.z * cosY;

    var moving = Math.abs(mv.x) > 0.05 || Math.abs(mv.z) > 0.05;
    if (moving) {
      var nextPos = { x: pos.x + worldX * speed * dt, z: pos.z + worldZ * speed * dt };
      World.resolveCollision(nextPos, BODY_RADIUS);
      pos.x = nextPos.x;
      pos.z = nextPos.z;
      bobPhase += dt * (sprinting ? 13 : 9);
      bobAmount = Math.min(1, bobAmount + dt * 6);
    } else {
      bobAmount = Math.max(0, bobAmount - dt * 5);
    }

    /* прыжок */
    if (enabled && onGround && (Input.keys['Space'] || Input.keys['KeyZ'])) {
      vy = JUMP_VELOCITY;
      onGround = false;
      Sound.play('jump');
    }
    if (!onGround) {
      vy -= GRAVITY * dt;
      pos.y += vy * dt;
      if (pos.y <= 0) {
        pos.y = 0;
        vy = 0;
        onGround = true;
        Sound.play('land');
      }
    }

    /* отдача */
    if (recoilKick > 0) {
      recoilKick = Math.max(0, recoilKick - dt * 9);
    }
    recoil = recoilKick * 0.035;

    updateCamera(dt);

    /* оружие */
    var w = cur();
    if (combatActive) {
      w.cooldown = Math.max(0, w.cooldown - dt);
      if (w.reloading) {
        w.reloadLeft -= dt;
        if (w.reloadLeft <= 0) {
          w.reloading = false;
          w.ammo = w.magSize;
          if (callbacks.onAmmoChanged) callbacks.onAmmoChanged(w.ammo, w.reserve, w, listWeapons());
        }
      } else if (w.ammo <= 0 && w.cooldown <= 0) {
        /* автоперезарядка: не заставляем игрока искать клавишу R */
        startReload();
      }
    }

    if (enabled && Input.isFiring()) tryFire();

    /* держим оружие на месте с учётом покачивания */
    var bobX = Math.sin(bobPhase) * 0.012 * bobAmount;
    var bobY = Math.abs(Math.cos(bobPhase)) * 0.01 * bobAmount;
    viewRoot.position.set(bobX, -bobY - recoilKick * 0.06, 0);
    viewRoot.rotation.z = bobX * 0.5;
    viewRoot.rotation.x = recoilKick * 0.22;

    if (muzzleTimer > 0) {
      muzzleTimer -= dt;
      var k = Math.max(0, muzzleTimer / 0.055);
      if (activeFlash) {
        activeFlash.material.opacity = k;
        activeFlash.scale.setScalar(0.6 + (1 - k) * 0.9);
      }
      if (activeLight) activeLight.intensity = k * 16;
    } else {
      for (var f = 0; f < flashes.length; f++) {
        if (flashes[f]) {
          flashes[f].material.opacity = 0;
          if (lights[f]) lights[f].intensity = 0;
        }
      }
    }
  }

  function updateCamera() {
    if (!camera) return;
    var bobY = Math.sin(bobPhase * 2) * 0.028 * bobAmount;
    camera.position.set(pos.x, pos.y + EYE_HEIGHT + bobY, pos.z);
    camera.rotation.order = 'YXZ';
    camera.rotation.y = yaw;
    camera.rotation.x = pitch + recoil;
    camera.rotation.z = Math.sin(bobPhase) * 0.006 * bobAmount;
  }

  /* ─────────── стрельба ─────────── */
  function tryFire() {
    if (dead) return;
    var w = cur();
    if (w.reloading || w.cooldown > 0) return;
    if (w.ammo <= 0) {
      Sound.play('empty');
      w.cooldown = 0.25;
      if (callbacks.onReloadNeeded) callbacks.onReloadNeeded();
      return;
    }

    w.ammo--;
    w.cooldown = w.fireRate;
    muzzleTimer = 0.055;
    recoilKick = Math.min(2.4, recoilKick + w.kick);
    Sound.play(w.id === 'breacher' ? 'shootShotgun' : 'shoot');
    if (callbacks.onAmmoChanged) callbacks.onAmmoChanged(w.ammo, w.reserve, w, listWeapons());
    if (callbacks.onShoot) callbacks.onShoot(w);
  }

  function startReload() {
    var w = cur();
    if (dead || w.reloading || w.ammo === w.magSize) return;
    w.reloading = true;
    w.reloadLeft = w.reloadTime;
    Sound.play('reload');
    if (callbacks.onReloadStart) callbacks.onReloadStart(w.reloadTime);
  }

  /* ─────────── урон ─────────── */
  function takeDamage(dmg) {
    if (dead) return { applied: 0, hpLeft: hp };
    if (godMode) return { applied: 0, hpLeft: hp };
    var applied = dmg;

    if (armor > 0) {
      var absorbed = Math.min(armor, dmg * 0.6);
      armor -= absorbed;
      applied = dmg - absorbed;
    }
    hp -= applied;
    if (callbacks.onDamaged) callbacks.onDamaged(applied, hp, armor);

    if (hp <= 0) {
      hp = 0;
      dead = true;
      if (callbacks.onDeath) callbacks.onDeath();
    }
    return { applied: applied, hpLeft: hp };
  }

  function addHealth(v) {
    hp = Math.min(maxHp, hp + v);
    if (callbacks.onHealthChanged) callbacks.onHealthChanged(hp, armor);
  }

  function addArmor(v) {
    armor = Math.min(maxArmor, armor + v);
    if (callbacks.onHealthChanged) callbacks.onHealthChanged(hp, armor);
  }

  /* патроны прилетают в оба ствола: забег не должен ломаться из-за
     пустого магазина второго оружия */
  function addAmmo(v) {
    for (var i = 0; i < weapons.length; i++) {
      var w = weapons[i];
      w.ammo = Math.min(w.magSize, w.ammo + v);
    }
    var w0 = cur();
    if (callbacks.onAmmoChanged) callbacks.onAmmoChanged(w0.ammo, w0.reserve, w0, listWeapons());
  }

  function revive() {
    dead = false;
    hp = maxHp;
    armor = 40;
    for (var i = 0; i < weapons.length; i++) {
      weapons[i].ammo = weapons[i].magSize;
      weapons[i].reloading = false;
      weapons[i].reloadLeft = 0;
    }
    var w = cur();
    if (callbacks.onHealthChanged) callbacks.onHealthChanged(hp, armor);
    if (callbacks.onAmmoChanged) callbacks.onAmmoChanged(w.ammo, w.reserve, w, listWeapons());
  }

  /* позиция для стрельбы/ИИ */
  function getCameraPos() {
    return { x: camera.position.x, y: camera.position.y, z: camera.position.z };
  }

  function getAimDirection() {
    var dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    return dir;
  }

  /**
   * Мировая точка дула активного оружия — оттуда визуально вылетает трассер.
   *
   * Раньше трассер начинался от камеры (origin.y - 0.12), то есть вылетал
   * из-под подбородка игрока, а не из ствола: на экране казалось, что пули
   * идут снизу. Рейкаст по-прежнему считаем ИЗ КАМЕРЫ — иначе прицел врал бы;
   * дуло влияет только на графику.
   *
   * Вектор переиспользуется, чтобы не мусорить в каждом выстреле.
   */
  var _muzzleWorld = null;

  function getMuzzlePos() {
    if (!THREE) return null;
    var flash = activeFlash;
    if (!flash) return null;
    if (!_muzzleWorld) _muzzleWorld = new THREE.Vector3();
    camera.updateMatrixWorld(true);
    return flash.getWorldPosition(_muzzleWorld);
  }

  function getBodyHeight() {
    return pos.y + EYE_HEIGHT;
  }

  return {
    setThree: setThree,
    setCallbacks: setCallbacks,
    init: init,
    reset: reset,
    update: update,
    tryFire: tryFire,
    startReload: startReload,
    takeDamage: takeDamage,
    addHealth: addHealth,
    addArmor: addArmor,
    addAmmo: addAmmo,
    revive: revive,
    setWeapon: setWeapon,
    cycleWeapon: cycleWeapon,
    listWeapons: listWeapons,
    getCameraPos: getCameraPos,
    getAimDirection: getAimDirection,
    getMuzzlePos: getMuzzlePos,
    getBodyHeight: getBodyHeight,
    get pos() { return pos; },
    get hp() { return hp; },
    get armor() { return armor; },
    get dead() { return dead; },
    get weapon() { return cur(); },
    get weaponIndex() { return weaponIndex; },
    set god(v) { godMode = !!v; },
    get god() { return godMode; },
    get yaw() { return yaw; },
    set yaw(v) { yaw = v; },
    setPitch: function (v) { pitch = Math.max(-1.35, Math.min(1.35, v)); },
    getPitch: function () { return pitch; }
  };
})();
