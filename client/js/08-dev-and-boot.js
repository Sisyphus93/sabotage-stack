    function populateSabotageGuide() {
      for (const sabotage of SABOTAGES) {
        const li = document.createElement('li');
        const icon = document.createElement('span');
        icon.className = 'sabotage-guide-icon';
        icon.setAttribute('aria-hidden', 'true');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 32 32');
        svg.setAttribute('focusable', 'false');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `#sabotage-symbol-${sabotage.id}`);
        svg.append(use);
        icon.append(svg);
        const copy = document.createElement('div');
        copy.className = 'sabotage-guide-copy';
        const name = document.createElement('strong');
        name.textContent = sabotage.name;
        const description = document.createElement('span');
        // The Teamwork lifetime comes from the catalogue flags, never a hand-written id list: a new team-global or
        // drop-counted Sabotage automatically gets the right sentence, and the budget is the one shared constant.
        description.textContent = sabotage.effect + ' Teamwork: ' + (Core.TEAM_GLOBAL_IDS.includes(sabotage.id)
          ? `lasts for ${Core.EFFECT_DROP_BUDGET} affected landings without a time limit. These are the next ${Core.EFFECT_DROP_BUDGET} team landings.`
          : Core.DROP_COUNTED_IDS.includes(sabotage.id)
            ? `lasts for ${Core.EFFECT_DROP_BUDGET} affected landings without a time limit. These are the affected player’s next ${Core.EFFECT_DROP_BUDGET} landings.`
            : 'lasts until the affected player lands a block.');
        copy.append(name, description);
        li.append(icon, copy);
        elements.sabotageList.append(li);
      }
    }
    function populateDevEffects() {
      const categoryNames = { kinetic: 'Kinetic & physics', trajectory: 'Trajectory & space', optical: 'Optical & rhythm', geometry: 'Geometry & tower' };
      const groups = [];
      const baseline = document.createElement('section');
      baseline.className = 'dev-category';
      const baselineHeading = document.createElement('h4');
      baselineHeading.className = 'dev-category-title';
      baselineHeading.textContent = 'Test mode';
      const baselineGrid = document.createElement('div');
      baselineGrid.className = 'dev-effect-grid';
      const normalButton = document.createElement('button');
      normalButton.type = 'button';
      normalButton.className = 'dev-effect-button dev-normal-button';
      normalButton.dataset.devEffect = 'normal';
      normalButton.setAttribute('aria-pressed', 'false');
      normalButton.setAttribute('aria-label', 'Preview Normal mode with no sabotage active');
      normalButton.addEventListener('click', () => selectDevEffect('normal'));
      const normalIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      normalIcon.setAttribute('viewBox', '0 0 32 32');
      normalIcon.setAttribute('aria-hidden', 'true');
      normalIcon.setAttribute('focusable', 'false');
      const normalUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      normalUse.setAttribute('href', '#sabotage-symbol-empty');
      normalIcon.append(normalUse);
      const normalLabel = document.createElement('span');
      normalLabel.textContent = 'Normal — no sabotage';
      normalButton.append(normalIcon, normalLabel);
      baselineGrid.append(normalButton);
      devEffectButtons.push(normalButton);
      baseline.append(baselineHeading, baselineGrid);
      groups.push(baseline);
      for (const [category, ids] of Object.entries(Core.SABOTAGE_CATEGORIES)) {
        const section = document.createElement('section');
        section.className = 'dev-category';
        const heading = document.createElement('h4');
        heading.className = 'dev-category-title';
        heading.textContent = categoryNames[category] || category;
        const grid = document.createElement('div');
        grid.className = 'dev-effect-grid';
        for (const id of ids) {
          const sabotage = effectById(id);
          if (!sabotage) continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'dev-effect-button';
          button.dataset.devEffect = id;
          button.setAttribute('aria-pressed', 'false');
          button.setAttribute('aria-label', `Preview ${sabotage.name}`);
          button.addEventListener('click', () => selectDevEffect(id));
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 32 32');
          svg.setAttribute('aria-hidden', 'true');
          svg.setAttribute('focusable', 'false');
          const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
          use.setAttribute('href', `#sabotage-symbol-${id}`);
          svg.append(use);
          const label = document.createElement('span');
          label.textContent = sabotage.name;
          button.append(svg, label);
          grid.append(button);
          devEffectButtons.push(button);
        }
        section.append(heading, grid);
        groups.push(section);
      }
      elements.devEffects.replaceChildren(...groups);
    }
    function makeDevStack() {
      const stack = [Core.makeBase()];
      for (let level = 1; level <= 7; level += 1) {
        const below = stack[stack.length - 1];
        const belowWidth = below.right - below.left;
        const width = Math.max(90, belowWidth - 11);
        const centre = (below.left + below.right) / 2 + (level % 2 ? 4 : -4);
        const left = Math.max(below.left, Math.min(below.right - width, centre - width / 2));
        stack.push({ left, right: left + width, width, color: PALETTE[level % PALETTE.length], perfect: false, placer: 'Sample', level });
      }
      return stack;
    }
    function syncDevSelection() {
      for (const button of devEffectButtons) setAttr(button, 'aria-pressed', String(button.dataset.devEffect === devSelectedId));
    }
    function resetDevSandbox(id = devSelectedId) {
      const normal = id === 'normal';
      const sabotage = normal ? null : effectById(id);
      if ((!normal && !sabotage) || !game || !game.devMode) return false;
      devSelectedId = normal ? 'normal' : sabotage.id;
      game = {
        devMode: true, phase: 'playing', elapsed: 0, nextVoteAt: Number.POSITIVE_INFINITY, vote: null, effects: [], activeEffect: null,
        stack: makeDevStack(), fallenPieces: [], fallingActors: [], moving: null, perfects: 0, toastText: '', toastTime: 0, perfectTime: 0,
        drunkClock: 0, drunkHold: 0.625, drunkMode: 'stumble', drunkFrom: 1, drunkTarget: 0.35, drunkMultiplier: 1,
        collapseClock: 0, collapseLevel: null, collapseStartLevel: null, collapseShake: 0, collapsingLevels: [],
        score: 7, lastVote: null, lastSabotageWinner: sabotage ? sabotage.id : null, statusMessage: 'Offline practice.', bestAtStart: sessionBest,
        nextSpawnFromLeft: true, flavorCounter: 0, chatFlavorText: '', chatFlavorTime: 0, devLastDrop: null
      };
      spawnMovingBlock();
      if (sabotage) activateSabotage(sabotage.id);
      if (game.moving) {
        const platform = game.stack[game.stack.length - 1];
        const maxLeft = Math.max(0, WIDTH - game.moving.width);
        game.moving.left = Math.max(0, Math.min(maxLeft, (platform.left + platform.right - game.moving.width) / 2));
        game.moving.vx = gameSpeed();
      }
      elements.devFeedback.textContent = normal
        ? 'Normal mode: no sabotage is active. Use manual Drop to establish a baseline, or simulate a clean landing.'
        : `Previewing ${sabotage.name}. The sample tower is ready; use Drop or Simulate clean drop to test its landing effect.`;
      syncHud(true);
      return true;
    }
    function selectDevEffect(id) {
      if (!game || !game.devMode || (id !== 'normal' && !effectById(id))) return false;
      const changed = resetDevSandbox(id);
      if (changed) {
        const selected = devEffectButtons.find(button => button.dataset.devEffect === id);
        if (selected) selected.focus({ preventScroll: true });
      }
      return changed;
    }
    function startDevMode(id = devSelectedId) {
      cancelPendingConnection();
      if (multiplayer.active) {
        elements.multiplayerStatus.textContent = 'Leave the multiplayer room before opening offline practice.';
        return false;
      }
      if (game && game.devMode) return resetDevSandbox(id);
      if (!devReturnState) {
        devReturnState = {
          game, screen: document.body.dataset.screen || 'title',
          heading: elements.gameHeading.textContent, kicker: elements.gameModeKicker.textContent
        };
      }
      stopAmbientBed(.15);
      game = { devMode: true };
      resetDevSandbox(id);
      elements.gameHeading.textContent = 'Test every sabotage.';
      elements.gameModeKicker.textContent = 'Practice · offline';
      setScreen('game');
      lastFrame = 0;
      syncHud(true);
      const selected = devEffectButtons.find(button => button.dataset.devEffect === devSelectedId);
      if (selected) selected.focus({ preventScroll: true });
      return true;
    }
    function stopDevMode() {
      if (!game || !game.devMode) return false;
      const saved = devReturnState;
      devReturnState = null;
      game = saved ? saved.game : null;
      elements.devPanel.hidden = true;
      elements.voteCard.hidden = false;
      elements.statsCard.hidden = false;
      elements.effectCard.hidden = false;
      elements.controlRow.hidden = false;
      elements.drop.hidden = false;
      elements.canvasHint.hidden = false;
      elements.gameCanvas.setAttribute('role', 'button');
      elements.gameCanvas.tabIndex = 0;
      elements.gameCanvas.setAttribute('aria-disabled', 'false');
      elements.gameHeading.textContent = saved ? saved.heading : 'Make it stack.';
      elements.gameModeKicker.textContent = saved ? saved.kicker : 'Single player';
      setScreen(saved ? saved.screen : 'title');
      if (game) {
        syncHud(true);
        if (game.phase === 'playing' && soundEnabled) startAmbientBed();
      } else {
        elements.mpCard.hidden = true;
        elements.modeLabel.textContent = 'Offline solo';
        updateBestLabels();
      }
      lastFrame = 0;
      if (document.body.dataset.screen === 'title') elements.start.focus({ preventScroll: true });
      else if (document.body.dataset.screen === 'game') elements.menu.focus({ preventScroll: true });
      return true;
    }
    function simulateDevDrop() {
      if (!game || !game.devMode || !game.moving) return false;
      const id = devSelectedId;
      const sabotage = effectById(id);
      const effectName = id === 'normal' ? 'Normal (no sabotage)' : sabotage ? sabotage.name : 'practice sample';
      const below = game.stack[game.stack.length - 1];
      const testOffset = id === 'superglue' ? 10 : id === 'crumble' ? 8 : 0;
      const desiredCentre = (below.left + below.right) / 2 + testOffset;
      const maxLeft = Math.max(0, WIDTH - game.moving.width);
      game.moving.left = Math.max(0, Math.min(maxLeft, desiredCentre - game.moving.width / 2));
      game.devLastDrop = { id, offset: testOffset, automatic: true };
      const before = game.stack.length;
      completeDrop();
      if (game.stack.length === before) {
        resetDevSandbox(id);
        elements.devFeedback.textContent = `${effectName}: the sample was reset after the simulated drop. Try another preview.`;
        return false;
      }
      const placed = game.stack[game.stack.length - 1];
      const width = Math.round(placed.right - placed.left);
      const offsetText = id === 'superglue' ? '10 px off-centre' : 'centred';
      const resultText = placed.perfect ? 'perfect landing' : 'safe overlap';
      elements.devFeedback.textContent = `${effectName}: ${resultText} (${offsetText}), placed width ${width} px. Reset the sample to try again.`;
      syncHud(true);
      return true;
    }
    function startHostRoom(mode) {
      if (!['teamwork', 'competitive'].includes(mode)) return;
      resetMultiplayerSession(true);
      mpSessionClear();
      multiplayer.active = true;
      multiplayer.role = 'host';
      multiplayer.mode = mode;
      multiplayer.explicitLeave = false;
      multiplayer.sessionBest = 0;
      mpSetStatus('Connecting to the game server…');
      connectMultiplayer({ type: 'create', mode });
    }
    function openJoinDialog() {
      const location = window.location;
      if (location && location.search) {
        const code = new URLSearchParams(location.search).get('room');
        if (code) elements.joinCode.value = code.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      }
      elements.joinStatus.textContent = 'Enter the room code and a display name (up to 12 characters).';
      elements.joinDialog.showModal();
      elements.joinCode.focus({ preventScroll: true });
    }
    function submitJoinForm(event) {
      event.preventDefault();
      const code = String(elements.joinCode.value || '').trim().toUpperCase();
      const name = String(elements.joinName.value || '').replace(/\s+/g, ' ').trim();
      if (!/^[A-Z]{4}$/.test(code)) { elements.joinStatus.textContent = 'Room codes use four letters. Check the code and try again.'; return; }
      if (!name) { elements.joinStatus.textContent = 'Add a display name before joining.'; elements.joinName.focus(); return; }
      resetMultiplayerSession(true);
      mpSessionClear();
      multiplayer.active = true;
      const spectate = document.getElementById('join-spectator').checked;
      multiplayer.role = spectate ? 'spectator' : 'player';
      multiplayer.code = code;
      multiplayer.explicitLeave = false;
      elements.joinStatus.textContent = 'Connecting to the room…';
      connectMultiplayer({ type: 'join', code, name: Array.from(name).slice(0, 12).join(''), spectate });
    }
    function leaveMultiplayerRoom() {
      if (!multiplayer.active) return;
      multiplayer.explicitLeave = true;
      if (!multiplayer.connected) {
        resetMultiplayerSession(true);
        mpSessionClear();
        game = null; resultData = null; setScreen('title');
        mpSetStatus('Left the room on this device.');
        return;
      }
      const type = multiplayer.role === 'host' ? 'room.close' : 'room.leave';
      if (!sendMultiplayer({ type })) {
        resetMultiplayerSession(true); mpSessionClear(); game = null; setScreen('title');
      }
    }
    function returnToRoom() {
      if (!multiplayer.active || !multiplayer.room) return;
      multiplayer.lobbyViewPhase = multiplayer.room.phase || null;
      renderLobby(multiplayer.room);
      setScreen('lobby');
      elements.roomReturn.focus({ preventScroll: true });
    }
    function handleAgain() {
      if (!multiplayer.active) {
        if (performance.now() - resultShownAt < 600) return;
        newGame();
        return;
      }
      if (multiplayer.connected && (multiplayer.role === 'host' || (multiplayer.role === 'player' && multiplayer.room && multiplayer.room.canRematchWithoutHost))) sendMultiplayer({ type: 'round.rematch' });
    }
    function closeToMenu() {
      if (multiplayer.active && game && game.multiplayer) { returnToRoom(); return; }
      stopAmbientBed(3);
      game = null;
      resultData = null;
      setScreen('title');
      updateBestLabels();
      elements.start.focus({ preventScroll: true });
    }
    async function copyInviteLink() {
      if (!multiplayer.code || !window.location) return;
      const invite = new URL(window.location.href);
      invite.searchParams.set('room', multiplayer.code);
      try {
        if (window.navigator && window.navigator.clipboard && window.navigator.clipboard.writeText) {
          await window.navigator.clipboard.writeText(invite.toString());
          elements.roomInviteHint.textContent = 'Invite link copied. It opens the join form with this code filled in.';
        } else elements.roomInviteHint.textContent = `Share this page and room code ${multiplayer.code}: ${invite.toString()}`;
      } catch (_) {
        elements.roomInviteHint.textContent = `Copy this link and send it to the crew: ${invite.toString()}`;
      }
    }

    elements.themeSelect.addEventListener('change', event => applyTheme(event.target.value));
    elements.soloAutoDropSelect.addEventListener('change', event => setSoloAutoDropSetting(event.target.value));
    elements.soundToggle.addEventListener('click', toggleSound);
    elements.start.addEventListener('click', newGame);
    elements.devStart.addEventListener('click', () => startDevMode('turbo'));
    elements.devReset.addEventListener('click', () => resetDevSandbox(devSelectedId));
    elements.devDrop.addEventListener('click', simulateDevDrop);
    elements.again.addEventListener('click', handleAgain);
    elements.menu.addEventListener('click', () => { if (game && game.devMode) stopDevMode(); else closeToMenu(); });
    elements.resultsMenu.addEventListener('click', closeToMenu);
    elements.hostModeButtons.forEach(button => button.addEventListener('click', () => startHostRoom(button.dataset.hostMode)));
    elements.joinButton.addEventListener('click', openJoinDialog);
    elements.joinForm.addEventListener('submit', submitJoinForm);
    elements.joinCode.addEventListener('input', () => { elements.joinCode.value = elements.joinCode.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); });
    elements.closeJoin.addEventListener('click', () => { cancelPendingConnection(); elements.joinDialog.close(); });
    elements.cancelJoin.addEventListener('click', () => { cancelPendingConnection(); elements.joinDialog.close(); });
    elements.joinDialog.addEventListener('cancel', cancelPendingConnection);
    document.querySelectorAll('[data-connection-retry]').forEach(button => button.addEventListener('click', retryPendingConnection));
    document.querySelectorAll('[data-connection-solo]').forEach(button => button.addEventListener('click', () => { cancelPendingConnection(); if (elements.joinDialog.open) elements.joinDialog.close(); newGame(); }));
    elements.teamSkip.addEventListener('click', () => { if (game) sendMultiplayer({ type: 'team.skip', turnId: game.currentTurnId }); });
    elements.teamReady.addEventListener('click', () => sendMultiplayer({ type: 'team.ready' }));
    elements.roomStart.addEventListener('click', () => sendMultiplayer({ type: 'round.start' }));
    elements.roomReturn.addEventListener('click', () => { multiplayer.lobbyViewPhase = null; setScreen('game'); if (canDropMultiplayer()) elements.drop.focus({ preventScroll: true }); });
    elements.roomRematch.addEventListener('click', () => sendMultiplayer({ type: 'round.rematch' }));
    elements.roomLeave.addEventListener('click', leaveMultiplayerRoom);
    elements.roomClose.addEventListener('click', leaveMultiplayerRoom);
    elements.copyRoomLink.addEventListener('click', copyInviteLink);
    elements.pause.addEventListener('click', () => {
      if (!game || game.multiplayer || game.devMode || game.phase !== 'playing') return;
      game.soloPaused = !game.soloPaused;
      lastFrame = 0;
      if (game.soloPaused) stopPositionTone();
      announceGame(game.soloPaused ? 'Game paused.' : 'Game resumed.');
      syncHud(true);
    });
    elements.how.addEventListener('click', () => elements.dialog.showModal());
    elements.closeHow.addEventListener('click', () => elements.dialog.close());
    elements.dialog.addEventListener('click', event => {
      if (event.target === elements.dialog) elements.dialog.close();
    });
    elements.drop.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      requestDrop();
    });
    elements.drop.addEventListener('click', event => {
      if (event.detail === 0) requestDrop();
    });
    elements.gameCanvas.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      elements.gameCanvas.focus({ preventScroll: true });
      requestDrop();
    });
    elements.gameCanvas.addEventListener('contextmenu', event => event.preventDefault());
    [...elements.voteButtons, ...elements.stageVoteButtons].forEach(button => button.addEventListener('click', () => manualVoteAdapter.submit(Number(button.dataset.optionIndex))));
    function isGamePlaying() {
      return Boolean(game && game.phase === 'playing' && document.body.dataset.screen === 'game');
    }
    function isTypingTarget(target) {
      return Boolean(target && (target.isContentEditable || (target.closest && target.closest('input, textarea, select, [contenteditable="true"]'))));
    }
    function isSpaceKey(event) { return event.code === 'Space' || event.key === ' '; }
    function isSpaceDropTarget(target) {
      if (document.querySelector('dialog[open]')) return false;
      return target === window || target === document || target === document.body || target === document.documentElement
        || target === elements.gameCanvas || target === elements.drop || elements.drop.contains(target);
    }
    window.addEventListener('keydown', event => {
      const target = event.target;
      if (game && game.devMode && event.key === 'Escape') {
        event.preventDefault();
        stopDevMode();
        return;
      }
      if (isSpaceKey(event) && isGamePlaying() && isSpaceDropTarget(target)) {
        event.preventDefault();
        if (!event.repeat) {
          spaceDropKeyHeld = true;
          spaceDropTarget = target;
          requestDrop();
        }
        return;
      }
      if ((event.code === 'Enter' || event.key === 'Enter') && target === elements.gameCanvas && isGamePlaying() && !event.repeat) {
        event.preventDefault(); requestDrop(); return;
      }
      if (isGamePlaying() && game.vote && !isTypingTarget(target) && !event.repeat) {
        const keyMap = { Digit1: 0, Numpad1: 0, Digit2: 1, Numpad2: 1, Digit3: 2, Numpad3: 2 };
        if (Object.prototype.hasOwnProperty.call(keyMap, event.code)) {
          event.preventDefault(); manualVoteAdapter.submit(keyMap[event.code]);
        }
      }
    });
    window.addEventListener('keyup', event => {
      if (isSpaceKey(event) && spaceDropKeyHeld) {
        if (event.target === spaceDropTarget) event.preventDefault();
        spaceDropKeyHeld = false;
        spaceDropTarget = null;
      }
    });
    document.addEventListener('visibilitychange', () => { lastFrame = 0; if (document.hidden) stopPositionTone(); });
    populateSabotageGuide();
    populateDevEffects();
    syncSoundButton();
    applyTheme(currentTheme, false);
    updateBestLabels();
    window.SabotageStack = Object.freeze({ Core, sabotages: SABOTAGES, voteEngine, voteAdapter: manualVoteAdapter, themes: Object.freeze(Object.keys(THEME_INK)), getTheme: () => currentTheme, setTheme: name => applyTheme(name), syncHud });
    const savedMultiplayerSession = mpSessionRead();
    if (savedMultiplayerSession) {
      multiplayer.active = true;
      multiplayer.code = savedMultiplayerSession.code;
      multiplayer.resumeToken = savedMultiplayerSession.resumeToken;
      multiplayer.role = savedMultiplayerSession.role || null;
      multiplayer.playerId = savedMultiplayerSession.playerId || null;
      multiplayer.mode = savedMultiplayerSession.mode || null;
      multiplayer.positionSequence = Number.isInteger(savedMultiplayerSession.positionSequence) ? savedMultiplayerSession.positionSequence : 0;
      multiplayer.sessionBest = Number(savedMultiplayerSession.sessionBest) || 0;
      multiplayer.pendingAction = { type: 'resume' };
      connectMultiplayer({ type: 'resume' });
    } else if (window.location && window.location.search) {
      const inviteCode = new URLSearchParams(window.location.search).get('room');
      if (inviteCode) {
        elements.joinCode.value = inviteCode.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
        elements.joinStatus.textContent = 'Room code filled from the invite link. Add your display name to join.';
        elements.joinDialog.showModal();
      }
    }
    requestAnimationFrame(frame);
