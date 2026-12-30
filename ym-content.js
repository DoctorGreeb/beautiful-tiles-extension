// Content script for music.yandex.ru
// Tries to control the player without focusing the tab

(function () {
  'use strict';

  function clickSelector(selectors) {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        el.click();
        return true;
      }
    }
    return false;
  }

  function tryExternalAPI(action) {
    // Old design + some polyfills expose window.externalAPI
    try {
      if (window.externalAPI) {
        if (action === 'toggle') window.externalAPI.togglePause();
        else if (action === 'next') window.externalAPI.next();
        else if (action === 'prev') window.externalAPI.prev();
        else if (action === 'play') {
          if (window.externalAPI.isPlaying && !window.externalAPI.isPlaying()) {
            window.externalAPI.togglePause();
          }
        } else if (action === 'pause') {
          if (window.externalAPI.isPlaying && window.externalAPI.isPlaying()) {
            window.externalAPI.togglePause();
          }
        }
        return true;
      }
    } catch (e) {}
    return false;
  }

  function getTrackInfo() {
    // Try several places for current track title
    const titleSelectors = [
      '.player-controls__track .track__title',
      '.player-controls .track__title',
      '[class*="PlayerBar"] [class*="TrackInfo"] [class*="title"]',
      '[class*="PlayerBarDesktop"] [class*="Title"]',
      '.track__title',
      '[data-testid="track-name"]',
      '.sony-player .track-name',
    ];
    const artistSelectors = [
      '.player-controls__track .track__artists',
      '.player-controls .track__artists',
      '[class*="PlayerBar"] [class*="TrackInfo"] [class*="artists"]',
      '[class*="PlayerBarDesktop"] [class*="Artists"]',
      '.track__artists',
      '[data-testid="track-artists"]',
    ];

    let title = '';
    let artist = '';

    for (const sel of titleSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim()) {
        title = el.textContent.trim();
        break;
      }
    }
    for (const sel of artistSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim()) {
        artist = el.textContent.trim();
        break;
      }
    }

    // Fallback: document title often contains "Track — Artist — Яндекс Музыка"
    if (!title && document.title) {
      const parts = document.title.split('—').map(s => s.trim());
      if (parts.length >= 2 && !parts[0].includes('Яндекс')) {
        title = parts[0];
        artist = parts[1] || '';
      }
    }

    return { title: title || 'Яндекс.Музыка', artist };
  }

  function isPlaying() {
    // Heuristic: look for pause button visible or playing class
    const pauseBtn = document.querySelector(
      '[class*="Pause"], [aria-label*="Пауза"], [aria-label*="Pause"], .player-controls__btn_pause'
    );
    if (pauseBtn) return true;

    try {
      if (window.externalAPI && typeof window.externalAPI.isPlaying === 'function') {
        return window.externalAPI.isPlaying();
      }
    } catch (e) {}
    return null; // unknown
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.action) return;

    let ok = false;

    if (msg.action === 'toggle' || msg.action === 'play' || msg.action === 'pause') {
      ok = tryExternalAPI(msg.action === 'toggle' ? 'toggle' : msg.action);
      if (!ok) {
        // Click play/pause button
        ok = clickSelector([
          '.player-controls__btn_play',
          '.player-controls__btn_pause',
          '[class*="PlayButton"]',
          '[class*="PlayerButton_play"]',
          '[class*="PlayerButton_pause"]',
          '[aria-label="Play"]',
          '[aria-label="Pause"]',
          '[aria-label="Воспроизведение"]',
          '[aria-label="Пауза"]',
          'button[class*="play"]',
          'button[class*="Play"]',
        ]);
      }
    } else if (msg.action === 'next') {
      ok = tryExternalAPI('next');
      if (!ok) {
        ok = clickSelector([
          '.player-controls__btn_next',
          '[class*="NextButton"]',
          '[aria-label="Next"]',
          '[aria-label="Следующий"]',
          'button[class*="next"]',
          'button[class*="Next"]',
        ]);
      }
    } else if (msg.action === 'prev') {
      ok = tryExternalAPI('prev');
      if (!ok) {
        ok = clickSelector([
          '.player-controls__btn_prev',
          '[class*="PrevButton"]',
          '[aria-label="Previous"]',
          '[aria-label="Предыдущий"]',
          'button[class*="prev"]',
          'button[class*="Prev"]',
        ]);
      }
    } else if (msg.action === 'getInfo') {
      const info = getTrackInfo();
      const playing = isPlaying();
      sendResponse({ ok: true, ...info, playing });
      return true;
    }

    // After action, return current info
    setTimeout(() => {
      const info = getTrackInfo();
      const playing = isPlaying();
      sendResponse({ ok, ...info, playing });
    }, 300);
    return true; // async response
  });
})();
