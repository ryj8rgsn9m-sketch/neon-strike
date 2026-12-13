/* NEON STRIKE — арена, освещение, материалы, коллизии */
var World = (function () {
  'use strict';

  var THREE = null;
  var scene = null;
  var colliders = [];       /* { x, z, hw, hh } — стены и блоки в плоскости XZ */
  var bounds = { minX: -34, maxX: 34, minZ: -34, maxZ: 34 };
  var lights = [];
  var flickerLights = [];
  var textureCache = {};
  var skyGroup = null;
  var skyStars = null;
  var skyDome = null;

  function setThree(T) { THREE = T; }

  /* ─────────── процедурные текстуры ─────────── */
  function makeGridTexture(size, color, lineColor, cells) {
    var key = 'grid' + size + color + lineColor + cells;
    if (textureCache[key]) return textureCache[key];
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');

    g.fillStyle = color;
    g.fillRect(0, 0, size, size);

    /* шум */
    var img = g.getImageData(0, 0, size, size);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var n = (Math.random() - 0.5) * 16;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    g.putImageData(img, 0, 0);

    var step = size / cells;
    g.strokeStyle = lineColor;
    g.lineWidth = Math.max(1, size / 256);
    for (var x = 0; x <= cells; x++) {
      g.beginPath();
      g.moveTo(x * step, 0);
      g.lineTo(x * step, size);
      g.stroke();
      g.beginPath();
      g.moveTo(0, x * step);
      g.lineTo(size, x * step);
      g.stroke();
    }

    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    textureCache[key] = tex;
    return tex;
  }

  function makePanelTexture(base, accent) {
    var key = 'panel' + base + accent;
    if (textureCache[key]) return textureCache[key];
    var size = 256;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');

    g.fillStyle = base;
    g.fillRect(0, 0, size, size);

    /* вертикальные полосы */
    for (var x = 0; x < size; x += 32) {
      g.fillStyle = (x / 32) % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.10)';
      g.fillRect(x, 0, 16, size);
    }

    /* заклёпки */
    g.fillStyle = 'rgba(0,0,0,0.35)';
    for (var i = 8; i < size; i += 64) {
      for (var j = 8; j < size; j += 64) {
        g.beginPath();
        g.arc(i, j, 2.5, 0, Math.PI * 2);
        g.fill();
      }
    }

    /* неоновая кромка */
    g.strokeStyle = accent;
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, size - 3, size - 3);

    /* вентиляционные прорези */
    g.fillStyle = 'rgba(0,0,0,0.4)';
    for (var k = 0; k < 6; k++) g.fillRect(20 + k * 8, size - 70, 5, 46);

    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    textureCache[key] = tex;
    return tex;
  }

  /* ─────────── сцена ─────────── */
  function build(sceneRef) {
    scene = sceneRef;
    colliders.length = 0;
    lights.length = 0;
    flickerLights.length = 0;

    scene.background = new THREE.Color(0x05060c);
    scene.fog = new THREE.Fog(0x0a1020, 32, 90);

    buildSky();

    /* пол */
    var floorTex = makeGridTexture(512, '#0b1020', 'rgba(60,200,255,0.22)', 8);
    floorTex.repeat.set(18, 18);
    var floorMat = new THREE.MeshStandardMaterial({
      map: floorTex, color: 0xbcccee, roughness: 0.62, metalness: 0.4
    });
    var floor = new THREE.Mesh(new THREE.PlaneGeometry(bounds.maxX * 2, bounds.maxZ * 2), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    /* светящиеся полосы на полу */
    var stripeMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff, transparent: true, opacity: 0.55 });
    for (var s = -2; s <= 2; s++) {
      var stripe = new THREE.Mesh(new THREE.PlaneGeometry(bounds.maxX * 2, 0.16), stripeMat);
      stripe.rotation.x = -Math.PI / 2;
      stripe.position.set(0, 0.012, s * 13);
      scene.add(stripe);
    }
    var stripeMat2 = new THREE.MeshBasicMaterial({ color: 0xff2ea6, transparent: true, opacity: 0.4 });
    for (var s2 = -2; s2 <= 2; s2++) {
      var st2 = new THREE.Mesh(new THREE.PlaneGeometry(0.16, bounds.maxZ * 2), stripeMat2);
      st2.rotation.x = -Math.PI / 2;
      st2.position.set(s2 * 13, 0.012, 0);
      scene.add(st2);
    }

    /* стены по периметру */
    var wallTex = makePanelTexture('#101626', 'rgba(34,230,255,0.55)');
    wallTex.repeat.set(6, 1);
    var wallMat = new THREE.MeshStandardMaterial({ map: wallTex, color: 0xc8d8f0, roughness: 0.62, metalness: 0.55 });

    var wallH = 9;
    var wallD = 1;
    var spanX = bounds.maxX * 2 + wallD * 2;

    addWall(0, -bounds.maxZ - wallD / 2, spanX, wallD, wallH, wallMat);
    addWall(0, bounds.maxZ + wallD / 2, spanX, wallD, wallH, wallMat);
    addWall(-bounds.maxX - wallD / 2, 0, wallD, spanX, wallH, wallMat);
    addWall(bounds.maxX + wallD / 2, 0, wallD, spanX, wallH, wallMat);

    /* неоновая кромка сверху стен */
    var trimMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff });
    for (var t = 0; t < 4; t++) {
      var trim;
      if (t < 2) trim = new THREE.Mesh(new THREE.BoxGeometry(spanX, 0.14, 0.14), trimMat);
      else trim = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, spanX), trimMat);
      trim.position.y = wallH;
      if (t === 0) trim.position.z = -bounds.maxZ;
      else if (t === 1) trim.position.z = bounds.maxZ;
      else if (t === 2) trim.position.x = -bounds.maxX;
      else trim.position.x = bounds.maxX;
      scene.add(trim);
    }

    /* укрытия внутри арены */
    buildCover(wallMat);

    /* освещение */
    var hemi = new THREE.HemisphereLight(0x7aa0d4, 0x141a28, 1.05);
    scene.add(hemi);

    var key = new THREE.DirectionalLight(0xbfe4ff, 1.25);
    key.position.set(18, 34, 12);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 90;
    key.shadow.camera.left = -40;
    key.shadow.camera.right = 40;
    key.shadow.camera.top = 40;
    key.shadow.camera.bottom = -40;
    key.shadow.bias = -0.0012;
    scene.add(key);
    lights.push(key);

    /* цветные акценты по углам — пульсируют */
    var accentColors = [0x22e6ff, 0xff2ea6, 0xb6ff3d, 0x22e6ff];
    var corners = [[-24, -24], [24, -24], [24, 24], [-24, 24]];
    for (var ci = 0; ci < corners.length; ci++) {
      var pl = new THREE.PointLight(accentColors[ci], 46, 40, 2);
      pl.position.set(corners[ci][0], 6.5, corners[ci][1]);
      scene.add(pl);
      flickerLights.push({ light: pl, base: 46, phase: ci * 1.7, speed: 0.8 + ci * 0.13 });

      var bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 10, 10),
        new THREE.MeshBasicMaterial({ color: accentColors[ci] })
      );
      bulb.position.copy(pl.position);
      scene.add(bulb);
    }

    /* туманные плиты-декор над ареной */
    var ceilMat = new THREE.MeshStandardMaterial({ color: 0x0a0e1a, roughness: 0.9, metalness: 0.2 });
    for (var cx = -3; cx <= 3; cx++) {
      for (var cz = -3; cz <= 3; cz++) {
        if (Math.random() > 0.35) continue;
        var plate = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.4, 7.5), ceilMat);
        plate.position.set(cx * 9.5, 12 + Math.random() * 2, cz * 9.5);
        scene.add(plate);
      }
    }

    return scene;
  }

  /* ─────────── небо: градиентный купол, звёзды, луна ─────────── */
  function buildSky() {
    skyGroup = new THREE.Group();
    skyGroup.name = 'sky';
    scene.add(skyGroup);

    /* купол с градиентом — большая сфера изнутри */
    var size = 512;
    var c = document.createElement('canvas');
    c.width = 32;
    c.height = size;
    var g = c.getContext('2d');
    var grd = g.createLinearGradient(0, 0, 0, size);
    grd.addColorStop(0.00, '#02030a');
    grd.addColorStop(0.28, '#071026');
    grd.addColorStop(0.52, '#151238');
    grd.addColorStop(0.70, '#2d1444');
    grd.addColorStop(0.84, '#4a1a4e');
    grd.addColorStop(1.00, '#160a20');
    g.fillStyle = grd;
    g.fillRect(0, 0, 32, size);

    var skyTex = new THREE.CanvasTexture(c);
    skyTex.colorSpace = THREE.SRGBColorSpace;

    var domeMat = new THREE.MeshBasicMaterial({
      map: skyTex,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false
    });
    skyDome = new THREE.Mesh(new THREE.SphereGeometry(220, 32, 24), domeMat);
    skyDome.renderOrder = -10;
    skyGroup.add(skyDome);

    /* луна */
    var moonTex = makeMoonTexture();
    var moon = new THREE.Mesh(
      new THREE.PlaneGeometry(26, 26),
      new THREE.MeshBasicMaterial({ map: moonTex, transparent: true, fog: false, depthWrite: false })
    );
    moon.position.set(-70, 95, -150);
    moon.rotation.z = 0.2;
    moon.renderOrder = -9;
    skyGroup.add(moon);

    /* свечение вокруг луны */
    var halo = new THREE.Mesh(
      new THREE.PlaneGeometry(70, 70),
      new THREE.MeshBasicMaterial({ map: makeHaloTexture(), transparent: true, fog: false, depthWrite: false, opacity: 0.55 })
    );
    halo.position.copy(moon.position);
    halo.position.z -= 1;
    halo.renderOrder = -9;
    skyGroup.add(halo);

    /* звёзды */
    var starCount = 700;
    var positions = new Float32Array(starCount * 3);
    var colors = new Float32Array(starCount * 3);
    var radius = 190;
    for (var i = 0; i < starCount; i++) {
      /* полусфера сверху */
      var theta = Math.random() * Math.PI * 2;
      var phi = Math.acos(Math.random() * 0.92);
      var x = radius * Math.sin(phi) * Math.cos(theta);
      var y = radius * Math.cos(phi);
      var z = radius * Math.sin(phi) * Math.sin(theta);
      positions[i * 3] = x;
      positions[i * 3 + 1] = Math.abs(y) * 0.9 + 4;
      positions[i * 3 + 2] = z;

      var tint = Math.random();
      if (tint < 0.6) { colors[i * 3] = 0.75; colors[i * 3 + 1] = 0.88; colors[i * 3 + 2] = 1.0; }
      else if (tint < 0.85) { colors[i * 3] = 1.0; colors[i * 3 + 1] = 0.85; colors[i * 3 + 2] = 0.95; }
      else { colors[i * 3] = 0.9; colors[i * 3 + 1] = 1.0; colors[i * 3 + 2] = 0.8; }
    }
    var starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    skyStars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      size: 1.5,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      fog: false,
      depthWrite: false
    }));
    skyStars.renderOrder = -9;
    skyGroup.add(skyStars);

    /* силуэт города по периметру */
    buildCitySkyline();
  }

  /* текстура луны: диск с кратерами */
  function makeMoonTexture() {
    if (textureCache.moon) return textureCache.moon;
    var s = 256;
    var c = document.createElement('canvas');
    c.width = c.height = s;
    var g = c.getContext('2d');

    var grd = g.createRadialGradient(s * 0.38, s * 0.34, s * 0.05, s * 0.5, s * 0.5, s * 0.48);
    grd.addColorStop(0, '#ffffff');
    grd.addColorStop(0.6, '#dfe8f5');
    grd.addColorStop(1, '#a8b8d0');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.46, 0, Math.PI * 2);
    g.fill();

    g.globalCompositeOperation = 'source-atop';
    for (var i = 0; i < 16; i++) {
      var a = Math.random() * Math.PI * 2;
      var r = Math.random() * s * 0.34;
      var cx = s / 2 + Math.cos(a) * r;
      var cy = s / 2 + Math.sin(a) * r;
      var cr = s * (0.02 + Math.random() * 0.055);
      g.fillStyle = 'rgba(140,160,190,' + (0.25 + Math.random() * 0.4).toFixed(2) + ')';
      g.beginPath();
      g.arc(cx, cy, cr, 0, Math.PI * 2);
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';

    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    textureCache.moon = tex;
    return tex;
  }

  function makeHaloTexture() {
    if (textureCache.halo) return textureCache.halo;
    var s = 256;
    var c = document.createElement('canvas');
    c.width = c.height = s;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(s / 2, s / 2, s * 0.08, s / 2, s / 2, s * 0.5);
    grd.addColorStop(0, 'rgba(180,210,255,0.55)');
    grd.addColorStop(0.4, 'rgba(140,170,255,0.18)');
    grd.addColorStop(1, 'rgba(120,150,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    textureCache.halo = tex;
    return tex;
  }

  /* силуэт ночного города за стенами арены */
  function buildCitySkyline() {
    var size = 1024;
    var c = document.createElement('canvas');
    c.width = size * 2;
    c.height = size;
    var g = c.getContext('2d');

    g.clearRect(0, 0, c.width, c.height);

    var rnd = (function (seed) {
      var st = seed >>> 0;
      return function () { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
    })(90210);

    /* два слоя: дальний холодный и ближний с неоном */
    function layer(baseY, minH, maxH, bodyColor, glowColor, windowChance, neonChance) {
      var x = 0;
      while (x < c.width) {
        var w = 26 + rnd() * 70;
        var h = minH + rnd() * (maxH - minH);
        var y = baseY - h;

        g.fillStyle = bodyColor;
        g.fillRect(x, y, w, h + 40);

        /* неоновая кромка крыши */
        if (rnd() < neonChance) {
          g.fillStyle = glowColor;
          g.fillRect(x, y, w, 3);
          /* антенна */
          if (rnd() < 0.35) {
            var ax = x + w * (0.3 + rnd() * 0.4);
            g.fillRect(ax, y - 22, 2, 22);
            g.beginPath();
            g.arc(ax + 1, y - 24, 3, 0, Math.PI * 2);
            g.fill();
          }
        }

        /* окна */
        var cols = Math.max(1, Math.floor(w / 13));
        var rows = Math.max(1, Math.floor(h / 20));
        for (var r = 0; r < rows; r++) {
          for (var cc = 0; cc < cols; cc++) {
            if (rnd() > windowChance) continue;
            var wx = x + 5 + cc * 13;
            var wy = y + 12 + r * 20;
            if (wy > baseY - 6) continue;
            var bright = 0.15 + rnd() * 0.55;
            g.fillStyle = rnd() > 0.55
              ? 'rgba(120,220,255,' + bright.toFixed(2) + ')'
              : 'rgba(255,' + Math.round(150 + rnd() * 90) + ',220,' + (bright * 0.8).toFixed(2) + ')';
            g.fillRect(wx, wy, 5, 7);
          }
        }
        x += w + 3 + rnd() * 12;
      }
    }

    layer(c.height * 0.78, 70, 190, 'rgba(10,14,32,0.95)', 'rgba(90,140,220,0.55)', 0.16, 0.25);

    var texFar = new THREE.CanvasTexture(c);
    texFar.colorSpace = THREE.SRGBColorSpace;
    texFar.wrapS = THREE.RepeatWrapping;

    /* ближний слой рисуем в отдельный canvas */
    var c2 = document.createElement('canvas');
    c2.width = size * 2;
    c2.height = size;
    var g2 = c2.getContext('2d');
    var rnd2 = (function (seed) {
      var st = seed >>> 0;
      return function () { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };
    })(4242);
    var saveRnd = rnd;
    /* временно подменяем генератор для второго слоя */
    (function () {
      var x = 0;
      while (x < c2.width) {
        var w = 34 + rnd2() * 90;
        var h = 40 + rnd2() * 130;
        var y = c2.height * 0.86 - h;
        g2.fillStyle = 'rgba(6,9,20,0.98)';
        g2.fillRect(x, y, w, h + 40);

        /* неоновая полоса */
        if (rnd2() < 0.45) {
          g2.fillStyle = rnd2() > 0.5 ? 'rgba(34,230,255,0.7)' : 'rgba(255,46,166,0.65)';
          g2.fillRect(x, y, w, 4);
        }
        var cols = Math.max(1, Math.floor(w / 15));
        var rows = Math.max(1, Math.floor(h / 24));
        for (var r = 0; r < rows; r++) {
          for (var cc = 0; cc < cols; cc++) {
            if (rnd2() > 0.22) continue;
            var wx = x + 6 + cc * 15;
            var wy = y + 14 + r * 24;
            if (wy > c2.height * 0.86 - 8) continue;
            g2.fillStyle = rnd2() > 0.5
              ? 'rgba(120,225,255,' + (0.25 + rnd2() * 0.5).toFixed(2) + ')'
              : 'rgba(255,120,200,' + (0.2 + rnd2() * 0.45).toFixed(2) + ')';
            g2.fillRect(wx, wy, 6, 8);
          }
        }
        x += w + 4 + rnd2() * 16;
      }
    })();
    rnd = saveRnd;

    var texNear = new THREE.CanvasTexture(c2);
    texNear.colorSpace = THREE.SRGBColorSpace;
    texNear.wrapS = THREE.RepeatWrapping;

    /* два кольца силуэтов — как панорама вокруг арены */
    var ringGeo = new THREE.CylinderGeometry(115, 115, 46, 64, 1, true);
    var farMat = new THREE.MeshBasicMaterial({
      map: texFar, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false, opacity: 0.92
    });
    texFar.repeat.set(3, 1);
    var farRing = new THREE.Mesh(ringGeo, farMat);
    farRing.position.y = 12;
    farRing.renderOrder = -8;
    skyGroup.add(farRing);

    var nearGeo = new THREE.CylinderGeometry(88, 88, 34, 64, 1, true);
    var nearMat = new THREE.MeshBasicMaterial({
      map: texNear, transparent: true, side: THREE.BackSide, fog: false, depthWrite: false, opacity: 0.98
    });
    texNear.repeat.set(4, 1);
    var nearRing = new THREE.Mesh(nearGeo, nearMat);
    nearRing.position.y = 6;
    nearRing.renderOrder = -7;
    skyGroup.add(nearRing);
  }

  function addWall(x, z, w, d, h, mat) {
    var mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, h / 2, z);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    scene.add(mesh);
    colliders.push({ x: x, z: z, hw: w / 2, hd: d / 2, h: h });
    return mesh;
  }

  function buildCover(wallMat) {
    var coverMat = makePanelTexture('#151a2c', 'rgba(255,46,166,0.5)');
    var mat = new THREE.MeshStandardMaterial({ map: coverMat, color: 0xbed0ea, roughness: 0.6, metalness: 0.6 });

    /* раскладка симметричная, чтобы арена была честной */
    var layout = [
      /* x, z, w, d, h */
      [-14, -14, 6, 2.4, 2.6],
      [14, -14, 2.4, 6, 2.6],
      [-14, 14, 2.4, 6, 2.6],
      [14, 14, 6, 2.4, 2.6],
      [0, -20, 10, 2.4, 3.2],
      [0, 20, 10, 2.4, 3.2],
      [-20, 0, 2.4, 10, 3.2],
      [20, 0, 2.4, 10, 3.2],
      [-7, 7, 3.4, 3.4, 1.7],
      [7, -7, 3.4, 3.4, 1.7],
      [-7, -7, 3.4, 3.4, 1.7],
      [7, 7, 3.4, 3.4, 1.7]
    ];

    for (var i = 0; i < layout.length; i++) {
      var L = layout[i];
      var mesh = new THREE.Mesh(new THREE.BoxGeometry(L[2], L[4], L[3]), mat);
      mesh.position.set(L[0], L[4] / 2, L[1]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      colliders.push({ x: L[0], z: L[1], hw: L[2] / 2, hd: L[3] / 2, h: L[4] });

      /* неоновая полоска на укрытии */
      var edge = new THREE.Mesh(
        new THREE.BoxGeometry(L[2] + 0.04, 0.06, L[3] + 0.04),
        new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xff2ea6 : 0x22e6ff })
      );
      edge.position.set(L[0], L[4], L[1]);
      scene.add(edge);
    }
  }

  function update(t, dt) {
    for (var i = 0; i < flickerLights.length; i++) {
      var f = flickerLights[i];
      var pulse = 0.72 + 0.28 * Math.sin(t * f.speed + f.phase);
      var flick = Math.random() < 0.02 ? 0.4 : 1;
      f.light.intensity = f.base * pulse * flick;
    }

    /* звёзды медленно проворачиваются + мерцают */
    if (skyStars) {
      skyStars.rotation.y = t * 0.006;
      skyStars.material.opacity = 0.78 + 0.18 * Math.sin(t * 0.7);
    }
  }

  /* ─────────── коллизии ─────────── */
  /**
   * Выталкивание игрока из препятствий. pos.y — высота ног: если игрок в
   * прыжке поднялся выше препятствия, оно его не держит (низкие ящики 1.7 м
   * можно перепрыгнуть, камера в прыжке поднимается выше).
   */
  function resolveCollision(pos, radius) {
    var hit = false;
    var feet = pos.y || 0;
    for (var i = 0; i < colliders.length; i++) {
      var c = colliders[i];
      if (feet > (c.h || 0)) continue;      /* уже выше препятствия */
      var minX = c.x - c.hw - radius;
      var maxX = c.x + c.hw + radius;
      var minZ = c.z - c.hd - radius;
      var maxZ = c.z + c.hd + radius;

      if (pos.x > minX && pos.x < maxX && pos.z > minZ && pos.z < maxZ) {
        /* выталкиваем по наименьшему проникновению */
        var dl = pos.x - minX;
        var dr = maxX - pos.x;
        var dt = pos.z - minZ;
        var db = maxZ - pos.z;
        var m = Math.min(dl, dr, dt, db);
        if (m === dl) pos.x = minX;
        else if (m === dr) pos.x = maxX;
        else if (m === dt) pos.z = minZ;
        else pos.z = maxZ;
        hit = true;
      }
    }

    /* границы арены */
    var lim = bounds.maxX - radius - 0.6;
    if (pos.x < -lim) { pos.x = -lim; hit = true; }
    if (pos.x > lim) { pos.x = lim; hit = true; }
    var limZ = bounds.maxZ - radius - 0.6;
    if (pos.z < -limZ) { pos.z = -limZ; hit = true; }
    if (pos.z > limZ) { pos.z = limZ; hit = true; }

    return hit;
  }

  function blocked(x, z, radius) {
    for (var i = 0; i < colliders.length; i++) {
      var c = colliders[i];
      if (x > c.x - c.hw - radius && x < c.x + c.hw + radius &&
          z > c.z - c.hd - radius && z < c.z + c.hd + radius) return true;
    }
    return false;
  }

  /**
   * То же, что blocked, но с учётом ВЫСОТЫ: нужно снарядам. Раньше снаряд,
   * летящий в 5 метрах над ящиком высотой 1.7 м, гасился о его footprint —
   * выстрелы дронов пропадали в воздухе, а укрытия не работали по высоте.
   */
  function blockedAt(x, y, z, radius) {
    for (var i = 0; i < colliders.length; i++) {
      var c = colliders[i];
      if (y > (c.h || 0)) continue;               /* пролетаем выше препятствия */
      if (x > c.x - c.hw - radius && x < c.x + c.hw + radius &&
          z > c.z - c.hd - radius && z < c.z + c.hd + radius) return true;
    }
    return false;
  }

  function randomFreeSpot(radius, minDistFrom, minDist) {
    for (var attempt = 0; attempt < 60; attempt++) {
      var x = (Math.random() * 2 - 1) * (bounds.maxX - 4);
      var z = (Math.random() * 2 - 1) * (bounds.maxZ - 4);
      if (blocked(x, z, radius + 0.8)) continue;
      if (minDistFrom) {
        var dx = x - minDistFrom.x;
        var dz = z - minDistFrom.z;
        if (Math.sqrt(dx * dx + dz * dz) < (minDist || 12)) continue;
      }
      return { x: x, z: z };
    }
    return { x: 0, z: -bounds.maxZ + 6 };
  }

  return {
    setThree: setThree,
    build: build,
    update: update,
    resolveCollision: resolveCollision,
    blocked: blocked,
    blockedAt: blockedAt,
    randomFreeSpot: randomFreeSpot,
    get colliders() { return colliders; },
    get bounds() { return bounds; }
  };
})();
