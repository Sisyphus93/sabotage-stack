    // Solo auto-drop is configurable; the default retains the audited 3.5 s cadence.
    const SOLO_AUTO_DROP_DEFAULT = '3.5';
    const SOLO_AUTO_DROP_SETTINGS = Object.freeze(['3.5', '10', 'off']);
    const SOLO_AUTO_DROP_STORAGE_KEY = 'sabotage-stack-solo-auto-drop-v1';
    const SOLO_AUTO_DROP_VOTE_PAUSE_SECONDS = 2;
    const SOLO_AUTO_DROP_RING_AFTER = 1;
    function loadSoloAutoDropSetting() {
      try {
        const saved = window.localStorage && window.localStorage.getItem(SOLO_AUTO_DROP_STORAGE_KEY);
        return SOLO_AUTO_DROP_SETTINGS.includes(saved) ? saved : SOLO_AUTO_DROP_DEFAULT;
      } catch (_) { return SOLO_AUTO_DROP_DEFAULT; }
    }
    let soloAutoDropSetting = loadSoloAutoDropSetting();
    // Themes are presentation only: game logic always works in the canonical Paper colours (Core.PALETTE), and the canvas
    // maps them to the active theme at draw time (SUNSET_COLOR_MAP), so switching theme mid-run recolours the tower.
    const THEME_STORAGE_KEY = 'sabotage-stack-theme-v1';
    const THEME_NAMES = Object.freeze(['paper', 'sunset', 'primetime']);
    const normalizeTheme = name => THEME_NAMES.includes(name) ? name : 'paper';
    const SUNSET_COLOR_MAP = Object.freeze({
      '#E3A33B': '#FFC53D', '#2F8478': '#2EC4B6', '#7FA6BD': '#9B5DE5',
      '#D5472F': '#FF5964', '#7A6AA6': '#B983FF', '#C96F8A': '#FF8FAB'
    });
    const PRIMETIME_COLOR_MAP = Object.freeze({
      '#E3A33B': '#FFC83D', '#2F8478': '#35D0E8', '#7FA6BD': '#F2F5FF',
      '#D5472F': '#E5322D', '#7A6AA6': '#9B8CFF', '#C96F8A': '#FF7FA8'
    });
    const THEME_COLOR_MAPS = Object.freeze({ sunset: SUNSET_COLOR_MAP, primetime: PRIMETIME_COLOR_MAP });
    const THEME_INK = Object.freeze({ paper: '#2A2520', sunset: '#FFF3E2', primetime: '#FFFFFF' });
    let currentTheme = normalizeTheme(document.documentElement && document.documentElement.dataset.theme);
    function themeInk() { return THEME_INK[currentTheme] || THEME_INK.paper; }
    function themedColor(color) {
      const map = THEME_COLOR_MAPS[currentTheme];
      if (!map || typeof color !== 'string') return color;
      return map[color.toUpperCase()] || color;
    }
    function applyTheme(name, persist = true) {
      const next = normalizeTheme(name);
      currentTheme = next;
      document.documentElement.dataset.theme = next;
      if (elements.themeSelect) elements.themeSelect.value = next;
      const meta = document.getElementById('theme-color-meta');
      if (meta) meta.setAttribute('content', { sunset: '#170B33', primetime: '#0A1A55' }[next] || '#F4EDDF');
      if (persist) {
        try { if (window.localStorage) window.localStorage.setItem(THEME_STORAGE_KEY, next); } catch (_) { /* storage unavailable: theme lasts for this page view */ }
      }
      if (game) drawGame();
      if (multiplayer.resultPayload && elements.mpResults && !elements.mpResults.hidden && document.body.dataset.screen === 'results') {
        const pickerHadFocus = document.activeElement === elements.themeSelect;
        showMultiplayerResults(multiplayer.resultPayload);
        if (pickerHadFocus && elements.themeSelect) elements.themeSelect.focus({ preventScroll: true });
      }
      return next;
    }
    const ROASTS = [
      'That block has commitment issues.',
      'A bold choice for a rectangle.',
      'The tower asked for a second opinion.',
      'Chat spotted the wobble. Very observant.',
      'Steady now, that was nearly architecture.',
      'The block is having a little think.',
      'A brave bit of structural optimism.',
      'The tower would like a quieter evening.'
    ];
    const AUDIO_CUES = (() => {
      try {
        const rows = JSON.parse(document.getElementById('audio-cue-sheet').textContent || '[]');
        return Object.freeze(Object.fromEntries(rows.map(row => [row.event, row.cue])));
      } catch (_) { return Object.freeze({}); }
    })();

