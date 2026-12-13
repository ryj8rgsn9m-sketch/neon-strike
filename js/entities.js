/* NEON STRIKE — враги, снаряды, пикапы, эффекты */
var Entities = (function () {
  'use strict';

  var THREE = null;
  var scene = null;
  var enemies = [];
  var projectiles = [];
  var pickups = [];
  var effects = [];
  var onPlayerHit = null;
  var onEnemyKilled = null;

  /* ─────────── бюджет источников света ───────────
   * Раньше КАЖДЫЙ враг нёс собственный PointLight. В forward-рендере
   * Three.js каждый источник света считается для каждого фрагмента, поэтому
   * на 10-й волне (32 врага) сцена получала больше тридцати источников, а на
   * поздних — под сотню. Замер на стенде: 75 источников при 69 врагах.
   * Для мобильного GPU это гарантированные просадки.
   *
   * Теперь светится только ближайшая группа врагов (не больше LIGHT_BUDGET
   * источников), а у остальных остаётся дешёвая светящаяся «искра» — она
   * не влияет на освещение сцены, но враг по-прежнему читается глазами.
   */
  var LIGHT_BUDGET = 6;         /* сколько объектов одновременно светят */
  var LIGHT_RADIUS = 13;        /* дальше этого свет не включаем вообще */

  /*
   * ПУЛ ИСТОЧНИКОВ СВЕТА — ФИКСИРОВАННОЕ число ламп, созданных один раз.
   *
   * Это главная правка производительности. Раньше каждая лампа добавлялась в
   * сцену и удалялась из неё по ходу боя: враг подошёл — PointLight добавлен,
   * отошёл — удалён; пикап появился — своя лампа, подобран — удалена.
   *
   * В forward-рендере Three.js число источников ВХОДИТ В ШЕЙДЕР (define
   * NUM_POINT_LIGHTS). Любое изменение количества в сцене инвалидирует ВСЕ
   * материалы, и Three.js перекомпилирует все программы — это десятки
   * миллисекунд блокировки главного потока, то есть ровно тот рывок, из-за
   * которого управление «залипает» в бою.
   *
   * Замер стендом до правки: 8 ламп на пустой арене, 19 после боя с пикапами,
   * 25 после второго круга, а число программ шейдеров росло 8 → 15 → 19.
   *
   * Теперь лампы живут в сцене ВСЕГДА, а «включение» — это смена позиции,
   * цвета и интенсивности (intensity 0 = лампа не светит). Количество
   * источников в сцене постоянно, шейдеры не перекомпилируются.
   */
  var LIGHT_POOL_SIZE = LIGHT_BUDGET;
  var lightPool = [];           /* { light, usedBy } — лампы, созданные один раз */
  var enfGlow = [];             /* враги-кандидаты на свет (без собственных ламп) */
  var _lightCandidates = [];    /* переиспользуемый список кандидатов на свет */

  /* переиспользуемая точка для расчёта столкновений врагов (без мусора) */
  var _stepPos = { x: 0, y: 0, z: 0 };

  function setThree(T) { THREE = T; }
  function setScene(s) { scene = s; initLightPool(); }
  function setCallbacks(c) {
    onPlayerHit = c.onPlayerHit;
    onEnemyKilled = c.onEnemyKilled;
  }

  /* ═══════════ ВРАГИ ═══════════ */

  /**
   * Дешёвая замена света: маленький спрайт-«искра» у врага. Геометрия и
   * материал общие для всех (создаются один раз), поэтому стоят один draw call
   * и не влияют на расчёт освещения.
   */
  var sparkTexture = null;
  var sparkMaterial = null;

  function getSparkMaterial(color) {
    if (!sparkMaterial) {
      var c = document.createElement('canvas');
      c.width = c.height = 64;
      var g = c.getContext('2d');
      var grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      sparkTexture = new THREE.CanvasTexture(c);
    }
    var key = color;
    if (!getSparkMaterial.cache) getSparkMaterial.cache = {};
    if (!getSparkMaterial.cache[key]) {
      var sm = new THREE.SpriteMaterial({
        map: sparkTexture, color: color, transparent: true,
        opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending
      });
      /* материал общий на всех врагов: disposeGroup его не освобождает */
      sm.__shared = true;
      getSparkMaterial.cache[key] = sm;
    }
    return getSparkMaterial.cache[key];
  }

  /**
   * Навешивает на врага свет и «искру». Свет включается бюджетом позднее
   * (updateLightBudget), здесь только создаём и запоминаем.
   */
  function attachGlow(e, color, intensity, distance, scale) {
    e.glowColor = color;
    e.glowIntensity = intensity;
    e.glowDistance = distance;

    var spark = new THREE.Sprite(getSparkMaterial(color));
    spark.scale.setScalar(scale || 1.6);
    if (e.eye) spark.position.copy(e.eye.position);
    e.group.add(spark);
    e.spark = spark;
    /* лампа врагу больше не принадлежит: он лишь претендует на слот пула */
    e.glow = null;

    enfGlow.push(e);
  }

  /**
   * Создаёт пул ламп ОДИН раз при инициализации сцены.
   *
   * Лампы всегда находятся в сцене; «выключенная» лампа — это intensity 0.
   * Поэтому число источников света в шейдерах постоянно и перекомпиляций
   * материала по ходу боя не происходит.
   */
  function initLightPool() {
    if (!scene || lightPool.length) return;
    for (var i = 0; i < LIGHT_POOL_SIZE; i++) {
      var light = new THREE.PointLight(0xffffff, 0, 12, 2);
      light.visible = true;
      scene.add(light);
      lightPool.push({ light: light, usedBy: null });
    }
  }

  /** Гасит все лампы пула (новый забег, выход в меню). */
  function resetLightPool() {
    for (var i = 0; i < lightPool.length; i++) {
      lightPool[i].light.intensity = 0;
      lightPool[i].usedBy = null;
    }
  }

  /**
   * Раздаёт фиксированный пул ламп ближайшим к игроку целям.
   *
   * Кандидаты — враги (включая боссов) и пикапы. Лампа не переезжает из
   * группы в группу и не добавляется в сцену: меняются только позиция,
   * цвет и интенсивность. Порядок обхода постоянный, состав сцены — тоже.
   */
  function updateLightBudget(playerPos) {
    if (!lightPool.length) return;
    var i, e, d;

    /* 1. сбрасываем прошлое распределение */
    for (i = 0; i < lightPool.length; i++) lightPool[i].usedBy = null;
    for (i = 0; i < enfGlow.length; i++) enfGlow[i].glowOn = false;

    /* 2. собираем кандидатов: враги + пикапы (пикапы светят всегда) */
    var cand = _lightCandidates;
    cand.length = 0;
    for (i = 0; i < enfGlow.length; i++) {
      e = enfGlow[i];
      if (e.dead) continue;
      var dx = e.pos.x - playerPos.x;
      var dz = e.pos.z - playerPos.z;
      d = dx * dx + dz * dz;
      e.glowDist2 = d;
      if (e.alwaysLit) {
        /* босс горит всегда и вне очереди */
        cand.push({ obj: e, kind: 0, dist2: -1 });
        continue;
      }
      if (d <= LIGHT_RADIUS * LIGHT_RADIUS) cand.push({ obj: e, kind: 0, dist2: d });
    }
    for (i = 0; i < pickups.length; i++) {
      var pk = pickups[i];
      var pdx = pk.pos.x - playerPos.x;
      var pdz = pk.pos.z - playerPos.z;
      cand.push({ obj: pk, kind: 1, dist2: pdx * pdx + pdz * pdz });
    }
    cand.sort(function (a, b) { return a.dist2 - b.dist2; });

    /* 3. раздаём слоты: боссы/ближайшие — первыми */
    for (i = 0; i < cand.length && i < lightPool.length; i++) {
      var item = cand[i];
      var slot = lightPool[i];
      var light = slot.light;
      slot.usedBy = item;

      if (item.kind === 0) {
        var en = item.obj;
        en.glowOn = true;
        light.color.setHex(en.glowColor);
        light.intensity = en.glowIntensity;
        light.distance = en.glowDistance;
        if (en.eye) {
          /* позиция глаза в мировых координатах */
          en.group.updateMatrixWorld(false);
          light.position.setFromMatrixPosition(en.eye.matrixWorld);
        } else {
          light.position.set(en.pos.x, en.height || 1.5, en.pos.z);
        }
        if (en.spark) en.spark.visible = false;
      } else {
        var p = item.obj;
        light.color.setHex(p.kind === 'health' ? 0xff2ea6 : (p.kind === 'armor' ? 0x22e6ff : 0xffd166));
        light.intensity = 4.5;
        light.distance = 6;
        light.position.set(p.pos.x, p.group.position.y + 0.1, p.pos.z);
      }
    }

    /* 4. неиспользованные лампы гасим */
    for (i = cand.length; i < lightPool.length; i++) {
      lightPool[i].light.intensity = 0;
    }

    /* 5. у врагов вне пула включаем дешёвую искру, чтобы их было видно */
    for (i = 0; i < enfGlow.length; i++) {
      e = enfGlow[i];
      if (e.dead || !e.spark) continue;
      e.spark.visible = !e.glowOn;
    }
  }

  /** Враг умер/убран — вычищаем его из бюджета света. */
  function dropGlow(e) {
    var idx = enfGlow.indexOf(e);
    if (idx >= 0) enfGlow.splice(idx, 1);
    e.glowOn = false;
    e.spark = null;
  }

  /* drone — быстрый, слабый, стреляет одиночными */
  function makeDrone(pos) {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1a1024, emissive: 0xff2ea6, emissiveIntensity: 0.85,
      roughness: 0.4, metalness: 0.75
    });
    var core = new THREE.Mesh(new THREE.OctahedronGeometry(0.62, 0), bodyMat);
    core.castShadow = true;
    group.add(core);

    /* вращающееся кольцо */
    var ringMat = new THREE.MeshBasicMaterial({ color: 0xff5ecb, transparent: true, opacity: 0.85 });
    var ring = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.055, 6, 20), ringMat);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    /* «глаз» — критическая точка */
    var eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    var eye = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 10), eyeMat);
    eye.position.z = 0.5;
    group.add(eye);

    group.position.set(pos.x, 2.1, pos.z);

    var drone = {
      type: 'drone', group: group, core: core, ring: ring, eye: eye,
      hp: 30, maxHp: 30, radius: 0.72, speed: 4.0,
      flying: true, height: 2.1, bobPhase: Math.random() * 6.28,
      fireCooldown: 2.2 + Math.random() * 1.6,
      fireInterval: 3.4,
      damage: 5,
      score: 100,
      dead: false, hitFlash: 0,
      pos: { x: pos.x, z: pos.z }
    };
    attachGlow(drone, 0xff2ea6, 6, 8, 1.7);
    drone.baseEmissive = 0.85;
    return drone;
  }

  /* brute — медленный, толстый, бьёт в упор */
  function makeBrute(pos) {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({
      color: 0x14181f, emissive: 0x2ad4ff, emissiveIntensity: 0.35,
      roughness: 0.6, metalness: 0.8
    });
    var torso = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.0, 1.1), bodyMat);
    torso.position.y = 0;
    torso.castShadow = true;
    group.add(torso);

    /* голова с глазом */
    var head = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.7, 0.75), bodyMat);
    head.position.y = 1.35;
    head.castShadow = true;
    group.add(head);

    var eyeMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff });
    var eye = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 10), eyeMat);
    eye.position.set(0, 1.35, 0.42);
    group.add(eye);

    /* руки */
    var armMat = new THREE.MeshStandardMaterial({ color: 0x1b2130, emissive: 0x1a5a7a, emissiveIntensity: 0.4, roughness: 0.5, metalness: 0.8 });
    var armL = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.5, 0.35), armMat);
    armL.position.set(-0.95, 0.1, 0);
    armL.castShadow = true;
    group.add(armL);
    var armR = armL.clone();
    armR.position.x = 0.95;
    group.add(armR);

    var s = 0.9;
    group.scale.setScalar(s);
    group.position.set(pos.x, 1.0, pos.z);

    var brute = {
      type: 'brute', group: group, core: torso, eye: eye, ring: null,
      hp: 115, maxHp: 115, radius: 1.05, speed: 1.9,
      flying: false, height: 1.0, bobPhase: 0,
      fireCooldown: 2.4 + Math.random(),
      fireInterval: 1.35,
      damage: 11,
      melee: true,
      score: 250,
      dead: false, hitFlash: 0,
      pos: { x: pos.x, z: pos.z }
    };
    attachGlow(brute, 0x22e6ff, 8, 9, 2.0);
    brute.baseEmissive = 0.35;
    return brute;
  }

  /* spark — камикадзе: несётся на игрока и подрывается в упор.
     Умирает от любого попадания, но взрыв задевает по площади —
     его нужно встречать огнём на дистанции. */
  function makeSpark(pos) {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({
      color: 0x2a1408, emissive: 0xff8a2a, emissiveIntensity: 1.15,
      roughness: 0.35, metalness: 0.6
    });
    var core = new THREE.Mesh(new THREE.TetrahedronGeometry(0.58, 0), bodyMat);
    core.castShadow = true;
    group.add(core);

    /* шипы-искры */
    var spikeMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });
    for (var i = 0; i < 4; i++) {
      var spike = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.42, 4), spikeMat);
      spike.position.set(Math.cos(i * 1.57) * 0.55, Math.sin(i * 1.57) * 0.55, 0);
      spike.rotation.z = i * 1.57 + Math.PI / 2;
      group.add(spike);
    }

    var eyeMat = new THREE.MeshBasicMaterial({ color: 0xfff2b0 });
    var eye = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 8), eyeMat);
    eye.position.z = 0.5;
    group.add(eye);

    group.position.set(pos.x, 1.6, pos.z);

    var kamikaze = {
      type: 'spark', group: group, core: core, ring: null, eye: eye,
      hp: 22, maxHp: 22, radius: 0.6, speed: 6.4,
      flying: true, height: 1.6, bobPhase: Math.random() * 6.28,
      fireCooldown: 99, fireInterval: 99,
      damage: 24,
      kamikaze: true,
      score: 150,
      dead: false, hitFlash: 0,
      pos: { x: pos.x, z: pos.z }
    };
    attachGlow(kamikaze, 0xff8a2a, 7, 7, 1.9);
    kamikaze.baseEmissive = 1.15;
    return kamikaze;
  }

  /* titan — босс: держит дистанцию, бьёт залпами и кольцевым обстрелом */
  function makeTitan(pos) {
    var group = new THREE.Group();

    var bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1d0f26, emissive: 0xb14aff, emissiveIntensity: 0.55,
      roughness: 0.5, metalness: 0.85
    });
    var torso = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.4, 1.6), bodyMat);
    torso.position.y = 0;
    torso.castShadow = true;
    group.add(torso);

    /* грудная пластина */
    var plate = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 0.3),
      new THREE.MeshStandardMaterial({ color: 0x120a1a, emissive: 0x22e6ff, emissiveIntensity: 0.6, roughness: 0.4, metalness: 0.9 }));
    plate.position.set(0, 0.2, 0.86);
    group.add(plate);

    /* голова */
    var head = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 0.95), bodyMat);
    head.position.y = 1.85;
    head.castShadow = true;
    group.add(head);

    var eye = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 12), new THREE.MeshBasicMaterial({ color: 0xff2ea6 }));
    eye.position.set(0, 1.85, 0.5);
    group.add(eye);

    /* наплечники */
    var shoulderMat = new THREE.MeshStandardMaterial({ color: 0x241430, emissive: 0xff2ea6, emissiveIntensity: 0.4, roughness: 0.45, metalness: 0.85 });
    var shL = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 1.2), shoulderMat);
    shL.position.set(-1.7, 0.75, 0);
    shL.castShadow = true;
    group.add(shL);
    var shR = shL.clone();
    shR.position.x = 1.7;
    group.add(shR);

    /* дула */
    var gunMat = new THREE.MeshStandardMaterial({ color: 0x0d0812, emissive: 0x22e6ff, emissiveIntensity: 0.9, roughness: 0.3, metalness: 0.9 });
    var gunL = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 1.1, 10), gunMat);
    gunL.rotation.x = Math.PI / 2;
    gunL.position.set(-1.7, 0.7, 0.9);
    group.add(gunL);
    var gunR = gunL.clone();
    gunR.position.x = 1.7;
    group.add(gunR);

    group.position.set(pos.x, 2.2, pos.z);

    var titan = {
      type: 'titan', group: group, core: torso, ring: null, eye: eye,
      hp: 900, maxHp: 900, radius: 2.0, speed: 1.5,
      flying: true, height: 2.2, bobPhase: 0,
      fireCooldown: 1.8,
      fireInterval: 2.6,
      damage: 12,
      score: 3000,
      isBoss: true,
      dead: false, hitFlash: 0,
      radialClock: 0, /* секунд до следующего кольцевого залпа */
      pos: { x: pos.x, z: pos.z }
    };
    /* босс светит всегда: он один и должен быть виден издалека */
    titan.alwaysLit = true;
    attachGlow(titan, 0xb14aff, 22, 20, 3.2);
    titan.baseEmissive = 0.55;
    return titan;
  }

  var MAKERS = { drone: makeDrone, brute: makeBrute, spark: makeSpark, titan: makeTitan };

  function spawnEnemy(kind, pos, waveScale) {
    var maker = MAKERS[kind] || makeDrone;
    var e = maker(pos);
    if (waveScale && waveScale > 1) {
      /*
       * Камикадзе НЕ толстеет с волнами: по замыслу он умирает от любого
       * попадания (это его единственная защита — скорость). Раньше общий
       * множитель волны раздувал ему HP до 71 на 15-й волне, и обещание
       * «одно попадание — в клочья» переставало выполняться.
       */
      if (!e.kamikaze) {
        e.hp = Math.round(e.hp * waveScale);
        e.maxHp = e.hp;
      }
      e.speed *= Math.min(1.45, 1 + (waveScale - 1) * 0.3);
      if (e.isBoss) {
        /* босс не должен раздуваться бесконечно: ограничиваем темп роста */
        e.hp = Math.round(900 * (1 + (waveScale - 1) * 0.45));
        e.maxHp = e.hp;
      }
    }
    scene.add(e.group);
    enemies.push(e);
    return e;
  }

  /**
   * Освобождение ресурсов удаляемого объекта.
   *
   * Каждый враг/пикап создаёт СВОИ геометрии и материалы, а three.js сам их
   * никогда не освобождает: без этого вызова память GPU росла на каждом
   * убитом враге. Замер: после 60 убитых дронов число геометрий в
   * renderer.info.memory доходило до 176 при 46 на пустой арене.
   *
   * Материалы, помеченные как общие (__shared, например спрайт-искра),
   * не трогаем — они живут всю сессию.
   */
  function disposeGroup(group) {
    if (!group) return;
    group.traverse(function (node) {
      if (node.geometry && typeof node.geometry.dispose === 'function') {
        node.geometry.dispose();
      }
      var mat = node.material;
      if (!mat) return;
      if (Array.isArray(mat)) {
        for (var i = 0; i < mat.length; i++) {
          if (mat[i] && !mat[i].__shared) mat[i].dispose();
        }
      } else if (!mat.__shared) {
        mat.dispose();
      }
    });
  }

  /* ═══════════ СНАРЯДЫ ВРАГОВ ═══════════
   *
   * Геометрии и материалы снаряда ОБЩИЕ и создаются один раз.
   *
   * Раньше каждый снаряд создавал две SphereGeometry и два материала. Босс
   * выпускает 12 снарядов за кольцевой залп, дроны стреляют постоянно — на
   * поздних волнах это десятки новых буферов в секунду, то есть постоянный
   * мусор и паузы сборщика. Материал зависит только от цвета, поэтому его
   * тоже можно держать в кэше по цвету.
   */
  var _projGeo = null, _haloGeo = null;
  var _projMats = {}, _haloMats = {};

  function sharedProjectileGeo() {
    if (!_projGeo) {
      _projGeo = new THREE.SphereGeometry(0.18, 8, 8);
      _projGeo.__shared = true;
    }
    return _projGeo;
  }
  function sharedHaloGeo() {
    if (!_haloGeo) {
      _haloGeo = new THREE.SphereGeometry(0.34, 8, 8);
      _haloGeo.__shared = true;
    }
    return _haloGeo;
  }
  function sharedProjectileMat(color) {
    var c = color || 0xff4a6a;
    var mat = _projMats[c];
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color: c });
      mat.__shared = true;
      _projMats[c] = mat;
    }
    return mat;
  }
  function sharedHaloMat(color) {
    var c = color || 0xff2ea6;
    var mat = _haloMats[c];
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.35 });
      mat.__shared = true;
      _haloMats[c] = mat;
    }
    return mat;
  }

  function spawnProjectile(from, to, damage, speed, inaccuracy, color) {
    var dir = new THREE.Vector3(to.x - from.x, (to.y || 1.4) - from.y, to.z - from.z).normalize();

    /* разброс: без него снаряды летят строго в центр игрока и уклониться невозможно */
    var spread = inaccuracy == null ? 0.09 : inaccuracy;
    dir.x += (Math.random() - 0.5) * spread;
    dir.y += (Math.random() - 0.5) * spread * 0.6;
    dir.z += (Math.random() - 0.5) * spread;
    dir.normalize();

    var mesh = new THREE.Mesh(sharedProjectileGeo(), sharedProjectileMat(color));
    var halo = new THREE.Mesh(sharedHaloGeo(), sharedHaloMat(color));
    mesh.add(halo);

    mesh.position.copy(from);
    scene.add(mesh);

    projectiles.push({
      mesh: mesh, dir: dir, speed: speed || 22,
      damage: damage, life: 4,
      pos: { x: from.x, y: from.y, z: from.z }
    });
  }

  /* радиальный залп босса: n снарядов по кругу */
  function spawnRadial(from, count, damage, speed) {
    for (var i = 0; i < count; i++) {
      var a = (i / count) * Math.PI * 2;
      var tx = from.x + Math.cos(a) * 10;
      var tz = from.z + Math.sin(a) * 10;
      spawnProjectile(from, { x: tx, y: from.y, z: tz }, damage, speed, 0.02, 0xff8ad0);
    }
  }

  /* ═══════════ ПИКАПЫ ═══════════ */
  function spawnPickup(kind, pos) {
    var color = kind === 'health' ? 0xff2ea6 : (kind === 'armor' ? 0x22e6ff : 0xffd166);
    var group = new THREE.Group();

    var mat = new THREE.MeshStandardMaterial({
      color: 0x11161f, emissive: color, emissiveIntensity: 1.0,
      roughness: 0.3, metalness: 0.7
    });
    var box = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.62, 0.62), mat);
    box.rotation.set(0.6, 0.6, 0.3);
    group.add(box);

    /* лампа пикапа берётся из пула (updateLightBudget), здесь её нет */

    var ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.72, 20),
      new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.72;
    group.add(ring);

    group.position.set(pos.x, 1.0, pos.z);
    scene.add(group);

    var p = { kind: kind, group: group, box: box, ring: ring, pos: { x: pos.x, z: pos.z }, life: 26, taken: false };
    pickups.push(p);
    return p;
  }

  function clearPickups() {
    for (var i = 0; i < pickups.length; i++) scene.remove(pickups[i].group);
    pickups.length = 0;
  }

  /* ═══════════ ЭФФЕКТЫ ═══════════ */

  /*
   * Геометрии частиц кэшируются по размеру. Раньше взрыв босса создавал
   * 60 отдельных BoxGeometry — 60 новых буферов на один взрыв.
   */
  var burstGeometries = {};

  function getBurstGeometry(size) {
    var s = size || 0.09;
    var key = s.toFixed(3);
    if (!burstGeometries[key]) {
      var g = new THREE.BoxGeometry(s, s, s);
      g.__shared = true;
      burstGeometries[key] = g;
    }
    return burstGeometries[key];
  }

  function spawnBurst(pos, color, count, spread, size) {
    for (var i = 0; i < count; i++) {
      var geo = getBurstGeometry(size);
      var mat = new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 1 });
      var mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(
        pos.x + (Math.random() - 0.5) * 0.4,
        (pos.y || 1.5) + (Math.random() - 0.5) * 0.4,
        pos.z + (Math.random() - 0.5) * 0.4
      );
      scene.add(mesh);
      effects.push({
        mesh: mesh,
        sharedGeometry: true,
        vx: (Math.random() - 0.5) * spread,
        vy: Math.random() * spread * 0.8,
        vz: (Math.random() - 0.5) * spread,
        life: 0.4 + Math.random() * 0.5,
        maxLife: 0.9,
        spin: (Math.random() - 0.5) * 12
      });
    }
  }

  /* взрыв: расширяющаяся сфера + искры */
  function spawnExplosion(pos, color, radius) {
    var shell = new THREE.Mesh(
      new THREE.SphereGeometry(1, 12, 10),
      new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.55 })
    );
    shell.position.copy(pos);
    scene.add(shell);
    effects.push({ mesh: shell, blast: true, radius: radius || 4, life: 0.32, maxLife: 0.32 });
    spawnBurst(pos, color, 22, 11, 0.13);
  }

  /*
   * Трассеры берут геометрию из ПУЛА. Раньше каждый выстрел создавал новую
   * BufferGeometry (дробовик — 8 за выстрел), и при 10 выстрелах в секунду
   * это был постоянный поток мусора в памяти GPU.
   *
   * Пул нужен именно пул, а не один общий буфер: дробовик выпускает 8 дробин
   * одновременно, и с общим буфером все восемь трассеров рисовали бы одну и
   * ту же линию.
   */
  var tracerPool = [];

  function acquireTracerGeometry() {
    if (tracerPool.length) return tracerPool.pop();
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    return geo;
  }

  function spawnTracer(from, to, color) {
    var geo = acquireTracerGeometry();
    var pos = geo.attributes.position;
    pos.setXYZ(0, from.x, from.y, from.z);
    pos.setXYZ(1, to.x, to.y, to.z);
    pos.needsUpdate = true;
    geo.computeBoundingSphere();

    var mat = new THREE.LineBasicMaterial({ color: color || 0x9ff6ff, transparent: true, opacity: 0.9 });
    var line = new THREE.Line(geo, mat);
    scene.add(line);
    effects.push({ mesh: line, tracer: true, life: 0.07, maxLife: 0.07 });
  }

  /** Вернуть геометрию трассера в пул после того, как линия погасла. */
  function releaseTracerGeometry(geo) {
    if (!geo || tracerPool.length > 32) {
      if (geo && geo.dispose) geo.dispose();
      return;
    }
    tracerPool.push(geo);
  }

  /*
   * Отметка попадания. Геометрия общая (раньше каждый выстрел создавал новую
   * SphereGeometry), а материал у каждого меша свой: у эффекта анимируется
   * opacity, и общий материал мигал бы у всех отметок сразу.
   */
  var _impactGeo = null;
  var _impactMats = [];
  var IMPACT_MAT_POOL = 12;

  function acquireImpactMaterial() {
    var mat = _impactMats.pop();
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 });
    } else {
      mat.opacity = 0.95;
    }
    return mat;
  }

  function releaseImpactMaterial(mat) {
    if (!mat || _impactMats.length >= IMPACT_MAT_POOL) {
      if (mat) mat.dispose();
      return;
    }
    _impactMats.push(mat);
  }

  function spawnImpact(pos) {
    if (!_impactGeo) {
      _impactGeo = new THREE.SphereGeometry(0.16, 8, 8);
      _impactGeo.__shared = true;
    }
    var mesh = new THREE.Mesh(_impactGeo, acquireImpactMaterial());
    mesh.position.copy(pos);
    scene.add(mesh);
    effects.push({ mesh: mesh, impact: true, life: 0.12, maxLife: 0.12, impactMat: true });
  }

  /* ═══════════ ОБНОВЛЕНИЕ ═══════════ */
  function update(dt, t, playerPos, playerHeightFn) {
    var i, e;

    /* бюджет источников света: только ближайшие враги реально светят */
    updateLightBudget(playerPos);

    /* враги */
    for (i = enemies.length - 1; i >= 0; i--) {
      e = enemies[i];
      if (e.dead) continue;

      var dx = playerPos.x - e.pos.x;
      var dz = playerPos.z - e.pos.z;
      var dist = Math.sqrt(dx * dx + dz * dz) || 0.001;
      var nx = dx / dist;
      var nz = dz / dist;

      /*
       * Сначала считаем ЖЕЛАЕМОЕ смещение за кадр, а применяем его с проверкой
       * препятствий — так коллизии работают для всех типов врагов.
       *
       * Раньше проверка была только в ветке «не летающих» (бруты). Дроны,
       * камикадзе и титан двигались простым прибавлением к pos.x/pos.z, то
       * есть проходили сквозь стены и укрытия насквозь.
       */
      var mvx = 0, mvz = 0;

      if (e.flying) {
        if (e.kamikaze) {
          /* камикадзе идёт напрямую, слегка виляя */
          var wiggle = Math.sin(t * 5 + e.bobPhase) * 0.5;
          mvx = (nx - nz * wiggle) * e.speed * dt;
          mvz = (nz + nx * wiggle) * e.speed * dt;
        } else if (e.isBoss) {
          /* босс держит среднюю дистанцию и кружит */
          var want = 16;
          var drive = dist > want + 2 ? 1 : (dist < want - 3 ? -0.7 : 0);
          mvx = (nx * drive - nz * 0.55) * e.speed * dt;
          mvz = (nz * drive + nx * 0.55) * e.speed * dt;
        } else {
          var desired = 9;
          var move = dist > desired ? 1 : (dist < desired - 3 ? -0.6 : 0);
          mvx = nx * e.speed * move * dt;
          mvz = nz * e.speed * move * dt;
          /* стрейф */
          mvx += -nz * Math.sin(t * 1.3 + e.bobPhase) * 2.2 * dt;
          mvz += nx * Math.sin(t * 1.3 + e.bobPhase) * 2.2 * dt;
        }
      } else if (dist > 2.2) {
        mvx = nx * e.speed * dt;
        mvz = nz * e.speed * dt;
      }

      if (mvx !== 0 || mvz !== 0) {
        /*
         * Низ тела: у летающих это высота полёта минус радиус. Если он выше
         * укрытия — враг пролетает над ним, иначе упирается. Смещение по осям
         * считает World.resolveCollision: он и не пускает сквозь стену, и
         * выталкивает наружу, если враг почему-то оказался внутри (например,
         * его туда поставили извне).
         *
         * Дополнительно: если путь прямо к игроку закрыт, пробуем обход —
         * сдвиг вдоль стены. Без этого враг упирался в укрытие и застывал
         * навсегда, а волна не могла закрыться.
         */
        var bottom = e.flying ? Math.max(0, e.height - (e.radius || 0.5)) : 0;
        var rad = e.radius || 0.5;
        var startX = e.pos.x, startZ = e.pos.z;

        _stepPos.x = e.pos.x + mvx;
        _stepPos.z = e.pos.z + mvz;
        _stepPos.y = bottom;
        World.resolveCollision(_stepPos, rad);

        /* насколько фактически продвинулись */
        var movedX = _stepPos.x - startX;
        var movedZ = _stepPos.z - startZ;
        var wanted = Math.sqrt(mvx * mvx + mvz * mvz);
        var actual = Math.sqrt(movedX * movedX + movedZ * movedZ);

        if (actual < wanted * 0.5) {
          /* упёрлись: пробуем обойти препятствие сбоку (скольжение по стене) */
          var perpX = -mvz, perpZ = mvx;         /* перпендикуляр к направлению */
          var plen = Math.sqrt(perpX * perpX + perpZ * perpZ) || 1;
          perpX = perpX / plen * wanted;
          perpZ = perpZ / plen * wanted;

          /* сторона обхода выбирается один раз на препятствие и держится,
             иначе враг дёргался бы влево-вправо на месте */
          if (e.avoidSide === undefined || e.avoidSide === 0) {
            e.avoidSide = (Math.random() < 0.5) ? 1 : -1;
          }
          var side = e.avoidSide;

          var try1x = startX + perpX * side, try1z = startZ + perpZ * side;
          var p1 = { x: try1x, y: bottom, z: try1z };
          World.resolveCollision(p1, rad);
          var d1 = Math.sqrt((p1.x - startX) * (p1.x - startX) + (p1.z - startZ) * (p1.z - startZ));

          if (d1 > actual) {
            e.pos.x = p1.x;
            e.pos.z = p1.z;
          } else {
            /* выбранная сторона тоже закрыта — пробуем противоположную */
            e.avoidSide = -side;
            var p2 = { x: startX - perpX * side, y: bottom, z: startZ - perpZ * side };
            World.resolveCollision(p2, rad);
            var d2 = Math.sqrt((p2.x - startX) * (p2.x - startX) + (p2.z - startZ) * (p2.z - startZ));
            if (d2 > actual) { e.pos.x = p2.x; e.pos.z = p2.z; }
            else { e.pos.x = _stepPos.x; e.pos.z = _stepPos.z; }
          }
        } else {
          e.pos.x = _stepPos.x;
          e.pos.z = _stepPos.z;
          /* путь свободен — сбрасываем выбранную сторону обхода */
          e.avoidSide = 0;
        }
      }

      /* границы */
      var lim = World.bounds.maxX - 2;
      e.pos.x = Math.max(-lim, Math.min(lim, e.pos.x));
      e.pos.z = Math.max(-lim, Math.min(lim, e.pos.z));

      /* позиция группы */
      var bobY = e.flying ? Math.sin(t * 2.2 + e.bobPhase) * (e.isBoss ? 0.18 : 0.3) : 0;
      e.group.position.x = e.pos.x;
      e.group.position.z = e.pos.z;
      e.group.position.y = e.height + bobY;

      /* взгляд на игрока */
      var lookY = e.group.position.y;
      e.group.lookAt(playerPos.x, lookY, playerPos.z);

      /* вращение кольца */
      if (e.ring) e.ring.rotation.z += dt * 3.4;

      /* вспышка от попадания: возвращаем материалу его ИСХОДНУЮ яркость */
      if (e.hitFlash > 0) {
        e.hitFlash -= dt;
        if (e.hitFlash < 0) e.hitFlash = 0;
        e.core.material.emissiveIntensity = e.baseEmissive + e.hitFlash * 12;
        if (e.hitFlash === 0) e.core.material.emissiveIntensity = e.baseEmissive;
      }

      /* камикадзе: взрыв в упор */
      if (e.kamikaze) {
        if (dist < 2.4) {
          var ph0 = playerHeightFn ? playerHeightFn() : 1.6;
          var ppp = { x: e.pos.x, y: ph0, z: e.pos.z };
          spawnExplosion(ppp, 0xff8a2a, 4);
          if (onPlayerHit) onPlayerHit(e.damage, e);
          Sound.play('explode');
          e.dead = true;
          e.selfDestruct = true;
          scene.remove(e.group);
          enemies.splice(i, 1);
          dropGlow(e);
          disposeGroup(e.group);
          /* без этого волна никогда не закроется: камикадзе уходит,
             не будучи застреленным */
          if (onEnemyKilled) onEnemyKilled(e);
          continue;
        }
        e.fireCooldown = 99;
        continue;
      }

      /* стрельба */
      e.fireCooldown -= dt;
      /* кольцевой залп босса тикает по времени, а не по выстрелам */
      if (e.isBoss && e.radialClock > 0) e.radialClock -= dt;

      if (e.fireCooldown <= 0 && dist < 34) {
        if (e.isBoss) {
          e.fireCooldown = e.fireInterval * (0.85 + Math.random() * 0.3);

          /* чередуем залп и кольцевой обстрел */
          if (e.radialClock <= 0) {
            e.radialClock = 6.5;
            spawnRadial(e.group.position, 12, 9, 13);
            Sound.play('bossRadial');
          } else {
            for (var b = 0; b < 5; b++) {
              spawnProjectile(
                e.group.position,
                { x: playerPos.x, y: 1.4, z: playerPos.z },
                e.damage, 18 + Math.random() * 5, 0.14, 0xff8ad0
              );
            }
            Sound.play('enemyShoot');
          }
        } else if (e.melee) {
          if (dist < 3.4) {
            e.fireCooldown = e.fireInterval;
            if (onPlayerHit) onPlayerHit(e.damage, e);
            Sound.play('hurt');
          } else {
            e.fireCooldown = 0.35;
          }
        } else {
          e.fireCooldown = e.fireInterval * (0.8 + Math.random() * 0.5);
          var from = e.group.position.clone();
          spawnProjectile(from, { x: playerPos.x, y: 1.4, z: playerPos.z }, e.damage, 17 + Math.random() * 4, 0.11);
          Sound.play('enemyShoot');
        }
      }
    }

    /* снаряды */
    for (i = projectiles.length - 1; i >= 0; i--) {
      var p = projectiles[i];
      p.life -= dt;
      p.mesh.position.x += p.dir.x * p.speed * dt;
      p.mesh.position.y += p.dir.y * p.speed * dt;
      p.mesh.position.z += p.dir.z * p.speed * dt;

      var hitPlayer = false;
      var ph = playerHeightFn ? playerHeightFn() : 1.4;
      var ddx = p.mesh.position.x - playerPos.x;
      var ddz = p.mesh.position.z - playerPos.z;
      var ddy = p.mesh.position.y - ph;
      if (ddx * ddx + ddz * ddz < 0.62 && Math.abs(ddy) < 1.4) hitPlayer = true;

      if (hitPlayer) {
        if (onPlayerHit) onPlayerHit(p.damage, null);
        Sound.play('hurt');
        spawnBurst(p.mesh.position, 0xff4a6a, 6, 5, 0.07);
        scene.remove(p.mesh);
        disposeGroup(p.mesh);
        projectiles.splice(i, 1);
        continue;
      }

      /*
       * blockedAt вместо blocked: снаряд должен гаснуть о препятствие только
       * тогда, когда реально в него врезается по высоте. Раньше выстрел,
       * летящий выше ящика, исчезал в воздухе.
       */
      if (p.life <= 0 ||
          World.blockedAt(p.mesh.position.x, p.mesh.position.y, p.mesh.position.z, 0.1) ||
          p.mesh.position.y < 0.1) {
        spawnBurst(p.mesh.position, 0xff4a6a, 4, 3, 0.06);
        scene.remove(p.mesh);
        disposeGroup(p.mesh);
        projectiles.splice(i, 1);
      }
    }

    /* пикапы */
    for (i = pickups.length - 1; i >= 0; i--) {
      var pk = pickups[i];
      pk.box.rotation.y += dt * 1.6;
      pk.box.rotation.x += dt * 0.7;
      pk.ring.rotation.z += dt * 2;
      pk.life -= dt;
      pk.group.position.y = 1.0 + Math.sin(t * 2.4 + pk.pos.x) * 0.14;

      if (pk.life <= 0) {
        scene.remove(pk.group);
        disposeGroup(pk.group);
        pickups.splice(i, 1);
      }
    }

    /* эффекты */
    updateEffects(dt);
  }

  /**
   * Обновление только эффектов. Нужно на экране смерти: враги должны замереть,
   * а вспышки/трассеры — догореть, иначе игра выглядит «зависшей» картинкой.
   */
  function updateEffects(dt) {
    for (var i = effects.length - 1; i >= 0; i--) {
      var f = effects[i];
      f.life -= dt;
      if (f.tracer) {
        f.mesh.material.opacity = Math.max(0, f.life / f.maxLife) * 0.9;
      } else if (f.blast) {
        var k = 1 - Math.max(0, f.life / f.maxLife);
        f.mesh.scale.setScalar(0.4 + k * f.radius * 0.55);
        f.mesh.material.opacity = Math.max(0, 0.55 * (1 - k));
      } else if (f.impact) {
        f.mesh.scale.multiplyScalar(1 + dt * 12);
        f.mesh.material.opacity = Math.max(0, f.life / f.maxLife);
      } else {
        f.mesh.position.x += f.vx * dt;
        f.mesh.position.y += f.vy * dt;
        f.mesh.position.z += f.vz * dt;
        f.vy -= 11 * dt;
        f.mesh.rotation.x += f.spin * dt;
        f.mesh.rotation.z += f.spin * dt * 0.7;
        f.mesh.material.opacity = Math.max(0, f.life / f.maxLife);
      }
      if (f.life <= 0) {
        scene.remove(f.mesh);
        /* геометрию трассера возвращаем в пул, остальное освобождаем */
        if (f.tracer) releaseTracerGeometry(f.mesh.geometry);
        else if (f.mesh.geometry && !f.sharedGeometry && !f.mesh.geometry.__shared) {
          f.mesh.geometry.dispose();
        }
        if (f.impactMat) {
          /* материал отметки попадания возвращается в пул, а не уничтожается */
          releaseImpactMaterial(f.mesh.material);
        } else if (f.mesh.material && !f.mesh.material.__shared) {
          f.mesh.material.dispose();
        }
        effects.splice(i, 1);
      }
    }
  }

  /* попадание по врагу — возвращает { killed, dmg } */  function damageEnemy(e, dmg, hitPoint) {
    if (e.dead) return { killed: false, dmg: 0 };
    e.hp -= dmg;
    e.hitFlash = 0.06;
    spawnImpact(hitPoint);
    spawnBurst(hitPoint, 0xffa0d0, 4, 4, 0.06);

    if (e.hp <= 0) {
      e.dead = true;
      spawnBurst(e.group.position, e.isBoss ? 0xb14aff : 0xff2ea6, e.isBoss ? 60 : 16, e.isBoss ? 14 : 7, e.isBoss ? 0.2 : 0.11);
      if (e.isBoss) spawnExplosion(e.group.position, 0xb14aff, 8);
      scene.remove(e.group);
      var idx = enemies.indexOf(e);
      if (idx >= 0) enemies.splice(idx, 1);
      dropGlow(e);
      disposeGroup(e.group);
      if (onEnemyKilled) onEnemyKilled(e);
      return { killed: true, dmg: dmg };
    }
    return { killed: false, dmg: dmg };
  }

  /**
   * Тихо убирает врагов в радиусе вокруг точки, БЕЗ начисления очков, комбо и
   * дропа — используется возрождением за рекламу, чтобы расчистить площадку,
   * не подарив игроку бесплатных очков. Возвращает число убранных врагов.
   */
  function clearNearby(center, radiusSq, opts) {
    var skipBoss = !!(opts && opts.skipBoss);
    var removed = 0;
    for (var i = enemies.length - 1; i >= 0; i--) {
      var e = enemies[i];
      if (skipBoss && e.isBoss) continue;
      var dx = e.pos.x - center.x;
      var dz = e.pos.z - center.z;
      if (dx * dx + dz * dz > radiusSq) continue;
      e.dead = true;
      scene.remove(e.group);
      enemies.splice(i, 1);
      dropGlow(e);
      disposeGroup(e.group);
      removed++;
    }
    return removed;
  }

  function collectPickup(p) {
    if (p.taken) return null;
    p.taken = true;
    scene.remove(p.group);
    disposeGroup(p.group);
    var idx = pickups.indexOf(p);
    if (idx >= 0) pickups.splice(idx, 1);
    return p.kind;
  }

  function getBoss() {
    for (var i = 0; i < enemies.length; i++) {
      if (enemies[i].isBoss && !enemies[i].dead) return enemies[i];
    }
    return null;
  }

  function clear() {
    var i;
    for (i = 0; i < enemies.length; i++) {
      scene.remove(enemies[i].group);
      disposeGroup(enemies[i].group);
      enemies[i].spark = null;
    }
    enfGlow.length = 0;
    resetLightPool();
    for (i = 0; i < projectiles.length; i++) {
      scene.remove(projectiles[i].mesh);
      disposeGroup(projectiles[i].mesh);
    }
    for (i = 0; i < pickups.length; i++) {
      scene.remove(pickups[i].group);
      disposeGroup(pickups[i].group);
    }
    for (i = 0; i < effects.length; i++) {
      scene.remove(effects[i].mesh);
      if (effects[i].mesh.geometry) effects[i].mesh.geometry.dispose();
      if (effects[i].mesh.material) effects[i].mesh.material.dispose();
    }
    enemies.length = 0;
    projectiles.length = 0;
    pickups.length = 0;
    effects.length = 0;
  }

  return {
    setThree: setThree,
    setScene: setScene,
    setCallbacks: setCallbacks,
    spawnEnemy: spawnEnemy,
    spawnProjectile: spawnProjectile,
    spawnRadial: spawnRadial,
    spawnPickup: spawnPickup,
    spawnBurst: spawnBurst,
    spawnExplosion: spawnExplosion,
    spawnTracer: spawnTracer,
    spawnImpact: spawnImpact,
    damageEnemy: damageEnemy,
    clearNearby: clearNearby,
    collectPickup: collectPickup,
    clearPickups: clearPickups,
    getBoss: getBoss,
    update: update,
    updateEffects: updateEffects,
    clear: clear,
    get enemies() { return enemies; },
    get pickups() { return pickups; },
    get projectiles() { return projectiles; },
    get effects() { return effects; }
  };
})();
