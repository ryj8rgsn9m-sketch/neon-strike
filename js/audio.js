/* NEON STRIKE — синтезированный звук через Web Audio (без внешних файлов) */
var Sound = (function () {
  'use strict';

  var ctx = null;
  var master = null;
  var sfxGain = null;
  var musicGain = null;
  var muted = false;
  var musicOn = false;
  var schedulerId = null;
  var nextNoteTime = 0;
  var step = 0;
  var intensity = 0; /* 0..1 — насколько «злая» музыка */

  function AC() { return window.AudioContext || window.webkitAudioContext || null; }

  function ensure() {
    if (muted) return null;
    if (!ctx) {
      var C = AC();
      if (!C) return null;
      try { ctx = new C(); } catch (e) { return null; }
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
      sfxGain = ctx.createGain();
      sfxGain.gain.value = 0.6;
      sfxGain.connect(master);
      musicGain = ctx.createGain();
      musicGain.gain.value = 0.0;
      musicGain.connect(master);
    }
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
    return ctx;
  }

  function env(g, t0, attack, hold, release, peak) {
    g.cancelScheduledValues(t0);
    g.setValueAtTime(0.0001, t0);
    g.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
    g.setValueAtTime(Math.max(0.0002, peak), t0 + attack + hold);
    g.exponentialRampToValueAtTime(0.0001, t0 + attack + hold + release);
  }

  function tone(opts) {
    var c = ensure();
    if (!c) return;
    var t0 = c.currentTime + (opts.delay || 0);
    var dur = opts.dur || 0.12;
    var osc = c.createOscillator();
    var g = c.createGain();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), t0 + dur);
    env(g, t0, opts.attack || 0.003, dur * 0.2, dur * 0.75, opts.gain == null ? 0.15 : opts.gain);
    osc.connect(g);
    g.connect(opts.bus === 'music' ? musicGain : sfxGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.06);
  }

  function noise(opts) {
    var c = ensure();
    if (!c) return;
    var dur = opts.dur || 0.15;
    var t0 = c.currentTime + (opts.delay || 0);
    var len = Math.max(1, Math.floor(c.sampleRate * dur));
    var buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) {
      var k = 1 - i / len;
      data[i] = (Math.random() * 2 - 1) * k * k;
    }
    var src = c.createBufferSource();
    src.buffer = buf;
    var filt = c.createBiquadFilter();
    filt.type = opts.filterType || 'lowpass';
    filt.frequency.setValueAtTime(opts.freq || 1200, t0);
    if (opts.freqTo) filt.frequency.exponentialRampToValueAtTime(Math.max(60, opts.freqTo), t0 + dur);
    var g = c.createGain();
    g.gain.setValueAtTime(opts.gain == null ? 0.3 : opts.gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(sfxGain);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  var sfx = {
    shoot: function () {
      noise({ dur: 0.09, freq: 3200, freqTo: 600, gain: 0.16, filterType: 'bandpass' });
      tone({ freq: 220, to: 70, dur: 0.1, type: 'square', gain: 0.1 });
    },
    shootShotgun: function () {
      noise({ dur: 0.2, freq: 2400, freqTo: 220, gain: 0.26, filterType: 'lowpass' });
      tone({ freq: 150, to: 38, dur: 0.22, type: 'sawtooth', gain: 0.16 });
    },
    switch: function () {
      noise({ dur: 0.05, freq: 2600, gain: 0.1, filterType: 'highpass' });
      tone({ freq: 420, to: 620, dur: 0.08, type: 'square', gain: 0.06, delay: 0.03 });
    },
    explode: function () {
      noise({ dur: 0.45, freq: 1400, freqTo: 90, gain: 0.28 });
      tone({ freq: 110, to: 32, dur: 0.5, type: 'sawtooth', gain: 0.18 });
    },
    bossIncoming: function () {
      tone({ freq: 70, to: 140, dur: 1.1, type: 'sawtooth', gain: 0.18 });
      tone({ freq: 140, to: 280, dur: 0.9, type: 'square', gain: 0.1, delay: 0.2 });
      noise({ dur: 0.9, freq: 400, freqTo: 90, gain: 0.18 });
    },
    bossRadial: function () {
      tone({ freq: 300, to: 90, dur: 0.3, type: 'square', gain: 0.12 });
      noise({ dur: 0.3, freq: 900, freqTo: 200, gain: 0.14 });
    },
    bossDown: function () {
      noise({ dur: 1.0, freq: 1600, freqTo: 60, gain: 0.26 });
      tone({ freq: 220, to: 55, dur: 0.9, type: 'sawtooth', gain: 0.2 });
      tone({ freq: 660, to: 1320, dur: 0.5, type: 'triangle', gain: 0.1, delay: 0.15 });
    },
    empty: function () { tone({ freq: 180, dur: 0.05, type: 'square', gain: 0.1 }); },
    reload: function () {
      noise({ dur: 0.05, freq: 2400, gain: 0.12, filterType: 'highpass' });
      tone({ freq: 320, dur: 0.05, type: 'square', gain: 0.07, delay: 0.22 });
      noise({ dur: 0.06, freq: 3000, gain: 0.12, filterType: 'highpass', delay: 0.5 });
    },
    hit: function () {
      tone({ freq: 900, to: 400, dur: 0.05, type: 'triangle', gain: 0.09 });
    },
    kill: function () {
      noise({ dur: 0.3, freq: 1600, freqTo: 120, gain: 0.22 });
      tone({ freq: 150, to: 45, dur: 0.3, type: 'sawtooth', gain: 0.12 });
    },
    hurt: function () {
      noise({ dur: 0.18, freq: 700, freqTo: 150, gain: 0.2 });
      tone({ freq: 130, to: 60, dur: 0.22, type: 'sawtooth', gain: 0.14 });
    },
    enemyShoot: function () {
      tone({ freq: 620, to: 260, dur: 0.12, type: 'sawtooth', gain: 0.07 });
    },
    jump: function () { tone({ freq: 300, to: 520, dur: 0.1, type: 'square', gain: 0.06 }); },
    land: function () { noise({ dur: 0.08, freq: 600, gain: 0.09 }); },
    pickHealth: function () {
      tone({ freq: 620, dur: 0.1, type: 'triangle', gain: 0.13 });
      tone({ freq: 930, dur: 0.12, type: 'triangle', gain: 0.1, delay: 0.07 });
    },
    pickArmor: function () {
      tone({ freq: 520, dur: 0.1, type: 'sine', gain: 0.12 });
      tone({ freq: 780, dur: 0.12, type: 'sine', gain: 0.1, delay: 0.06 });
    },
    pickAmmo: function () {
      noise({ dur: 0.07, freq: 2200, gain: 0.12, filterType: 'highpass' });
      tone({ freq: 440, dur: 0.07, type: 'square', gain: 0.09 });
    },
    waveStart: function () {
      tone({ freq: 110, to: 220, dur: 0.6, type: 'sawtooth', gain: 0.13 });
      tone({ freq: 220, to: 440, dur: 0.5, type: 'triangle', gain: 0.09, delay: 0.1 });
    },
    waveClear: function () {
      var notes = [523, 659, 784, 1046];
      for (var i = 0; i < notes.length; i++) {
        tone({ freq: notes[i], dur: 0.16, type: 'triangle', gain: 0.12, delay: i * 0.1 });
      }
    },
    death: function () {
      tone({ freq: 320, to: 60, dur: 1.1, type: 'sawtooth', gain: 0.16 });
      noise({ dur: 1.0, freq: 900, freqTo: 80, gain: 0.2 });
    },
    click: function () { tone({ freq: 520, dur: 0.05, type: 'triangle', gain: 0.1 }); },
    revive: function () {
      tone({ freq: 300, to: 900, dur: 0.4, type: 'triangle', gain: 0.14 });
    }
  };

  /* ─── фоновый эмбиент: бас-пульс + редкие высокие ноты ─── */
  var bassSeq = [41.2, 41.2, 55, 41.2, 36.7, 36.7, 49, 41.2];
  var arpSeq = [329.6, 440, 493.9, 440, 293.7, 392, 440, 587.3];

  function scheduleNote() {
    if (!ctx || !musicOn) return;
    var lookahead = 0.3;
    var spb = 0.34 - intensity * 0.09;
    while (nextNoteTime < ctx.currentTime + lookahead) {
      var b = bassSeq[step % bassSeq.length];
      playMusicTone(b, nextNoteTime, spb * 1.6, 'sawtooth', 0.05 + intensity * 0.02);
      if (step % 2 === 0) {
        playMusicTone(bassSeq[(step + 2) % bassSeq.length] * 2, nextNoteTime, spb * 0.6, 'square', 0.014);
      }
      if (step % 4 === 1 && intensity > 0.2) {
        var a = arpSeq[step % arpSeq.length];
        playMusicTone(a, nextNoteTime, spb * 0.9, 'triangle', 0.016 + intensity * 0.012);
      }
      nextNoteTime += spb;
      step++;
    }
  }

  function playMusicTone(freq, t0, dur, type, gain) {
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    var filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 1400 + intensity * 1600;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(filt);
    filt.connect(g);
    g.connect(musicGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  function startMusic() {
    if (muted) return;
    var c = ensure();
    if (!c || musicOn) return;
    musicOn = true;
    step = 0;
    nextNoteTime = c.currentTime + 0.1;
    musicGain.gain.cancelScheduledValues(c.currentTime);
    musicGain.gain.setValueAtTime(0.0001, c.currentTime);
    musicGain.gain.linearRampToValueAtTime(0.4, c.currentTime + 1.4);
    if (schedulerId) clearInterval(schedulerId);
    schedulerId = setInterval(scheduleNote, 90);
  }

  function stopMusic() {
    if (!ctx || !musicGain) return;
    musicOn = false;
    if (schedulerId) { clearInterval(schedulerId); schedulerId = null; }
    musicGain.gain.cancelScheduledValues(ctx.currentTime);
    musicGain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
  }

  function setMusicVolume(v) {
    if (!ctx || !musicGain) return;
    musicGain.gain.cancelScheduledValues(ctx.currentTime);
    musicGain.gain.linearRampToValueAtTime(Math.max(0.0001, v), ctx.currentTime + 0.4);
  }

  function setIntensity(v) {
    intensity = Math.max(0, Math.min(1, v));
  }

  function setMuted(v) {
    muted = !!v;
    if (muted) {
      if (ctx && master) {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
      }
      stopMusic();
    } else {
      var c = ensure();
      if (c && master) {
        master.gain.cancelScheduledValues(c.currentTime);
        master.gain.linearRampToValueAtTime(0.9, c.currentTime + 0.2);
      }
    }
    return muted;
  }

  function unlock() { ensure(); startMusic(); }

  function play(name) {
    if (muted) return;
    var fn = sfx[name];
    if (!fn) return;
    try { fn(); } catch (e) {}
  }

  return {
    play: play,
    unlock: unlock,
    startMusic: startMusic,
    stopMusic: stopMusic,
    setMusicVolume: setMusicVolume,
    setIntensity: setIntensity,
    setMuted: setMuted,
    get muted() { return muted; }
  };
})();
