    const Replication = window.SabotageStackReplication;

    const elements = {
      gameAnnouncement: document.getElementById('game-announcement'),
      motionSelect: document.getElementById('motion-select'), motionSummary: document.getElementById('sabotage-guide-summary'), roomMotionStatus: document.getElementById('room-motion-status'), mpMotionStatus: document.getElementById('multiplayer-motion-status'),
      themeSelect: document.getElementById('theme-select'), soloAutoDropSelect: document.getElementById('solo-auto-drop-select'), soloAutoDropHelp: document.getElementById('solo-auto-drop-help'),
      soundToggle: document.getElementById('sound-toggle'), soundLabel: document.getElementById('sound-label'), soundStatus: document.getElementById('sound-status'),
      title: document.getElementById('title-screen'), lobby: document.getElementById('room-screen'), game: document.getElementById('game-screen'), results: document.getElementById('results-screen'),
      start: document.getElementById('start-button'), devStart: document.getElementById('dev-mode-button'), devPanel: document.getElementById('dev-panel'), devPanelTitle: document.getElementById('dev-panel-title'), devPanelDescription: document.getElementById('dev-panel-description'), devEffectDescription: document.getElementById('dev-effect-description'), devEffects: document.getElementById('dev-effects'), devReset: document.getElementById('dev-reset-button'), devDrop: document.getElementById('dev-drop-button'), devFeedback: document.getElementById('dev-feedback'), how: document.getElementById('how-button'), closeHow: document.getElementById('close-how'), dialog: document.getElementById('how-dialog'),
      joinButton: document.getElementById('join-game-button'), joinDialog: document.getElementById('join-dialog'), joinForm: document.getElementById('join-form'), joinCode: document.getElementById('join-room-code'), joinName: document.getElementById('join-display-name'), joinStatus: document.getElementById('join-status'), closeJoin: document.getElementById('close-join'), cancelJoin: document.getElementById('cancel-join'),
      hostModeButtons: Array.from(document.querySelectorAll('[data-host-mode]')), modeLabel: document.getElementById('connection-mode-label'), gameModeKicker: document.getElementById('game-mode-kicker'), multiplayerStatus: document.getElementById('multiplayer-status'),
      roomMode: document.getElementById('room-mode-label'), roomConnection: document.getElementById('room-connection-status'), roomCode: document.getElementById('room-code-display'), roomInviteHint: document.getElementById('room-invite-hint'), roomPlayerCount: document.getElementById('room-player-count'), roomPlayers: document.getElementById('room-player-list'), roomStatus: document.getElementById('room-lobby-status'), roomStart: document.getElementById('room-start-button'), roomReturn: document.getElementById('room-return-button'), roomRematch: document.getElementById('room-rematch-button'), roomLeave: document.getElementById('room-leave-button'), roomClose: document.getElementById('room-close-button'), copyRoomLink: document.getElementById('copy-room-link'),
      mpHostStatus: document.getElementById('multiplayer-host-status'), resultsHostStatus: document.getElementById('results-host-status'),
      teamSkip: document.getElementById('team-skip-button'), teamReady: document.getElementById('team-ready-button'),
      mpCard: document.getElementById('multiplayer-card'), mpMode: document.getElementById('multiplayer-mode-label'), mpCode: document.getElementById('multiplayer-room-code'), mpTurnHeading: document.getElementById('multiplayer-turn-heading'), mpTurnStatus: document.getElementById('multiplayer-turn-status'), mpSabotageAnnouncement: document.getElementById('multiplayer-sabotage-announcement'), mpTurnTimerLabel: document.getElementById('multiplayer-turn-timer-label'), mpTurnTimer: document.getElementById('multiplayer-turn-timer'), mpPlayers: document.getElementById('multiplayer-player-list'), mpResults: document.getElementById('multiplayer-results'), soloResultLayout: document.getElementById('solo-result-layout'),
      pause: document.getElementById('solo-pause-button'), menu: document.getElementById('menu-button'), again: document.getElementById('again-button'), resultsMenu: document.getElementById('results-menu-button'), gameHeading: document.getElementById('game-heading'), controlRow: document.getElementById('control-row'), controlHelp: document.getElementById('control-help'),
      gameStage: document.getElementById('game-stage'), gameCanvas: document.getElementById('game-canvas'), drop: document.getElementById('drop-button'), dropLabel: document.getElementById('drop-label'), dropKey: document.getElementById('drop-key'),
      height: document.getElementById('height-display'), statHeight: document.getElementById('stat-height'), statPerfects: document.getElementById('stat-perfects'), statSpeed: document.getElementById('stat-speed'), bestInline: document.getElementById('best-inline'),
      motion: document.getElementById('motion-chip'), canvasHint: document.getElementById('canvas-hint'), roundStatus: document.getElementById('round-status'),
      voteCard: document.getElementById('vote-card'), statsCard: document.getElementById('stats-card'), effectCard: document.getElementById('effect-card'),
      voteCountdown: document.getElementById('vote-countdown'), voteSubtitle: document.getElementById('vote-subtitle'), voteHelp: document.getElementById('vote-help'), voteState: document.getElementById('vote-state-label'), voteProgress: document.getElementById('vote-progress-fill'), voteButtons: Array.from(document.querySelectorAll('.vote-option')),
      stageVoteStrip: document.getElementById('stage-vote-strip'), stageVoteButtons: Array.from(document.querySelectorAll('.stage-vote-chip')),
      effectIconUse: document.getElementById('effect-icon-use'), effectName: document.getElementById('effect-name'), effectCaption: document.getElementById('effect-caption'), effectTime: document.getElementById('effect-time'), effectMeter: document.getElementById('effect-meter-fill'),
      toast: document.getElementById('canvas-toast'), autoDropRing: document.getElementById('auto-drop-ring'), autoDropLeft: document.querySelector('#auto-drop-ring .auto-drop-left'), perfect: document.getElementById('perfect-banner'), chatFlavor: document.getElementById('chat-flavor-pop'),
      resultTitle: document.getElementById('result-title'), resultSubtitle: document.getElementById('result-subtitle'), resultScore: document.getElementById('result-score'), resultBest: document.getElementById('result-best'), resultPerfects: document.getElementById('result-perfects'), resultFallen: document.getElementById('result-fallen'), resultScale: document.getElementById('result-scale'),
      titleBest: document.getElementById('title-best'), titleBestMobile: document.getElementById('title-best-mobile'), sabotageList: document.getElementById('sabotage-list')
    };
    function updateSoloAutoDropHelp() {
      if (!elements.soloAutoDropHelp) return;
      elements.soloAutoDropHelp.textContent = soloAutoDropSetting === '3.5'
        ? 'Standard timing. The timer pauses for the first 2 seconds of each vote.'
        : soloAutoDropSetting === '10'
          ? '10-second timer. This solo run will be labelled Assisted; the first 2 seconds of each vote pause the timer.'
          : 'Auto-drop is off. This solo run will be labelled Assisted.';
    }
    function setSoloAutoDropSetting(value) {
      soloAutoDropSetting = SOLO_AUTO_DROP_SETTINGS.includes(value) ? value : SOLO_AUTO_DROP_DEFAULT;
      elements.soloAutoDropSelect.value = soloAutoDropSetting;
      updateSoloAutoDropHelp();
      try { if (window.localStorage) window.localStorage.setItem(SOLO_AUTO_DROP_STORAGE_KEY, soloAutoDropSetting); } catch (_) { /* storage unavailable: keep the choice for this page view */ }
    }
    elements.soloAutoDropSelect.value = soloAutoDropSetting;
    updateSoloAutoDropHelp();
    const MOTION_STORAGE_KEY = 'sabotage-stack-motion-v1';
    const motionPreferenceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let motionSetting = 'system';
    try { const saved = window.localStorage && window.localStorage.getItem(MOTION_STORAGE_KEY); if (['system', 'full', 'reduced'].includes(saved)) motionSetting = saved; } catch (_) {}
    function localReducedMotion() { return motionSetting === 'reduced' || (motionSetting === 'system' && motionPreferenceQuery.matches); }
    let reducedMotion = localReducedMotion();
    let game = null;
    let devReturnState = null;
    let devSelectedId = 'turbo';
    const devEffectButtons = [];
    let sessionBest = 0;
    let resultData = null;
    let resultReveal = 1;
    let resultScale = 1;
    let resultShownAt = 0;
    let soloVoteNumber = 0;
    let spaceDropKeyHeld = false;
    let spaceDropTarget = null;
    let lastFrame = 0;
    let uiClock = 0;
    const MP_SESSION_KEY = 'sabotage-stack-room-session-v1';
    const ROOM_SYNC_RETRY_MS = 2500;
    const multiplayer = {
      active: false, role: null, mode: null, code: null, playerId: null, resumeToken: null,
      socket: null, connected: false, room: null, remoteGame: null, pendingAction: null, deltaBaseline: null, syncPending: false, syncTimer: null,
      explicitLeave: false, reconnectTimer: null, reconnectDelay: 800, pingTimer: null, connectionTimers: [],
      positionSequence: 0, lastPositionSentAt: 0, dropPending: false, lobbyViewPhase: null,
      dropRequestPrefix: Math.random().toString(36).slice(2, 10), dropRequestSequence: 0,
      pendingDropId: null, pendingDropContext: null, forceServerPosition: false,
      lastEffectKey: '', resultPayload: null, sessionBest: 0
    };
    const AudioContextConstructor = typeof window.AudioContext === 'function' ? window.AudioContext
      : typeof window.webkitAudioContext === 'function' ? window.webkitAudioContext : null;
    let audioContext = null;
    let masterGain = null;
    const SOUND_STORAGE_KEY = 'sabotage-stack-sound-v1';
    let soundEnabled = false;
    try { soundEnabled = window.localStorage && window.localStorage.getItem(SOUND_STORAGE_KEY) === 'on'; } catch (_) {}
    let audioStarting = false;
    let audioUnavailable = !AudioContextConstructor;
    let ambientBed = null;
    const POSITION_AUDIO_KEY = 'sabotage-stack-position-tone-v1';
    let positionAudioEnabled = false;
    try { positionAudioEnabled = window.localStorage && window.localStorage.getItem(POSITION_AUDIO_KEY) === 'on'; } catch (_) {}
    let positionTone = null;
    const AMBIENT_CHORDS = Object.freeze([
      [261.63, 329.63, 392.00], [220.00, 261.63, 329.63],
      [174.61, 220.00, 261.63], [196.00, 246.94, 293.66]
    ]);

    // The live vote as the 2D vote buttons and the 3D crowd show it: the server's tally in a room, otherwise the
    // local ballots with the solo pick weighted as in resolveVote, and that pick. Null outside a vote.
    function voteTally() {
      if (!game || !game.vote || game.phase !== 'playing') return null;
      const vote = game.vote;
      if (multiplayer.active && game.multiplayer) {
        return { counts: vote.counts || Core.countVotes(vote.votes, vote.options), total: Number(vote.totalVotes) || 0, pick: null };
      }
      const votes = Core.weightSoloPick(vote.votes);
      return { counts: Core.countVotes(votes, vote.options), total: votes.size, pick: vote.votes.get('you') || null };
    }
    // A host or spectator watching a Competitive round sees every stack side by side (the arena), not one tower.
    function watchingArena() {
      return Boolean(game && game.multiplayer && game.mode === 'competitive' && multiplayer.role !== 'player');
    }

    // Bridge for the 3D layer (public/stack3d.js). It exposes a read-only view of the live state. The layer draws the world;
    // DOM state, announcements, audio and input stay here.
    const stackHostView = { screen: 'title', theme: 'paper', reduced: false, game: null, mp: multiplayer, results: null, resultReveal: 0, Core, ballot: null, arena: false };
    const stackHost = {
      version: 1, active: false, snapshot: null,
      view() {
        stackHostView.screen = document.body.dataset.screen || 'title'; stackHostView.theme = currentTheme; stackHostView.reduced = reducedMotion;
        stackHostView.game = game; stackHostView.results = resultData; stackHostView.resultReveal = resultReveal;
        stackHostView.ballot = voteTally(); stackHostView.arena = watchingArena();
        return stackHostView;
      },
      setActive(flag) {
        stackHost.active = Boolean(flag);
        if (game) drawGame();
      }
    };
    window.SabotageStackHost = stackHost;
    function setScreen(name) {
      const changed = document.body.dataset.screen !== name;
      const screens = [['title', elements.title], ['lobby', elements.lobby], ['game', elements.game], ['results', elements.results]];
      for (const [key, node] of screens) {
        const active = key === name;
        node.classList.toggle('is-active', active);
        node.setAttribute('aria-hidden', active ? 'false' : 'true');
      }
      document.body.dataset.screen = name;
      if (changed && name === 'title') resetGameAnnouncements();
      // A fresh game starts at the top of its screen; scrollTop (not scrollTo) keeps jsdom quiet in the tests.
      if (changed && name === 'game') document.documentElement.scrollTop = 0;
    }
