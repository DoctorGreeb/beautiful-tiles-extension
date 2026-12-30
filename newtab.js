(() => {
  const STORAGE_KEY = 'beautiful_tiles';
  const THEME_KEY = 'beautiful_tiles_theme';
  const WIDGETS_KEY = 'greeb_widgets';
  const DASHBOARD_ORDER_KEY = 'greeb_dashboard_order';
  let dashboardOrder = [];
  let activeDraggedTile = null;
  let dragHoldTimer = null;
  let dragStartPoint = null;
  let dragOrigin = null;
  let suppressTileClickUntil = 0;

  let tiles = [];
  let widgets = [];
  let contextWidgetId = null;
  let widgetClockTimer = null;
  let widgetWeatherTimer = null;
  let editingId = null;
  let contextTileId = null;
  let currentCustomImage = null;

  const container = document.getElementById('tilesContainer');

  // Плитки плавно теряют прозрачность по мере удаления курсора.
  // Считаем расстояние до ближайшей точки прямоугольника плитки,
  // поэтому наведённая плитка остаётся полностью видимой.
  let tileProximityFrame = 0;
  let lastPointerX = -10000;
  let lastPointerY = -10000;
  function updateTileProximity() {
    tileProximityFrame = 0;
    if (!container) return;
    const maxDistance = Math.max(420, Math.min(760, window.innerWidth * 0.58));
    container.querySelectorAll('.tile').forEach(tile => {
      if (tile.classList.contains('is-dragging')) return;
      const rect = tile.getBoundingClientRect();
      const nearestX = Math.max(rect.left, Math.min(lastPointerX, rect.right));
      const nearestY = Math.max(rect.top, Math.min(lastPointerY, rect.bottom));
      const distance = Math.hypot(lastPointerX - nearestX, lastPointerY - nearestY);
      const t = Math.max(0, Math.min(1, distance / maxDistance));
      const eased = t * t * (3 - 2 * t);
      const opacity = 1 - eased * 0.84;
      tile.style.setProperty('--cursor-opacity', opacity.toFixed(3));
    });
  }
  document.addEventListener('pointermove', event => {
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    if (!tileProximityFrame) tileProximityFrame = requestAnimationFrame(updateTileProximity);
  }, { passive: true });
  document.addEventListener('pointerleave', event => {
    if (event.relatedTarget) return;
    lastPointerX = -10000;
    lastPointerY = -10000;
    if (!tileProximityFrame) tileProximityFrame = requestAnimationFrame(updateTileProximity);
  });
  const contextMenu = document.getElementById('contextMenu');
  const modalOverlay = document.getElementById('modalOverlay');
  const bookmarksModal = document.getElementById('bookmarksModal');
  const tileForm = document.getElementById('tileForm');
  const modalTitle = document.getElementById('modalTitle');
  const tileTitleInput = document.getElementById('tileTitle');
  const tileUrlInput = document.getElementById('tileUrl');
  const imagePreview = document.getElementById('imagePreview');
  const previewWrap = document.getElementById('previewWrap');
  const spotifyDock = document.getElementById('spotifyDock');
  const spotifyEmbed = document.getElementById('spotifyEmbed');
  let spotifyController = null;
  let pendingSpotifyUrl = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
  const spotifyLink = document.getElementById('spotifyLink');

  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function getDomain(url) {
    try { return new URL(url).hostname; } catch { return ''; }
  }

  // Приводим обычный ввод адреса к полноценной ссылке.
  // Например: wildberries.ru -> https://wildberries.ru/
  function normalizeTileUrl(value) {
    let url = (value || '').trim();
    if (!url) return '';
    if (url.startsWith('//')) url = 'https:' + url;
    else if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

    const parsed = new URL(url);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      throw new Error('Некорректный адрес сайта');
    }
    return parsed.href;
  }

  function getFaviconUrl(url, size = 128) {
    const domain = getDomain(url);
    if (!domain) return '';
    return chrome.runtime.getURL('/_favicon/?pageUrl=' + encodeURIComponent(url) + '&size=' + size);
  }

  const SYNC_TILE_PREFIX = 'gmt_tile_';
  const SYNC_READY_KEY = 'gmt_tiles_sync_initialized';
  const SYNC_ITEM_LIMIT = 7000;
  const SYNC_TOTAL_BUDGET = 90 * 1024;

  function syncByteLength(value) {
    return new TextEncoder().encode(value).length;
  }

  // Уменьшаем пользовательскую картинку, чтобы она помещалась в лимит
  // одного элемента chrome.storage.sync (около 8 КБ).
  function compressImageForSync(dataUrl) {
    return new Promise(resolve => {
      if (!dataUrl || typeof dataUrl !== 'string') return resolve(null);
      const image = new Image();
      image.onload = function() {
        try {
          const canvas = document.createElement('canvas');
          const maxSide = 80;
          const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);

          let result = canvas.toDataURL('image/webp', 0.55);
          if (result.length > SYNC_ITEM_LIMIT) result = canvas.toDataURL('image/jpeg', 0.4);
          resolve(result.length <= SYNC_ITEM_LIMIT ? result : null);
        } catch (error) {
          resolve(null);
        }
      };
      image.onerror = function() { resolve(null); };
      image.src = dataUrl;
    });
  }

  function loadTiles() {
    return new Promise(resolve => {
      chrome.storage.local.get(null, localResult => {
        const localTiles = localResult[STORAGE_KEY] || localResult['tiles'] || localResult['beautiful_tiles_v1'] || [];
        chrome.storage.sync.get(null, syncResult => {
          if (chrome.runtime.lastError) {
            tiles = Array.isArray(localTiles) ? localTiles : [];
            resolve(tiles);
            return;
          }

          const syncKeys = Object.keys(syncResult).filter(key => key.startsWith(SYNC_TILE_PREFIX));
          const syncWasInitialized = syncResult[SYNC_READY_KEY] === true;

          if (syncKeys.length || syncWasInitialized) {
            tiles = syncKeys.map(key => syncResult[key]).filter(item => item && item.id && item.url);
          } else {
            // Первый запуск этой версии: переносим существующие локальные плитки в Sync.
            tiles = Array.isArray(localTiles) ? localTiles : [];
            saveTiles();
          }

          if (tiles.length) chrome.storage.local.set({ [STORAGE_KEY]: tiles });
          resolve(tiles);
        });
      });
    });
  }

  async function saveTiles() {
    // Локальное сохранение остаётся быстрым и работает даже без входа в Chrome Sync.
    await new Promise(resolve => chrome.storage.local.set({ [STORAGE_KEY]: tiles }, resolve));

    if (!chrome.storage.sync) return;
    const syncData = {};
    for (const tile of tiles.slice(0, 500)) {
      const copy = {
        id: tile.id,
        title: tile.title,
        url: tile.url,
        customImage: tile.customImage || null
      };

      if (copy.customImage && syncByteLength(copy.customImage) > SYNC_ITEM_LIMIT) {
        copy.customImage = await compressImageForSync(copy.customImage);
      }

      // Оставляем запас до общего лимита Chrome Sync (100 КБ).
      const key = SYNC_TILE_PREFIX + tile.id;
      let serialized = JSON.stringify(copy);
      if (syncByteLength(serialized) > SYNC_ITEM_LIMIT) {
        copy.customImage = null;
        serialized = JSON.stringify(copy);
      }
      const itemBytes = syncByteLength(key) + syncByteLength(serialized);
      const usedBytes = Object.keys(syncData).reduce((total, existingKey) =>
        total + syncByteLength(existingKey) + syncByteLength(JSON.stringify(syncData[existingKey])), 0);
      if (syncByteLength(serialized) <= SYNC_ITEM_LIMIT && usedBytes + itemBytes <= SYNC_TOTAL_BUDGET) {
        syncData[key] = copy;
      }
    }

    return new Promise(resolve => {
      chrome.storage.sync.get(null, current => {
        if (chrome.runtime.lastError) return resolve();
        const oldKeys = Object.keys(current).filter(key => key.startsWith(SYNC_TILE_PREFIX));
        const newKeys = Object.keys(syncData);
        const removedKeys = oldKeys.filter(key => !Object.prototype.hasOwnProperty.call(syncData, key));

        const write = () => chrome.storage.sync.set({
          ...syncData,
          [SYNC_READY_KEY]: true
        }, resolve);

        if (removedKeys.length) chrome.storage.sync.remove(removedKeys, write);
        else write();
      });
    });
  }


  // Экспортируем пользовательские данные в автономный JSON-файл.
  async function exportBackup() {
    try {
      const localData = await new Promise(resolve =>
        chrome.storage.local.get(['beautiful_tiles_theme', 'spotify_embed'], resolve)
      );
      const localPreferences = {};
      // Сохраняем настройки визуализатора, которые приложение хранит в localStorage.
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('gmt_')) localPreferences[key] = localStorage.getItem(key);
      }

      const backup = {
        format: 'greeb-music-tiles-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        tiles: tiles,
        widgets: widgets,
        dashboardOrder: dashboardOrder,
        theme: localData.beautiful_tiles_theme || 'shift',
        spotifyEmbed: localData.spotify_embed || null,
        localPreferences: localPreferences
      };

      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'greeb-music-tiles-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      alert('Не удалось создать резервную копию: ' + error.message);
    }
  }

  // Импорт заменяет текущий список плиток данными из выбранной резервной копии.
  async function importBackup(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || parsed.format !== 'greeb-music-tiles-backup' ||
          !Array.isArray(parsed.tiles) || parsed.tiles.length > 5000) {
        throw new Error('Файл не является резервной копией Greeb Music Tiles.');
      }

      const importedTiles = parsed.tiles.map(tile => {
        if (!tile || typeof tile !== 'object' || typeof tile.title !== 'string' ||
            typeof tile.url !== 'string') return null;
        let normalizedUrl;
        try { normalizedUrl = normalizeTileUrl(tile.url); } catch { return null; }
        return {
          id: typeof tile.id === 'string' && tile.id ? tile.id : generateId(),
          title: tile.title.slice(0, 200),
          url: normalizedUrl,
          customImage: typeof tile.customImage === 'string' && tile.customImage.startsWith('data:image/')
            ? tile.customImage : null
        };
      }).filter(Boolean);

      if (parsed.tiles.length && !importedTiles.length) {
        throw new Error('В файле не найдено ни одной корректной плитки.');
      }
      if (!confirm('Импорт заменит текущие плитки (' + tiles.length +
          ') данными из файла (' + importedTiles.length + '). Продолжить?')) return;

      tiles = importedTiles;
      dashboardOrder = Array.isArray(parsed.dashboardOrder) ? parsed.dashboardOrder.filter(id => typeof id === 'string') : [];
      widgets = Array.isArray(parsed.widgets) ? parsed.widgets.filter(widget =>
        widget && typeof widget.id === 'string' &&
        ['weather','clock','calendar','timer','pomodoro','countdown'].includes(widget.type)
      ).map(widget => ({
        ...widget,
        id: widget.id,
        type: widget.type,
        location: typeof widget.location === 'string' ? widget.location.slice(0,100) : '',
        label: typeof widget.label === 'string' ? widget.label.slice(0,80) : '',
        targetDate: typeof widget.targetDate === 'string' ? widget.targetDate : '',
        durationSeconds: Number.isFinite(widget.durationSeconds) ? Math.max(60, Math.min(86400, widget.durationSeconds)) : 300,
        remainingSeconds: Number.isFinite(widget.remainingSeconds) ? Math.max(0, Math.min(86400, widget.remainingSeconds)) : 300,
        workMinutes: Number.isFinite(widget.workMinutes) ? Math.max(1, Math.min(180, widget.workMinutes)) : 25,
        breakMinutes: Number.isFinite(widget.breakMinutes) ? Math.max(1, Math.min(60, widget.breakMinutes)) : 5,
        running: false,
        endsAt: null
      })) : [];
      const localData = {};
      if (typeof parsed.theme === 'string' &&
          ['dark','light','midnight','aurora','warm','contrast','neon','ice','blood','shift'].includes(parsed.theme)) {
        localData.beautiful_tiles_theme = parsed.theme;
      }
      if (typeof parsed.spotifyEmbed === 'string' && toSpotifyEmbed(parsed.spotifyEmbed)) {
        localData.spotify_embed = toSpotifyEmbed(parsed.spotifyEmbed);
        pendingSpotifyUrl = localData.spotify_embed;
      }

      // Сначала сохраняем плитки локально — импорт не зависит от доступности Chrome Sync.
      await new Promise(resolve => chrome.storage.local.set({
        beautiful_tiles: tiles,
        [WIDGETS_KEY]: widgets,
        [DASHBOARD_ORDER_KEY]: dashboardOrder,
        ...localData
      }, resolve));

      if (parsed.localPreferences && typeof parsed.localPreferences === 'object') {
        Object.entries(parsed.localPreferences).forEach(([key, value]) => {
          if (key.startsWith('gmt_') && typeof value === 'string') localStorage.setItem(key, value);
        });
      }
      if (localData.beautiful_tiles_theme) loadTheme();
      if (localData.spotify_embed) loadSpotifyEntity(localData.spotify_embed);

      // Пытаемся обновить Chrome Sync, но локальный импорт уже сохранён даже при ошибке Sync.
      saveTiles().catch(() => {});
      renderTiles();
      alert('Импорт завершён. Восстановлено плиток: ' + importedTiles.length + ', виджетов: ' + widgets.length + '.');
    } catch (error) {
      alert('Не удалось импортировать файл: ' + error.message);
    }
  }

  const exportBackupBtn = document.getElementById('exportBackupBtn');
  const importBackupBtn = document.getElementById('importBackupBtn');
  const importBackupFile = document.getElementById('importBackupFile');
  if (exportBackupBtn) exportBackupBtn.addEventListener('click', exportBackup);
  if (importBackupBtn && importBackupFile) {
    importBackupBtn.addEventListener('click', () => importBackupFile.click());
    importBackupFile.addEventListener('change', function(event) {
      importBackup(event.target.files && event.target.files[0]);
      event.target.value = '';
    });
  }

  function loadTheme() {
    chrome.storage.local.get([THEME_KEY], result => {
      const theme = result[THEME_KEY] || 'shift';
      document.documentElement.setAttribute('data-theme', theme);
      document.querySelectorAll('.theme-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === theme);
      });
    });
  }

  function setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    chrome.storage.local.set({ [THEME_KEY]: theme });
    document.querySelectorAll('.theme-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.theme === theme);
    });
  }

  function renderTiles() {
    if (!container) return;
    container.innerHTML = '';
    if (widgetClockTimer) clearInterval(widgetClockTimer);
    if (widgetWeatherTimer) clearInterval(widgetWeatherTimer);
    tiles.forEach((tile, index) => {
      const el = document.createElement('div');
      el.className = 'tile';
      el.dataset.id = tile.id;
      el.style.animationDelay = (index * 0.03) + 's';
      const icon = document.createElement('div');
      icon.className = 'tile-icon' + (tile.customImage ? ' has-custom' : '');
      const img = document.createElement('img');
      img.src = tile.customImage || getFaviconUrl(tile.url);
      img.alt = tile.title;
      img.loading = 'lazy';
      img.onerror = function() {
        img.src = 'data:image/svg+xml,' + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect fill="#6366f1" width="100" height="100" rx="20"/><text x="50" y="62" font-size="40" text-anchor="middle" fill="white">' + ((tile.title || '?')[0].toUpperCase()) + '</text></svg>'
        );
      };
      // если favicon долго грузится — всё равно видна плитка-квадрат
      img.style.background = 'transparent';
      // Геометрические боковые грани дают плитке настоящий объём при наклоне.
      const faceNames = ['right', 'left', 'top', 'bottom'];
      faceNames.forEach((face) => {
        const side = document.createElement('span');
        side.className = 'tile-3d-face tile-3d-face-' + face;
        side.setAttribute('aria-hidden', 'true');
        icon.appendChild(side);
      });
      icon.appendChild(img);
      const title = document.createElement('div');
      title.className = 'tile-title';
      title.textContent = tile.title;
      el.appendChild(icon);
      el.appendChild(title);
      // Куб появляется сразу при входе курсора, без задержки.
      el.addEventListener('pointerenter', () => {
        document.dispatchEvent(new CustomEvent('liquid-head-enter', {
          detail: { icon, image: img, imageUrl: img.currentSrc || img.src }
        }));
      });
      // Курсор задаёт усиленный наклон 3D-плитки и положение блика.
      el.addEventListener('pointermove', (e) => {
        if (activeDraggedTile || e.pointerType === 'touch') return;
        const rect = el.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / rect.width;
        const ny = (e.clientY - rect.top) / rect.height;
        // Наклон направлен от курсора: при движении к краю открывается
        // соответствующая боковая грань, а не просто вращается вся карточка.
        el.style.setProperty('--tile-tilt-x', ((ny - 0.5) * 42).toFixed(2) + 'deg');
        el.style.setProperty('--tile-tilt-y', ((0.5 - nx) * 46).toFixed(2) + 'deg');
        el.style.setProperty('--tile-glow-x', (nx * 100).toFixed(1) + '%');
        el.style.setProperty('--tile-glow-y', (ny * 100).toFixed(1) + '%');
        document.dispatchEvent(new CustomEvent('liquid-head-move', { detail: { x: nx, y: ny } }));
      });
      el.addEventListener('pointerleave', () => {
        el.style.setProperty('--tile-tilt-x', '0deg');
        el.style.setProperty('--tile-tilt-y', '0deg');
        el.style.setProperty('--tile-glow-x', '50%');
        el.style.setProperty('--tile-glow-y', '50%');
        document.dispatchEvent(new Event('liquid-head-leave'));
      });
      enableTileReordering(el);
      el.addEventListener('click', (e) => {
        if (Date.now() < suppressTileClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
        if (e.button === 0) window.location.href = tile.url;
      });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); showContextMenu(e.clientX, e.clientY, tile.id); });
      container.appendChild(el);
    });
    widgets.forEach(widget => renderWidgetTile(widget));
    applyDashboardOrder();
    if (widgets.length) widgetClockTimer = setInterval(updateLiveWidgets, 1000);
    if (widgets.some(widget => widget.type === 'weather')) {
      widgetWeatherTimer = setInterval(() => {
        container.querySelectorAll('.widget-tile').forEach(el => {
          const widget = widgets.find(item => item.id === el.dataset.widgetId);
          if (widget && widget.type === 'weather') refreshWeatherTile(el, widget);
        });
      }, 15 * 60 * 1000);
    }
    const addTile = document.createElement('div');
    addTile.className = 'tile tile-add add-tile';
    addTile.innerHTML = '<div class="tile-icon"></div><div class="tile-title">Добавить</div>';
    addTile.addEventListener('click', function() { openModal(); });
    container.appendChild(addTile);
  }

  function showContextMenu(x, y, tileId, widgetId) {
    contextTileId = tileId;
    contextWidgetId = widgetId || null;
    const isWidget = !!contextWidgetId;
    const widget = isWidget ? widgets.find(item => item.id === contextWidgetId) : null;
    const actions = ['edit', 'change-image', 'from-bookmarks', 'change-location', 'timer-toggle', 'timer-reset', 'timer-duration', 'pomodoro-skip', 'countdown-date'];
    actions.forEach(action => {
      const button = contextMenu.querySelector('[data-action="' + action + '"]');
      if (button) { button.hidden = true; button.style.display = 'none'; }
    });
    ['edit', 'change-image', 'from-bookmarks'].forEach(action => {
      const button = contextMenu.querySelector('[data-action="' + action + '"]');
      if (button) { button.hidden = isWidget; button.style.display = isWidget ? 'none' : ''; }
    });
    const visibleActions = widget ? ({
      weather: ['change-location'],
      timer: ['timer-toggle', 'timer-reset', 'timer-duration'],
      pomodoro: ['timer-toggle', 'timer-reset', 'pomodoro-skip'],
      countdown: ['countdown-date']
    }[widget.type] || []) : [];
    visibleActions.forEach(action => {
      const button = contextMenu.querySelector('[data-action="' + action + '"]');
      if (button) { button.hidden = false; button.style.display = ''; }
    });
    const divider = contextMenu.querySelector('.menu-divider');
    if (divider) {
      const hasWidgetActions = visibleActions.length > 0;
      divider.hidden = isWidget && !hasWidgetActions;
      divider.style.display = isWidget && !hasWidgetActions ? 'none' : '';
    }
    contextMenu.style.left = x + 'px';
    contextMenu.style.top = y + 'px';
    contextMenu.classList.add('open');
  }
  function hideContextMenu() {
    contextMenu.classList.remove('open');
    contextTileId = null;
    contextWidgetId = null;
  }

  contextMenu && contextMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || (!contextTileId && !contextWidgetId)) return;
    const action = btn.dataset.action;
    const widget = contextWidgetId ? widgets.find(item => item.id === contextWidgetId) : null;
    const tile = tiles.find(t => t.id === contextTileId);
    if (action === 'delete' && widget) {
      widgets = widgets.filter(item => item.id !== widget.id);
      hideContextMenu();
      chrome.storage.local.set({ [WIDGETS_KEY]: widgets }, () => renderTiles());
      return;
    }
    if (action === 'change-location' && widget && widget.type === 'weather') {
      hideContextMenu();
      const city = prompt('Город для погоды:', widget.location || '');
      if (city === null) return;
      widget.location = city.trim();
      delete widget.latitude;
      delete widget.longitude;
      saveWidgets();
      renderTiles();
      return;
    }
    if (action === 'timer-toggle' && widget && ['timer','pomodoro'].includes(widget.type)) {
      hideContextMenu();
      toggleTimerWidget(widget);
      updateLiveWidgets();
      return;
    }
    if (action === 'timer-reset' && widget && ['timer','pomodoro'].includes(widget.type)) {
      hideContextMenu();
      resetTimerWidget(widget);
      return;
    }
    if (action === 'timer-duration' && widget && widget.type === 'timer') {
      hideContextMenu();
      const minutes = Number(prompt('Длительность таймера в минутах:', String(Math.round((widget.durationSeconds || 300) / 60))));
      if (Number.isFinite(minutes) && minutes >= 1 && minutes <= 1440) {
        widget.durationSeconds = Math.round(minutes * 60);
        resetTimerWidget(widget);
      }
      return;
    }
    if (action === 'pomodoro-skip' && widget && widget.type === 'pomodoro') {
      hideContextMenu();
      skipPomodoroPhase(widget);
      return;
    }
    if (action === 'countdown-date' && widget && widget.type === 'countdown') {
      hideContextMenu();
      const currentDate = widget.targetDate ? new Date(widget.targetDate).toISOString().slice(0, 10) : '';
      const date = prompt('Новая дата события (ГГГГ-ММ-ДД):', currentDate);
      if (!date) return;
      const parsedDate = new Date(date + 'T00:00:00');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime())) {
        alert('Укажи дату в формате ГГГГ-ММ-ДД.');
        return;
      }
      widget.targetDate = parsedDate.toISOString();
      saveWidgets();
      updateLiveWidgets();
      return;
    }
    hideContextMenu();
    if (!tile) return;
    if (action === 'edit') openModal(tile);
    if (action === 'change-image') openModal(tile, true);
    if (action === 'from-bookmarks') openBookmarksModal(tile.id);
    if (action === 'delete') {
      tiles = tiles.filter(t => t.id !== tile.id);
      saveTiles().then(renderTiles);
    }
  });

  document.addEventListener('click', (e) => {
    if (contextMenu && !contextMenu.contains(e.target)) hideContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideContextMenu(); closeModal(); closeBookmarksModal(); }
  });

  function openModal(tile, focusImage) {
    editingId = tile ? tile.id : null;
    currentCustomImage = (tile && tile.customImage) || null;
    modalTitle.textContent = tile ? 'Редактировать' : 'Добавить';
    setAddTab('tile');
    tileTitleInput.value = (tile && tile.title) || '';
    tileUrlInput.value = (tile && tile.url) || '';
    if (currentCustomImage) {
      imagePreview.src = currentCustomImage;
      previewWrap.hidden = false;
    } else {
      previewWrap.hidden = true;
      imagePreview.src = '';
    }
    modalOverlay.classList.add('open');
    if (focusImage) {
      const f = document.getElementById('tileImageFile');
      if (f) f.click();
    } else setTimeout(() => tileTitleInput.focus(), 50);
  }
  function closeModal() {
    modalOverlay.classList.remove('open');
    editingId = null;
    currentCustomImage = null;
    tileForm.reset();
    previewWrap.hidden = true;
  }

  const cancelModal = document.getElementById('cancelModal');
  if (cancelModal) cancelModal.addEventListener('click', closeModal);
  if (modalOverlay) modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });

  const btnFromBookmarks = document.getElementById('btnFromBookmarks');
  if (btnFromBookmarks) btnFromBookmarks.addEventListener('click', () => openBookmarksModal(editingId));
  const btnFromHistory = document.getElementById('btnFromHistory');
  if (btnFromHistory) btnFromHistory.addEventListener('click', () => openHistoryModal(editingId));

  const btnAutoFavicon = document.getElementById('btnAutoFavicon');
  if (btnAutoFavicon) btnAutoFavicon.addEventListener('click', () => {
    currentCustomImage = null; previewWrap.hidden = true; imagePreview.src = '';
  });

  const tileImageFile = document.getElementById('tileImageFile');
  if (tileImageFile) tileImageFile.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      currentCustomImage = reader.result;
      imagePreview.src = currentCustomImage;
      previewWrap.hidden = false;
    };
    reader.readAsDataURL(file);
  });

  const clearImage = document.getElementById('clearImage');
  if (clearImage) clearImage.addEventListener('click', () => {
    currentCustomImage = null; previewWrap.hidden = true; imagePreview.src = '';
  });

  if (tileUrlInput) tileUrlInput.addEventListener('input', () => tileUrlInput.setCustomValidity(''));

  if (tileForm) tileForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = tileTitleInput.value.trim();
    let url = '';
    try {
      url = normalizeTileUrl(tileUrlInput.value);
      tileUrlInput.setCustomValidity('');
    } catch (error) {
      tileUrlInput.setCustomValidity('Введите адрес сайта, например wildberries.ru');
      tileUrlInput.reportValidity();
      return;
    }
    if (!title || !url) return;
    tileUrlInput.value = url;
    if (editingId) {
      const t = tiles.find(x => x.id === editingId);
      if (t) { t.title = title; t.url = url; t.customImage = currentCustomImage; }
    } else {
      tiles.push({ id: generateId(), title: title, url: url, customImage: currentCustomImage });
    }
    await saveTiles();
    renderTiles();
    closeModal();
  });

  function setAddTab(tab) {
    document.querySelectorAll('[data-add-tab]').forEach(button => {
      const active = button.dataset.addTab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-add-panel]').forEach(panel => {
      panel.hidden = panel.dataset.addPanel !== tab;
    });
    const title = document.getElementById('modalTitle');
    if (title) title.textContent = tab === 'widget' ? 'Добавить виджет' : (editingId ? 'Редактировать' : 'Добавить плитку');
  }
  document.querySelectorAll('[data-add-tab]').forEach(button => button.addEventListener('click', () => setAddTab(button.dataset.addTab)));

  async function addWidget(type) {
    const widget = { id: generateId(), type, location: '' };
    if (type === 'timer') {
      widget.durationSeconds = 5 * 60;
      widget.remainingSeconds = widget.durationSeconds;
    } else if (type === 'pomodoro') {
      widget.workMinutes = 25;
      widget.breakMinutes = 5;
      widget.phase = 'work';
      widget.remainingSeconds = widget.workMinutes * 60;
    } else if (type === 'countdown') {
      const date = prompt('Дата события (ГГГГ-ММ-ДД):', new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
      if (!date) return;
      const parsedDate = new Date(date + 'T00:00:00');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate <= new Date()) {
        alert('Укажи будущую дату в формате ГГГГ-ММ-ДД.');
        return;
      }
      widget.targetDate = parsedDate.toISOString();
      widget.label = prompt('Название события:', 'Моё событие') || 'Событие';
    }
    widgets.push(widget);
    await new Promise(resolve => chrome.storage.local.set({ [WIDGETS_KEY]: widgets }, resolve));
    closeModal();
    renderTiles();
    if (type === 'weather') locateWeatherWidget(widget);
  }
  document.querySelectorAll('[data-widget-type]').forEach(button => {
    button.addEventListener('click', () => addWidget(button.dataset.widgetType));
  });

  function renderWidgetTile(widget) {
    const el = document.createElement('div');
    el.className = 'tile widget-tile';
    el.dataset.widgetId = widget.id;
    const icon = document.createElement('div');
    icon.className = 'tile-icon';
    icon.innerHTML = '<div class="widget-weather-icon"></div><div class="widget-main"></div><div class="widget-sub"></div>';
    const title = document.createElement('div');
    title.className = 'tile-title';
    const titles = { weather: 'Погода', clock: 'Часы', calendar: 'Календарь', timer: 'Таймер', pomodoro: 'Pomodoro', countdown: 'Обратный отсчёт' };
    title.textContent = titles[widget.type] || 'Виджет';
    el.append(icon, title);
    el.addEventListener('contextmenu', event => {
      event.preventDefault();
      showContextMenu(event.clientX, event.clientY, null, widget.id);
    });
    enableTileReordering(el);
    el.addEventListener('click', () => {
      if (Date.now() < suppressTileClickUntil) return;
      if (widget.type === 'weather' && !widget.location) {
        const city = prompt('Город для погоды:', '');
        if (city && city.trim()) {
          widget.location = city.trim();
          delete widget.latitude;
          delete widget.longitude;
          chrome.storage.local.set({ [WIDGETS_KEY]: widgets });
          refreshWeatherTile(el, widget);
        }
      } else if (widget.type === 'timer' || widget.type === 'pomodoro') {
        toggleTimerWidget(widget);
        updateWidgetTile(el, widget);
      }
    });
    container.appendChild(el);
    updateWidgetTile(el, widget);
    if (widget.type === 'weather') refreshWeatherTile(el, widget);
  }

  function applyDashboardOrder() {
    if (!container) return;
    const items = Array.from(container.children).filter(el => !el.classList.contains('tile-add'));
    const orderIndex = new Map(dashboardOrder.map((id, index) => [id, index]));
    items.sort((a, b) => {
      const aId = a.dataset.id || a.dataset.widgetId;
      const bId = b.dataset.id || b.dataset.widgetId;
      return (orderIndex.has(aId) ? orderIndex.get(aId) : Number.MAX_SAFE_INTEGER) -
        (orderIndex.has(bId) ? orderIndex.get(bId) : Number.MAX_SAFE_INTEGER);
    });
    items.forEach(el => container.appendChild(el));
  }

  function persistDashboardOrder() {
    dashboardOrder = Array.from(container.children)
      .filter(el => !el.classList.contains('tile-add'))
      .map(el => el.dataset.id || el.dataset.widgetId)
      .filter(Boolean);
    chrome.storage.local.set({ [DASHBOARD_ORDER_KEY]: dashboardOrder });
  }

  function animateDashboardReflow(beforeRects) {
    Array.from(container.children).forEach(el => {
      const previous = beforeRects.get(el);
      if (!previous || el === activeDraggedTile) return;
      const current = el.getBoundingClientRect();
      const dx = previous.left - current.left;
      const dy = previous.top - current.top;
      if (!dx && !dy) return;
      el.animate([
        { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(.96)' },
        { transform: 'translate(0, 0) scale(1)' }
      ], { duration: 360, easing: 'cubic-bezier(.2,.8,.2,1)' });
    });
  }

  function enableTileReordering(el) {
    el.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('button,a,input')) return;
      dragStartPoint = { x: event.clientX, y: event.clientY };
      clearTimeout(dragHoldTimer);
      dragHoldTimer = setTimeout(() => {
        if (!dragStartPoint || !el.isConnected) return;
        activeDraggedTile = el;
        dragOrigin = {
          x: dragStartPoint.x,
          y: dragStartPoint.y,
          // Запоминаем исходную позицию в сетке: при перестановке DOM
          // сама ячейка переезжает, поэтому компенсируем это смещение.
          layoutX: el.offsetLeft,
          layoutY: el.offsetTop
        };
        activeDraggedTile.classList.add('is-dragging');
        activeDraggedTile.style.setProperty('--drag-x', '0px');
        activeDraggedTile.style.setProperty('--drag-y', '0px');
        document.body.classList.add('tiles-reordering');
        document.dispatchEvent(new Event('liquid-head-leave'));
      }, 520);
    });

    el.addEventListener('pointermove', event => {
      if (!dragStartPoint || activeDraggedTile) return;
      if (Math.hypot(event.clientX - dragStartPoint.x, event.clientY - dragStartPoint.y) > 9) {
        clearTimeout(dragHoldTimer);
        dragStartPoint = null;
      }
    });
  }

  document.addEventListener('pointermove', event => {
    if (!activeDraggedTile) return;
    event.preventDefault();
    // DOM-позиция плитки меняется при перестановке по сетке. Вычитаем
    // этот сдвиг, чтобы плитка оставалась точно под курсором, а не уплывала.
    const layoutShiftX = activeDraggedTile.offsetLeft - dragOrigin.layoutX;
    const layoutShiftY = activeDraggedTile.offsetTop - dragOrigin.layoutY;
    activeDraggedTile.style.setProperty('--drag-x', (event.clientX - dragOrigin.x - layoutShiftX) + 'px');
    activeDraggedTile.style.setProperty('--drag-y', (event.clientY - dragOrigin.y - layoutShiftY) + 'px');
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.tile:not(.tile-add)');
    if (!target || target === activeDraggedTile || target.parentElement !== container) return;
    const targetRect = target.getBoundingClientRect();
    const after = event.clientY > targetRect.top + targetRect.height / 2 ||
      (Math.abs(event.clientY - (targetRect.top + targetRect.height / 2)) < targetRect.height * .25 && event.clientX > targetRect.left + targetRect.width / 2);
    const beforeRects = new Map(Array.from(container.children).map(item => [item, item.getBoundingClientRect()]));
    if (after) {
      if (target.nextElementSibling !== activeDraggedTile) container.insertBefore(activeDraggedTile, target.nextElementSibling);
    } else if (target !== activeDraggedTile.nextElementSibling) {
      container.insertBefore(activeDraggedTile, target);
    }
    animateDashboardReflow(beforeRects);
  }, { passive: false });

  function finishTileReordering() {
    clearTimeout(dragHoldTimer);
    dragStartPoint = null;
    if (!activeDraggedTile) return;
    const dragged = activeDraggedTile;
    activeDraggedTile = null;
    dragOrigin = null;
    dragged.classList.remove('is-dragging');
    dragged.style.removeProperty('--drag-x');
    dragged.style.removeProperty('--drag-y');
    document.body.classList.remove('tiles-reordering');
    suppressTileClickUntil = Date.now() + 550;
    persistDashboardOrder();
    dragged.animate([
      { transform: 'translateY(-8px) scale(1.04) rotate(1deg)' },
      { transform: 'translateY(0) scale(1) rotate(0)' }
    ], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  document.addEventListener('pointerup', finishTileReordering);
  document.addEventListener('pointercancel', finishTileReordering);

  function formatWidgetTime(seconds) {
    const safe = Math.max(0, Math.ceil(seconds || 0));
    const minutes = Math.floor(safe / 60);
    const remainder = safe % 60;
    return String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
  }

  function saveWidgets() {
    chrome.storage.local.set({ [WIDGETS_KEY]: widgets });
  }

  function toggleTimerWidget(widget) {
    const now = Date.now();
    if (widget.running && Number.isFinite(widget.endsAt)) {
      widget.remainingSeconds = Math.max(0, Math.ceil((widget.endsAt - now) / 1000));
      widget.running = false;
      widget.endsAt = null;
    } else {
      if (!Number.isFinite(widget.remainingSeconds) || widget.remainingSeconds <= 0) {
        widget.remainingSeconds = widget.type === 'pomodoro'
          ? (widget.phase === 'break' ? widget.breakMinutes : widget.workMinutes) * 60
          : widget.durationSeconds || 300;
      }
      widget.endsAt = now + widget.remainingSeconds * 1000;
      widget.running = true;
    }
    saveWidgets();
  }

  function resetTimerWidget(widget) {
    widget.running = false;
    widget.endsAt = null;
    widget.remainingSeconds = widget.type === 'pomodoro'
      ? (widget.phase === 'break' ? widget.breakMinutes : widget.workMinutes) * 60
      : widget.durationSeconds || 300;
    saveWidgets();
    updateLiveWidgets();
  }

  function skipPomodoroPhase(widget) {
    widget.phase = widget.phase === 'break' ? 'work' : 'break';
    widget.remainingSeconds = (widget.phase === 'break' ? widget.breakMinutes : widget.workMinutes) * 60;
    widget.running = false;
    widget.endsAt = null;
    saveWidgets();
    updateLiveWidgets();
  }

  function updateWidgetTile(el, widget) {
    const main = el.querySelector('.widget-main');
    const sub = el.querySelector('.widget-sub');
    const symbol = el.querySelector('.widget-weather-icon');
    if (!main || !sub) return;
    const now = new Date();
    el.classList.remove('weather-error');
    if (widget.type === 'clock') {
      symbol.textContent = '🕒';
      main.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      sub.textContent = now.toLocaleDateString([], { weekday: 'short' });
    } else if (widget.type === 'calendar') {
      symbol.textContent = '📅';
      main.textContent = now.toLocaleDateString([], { day: 'numeric', month: 'short' });
      sub.textContent = now.toLocaleDateString([], { weekday: 'long', year: 'numeric' });
    } else if (widget.type === 'timer') {
      const remaining = widget.running && widget.endsAt ? Math.max(0, Math.ceil((widget.endsAt - Date.now()) / 1000)) : widget.remainingSeconds;
      if (widget.running && remaining <= 0) {
        widget.running = false; widget.endsAt = null; widget.remainingSeconds = 0; saveWidgets();
      }
      symbol.textContent = '⏱️';
      main.textContent = formatWidgetTime(remaining);
      sub.textContent = widget.running ? 'Идёт отсчёт' : remaining <= 0 ? 'Время вышло' : 'Нажми для старта';
    } else if (widget.type === 'pomodoro') {
      const remaining = widget.running && widget.endsAt ? Math.max(0, Math.ceil((widget.endsAt - Date.now()) / 1000)) : widget.remainingSeconds;
      if (widget.running && remaining <= 0) {
        widget.phase = widget.phase === 'break' ? 'work' : 'break';
        widget.remainingSeconds = (widget.phase === 'break' ? widget.breakMinutes : widget.workMinutes) * 60;
        widget.endsAt = Date.now() + widget.remainingSeconds * 1000;
        saveWidgets();
      }
      const current = widget.running && widget.endsAt ? Math.max(0, Math.ceil((widget.endsAt - Date.now()) / 1000)) : widget.remainingSeconds;
      symbol.textContent = widget.phase === 'break' ? '☕' : '🍅';
      main.textContent = formatWidgetTime(current);
      sub.textContent = (widget.phase === 'break' ? 'Перерыв' : 'Фокус') + (widget.running ? ' · идёт' : ' · пауза');
    } else if (widget.type === 'countdown') {
      symbol.textContent = '⌛';
      const target = new Date(widget.targetDate);
      if (!widget.targetDate || Number.isNaN(target.getTime())) {
        main.textContent = '—'; sub.textContent = 'Задай дату в меню';
      } else {
        const diff = target.getTime() - now.getTime();
        if (diff <= 0) {
          main.textContent = 'Сегодня'; sub.textContent = widget.label || 'Событие наступило';
        } else {
          const days = Math.ceil(diff / 86400000);
          main.textContent = days + (days === 1 ? ' день' : days < 5 ? ' дня' : ' дней');
          sub.textContent = widget.label || target.toLocaleDateString([], { day: 'numeric', month: 'short' });
        }
      }
    } else if (!widget.location) {
      symbol.textContent = '🌍'; main.textContent = 'Выбери город'; sub.textContent = 'ПКМ → Изменить город';
      el.classList.add('weather-error');
    }
  }

  function updateLiveWidgets() {
    container.querySelectorAll('.widget-tile').forEach(el => {
      const widget = widgets.find(item => item.id === el.dataset.widgetId);
      if (widget && widget.type !== 'weather') updateWidgetTile(el, widget);
    });
  }

  async function reverseGeocodeWeather(latitude, longitude) {
    try {
      const response = await fetch('https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' +
        encodeURIComponent(latitude) + '&longitude=' + encodeURIComponent(longitude) + '&localityLanguage=ru');
      if (!response.ok) throw new Error('Reverse geocoding failed');
      const place = await response.json();
      return place.city || place.locality || place.localityInfo?.administrative?.[0]?.name ||
        place.principalSubdivision || 'Рядом с вами';
    } catch (error) {
      console.warn('[Greeb] Reverse geocoding:', error);
      return 'Рядом с вами';
    }
  }

  function locateWeatherWidget(widget) {
    if (!navigator.geolocation) {
      const city = prompt('Не удалось определить местоположение. Введи город для погоды:', '');
      if (city && city.trim()) {
        widget.location = city.trim();
        saveWidgets();
        renderTiles();
      }
      return;
    }
    navigator.geolocation.getCurrentPosition(async position => {
      widget.latitude = position.coords.latitude;
      widget.longitude = position.coords.longitude;
      widget.location = await reverseGeocodeWeather(widget.latitude, widget.longitude);
      saveWidgets();
      renderTiles();
    }, () => {
      const city = prompt('Не удалось определить местоположение. Введи город для погоды:', '');
      if (city && city.trim()) {
        widget.location = city.trim();
        saveWidgets();
        renderTiles();
      }
    }, { timeout: 10000, maximumAge: 15 * 60 * 1000 });
  }

  async function refreshWeatherTile(el, widget) {
    const main = el.querySelector('.widget-main');
    const sub = el.querySelector('.widget-sub');
    const symbol = el.querySelector('.widget-weather-icon');
    if (!widget.location) return;
    el.classList.add('loading');
    main.textContent = 'Загрузка…'; sub.textContent = widget.location;
    try {
      // Старые виджеты сохраняли координаты под подписью «Моё местоположение».
      // При первом обновлении подменяем её реальным названием ближайшего города.
      if (widget.location === 'Моё местоположение' && Number.isFinite(widget.latitude) && Number.isFinite(widget.longitude)) {
        widget.location = await reverseGeocodeWeather(widget.latitude, widget.longitude);
        saveWidgets();
      }
      let latitude = widget.latitude, longitude = widget.longitude;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        const geoResponse = await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(widget.location) + '&count=1&language=ru&format=json');
        const geo = await geoResponse.json();
        if (!geo.results || !geo.results.length) throw new Error('Город не найден');
        latitude = geo.results[0].latitude; longitude = geo.results[0].longitude;
        widget.latitude = latitude; widget.longitude = longitude;
        saveWidgets();
      }
      const response = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + latitude + '&longitude=' + longitude + '&current=temperature_2m,apparent_temperature,weather_code&timezone=auto');
      const data = await response.json();
      if (!data.current) throw new Error('Нет данных погоды');
      const code = data.current.weather_code;
      const weather = code === 0 ? ['☀️','Ясно'] : code <= 3 ? ['⛅','Облачно'] : code <= 48 ? ['🌫️','Туман'] : code <= 67 ? ['🌧️','Дождь'] : code <= 77 ? ['❄️','Снег'] : code <= 82 ? ['🌦️','Ливень'] : code <= 86 ? ['🌨️','Снегопад'] : code >= 95 ? ['⛈️','Гроза'] : ['🌥️','Переменная погода'];
      symbol.textContent = weather[0];
      main.textContent = Math.round(data.current.temperature_2m) + '°';
      sub.textContent = widget.location + ' · ' + weather[1];
      el.classList.remove('weather-error');
    } catch (error) {
      symbol.textContent = '🌍'; main.textContent = 'Нет данных'; sub.textContent = widget.location + ' · проверь город';
      el.classList.add('weather-error');
      console.warn('[Greeb] Weather widget:', error);
    } finally { el.classList.remove('loading'); }
  }

  function openBookmarksModal(forTileId) {
    bookmarksModal.dataset.forTile = forTileId || '';
    bookmarksModal.dataset.source = 'bookmarks';
    document.getElementById('bookmarkPickerTitle').textContent = 'Выбрать из закладок';
    document.getElementById('bookmarkSearch').placeholder = 'Поиск закладок...';
    bookmarksModal.classList.add('open');
    loadBookmarksList('');
  }
  function openHistoryModal(forTileId) {
    bookmarksModal.dataset.forTile = forTileId || '';
    bookmarksModal.dataset.source = 'history';
    document.getElementById('bookmarkPickerTitle').textContent = 'Выбрать из истории';
    document.getElementById('bookmarkSearch').placeholder = 'Поиск по истории...';
    bookmarksModal.classList.add('open');
    loadHistoryList('');
  }
  function closeBookmarksModal() {
    bookmarksModal.classList.remove('open');
  }
  const closeBookmarks = document.getElementById('closeBookmarks');
  if (closeBookmarks) closeBookmarks.addEventListener('click', closeBookmarksModal);
  if (bookmarksModal) bookmarksModal.addEventListener('click', (e) => { if (e.target === bookmarksModal) closeBookmarksModal(); });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function(c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function loadBookmarksList(query) {
    const list = document.getElementById('bookmarksList');
    if (!list) return;
    list.innerHTML = '<div class="bm-loading">Загрузка…</div>';
    chrome.bookmarks.getTree(function(tree) {
      const flat = [];
      function walk(nodes) {
        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          if (n.url) flat.push(n);
          if (n.children) walk(n.children);
        }
      }
      walk(tree);
      renderPickerItems(flat, query);
    });
  }

  let historySearchRequest = 0;

  function loadHistoryList(query) {
    const list = document.getElementById('bookmarksList');
    if (!list) return;

    const requestId = ++historySearchRequest;
    list.innerHTML = '<div class="bm-loading">Загрузка истории…</div>';

    try {
      // Не запрашиваем всю историю с момента установки Chrome:
      // ограничиваем выборку последним годом и используем поиск Chrome.
      chrome.history.search({
        text: (query || '').trim(),
        startTime: Date.now() - 365 * 24 * 60 * 60 * 1000,
        maxResults: 1000
      }, function(items) {
        if (requestId !== historySearchRequest) return;

        if (chrome.runtime.lastError) {
          list.innerHTML = '<div class="bm-empty">Не удалось загрузить историю. Проверь разрешение истории в настройках расширения.</div>';
          return;
        }

        const visits = (items || []).filter(item => item.url && /^https?:\/\//i.test(item.url));
        visits.sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
        renderPickerItems(visits, '');
      });
    } catch (error) {
      if (requestId === historySearchRequest) {
        list.innerHTML = '<div class="bm-empty">Ошибка при обращении к истории Chrome.</div>';
      }
    }
  }

  function renderPickerItems(items, query) {
    const list = document.getElementById('bookmarksList');
    if (!list) return;
    const q = (query || '').toLowerCase().trim();
    const filtered = q ? items.filter(item =>
      ((item.title || '').toLowerCase().includes(q)) || ((item.url || '').toLowerCase().includes(q))
    ) : items;
    list.innerHTML = '';
    if (!filtered.length) {
      list.innerHTML = '<div class="bm-empty">Ничего не найдено</div>';
      return;
    }

    filtered.slice(0, 500).forEach(function(b) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'bm-item';
      item.title = b.url || '';

      const icon = document.createElement('img');
      icon.className = 'bm-favicon';
      icon.alt = '';
      icon.loading = 'lazy';
      icon.src = chrome.runtime.getURL('/_favicon/?pageUrl=' + encodeURIComponent(b.url) + '&size=32');
      icon.addEventListener('error', function() {
        icon.hidden = true;
        item.classList.add('bm-no-icon');
      }, { once: true });

      const details = document.createElement('span');
      details.className = 'bm-details';
      const title = document.createElement('span');
      title.className = 'bm-title';
      title.textContent = b.title || getDomain(b.url) || b.url;
      const url = document.createElement('span');
      url.className = 'bm-url';
      url.textContent = b.url || '';
      details.appendChild(title);
      details.appendChild(url);
      item.appendChild(icon);
      item.appendChild(details);

      item.addEventListener('click', function() {
        const forTile = bookmarksModal.dataset.forTile;
        if (forTile) {
          const t = tiles.find(x => x.id === forTile);
          if (t) {
            t.title = b.title || getDomain(b.url);
            t.url = b.url;
            t.customImage = null;
            saveTiles().then(renderTiles);
          }
        } else {
          tileTitleInput.value = b.title || getDomain(b.url);
          tileUrlInput.value = b.url;
          currentCustomImage = null;
          previewWrap.hidden = true;
        }
        closeBookmarksModal();
      });
      list.appendChild(item);
    });
  }

  const bookmarkSearch = document.getElementById('bookmarkSearch');
  if (bookmarkSearch) bookmarkSearch.addEventListener('input', function(e) {
    if (bookmarksModal.dataset.source === 'history') loadHistoryList(e.target.value);
    else loadBookmarksList(e.target.value);
  });

  // ========== VISUALIZERS ==========
  const canvasL = document.getElementById('vizBg');
  const fogCanvas = document.getElementById('fogBg');
  const fogCtx = fogCanvas ? fogCanvas.getContext('2d') : null;
  let animId = null;
  const FOG_ENABLED_KEY = 'gmt_fog_enabled';
  let fogEnabled = localStorage.getItem(FOG_ENABLED_KEY) !== 'false';
  let fogOpacity = fogEnabled ? 1 : 0;
  let fogParticles = [];
  let fogLastFrame = 0;
  const FOG_PARTICLE_COUNT = 1250;
  const fogPointer = { x: 0.5, y: 0.82, vx: 0, vy: 0, lastX: 0.5, lastY: 0.82, active: false, lastMove: 0 };
  const fogToggle = document.getElementById('fogToggle');
  function updateFogToggle() {
    if (!fogToggle) return;
    fogToggle.classList.toggle('active', fogEnabled);
    fogToggle.setAttribute('aria-pressed', fogEnabled ? 'true' : 'false');
    fogToggle.textContent = fogEnabled ? 'Туман: ВКЛ' : 'Туман: ВЫКЛ';
  }
  if (fogToggle) fogToggle.addEventListener('click', function(event) {
    event.stopPropagation();
    fogEnabled = !fogEnabled;
    localStorage.setItem(FOG_ENABLED_KEY, String(fogEnabled));
    updateFogToggle();
  });
  updateFogToggle();

  function createFogParticle(width, height) {
    return {
      x: Math.random() * width,
      y: height * (0.66 + Math.random() * 0.43),
      vx: (Math.random() - 0.5) * 5,
      vy: (Math.random() - 0.5) * 2,
      size: 0.35 + Math.pow(Math.random(), 2) * 2.4,
      alpha: 0.07 + Math.random() * 0.22,
      phase: Math.random() * Math.PI * 2,
      hue: Math.random()
    };
  }

  function resizeFogCanvas() {
    if (!fogCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth, height = window.innerHeight;
    fogCanvas.width = Math.floor(width * dpr);
    fogCanvas.height = Math.floor(height * dpr);
    fogCanvas.style.width = width + 'px';
    fogCanvas.style.height = height + 'px';
    if (fogCtx) fogCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fogParticles = Array.from({ length: FOG_PARTICLE_COUNT }, () => createFogParticle(width, height));
  }

  function drawFogParticles(now) {
    if (!fogCtx || !fogCanvas) return;
    const width = window.innerWidth, height = window.innerHeight;
    const delta = fogLastFrame ? Math.min(0.04, (now - fogLastFrame) / 1000) : 1 / 60;
    fogLastFrame = now;
    fogOpacity += ((fogEnabled ? 1 : 0) - fogOpacity) * (1 - Math.exp(-delta * 2.8));
    fogCtx.clearRect(0, 0, width, height);
    if (fogOpacity < 0.008) return;

    const pointerX = fogPointer.x * width, pointerY = fogPointer.y * height;
    const pointerActive = fogPointer.active && fogPointer.y > 0.5 && now - fogPointer.lastMove < 1600;
    const speed = Math.min(1, Math.hypot(fogPointer.vx, fogPointer.vy) * 0.22);
    const influenceRadius = Math.min(width, height) * (0.18 + speed * 0.12);
    fogCtx.save();
    fogCtx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < fogParticles.length; i++) {
      const p = fogParticles[i];
      const flow = Math.sin(p.y * 0.009 + now * 0.00022 + p.phase) * 0.7 +
        Math.sin(p.x * 0.004 - now * 0.00016 + p.phase * 0.7) * 0.45;
      const vertical = Math.sin(p.x * 0.006 + now * 0.00018 + p.phase) * 0.22;
      p.vx += (flow * 7 - p.vx) * delta * 0.42;
      p.vy += (vertical * 2.4 - p.vy) * delta * 0.36;

      if (pointerActive) {
        const dx = p.x - pointerX, dy = p.y - pointerY;
        const distance = Math.hypot(dx, dy) + 0.001;
        if (distance < influenceRadius) {
          const force = (1 - distance / influenceRadius) * (0.9 + speed * 2.8);
          const nx = dx / distance, ny = dy / distance;
          const direction = fogPointer.vx >= 0 ? 1 : -1;
          p.vx += (nx * 24 - ny * fogPointer.vx * direction * 5) * force * delta;
          p.vy += (ny * 18 + nx * fogPointer.vx * direction * 3) * force * delta;
        }
      }

      p.x += p.vx * delta * 12;
      p.y += p.vy * delta * 12;
      p.phase += delta * (0.18 + p.size * 0.08);
      if (p.x < -8) p.x = width + 8;
      if (p.x > width + 8) p.x = -8;
      if (p.y < height * 0.60 || p.y > height + 12) {
        p.y = height * (0.68 + Math.random() * 0.34);
        p.x = Math.random() * width;
      }

      const shimmer = 0.72 + 0.28 * Math.sin(p.phase + now * 0.0007);
      const alpha = p.alpha * shimmer * fogOpacity;
      fogCtx.fillStyle = p.hue > 0.52
        ? 'rgba(150,169,205,' + (alpha * 0.78).toFixed(3) + ')'
        : 'rgba(118,143,190,' + (alpha * 0.68).toFixed(3) + ')';
      fogCtx.beginPath();
      fogCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      fogCtx.fill();
      if (p.size > 1.35) {
        fogCtx.strokeStyle = 'rgba(145,166,205,' + (alpha * 0.22).toFixed(3) + ')';
        fogCtx.lineWidth = p.size * 0.7;
        fogCtx.beginPath();
        fogCtx.moveTo(p.x, p.y);
        fogCtx.lineTo(p.x - p.vx * 0.75, p.y - p.vy * 0.75);
        fogCtx.stroke();
      }
    }
    fogCtx.restore();
    fogPointer.vx *= Math.exp(-delta * 2.2);
    fogPointer.vy *= Math.exp(-delta * 2.2);
  }

  window.addEventListener('pointermove', function(event) {
    const x = event.clientX / Math.max(1, window.innerWidth);
    const y = event.clientY / Math.max(1, window.innerHeight);
    const now = performance.now();
    const dt = Math.max(0.008, Math.min(0.08, (now - (fogPointer.lastMove || now - 16)) / 1000));
    fogPointer.vx = Math.max(-3, Math.min(3, (x - fogPointer.lastX) / dt));
    fogPointer.vy = Math.max(-3, Math.min(3, (y - fogPointer.lastY) / dt));
    fogPointer.x = x; fogPointer.y = y;
    fogPointer.lastX = x; fogPointer.lastY = y;
    fogPointer.lastMove = now; fogPointer.active = true;
  }, { passive: true });
  window.addEventListener('pointerleave', function() { fogPointer.active = false; }, { passive: true });
  let audioCtx = null, analyser = null, freqData = null, timeData = null, mediaStream = null;
  let bassSmooth = 0, midSmooth = 0, trebleSmooth = 0, beatPulse = 0, bassPrevious = 0;
  let energyPrevious = 0, lastBeatAt = 0, lastAudioFrameAt = 0;
  let previousBassSpectrum = null, beatFluxFloor = 0.006;
  let tesseractAngle = 0;
  const ALLOWED_FRACTALS = ['sierpinski','koch','dragon','fern','tree','spiral','pythagoras','carpet','square_spiral','hilbert','vicsek','gosper','newton','tricorn','clifford','phoenix','dejong','ikeda'];
  let fractalMode = ALLOWED_FRACTALS.includes(localStorage.getItem('gmt_fractal')) ? localStorage.getItem('gmt_fractal') : 'sierpinski';
  // Режим размерности применяется к самому изображению фрактала: 2D, объёмная 3D-экструзия или 4D-срезы.
  let fractalDimension = ['2d', '3d', '4d', '5d', '6d'].includes(localStorage.getItem('gmt_dimension')) ? localStorage.getItem('gmt_dimension') : '2d';
  let dimensionCanvas = null, dimensionCtx = null;
  let shapeMode = localStorage.getItem('gmt_shape') || 'tesseract';
  let shiftHue = 0;
  let fractalOffscreen = null, fractalOffCtx = null, fractalFrame = 0;
  let fractalZoom = fractalMode === 'sierpinski' ? 8 : 1, fractalZoomDirection = 1, fractalPanX = -0.743643887037151, fractalPanY = 0.13182590420533;
  let fractalTargetX = -0.743643887037151, fractalTargetY = 0.13182590420533;
  let fractalRot = 0, fractalLastCameraTime = 0;
  const vizParams = {
    sens: 2.5, zoomSpeed: 3, rotSpeed: 0, complexity: 0.4,
    trail: 0.05, brightness: 0.4, pulse: 0, sat: 0.3, density: 0.3, zoomSmooth: 0.01
  };
  try {
    const saved = JSON.parse(localStorage.getItem('gmt_params') || '{}');
    Object.assign(vizParams, saved);
  } catch (e) {}

  const FRACTAL_POIS = [
    [-0.75, 0.1], [-0.12, 0.75], [-1.25, 0.02], [0.28, 0.01],
    [-0.5, 0.56], [-0.8, 0.16], [0.35, -0.07], [-1.4, 0],
    [-0.1, 0.65], [-0.745, 0.113]
  ];

  function getVizColors() {
    const theme = document.documentElement.getAttribute('data-theme');
    if (theme === 'shift') {
      shiftHue = (shiftHue + 0.15 + bassSmooth * 0.5) % 360;
      const h2 = (shiftHue + 50) % 360;
      return { c1: 'hsl(' + (shiftHue | 0) + ', 85%, 58%)', c2: 'hsl(' + (h2 | 0) + ', 90%, 55%)' };
    }
    const style = getComputedStyle(document.documentElement);
    return {
      c1: style.getPropertyValue('--viz-color').trim() || '#8b5cf6',
      c2: style.getPropertyValue('--viz-color2').trim() || '#c084fc'
    };
  }

  function themeBgFade() {
    const theme = document.documentElement.getAttribute('data-theme');
    if (theme === 'light' || theme === 'ice') return 'rgba(238,242,247,0.28)';
    return 'rgba(5,5,10,0.22)';
  }

  function resizeCanvases() {
    const c = canvasL;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = window.innerHeight;
    c.width = Math.floor(w * dpr);
    c.height = Math.floor(h * dpr);
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    resizeFogCanvas();
  }

  function setAudioStatus(state, title) {
    const dot = document.getElementById('audioStatus');
    if (dot) {
      dot.classList.toggle('on', state === 'on' || state === 'beat');
      dot.classList.toggle('beat', state === 'beat');
      if (title) dot.title = title;
    }
  }

  async function connectStream(stream) {
    if (audioCtx) { try { await audioCtx.close(); } catch (e) {} }
    mediaStream = stream;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const source = audioCtx.createMediaStreamSource(stream);
    analyser = audioCtx.createAnalyser();

    // Больше разрешение по частотам и меньше внутреннее сглаживание:
    // так анализатор видит отдельные удары, а не только общую громкость.
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.18;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -18;
    source.connect(analyser);

    freqData = new Uint8Array(analyser.frequencyBinCount);
    timeData = new Uint8Array(analyser.fftSize);
    previousBassSpectrum = new Float32Array(analyser.frequencyBinCount);
    beatFluxFloor = 0.006;
    lastAudioFrameAt = performance.now();
    return true;
  }

  async function startTabAudio() {
    if (analyser && audioCtx && audioCtx.state !== 'closed') {
      if (audioCtx.state === 'suspended') await audioCtx.resume();
      setAudioStatus('on', 'Звук активен');
      return true;
    }
    try {
      setAudioStatus('on', 'Выбери эту вкладку и включи звук…');
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true, audio: true, preferCurrentTab: true
      });
      stream.getVideoTracks().forEach(function(t) { try { t.stop(); } catch (e) {} });
      if (!stream.getAudioTracks().length) {
        setAudioStatus('', 'Звук не передан');
        return false;
      }
      await connectStream(stream);
      setAudioStatus('on', 'Звук подключён');
      stream.getAudioTracks()[0].addEventListener('ended', function() {
        analyser = null;
        setAudioStatus('', 'Захват остановлен');
      });
      return true;
    } catch (e) {
      console.warn(e);
      setAudioStatus('', 'Доступ к звуку отклонён');
      return false;
    }
  }

  function readAudio() {
    const now = performance.now();
    const frameDelta = lastAudioFrameAt ? Math.min(0.08, Math.max(0.001, (now - lastAudioFrameAt) / 1000)) : 1 / 60;
    lastAudioFrameAt = now;

    // Плавно гасим все значения, если захват звука выключен.
    // Никакой искусственной «музыки» без реального аудиосигнала.
    if (!analyser || !freqData || !timeData || !audioCtx || audioCtx.state !== 'running') {
      const decay = Math.exp(-frameDelta * 7);
      bassSmooth *= decay;
      midSmooth *= decay;
      trebleSmooth *= decay;
      beatPulse *= Math.exp(-frameDelta * 8);
      window.__gmtMouthLevel = 0;
      const dot = document.getElementById('audioStatus');
      if (dot) dot.classList.remove('beat');
      return;
    }

    analyser.getByteFrequencyData(freqData);
    analyser.getByteTimeDomainData(timeData);

    // Делим спектр по реальным частотам, а не по произвольным долям массива.
    const binHz = audioCtx.sampleRate / analyser.fftSize;
    const bassStart = Math.max(1, Math.floor(35 / binHz));
    const bassEnd = Math.min(freqData.length, Math.ceil(165 / binHz));
    const midEnd = Math.min(freqData.length, Math.ceil(2200 / binHz));
    let bassSum = 0, midSum = 0, trebleSum = 0, bassFlux = 0;

    for (let i = bassStart; i < bassEnd; i++) {
      const value = freqData[i] / 255;
      bassSum += value;
      const previous = previousBassSpectrum ? previousBassSpectrum[i] : 0;
      bassFlux += Math.max(0, value - previous);
      if (previousBassSpectrum) previousBassSpectrum[i] = value;
    }
    for (let i = bassEnd; i < midEnd; i++) midSum += freqData[i] / 255;
    for (let i = midEnd; i < freqData.length; i++) trebleSum += freqData[i] / 255;

    const bass = bassEnd > bassStart ? bassSum / (bassEnd - bassStart) : 0;
    const mid = midEnd > bassEnd ? midSum / (midEnd - bassEnd) : 0;
    const treble = freqData.length > midEnd ? trebleSum / (freqData.length - midEnd) : 0;
    const flux = bassEnd > bassStart ? bassFlux / (bassEnd - bassStart) : 0;
    const sensitivity = Math.max(0.3, vizParams.sens);

    const bassTarget = Math.min(1, bass * sensitivity * 2.8);
    const midTarget = Math.min(1, mid * sensitivity * 2.2);
    const trebleTarget = Math.min(1, treble * sensitivity * 2.4);
    // Быстрая атака и более длинный спад сохраняют ритмическую форму сигнала.
    const attack = 1 - Math.exp(-frameDelta * 22);
    const release = 1 - Math.exp(-frameDelta * 5.5);
    bassSmooth += (bassTarget - bassSmooth) * (bassTarget > bassSmooth ? attack : release);
    midSmooth += (midTarget - midSmooth) * (midTarget > midSmooth ? attack : release);
    trebleSmooth += (trebleTarget - trebleSmooth) * (trebleTarget > trebleSmooth ? attack : release);

    let energy = 0;
    for (let i = 0; i < timeData.length; i++) {
      const sample = (timeData[i] - 128) / 128;
      energy += sample * sample;
    }
    energy = Math.sqrt(energy / timeData.length);
    // Передаём реальную громкость и середину спектра для морф-анимации челюсти 3D-головы.
    window.__gmtMouthLevel = Math.min(1, Math.pow(Math.min(1, energy * 5.0 + midSmooth * 1.05 + bassSmooth * 0.72), 0.72));

    const bassRise = bass - bassPrevious;
    const energyRise = energy - energyPrevious;
    bassPrevious = bass;
    energyPrevious = energy;

    // Spectral-flux onset detection: реагируем на резкое появление басовых
    // частот, а не на сам факт того, что музыка просто громкая.
    const adaptiveThreshold = Math.max(0.012, beatFluxFloor * 1.65);
    const beatOnset =
      (flux > adaptiveThreshold && bass > 0.018 && energy > 0.012) ||
      (bassRise > 0.018 && bass > 0.035 && energyRise > 0.0025);

    // Медленно подстраиваем порог под уровень конкретного трека.
    beatFluxFloor += (Math.min(0.08, flux) - beatFluxFloor) * (flux > beatFluxFloor ? 0.025 : 0.004);

    if (beatOnset && now - lastBeatAt > 185) {
      beatPulse = 1;
      lastBeatAt = now;
    } else {
      // Время-зависимый спад одинаков при 30, 60 и 144 FPS.
      beatPulse *= Math.exp(-frameDelta * 5.2);
    }

    const dot = document.getElementById('audioStatus');
    if (dot && analyser) {
      if (beatPulse > 0.28) dot.classList.add('beat');
      else dot.classList.remove('beat');
    }
  }
  // One-way zoom: the camera never pulls back or restarts.
  // Bass and detected beats briefly accelerate the forward movement.
  function updateFractalCamera(type) {
    const now = performance.now();
    const dt = fractalLastCameraTime
      ? Math.min(0.05, Math.max(0.001, (now - fractalLastCameraTime) / 1000))
      : 1 / 60;
    fractalLastCameraTime = now;

    const bass = Math.min(1, bassSmooth * vizParams.sens);
    const kick = Math.min(1, beatPulse * vizParams.pulse);
    const zoomRate = (0.32 + bass * 0.28 + kick * 0.45) * Math.max(0.1, vizParams.zoomSpeed);
    // Квадратные фракталы получают более широкий диапазон: 1x → 60x → 1x.
    const zoomLimit = (type === 'pythagoras' || type === 'carpet' || type === 'square_spiral' || type === 'hilbert' || type === 'vicsek' || type === 'gosper' || type === 'clifford' || type === 'dejong' || type === 'ikeda') ? 60 : 30;
    fractalZoom *= Math.exp(fractalZoomDirection * zoomRate * dt);
    if (fractalZoom >= zoomLimit) { fractalZoom = zoomLimit; fractalZoomDirection = -1; }
    else if (fractalZoom <= 1) { fractalZoom = 1; fractalZoomDirection = 1; }

    const t = now / 1000;
    if (type === 'julia') {
      fractalTargetX = 0;
      fractalTargetY = 0;
    } else if (type === 'burning') {
      fractalTargetX = -1.7443359375;
      fractalTargetY = -0.0000000001;
    } else if (type === 'mandelbrot') {
      fractalTargetX = -0.743643887037151 + Math.sin(t * 0.018) * 0.0008;
      fractalTargetY = 0.13182590420533 + Math.cos(t * 0.016) * 0.0008;
    }

    const smooth = Math.min(0.08, Math.max(0.008, vizParams.zoomSmooth * 0.8));
    fractalPanX += (fractalTargetX - fractalPanX) * smooth;
    fractalPanY += (fractalTargetY - fractalPanY) * smooth;
    fractalRot += (0.006 + midSmooth * 0.012 + kick * 0.025) * (0.75 + vizParams.rotSpeed * 0.75);
  }

  function applyProceduralZoom(ctx, anchorX, anchorY) {
    // Keep the selected fractal feature pinned to the same screen position.
    const zoom = Math.pow(fractalZoom, 0.12);
    ctx.translate(anchorX, anchorY);
    ctx.scale(zoom, zoom);
    ctx.translate(-anchorX, -anchorY);
  }

  function drawMandelbrotFamily(ctx, w, h, type, time) {
    fractalFrame++;
    const scale = 0.4 + Math.min(0.25, vizParams.complexity * 0.15);
    const cw = Math.max(160, Math.min(640, (w * scale) | 0));
    const ch = Math.max(120, Math.min(480, (h * scale) | 0));
    const maxIter = Math.floor((30 + Math.min(70, (Math.log10(fractalZoom + 1) * 16) | 0) + ((bassSmooth * 20) | 0)) * vizParams.complexity);
    if (!fractalOffscreen || fractalOffscreen.width !== cw || fractalOffscreen.height !== ch) {
      fractalOffscreen = document.createElement('canvas');
      fractalOffscreen.width = cw;
      fractalOffscreen.height = ch;
      fractalOffCtx = fractalOffscreen.getContext('2d', { alpha: true });
    }
    const img = fractalOffCtx.createImageData(cw, ch);
    const data = img.data;
    const jx = -0.4 + Math.sin(time * 0.11 + fractalRot) * 0.28 + bassSmooth * 0.05;
    const jy = 0.6 + Math.cos(time * 0.09) * 0.22;
    const cosR = Math.cos(fractalRot * 0.35);
    const sinR = Math.sin(fractalRot * 0.35);
    const aspect = cw / ch;
    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        let u = ((px / cw) - 0.5) * (3.0 / fractalZoom) * aspect;
        let v = ((py / ch) - 0.5) * (3.0 / fractalZoom);
        let x0 = u * cosR - v * sinR + fractalPanX;
        let y0 = u * sinR + v * cosR + fractalPanY;
        let x = 0, y = 0;
        if (type === 'julia') { x = x0; y = y0; x0 = jx; y0 = jy; }
        let iter = 0;
        while (x * x + y * y <= 4 && iter < maxIter) {
          let xt;
          if (type === 'burning') {
            xt = x * x - y * y + x0;
            y = Math.abs(2 * x * y) + y0;
            x = Math.abs(xt);
          } else {
            xt = x * x - y * y + x0;
            y = 2 * x * y + y0;
            x = xt;
          }
          iter++;
        }
        const i = (py * cw + px) * 4;
        if (iter >= maxIter) {
          data[i] = data[i + 1] = data[i + 2] = 0; data[i + 3] = 0;
        } else {
          const t = iter / maxIter;
          const wave = 0.5 + 0.5 * Math.sin(t * 12 + time * 2 + beatPulse * 3);
          data[i] = Math.min(255, (30 + t * 200 + wave * 40 + beatPulse * 50) | 0);
          data[i + 1] = Math.min(255, (20 + t * 90 + midSmooth * 100) | 0);
          data[i + 2] = Math.min(255, (60 + t * 220 + trebleSmooth * 80) | 0);
          data[i + 3] = (90 + t * 165) | 0;
        }
      }
    }
    fractalOffCtx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = Math.min(1, (0.65 + beatPulse * 0.2 * vizParams.pulse) * vizParams.brightness);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(fractalOffscreen, 0, 0, w, h);
    ctx.restore();
  }

  function drawSierpinski(ctx, w, h, c1, c2) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.55);
    ctx.rotate(fractalRot * 0.5);
    const sc = (0.9 + bassSmooth * 0.3) * Math.min(3, 1 + Math.log10(fractalZoom + 1) * 0.15) * (fractalFrame <= 1 ? 8 : 1);
    ctx.scale(sc, sc);
    applyProceduralZoom(ctx, 0, -h * 0.4);
    const pts = [[0, -h * 0.4], [-w * 0.4, h * 0.35], [w * 0.4, h * 0.35]];
    let x = 0, y = 0;
    for (let i = 0; i < Math.floor(8000 * vizParams.density); i++) {
      const p = pts[(Math.random() * 3) | 0];
      x = (x + p[0]) * 0.5; y = (y + p[1]) * 0.5;
      if (i < 30) continue;
      ctx.globalAlpha = 0.25 + beatPulse * 0.25;
      ctx.fillStyle = (i & 1) ? c1 : c2;
      ctx.fillRect(x, y, 1.2, 1.2);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawKoch(ctx, w, h, c1, c2) {
    function koch(x1, y1, x2, y2, depth) {
      if (depth === 0) { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); return; }
      const dx = x2 - x1, dy = y2 - y1;
      const xA = x1 + dx / 3, yA = y1 + dy / 3;
      const xB = x1 + 2 * dx / 3, yB = y1 + 2 * dy / 3;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const px = mx - dy * 0.288675 * (1 + bassSmooth * 0.25);
      const py = my + dx * 0.288675 * (1 + bassSmooth * 0.25);
      koch(x1, y1, xA, yA, depth - 1);
      koch(xA, yA, px, py, depth - 1);
      koch(px, py, xB, yB, depth - 1);
      koch(xB, yB, x2, y2, depth - 1);
    }
    ctx.save();
    ctx.translate(w * 0.5, h * 0.55);
    ctx.rotate(fractalRot * 0.4);
    const sc = 1 + Math.min(2, Math.log10(fractalZoom + 1) * 0.2) + bassSmooth * 0.2;
    ctx.scale(sc, sc);
    // The first Koch peak lies at y = 0.8w / (2√3).
    applyProceduralZoom(ctx, 0, w * 0.8 * 0.288675);
    ctx.strokeStyle = c1; ctx.globalAlpha = 0.65; ctx.lineWidth = 1;
    const kochDepth = Math.min(7, 4 + Math.floor(Math.log10(fractalZoom + 1) * 0.55));
    ctx.beginPath(); koch(-w * 0.4, 0, w * 0.4, 0, kochDepth); ctx.stroke();
    ctx.strokeStyle = c2; ctx.beginPath(); koch(-w * 0.35, -h * 0.15, w * 0.35, h * 0.15, kochDepth); ctx.stroke();
    ctx.restore(); ctx.globalAlpha = 1;
  }

  function drawDragon(ctx, w, h, c1) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(fractalRot);
    const sc = (0.8 + bassSmooth * 0.4) * (1 + Math.min(1.5, Math.log10(fractalZoom + 1) * 0.12));
    ctx.scale(sc, sc);
    // Follow the actual starting vertex of the dragon curve.
    applyProceduralZoom(ctx, -w * 0.1, 0);
    let x = -w * 0.1, y = 0, a = 0;
    const step = Math.min(w, h) * 0.007;
    let seq = [1];
    const dragonDepth = Math.min(14, 11 + Math.floor(Math.log10(fractalZoom + 1) * 0.45));
    for (let i = 0; i < dragonDepth; i++) seq = seq.concat([1], seq.map(function(v) { return -v; }).reverse());
    ctx.strokeStyle = c1; ctx.globalAlpha = 0.6 + beatPulse * 0.25; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y);
    const maxSeg = Math.min(seq.length, 12000);
    for (let i = 0; i < maxSeg; i++) {
      x += Math.cos(a) * step; y += Math.sin(a) * step;
      ctx.lineTo(x, y); a += seq[i] * Math.PI / 2;
    }
    ctx.stroke(); ctx.restore(); ctx.globalAlpha = 1;
  }

  function drawFern(ctx, w, h, c1, c2) {
    ctx.save();
    ctx.translate(w * 0.5, h * 0.92);
    ctx.rotate(Math.sin(fractalRot) * 0.3);
    const sc = (1 + bassSmooth * 0.35) * (1 + Math.min(1.2, Math.log10(fractalZoom + 1) * 0.1));
    ctx.scale(sc, sc);
    // Track the main fern stem, not empty space above its point cloud.
    applyProceduralZoom(ctx, 0, -h * 0.45);
    let x = 0, y = 0;
    for (let i = 0; i < Math.floor(9000 * vizParams.density); i++) {
      const r = Math.random();
      let nx, ny;
      if (r < 0.01) { nx = 0; ny = 0.16 * y; }
      else if (r < 0.86) { nx = 0.85 * x + 0.04 * y; ny = -0.04 * x + 0.85 * y + 1.6; }
      else if (r < 0.93) { nx = 0.2 * x - 0.26 * y; ny = 0.23 * x + 0.22 * y + 1.6; }
      else { nx = -0.15 * x + 0.28 * y; ny = 0.26 * x + 0.24 * y + 0.44; }
      x = nx; y = ny;
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = (i & 2) ? c1 : c2;
      ctx.fillRect(x * w * 0.09, -y * h * 0.09, 1.2, 1.2);
    }
    ctx.restore(); ctx.globalAlpha = 1;
  }

  function drawFractalBranch(ctx, x, y, angle, len, depth, maxDepth, color1, color2) {
    if (depth > maxDepth || len < 2) return;
    const x2 = x + Math.cos(angle) * len;
    const y2 = y + Math.sin(angle) * len;
    const t = depth / maxDepth;
    ctx.strokeStyle = t < 0.5 ? color1 : color2;
    ctx.globalAlpha = 0.35 + (1 - t) * 0.4 + beatPulse * 0.2;
    ctx.lineWidth = Math.max(0.6, (maxDepth - depth) * 0.7);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
    const spread = 0.45 + midSmooth * 0.5 + Math.sin(performance.now() / 800 + depth) * 0.1;
    const grow = 0.68 + bassSmooth * 0.12;
    drawFractalBranch(ctx, x2, y2, angle - spread, len * grow, depth + 1, maxDepth, color1, color2);
    drawFractalBranch(ctx, x2, y2, angle + spread, len * grow, depth + 1, maxDepth, color1, color2);
  }

  function projectTesseract(ctx, cx, cy, scale, angle, color) {
    const verts = [];
    for (let i = 0; i < 16; i++) {
      verts.push([(i & 1) ? 1 : -1, (i & 2) ? 1 : -1, (i & 4) ? 1 : -1, (i & 8) ? 1 : -1]);
    }
    const edges = [];
    for (let i = 0; i < 16; i++) {
      for (let j = i + 1; j < 16; j++) {
        let diff = 0;
        for (let k = 0; k < 4; k++) if (verts[i][k] !== verts[j][k]) diff++;
        if (diff === 1) edges.push([i, j]);
      }
    }
    const a = angle, b = angle * 0.7, c = angle * 1.3;
    const projected = verts.map(function(v) {
      let x = v[0], y = v[1], z = v[2], ww = v[3];
      let x1 = x * Math.cos(a) - ww * Math.sin(a);
      let w1 = x * Math.sin(a) + ww * Math.cos(a);
      let y1 = y * Math.cos(b) - z * Math.sin(b);
      let z1 = y * Math.sin(b) + z * Math.cos(b);
      let x2 = x1 * Math.cos(c) - z1 * Math.sin(c);
      let z2 = x1 * Math.sin(c) + z1 * Math.cos(c);
      const persp4 = 2.2 / (3.2 - w1);
      const persp3 = 2.5 / (3.5 - z2 * 0.4);
      return [cx + x2 * persp4 * scale * persp3, cy + y1 * persp4 * scale * persp3];
    });
    ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.globalAlpha = 0.55 + beatPulse * 0.35;
    ctx.beginPath();
    for (let e = 0; e < edges.length; e++) {
      const i = edges[e][0], j = edges[e][1];
      ctx.moveTo(projected[i][0], projected[i][1]);
      ctx.lineTo(projected[j][0], projected[j][1]);
    }
    ctx.stroke(); ctx.globalAlpha = 1;
  }



  // Фрактал Феникса: z(n+1)=z(n)^2+c+p*z(n-1).
  // Память предыдущего состояния создаёт характерные перистые спиральные границы.
  function drawPhoenixFractal(ctx, w, h, time) {
    const cw = Math.max(190, Math.min(500, (w * 0.4) | 0));
    const ch = Math.max(150, Math.min(380, (h * 0.4) | 0));
    if (!fractalOffscreen || fractalOffscreen.width !== cw || fractalOffscreen.height !== ch) {
      fractalOffscreen = document.createElement('canvas');
      fractalOffscreen.width = cw; fractalOffscreen.height = ch;
      fractalOffCtx = fractalOffscreen.getContext('2d', { alpha: true });
    }
    const image = fractalOffCtx.createImageData(cw, ch), data = image.data;
    const maxIter = Math.floor(30 + vizParams.complexity * 26 + bassSmooth * 10);
    const zoom = Math.pow(fractalZoom, 0.16), span = 2.15 / zoom;
    const aspect = cw / ch;
    const cr = -0.5 + Math.sin(time * 0.13) * 0.045;
    const ci = 0.02 + Math.cos(time * 0.11) * 0.035;
    const pr = -0.5 + Math.sin(time * 0.09) * 0.035;
    const pi = Math.cos(time * 0.1) * 0.025;
    for (let py=0; py<ch; py++) for (let px=0; px<cw; px++) {
      const x0=((px/cw)-0.5)*2*span*aspect, y0=((py/ch)-0.5)*2*span;
      let x=x0, y=y0, oldX=0, oldY=0, iter=0, mag=0;
      while(iter<maxIter && (mag=x*x+y*y)<64) {
        const nx=x*x-y*y+cr+pr*oldX-pi*oldY;
        const ny=2*x*y+ci+pr*oldY+pi*oldX;
        oldX=x; oldY=y; x=nx; y=ny; iter++;
      }
      const i=(py*cw+px)*4;
      if(iter===maxIter){data[i]=4;data[i+1]=7;data[i+2]=18;data[i+3]=255;}
      else {
        const smooth=iter+1-Math.log2(Math.max(1,Math.log2(Math.sqrt(Math.max(1,mag)))));
        const wave=0.5+0.5*Math.sin(smooth*0.42-time*1.8);
        data[i]=Math.min(255,24+smooth*4+wave*85);
        data[i+1]=Math.min(255,38+smooth*2.4+midSmooth*80);
        data[i+2]=Math.min(255,95+wave*140+trebleSmooth*65);
        data[i+3]=255;
      }
    }
    fractalOffCtx.putImageData(image,0,0);
    ctx.save();ctx.globalAlpha=Math.min(1,(0.88+beatPulse*0.12)*vizParams.brightness);
    ctx.drawImage(fractalOffscreen,0,0,w,h);ctx.restore();
  }

  // Аттрактор Де Йонга: непрерывное отображение плоскости в себя.
  // Траектория проходит миллионы близких орбит и постепенно проявляет тонкую геометрию.
  function drawDeJongAttractor(ctx,w,h,time,c1,c2) {
    const beat=Math.min(1,bassSmooth*vizParams.sens+beatPulse*vizParams.pulse);
    const a=1.4+Math.sin(time*0.17)*0.22, b=-2.3+Math.cos(time*0.13)*0.18;
    const c=2.4+Math.sin(time*0.11+1)*0.2, d=-2.1+Math.cos(time*0.19)*0.18;
    const count=Math.floor(42000*vizParams.density);
    let x=0.1,y=0.1;
    const points=new Float32Array(count*2);
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(let i=0;i<count;i++){
      const nx=Math.sin(a*y)-Math.cos(b*x);
      const ny=Math.sin(c*x)-Math.cos(d*y);
      x=nx;y=ny;points[i*2]=x;points[i*2+1]=y;
      if(i>40){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    }
    const spanX=Math.max(0.001,maxX-minX),spanY=Math.max(0.001,maxY-minY);
    const scale=Math.min(w*0.82/spanX,h*0.82/spanY)*(1+beat*0.025);
    ctx.save();ctx.translate(w/2,h/2);ctx.rotate(fractalRot*0.5+time*0.025);
    ctx.scale(Math.pow(fractalZoom,0.12),Math.pow(fractalZoom,0.12));
    ctx.globalCompositeOperation='lighter';
    for(let i=45;i<count;i+=2){
      const px=(points[i*2]-(minX+maxX)/2)*scale;
      const py=(points[i*2+1]-(minY+maxY)/2)*scale;
      ctx.fillStyle=(i%7<3)?c1:c2;
      ctx.globalAlpha=0.12+0.16*(0.5+0.5*Math.sin(time*2+i*0.0007))+beat*0.08;
      ctx.fillRect(px,py,1.15+beat,1.15+beat);
    }
    ctx.restore();ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  }

  // Аттрактор Икеды — дискретная нелинейная система с вращением,
  // зависящим от расстояния до центра: t = 0.4 - 6/(1+x²+y²).
  function drawIkedaAttractor(ctx,w,h,time,c1,c2) {
    const beat=Math.min(1,bassSmooth*vizParams.sens+beatPulse*vizParams.pulse);
    const u=0.88+Math.sin(time*0.12)*0.035+beat*0.012;
    const count=Math.floor(52000*vizParams.density);
    let x=0.12,y=0.08;
    const points=new Float32Array(count*2);
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(let i=0;i<count;i++){
      const t=0.4-6/(1+x*x+y*y);
      const ct=Math.cos(t),st=Math.sin(t);
      const nx=1+u*(x*ct-y*st),ny=u*(x*st+y*ct);
      x=nx;y=ny;points[i*2]=x;points[i*2+1]=y;
      if(i>80){minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
    }
    const spanX=Math.max(0.001,maxX-minX),spanY=Math.max(0.001,maxY-minY);
    const scale=Math.min(w*0.84/spanX,h*0.84/spanY);
    ctx.save();ctx.translate(w/2,h/2);ctx.rotate(-fractalRot*0.42+time*0.018);
    ctx.scale(Math.pow(fractalZoom,0.12)*(1+beat*0.02),Math.pow(fractalZoom,0.12)*(1+beat*0.02));
    ctx.globalCompositeOperation='lighter';
    for(let i=85;i<count;i+=2){
      const px=(points[i*2]-(minX+maxX)/2)*scale;
      const py=(points[i*2+1]-(minY+maxY)/2)*scale;
      const hue=(i*0.013+time*24)%360;
      ctx.fillStyle='hsl('+hue+',90%,65%)';
      ctx.globalAlpha=0.1+0.18*(0.5+0.5*Math.sin(i*0.002-time*2))+beat*0.08;
      ctx.fillRect(px,py,1.1+beat,1.1+beat);
    }
    ctx.restore();ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  }

  // Фрактал Ньютона для z³ - 1.
  // Каждый пиксель показывает, к какому из трёх комплексных корней
  // сходится метод Ньютона и сколько итераций ему для этого понадобилось.
  function drawNewtonFractal(ctx, w, h, time) {
    const cw = Math.max(180, Math.min(520, (w * 0.42) | 0));
    const ch = Math.max(140, Math.min(390, (h * 0.42) | 0));
    if (!fractalOffscreen || fractalOffscreen.width !== cw || fractalOffscreen.height !== ch) {
      fractalOffscreen = document.createElement('canvas');
      fractalOffscreen.width = cw;
      fractalOffscreen.height = ch;
      fractalOffCtx = fractalOffscreen.getContext('2d', { alpha: true });
    }
    const image = fractalOffCtx.createImageData(cw, ch);
    const data = image.data;
    const maxIter = Math.floor(18 + vizParams.complexity * 14 + bassSmooth * 8);
    const angle = time * 0.075 + fractalRot * 0.12;
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const zoom = Math.pow(fractalZoom, 0.16);
    const span = 2.8 / zoom;
    const aspect = cw / ch;
    const roots = [[1,0],[-0.5,0.8660254],[-0.5,-0.8660254]];
    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        const u = ((px / cw) * 2 - 1) * span * aspect;
        const v = (1 - (py / ch) * 2) * span;
        let x = (u * ca - v * sa) + Math.sin(time * 0.19) * 0.08;
        let y = u * sa + v * ca + Math.cos(time * 0.17) * 0.06;
        let iter = 0;
        for (; iter < maxIter; iter++) {
          const x2 = x * x, y2 = y * y;
          const denom = 3 * (x2 + y2) * (x2 + y2);
          if (denom < 1e-12) break;
          // z - (z³ - 1)/(3z²), вычисленный без комплексной библиотеки.
          const fRe = x * (x2 - 3 * y2) - 1;
          const fIm = y * (3 * x2 - y2);
          const dRe = 3 * (x2 - y2), dIm = 6 * x * y;
          x -= (fRe * dRe + fIm * dIm) / denom;
          y -= (fIm * dRe - fRe * dIm) / denom;
          if (x * x + y * y > 1e6) break;
          if (Math.min((x-1)*(x-1)+y*y, (x+0.5)*(x+0.5)+(y-0.8660254)*(y-0.8660254), (x+0.5)*(x+0.5)+(y+0.8660254)*(y+0.8660254)) < 0.000025) break;
        }
        let root = 0, nearest = Infinity;
        for (let r = 0; r < 3; r++) {
          const dx = x - roots[r][0], dy = y - roots[r][1];
          const dist = dx * dx + dy * dy;
          if (dist < nearest) { nearest = dist; root = r; }
        }
        const i = (py * cw + px) * 4;
        const glow = Math.max(0, 1 - iter / maxIter);
        const band = 0.72 + 0.28 * Math.sin(iter * 0.72 - time * 2.1 + root * 2.1);
        const palettes = [[70,205,255],[255,95,190],[170,255,105]];
        const p = palettes[root];
        data[i] = Math.min(255, p[0] * (0.28 + glow * 0.9) * band);
        data[i+1] = Math.min(255, p[1] * (0.28 + glow * 0.9) * band);
        data[i+2] = Math.min(255, p[2] * (0.28 + glow * 0.9) * band);
        data[i+3] = 235;
      }
    }
    fractalOffCtx.putImageData(image, 0, 0);
    ctx.save();
    ctx.globalAlpha = Math.min(1, (0.82 + beatPulse * 0.18) * vizParams.brightness);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fractalOffscreen, 0, 0, w, h);
    ctx.restore();
  }

  // Трикорн (Mandelbar): антиголоморфный аналог множества Мандельброта.
  // В каждом шаге используется сопряжение z перед возведением в квадрат.
  function drawTricorn(ctx, w, h, time) {
    const cw = Math.max(180, Math.min(520, (w * 0.42) | 0));
    const ch = Math.max(140, Math.min(390, (h * 0.42) | 0));
    if (!fractalOffscreen || fractalOffscreen.width !== cw || fractalOffscreen.height !== ch) {
      fractalOffscreen = document.createElement('canvas');
      fractalOffscreen.width = cw;
      fractalOffscreen.height = ch;
      fractalOffCtx = fractalOffscreen.getContext('2d', { alpha: true });
    }
    const image = fractalOffCtx.createImageData(cw, ch);
    const data = image.data;
    const maxIter = Math.floor(34 + vizParams.complexity * 24 + bassSmooth * 12);
    const zoom = Math.pow(fractalZoom, 0.18);
    const span = 2.25 / zoom;
    const aspect = cw / ch;
    const angle = fractalRot * 0.16 + time * 0.035;
    const ca = Math.cos(angle), sa = Math.sin(angle);
    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        const u = ((px / cw) - 0.5) * 2 * span * aspect;
        const v = ((py / ch) - 0.5) * 2 * span;
        const cx = u * ca - v * sa - 0.25 + Math.sin(time * 0.12) * 0.08;
        const cy = u * sa + v * ca + Math.cos(time * 0.1) * 0.06;
        let x = 0, y = 0, iter = 0, mag2 = 0;
        while (iter < maxIter && (mag2 = x*x + y*y) < 256) {
          const nx = x*x - y*y + cx;
          y = -2*x*y + cy;
          x = nx;
          iter++;
        }
        const i = (py * cw + px) * 4;
        if (iter === maxIter) {
          data[i] = 5; data[i+1] = 7; data[i+2] = 18; data[i+3] = 255;
        } else {
          const smooth = iter + 1 - Math.log2(Math.max(1, Math.log2(Math.sqrt(mag2))));
          const wave = 0.5 + 0.5 * Math.sin(smooth * 0.34 - time * 2.4 + beatPulse * 3);
          data[i] = Math.min(255, 28 + wave * 85 + smooth * 3.2);
          data[i+1] = Math.min(255, 42 + wave * 105 + midSmooth * 70);
          data[i+2] = Math.min(255, 105 + wave * 145 + trebleSmooth * 55);
          data[i+3] = 255;
        }
      }
    }
    fractalOffCtx.putImageData(image, 0, 0);
    ctx.save();
    ctx.globalAlpha = Math.min(1, (0.88 + beatPulse * 0.12) * vizParams.brightness);
    ctx.drawImage(fractalOffscreen, 0, 0, w, h);
    ctx.restore();
  }

  // Аттрактор Клиффорда — хаотическая динамическая система на плоскости.
  // Небольшие изменения коэффициентов перестраивают весь рисунок,
  // а музыкальные импульсы мягко модулируют его параметры.
  function drawCliffordAttractor(ctx, w, h, time, c1, c2) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const a = -1.4 + Math.sin(time * 0.17) * 0.12 + beat * 0.035;
    const b = 1.6 + Math.cos(time * 0.13) * 0.10;
    const c = 1.0 + Math.sin(time * 0.11 + 1.7) * 0.12;
    const d = 0.7 + Math.cos(time * 0.19 + 0.5) * 0.10;
    const count = Math.floor(18000 * vizParams.density);
    const points = [];
    let x = 0.13, y = 0.17;
    for (let i = 0; i < count; i++) {
      const nx = Math.sin(a * y) + c * Math.cos(a * x);
      const ny = Math.sin(b * x) + d * Math.cos(b * y);
      x = nx; y = ny;
      if (i > 30) points.push([x, y, i]);
    }
    const scale = Math.min(w, h) * (0.205 + beat * 0.012);
    const angle = fractalRot * 0.65 + time * 0.035;
    const ca = Math.cos(angle), sa = Math.sin(angle);
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(angle);
    const zoom = Math.pow(fractalZoom, 0.12);
    ctx.scale(zoom, zoom);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = Math.max(0.7, Math.min(w,h) * 0.0012);
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const px = points[i][0] * scale, py = points[i][1] * scale;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = c1;
    ctx.globalAlpha = 0.18 + beat * 0.16;
    ctx.stroke();
    // Отдельные световые точки выявляют плотные орбиты аттрактора.
    const stride = 7;
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i];
      const px = p[0] * scale, py = p[1] * scale;
      ctx.fillStyle = (i / stride | 0) % 2 ? c1 : c2;
      ctx.globalAlpha = 0.12 + 0.22 * (0.5 + 0.5 * Math.sin(time * 2 + i * 0.003)) + beat * 0.12;
      ctx.fillRect(px, py, 1.3 + beat * 1.2, 1.3 + beat * 1.2);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  // Три новых квадратных фрактала. Каждый кадр строится заново,
  // поэтому вращение и музыкальные импульсы остаются плавными.

  function drawPythagorasTree(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    ctx.save();
    // Ствол находится чуть ниже центра, а ветви растут вверх.
    // Мягкая степень зума сохраняет всё дерево в пределах экрана даже на 60x.
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(fractalRot * 0.42);
    const zoom = Math.pow(fractalZoom, 0.12);
    ctx.scale(zoom, zoom);
    ctx.translate(0, h * 0.18);
    const scale = Math.min(w, h) * (0.145 + beat * 0.008);
    // Не отражаем Y: отрицательные координаты ветвей должны идти вверх по экрану.
    ctx.scale(scale, scale);

    function branch(x, y, size, angle, depth) {
      if (depth <= 0 || size < 0.018) return;
      const sway = Math.sin(time * 1.3 + depth * 0.7) * 0.035;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle + sway + beat * 0.035);
      const hue = depth % 2 ? c1 : c2;
      ctx.fillStyle = hue;
      ctx.strokeStyle = hue;
      ctx.globalAlpha = 0.28 + (depth / 8) * 0.5 + beatPulse * 0.12;
      ctx.lineWidth = 0.012;
      ctx.fillRect(-size / 2, -size, size, size);
      ctx.strokeRect(-size / 2, -size, size, size);
      const next = size * (0.69 + beat * 0.025);
      // Ветви выходят из двух верхних углов квадрата.
      branch(-size * 0.18, -size, next, -0.62 - midSmooth * 0.16, depth - 1);
      branch(size * 0.18, -size, next, 0.62 + midSmooth * 0.16, depth - 1);
      ctx.restore();
    }

    // Ствол и две расходящиеся ветви образуют настоящий рекурсивный фрактал.
    branch(0, 0, 0.34, 0, 8);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawSierpinskiCarpet(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const size = Math.min(w, h) * (0.82 + beat * 0.035);
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(fractalRot * -0.9);
    const zoom = Math.pow(fractalZoom, 0.32);
    const beatScale = 1 + beat * 0.045;
    ctx.scale(zoom * beatScale, zoom * beatScale);

    function carpet(x, y, side, depth, phase) {
      if (depth <= 0 || side < 2) return;
      const cell = side / 3;
      const shimmer = 0.72 + 0.28 * Math.sin(time * 2.4 + phase + beatPulse * 5);
      // Центральная ячейка вырезается, восемь оставшихся рекурсивно делятся.
      ctx.globalAlpha = (0.34 + depth * 0.095) * shimmer;
      ctx.fillStyle = (depth + phase) % 2 ? c1 : c2;
      ctx.fillRect(x + cell, y + cell, cell, cell);
      if (depth === 1) return;
      for (let gy = 0; gy < 3; gy++) {
        for (let gx = 0; gx < 3; gx++) {
          if (gx === 1 && gy === 1) continue;
          carpet(x + gx * cell, y + gy * cell, cell, depth - 1, phase + gx * 2 + gy * 3);
        }
      }
    }

    carpet(-size / 2, -size / 2, size, 4, 0);
    // Тонкая внешняя рамка подчёркивает форму и тоже вращается вместе с узором.
    ctx.globalAlpha = 0.7;
    ctx.strokeStyle = c2;
    ctx.lineWidth = Math.max(1, size * 0.003);
    ctx.strokeRect(-size / 2, -size / 2, size, size);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawSquareSpiral(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const maxSide = Math.min(w, h) * (0.9 + beat * 0.06);
    const turns = 34;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(fractalRot * 1.35);
    const zoom = Math.pow(fractalZoom, 0.32);
    const beatScale = 1 + beat * 0.06;
    ctx.scale(zoom * beatScale, zoom * beatScale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Непрерывная квадратная спираль: каждый виток постепенно раскрывается наружу.
    for (let layer = 0; layer < 3; layer++) {
      const direction = layer % 2 ? -1 : 1;
      const phase = time * (0.35 + layer * 0.08) * direction;
      ctx.beginPath();
      for (let i = 0; i <= turns * 4; i++) {
        const segment = i % 4;
        const ring = Math.floor(i / 4);
        const progress = (ring + segment / 4) / turns;
        const radius = 4 + progress * maxSide * 0.48;
        const angle = segment * Math.PI / 2 + phase + (layer * Math.PI / 6);
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = layer === 1 ? c2 : c1;
      ctx.globalAlpha = 0.32 + layer * 0.17 + beatPulse * 0.12;
      ctx.lineWidth = Math.max(1, Math.min(w, h) * (0.0015 + layer * 0.00045));
      ctx.stroke();
    }

    // Светящиеся узлы пробегают по спирали в такт басу.
    for (let i = 0; i < 48; i++) {
      const p = (i / 48 + time * (0.045 + beat * 0.025)) % 1;
      const radius = 8 + p * maxSide * 0.48;
      const angle = p * Math.PI * turns * 2 + time * 0.8;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      ctx.globalAlpha = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(time * 5 + i)) + beatPulse * 0.12;
      ctx.fillStyle = i % 2 ? c1 : c2;
      const dot = 1.5 + beat * 2.8;
      ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Кривая Гильберта: непрерывный самопересекающийся путь с плавным вращением.
  function drawHilbert(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const depth = 6;
    const points = [];
    function hilbert(level, x0, y0, xi, xj, yi, yj) {
      if (level <= 0) {
        points.push([x0 + (xi + yi) / 2, y0 + (xj + yj) / 2]);
        return;
      }
      hilbert(level - 1, x0, y0, yi / 2, yj / 2, xi / 2, xj / 2);
      hilbert(level - 1, x0 + xi / 2, y0 + xj / 2, xi / 2, xj / 2, yi / 2, yj / 2);
      hilbert(level - 1, x0 + xi / 2 + yi / 2, y0 + xj / 2 + yj / 2, xi / 2, xj / 2, yi / 2, yj / 2);
      hilbert(level - 1, x0 + xi / 2 + yi, y0 + xj / 2 + yj, -yi / 2, -yj / 2, -xi / 2, -xj / 2);
    }
    hilbert(depth, 0, 0, 1, 0, 0, 1);
    const side = Math.min(w, h) * 0.76;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(fractalRot * 0.7 + Math.sin(time * 0.3) * 0.08);
    const z = Math.pow(fractalZoom, 0.12);
    ctx.scale(z * (1 + beat * 0.035), z * (1 + beat * 0.035));
    ctx.translate(-side / 2, -side / 2);
    ctx.beginPath();
    points.forEach((p, i) => {
      const x = p[0] * side, y = p[1] * side;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = c1;
    ctx.lineWidth = Math.max(1, side * 0.0025);
    ctx.globalAlpha = 0.7 + beatPulse * 0.2;
    ctx.stroke();
    // Бегущий световой маркер подчёркивает непрерывность кривой.
    const marker = Math.floor((time * 90) % points.length);
    const mp = points[marker];
    ctx.fillStyle = c2;
    ctx.globalAlpha = 0.9;
    ctx.beginPath(); ctx.arc(mp[0] * side, mp[1] * side, 3 + beat * 3, 0, Math.PI * 2); ctx.fill();
    ctx.restore(); ctx.globalAlpha = 1;
  }

  // Фрактал Виксека: центральный квадрат и четыре угловые копии на каждом уровне.
  function drawVicsek(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const size = Math.min(w, h) * 0.78;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(fractalRot * 0.85 + time * 0.025);
    const z = Math.pow(fractalZoom, 0.12);
    ctx.scale(z * (1 + beat * 0.04), z * (1 + beat * 0.04));
    function cell(x, y, side, level, phase) {
      const shimmer = 0.72 + 0.28 * Math.sin(time * 3 + phase + beatPulse * 4);
      ctx.globalAlpha = (0.42 + level * 0.12) * shimmer;
      ctx.fillStyle = (level + phase) % 2 ? c1 : c2;
      ctx.fillRect(x - side / 2, y - side / 2, side, side);
      if (level <= 0) return;
      const next = side / 3;
      const offset = side * 2 / 3;
      cell(x, y, next, level - 1, phase + 1);
      cell(x - offset, y - offset, next, level - 1, phase + 2);
      cell(x + offset, y - offset, next, level - 1, phase + 3);
      cell(x - offset, y + offset, next, level - 1, phase + 4);
      cell(x + offset, y + offset, next, level - 1, phase + 5);
    }
    cell(0, 0, size, 3, 0);
    ctx.restore(); ctx.globalAlpha = 1;
  }

  // Кривая Госпера: шестиугольная рекурсивная лента с вращающимися цветными слоями.
  function drawGosper(ctx, w, h, c1, c2, time) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    let commands = 'A';
    for (let d = 0; d < 4; d++) {
      let next = '';
      for (const ch of commands) {
        if (ch === 'A') next += 'A-B--B+A++AA+B-';
        else if (ch === 'B') next += '+A-BB--B-A++A+B';
        else next += ch;
      }
      commands = next;
    }
    const step = Math.min(w, h) * 0.76 / Math.sqrt(commands.length);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(fractalRot * 0.65 + Math.sin(time * 0.22) * 0.1);
    const z = Math.pow(fractalZoom, 0.12);
    ctx.scale(z * (1 + beat * 0.035), z * (1 + beat * 0.035));
    let x = 0, y = 0, angle = 0;
    const coords = [[x, y]];
    for (const ch of commands) {
      if (ch === 'A' || ch === 'B') {
        x += Math.cos(angle) * step;
        y += Math.sin(angle) * step;
        coords.push([x, y]);
      } else if (ch === '+') angle += Math.PI / 3;
      else if (ch === '-') angle -= Math.PI / 3;
    }
    const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const fit = Math.min(1, Math.min(w * 0.72 / Math.max(1, maxX - minX), h * 0.72 / Math.max(1, maxY - minY)));
    ctx.scale(fit, fit);
    ctx.translate(-(minX + maxX) / 2, -(minY + maxY) / 2);
    ctx.beginPath();
    coords.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
    ctx.strokeStyle = c1;
    ctx.lineWidth = Math.max(0.8, step * 0.18);
    ctx.globalAlpha = 0.72 + beatPulse * 0.18;
    ctx.stroke();
    ctx.restore(); ctx.globalAlpha = 1;
  }


  // Шесть независимых кадров текстур: каждая грань получает собственную
  // скорость вращения, фазу и цветовой сдвиг.
  const cubeFaceTextures = Array.from({ length: 6 }, function() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 384;
    return canvas;
  });

  // Переносит текстуру на перспективный треугольник через аффинное преобразование.
  function drawTextureTriangle(ctx, texture, src, dst) {
    const x0=src[0][0], y0=src[0][1], x1=src[1][0], y1=src[1][1], x2=src[2][0], y2=src[2][1];
    const u0=dst[0][0], v0=dst[0][1], u1=dst[1][0], v1=dst[1][1], u2=dst[2][0], v2=dst[2][1];
    const den=x0*(y1-y2)+x1*(y2-y0)+x2*(y0-y1);
    if (Math.abs(den)<0.00001) return;
    const a=(u0*(y1-y2)+u1*(y2-y0)+u2*(y0-y1))/den;
    const c=(u0*(x2-x1)+u1*(x0-x2)+u2*(x1-x0))/den;
    const e=(u0*(x1*y2-x2*y1)+u1*(x2*y0-x0*y2)+u2*(x0*y1-x1*y0))/den;
    const b=(v0*(y1-y2)+v1*(y2-y0)+v2*(y0-y1))/den;
    const d=(v0*(x2-x1)+v1*(x0-x2)+v2*(x1-x0))/den;
    const f=(v0*(x1*y2-x2*y1)+v1*(x2*y0-x0*y2)+v2*(x0*y1-x1*y0))/den;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(u0,v0); ctx.lineTo(u1,v1); ctx.lineTo(u2,v2); ctx.closePath();
    ctx.clip();
    ctx.transform(a,b,c,d,e,f);
    ctx.drawImage(texture,0,0);
    ctx.restore();
  }

  function drawTextureOnCubeFace(ctx, texture, points) {
    const s=texture.width;
    const source=[[0,0],[s,0],[s,s],[0,s]];
    // Два треугольника точно заполняют четырёхугольник с перспективой.
    drawTextureTriangle(ctx,texture,[source[0],source[1],source[2]],[points[0],points[1],points[2]]);
    drawTextureTriangle(ctx,texture,[source[0],source[2],source[3]],[points[0],points[2],points[3]]);
  }

  function updateCubeFaceTexture(texture, source, faceIndex, time, beat, dimension) {
    const c=texture.getContext('2d'), s=texture.width;
    const speed=[0.31,-0.24,0.42,-0.36,0.19,-0.47][faceIndex];
    const phase=faceIndex*Math.PI/3;
    const zoom=1.04+Math.sin(time*0.8+phase)*0.12+beat*0.035;
    c.clearRect(0,0,s,s);
    c.save();
    c.translate(s/2,s/2);
    // Каждая сторона крутит собственный экземпляр анимации независимо.
    c.rotate(time*speed+phase+(dimension==='6d'?Math.sin(time*0.55+phase)*0.28:0));
    c.scale(zoom,zoom);
    c.globalAlpha=0.98;
    c.filter='hue-rotate('+Math.round(faceIndex*53+Math.sin(time+phase)*24)+'deg) saturate(1.25) contrast(1.08)';
    c.drawImage(source, -s/2, -s/2, s, s);
    c.filter='none';
    c.restore();
    // Белый движущийся блик удалён: поверхность грани сохраняет чистые цвета текстуры.
  }

  // Превращает уже нарисованный фрактал в объёмную композицию.
  // 3D строится из перспективных слоёв-экструзии, 4D — из вращающихся срезов
  // дополнительной оси W. Все слои двигаются непрерывно и усиливаются басом.
  function renderFractalDimension(ctx, source, w, h, time, c1, c2) {
    const beat = Math.min(1, bassSmooth * vizParams.sens + beatPulse * vizParams.pulse);
    const cx = w * 0.5, cy = h * 0.5;
    const pulse = 1 + beat * 0.025;
    ctx.save();
    ctx.translate(cx, cy);
    if (fractalDimension === '5d' || fractalDimension === '6d') {
      // 5D: куб с шестью живыми текстурированными гранями. 6D: та же
      // геометрия дополнительно вращается в плоскостях с осью W.
      const angle = time * 0.42 + fractalRot * 0.2;
      const size = Math.min(w, h) * (0.28 + beat * 0.018);
      const vertices = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const faces = [[0,1,2,3],[4,7,6,5],[0,4,5,1],[3,2,6,7],[0,3,7,4],[1,5,6,2]];
      const projected = vertices.map(function(v) {
        let x=v[0], y=v[1], z=v[2];
        let ww = fractalDimension === '6d' ? (v[0]*v[1]*v[2]) : 0;
        if (fractalDimension === '6d') {
          const rw = ww*Math.cos(angle*0.73)-x*Math.sin(angle*0.73); x = x*Math.cos(angle*0.73)+ww*Math.sin(angle*0.73); ww=rw;
          const rw2 = ww*Math.cos(angle*0.51)-y*Math.sin(angle*0.51); y = y*Math.cos(angle*0.51)+ww*Math.sin(angle*0.51); ww=rw2;
          const rw3 = ww*Math.cos(angle*0.37)-z*Math.sin(angle*0.37); z = z*Math.cos(angle*0.37)+ww*Math.sin(angle*0.37); ww=rw3;
        }
        const ry=y*Math.cos(angle*0.8)-z*Math.sin(angle*0.8); z=y*Math.sin(angle*0.8)+z*Math.cos(angle*0.8); y=ry;
        const rx=x*Math.cos(angle)-z*Math.sin(angle); z=x*Math.sin(angle)+z*Math.cos(angle); x=rx;
        const persp=2.8/(3.8-z-ww*0.42);
        return [x*size*persp,y*size*persp,z,persp];
      });
      const ordered=faces.map(function(face,index){
        const pts=face.map(i=>projected[i]);
        return {pts:pts,index:index,depth:pts.reduce((a,p)=>a+p[2],0)/4};
      }).sort((a,b)=>a.depth-b.depth);
      ordered.forEach(function(face){
        const faceIndex=face.index;
        const texture=cubeFaceTextures[faceIndex];
        updateCubeFaceTexture(texture,source,faceIndex,time,beat,fractalDimension);
        const pts=face.pts;
        // Текстура проецируется на оба треугольника грани, поэтому перспектива
        // и вращение куба деформируют её как настоящую натянутую поверхность.
        drawTextureOnCubeFace(ctx,texture,pts);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0][0],pts[0][1]);
        for(let i=1;i<pts.length;i++) ctx.lineTo(pts[i][0],pts[i][1]);
        ctx.closePath();
        ctx.strokeStyle=faceIndex%2?c2:c1;
        ctx.lineWidth=Math.max(1.5,Math.min(w,h)*0.0025);
        ctx.globalAlpha=0.78+beat*0.2;
        ctx.shadowColor=faceIndex%2?c2:c1;
        ctx.shadowBlur=0;
        ctx.stroke();
        ctx.restore();
      });
    } else if (fractalDimension === '3d') {
      const angle = time * 0.34 + fractalRot * 0.18;
      const depth = 12;
      // Тёмные боковые грани создают ощущение толщины, а передняя плоскость наклоняется.
      for (let i = depth; i >= 1; i--) {
        const t = i / depth;
        const drift = t * (18 + beat * 15) * (window.devicePixelRatio || 1);
        ctx.save();
        ctx.globalAlpha = 0.10 + (1 - t) * 0.16;
        ctx.translate(Math.cos(angle) * drift, Math.sin(angle) * drift);
        ctx.transform(1, Math.sin(angle) * 0.12, Math.cos(angle) * 0.12, 0.88, 0, 0);
        ctx.scale(0.94 + t * 0.06, 0.94 + t * 0.06);
        ctx.drawImage(source, -cx, -cy, w, h);
        ctx.restore();
      }
      ctx.save();
      ctx.globalAlpha = 0.95;
      ctx.transform(1, Math.sin(angle) * 0.12, Math.cos(angle) * 0.12, 0.88, 0, 0);
      ctx.scale(pulse, pulse);
      ctx.shadowColor = c1;
      ctx.shadowBlur = 18 + beat * 24;
      ctx.drawImage(source, -cx, -cy, w, h);
      ctx.restore();
      // Рёбра по краям подчёркивают глубину 3D-плоскости.
      ctx.globalAlpha = 0.48 + beat * 0.2;
      ctx.strokeStyle = c2;
      ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.0015);
      ctx.strokeRect(-cx + 2, -cy + 2, w - 4, h - 4);
    } else {
      const slices = 13;
      const spin = time * 0.42 + fractalRot * 0.22;
      for (let i = slices - 1; i >= 0; i--) {
        const u = i / (slices - 1) * 2 - 1;
        const a = spin + u * Math.PI * 0.72;
        const wAxis = Math.sin(a);
        const zAxis = Math.cos(a);
        const perspective = 0.72 + (zAxis + 1) * 0.15;
        const sx = (0.72 + Math.abs(wAxis) * 0.28) * perspective * pulse;
        const sy = (0.72 + zAxis * 0.12) * perspective;
        ctx.save();
        ctx.globalAlpha = 0.045 + (1 - Math.abs(u)) * 0.13 + beat * 0.035;
        ctx.translate(Math.sin(a * 1.7) * w * 0.075, Math.cos(a) * h * 0.055);
        ctx.rotate(Math.sin(a) * 0.24 + time * 0.08);
        ctx.transform(1, Math.sin(a) * 0.18, Math.cos(a) * 0.22, 1, 0, 0);
        ctx.scale(sx, sy);
        ctx.drawImage(source, -cx, -cy, w, h);
        ctx.restore();
      }
      // Центральный срез остаётся ярким, а орбита остальных срезов показывает четвёртое измерение.
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.rotate(Math.sin(spin) * 0.08);
      ctx.scale(0.88 * pulse, 0.88 * pulse);
      ctx.shadowColor = c2;
      ctx.shadowBlur = 22 + beat * 26;
      ctx.drawImage(source, -cx, -cy, w, h);
      ctx.restore();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = c1;
      ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.0012);
      ctx.beginPath();
      ctx.ellipse(0, 0, w * (0.28 + 0.04 * Math.sin(spin)), h * 0.18, spin * 0.35, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Отдельный режим процедурных эффектов. Все формы строятся математически
  // каждый кадр, без заранее подготовленных изображений.
  const ALLOWED_EFFECTS = ['fractals','aurora','orbitals','plasma','attractor','interference','magnetic','mobius','gyroid','knot','voronoi','coral','hyperflower','klein','supernova','turbulence','quantum','harmonics','icefield','schwarz','cellular','menger','quasar','exoplanets','lensing','penrose','topography','pulsar','nebula','wormhole','quasiworld','hyperbolic','substitution','cellularLife','projection5d'];
  let effectMode = ALLOWED_EFFECTS.includes(localStorage.getItem('gmt_effect'))
    ? localStorage.getItem('gmt_effect') : 'fractals';

  // Автосмена проходит по каждому процедурному эффекту и по всем сочетаниям
  // фрактальных фигур с размерностями 2D–6D. Сцена не перезапускается:
  // предыдущий кадр мягко растворяется поверх новой анимации.
  const AUTO_EFFECT_KEY = 'gmt_auto_effects';
  const AUTO_EFFECT_INTERVAL = 18000;
  const AUTO_EFFECT_FADE = 2800;
  let autoEffectsEnabled = localStorage.getItem(AUTO_EFFECT_KEY) !== 'false';
  let autoEffectTimer = null;
  let effectTransitionCanvas = null;
  let effectTransitionStarted = 0;
  let effectTransitionActive = false;

  // Предыдущая сцена продолжает отрисовываться на отдельном canvas,
  // поэтому во время перехода мы смешиваем два живых потока кадров.
  function captureEffectTransition() {
    const source = document.getElementById('vizBg');
    if (!source) return;
    if (!effectTransitionCanvas) effectTransitionCanvas = document.createElement('canvas');
    effectTransitionCanvas.width = source.width;
    effectTransitionCanvas.height = source.height;
    // Начинаем с текущего изображения, чтобы не было даже одного пустого кадра.
    effectTransitionCanvas.getContext('2d').drawImage(source, 0, 0);

    // Переменные сцены объявлены внутри замыкания, поэтому сохраняем их явно.
    effectTransitionScene = {
      effectMode, fractalMode, fractalDimension, shapeMode, fractalFrame,
      fractalZoom, fractalZoomDirection, fractalPanX, fractalPanY,
      fractalTargetX, fractalTargetY, fractalRot, fractalLastCameraTime,
      tesseractAngle, shiftHue,
      dimensionCanvas: document.createElement('canvas'),
      fractalOffscreen: null,
      fractalOffCtx: null
    };
    effectTransitionScene.dimensionCanvas.width = source.width;
    effectTransitionScene.dimensionCanvas.height = source.height;
    effectTransitionScene.dimensionCtx = effectTransitionScene.dimensionCanvas.getContext('2d');
    effectTransitionStarted = performance.now();
    effectTransitionActive = true;
  }

  function buildAutoEffectPlaylist() {
    const playlist = ALLOWED_EFFECTS.filter(effect => effect !== 'fractals')
      .map(effect => ({ effect }));
    const fractals = Array.from(document.querySelectorAll('[data-fractal]'))
      .map(button => button.dataset.fractal);
    const dimensions = ['2d', '3d', '4d', '5d', '6d'];
    fractals.forEach(fractal => dimensions.forEach(dimension => {
      playlist.push({ effect: 'fractals', fractal, dimension });
    }));
    return playlist;
  }

  function setAutoEffects(enabled) {
    autoEffectsEnabled = enabled;
    localStorage.setItem(AUTO_EFFECT_KEY, String(enabled));
    const button = document.getElementById('autoEffectsToggle');
    if (button) {
      button.classList.toggle('active', enabled);
      button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      button.textContent = 'Автосмена';
      button.title = enabled ? 'Автоматическая смена эффектов включена' : 'Включить автоматическую смену эффектов';
    }
    if (autoEffectTimer) clearInterval(autoEffectTimer);
    autoEffectTimer = null;
    if (enabled) {
      autoEffectTimer = setInterval(() => {
        const items = buildAutoEffectPlaylist();
        if (!items.length) return;

        // Каждый раз выбираем случайный эффект из всего списка.
        // Текущую комбинацию исключаем, чтобы переход не мог выбрать её же.
        const alternatives = items.filter(item =>
          item.effect !== effectMode ||
          (item.effect === 'fractals' &&
            (item.fractal !== fractalMode || item.dimension !== fractalDimension))
        );
        if (!alternatives.length) return;
        const next = alternatives[Math.floor(Math.random() * alternatives.length)];
        captureEffectTransition();
        effectMode = next.effect;
        localStorage.setItem('gmt_effect', effectMode);
        if (next.effect === 'fractals') {
          fractalMode = next.fractal;
          localStorage.setItem('gmt_fractal', fractalMode);
          setFractalDimension(next.dimension);
          fractalZoom = fractalMode === 'sierpinski' ? 8 : 1;
          fractalZoomDirection = 1;
          fractalFrame = 0;
          fractalLastCameraTime = 0;
        }
        updateEffectButtons();
        document.querySelectorAll('[data-fractal]').forEach(button =>
          button.classList.toggle('active', button.dataset.fractal === fractalMode));
      }, AUTO_EFFECT_INTERVAL);
    }
  }

  function renderEffectTransition(ctx, w, h) {
    if (!effectTransitionActive || !effectTransitionCanvas) return;
    const progress = Math.min(1, (performance.now() - effectTransitionStarted) / AUTO_EFFECT_FADE);
    // Снимок старой сцены не может продолжить собственную симуляцию,
    // поэтому во время растворения ему задаётся непрерывное движение:
    // плавное приближение, лёгкий поворот и дрейф без резких рывков.
    const elapsed = (performance.now() - effectTransitionStarted) / 1000;
    const fade = 1 - (progress * progress * (3 - 2 * progress));
    const cx = w * 0.5;
    const cy = h * 0.5;
    const driftX = Math.sin(elapsed * 1.7) * w * 0.009;
    const driftY = Math.cos(elapsed * 1.35) * h * 0.009;
    const scale = 1 + progress * 0.055 + Math.sin(elapsed * 1.1) * 0.008;
    const rotation = Math.sin(elapsed * 0.9) * 0.018 + progress * 0.018;

    ctx.save();
    ctx.globalAlpha = fade;
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(cx + driftX, cy + driftY);
    ctx.rotate(rotation);
    ctx.scale(scale, scale);
    ctx.drawImage(effectTransitionCanvas, -cx, -cy, w, h);
    ctx.restore();
    if (progress >= 1) {
      effectTransitionActive = false;
      effectTransitionCanvas.width = 1;
      effectTransitionCanvas.height = 1;
    }
  }

  // Кэш пространственных коэффициентов квазикристалла. Пересчитывается
  // только при изменении размеров canvas, а не на каждом кадре анимации.
  let quasiworldCache = null;

  function drawProceduralEffect(ctx, w, h, time, c1, c2) {
    const cx = w * 0.5, cy = h * 0.5;
    // Новые шесть режимов получают отдельную усиленную шкалу реакции.
    // readAudio уже учитывает чувствительность микрофона/вкладки в bassSmooth,
    // поэтому здесь усиливаем сигнал без повторного умножения на sens.
    const strongAudio = ['klein','supernova','turbulence','quantum','harmonics','icefield','schwarz','cellular','menger','quasar','exoplanets','lensing','penrose','topography','pulsar','nebula','wormhole','quasiworld','hyperbolic','substitution','cellularLife','projection5d'].includes(effectMode);
    const bass = Math.min(1, bassSmooth * (strongAudio ? 2.8 : vizParams.sens));
    const mid = Math.min(1, midSmooth * (strongAudio ? 2.6 : vizParams.sens));
    const treble = Math.min(1, trebleSmooth * (strongAudio ? 2.8 : vizParams.sens));
    const kick = Math.min(1, beatPulse * Math.max(0, vizParams.pulse) * (strongAudio ? 1.8 : 1));
    const rebound = Math.sin(time * 17) * kick;
    const energy = 0.35 + bass * 0.9 + kick * 0.35;
    const density = Math.max(0.35, vizParams.density);
    const detail = Math.max(24, Math.min(150, Math.round(58 * vizParams.complexity * density)));

    ctx.save();
    // Общая музыкальная деформация: весь узор дышит басом и резко раскрывается на ударе.
    // Масштаб и поворот выполняются вокруг центра, не обрезая композицию намеренно.
    if (strongAudio) {
      const beat = kick * kick * (3 - 2 * kick);
      const pulseScaleX = 1 + bass * 0.14 + beat * 0.24 + mid * 0.045;
      const pulseScaleY = 1 + bass * 0.11 + beat * 0.19 + treble * 0.055;
      const pulseTurn = Math.sin(time * 2.8) * bass * 0.018 + Math.sin(time * 7.5) * beat * 0.035;
      ctx.translate(cx, cy);
      ctx.rotate(pulseTurn);
      ctx.scale(pulseScaleX, pulseScaleY);
      ctx.translate(-cx, -cy);
    }
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (effectMode === 'aurora') {
      // Слои бегущих синусоидальных лент с нелинейным изгибом.
      for (let layer = 0; layer < 9; layer++) {
        const baseY = h * (0.25 + layer * 0.065);
        ctx.beginPath();
        for (let x = -20; x <= w + 20; x += Math.max(5, w / 220)) {
          const nx = x / w;
          const wave = Math.sin(nx * 7 + time * (0.22 + layer * 0.025) + layer + kick * 0.9) * h * (0.035 + mid * 0.025 + kick * 0.045);
          const fold = Math.sin(nx * 15 - time * 0.42 + layer * 0.7 + rebound * 0.65) * h * (0.018 + kick * 0.022);
          const y = baseY + wave + fold + Math.sin(nx * 3 + time * 0.18) * h * 0.04;
          if (x < 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = layer % 2 ? c1 : c2;
        ctx.globalAlpha = 0.10 + layer * 0.012 + bass * 0.035;
        ctx.lineWidth = h * (0.012 + layer * 0.0015);
        ctx.shadowColor = layer % 2 ? c1 : c2;
        ctx.shadowBlur = 22 + bass * 24;
        ctx.stroke();
      }
    } else if (effectMode === 'orbitals') {
      // Розетки Лиссажу: гармоники вращаются с разными частотами.
      const count = 7 + Math.round(vizParams.complexity * 5);
      for (let ring = 0; ring < count; ring++) {
        const phase = time * (0.16 + ring * 0.013) + ring * Math.PI / count + kick * 0.8;
        const rx = Math.min(w, h) * (0.12 + ring * 0.035) * (1 + bass * 0.13 + kick * 0.16);
        const ry = rx * (0.42 + 0.08 * Math.sin(phase + rebound * 0.35));
        ctx.beginPath();
        for (let i = 0; i <= 900; i++) {
          const a = i / 900 * Math.PI * 2;
          const modulation = 1 + 0.16 * Math.sin(a * (3 + ring % 5) + phase * 2);
          const x = cx + Math.cos(a * (1 + ring % 3) + phase) * rx * modulation;
          const y = cy + Math.sin(a * (2 + ring % 4) - phase * 1.3) * ry * modulation;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = ring % 2 ? c1 : c2;
        ctx.globalAlpha = 0.22 + 0.28 * (ring / count);
        ctx.lineWidth = Math.max(1, h * 0.0012);
        ctx.shadowColor = ring % 2 ? c1 : c2;
        ctx.shadowBlur = 12 + treble * 18;
        ctx.stroke();
      }
    } else if (effectMode === 'plasma') {
      // Интерференция нескольких движущихся полей создаёт живую плазменную сетку.
      const step = Math.max(7, Math.floor(Math.min(w, h) / 95));
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
          const nx = (x - cx) / Math.max(1, Math.min(w, h));
          const ny = (y - cy) / Math.max(1, Math.min(w, h));
          const v = Math.sin(nx * 18 + time * 0.8 + kick * 1.1) +
            Math.sin(ny * 22 - time * 0.65 - kick * 0.8) +
            Math.sin((nx + ny) * 15 + time * 0.48 + rebound * 0.8) +
            Math.sin(Math.hypot(nx, ny) * 28 - time + kick * 0.7);
          const radius = step * (0.12 + (v + 4) * 0.095) * (1 + bass * 0.35 + kick * 0.65);
          ctx.globalAlpha = 0.12 + (v + 4) * 0.045;
          ctx.fillStyle = v > 0 ? c1 : c2;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (effectMode === 'attractor') {
      // Двухмерная проекция аттрактора Лоренца, вычисляемая методом Эйлера.
      let x = 0.1, y = 0, z = 0;
      const sigma = 10, rho = 28 + mid * 5 + kick * 4.5, beta = 8 / 3;
      const dt = 0.004 + kick * 0.0012;
      const points = Math.round(9000 * density * vizParams.complexity);
      const scale = Math.min(w, h) * 0.014 * (1 + bass * 0.12 + kick * 0.2);
      ctx.beginPath();
      for (let i = 0; i < points; i++) {
        const dx = sigma * (y - x);
        const dy = x * (rho - z) - y;
        const dz = x * y - beta * z;
        x += dx * dt; y += dy * dt; z += dz * dt;
        const px = cx + (x * Math.cos(time * 0.08) - z * Math.sin(time * 0.08)) * scale;
        const py = cy + (y * 0.72 + z * 0.28) * scale;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = c1;
      ctx.globalAlpha = 0.68;
      ctx.lineWidth = Math.max(1, h * 0.0011);
      ctx.shadowColor = c2;
      ctx.shadowBlur = 15 + bass * 22;
      ctx.stroke();
    } else if (effectMode === 'interference') {
      // Две вращающиеся системы волн создают узлы и движущиеся лепестки.
      const rings = Math.min(26, Math.round(13 * vizParams.complexity + 8));
      for (let ring = 1; ring <= rings; ring++) {
        const radius = ring * Math.min(w, h) / (rings + 2);
        ctx.beginPath();
        for (let i = 0; i <= 720; i++) {
          const a = i / 720 * Math.PI * 2;
          const r = radius + Math.sin(a * 6 + time * 1.1 + kick * 1.4) * h * (0.012 + kick * 0.012) +
            Math.sin(a * 11 - time * 0.72 + ring * 0.22 - rebound * 0.5) * h * (0.009 + kick * 0.009) +
            Math.sin(a * 3 + time * 0.4 + kick) * (bass + kick * 0.9) * h * 0.025;
          const px = cx + Math.cos(a + time * 0.025) * r;
          const py = cy + Math.sin(a + time * 0.025) * r;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = ring % 2 ? c1 : c2;
        ctx.globalAlpha = 0.13 + treble * 0.08;
        ctx.lineWidth = Math.max(1, h * 0.001);
        ctx.stroke();
      }
    } else if (effectMode === 'magnetic') {
      // Линии магнитного диполя вокруг двух полюсов, слегка смещаемых басом.
      const poleSpread = 1 + bass * 0.12 + kick * (0.24 + Math.max(0, rebound) * 0.08);
      const left = { x: cx - w * 0.16 * poleSpread, y: cy + Math.sin(time * 0.35 + kick) * h * (0.05 + kick * 0.025) };
      const right = { x: cx + w * 0.16 * poleSpread, y: cy - Math.sin(time * 0.35 + kick) * h * (0.05 + kick * 0.025) };
      for (let line = 0; line < detail; line++) {
        const angle = line / detail * Math.PI * 2;
        const startX = left.x + Math.cos(angle) * h * 0.055;
        const startY = left.y + Math.sin(angle) * h * 0.055;
        let px = startX, py = startY;
        ctx.beginPath();
        ctx.moveTo(px, py);
        for (let step = 0; step < 150; step++) {
          const dx1 = px - left.x, dy1 = py - left.y;
          const dx2 = px - right.x, dy2 = py - right.y;
          const r1 = Math.max(100, dx1 * dx1 + dy1 * dy1);
          const r2 = Math.max(100, dx2 * dx2 + dy2 * dy2);
          let vx = -dy1 / (r1 * Math.sqrt(r1)) + dy2 / (r2 * Math.sqrt(r2));
          let vy = dx1 / (r1 * Math.sqrt(r1)) - dx2 / (r2 * Math.sqrt(r2));
          const length = Math.hypot(vx, vy) || 1;
          px += vx / length * 3.2;
          py += vy / length * 3.2;
          ctx.lineTo(px, py);
          if (px < -20 || px > w + 20 || py < -20 || py > h + 20) break;
        }
        ctx.strokeStyle = line % 2 ? c1 : c2;
        ctx.globalAlpha = 0.16 + bass * 0.13 + kick * 0.18;
        ctx.lineWidth = 1 + bass * 0.8 + kick * 1.6;
        ctx.stroke();
      }
      [left, right].forEach((pole, index) => {
        ctx.beginPath();
        ctx.arc(pole.x, pole.y, h * (0.012 + bass * 0.008), 0, Math.PI * 2);
        ctx.fillStyle = index ? c1 : c2;
        ctx.globalAlpha = 0.75;
        ctx.shadowBlur = 28;
        ctx.shadowColor = index ? c1 : c2;
        ctx.fill();
      });
    } else if (effectMode === 'mobius') {
      // Мёбиусова лента: поверхность с полуповоротом, развёрнутая в светящиеся петли.
      const loops = 5 + Math.round(4 * vizParams.complexity);
      const base = Math.min(w, h) * 0.19 * (1 + kick * 0.18);
      for (let band = 0; band < loops; band++) {
        const phase = band * Math.PI * 2 / loops + time * 0.24 + kick * 0.7;
        ctx.beginPath();
        for (let i = 0; i <= 1500; i++) {
          const u = i / 1500 * Math.PI * 2;
          const v = Math.sin(u * 0.5 + phase) * (0.25 + 0.12 * Math.sin(time + band)) * (1 + kick * 0.8);
          const twist = u * 0.5 + phase;
          const radial = base * (1 + v * Math.cos(twist));
          const depth = base * v * Math.sin(twist);
          const x = cx + Math.cos(u + phase * 0.18) * radial + Math.sin(time * 0.7 + band) * depth * 0.45;
          const y = cy + Math.sin(u + phase * 0.18) * radial * 0.62 + depth;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = band % 2 ? c1 : c2;
        ctx.globalAlpha = 0.16 + 0.12 * band / loops + kick * 0.2;
        ctx.lineWidth = Math.max(1, h * 0.0012 + kick * 2);
        ctx.shadowColor = band % 2 ? c1 : c2;
        ctx.shadowBlur = 12 + treble * 18 + kick * 22;
        ctx.stroke();
      }
    } else if (effectMode === 'gyroid') {
      // Гироид: сечение трёхмерной минимальной поверхности, текущее во времени.
      const step = Math.max(5, Math.floor(Math.min(w, h) / 135));
      const scale = Math.min(w, h) * (0.0045 + kick * 0.0008);
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
          const X = (x - cx) / scale;
          const Y = (y - cy) / scale;
          const Z = time * 1.35 + kick * 2.2;
          const field = Math.sin(X) * Math.cos(Y) +
            Math.sin(Y) * Math.cos(Z) +
            Math.sin(Z) * Math.cos(X);
          const ridge = Math.max(0, 1 - Math.abs(field) / (0.22 + mid * 0.12 + kick * 0.3));
          if (ridge > 0.025) {
            ctx.globalAlpha = Math.min(0.8, ridge * (0.28 + treble * 0.5 + kick * 0.65));
            ctx.fillStyle = ((Math.floor(X / 3) + Math.floor(Y / 3)) & 1) ? c1 : c2;
            ctx.fillRect(x, y, step * (0.55 + ridge * 0.8), step * (0.55 + ridge * 0.8));
          }
        }
      }
    } else if (effectMode === 'knot') {
      // Торический узел: самопересекающаяся пространственная кривая с живой проекцией.
      const p = 2 + Math.floor(vizParams.complexity * 2);
      const q = 3 + Math.floor(vizParams.complexity * 3);
      const radius = Math.min(w, h) * 0.22 * (1 + bass * 0.1 + kick * 0.2);
      const strands = 9;
      for (let strand = 0; strand < strands; strand++) {
        const offset = strand / strands * Math.PI * 2;
        ctx.beginPath();
        for (let i = 0; i <= 1800; i++) {
          const t = i / 1800 * Math.PI * 2;
          const tube = radius * (0.42 + 0.12 * Math.cos(q * t + offset + time * 0.6));
          const angle = p * t + offset + time * 0.16;
          const x3 = (radius + tube * Math.cos(q * t + offset)) * Math.cos(angle);
          const y3 = (radius + tube * Math.cos(q * t + offset)) * Math.sin(angle);
          const z3 = tube * Math.sin(q * t + offset + time * 0.55);
          const rot = time * 0.22 + kick * 0.8;
          const px = cx + (x3 * Math.cos(rot) - z3 * Math.sin(rot)) * 1.25;
          const py = cy + y3 * 0.78 + (x3 * Math.sin(rot) + z3 * Math.cos(rot)) * 0.62;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = strand % 2 ? c1 : c2;
        ctx.globalAlpha = 0.12 + strand / strands * 0.16 + kick * 0.16;
        ctx.lineWidth = Math.max(1, h * 0.001 + kick * 1.5);
        ctx.shadowColor = strand % 2 ? c1 : c2;
        ctx.shadowBlur = 14 + kick * 25;
        ctx.stroke();
      }
    } else if (effectMode === 'voronoi') {
      // Живая диаграмма Вороного: сотни ячеек деформируются волной и музыкальным ударом.
      const cols = Math.max(7, Math.round(13 * density));
      const rows = Math.max(5, Math.round(9 * density));
      const sites = [];
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const seed = gx * 127.1 + gy * 311.7;
          const wobble = 0.18 + kick * 0.22;
          sites.push({
            x: (gx + 0.5 + Math.sin(time * 0.7 + seed) * wobble) * w / cols,
            y: (gy + 0.5 + Math.cos(time * 0.63 + seed * 0.7) * wobble) * h / rows
          });
        }
      }
      const cell = Math.max(5, Math.floor(Math.min(w / cols, h / rows) / 4));
      for (let y = 0; y < h; y += cell) {
        for (let x = 0; x < w; x += cell) {
          let nearest = Infinity, second = Infinity, index = 0;
          for (let n = 0; n < sites.length; n++) {
            const dx = x - sites[n].x, dy = y - sites[n].y;
            const d = dx * dx + dy * dy;
            if (d < nearest) { second = nearest; nearest = d; index = n; }
            else if (d < second) second = d;
          }
          const edge = Math.max(0, 1 - (Math.sqrt(second) - Math.sqrt(nearest)) / (cell * (1.4 + kick)));
          if (edge > 0.08) {
            ctx.globalAlpha = Math.min(0.65, 0.12 + edge * 0.28 + kick * 0.3);
            ctx.fillStyle = index % 2 ? c1 : c2;
            ctx.fillRect(x, y, cell * (0.7 + edge), cell * (0.7 + edge));
          }
        }
      }
    } else if (effectMode === 'coral') {
      // Космический коралл: одна объединённая геометрия вместо десятков дорогих
      // размытых stroke-вызовов. Ветви растут почти до краёв экрана.
      const branches = 22;
      const depth = 7;
      ctx.beginPath();
      for (let b = 0; b < branches; b++) {
        const root = b / branches * Math.PI * 2 + time * 0.055;
        let x = cx, y = cy, angle = root;
        let length = 0.082 * (1 + bass * 0.18 + kick * 0.24);
        ctx.moveTo(x, y);
        for (let d = 0; d < depth; d++) {
          angle += Math.sin(time * 0.55 + b * 1.31 + d * 0.8) * 0.13 +
            Math.sin(root * 4 + time * 0.22 + d) * (0.08 + kick * 0.22);
          x += Math.cos(angle) * w * length;
          y += Math.sin(angle) * h * length;
          ctx.lineTo(x, y);
          // Короткие боковые ответвления дают коралловую, а не звёздчатую структуру.
          if (d < depth - 2) {
            const side = angle + (d % 2 ? -1 : 1) * (0.75 + kick * 0.18);
            const fork = length * 0.48;
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(side) * w * fork, y + Math.sin(side) * h * fork);
            ctx.moveTo(x, y);
          }
          length *= 0.77;
        }
      }
      ctx.strokeStyle = c1;
      ctx.globalAlpha = 0.58 + kick * 0.18;
      ctx.lineWidth = Math.max(1.2, h * 0.0017);
      ctx.shadowColor = c2;
      ctx.shadowBlur = 3 + kick * 5;
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Светящиеся узлы на концах главных лучей.
      for (let b = 0; b < branches; b++) {
        const a = b / branches * Math.PI * 2 + time * 0.055;
        const radiusX = w * 0.31 * (1 + bass * 0.08 + kick * 0.12);
        const radiusY = h * 0.31 * (1 + bass * 0.08 + kick * 0.12);
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * radiusX, cy + Math.sin(a) * radiusY, 2.2 + kick * 2, 0, Math.PI * 2);
        ctx.fillStyle = b % 2 ? c1 : c2;
        ctx.globalAlpha = 0.7;
        ctx.fill();
      }
    } else if (effectMode === 'hyperflower') {
      // Гиперцветок: нормализованная суперформула масштабируется отдельно
      // по ширине и высоте, поэтому занимает почти весь экран при любом формате.
      const rings = 9;
      for (let ring = 0; ring < rings; ring++) {
        const m = 3 + (ring % 5) + Math.round(mid * 2);
        const n1 = 0.42 + ring * 0.055 + kick * 0.08;
        const n2 = 1.1 + treble * 0.8;
        const n3 = 1.2 + bass * 0.9 + kick * 0.7;
        const phase = time * (0.12 + ring * 0.018) + ring * 0.45;
        const ringScale = 0.48 + ring * 0.052;
        ctx.beginPath();
        for (let i = 0; i <= 1200; i++) {
          const a = i / 1200 * Math.PI * 2;
          const c = Math.pow(Math.abs(Math.cos(m * a / 4 + phase)), 2 / n2);
          const sn = Math.pow(Math.abs(Math.sin(m * a / 4 + phase)), 2 / n3);
          const raw = Math.pow(Math.max(0.08, c + sn), -1 / n1);
          const radial = Math.max(0.42, Math.min(1.18, raw));
          const twist = a + phase * 0.22;
          const x = cx + Math.cos(twist) * w * 0.43 * ringScale * radial * (1 + kick * 0.08);
          const y = cy + Math.sin(twist) * h * 0.43 * ringScale * radial * (1 + kick * 0.08);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = ring % 2 ? c1 : c2;
        ctx.globalAlpha = 0.18 + ring / rings * 0.22 + kick * 0.14;
        ctx.lineWidth = Math.max(1.2, h * 0.0015 + kick * 1.2);
        ctx.shadowColor = ring % 2 ? c1 : c2;
        ctx.shadowBlur = 5 + treble * 8 + kick * 10;
        ctx.stroke();
      }
    } else if (effectMode === 'klein') {
      // Бутылка Клейна: проекция самопересекающейся поверхности.
      const layers = 7;
      for (let layer = 0; layer < layers; layer++) {
        const phase = time * 0.22 + layer * Math.PI * 2 / layers;
        ctx.beginPath();
        for (let i = 0; i <= 900; i++) {
          const u = i / 900 * Math.PI * 2;
          const r = 0.24 + 0.13 * Math.cos(3 * u + phase) + 0.07 * Math.sin(7 * u - time);
          const x = cx + Math.cos(u + phase * 0.2) * w * r;
          const y = cy + Math.sin(2 * u - phase) * h * r * 0.72;
          if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = layer % 2 ? c1 : c2;
        ctx.globalAlpha = 0.22 + bass * 0.12;
        ctx.lineWidth = Math.max(1, h * 0.0014);
        ctx.stroke();
      }
    } else if (effectMode === 'supernova') {
      // Сверхновая: взрывные лучи, искривлённые вращающимся гравитационным полем.
      const rays = 150;
      ctx.beginPath();
      for (let i = 0; i < rays; i++) {
        const a = i / rays * Math.PI * 2 + time * 0.12;
        const inner = 0.035 + kick * 0.025;
        const outer = 0.46 + 0.035 * Math.sin(a * 9 + time) + bass * 0.035;
        ctx.moveTo(cx + Math.cos(a) * w * inner, cy + Math.sin(a) * h * inner);
        ctx.quadraticCurveTo(cx + Math.cos(a + 0.12) * w * outer * 0.7,
          cy + Math.sin(a - 0.12) * h * outer * 0.7,
          cx + Math.cos(a) * w * outer, cy + Math.sin(a) * h * outer);
      }
      ctx.strokeStyle = c1;
      ctx.globalAlpha = 0.38 + kick * 0.3;
      ctx.lineWidth = 1 + treble * 1.4;
      ctx.shadowColor = c2;
      ctx.shadowBlur = 7 + kick * 14;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(w, h) * (0.07 + kick * 0.035), 0, Math.PI * 2);
      ctx.fillStyle = c2;
      ctx.globalAlpha = 0.4 + bass * 0.3;
      ctx.fill();
    } else if (effectMode === 'turbulence') {
      // Турбулентность: поток частиц следует вихревому векторному полю.
      const count = 900;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const seed = i * 12.9898;
        const x0 = (0.5 + 0.48 * Math.sin(seed)) * w;
        const y0 = (0.5 + 0.48 * Math.sin(seed * 1.73)) * h;
        let x = x0, y = y0;
        ctx.moveTo(x, y);
        for (let step = 0; step < 5; step++) {
          const nx = (x - cx) / w, ny = (y - cy) / h;
          const swirl = Math.sin(nx * 11 + ny * 8 + time * 0.7) + Math.cos(ny * 13 - nx * 7 - time * 0.55);
          x += (-ny * 3.2 + Math.cos(swirl + time) * 1.6) * (2 + bass * 2);
          y += (nx * 3.2 + Math.sin(swirl - time) * 1.6) * (2 + kick * 2);
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = c2;
      ctx.globalAlpha = 0.28 + treble * 0.18;
      ctx.lineWidth = 1.1;
      ctx.shadowBlur = 0;
      ctx.stroke();
    } else if (effectMode === 'quantum') {
      // Квантовый дождь: вертикальные вероятностные нити с волновыми отклонениями.
      const columns = 180;
      ctx.beginPath();
      for (let col = 0; col < columns; col++) {
        const x0 = col / columns * w;
        ctx.moveTo(x0, 0);
        for (let row = 0; row <= 24; row++) {
          const y = row / 24 * h;
          const wave = Math.sin(x0 * 0.012 + y * 0.009 - time * 1.4 + col * 0.03);
          const x = x0 + wave * (8 + bass * 28 + kick * 38) +
            Math.sin(y * 0.018 + time + col) * 5;
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = c1;
      ctx.globalAlpha = 0.24 + kick * 0.22;
      ctx.lineWidth = 1 + treble * 0.8;
      ctx.stroke();
      for (let i = 0; i < 36; i++) {
        const x = (i * 97.31 + time * (18 + bass * 45)) % w;
        const y = (i * 61.7 + time * (42 + kick * 70)) % h;
        ctx.fillStyle = i % 2 ? c1 : c2;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(x, y, 2 + kick * 2, 2 + kick * 2);
      }
    } else if (effectMode === 'harmonics') {
      // Сферические гармоники: узор из вращающихся узловых линий.
      const modes = 18;
      for (let layer = 0; layer < 5; layer++) {
        const phase = time * (0.18 + layer * 0.035) + layer;
        ctx.beginPath();
        for (let i = 0; i <= 1400; i++) {
          const a = i / 1400 * Math.PI * 2;
          const radius = 0.29 + 0.12 * Math.sin(modes * a + phase) * Math.cos((layer + 2) * a - phase * 1.4);
          const twist = a + Math.sin(a * 4 + phase) * 0.12;
          const x = cx + Math.cos(twist) * w * radius;
          const y = cy + Math.sin(twist) * h * radius;
          if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = layer % 2 ? c1 : c2;
        ctx.globalAlpha = 0.24 + bass * 0.1;
        ctx.lineWidth = Math.max(1, h * 0.0013);
        ctx.stroke();
      }
    } else if (effectMode === 'icefield') {
      // Фрактальный лёд: шестикратные ветвящиеся кристаллические поля.
      const spokes = 12;
      ctx.beginPath();
      for (let s = 0; s < spokes; s++) {
        const a = s / spokes * Math.PI * 2 + time * 0.035;
        for (let branch = 0; branch < 5; branch++) {
          const r0 = 0.04 + branch * 0.085;
          const r1 = r0 + 0.11 + kick * 0.025;
          const x0 = cx + Math.cos(a) * w * r0;
          const y0 = cy + Math.sin(a) * h * r0;
          const x1 = cx + Math.cos(a) * w * r1;
          const y1 = cy + Math.sin(a) * h * r1;
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          const side = 0.035 + bass * 0.012;
          for (const sign of [-1, 1]) {
            ctx.moveTo(x0 + Math.cos(a) * w * 0.035, y0 + Math.sin(a) * h * 0.035);
            ctx.lineTo(x0 + Math.cos(a + sign * 0.62) * w * side,
              y0 + Math.sin(a + sign * 0.62) * h * side);
          }
        }
      }
      ctx.strokeStyle = c2;
      ctx.globalAlpha = 0.36 + treble * 0.18;
      ctx.lineWidth = 1.2 + kick * 0.8;
      ctx.shadowBlur = 0;
      ctx.stroke();

    } else if (effectMode === 'schwarz') {
      // Поверхность Шварца: сечения периодической минимальной поверхности.
      const step = Math.max(5, Math.floor(Math.min(w, h) / 145));
      const scale = Math.min(w, h) * (0.006 + bass * 0.0007);
      for (let layer = 0; layer < 3; layer++) {
        const z = time * 0.72 + layer * 2.1 + kick * 1.8;
        for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
          const X = (x - cx) / scale, Y = (y - cy) / scale;
          const f = Math.cos(X) + Math.cos(Y) + Math.cos(z) + 0.72 * Math.cos(X) * Math.cos(Y) * Math.cos(z);
          const ridge = Math.max(0, 1 - Math.abs(f) / (0.2 + mid * 0.15 + kick * 0.25));
          if (ridge > 0.06) {
            ctx.globalAlpha = Math.min(0.55, ridge * (0.25 + treble * 0.35 + kick * 0.4));
            ctx.fillStyle = ((Math.floor(X / 4) + Math.floor(Y / 4) + layer) & 1) ? c1 : c2;
            ctx.fillRect(x, y, step * (0.6 + ridge), step * (0.6 + ridge));
          }
        }
      }
    } else if (effectMode === 'cellular') {
      // Динамическая взвешенная диаграмма Вороного: клетки пульсируют и мигрируют.
      const cols = Math.max(6, Math.round(8 + density * 5)), rows = Math.max(5, Math.round(6 + density * 4));
      const sites = [];
      for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
        const n = gy * cols + gx, a = time * (0.16 + n % 7 * 0.012) + n * 2.399;
        sites.push({x:(gx+.5)*w/cols+Math.cos(a)*w/cols*(.18+kick*.16),
          y:(gy+.5)*h/rows+Math.sin(a*1.17)*h/rows*(.18+kick*.16),
          weight:Math.sin(a*.7)*Math.min(w,h)*(.012+bass*.012+kick*.025)});
      }
      const cell = Math.max(5, Math.floor(Math.min(w/cols,h/rows)/3));
      for (let y=0;y<h;y+=cell) for (let x=0;x<w;x+=cell) {
        let best=Infinity, second=Infinity, owner=0;
        for (let n=0;n<sites.length;n++) {
          const dx=x-sites[n].x, dy=y-sites[n].y, d=dx*dx+dy*dy-sites[n].weight*sites[n].weight;
          if(d<best){second=best;best=d;owner=n;} else if(d<second) second=d;
        }
        const edge=Math.max(0,1-(Math.sqrt(Math.max(0,second))-Math.sqrt(Math.max(0,best)))/(cell*(1.5+kick*1.8)));
        if(edge>.08){ctx.globalAlpha=Math.min(.78,.16+edge*.34+kick*.24);
          ctx.fillStyle=(owner+Math.floor((.5+.5*Math.sin(time*2-owner*.31))*3))%2?c1:c2;
          ctx.fillRect(x,y,cell*(.72+edge*.9),cell*(.72+edge*.9));}
      }
      sites.forEach((p,n)=>{const pulse=.5+.5*Math.sin(time*2.2-n*.42+kick*3);
        ctx.beginPath();ctx.arc(p.x,p.y,1.2+pulse*(2.5+kick*4),0,Math.PI*2);
        ctx.fillStyle=n%2?c1:c2;ctx.globalAlpha=.35+pulse*.5;ctx.fill();});
    } else if (effectMode === 'menger') {
      // Губка Менгера: рекурсивно вырезанные кубические ячейки в трёх вращающихся слоях.
      const unit=Math.min(w,h)*.72;
      const cube=(x,y,size,depth,phase)=>{
        if(depth===0||size<3){
          const skew=Math.sin(phase)*size*.22;
          ctx.globalAlpha=.2+(size/unit)*.48+kick*.16;ctx.fillStyle=depth%2?c1:c2;
          ctx.beginPath();ctx.moveTo(x+skew,y-size*.5);ctx.lineTo(x+size*.5,y-size*.5+skew);
          ctx.lineTo(x+size*.5-skew,y+size*.5);ctx.lineTo(x-size*.5,y+size*.5-skew);ctx.closePath();ctx.fill();return;
        }
        const third=size/3,angle=phase+time*(.12+depth*.025)+kick*.3;
        for(let gy=-1;gy<=1;gy++)for(let gx=-1;gx<=1;gx++){
          if(Math.abs(gx)+Math.abs(gy)<=1)continue;
          const rx=gx*third*Math.cos(angle)-gy*third*Math.sin(angle);
          const ry=gx*third*Math.sin(angle)+gy*third*Math.cos(angle);
          cube(x+rx,y+ry,third*1.05,depth-1,phase+gx*.7+gy*.4);
        }
      };
      for(let layer=0;layer<3;layer++){
        ctx.save();ctx.translate(cx,cy);ctx.rotate(time*(layer%2?-.12:.16)+layer*.7);ctx.translate(-cx,-cy);
        cube(cx+Math.sin(time*.4+layer)*w*.035,cy+Math.cos(time*.37+layer)*h*.035,
          unit*(.78+layer*.13)*(1+bass*.08+kick*.14),3,layer*1.3);ctx.restore();
      }
    } else if (effectMode === 'quasar') {
      // Батчинг колец, джетов и частиц уменьшает число canvas draw calls.
      const spin=time*(.42+bass*.45)+kick*.5,core=Math.min(w,h)*(.035+kick*.018);
      ctx.save();ctx.translate(cx,cy);ctx.rotate(-.18+Math.sin(time*.2)*.08);
      const diskA=new Path2D(),diskB=new Path2D();
      for(let layer=0;layer<12;layer++){const r=core*(1.8+layer*.52),path=layer%2?diskA:diskB;
        path.ellipse(0,0,r*(2.4+bass*.35),r*(.32+mid*.08),spin*(.12+layer*.006),0,Math.PI*2);}
      ctx.lineWidth=1.15+treble*.9+kick*1.25;ctx.shadowBlur=10+bass*13+kick*16;
      ctx.shadowColor=c1;ctx.strokeStyle=c1;ctx.globalAlpha=.31+kick*.1;ctx.stroke(diskA);
      ctx.shadowColor=c2;ctx.strokeStyle=c2;ctx.globalAlpha=.38+kick*.12;ctx.stroke(diskB);
      for(const sign of [-1,1]){const jet=new Path2D(),particles=new Path2D();
        for(let i=0;i<=72;i++){const t=i/72,spread=core*(.18+t*(.42+kick*.22));
          const x=Math.sin(t*18+spin*2)*spread,y=sign*(core*1.3+t*h*(.43+kick*.08));
          if(i===0)jet.moveTo(x,y);else jet.lineTo(x,y);}
        for(let p=0;p<24;p++){const t=(p/24+time*(.12+bass*.08))%1;
          const x=Math.sin(t*18+spin*2)*core*(.18+t*.5),y=sign*(core*1.3+t*h*.43);
          particles.moveTo(x+1.5+treble,y);particles.arc(x,y,1.5+treble*1.2+kick*1.25,0,Math.PI*2);}
        ctx.strokeStyle=sign>0?c1:c2;ctx.globalAlpha=.56+bass*.18;ctx.lineWidth=2+kick*2.5;
        ctx.shadowBlur=12+kick*18;ctx.stroke(jet);ctx.fillStyle=sign>0?c1:c2;
        ctx.globalAlpha=.5+treble*.18+kick*.18;ctx.fill(particles);}
      ctx.restore();ctx.beginPath();ctx.arc(cx,cy,core*(.72+kick*.35),0,Math.PI*2);
      ctx.fillStyle=c2;ctx.globalAlpha=.96;ctx.shadowColor=c1;ctx.shadowBlur=24+bass*18+kick*28;ctx.fill();ctx.shadowBlur=0;
    } else if (effectMode === 'exoplanets') {
      // Экзопланетная система: резонансные орбиты, газовые гиганты и кольца.
      const base=Math.min(w,h),count=7;ctx.save();ctx.translate(cx,cy);ctx.rotate(time*.035);
      for(let p=0;p<count;p++){
        const orbit=base*(.105+p*.061),ecc=.72+(p%3)*.11;
        const angle=time*(.22/(1+p*.32))+p*2.399+kick*(p%2?.12:.2);
        ctx.beginPath();ctx.ellipse(0,0,orbit,orbit*ecc,p*.21,0,Math.PI*2);
        ctx.strokeStyle=p%2?c1:c2;ctx.globalAlpha=.12+treble*.08;ctx.lineWidth=1;ctx.stroke();
        const px=Math.cos(angle)*orbit,py=Math.sin(angle)*orbit*ecc;
        const radius=base*(.009+(p%3)*.004)*(1+bass*.18+kick*.28);
        const grad=ctx.createRadialGradient(px-radius*.35,py-radius*.35,0,px,py,radius*2.2);
        grad.addColorStop(0,'#ffffff');grad.addColorStop(.28,p%2?c1:c2);grad.addColorStop(1,'rgba(0,0,0,0)');
        ctx.beginPath();ctx.arc(px,py,radius*2.2,0,Math.PI*2);ctx.fillStyle=grad;ctx.globalAlpha=.92;ctx.fill();
        ctx.beginPath();ctx.arc(px,py,radius,0,Math.PI*2);ctx.fillStyle=p%2?c2:c1;ctx.globalAlpha=.88;ctx.fill();
        if(p===2||p===5){ctx.save();ctx.translate(px,py);ctx.rotate(.45+Math.sin(time*.4+p)*.12);
          ctx.beginPath();ctx.ellipse(0,0,radius*2.5,radius*.72,0,0,Math.PI*2);
          ctx.strokeStyle=c2;ctx.globalAlpha=.68;ctx.lineWidth=Math.max(1,radius*.18);ctx.stroke();ctx.restore();}
      }
      ctx.beginPath();ctx.arc(0,0,base*(.018+kick*.006),0,Math.PI*2);ctx.fillStyle='#fff6d5';
      ctx.globalAlpha=.95;ctx.shadowColor=c2;ctx.shadowBlur=24+bass*28+kick*36;ctx.fill();ctx.restore();
    } else if (effectMode === 'lensing') {
      // Гравитационная линза: световые лучи искривляются вокруг чёрной дыры.
      const radius=Math.min(w,h)*(.085+kick*.012),spin=time*.34+bass*.2,rays=132;
      ctx.save();ctx.translate(cx,cy);
      for(let i=0;i<rays;i++){
        const a=i/rays*Math.PI*2,phase=time*(.2+(i%9)*.015)+i*.71,inner=radius*(1.12+.12*Math.sin(phase));
        const outer=Math.min(w,h)*(.49+.05*Math.sin(phase*.7));ctx.beginPath();
        for(let s=0;s<=18;s++){const t=s/18,r=inner+(outer-inner)*t,bend=(1-t)*(.8+.12*Math.sin(phase))+spin*.12;
          const x=Math.cos(a+bend)*r,y=Math.sin(a+bend)*r*(.68+.12*Math.sin(a*3+phase));
          if(!s)ctx.moveTo(x,y);else ctx.lineTo(x,y);}
        ctx.strokeStyle=i%2?c1:c2;ctx.globalAlpha=.12+(i%7)*.018+kick*.12;ctx.lineWidth=.7+treble*.8;ctx.stroke();
      }
      for(let ring=0;ring<5;ring++){
        ctx.beginPath();ctx.ellipse(0,0,radius*(1.22+ring*.22),radius*(.48+ring*.11),spin+ring*.12,0,Math.PI*2);
        ctx.strokeStyle=ring%2?c1:c2;ctx.globalAlpha=.35+bass*.12+kick*.18;
        ctx.lineWidth=1.2+ring*.35+kick;ctx.shadowColor=ring%2?c1:c2;ctx.shadowBlur=12+kick*24;ctx.stroke();
      }
      ctx.beginPath();ctx.arc(0,0,radius,0,Math.PI*2);ctx.fillStyle='#020208';ctx.globalAlpha=1;ctx.shadowBlur=0;ctx.fill();ctx.restore();
    }

     else if (effectMode === 'penrose') {
      const step=Math.max(4,Math.floor(Math.min(w,h)/190)),scale=Math.min(w,h)*(.012+bass*.001),phase=time*.22+kick*.7;
      for(let y=0;y<h;y+=step)for(let x=0;x<w;x+=step){const X=(x-cx)/scale,Y=(y-cy)/scale;let f=0;
        for(let k=0;k<5;k++){const a=k*Math.PI/5+phase*.08;f+=Math.cos(X*Math.cos(a)+Y*Math.sin(a)+phase*(k%2?1:-1));}
        const v=Math.max(0,1-Math.abs(f)/(.22+mid*.18+kick*.3));if(v>.08){ctx.globalAlpha=Math.min(.72,.18+v*.42+treble*.12+kick*.2);
          ctx.fillStyle=((Math.round(f*3)+Math.floor((x+y)/step))&1)?c1:c2;const size=step*(.55+v*.85);ctx.fillRect(x-size*.5,y-size*.5,size,size);}}
      ctx.beginPath();for(let k=0;k<5;k++){const a=k*Math.PI/5+time*.035,r=Math.min(w,h)*(.12+.025*Math.sin(time*.7+k+kick));
        ctx.moveTo(cx-Math.cos(a)*r,cy-Math.sin(a)*r);ctx.lineTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);}
      ctx.strokeStyle=c2;ctx.globalAlpha=.5+kick*.25;ctx.lineWidth=1+treble;ctx.stroke();
    } else if (effectMode === 'quasiworld') {
      // Квазикристалл строится из восьми иррационально связанных волн.
      // Пространственная часть волн заранее кэшируется: в каждом кадре
      // остаются только быстрые операции над typed arrays и отрисовка ячеек.
      const base=Math.min(w,h),step=Math.max(5,Math.floor(base/150));
      const scale=base*.014,cols=Math.ceil(w/step),rows=Math.ceil(h/step);
      const phase=time*.19+kick*.55,threshold=.34+mid*.12+kick*.2;
      if(!quasiworldCache||quasiworldCache.w!==w||quasiworldCache.h!==h||quasiworldCache.step!==step){
        const count=cols*rows;
        const fieldCos=new Float32Array(count),fieldSin=new Float32Array(count);
        const detailCos=new Float32Array(count),detailSin=new Float32Array(count);
        const dirCos=new Float32Array(8),dirSin=new Float32Array(8);
        for(let k=0;k<8;k++){const a=k*Math.PI/8;dirCos[k]=Math.cos(a);dirSin[k]=Math.sin(a);}
        let index=0;
        for(let gy=0;gy<rows;gy++){
          const Y=(gy*step-cy)/scale;
          for(let gx=0;gx<cols;gx++){
            const X=(gx*step-cx)/scale;
            let fc=0,fs=0,dc=0,ds=0;
            for(let k=0;k<8;k++){
              const q=X*dirCos[k]+Y*dirSin[k];
              const cq=Math.cos(q),sq=Math.sin(q),sign=(k&1)?-1:1;
              fc+=cq;fs+=sq*sign;
              const d=q*1.618+k*.17;
              dc+=Math.cos(d);ds+=Math.sin(d);
            }
            fieldCos[index]=fc;fieldSin[index]=fs;
            detailCos[index]=dc;detailSin[index]=ds;
            index++;
          }
        }
        quasiworldCache={w,h,step,cols,rows,fieldCos,fieldSin,detailCos,detailSin};
      }
      const cache=quasiworldCache;
      const cp=Math.cos(phase),sp=Math.sin(phase);
      const dcp=Math.cos(phase*.63),dsp=Math.sin(phase*.63);
      let index=0;
      for(let gy=0;gy<cache.rows;gy++){
        const y=gy*step;
        for(let gx=0;gx<cache.cols;gx++,index++){
          const field=cache.fieldCos[index]*cp-cache.fieldSin[index]*sp;
          const detailField=cache.detailCos[index]*dcp+cache.detailSin[index]*dsp;
          const ridge=Math.abs(field),edge=Math.abs(detailField);
          if(ridge<threshold||edge<.16+treble*.08){
            const strength=Math.max(0,1-ridge/threshold);
            ctx.globalAlpha=.2+strength*.48+kick*.12;
            ctx.fillStyle=(Math.round(detailField*2)&1)?c1:c2;
            ctx.fillRect(gx*step,y,step*(.7+strength*.45),step*(.7+Math.max(0,1-edge)*.35));
          }
        }
      }
      ctx.globalAlpha=.34+kick*.2;ctx.lineWidth=1+treble*.5;ctx.strokeStyle=c2;
      for(let k=0;k<8;k++){const a=k*Math.PI/8+time*.018,r=base*(.13+.018*Math.sin(time*.5+k));
        ctx.beginPath();ctx.moveTo(cx-Math.cos(a)*r,cy-Math.sin(a)*r);ctx.lineTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);ctx.stroke();}
    } else if (effectMode === 'hyperbolic') {
      // Геодезические Пуанкаре: дуги окружностей, ортогональных границе диска.
      const base=Math.min(w,h),R=base*.47*(1+kick*.025),spin=time*.035+bass*.025;
      ctx.save();ctx.translate(cx,cy);
      ctx.beginPath();ctx.arc(0,0,R,0,Math.PI*2);ctx.strokeStyle=c2;ctx.globalAlpha=.55;ctx.lineWidth=1.4;ctx.stroke();
      const families=18;
      for(let i=0;i<families;i++){const a=spin+i*Math.PI/families,delta=.13+(i%6)*.095;
        for(let sign of [-1,1]){const mid=a+sign*delta,half=delta*.88,center=R/Math.cos(half),rad=R*Math.tan(half);
          const ox=Math.cos(mid)*center,oy=Math.sin(mid)*center;
          const start=mid-Math.PI/2-half,end=mid-Math.PI/2+half;
          ctx.beginPath();ctx.arc(ox,oy,Math.abs(rad),start,end,false);
          ctx.strokeStyle=(i+ (sign>0?1:0))%2?c1:c2;ctx.globalAlpha=.16+(i%5)*.045+treble*.1+kick*.08;
          ctx.lineWidth=.8+(i%4)*.35;ctx.stroke();}
      }
      for(let ring=1;ring<=7;ring++){const rr=R*(1-Math.pow(.72,ring))*(1+bass*.025);
        ctx.beginPath();ctx.arc(0,0,rr,0,Math.PI*2);ctx.strokeStyle=ring%2?c1:c2;ctx.globalAlpha=.09+ring*.018+kick*.07;ctx.lineWidth=.8;ctx.stroke();}
      ctx.restore();
    } else if (effectMode === 'substitution') {
      // Самоподобная замена золотых треугольников: два потомка на каждом шаге.
      const base=Math.min(w,h),depth=7,phi=(1+Math.sqrt(5))*.5,rot=time*.045+bass*.035;
      const root=base*.43,drawTriangle=(a,b,c,level,kind)=>{
        if(level===0){ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.lineTo(c.x,c.y);ctx.closePath();
          ctx.strokeStyle=kind?c1:c2;ctx.globalAlpha=.22+treble*.1+kick*.12;ctx.lineWidth=.65+kick*.35;ctx.stroke();return;}
        const ab={x:a.x+(b.x-a.x)/phi,y:a.y+(b.y-a.y)/phi};
        if(kind===0){drawTriangle(c,ab,b,level-1,1);drawTriangle(ab,c,a,level-1,0);}
        else {drawTriangle(ab,a,c,level-1,0);drawTriangle(b,ab,c,level-1,1);}
      };
      for(let sector=0;sector<10;sector++){const a=rot+sector*Math.PI/5,b=a+Math.PI/5;
        const p0={x:cx,y:cy},p1={x:cx+Math.cos(a)*root,y:cy+Math.sin(a)*root},p2={x:cx+Math.cos(b)*root,y:cy+Math.sin(b)*root};
        drawTriangle(p0,p1,p2,depth,sector%2);}
      ctx.beginPath();ctx.arc(cx,cy,base*(.018+kick*.008),0,Math.PI*2);ctx.fillStyle=c2;ctx.globalAlpha=.8;ctx.fill();
    } else if (effectMode === 'cellularLife') {
      // HighLife B36/S23: клеточная жизнь с дополнительным правилом рождения.
      const base=Math.min(w,h),cell=Math.max(5,Math.floor(base/105)),cols=Math.ceil(w/cell),rows=Math.ceil(h/cell);
      if(!window.__gmtLife||window.__gmtLife.cols!==cols||window.__gmtLife.rows!==rows){
        const grid=new Uint8Array(cols*rows);for(let i=0;i<grid.length;i++)grid[i]=Math.random()<.27?1:0;
        window.__gmtLife={cols,rows,grid,last:time};
      }
      const life=window.__gmtLife,steps=Math.min(3,Math.floor((time-life.last)/.13));
      for(let stepIndex=0;stepIndex<steps;stepIndex++){const next=new Uint8Array(life.grid.length);
        for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){let n=0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          if(!dx&&!dy)continue;const nx=(x+dx+cols)%cols,ny=(y+dy+rows)%rows;n+=life.grid[ny*cols+nx];}
          const alive=life.grid[y*cols+x];next[y*cols+x]=alive?(n===2||n===3?1:0):((n===3||n===6)?1:0);}
        life.grid=next;life.last+=.13;}
      const gap=Math.max(1,cell*.12);
      for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){if(!life.grid[y*cols+x])continue;
        const wave=.5+.5*Math.sin(time*2.1+x*.19-y*.13),size=cell*(.72+wave*.18+kick*.18);
        ctx.globalAlpha=.42+wave*.28+mid*.12+kick*.2;ctx.fillStyle=((x+y)&1)?c1:c2;
        ctx.fillRect(x*cell+gap,y*cell+gap,size-gap*2,size-gap*2);}
      ctx.globalAlpha=.16+kick*.12;ctx.strokeStyle=c2;ctx.lineWidth=1;
      for(let x=0;x<=cols;x+=4){ctx.beginPath();ctx.moveTo(x*cell,0);ctx.lineTo(x*cell,h);ctx.stroke();}
    } else if (effectMode === 'projection5d') {
      // 5D гиперкуб: 32 вершины, 80 рёбер, вращение сразу в нескольких плоскостях.
      const base=Math.min(w,h),scale=base*.31*(1+bass*.045+kick*.1),angles=[
        time*.31, time*.23+kick*.12, time*.19, time*.27+bass*.1, time*.14, time*.21
      ];
      const vertices=[];
      for(let mask=0;mask<32;mask++){let v=[];for(let d=0;d<5;d++)v.push((mask>>d&1)?1:-1);
        const planes=[[0,1],[0,2],[1,3],[2,4],[3,4],[1,4]];
        for(let p=0;p<planes.length;p++){const [i,j]=planes[p],a=angles[p],co=Math.cos(a),si=Math.sin(a),u=v[i],q=v[j];v[i]=u*co-q*si;v[j]=u*si+q*co;}
        const depth=3.25-v[2]*.23-v[3]*.18-v[4]*.16,fac=scale/depth;
        vertices.push({x:cx+v[0]*fac,y:cy+v[1]*fac,z:(v[2]+v[3]+v[4])/3});}
      ctx.lineCap='round';ctx.lineJoin='round';
      for(let i=0;i<32;i++)for(let d=0;d<5;d++){const j=i^(1<<d);if(j<=i)continue;
        const a=vertices[i],b=vertices[j];ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
        ctx.strokeStyle=d%2?c1:c2;ctx.globalAlpha=.18+(1-(a.z+b.z+6)/12)*.35+treble*.12+kick*.16;
        ctx.lineWidth=.8+Math.max(0,1-(a.z+b.z+6)/12)*1.5+kick*.7;ctx.stroke();}
      for(let i=0;i<vertices.length;i++){const p=vertices[i],r=1.2+treble*1.5+kick*1.8;
        ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=.5+kick*.25;ctx.fill();}
      ctx.beginPath();ctx.arc(cx,cy,base*(.012+kick*.006),0,Math.PI*2);ctx.fillStyle='#fff';ctx.globalAlpha=.8;ctx.shadowColor=c2;ctx.shadowBlur=18+kick*25;ctx.fill();
    } else if (effectMode === 'topography') {
      const step=Math.max(5,Math.floor(Math.min(w,h)/155)),spacing=Math.max(7,Math.floor(Math.min(w,h)/38)),phase=time*.32,base=Math.min(w,h);
      const field=(x,y)=>{const X=(x-cx)/base,Y=(y-cy)/base;return Math.sin(X*18+phase)*Math.cos(Y*15-phase*.7)
        +.55*Math.sin((X+Y)*27-phase*1.3)+.32*Math.cos(Math.hypot(X*1.2,Y)*34-phase*1.7)+kick*.65*Math.sin(X*9-Y*12+time*2);};
      for(let y=0;y<h;y+=step){ctx.beginPath();let drawing=false;for(let x=0;x<w;x+=step){const v=field(x,y),ridge=Math.abs(v*spacing-Math.round(v*spacing));
        if(ridge<.12+treble*.035){if(!drawing){ctx.moveTo(x,y);drawing=true;}else ctx.lineTo(x,y);}else drawing=false;}
        ctx.strokeStyle=(Math.floor(y/spacing)%2)?c1:c2;ctx.globalAlpha=.25+mid*.18+kick*.22;ctx.lineWidth=.8+treble*.7;ctx.stroke();}
      ctx.beginPath();for(let ring=0;ring<9;ring++){const r=base*(.06+ring*.055)*(1+bass*.07+kick*.12);ctx.ellipse(cx,cy,r*1.18,r*.72,time*.08+ring*.12,0,Math.PI*2);}
      ctx.strokeStyle=c2;ctx.globalAlpha=.22+kick*.24;ctx.lineWidth=1+treble*.6;ctx.stroke();
    } else if (effectMode === 'pulsar') {
      const base=Math.min(w,h),spin=time*(1.4+bass*1.2)+kick*.7;ctx.save();ctx.translate(cx,cy);
      for(let beam=0;beam<2;beam++){const a=spin+beam*Math.PI,spread=.035+kick*.035+mid*.012,path=new Path2D();
        path.moveTo(0,0);path.lineTo(Math.cos(a-spread)*base*.72,Math.sin(a-spread)*base*.72);path.lineTo(Math.cos(a+spread)*base*.72,Math.sin(a+spread)*base*.72);path.closePath();
        ctx.fillStyle=beam?c1:c2;ctx.globalAlpha=.08+kick*.14+bass*.08;ctx.fill(path);
        ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(Math.cos(a)*base*.72,Math.sin(a)*base*.72);ctx.strokeStyle=beam?c1:c2;
        ctx.globalAlpha=.5+treble*.2+kick*.25;ctx.lineWidth=2+kick*3;ctx.shadowColor=beam?c1:c2;ctx.shadowBlur=14+kick*24;ctx.stroke();}
      for(let ring=0;ring<8;ring++){const r=base*(.07+ring*.045);ctx.beginPath();ctx.ellipse(0,0,r,r*.32,spin*.15+ring*.17,0,Math.PI*2);
        ctx.strokeStyle=ring%2?c1:c2;ctx.globalAlpha=.16+ring*.025+kick*.12;ctx.lineWidth=1+treble*.8;ctx.stroke();}
      ctx.beginPath();ctx.arc(0,0,base*(.018+kick*.008),0,Math.PI*2);ctx.fillStyle='#fff';ctx.globalAlpha=.96;ctx.shadowBlur=28+kick*42;ctx.fill();ctx.restore();
    } else if (effectMode === 'nebula') {
      const base=Math.min(w,h),phase=time*.28+bass*.12;ctx.save();ctx.translate(cx,cy);ctx.rotate(time*.035);
      for(let layer=0;layer<9;layer++){const r=base*(.055+layer*.047)*(1+kick*.14);ctx.beginPath();
        for(let i=0;i<=240;i++){const a=i/240*Math.PI*2,petal=1+.18*Math.cos(4*a+phase+layer*.24)+.07*Math.sin(9*a-phase*1.3);
          const x=Math.cos(a)*r*petal,y=Math.sin(a)*r*petal*(.58+.05*Math.sin(phase+layer));if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}
        ctx.closePath();ctx.strokeStyle=layer%2?c1:c2;ctx.globalAlpha=.16+layer*.035+treble*.1+kick*.1;ctx.lineWidth=1.2+layer*.18+kick*.45;
        ctx.shadowBlur=layer%3===0?8+kick*12:0;ctx.stroke();}
      for(let i=0;i<64;i++){const a=i/64*Math.PI*2+phase*(i%2?1:-1),r=base*(.12+.27*(.5+.5*Math.sin(time*.55+i*1.71)));
        ctx.beginPath();ctx.arc(Math.cos(a)*r,Math.sin(a)*r*.58,1+treble*1.5+kick*1.2,0,Math.PI*2);ctx.fillStyle=i%2?c1:c2;ctx.globalAlpha=.22+.4*(.5+.5*Math.sin(time+i));ctx.fill();}
      ctx.restore();ctx.beginPath();ctx.arc(cx,cy,base*(.025+kick*.009),0,Math.PI*2);ctx.fillStyle='#fff';ctx.globalAlpha=.95;ctx.shadowColor=c2;ctx.shadowBlur=22+kick*32;ctx.fill();
    } else if (effectMode === 'wormhole') {
      const base=Math.min(w,h),spin=time*.22+bass*.18;ctx.save();ctx.translate(cx,cy);
      for(let ring=0;ring<34;ring++){const t=ring/33,d=t*t*(1+kick*.16),rx=base*(.035+d*.52),ry=rx*(.48+.08*Math.sin(time*.5+ring*.19));ctx.beginPath();
        for(let i=0;i<=72;i++){const a=i/72*Math.PI*2,twist=spin+d*2.4+Math.sin(a*3+time+ring*.1)*.025,x=Math.cos(a+twist)*rx,y=Math.sin(a+twist)*ry;
          if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.closePath();ctx.strokeStyle=ring%2?c1:c2;ctx.globalAlpha=.12+t*.28+kick*.12;ctx.lineWidth=.8+t*1.6+treble*.5;ctx.stroke();}
      for(let ray=0;ray<48;ray++){const a=ray/48*Math.PI*2+spin;ctx.beginPath();ctx.moveTo(Math.cos(a)*base*.04,Math.sin(a)*base*.02);
        ctx.bezierCurveTo(Math.cos(a+.4)*base*.18,Math.sin(a+.4)*base*.12,Math.cos(a-.25)*base*.36,Math.sin(a-.25)*base*.22,
          Math.cos(a+spin*.15)*base*.56,Math.sin(a+spin*.15)*base*.27);ctx.strokeStyle=ray%2?c1:c2;ctx.globalAlpha=.12+treble*.12+kick*.12;ctx.lineWidth=.7+kick*.6;ctx.stroke();}
      ctx.restore();ctx.beginPath();ctx.arc(cx,cy,base*(.025+kick*.008),0,Math.PI*2);ctx.fillStyle='#020208';ctx.globalAlpha=.95;ctx.fill();ctx.strokeStyle=c2;ctx.globalAlpha=.65;ctx.lineWidth=2+kick;ctx.stroke();
    }
    ctx.restore();
  }

  function drawVisualizer(canvas, skipEffectTransition = false) {
    if (!canvas) return;
    const outputCtx = canvas.getContext('2d');
    let ctx = outputCtx;
    const w = canvas.width, h = canvas.height;
    const trail = vizParams.trail;
    const theme = document.documentElement.getAttribute('data-theme');
    // Fade previous visualization pixels without painting an opaque backdrop.
    // This keeps the independent fog canvas visible underneath every effect.
    outputCtx.save();
    outputCtx.globalCompositeOperation = 'destination-out';
    outputCtx.fillStyle = 'rgba(0,0,0,' + trail + ')';
    outputCtx.fillRect(0, 0, w, h);
    outputCtx.restore();
    const colors = getVizColors();
    const c1 = colors.c1, c2 = colors.c2;
    const time = performance.now() / 1000;
    const pulse = 1 + beatPulse * 0.35 + bassSmooth * 0.25;

    // Shared camera update and audible pulse: every fractal responds, not just the tree.
    updateFractalCamera(fractalMode);
    fractalFrame++;
    const bassKick = Math.min(1, bassSmooth * vizParams.sens);
    const hitKick = Math.min(1, beatPulse * vizParams.pulse);
    // Gentle, eased beat movement: a soft bass swell plus a short, rounded kick.
    const hitEase = hitKick * hitKick * (3 - 2 * hitKick);
    const beatScale = 1 + bassKick * 0.012 + hitEase * 0.032;
    const beatTurn = Math.sin(time * 2.1) * hitEase * 0.0014;
    const beatX = Math.sin(time * 2.7) * hitEase * 1.4;
    const beatY = Math.cos(time * 2.2) * hitEase * 1.1;
    if (effectMode !== 'fractals') {
      drawProceduralEffect(outputCtx, w, h, time, c1, c2);
      renderEffectTransition(outputCtx, w, h);
      return;
    }
    // В 2D рисуем напрямую; для 3D/4D сначала сохраняем чистый кадр фрактала
    // на отдельный холст, а затем проецируем его слоями на основной canvas.
    if (fractalDimension !== '2d') {
      if (!dimensionCanvas) {
        dimensionCanvas = document.createElement('canvas');
        dimensionCtx = dimensionCanvas.getContext('2d');
      }
      if (dimensionCanvas.width !== w || dimensionCanvas.height !== h) {
        dimensionCanvas.width = w;
        dimensionCanvas.height = h;
      }
      dimensionCtx.clearRect(0, 0, w, h);
      ctx = dimensionCtx;
    } else {
      ctx = outputCtx;
    }
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(beatTurn);
    ctx.translate(beatX, beatY);
    ctx.scale(beatScale, beatScale);
    ctx.translate(-w * 0.5, -h * 0.5);

    if (fractalMode === 'phoenix') drawPhoenixFractal(ctx, w, h, time);
    else if (fractalMode === 'dejong') drawDeJongAttractor(ctx, w, h, time, c1, c2);
    else if (fractalMode === 'ikeda') drawIkedaAttractor(ctx, w, h, time, c1, c2);
    else if (fractalMode === 'newton') drawNewtonFractal(ctx, w, h, time);
    else if (fractalMode === 'tricorn') drawTricorn(ctx, w, h, time);
    else if (fractalMode === 'clifford') drawCliffordAttractor(ctx, w, h, time, c1, c2);
    else if (fractalMode === 'mandelbrot') drawMandelbrotFamily(ctx, w, h, 'mandelbrot', time);
    else if (fractalMode === 'julia') drawMandelbrotFamily(ctx, w, h, 'julia', time);
    else if (fractalMode === 'burning') drawMandelbrotFamily(ctx, w, h, 'burning', time);
    else if (fractalMode === 'sierpinski') drawSierpinski(ctx, w, h, c1, c2);
    else if (fractalMode === 'koch') drawKoch(ctx, w, h, c1, c2);
    else if (fractalMode === 'dragon') drawDragon(ctx, w, h, c1);
    else if (fractalMode === 'fern') drawFern(ctx, w, h, c1, c2);
    else if (fractalMode === 'tree') {
        const baseLen = Math.min(w, h) * (0.16 + bassSmooth * 0.12) * pulse;
      const maxDepth = 5 + (midSmooth > 0.4 ? 1 : 0);
      ctx.save();
      ctx.translate(w * 0.5, h * 0.95);
      ctx.rotate(Math.sin(fractalRot) * 0.25);
      const tsc = 1 + Math.min(1.5, Math.log10(fractalZoom + 1) * 0.12);
      ctx.scale(tsc, tsc);
      applyProceduralZoom(ctx, 0, 0);
      drawFractalBranch(ctx, 0, 0, -Math.PI / 2, baseLen, 0, maxDepth, c1, c2);
      drawFractalBranch(ctx, -w * 0.25, -h * 0.05, -Math.PI / 2 - 0.4, baseLen * 0.7, 0, maxDepth - 1, c2, c1);
      drawFractalBranch(ctx, w * 0.25, -h * 0.05, -Math.PI / 2 + 0.4, baseLen * 0.7, 0, maxDepth - 1, c2, c1);
      ctx.restore();
    } else if (fractalMode === 'pythagoras') {
      drawPythagorasTree(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'carpet') {
      drawSierpinskiCarpet(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'square_spiral') {
      drawSquareSpiral(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'hilbert') {
      drawHilbert(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'vicsek') {
      drawVicsek(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'gosper') {
      drawGosper(ctx, w, h, c1, c2, time);
    } else if (fractalMode === 'spiral') {
      ctx.save();
      ctx.translate(w * 0.5, h * 0.5);
      applyProceduralZoom(ctx, 0, 0);
      const points = 1900;
      const maxRadius = Math.hypot(w, h) * 0.78;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = c1;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = Math.max(1.2, Math.min(2.4, Math.min(w, h) * 0.0025));
      ctx.beginPath();
      for (let i = 0; i < points; i++) {
        const progress = i / (points - 1);
        const a = i * 0.095 + time * (0.55 + bassSmooth * 0.35) + fractalRot;
        const r = progress * maxRadius * (1 + beatPulse * 0.025);
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r * 0.82;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      // A faint counter-rotating inner ribbon gives the full-screen spiral depth.
      ctx.strokeStyle = c2;
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = Math.max(0.8, Math.min(1.5, Math.min(w, h) * 0.0015));
      ctx.beginPath();
      for (let i = 0; i < points; i++) {
        const progress = i / (points - 1);
        const a = -i * 0.082 - time * 0.32 - fractalRot * 0.6;
        const r = progress * maxRadius * 0.88;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r * 0.82;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    if (fractalDimension !== '2d') {
      renderFractalDimension(outputCtx, dimensionCanvas, w, h, time, c1, c2);
    }
    ctx = outputCtx;

    tesseractAngle += 0.008 + bassSmooth * 0.015 + beatPulse * 0.02;
    const tessScale = Math.min(w, h) * (0.14 + midSmooth * 0.08) * pulse;

    if (shapeMode === 'tesseract') {
      projectTesseract(ctx, w * 0.5, h * 0.42, tessScale, tesseractAngle, c1);
    } else if (shapeMode === 'cube') {
      const s = tessScale * 0.8, a = tesseractAngle;
      const verts = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
      const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
      const proj = verts.map(function(v) {
        let x = v[0], y = v[1], z = v[2];
        let y1 = y * Math.cos(a * 0.7) - z * Math.sin(a * 0.7);
        let z1 = y * Math.sin(a * 0.7) + z * Math.cos(a * 0.7);
        let x1 = x * Math.cos(a) - z1 * Math.sin(a);
        z1 = x * Math.sin(a) + z1 * Math.cos(a);
        const p = 2.2 / (3 - z1 * 0.5);
        return [w * 0.5 + x1 * s * p, h * 0.42 + y1 * s * p];
      });
      ctx.strokeStyle = c2; ctx.globalAlpha = 0.6 + beatPulse * 0.3; ctx.lineWidth = 1.5;
      ctx.beginPath();
      edges.forEach(function(e) { ctx.moveTo(proj[e[0]][0], proj[e[0]][1]); ctx.lineTo(proj[e[1]][0], proj[e[1]][1]); });
      ctx.stroke(); ctx.globalAlpha = 1;
    } else if (shapeMode === 'sphere') {
      ctx.strokeStyle = c1; ctx.globalAlpha = 0.45 + midSmooth * 0.3; ctx.lineWidth = 1;
      for (let lat = -3; lat <= 3; lat++) {
        ctx.beginPath();
        for (let i = 0; i <= 48; i++) {
          const lon = (i / 48) * Math.PI * 2 + tesseractAngle;
          const la = (lat / 3) * (Math.PI / 2) * 0.85;
          const r = tessScale;
          const x = w * 0.5 + Math.cos(la) * Math.cos(lon) * r;
          const y = h * 0.42 + Math.sin(la) * r * 0.9;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    } else if (shapeMode === 'pentachoron' || shapeMode === '16cell' || shapeMode === '24cell') {
      projectTesseract(ctx, w * 0.5, h * 0.42, tessScale, tesseractAngle, c1);
    }
    renderEffectTransition(outputCtx, w, h);
  }

  function animateViz() {
    readAudio();
    drawFogParticles(performance.now());
    drawVisualizer(canvasL);
    animId = requestAnimationFrame(animateViz);
  }

  function startVisualizers() {
    resizeCanvases();
    if (animId) cancelAnimationFrame(animId);
    animateViz();
  }
  window.addEventListener('resize', resizeCanvases);

  // ========== SPOTIFY ==========
  const spotifyPresets = [["Nu Metal","Nu Metal Era","37i9dQZF1DXcfZ6moR6J0G"],["Nu Metal","Nu Metal Real Hits","5s9I7aXdnByCjZx59dcpJh"],["Nu Metal","Hectic Alternative Metal Mix","37i9dQZF1EIgBWHw8MXMvQ"],["Nu Metal","All Things Metal — Heavy / Nu Metal / Metalcore","27qH0CR6waZsRK2iE8Hqvi"],["Nu Metal","90s–00s Metal, Grunge & Nu Metal","1hKNLqMWLFckXIl5OcsUip"],["Alternative Metal","Metalcore","21mfDIn0Fx4LyDFahGKrhD"],["Alternative Metal","Metalcore / Screamo / Postcore / Hardcore","2miYsgjo06iRIsdq2Mshgm"],["Alternative Metal","Canadian Metalcore / Rock / Pop Punk","2lMJdCfUgY6gAcBkEYlaIT"],["Alternative Metal","Hardcore / Metalcore / Alternative","3xhfgLU67Er3EMAxT5QMdX"],["Alternative Metal","Blast Beat — Metalcore / Nu Metal / Pop Punk","7uKoDiwNqg0PSI4WkJxtjS"],["Alternative Rock","Angry Rock Mix","37i9dQZF1EIhPEivbiO6xe"],["Alternative Rock","Alternative Rock Mix","37i9dQZF1E4CPogRGAbHk2"],["Alternative Rock","Alternative Rock — De Music","0qiJ6HgvYPhTIZh3LxKu9x"],["Alternative Rock","Top 100 Alternative Rock Songs","4q2NzGlz5Nn6kB6Dh2vBKX"],["Alternative Rock","Alternative Rock 2026","1nyd7oaHJQ1eaToqBWNjbF"],["Alternative Rock","New Alternative Rock 2026","6Vofp0AwacnJ1cd5lfdbp5"],["Alternative Rock","Alternative Rock — 2000s","02r00WBLcwmrKQkrUqDrdq"],["Alternative Rock","90s–Present Rock: Alt / Metal / Grunge","5Las5uuvx1dqst9Nbawkbv"],["Alternative Rock","The Only Alternative Rock Playlist You Need","54NPBlQd8yVlLN1B8Qla3Z"],["Alternative Rock","Alternative Rock / Indie / New Wave","5n6DCYLLssNZsQ9DiWSAJk"],["Rock & Metal","50 Best Hard Rock Songs of All Time","0tUlEeTztvrzvuTa2rGsaI"],["Rock & Metal","Hard Rock Music Workout Party","6b9QGSWgki4a0XndkmZLli"],["Rock & Metal","Rock / Metal / Alternative","0w9jclfznUtiYE1EmvQpsH"],["Rock & Metal","Rock, Punk and Alternative Rock","7bCqbkUwSHJMwYdXuoWmax"],["Rock & Metal","Hard Rock / Metal Indie","04AuV6Ti7SkF9yGOGY9dsF"],["Rock & Metal","Grunge and Classic Rock","5TpEce0f3dY3znmnYUCXvh"],["Rock & Metal","Hard Rock / Grunge / Blues","5sRWCnCKz3pqKNOXjoloMx"],["Rock & Metal","Classic Rock Essentials","1YQJGVYX3W2X9crfK24Vro"],["Rock & Metal","Classic Rock — Deep Cuts","0x6F3iUfFW0pyAlXlgUxVk"],["Rock & Metal","Hard Rock / Punk / Grunge","0uhXY207fbzeF1WqNKG7Wi"],["Punk & Pop Punk","Today's Punk","37i9dQZF1DXdOAw8BT7AHt"],["Punk & Pop Punk","Punk Rock — Mindysan","0TFZ55Sgu6q3meLOjRexRo"],["Punk & Pop Punk","Punk Rock — Acclaimed Music","6oXdxoCBoDcX5FWJi7kc2v"],["Punk & Pop Punk","Punk / Goth / Post Punk / Hardcore","2PdDOTD8xiQc2rMYTrUhDV"],["Punk & Pop Punk","Ultimate Punk","1Y0r8II2PAGMN6DnxYil8Q"],["Punk & Pop Punk","Punk Playlist","5I70sI8EO34DWAKjJW6W8V"],["Punk & Pop Punk","Pop Punk Ecstasy","09x4PqfMBz5SyvA10O3Qhd"],["Punk & Pop Punk","Pop Punk — FeelsLikeMusic","7oihc5oLEdtTOFB2iAUD3Y"],["Punk & Pop Punk","Pop Punk Covers","02Ub4Wspu3YCNtuk6KXygS"],["Punk & Pop Punk","2000s Pop Punk / Emo / Post-Hardcore","3desIplja4oaRyRzUIEkuf"],["Punk & Pop Punk","MTV Rocks — Pop Punk / Alternative","2UwoubD8yJMGvEuv2M7g30"],["Emo & Post-Hardcore","Alternative Emo Mix","37i9dQZF1EIdtr56ell4am"],["Emo & Post-Hardcore","A Day To Remember Mix","1pLkHqQqUCos3AuyufXkWt"],["Emo & Post-Hardcore","Yellowcard Mix","09KcSI2YG17tbpoXVDOAoh"],["Emo & Post-Hardcore","Plain White T's Mix","6i3xWhmKMBT2Qb84Fczfhc"],["Emo & Post-Hardcore","Linkin Park Sound Influence","3za7gbHkfT9hoamLmoJOJh"],["Emo & Post-Hardcore","Rock for People — Official","41nWIGAE8gI9sZNC1f4nSs"],["Mixed Rock","Alt Rock / Pop Punk / Post Grunge / Nu Metal","3zoYAu4jNarvpSQ8KcvNuu"],["Mixed Rock","90s–Now Alternative Rock Hidden Gems","1GWrHfQ2VpBXAcmD5jvWhj"],["Mixed Rock","Rock / Punk / Alternative — Indie Selection","5AbpRsRjcHi7vIDslncfSo"]];
  const spotifyPreset = document.getElementById('spotifyPreset');
  if (spotifyPreset) {
    const groups = {};
    spotifyPresets.forEach(function(item) {
      if (!groups[item[0]]) {
        groups[item[0]] = document.createElement('optgroup');
        groups[item[0]].label = item[0];
        spotifyPreset.appendChild(groups[item[0]]);
      }
      const option = document.createElement('option');
      option.value = 'https://open.spotify.com/playlist/' + item[2];
      option.textContent = item[1];
      groups[item[0]].appendChild(option);
    });
    spotifyPreset.addEventListener('change', function() {
      const embedUrl = toSpotifyEmbed(spotifyPreset.value);
      if (embedUrl && loadSpotifyEntity(spotifyPreset.value)) {
        if (spotifyLink) spotifyLink.value = spotifyPreset.value;
        chrome.storage.local.set({ spotify_embed: embedUrl });
      }
    });
  }

  const spotifyPeek = document.getElementById('spotifyPeek');
  let spotifyCollapseTimer = null;

  function cancelSpotifyCollapse() {
    if (spotifyCollapseTimer) {
      clearTimeout(spotifyCollapseTimer);
      spotifyCollapseTimer = null;
    }
  }

  // Автосворачивание не выключает плеер: он остаётся доступен через нижний ярлычок.
  function scheduleSpotifyCollapse() {
    cancelSpotifyCollapse();
    if (!spotifyDock || !spotifyDock.classList.contains('visible')) return;
    spotifyCollapseTimer = setTimeout(function() {
      if (!spotifyDock.matches(':hover') && !(spotifyPeek && spotifyPeek.matches(':hover'))) {
        spotifyDock.classList.add('collapsed');
      }
    }, 1000);
  }

  function showSpotifyDock() {
    if (!spotifyDock) return;
    cancelSpotifyCollapse();
    spotifyDock.classList.add('visible');
    spotifyDock.classList.remove('collapsed');
    const dockButton = document.getElementById('spotifyDockBtn');
    if (dockButton) dockButton.classList.add('active');
    chrome.storage.local.set({ spotify_dock: true });
  }

  function hideSpotifyDock() {
    if (!spotifyDock) return;
    cancelSpotifyCollapse();
    spotifyDock.classList.remove('visible', 'collapsed');
    const dockButton = document.getElementById('spotifyDockBtn');
    if (dockButton) dockButton.classList.remove('active');
    chrome.storage.local.set({ spotify_dock: false });
  }

  if (spotifyDock) {
    spotifyDock.addEventListener('pointerenter', cancelSpotifyCollapse);
    spotifyDock.addEventListener('pointerleave', scheduleSpotifyCollapse);
  }
  if (spotifyPeek) {
    spotifyPeek.addEventListener('pointerenter', showSpotifyDock);
    spotifyPeek.addEventListener('focus', showSpotifyDock);
  }
  function toSpotifyUri(url) {
    url = (url || '').trim();
    if (!url) return null;
    const match = url.match(/open\.spotify\.com\/(?:embed\/)?(track|playlist|album|episode|artist)\/([a-zA-Z0-9]+)/);
    if (match) return 'spotify:' + match[1] + ':' + match[2];
    const uri = url.match(/spotify:(track|playlist|album|episode|artist):([a-zA-Z0-9]+)/);
    return uri ? uri[0] : null;
  }
  function toSpotifyEmbed(url) {
    const uri = toSpotifyUri(url);
    return uri ? 'https://open.spotify.com/embed/' + uri.replace('spotify:', '').replace(':', '/') + '?utm_source=generator&theme=0' : null;
  }
  function loadSpotifyEntity(url) {
    const uri = toSpotifyUri(url);
    if (!uri) return false;
    pendingSpotifyUrl = 'https://open.spotify.com/' + uri.replace('spotify:', '').replace(':', '/');
    if (spotifyController) spotifyController.loadUri(uri);
    else if (spotifyEmbed) {
      const fallbackFrame = spotifyEmbed.querySelector('iframe');
      if (fallbackFrame) fallbackFrame.src = toSpotifyEmbed(uri);
    }
    return true;
  }
  window.onSpotifyIframeApiReady = function(IFrameAPI) {
    if (!spotifyEmbed) return;
    // Remove the plain iframe fallback before the API creates its managed player.
    spotifyEmbed.innerHTML = '';
    IFrameAPI.createController(spotifyEmbed, {
      uri: toSpotifyUri(pendingSpotifyUrl) || 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
      width: '100%', height: '352'
    }, function(controller) {
      spotifyController = controller;
      const uri = toSpotifyUri(pendingSpotifyUrl);
      if (uri) controller.loadUri(uri);
    });
  };

  const spotifyDockBtn = document.getElementById('spotifyDockBtn');
  if (spotifyDockBtn) spotifyDockBtn.addEventListener('click', async function() {
    showSpotifyDock();
    await startTabAudio();
  });

  const spotifyHideBtn = document.getElementById('spotifyHideBtn');
  if (spotifyHideBtn) spotifyHideBtn.addEventListener('click', hideSpotifyDock);
  const spotifySyncBtn = document.getElementById('spotifySyncBtn');
  if (spotifySyncBtn) spotifySyncBtn.addEventListener('click', function() { startTabAudio(); });
  const spotifyLoginBtn = document.getElementById('spotifyLoginBtn');
  if (spotifyLoginBtn) spotifyLoginBtn.addEventListener('click', function() {
    chrome.tabs.create({ url: 'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F', active: true });
  });
  const spotifyLoadBtn = document.getElementById('spotifyLoadBtn');
  if (spotifyLoadBtn) spotifyLoadBtn.addEventListener('click', function() {
    const emb = toSpotifyEmbed(spotifyLink && spotifyLink.value);
    if (emb && loadSpotifyEntity(spotifyLink.value)) {
      chrome.storage.local.set({ spotify_embed: emb });
    }
  });
  if (spotifyLink) spotifyLink.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && spotifyLoadBtn) spotifyLoadBtn.click();
  });

  chrome.storage.local.get(['spotify_embed'], function(res) {
    if (res.spotify_embed) {
      pendingSpotifyUrl = res.spotify_embed;
      if (spotifyController) loadSpotifyEntity(res.spotify_embed);
      else if (spotifyEmbed) {
        const fallbackFrame = spotifyEmbed.querySelector('iframe');
        if (fallbackFrame) fallbackFrame.src = toSpotifyEmbed(res.spotify_embed);
      }
    }
    showSpotifyDock();
    // После первоначального появления панель сама компактно свернётся,
    // если курсор не находится над ней.
    scheduleSpotifyCollapse();
  });

  // Flyouts
  const themeFlyout = document.getElementById('themeFlyout');
  const vizFlyout = document.getElementById('vizFlyout');
  const themeToggle = document.getElementById('themeToggle');
  const vizToggle = document.getElementById('vizToggle');
  if (themeToggle) themeToggle.addEventListener('click', function(e) {
    e.stopPropagation();
    const open = themeFlyout && !themeFlyout.hidden;
    if (vizFlyout) vizFlyout.hidden = true;
    if (themeFlyout) themeFlyout.hidden = open;
  });
  if (vizToggle) vizToggle.addEventListener('click', function(e) {
    e.stopPropagation();
    const open = vizFlyout && !vizFlyout.hidden;
    if (themeFlyout) themeFlyout.hidden = true;
    if (vizFlyout) vizFlyout.hidden = open;
  });
  document.addEventListener('click', function() {
    if (themeFlyout) themeFlyout.hidden = true;
    if (vizFlyout) vizFlyout.hidden = true;
  });
  if (themeFlyout) themeFlyout.addEventListener('click', function(e) {
    e.stopPropagation();
    const btn = e.target.closest('.theme-btn');
    if (btn) { setTheme(btn.dataset.theme); themeFlyout.hidden = true; }
  });
  if (vizFlyout) vizFlyout.addEventListener('click', function(e) {
    e.stopPropagation();
    const btn = e.target.closest('.viz-opt');
    if (!btn) return;
    if (btn.dataset.fractal) {
      effectMode = 'fractals';
      localStorage.setItem('gmt_effect', effectMode);
      updateEffectButtons();
      fractalMode = btn.dataset.fractal;
      localStorage.setItem('gmt_fractal', fractalMode);
      fractalZoom = fractalMode === 'sierpinski' ? 8 : 1;
      fractalZoomDirection = 1;
      fractalFrame = 0;
      fractalLastCameraTime = 0;
      if (fractalMode === 'julia') {
        fractalPanX = 0;
        fractalPanY = 0;
      } else if (fractalMode === 'burning') {
        fractalPanX = -1.7443359375;
        fractalPanY = -0.0000000001;
      } else {
        fractalPanX = -0.743643887037151;
        fractalPanY = 0.13182590420533;
      }
      vizFlyout.querySelectorAll('[data-fractal]').forEach(function(b) {
        b.classList.toggle('active', b.dataset.fractal === fractalMode);
      });
    }
    if (btn.dataset.shape) {
      effectMode = 'fractals';
      localStorage.setItem('gmt_effect', effectMode);
      updateEffectButtons();
      shapeMode = btn.dataset.shape;
      localStorage.setItem('gmt_shape', shapeMode);
      vizFlyout.querySelectorAll('[data-shape]').forEach(function(b) {
        b.classList.toggle('active', b.dataset.shape === shapeMode);
      });
    }
  });

  function updateEffectButtons() {
    document.querySelectorAll('[data-effect]').forEach(function(button) {
      button.classList.toggle('active', button.dataset.effect === effectMode);
    });
  }
  if (vizFlyout) {
    vizFlyout.querySelectorAll('[data-effect]').forEach(function(button) {
      button.addEventListener('click', function(event) {
        event.stopPropagation();
        effectMode = button.dataset.effect;
        localStorage.setItem('gmt_effect', effectMode);
        updateEffectButtons();
      });
    });
  }
  updateEffectButtons();

  document.querySelectorAll('[data-fractal]').forEach(function(b) {
    b.classList.toggle('active', b.dataset.fractal === fractalMode);
  });
  document.querySelectorAll('[data-shape]').forEach(function(b) {
    b.classList.toggle('active', b.dataset.shape === shapeMode);
  });


  // Переключатель размерности расположен прямо в заголовке «Фракталы».
  const dimensionSwitch = document.getElementById('fractalDimensionSwitch');
  function setFractalDimension(mode) {
    if (!['2d', '3d', '4d', '5d', '6d'].includes(mode)) return;
    fractalDimension = mode;
    localStorage.setItem('gmt_dimension', mode);
    if (dimensionSwitch) {
      dimensionSwitch.querySelectorAll('[data-dimension]').forEach(function(button) {
        const active = button.dataset.dimension === mode;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  }
  if (dimensionSwitch) {
    dimensionSwitch.addEventListener('click', function(event) {
      event.stopPropagation();
      const button = event.target.closest('[data-dimension]');
      if (button) setFractalDimension(button.dataset.dimension);
    });
  }
  setFractalDimension(fractalDimension);

  const autoEffectsToggle = document.getElementById('autoEffectsToggle');
  if (autoEffectsToggle) {
    autoEffectsToggle.addEventListener('click', function(event) {
      event.stopPropagation();
      setAutoEffects(!autoEffectsEnabled);
    });
  }
  setAutoEffects(autoEffectsEnabled);

  // Viz param sliders
  function refreshSliderLabels() {
    document.querySelectorAll('#vizSliders [data-param]').forEach(function(input) {
      const key = input.dataset.param;
      input.value = vizParams[key];
      const lab = document.querySelector('#vizSliders .val[data-for="' + key + '"]');
      if (lab) lab.textContent = Number(input.value).toFixed(2);
    });
  }
  document.querySelectorAll('#vizSliders [data-param]').forEach(function(input) {
    const key=input.dataset.param;
    // Пульс бита не должен стартовать с нуля: иначе удары обнаруживаются,
    // но процедурные формы не получают амплитуду для движения.
    const target = key === 'sens' || key === 'zoomSpeed'
      ? Number(input.max)
      : key === 'pulse' ? 1.0 : Number(input.min);
    vizParams[key]=target; input.value=target;
  });
  localStorage.setItem('gmt_params',JSON.stringify(vizParams));
  refreshSliderLabels();
  const vizSliders = document.getElementById('vizSliders');
  if (vizSliders) {
    vizSliders.addEventListener('input', function(e) {
      const input = e.target;
      if (!input.dataset.param) return;
      const key = input.dataset.param;
      vizParams[key] = parseFloat(input.value);
      localStorage.setItem('gmt_params', JSON.stringify(vizParams));
      const lab = document.querySelector('#vizSliders .val[data-for="' + key + '"]');
      if (lab) lab.textContent = Number(input.value).toFixed(2);
    });
    // don't close flyout when dragging
    vizSliders.addEventListener('click', function(e) { e.stopPropagation(); });
    vizSliders.addEventListener('pointerdown', function(e) { e.stopPropagation(); });
  }

  async function init() {
    loadTheme();
    await loadTiles();
    const storedDashboard = await new Promise(resolve => chrome.storage.local.get([WIDGETS_KEY, DASHBOARD_ORDER_KEY], result => resolve(result)));
    dashboardOrder = Array.isArray(storedDashboard[DASHBOARD_ORDER_KEY]) ? storedDashboard[DASHBOARD_ORDER_KEY] : [];
    widgets = Array.isArray(storedDashboard[WIDGETS_KEY]) ? storedDashboard[WIDGETS_KEY].filter(widget => widget && widget.id && ['weather','clock','calendar'].includes(widget.type)) : [];
    renderTiles();
    startVisualizers();
  }
  init();
})();
