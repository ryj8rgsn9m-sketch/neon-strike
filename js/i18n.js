/* NEON STRIKE — локализация RU / EN */
var I18N = (function () {
  'use strict';

  var dict = {
    ru: {
      loading: 'Загрузка…',
      tagline: 'Держи арену. Отбивай волны машин. Не сдавайся.',
      play: 'В БОЙ',
      leaders: 'Рейтинг',
      howto: 'Управление',
      sound: 'Звук',
      ctrlHint: 'WASD — движение · мышь — обзор · ЛКМ — огонь · R — перезарядка · Space — прыжок',
      wave: 'Волна',
      enemies: 'Врагов',
      score: 'Счёт',
      hp: 'HP',
      armor: 'Броня',
      pause: 'Пауза',
      paused: 'ПАУЗА',
      resume: 'Продолжить',
      restart: 'Заново',
      toMenu: 'В меню',
      youFell: 'АРЕНА ПОТЕРЯНА',
      newRecord: 'НОВЫЙ РЕКОРД!',
      kills: 'Убито',
      accuracy: 'Точность',
      revive: 'Возродиться за рекламу',
      again: 'ЕЩЁ РАЗ',
      close: 'Закрыть',
      reload: 'ПЕРЕЗАРЯДКА',
      fire: 'Огонь',
      bestWave: 'Лучшая волна',
      bestScore: 'Рекорд',
      howMove: 'движение по арене, мышь — обзор',
      howShoot: 'стрельба, R — перезарядка, Space — прыжок',
      howSprint: 'ускорение',
      touch: 'Телефон',
      howTouch: 'левый стик — движение, свайп справа — обзор, кнопка справа — огонь',
      goal: 'Цель',
      howGoal: 'пережить как можно больше волн. Между волнами подбирай аптечки и патроны.',
      lmb: 'ЛКМ',
      /* runtime */
      waveIncoming: 'ВОЛНА',
      waveCleared: 'ВОЛНА ЗАЧИЩЕНА',
      prepare: 'Приготовься',
      enemiesLeft: 'Осталось',
      clickToPlay: 'Нажми, чтобы играть',
      locked: 'Кликни по экрану — мышь захвачена',
      reloading: 'Перезарядка…',
      noAmmo: 'Нет патронов',
      killed: 'Уничтожен',
      killedArmored: 'Броня пробита',
      leaderEmpty: 'Рейтинг пока пуст. Сыграй — и ты окажешься первым!',
      leaderLocal: 'Офлайн-режим: рейтинг доступен только на Яндекс Играх.',
      leaderError: 'Не удалось загрузить рейтинг. Попробуй позже.',
      leaderYou: 'Ты',
      leaderNote: 'Чтобы попасть в рейтинг, войди в аккаунт Яндекса.',
      advFail: 'Реклама недоступна',
      revived: 'Подъём!',
      soundOn: 'Звук включён',
      soundOff: 'Звук выключен',
      pickHealth: 'Аптечка +25',
      pickArmor: 'Броня +25',
      pickAmmo: 'Патроны +30',
      combo: 'Комбо',
      bossIncoming: 'ТИТАН',
      bossDown: 'ТИТАН УНИЧТОЖЕН',
      swap: 'Смена оружия',
      howSwap: 'смена оружия: винтовка PULSE и дробовик BREACHER',
      weaponSwitch: 'Оружие',
      waveBonus: 'Бонус за волну',
      gameOver: 'Игра окончена',
      noWebgl: 'Не удалось запустить 3D. Обнови страницу или включи аппаратное ускорение в браузере.'
    },
    en: {
      loading: 'Loading…',
      tagline: 'Hold the arena. Beat back waves of machines. Do not give up.',
      play: 'DEPLOY',
      leaders: 'Leaderboard',
      howto: 'Controls',
      sound: 'Sound',
      ctrlHint: 'WASD — move · mouse — look · LMB — fire · R — reload · Space — jump',
      wave: 'Wave',
      enemies: 'Enemies',
      score: 'Score',
      hp: 'HP',
      armor: 'Armor',
      pause: 'Pause',
      paused: 'PAUSED',
      resume: 'Resume',
      restart: 'Restart',
      toMenu: 'Menu',
      youFell: 'ARENA LOST',
      newRecord: 'NEW RECORD!',
      kills: 'Kills',
      accuracy: 'Accuracy',
      revive: 'Revive for ad',
      again: 'PLAY AGAIN',
      close: 'Close',
      reload: 'RELOAD',
      fire: 'Fire',
      bestWave: 'Best wave',
      bestScore: 'Best score',
      howMove: 'move around the arena, mouse — look',
      howShoot: 'fire, R — reload, Space — jump',
      howSprint: 'sprint',
      touch: 'Mobile',
      howTouch: 'left stick — move, swipe on the right — look, button on the right — fire',
      goal: 'Goal',
      howGoal: 'survive as many waves as you can. Between waves pick up health and ammo.',
      lmb: 'LMB',
      waveIncoming: 'WAVE',
      waveCleared: 'WAVE CLEARED',
      prepare: 'Get ready',
      enemiesLeft: 'Remaining',
      clickToPlay: 'Click to play',
      locked: 'Click the screen to capture the mouse',
      reloading: 'Reloading…',
      noAmmo: 'Out of ammo',
      killed: 'Destroyed',
      killedArmored: 'Armor pierced',
      leaderEmpty: 'The leaderboard is empty. Play a run and be the first!',
      leaderLocal: 'Offline mode: the leaderboard is available on Yandex Games only.',
      leaderError: 'Could not load the leaderboard. Try again later.',
      leaderYou: 'You',
      leaderNote: 'Sign in with a Yandex account to join the leaderboard.',
      advFail: 'Ad is unavailable',
      revived: 'Back up!',
      soundOn: 'Sound on',
      soundOff: 'Sound off',
      pickHealth: 'Medkit +25',
      pickArmor: 'Armor +25',
      pickAmmo: 'Ammo +30',
      combo: 'Combo',
      bossIncoming: 'TITAN',
      bossDown: 'TITAN DESTROYED',
      swap: 'Swap weapon',
      howSwap: 'swap weapon: PULSE rifle and BREACHER shotgun',
      weaponSwitch: 'Weapon',
      waveBonus: 'Wave bonus',
      gameOver: 'Game over',
      noWebgl: 'Could not start 3D. Reload the page or enable hardware acceleration in your browser.'
    }
  };

  var lang = 'ru';

  function t(key) {
    var d = dict[lang] || dict.ru;
    if (d[key] != null) return d[key];
    if (dict.ru[key] != null) return dict.ru[key];
    return key;
  }

  function apply() {
    document.documentElement.lang = lang;
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
    }
    var titled = document.querySelectorAll('[data-i18n-title]');
    for (var j = 0; j < titled.length; j++) {
      var tk = titled[j].getAttribute('data-i18n-title');
      titled[j].setAttribute('title', t(tk));
      titled[j].setAttribute('aria-label', t(tk));
    }
  }

  function setLang(code) {
    lang = dict[code] ? code : 'ru';
    apply();
    return lang;
  }

  function detect() {
    var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || 'ru'];
    for (var i = 0; i < list.length; i++) {
      if (/^ru\b/i.test(list[i])) return 'ru';
      if (/^en\b/i.test(list[i])) return 'en';
    }
    return 'ru';
  }

  return {
    t: t,
    setLang: setLang,
    apply: apply,
    detect: detect,
    get lang() { return lang; }
  };
})();
