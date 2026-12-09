    function mpSessionRead() {
      try {
        const raw = window.sessionStorage && window.sessionStorage.getItem(MP_SESSION_KEY);
        const session = raw ? JSON.parse(raw) : null;
        if (!session || !/^[A-Z]{4}$/.test(session.code) || typeof session.resumeToken !== 'string') return null;
        return session;
      } catch (_) { return null; }
    }
    function mpSessionSave() {
      try {
        if (!multiplayer.code || !multiplayer.resumeToken || !window.sessionStorage) return;
        window.sessionStorage.setItem(MP_SESSION_KEY, JSON.stringify({
          code: multiplayer.code, resumeToken: multiplayer.resumeToken, role: multiplayer.role,
          playerId: multiplayer.playerId, mode: multiplayer.mode, positionSequence: multiplayer.positionSequence,
          sessionBest: multiplayer.sessionBest || 0
        }));
      } catch (_) { /* Private browsing may disable storage; reconnect remains available until this tab closes. */ }
    }
    function mpSessionClear() {
      try { if (window.sessionStorage) window.sessionStorage.removeItem(MP_SESSION_KEY); } catch (_) {}
    }
    function mpSetStatus(message) {
      if (elements.multiplayerStatus) elements.multiplayerStatus.textContent = message || '';
      if (elements.joinStatus && elements.joinDialog && elements.joinDialog.open) elements.joinStatus.textContent = message || '';
      if (elements.roomStatus && document.body.dataset.screen === 'lobby' && message) elements.roomStatus.textContent = message;
    }
    function clearConnectionWait() {
      for (const timer of multiplayer.connectionTimers) clearTimeout(timer);
      multiplayer.connectionTimers = [];
      elements.hostModeButtons.forEach(button => { button.disabled = false; });
      elements.joinForm.querySelector('[type="submit"]').disabled = false;
      document.getElementById('host-connection-actions').hidden = true;
      document.getElementById('join-connection-actions').hidden = true;
    }
    function startConnectionWait(socket) {
      clearConnectionWait();
      if (multiplayer.resumeToken) return;
      elements.hostModeButtons.forEach(button => { button.disabled = true; });
      elements.joinForm.querySelector('[type="submit"]').disabled = true;
      multiplayer.connectionTimers = [
        setTimeout(() => { if (socket === multiplayer.socket && multiplayer.pendingAction) mpSetStatus('Waking the server. This can take up to a minute.'); }, 5000),
        setTimeout(() => {
          if (socket !== multiplayer.socket || !multiplayer.pendingAction) return;
          mpSetStatus('Still waiting for the server. You can retry or play solo.');
          const id = multiplayer.pendingAction.type === 'join' ? 'join-connection-actions' : 'host-connection-actions';
          document.getElementById(id).hidden = false;
        }, 30000)
      ];
    }
    function cancelPendingConnection() {
      if (!multiplayer.resumeToken && multiplayer.pendingAction) { resetMultiplayerSession(true); mpSessionClear(); mpSetStatus(''); }
    }
    function retryPendingConnection() {
      const action = multiplayer.pendingAction;
      if (!action || multiplayer.resumeToken) return;
      resetMultiplayerSession(true);
      multiplayer.active = true; multiplayer.explicitLeave = false;
      multiplayer.role = action.type === 'create' ? 'host' : action.spectate ? 'spectator' : 'player';
      multiplayer.mode = action.mode || null; multiplayer.code = action.code || null;
      mpSetStatus('Connecting to the game server…');
      connectMultiplayer(action);
    }
    function updateConnectionLabels() {
      const status = multiplayer.connected ? 'Connected' : multiplayer.resumeToken ? 'Reconnecting…' : 'Connecting…';
      if (elements.roomConnection) elements.roomConnection.textContent = status;
      if (elements.modeLabel) elements.modeLabel.textContent = multiplayer.active
        ? `${multiplayer.mode === 'teamwork' ? 'Teamwork' : multiplayer.mode === 'competitive' ? 'Competitive' : 'Multiplayer'} · ${multiplayer.connected && !multiplayer.pendingAction ? 'connected' : multiplayer.resumeToken ? 'reconnecting' : 'connecting'}`
        : 'Offline solo';
    }
    function sendMultiplayer(message) {
      const socket = multiplayer.socket;
      if (!socket || socket.readyState !== 1) return false;
      try { socket.send(JSON.stringify(message)); return true; }
      catch (_) { return false; }
    }
    // Delta recovery must never deadlock. A rate-limited room.sync (or one lost with the socket) used to leave
    // syncPending true forever, so every later delta failed revision matching and silently did nothing. The latch
    // is now cleared by the next snapshot, a RATE_LIMITED error, a socket close, and a short fallback timer that
    // asks again in case the server is quiet and no further delta arrives to trigger it. A rate-limited request
    // re-arms that timer without sending immediately, so an idle room still retries instead of waiting for traffic.
    function clearRoomSyncPending() {
      if (multiplayer.syncTimer) clearTimeout(multiplayer.syncTimer);
      multiplayer.syncTimer = null;
      multiplayer.syncPending = false;
    }
    function armRoomSyncRetry() {
      if (multiplayer.syncTimer) clearTimeout(multiplayer.syncTimer);
      multiplayer.syncTimer = setTimeout(() => {
        multiplayer.syncTimer = null;
        multiplayer.syncPending = false;
        requestRoomSync();
      }, ROOM_SYNC_RETRY_MS);
    }
    function requestRoomSync() {
      if (multiplayer.syncPending) return;
      multiplayer.syncPending = sendMultiplayer({ type: 'room.sync' });
      if (multiplayer.syncPending) armRoomSyncRetry();
    }
    function refreshMotionState() {
      reducedMotion = localReducedMotion() || Boolean(multiplayer.active && multiplayer.room && multiplayer.room.reducedMotion);
      document.documentElement.dataset.motion = reducedMotion ? 'reduced' : 'full';
      elements.motionSelect.value = motionSetting;
      const total = Core.SABOTAGE_IDS.length;
      const eligible = total - Core.REDUCED_MOTION_EXCLUDED_IDS.length;
      elements.motionSummary.textContent = multiplayer.active && multiplayer.role === 'spectator' && localReducedMotion() && !(multiplayer.room && multiplayer.room.reducedMotion)
        ? `Your view uses reduced motion; the room vote pool follows the host and players (guide lists all ${total}).`
        : reducedMotion ? `Reduced motion: ${eligible} of ${total} sabotages eligible for votes (guide lists all)` : `Meet all ${total} active sabotages`;
      const roomReduced = Boolean(multiplayer.active && multiplayer.room && multiplayer.room.reducedMotion);
      elements.roomMotionStatus.hidden = !roomReduced;
      elements.mpMotionStatus.hidden = !roomReduced;
      if (game) {
        if (reducedMotion) {
          stepLocalMover(0, { advanceDrunk: false, advance: false });
        }
        syncHud(true);
      }
    }
    function handleMotionPreferenceChange() {
      if (multiplayer.active && multiplayer.connected) sendMultiplayer({ type: 'client.preferences', reducedMotion: localReducedMotion() });
      refreshMotionState();
    }
    elements.motionSelect.value = motionSetting;
    elements.motionSelect.addEventListener('change', () => {
      motionSetting = ['system', 'full', 'reduced'].includes(elements.motionSelect.value) ? elements.motionSelect.value : 'system';
      try { if (window.localStorage) window.localStorage.setItem(MOTION_STORAGE_KEY, motionSetting); } catch (_) {}
      handleMotionPreferenceChange();
    });
    refreshMotionState();
    if (motionPreferenceQuery.addEventListener) motionPreferenceQuery.addEventListener('change', handleMotionPreferenceChange);
    else if (motionPreferenceQuery.addListener) motionPreferenceQuery.addListener(handleMotionPreferenceChange);
    function stopMultiplayerPing() {
      if (multiplayer.pingTimer) clearInterval(multiplayer.pingTimer);
      multiplayer.pingTimer = null;
    }
    function startMultiplayerPing() {
      stopMultiplayerPing();
      multiplayer.pingTimer = setInterval(() => sendMultiplayer({ type: 'client.ping' }), 20_000);
    }
    function scheduleMultiplayerReconnect() {
      if (multiplayer.explicitLeave || !multiplayer.resumeToken || multiplayer.reconnectTimer) return;
      const delay = multiplayer.reconnectDelay;
      multiplayer.reconnectDelay = Math.min(10_000, Math.round(multiplayer.reconnectDelay * 1.7));
      multiplayer.reconnectTimer = setTimeout(() => {
        multiplayer.reconnectTimer = null;
        connectMultiplayer({ type: 'resume' });
      }, delay);
    }
    function connectMultiplayer(action) {
      if (multiplayer.socket && (multiplayer.socket.readyState === 0 || multiplayer.socket.readyState === 1)) return;
      const location = window.location;
      if (!location || !location.host || !['http:', 'https:'].includes(location.protocol)) {
        multiplayer.active = false;
        mpSetStatus('Multiplayer needs the Node server. Solo still works offline; start the server and open its page to host or join.');
        return;
      }
      const WebSocketClass = window.WebSocket;
      if (typeof WebSocketClass !== 'function') {
        multiplayer.active = false;
        mpSetStatus('This browser does not support WebSockets. Solo play is still available.');
        return;
      }
      if (action) multiplayer.pendingAction = action;
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocketClass(`${protocol}//${location.host}/ws`);
      multiplayer.socket = socket;
      multiplayer.connected = false;
      startConnectionWait(socket);
      updateConnectionLabels();
      socket.addEventListener('open', () => {
        if (socket !== multiplayer.socket) return;
        multiplayer.connected = true;
        multiplayer.reconnectDelay = 800;
        updateConnectionLabels();
        startMultiplayerPing();
        if (multiplayer.resumeToken && multiplayer.code) {
          sendMultiplayer({ type: 'room.resume', code: multiplayer.code, resumeToken: multiplayer.resumeToken, reducedMotion: localReducedMotion() });
        } else if (multiplayer.pendingAction && multiplayer.pendingAction.type === 'create') {
          sendMultiplayer({ type: 'room.create', mode: multiplayer.pendingAction.mode, reducedMotion: localReducedMotion() });
        } else if (multiplayer.pendingAction && multiplayer.pendingAction.type === 'join') {
          sendMultiplayer({ type: 'room.join', code: multiplayer.pendingAction.code, name: multiplayer.pendingAction.name, spectate: Boolean(multiplayer.pendingAction.spectate), reducedMotion: localReducedMotion() });
        }
      });
      socket.addEventListener('message', event => {
        if (socket !== multiplayer.socket) return;
        handleMultiplayerMessage(event.data);
      });
      socket.addEventListener('close', () => {
        if (socket !== multiplayer.socket) return;
        multiplayer.connected = false;
        clearConnectionWait();
        clearRoomSyncPending();
        clearMultiplayerPendingDrop(null, false);
        multiplayer.forceServerPosition = true;
        stopMultiplayerPing();
        updateConnectionLabels();
        if (multiplayer.active && !multiplayer.explicitLeave && multiplayer.resumeToken) {
          if (elements.mpTurnStatus && game && game.phase === 'playing') elements.mpTurnStatus.textContent = 'Connection lost. Rejoining automatically…';
          scheduleMultiplayerReconnect();
        } else if (multiplayer.active && !multiplayer.resumeToken) {
          multiplayer.active = false;
          multiplayer.pendingAction = null;
          updateConnectionLabels();
          mpSetStatus('Could not reach the game server. Please try again.');
        }
      });
      socket.addEventListener('error', () => {
        if (socket !== multiplayer.socket) return;
        if (!multiplayer.resumeToken) mpSetStatus('Could not reach the game server. Please try again.');
      });
    }
    function clearMultiplayerPendingDrop(requestId = null, refreshHud = true) {
      if (requestId && requestId !== multiplayer.pendingDropId) return false;
      multiplayer.dropPending = false;
      multiplayer.pendingDropId = null;
      multiplayer.pendingDropContext = null;
      if (refreshHud && game) syncHud(true);
      return true;
    }
    function startMultiplayerPendingDrop(auto = false) {
      const requestId = `${multiplayer.dropRequestPrefix}-${++multiplayer.dropRequestSequence}`;
      multiplayer.dropPending = true;
      multiplayer.pendingDropId = requestId;
      multiplayer.pendingDropContext = {
        requestId, auto, mode: game ? game.mode : multiplayer.mode,
        roundNumber: game ? game.roundNumber : null,
        turnId: game ? game.currentTurnId : null,
        stackLength: game && Array.isArray(game.stack) ? game.stack.length : 0,
        movingLevel: game && game.moving ? game.moving.level : null
      };
      return requestId;
    }
    function pendingDropStateTransition(view) {
      const pending = multiplayer.pendingDropContext;
      if (!pending || !view) return false;
      if (view.phase !== 'playing' || view.mode !== pending.mode || view.roundNumber !== pending.roundNumber) return true;
      if (!Array.isArray(view.stack) || view.stack.length !== pending.stackLength) return true;
      if (pending.mode === 'teamwork') {
        return view.currentPlayerId !== multiplayer.playerId || view.currentTurnId !== pending.turnId
          || !view.moving || view.moving.level !== pending.movingLevel;
      }
      const self = (view.remotePlayers || []).find(player => player.playerId === multiplayer.playerId);
      return !self || !self.connected || self.ended || self.collapsed || !view.moving
        || view.moving.level !== pending.movingLevel || self.blocks && self.blocks.length !== pending.stackLength;
    }
    function applyMotionState(target, motion) {
      if (!target || !motion || typeof motion !== 'object') return;
      for (const key of ['drunkClock', 'drunkHold', 'drunkFrom', 'drunkTarget', 'drunkMultiplier']) {
        if (Number.isFinite(Number(motion[key]))) target[key] = Number(motion[key]);
      }
      if (motion.drunkMode === 'lurch' || motion.drunkMode === 'stumble') target.drunkMode = motion.drunkMode;
    }
    function handleMultiplayerMessage(raw) {
      let message;
      try { message = JSON.parse(String(raw)); } catch (_) { return; }
      if (!message || typeof message.type !== 'string') return;
      if (message.type === 'connected' || message.type === 'server.pong') return;
      if (message.type === 'room.created' || message.type === 'room.joined' || message.type === 'room.resumed') {
        multiplayer.code = message.code;
        multiplayer.role = message.role;
        multiplayer.playerId = message.playerId || null;
        if (message.resumeToken) multiplayer.resumeToken = message.resumeToken;
        if (message.state && message.state.mode) multiplayer.mode = message.state.mode;
        multiplayer.active = true;
        multiplayer.explicitLeave = false;
        multiplayer.pendingAction = null;
        clearConnectionWait();
        updateConnectionLabels();
        multiplayer.reconnectDelay = 800;
        mpSessionSave();
        if (elements.joinDialog && elements.joinDialog.open) elements.joinDialog.close();
        if (elements.joinCode) elements.joinCode.value = '';
        if (message.type === 'room.joined' || message.type === 'room.resumed') {
          const me = message.state && Array.isArray(message.state.players) ? message.state.players.find(player => player.id === multiplayer.playerId) : null;
          if (me && Number.isInteger(me.lastPositionSeq)) multiplayer.positionSequence = Math.max(multiplayer.positionSequence, me.lastPositionSeq + 1);
          if (message.state && message.state.game) {
            const self = message.state.game.players && message.state.game.players.find(player => player.playerId === multiplayer.playerId || player.id === multiplayer.playerId);
            if (self && Number.isInteger(self.lastPositionSeq)) multiplayer.positionSequence = Math.max(multiplayer.positionSequence, self.lastPositionSeq + 1);
          }
        }
        applyRoomSnapshot(message.state);
        return;
      }
      if (message.type === 'room.delta') {
        const result = Replication.receiveDelta(multiplayer.deltaBaseline, message);
        if (result.status === 'ignore') return;
        if (result.status === 'resynchronize') {
          requestRoomSync();
          return;
        }
        try {
          applyRoomSnapshot(result.state);
        } catch (_) {
          requestRoomSync();
        }
        return;
      }
      if (message.type === 'room.state' || message.type === 'round.started') {
        applyRoomSnapshot(message.state);
        return;
      }
      if (message.type === 'game.state') {
        if (multiplayer.room && message.game) {
          // The room is mutated in place, so the old baseline stops being valid
          // until applyRoomSnapshot adopts this rebuilt state below.
          multiplayer.deltaBaseline = null;
          multiplayer.room.game = message.game;
          multiplayer.room.phase = message.game.phase;
          applyRoomSnapshot(multiplayer.room);
        }
        return;
      }
      if (message.type === 'positions') {
        applyPositionBatch(message);
        return;
      }
      // Legacy outbound events, kept as a rollback fallback for an older server.
      if (message.type === 'player.position') {
        applyRemotePosition(message);
        return;
      }
      if (message.type === 'drop.ack') {
        if (message.playerId === multiplayer.playerId && message.requestId && message.requestId === multiplayer.pendingDropId) {
          clearMultiplayerPendingDrop(message.requestId, false);
          if (Number.isFinite(Number(message.authoritativeX)) && game && game.moving) game.moving.left = Number(message.authoritativeX);
          syncHud(true);
        }
        return;
      }
      if (message.type === 'block.perfect' || message.type === 'block.land') {
        playCue(message.type === 'block.perfect' ? 'block.perfect' : 'block.land');
        if (message.playerId === multiplayer.playerId && message.type === 'block.perfect') {
          setToast(game && game.mode === 'teamwork' ? 'PERFECT DROP · +1 TEAM BONUS' : 'PERFECT DROP', 1.25);
          announceGame(`Perfect drop. Height ${Number(message.height) || 0}.`);
        }
        const height = Number(message.height) || 0;
        if (height > 0 && height % 3 === 0) showChatFlavor(ROASTS[(Math.floor(height / 3) - 1) % ROASTS.length]);
        return;
      }
      if (message.type === 'round.paused') {
        if (game) game.statusMessage = message.reason === 'all-players-idle' ? 'All players are idle. The round is paused.' : 'Everyone is disconnected. The round is paused.';
        return;
      }
      if (message.type === 'round.resumed') {
        if (game) game.statusMessage = 'The round has resumed.';
        return;
      }
      if (message.type === 'room.left' || message.type === 'room.closed') {
        const reason = message.reason || 'You left the room.';
        resetMultiplayerSession(true);
        mpSessionClear();
        if (game && game.multiplayer) game = null;
        resultData = null;
        setScreen('title');
        mpSetStatus(reason);
        return;
      }
      if (message.type === 'error') {
        if (message.code === 'RATE_LIMITED' && multiplayer.syncPending) {
          clearRoomSyncPending();
          armRoomSyncRetry();
        }
        if (!multiplayer.resumeToken && multiplayer.pendingAction) clearConnectionWait();
        if (message.action === 'position') return;
        if (message.action === 'drop' && message.requestId && message.requestId === multiplayer.pendingDropId) {
          clearMultiplayerPendingDrop(message.requestId, false);
          if (Number.isFinite(Number(message.authoritativeX)) && game && game.moving) game.moving.left = Number(message.authoritativeX);
          if (game) game.statusMessage = message.message || 'That drop was not counted.';
          syncHud(true);
        }
        if (message.code === 'INVALID_RESUME' || message.code === 'ROOM_NOT_FOUND') {
          const role = multiplayer.role;
          const code = multiplayer.code;
          resetMultiplayerSession(true);
          mpSessionClear();
          if (role === 'player') {
            elements.joinCode.value = code || '';
            elements.joinStatus.textContent = message.message || 'The room could not be resumed.';
            if (!elements.joinDialog.open) elements.joinDialog.showModal();
          } else mpSetStatus(message.message || 'The room could not be resumed.');
        } else if (elements.joinDialog && elements.joinDialog.open) {
          elements.joinStatus.textContent = message.message || 'The request could not be completed.';
        } else if (document.body.dataset.screen === 'lobby') {
          elements.roomStatus.textContent = message.message || 'The request could not be completed.';
        } else mpSetStatus(message.message || 'The request could not be completed.');
      }
    }
    function resetMultiplayerSession(closeSocket = true) {
      multiplayer.explicitLeave = true;
      clearConnectionWait();
      if (game && game.multiplayer) { stopAmbientBed(3); game = null; resultData = null; }
      if (multiplayer.reconnectTimer) clearTimeout(multiplayer.reconnectTimer);
      multiplayer.reconnectTimer = null;
      stopMultiplayerPing();
      clearMultiplayerPendingDrop(null, false);
      multiplayer.dropRequestPrefix = Math.random().toString(36).slice(2, 10);
      multiplayer.dropRequestSequence = 0;
      if (closeSocket && multiplayer.socket && multiplayer.socket.readyState < 2) multiplayer.socket.close();
      multiplayer.socket = null;
      multiplayer.active = false;
      multiplayer.connected = false;
      multiplayer.role = null;
      multiplayer.mode = null;
      multiplayer.code = null;
      multiplayer.playerId = null;
      multiplayer.resumeToken = null;
      multiplayer.room = null;
      multiplayer.deltaBaseline = null;
      clearRoomSyncPending();
      multiplayer.remoteGame = null;
      multiplayer.lobbyViewPhase = null;
      multiplayer.pendingAction = null;
      multiplayer.resultPayload = null;
      multiplayer.lastEffectKey = '';
      multiplayer.forceServerPosition = false;
      multiplayer.positionSequence = 0;
      multiplayer.sessionBest = 0;
      refreshMotionState();
      elements.mpCard.hidden = true;
      elements.mpHostStatus.hidden = true;
      elements.resultsHostStatus.hidden = true;
      elements.mpResults.hidden = true;
      elements.soloResultLayout.hidden = false;
      elements.again.textContent = 'Play again';
      elements.again.disabled = false;
      elements.resultsMenu.textContent = 'Return to menu';
      elements.menu.textContent = 'Menu';
      elements.menu.setAttribute('aria-label', 'Return to menu');
      elements.gameModeKicker.textContent = 'Single player';
      elements.gameCanvas.setAttribute('role', 'button');
      elements.gameCanvas.tabIndex = 0;
      elements.gameCanvas.setAttribute('aria-disabled', 'false');
      elements.gameCanvas.setAttribute('aria-label', 'Stacking game. Press Space to drop the moving block.');
      elements.canvasHint.hidden = false;
      elements.canvasHint.textContent = 'Tap anywhere to drop';
      elements.dropKey.hidden = false;
      updateConnectionLabels();
    }
    function applyRemotePosition(message) {
      if (!game || !game.multiplayer) return;
      if (Number.isFinite(Number(message.roundNumber)) && Number(message.roundNumber) !== Number(game.roundNumber)) return;
      // The game view aliases room players and may share nested mover objects, so
      // detach before the first position tick of a delta epoch applies anything.
      detachDeltaBaseline();
      if (multiplayer.mode === 'teamwork') {
        if (game.moving && multiplayer.room && multiplayer.room.game && multiplayer.room.game.team && message.turnId === game.currentTurnId) {
          if (message.playerId !== multiplayer.playerId) game.moving.left = Number(message.x);
          if (Number(message.direction) === -1 || Number(message.direction) === 1) game.moving.direction = Number(message.direction);
          if (message.decoy && game.moving.decoy) Object.assign(game.moving.decoy, message.decoy);
          applyMotionState(game, message.motion);
          const remoteMover = multiplayer.room.game.team.moving;
          if (remoteMover && message.playerId !== multiplayer.playerId) {
            remoteMover.left = Number(message.x); remoteMover.direction = game.moving.direction;
            if (message.decoy && remoteMover.decoy) Object.assign(remoteMover.decoy, message.decoy);
          }
        }
      } else {
        const player = game.remotePlayers && game.remotePlayers.find(item => item.playerId === message.playerId);
        if (player && player.moving) {
          player.moving.left = Number(message.x);
          if (Number(message.direction) === -1 || Number(message.direction) === 1) player.moving.direction = Number(message.direction);
          if (message.decoy && player.moving.decoy) Object.assign(player.moving.decoy, message.decoy);
          applyMotionState(player, message.motion);
        }
        if (message.playerId === multiplayer.playerId && game.moving) {
          if (Number(message.direction) === -1 || Number(message.direction) === 1) game.moving.direction = Number(message.direction);
          if (message.decoy && game.moving.decoy) Object.assign(game.moving.decoy, message.decoy);
          applyMotionState(game, message.motion);
        }
      }
    }
    // Each batch is one complete tick snapshot of every active Mover. A malformed
    // entry rejects the whole batch so a bad packet cannot move part of the room.
    function validMoverPosition(entry) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      if (typeof entry.playerId !== 'string' || !entry.playerId) return false;
      if (!Number.isFinite(Number(entry.x))) return false;
      if (entry.width !== undefined && !Number.isFinite(Number(entry.width))) return false;
      if (entry.direction !== undefined && Number(entry.direction) !== -1 && Number(entry.direction) !== 1) return false;
      if (entry.decoy !== undefined) {
        if (!entry.decoy || typeof entry.decoy !== 'object' || Array.isArray(entry.decoy)) return false;
        if (!Number.isFinite(Number(entry.decoy.left)) || !Number.isFinite(Number(entry.decoy.width))) return false;
      }
      if (entry.motion !== undefined && (!entry.motion || typeof entry.motion !== 'object' || Array.isArray(entry.motion))) return false;
      return true;
    }
    function applyPositionBatch(message) {
      if (!message || !Array.isArray(message.movers) || !message.movers.every(validMoverPosition)) return;
      for (const mover of message.movers) {
        applyRemotePosition({ ...mover, roundNumber: message.roundNumber, turnId: message.turnId });
      }
    }
    // A freshly received snapshot is already a detached JSON value, so it becomes
    // the delta baseline itself instead of being cloned a second time. The first
    // live mutation of the room view detaches a private copy first (see
    // detachDeltaBaseline), which keeps prediction and position ticks out of the
    // baseline while ordinary deltas pay for exactly one reconstruction clone.
    function adoptDeltaBaseline(state) {
      multiplayer.deltaBaseline = Number.isInteger(state.revision) ? state : null;
    }
    function detachDeltaBaseline() {
      if (multiplayer.room && multiplayer.deltaBaseline === multiplayer.room) {
        multiplayer.deltaBaseline = Replication.captureBaseline(multiplayer.room);
      }
    }
    function applyRoomSnapshot(state) {
      if (!state || typeof state !== 'object') return;
      const keepLobby = multiplayer.lobbyViewPhase !== null && multiplayer.lobbyViewPhase === state.phase;
      if (!keepLobby) multiplayer.lobbyViewPhase = null;
      adoptDeltaBaseline(state);
      clearRoomSyncPending();
      multiplayer.room = state;
      refreshMotionState();
      multiplayer.code = state.code || multiplayer.code;
      multiplayer.mode = state.mode || multiplayer.mode;
      if (Number.isFinite(Number(state.bestTeamScore))) multiplayer.sessionBest = Math.max(multiplayer.sessionBest || 0, Number(state.bestTeamScore) || 0);
      multiplayer.remoteGame = state.game || multiplayer.remoteGame;
      multiplayer.active = true;
      updateConnectionLabels();
      renderLobby(state);
      if (state.phase !== 'playing' && multiplayer.dropPending) clearMultiplayerPendingDrop(null, false);
      if (state.phase === 'lobby') {
        multiplayer.lobbyViewPhase = null;
        setScreen('lobby');
      } else if (state.phase === 'playing') {
        applyMultiplayerGame(state.game);
        if (!keepLobby) setScreen('game');
      } else if (state.phase === 'results') {
        const enteringResults = !keepLobby && document.body.dataset.screen !== 'results';
        if (!keepLobby && state.game) showMultiplayerResults(state.game.results);
        if (!keepLobby) {
          setScreen('results');
          if (enteringResults) {
            const actions = elements.mpResults.querySelector('.multiplayer-result-actions');
            const target = actions && (actions.querySelector('button:not(:disabled)'));
            if (target) target.focus({ preventScroll: true });
          }
        }
      }
      mpSessionSave();
    }
    function createPlayerRow(player, state, compact = false) {
      const li = document.createElement('li');
      if (compact) li.className = 'compact-player-row';
      const dot = document.createElement('span');
      dot.className = 'player-color-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.backgroundColor = themedColor(player.color) || themeInk();
      const name = document.createElement('strong');
      name.textContent = String(player.name || 'Player');
      li.append(dot, name);
      if (player.id === multiplayer.playerId || player.playerId === multiplayer.playerId) {
        const you = document.createElement('span'); you.className = 'player-connection'; you.textContent = 'You'; li.append(you);
      }
      const stats = document.createElement('span'); stats.className = 'player-connection';
      if (Number.isFinite(player.height)) stats.textContent = `${player.height} high · ${player.perfects || 0}★`;
      else if (Number.isFinite(player.blocksPlaced)) stats.textContent = `${player.blocksPlaced} ${player.blocksPlaced === 1 ? 'block' : 'blocks'} · ${player.perfects || 0}★`;
      else stats.textContent = '';
      if (stats.textContent) li.append(stats);
      const currentId = state && state.game && state.game.team ? state.game.team.currentPlayerId : null;
      const current = player.id === currentId || player.playerId === currentId;
      const status = document.createElement('span');
      status.className = 'player-connection';
      status.textContent = !player.connected ? 'Offline' : player.ended ? 'Finished' : player.idle ? 'Idle' : current ? 'Turn' : 'Ready';
      li.append(status);
      return li;
    }
    function fillPlayerList(target, players, state, compact = false) {
      target.replaceChildren();
      for (const player of players || []) target.append(createPlayerRow(player, state, compact));
    }
    function renderLobby(state) {
      if (!state) return;
      const gameState = state.game;
      const lastSabotage = state.phase === 'playing' && gameState && gameState.mode === 'competitive' ? gameState.lastSabotage : null;
      const targetIds = new Set(lastSabotage && Array.isArray(lastSabotage.targetPlayerIds) ? lastSabotage.targetPlayerIds : []);
      const affected = gameState && Array.isArray(gameState.players)
        ? gameState.players.filter(player => targetIds.has(player.playerId || player.id))
        : [];
      const sabotage = lastSabotage && effectById(lastSabotage.id);
      if (sabotage && affected.length) {
        const sequence = Number.isInteger(lastSabotage.sequence) ? ` #${lastSabotage.sequence}` : '';
        const audience = affected.length === 1 ? 'the active player' : 'all active players';
        const names = affected.map(player => String(player.name || 'Player')).join(', ');
        const announcement = `Sabotage${sequence}: ${sabotage.name} hits ${audience} — ${names}.`;
        if (elements.mpSabotageAnnouncement.textContent !== announcement) elements.mpSabotageAnnouncement.textContent = announcement;
        if (elements.mpSabotageAnnouncement.hidden) elements.mpSabotageAnnouncement.hidden = false;
      } else {
        if (elements.mpSabotageAnnouncement.textContent) elements.mpSabotageAnnouncement.textContent = '';
        if (!elements.mpSabotageAnnouncement.hidden) elements.mpSabotageAnnouncement.hidden = true;
      }
      elements.roomCode.textContent = state.code || '----';
      elements.mpCode.textContent = state.code || '----';
      elements.roomMode.textContent = `${state.mode === 'teamwork' ? 'Teamwork' : 'Competitive'} · Room ${state.code || '----'}`;
      elements.mpMode.textContent = state.mode === 'teamwork' ? 'TEAMWORK' : 'COMPETITIVE';
      const stats = state.game && Array.isArray(state.game.players) ? state.game.players : [];
      const players = (state.players || []).map(player => {
        const stat = stats.find(item => item.id === player.id || item.playerId === player.id);
        return stat ? { ...stat, ...player, id: player.id } : player;
      });
      elements.roomPlayerCount.textContent = `${players.length} / 6`;
      fillPlayerList(elements.roomPlayers, players, state);
      fillPlayerList(elements.mpPlayers, players, state, true);
      const host = multiplayer.role === 'host';
      elements.roomStart.hidden = !host || state.phase !== 'lobby';
      elements.roomStart.disabled = !state.canStart || !multiplayer.connected;
      elements.roomReturn.hidden = state.phase !== 'playing';
      const canRematch = multiplayer.connected && (host || (multiplayer.role === 'player' && state.canRematchWithoutHost));
      elements.roomRematch.hidden = state.phase !== 'results' || !canRematch;
      elements.roomRematch.disabled = !canRematch;
      elements.roomLeave.hidden = host;
      elements.roomClose.hidden = !host;
      elements.copyRoomLink.hidden = !host;
      elements.roomConnection.textContent = multiplayer.connected ? 'Connected' : 'Reconnecting…';
      const hostAway = !state.hostConnected;
      const awayText = state.phase === 'results'
        ? (state.canRematchWithoutHost ? 'Host disconnected. Any connected player can start a rematch.' : 'Host disconnected. Players can start a rematch after the host has been away for 10 seconds.')
        : state.mode === 'competitive' ? 'Host disconnected. Competitive votes are skipped until the host returns.'
        : 'Host disconnected. Teammates can vote; tied votes are random until the host returns.';
      for (const status of [elements.mpHostStatus, elements.resultsHostStatus]) {
        status.hidden = !hostAway;
        if (status.textContent !== (hostAway ? awayText : '')) status.textContent = hostAway ? awayText : '';
      }
      if (state.phase === 'lobby') {
        elements.roomStatus.textContent = !state.hostConnected ? 'The host is reconnecting. The room will stay open.'
          : state.canStart ? 'Everyone is in. The host can start when ready.'
          : 'Waiting for at least two connected players. The room locks when the host starts.';
      } else if (state.phase === 'playing') {
        elements.roomStatus.textContent = hostAway ? awayText : state.game && state.game.paused ? (state.game.pauseReason === 'all-players-idle' ? 'Round paused until a player is ready.' : 'Round paused until someone reconnects.') : 'The round is live. Use Back to round to return to play.';
      } else {
        elements.roomStatus.textContent = hostAway ? awayText : host ? 'Round complete. Start a rematch when the crew is ready.' : 'Round complete. Waiting for the host to start a rematch.';
      }
      if (state.phase === 'playing' && state.game) {
        const g = state.game;
        const current = g.team && g.team.currentPlayerName;
        elements.mpTurnHeading.textContent = g.mode === 'teamwork' ? (g.vote ? 'Room vote' : current ? `${current}'s turn` : 'Round live') : multiplayer.role !== 'player' ? 'Room standings' : 'Your stack';
        elements.mpTurnStatus.textContent = g.paused ? (g.pauseReason === 'all-players-idle' ? 'All players are idle. The timer is paused.' : 'Everyone is disconnected. The timer is paused.')
          : g.mode === 'teamwork' ? (g.vote ? 'Vote between turns. Teammates decide; the host breaks ties.' : 'Idle players are skipped until ready.')
          : multiplayer.role === 'host' ? 'Everyone builds independently. Room votes hit every connected, active stack.' : 'Build your own tower. Room votes hit every connected, active stack.';
        const seconds = g.mode === 'teamwork' ? g.vote ? g.vote.remaining : g.team.awaitingAutoDrop ? g.team.autoDropRemaining : g.team.turnRemaining : g.remainingSeconds;
        elements.mpTurnTimerLabel.textContent = g.mode === 'competitive' ? 'Round timer' : g.vote ? 'Vote closes' : 'Turn timer';
        elements.mpTurnTimer.textContent = `${Math.max(0, Math.ceil(seconds || 0))}s`;
      } else {
        elements.mpTurnHeading.textContent = 'Waiting for the round';
        elements.mpTurnStatus.textContent = state.phase === 'lobby' ? 'Waiting for the host to start.' : 'The round is over.';
        elements.mpTurnTimer.textContent = '—';
      }
    }
    // Room Effects arrive in wire shape and are kept as timestamped records on the view's clock
    // (game.elapsed, reset by each snapshot and stopped while the round is paused). activeEffect and
    // remoteEffects are their wire-shaped views; choosing what each viewer observes is presentation.
    function roomEffectNow(view) { return (Number(view.elapsed) || 0) * 1000; }
    function receiveRoomEffects(remote) {
      const now = roomEffectNow(remote);
      const effects = Core.effectsFromWire(remote.activeEffects, now);
      const team = remote.mode === 'teamwork' ? remote.team : null;
      const activeTargetId = team ? team.currentPlayerId : multiplayer.playerId;
      let active = effects.find(effect => Core.effectApplies(effect, activeTargetId)) || null;
      if (!active && remote.mode === 'competitive' && multiplayer.role !== 'player' && effects.length) active = effects[0];
      let pending = null;
      if (team) {
        const pendingEffects = effects.filter(effect => effect.targetPlayerId != null && effect.targetPlayerId !== team.currentPlayerId);
        pending = multiplayer.role === 'host'
          ? pendingEffects[0] || null
          : pendingEffects.find(effect => effect.targetPlayerId === multiplayer.playerId) || null;
      }
      const observed = team && multiplayer.role !== 'host' ? pending || active : active || pending;
      return { effects, active, observed, pendingEffect: pending ? Core.effectsToWire([pending], now)[0] : null };
    }
    function adoptRoomEffects(view, effects, active) {
      const now = roomEffectNow(view);
      view.effects = effects;
      view.activeEffectRecord = active;
      view.remoteEffects = Core.effectsToWire(effects, now);
      view.activeEffect = active ? Core.effectsToWire([active], now)[0] : null;
    }
    function advanceRoomEffects() {
      if (!Array.isArray(game.effects)) return;
      const expiry = Core.expireEffects(game.effects, roomEffectNow(game));
      let active = game.activeEffectRecord;
      if (active && expiry.ended.includes(active)) {
        finishMoverEffect(active);
        active = null;
        multiplayer.lastEffectKey = '';
      }
      adoptRoomEffects(game, expiry.effects, active);
    }
    // Local prediction mutates the mover it is given, including its decoy, so the
    // view gets its own mover object rather than sharing one with the room baseline.
    function copyMover(moving) {
      return moving ? { ...moving, ...(moving.decoy ? { decoy: { ...moving.decoy } } : {}) } : null;
    }
    function applyMultiplayerGame(remote) {
      if (!remote) return;
      multiplayer.remoteGame = remote;
      if (remote.phase === 'results') {
        clearMultiplayerPendingDrop(null, false);
        if (game && game.multiplayer) game.phase = 'results';
        showMultiplayerResults(remote.results);
        return;
      }
      const previous = game && game.multiplayer ? game : null;
      const newRound = !previous || previous.roundNumber !== remote.roundNumber;
      const room = multiplayer.room || {};
      const team = remote.mode === 'teamwork' ? remote.team : null;
      const roster = room.players || [];
      let competitor = null;
      if (remote.mode === 'competitive') {
        const list = remote.players || [];
        competitor = list.find(item => item.playerId === multiplayer.playerId) || null;
        if (!competitor && list.length) competitor = list.slice().sort((a, b) => b.height - a.height)[0];
      }
      const self = roster.find(player => player.id === multiplayer.playerId) || {};
      const roomEffects = receiveRoomEffects(remote);
      const { effects, observed } = roomEffects;
      const motion = team ? team.motion : competitor ? competitor.motion : null;
      const effectKey = observed ? `${observed.id}:${observed.targetPlayerId || 'all'}` : '';
      const view = {
        multiplayer: true, mode: remote.mode, phase: remote.phase, roundNumber: remote.roundNumber, elapsed: remote.elapsed || 0,
        nextVoteAt: (remote.elapsed || 0) + (remote.nextVoteIn || 0),
        vote: remote.vote ? { ...remote.vote, votes: new Map() } : null,
        voteCancellationSequence: remote.voteCancellationSequence || 0,
        activeEffect: null,
        pendingEffect: roomEffects.pendingEffect,
        lastVote: remote.lastVote || null, statusMessage: remote.paused ? 'The round is paused.' : '',
        stack: team ? team.stack : competitor ? competitor.blocks : [],
        fallenPieces: team ? team.fallen : competitor ? competitor.fallen : [],
        moving: team ? copyMover(team.moving) : copyMover(competitor && competitor.moving),
        perfects: team ? team.perfects : competitor ? competitor.perfects : 0,
        score: team ? team.score : competitor ? competitor.height : 0,
        bestAtStart: multiplayer.sessionBest || 0,
        lastSabotageWinner: remote.lastVote && remote.lastVote.winner || null,
        flavorCounter: previous ? previous.flavorCounter : 0,
        chatFlavorText: previous ? previous.chatFlavorText : '', chatFlavorTime: previous ? previous.chatFlavorTime : 0,
        drunkClock: motion && Number.isFinite(Number(motion.drunkClock)) ? Number(motion.drunkClock) : previous ? previous.drunkClock : 0,
        drunkFrom: motion && Number.isFinite(Number(motion.drunkFrom)) ? Number(motion.drunkFrom) : previous ? previous.drunkFrom : 1,
        drunkTarget: motion && Number.isFinite(Number(motion.drunkTarget)) ? Number(motion.drunkTarget) : previous ? previous.drunkTarget : 1,
        drunkMultiplier: motion && Number.isFinite(Number(motion.drunkMultiplier)) ? Number(motion.drunkMultiplier) : previous ? previous.drunkMultiplier : 1,
        drunkMode: motion && motion.drunkMode ? motion.drunkMode : previous ? previous.drunkMode : 'stumble',
        drunkHold: motion && Number.isFinite(Number(motion.drunkHold)) ? Number(motion.drunkHold) : previous ? previous.drunkHold : .625,
        toastText: previous ? previous.toastText : '', toastTime: previous ? previous.toastTime : 0,
        perfectTime: previous ? previous.perfectTime : 0, fallingActors: previous ? previous.fallingActors : [],
        collapseClock: previous ? previous.collapseClock : 0, collapseLevel: previous ? previous.collapseLevel : null,
        collapseStartLevel: previous ? previous.collapseStartLevel : null, collapseShake: previous ? previous.collapseShake : 0,
        collapsingLevels: previous ? previous.collapsingLevels.slice() : [],
        paused: Boolean(remote.paused), pauseReason: remote.pauseReason, pausedByAll: Boolean(remote.paused),
        currentPlayerId: team ? team.currentPlayerId : null,
        currentPlayerName: team ? team.currentPlayerName : null,
        currentTurnId: team ? team.turnId : null,
        turnRemaining: team ? team.turnRemaining : 0,
        autoDropRemaining: team ? team.autoDropRemaining : 0,
        awaitingAutoDrop: team ? team.awaitingAutoDrop : false,
        remainingSeconds: remote.remainingSeconds || 0,
        selfName: self.name || '', selfColor: self.color || '#E3A33B',
        remotePlayers: remote.players || [], remoteEffects: [],
        role: multiplayer.role
      };
      adoptRoomEffects(view, effects, roomEffects.active);
      if (remote.mode === 'competitive' && multiplayer.role !== 'player' && remote.players && remote.players.length) {
        const hostStacks = remote.players;
        view.stack = competitor ? competitor.blocks : hostStacks[0].blocks;
        view.moving = null;
      }
      if (!multiplayer.forceServerPosition && previous && previous.roundNumber === remote.roundNumber && multiplayer.role === 'player' && previous.moving && view.moving
        && previous.moving.level === view.moving.level && previous.stack.length === view.stack.length) {
        const sameActor = remote.mode === 'teamwork'
          ? previous.currentPlayerId === view.currentPlayerId && previous.currentTurnId === view.currentTurnId && view.currentPlayerId === multiplayer.playerId
          : Boolean(competitor && competitor.playerId === multiplayer.playerId && !competitor.ended && !competitor.collapsed);
        if (sameActor) view.moving.left = previous.moving.left;
      }
      if (newRound) resetGameAnnouncements();
      if (remote.vote && (newRound || !previous.vote)) announceVoteOptions(remote.vote.options);
      if (!newRound && previous.vote && !remote.vote && previous.voteCancellationSequence === (remote.voteCancellationSequence || 0) && remote.lastVote && remote.lastVote.winner) announceVoteWinner(remote.lastVote.winner);
      if (team && team.turnActive && team.currentPlayerId && (newRound || previous.currentTurnId !== team.turnId)) {
        announceGame(team.currentPlayerId === multiplayer.playerId ? `Your turn. ${Math.max(0, Math.ceil(team.turnRemaining || 0))} seconds to drop.` : `${team.currentPlayerName || 'A player'}’s turn.`);
      }
      const effectIds = effects.map(effect => `${effect.id}:${effect.targetPlayerId || 'all'}`);
      if (!newRound) {
        const ended = new Set((previous.announcedEffectIds || []).filter(key => !effectIds.includes(key)).map(key => key.split(':')[0]));
        for (const id of ended) announceEffectEnd(id);
      }
      view.announcedEffectIds = effectIds;
      view.turnWarningSent = !newRound && previous.currentTurnId === view.currentTurnId && previous.turnWarningSent;
      game = view;
      multiplayer.forceServerPosition = false;
      if (newRound) { lastFrame = 0; }
      if (pendingDropStateTransition(view)) clearMultiplayerPendingDrop(null, false);
      elements.mpCard.hidden = false;
      elements.gameModeKicker.textContent = `${remote.mode === 'teamwork' ? 'Teamwork' : 'Competitive'} · ${multiplayer.role === 'spectator' ? 'Spectator · ' : ''}Room ${multiplayer.code || ''}`;
      elements.menu.textContent = 'Room';
      elements.menu.setAttribute('aria-label', 'Return to room details');
      elements.modeLabel.textContent = `${remote.mode === 'teamwork' ? 'Teamwork' : 'Competitive'} · ${multiplayer.connected ? 'connected' : 'reconnecting'}`;
      if (effectKey && effectKey !== multiplayer.lastEffectKey) {
        const sabotage = effectById(observed.id);
        if (sabotage) {
          playCue('sabotage.pick');
          game.toastText = sabotage.name;
          game.toastTime = 1.4;
        }
      }
      multiplayer.lastEffectKey = effectKey;
      if (!previous) {
        playCue('run.start');
        startAmbientBed();
      }
      if (multiplayer.positionSequence === 0 && multiplayer.playerId) {
        const latest = remote.mode === 'teamwork'
          ? (remote.players || []).find(player => player.id === multiplayer.playerId)
          : (remote.players || []).find(player => player.playerId === multiplayer.playerId);
        if (latest && Number.isInteger(latest.lastPositionSeq)) multiplayer.positionSequence = latest.lastPositionSeq + 1;
      }
      syncHud(true);
    }
    function canDropMultiplayer(allowPending = false) {
      if (!multiplayer.active || multiplayer.role !== 'player' || !multiplayer.connected || !game || !game.moving || game.phase !== 'playing' || game.paused || (multiplayer.dropPending && !allowPending)) return false;
      if (multiplayer.mode === 'teamwork') return Boolean(game.currentPlayerId === multiplayer.playerId && !game.awaitingAutoDrop);
      const self = (game.remotePlayers || []).find(player => player.playerId === multiplayer.playerId);
      return Boolean(self && self.connected && !self.ended && !self.collapsed);
    }
