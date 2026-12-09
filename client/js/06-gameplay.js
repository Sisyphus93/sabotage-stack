    function newGame() {
      cancelPendingConnection();
      resetGameAnnouncements();
      resultData = null;
      const autoDropSeconds = soloAutoDropSetting === 'off' ? 0 : Number(soloAutoDropSetting);
      game = {
        phase: 'playing', soloPaused: false, elapsed: 0, nextVoteAt: 8, vote: null, effects: [], activeEffect: null,
        autoDropSeconds, autoDropPauseRemaining: 0, assisted: soloAutoDropSetting !== SOLO_AUTO_DROP_DEFAULT,
        stack: [Core.makeBase()], fallenPieces: [], fallingActors: [], moving: null,
        perfects: 0, toastText: '', toastTime: 0, perfectTime: 0,
        drunkClock: 0, drunkHold: 0.625, drunkMode: 'stumble', drunkFrom: 1, drunkTarget: 0.35, drunkMultiplier: 1,
        collapseClock: 0, collapseLevel: null, collapseStartLevel: null, collapseShake: 0, collapsingLevels: [],
        score: 0, lastVote: null, lastSabotageWinner: null, statusMessage: '', bestAtStart: sessionBest,
        nextSpawnFromLeft: true, flavorCounter: 0, chatFlavorText: '', chatFlavorTime: 0,
      };
      spawnMovingBlock();
      playCue('run.start');
      startAmbientBed();
      setScreen('game');
      updateBestLabels();
      syncHud(true);
      lastFrame = 0;
      elements.drop.focus({ preventScroll: true });
    }

    function spawnMovingBlock() {
      if (!game) return;
      const fromLeft = game.nextSpawnFromLeft !== false;
      game.nextSpawnFromLeft = !fromLeft;
      game.moving = Core.spawnMover(game.stack, {
        fromLeft, color: PALETTE[game.stack.length % PALETTE.length], effects: moverEffects(), reduced: reducedMotion
      });
      game.moving.vx = gameSpeed();
      game.blockClock = 0;
    }

    function weightChatVote(options) {
      const weights = options.map(id => Core.HARSH_SABOTAGE_IDS.includes(id) ? 3 : 1);
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let roll = Math.random() * total;
      for (let index = 0; index < options.length; index += 1) {
        roll -= weights[index];
        if (roll < 0) return options[index];
      }
      return options[options.length - 1];
    }
    function makeSimulatedChatVotes(options) {
      const count = 15 + Math.floor(Math.random() * 11);
      const spacing = 5 / (count + 1);
      const voteNumber = ++soloVoteNumber;
      const chatTruce = options.includes('superglue') && Math.random() < 0.08;
      return Array.from({ length: count }, (_, index) => ({
        voterId: `chat-${voteNumber}-${index + 1}`,
        option: chatTruce ? 'superglue' : weightChatVote(options),
        at: Math.max(0.05, Math.min(4.95, spacing * (index + 1) + (Math.random() - 0.5) * spacing * 0.45))
      })).sort((a, b) => a.at - b.at);
    }
    function availableVoteOptions(prefersReducedMotion = reducedMotion) {
      const height = game ? heightOf(game) : 0;
      return SABOTAGES.filter(item => !(prefersReducedMotion && Core.REDUCED_MOTION_EXCLUDED_IDS.includes(item.id)) && Core.sabotageAvailableAtHeight(item.id, height)).map(item => item.id);
    }
    function startVote() {
      if (!game || game.phase !== 'playing' || game.vote) return;
      const ids = Core.pickOptions(availableVoteOptions(), Math.random, game.lastSabotageWinner, reducedMotion);
      const simulatedVotes = multiplayer.active ? [] : makeSimulatedChatVotes(ids);
      game.vote = { options: ids, votes: new Map(), remaining: 5, duration: 5, botVotes: simulatedVotes, botVoteIndex: 0 };
      if (!game.multiplayer && game.autoDropSeconds > 0) game.autoDropPauseRemaining = SOLO_AUTO_DROP_VOTE_PAUSE_SECONDS;
      game.nextVoteAt = game.elapsed + Core.voteIntervalForHeight(heightOf(game));
      game.statusMessage = 'Voting is open. The block keeps moving; chat votes are arriving live.';
      announceVoteOptions(ids);
      playCue('vote.open');
      syncHud(true);
    }
    function addDueChatVotes() {
      if (!game || !game.vote || !game.vote.botVotes || multiplayer.active) return;
      const vote = game.vote;
      const elapsed = vote.duration - vote.remaining;
      let changed = false;
      while (vote.botVoteIndex < vote.botVotes.length && vote.botVotes[vote.botVoteIndex].at <= elapsed) {
        vote.votes = Core.recordVote(vote.votes, vote.botVotes[vote.botVoteIndex], vote.options);
        vote.botVoteIndex += 1;
        changed = true;
      }
      if (changed) syncHud(true);
    }
    function receiveVote(event) {
      if (!game || game.phase !== 'playing' || game.soloPaused || !game.vote) return false;
      game.vote.votes = Core.recordVote(game.vote.votes, event, game.vote.options);
      game.statusMessage = 'Vote counted. Change your mind before the vote closes.';
      syncHud(true);
      return true;
    }
    // Every source feeds the same { voterId, option } event shape to this vote engine.
    const voteEngine = Object.freeze({ receive: receiveVote });
    const manualVoteAdapter = {
      submit(optionIndex) {
        if (!game || game.soloPaused || !game.vote) return false;
        const option = game.vote.options[Number(optionIndex)];
        if (!option) return false;
        if (multiplayer.active) {
          const hostCanChooseTieBreak = multiplayer.role === 'host' && multiplayer.connected;
          const teammateCanVote = multiplayer.role === 'player' && multiplayer.connected && multiplayer.mode === 'teamwork'
            && game.mode === 'teamwork' && game.currentPlayerId !== multiplayer.playerId;
          if (!hostCanChooseTieBreak && !teammateCanVote) return false;
          return sendMultiplayer({ type: 'vote.cast', option });
        }
        const event = { voterId: 'you', option };
        return voteEngine.receive(event);
      }
    };

    // Solo Effects live in game.effects on the solo clock (game.elapsed, frozen while paused).
    // game.activeEffect is their wire-shaped view, read by rendering and mover stepping.
    function soloEffectPolicy() { return game.devMode ? Core.EFFECT_POLICIES.dev : Core.EFFECT_POLICIES.solo; }
    function soloEffectNow() { return (Number(game.elapsed) || 0) * 1000; }
    function adoptSoloEffects(effects) {
      game.effects = effects;
      game.activeEffect = Core.effectsToWire(effects, soloEffectNow())[0] || null;
    }
    function activateSabotage(id) {
      const sabotage = effectById(id);
      if (!sabotage || !game) return [];
      const activation = Core.activateEffect(game.effects || [], id, { now: soloEffectNow(), random: Math.random, policy: soloEffectPolicy() });
      adoptSoloEffects(activation.effects);
      game.statusMessage = `${sabotage.name} is active. ${sabotage.caption}`;
      game.toastText = sabotage.name;
      game.toastTime = 1.45;
      Core.beginMoverBehavior(game, game.stack[game.stack.length - 1], id, { random: Math.random, policy: Core.MOVER_POLICIES.local });
      syncHud(true);
      return activation.ended;
    }
    function landSoloEffects() {
      if (!game || !Array.isArray(game.effects)) return;
      const landing = Core.landEffects(game.effects, null, soloEffectNow(), soloEffectPolicy());
      adoptSoloEffects(landing.effects);
      for (const effect of landing.ended) {
        game.statusMessage = `${effectById(effect.id).name} used its final drop.`;
        announceEffectEnd(effect.id);
      }
    }
    function advanceSoloEffects() {
      if (!game || !Array.isArray(game.effects)) return;
      const expiry = Core.expireEffects(game.effects, soloEffectNow());
      adoptSoloEffects(expiry.effects);
      for (const effect of expiry.ended) {
        finishMoverEffect(effect);
        announceEffectEnd(effect.id);
        game.statusMessage = 'Sabotage over. For now.';
      }
    }
    function clearSoloEffects() {
      if (!game) return;
      game.effects = [];
      game.activeEffect = null;
    }
    function finishMoverEffect(effect) {
      if (!game || !game.moving || !effect) return;
      Core.finishMoverBehavior(game, game.stack[game.stack.length - 1], effect.id, Core.MOVER_POLICIES.local);
    }
    function resolveVote() {
      if (!game || !game.vote) return;
      const outcome = Core.chooseWinner(multiplayer.active ? game.vote.votes : Core.weightSoloPick(game.vote.votes), game.vote.options);
      game.lastVote = outcome;
      game.vote = null;
      if (outcome && outcome.winner) {
        game.lastSabotageWinner = outcome.winner;
        for (const replaced of activateSabotage(outcome.winner)) announceEffectEnd(replaced.id);
        announceVoteWinner(outcome.winner);
        playCue('sabotage.pick');
      } else syncHud(true);
    }

    function setToast(text, duration = 1.5) {
      if (!game) return;
      game.toastText = text;
      game.toastTime = duration;
    }
    function showChatFlavor(text = null) {
      if (!game || !elements.chatFlavor) return;
      const line = text || ROASTS[Math.floor(Math.random() * ROASTS.length)];
      game.chatFlavorText = line;
      game.chatFlavorTime = 1.8;
      elements.chatFlavor.textContent = line;
      elements.chatFlavor.classList.add('is-visible');
    }
    function updateChatFlavor(dt) {
      if (!game) return;
      game.chatFlavorTime = Math.max(0, (game.chatFlavorTime || 0) - dt);
      if (!game.chatFlavorTime && elements.chatFlavor) elements.chatFlavor.classList.remove('is-visible');
    }

    function spawnFallingPiece(piece, source = 'trim') {
      if (!game || !piece || !(piece.right > piece.left)) return;
      const level = Number.isInteger(piece.level) ? piece.level : game.stack.length;
      const y = BASELINE - (level + 1) * BLOCK_H;
      const centre = (piece.left + piece.right) / 2;
      const side = centre < WIDTH / 2 ? -1 : 1;
      game.fallingActors.push({
        x: piece.left, y, width: piece.right - piece.left, height: BLOCK_H,
        vx: side * randomBetween(35, 115), vy: source === 'miss' ? -45 : randomBetween(-25, 12),
        angle: 0, spin: side * randomBetween(1.1, 3.8), color: piece.color || '#2F8478', age: 0
      });
    }
    function updateFallingActors(dt) {
      if (!game) return;
      for (const actor of game.fallingActors) {
        if (actor.delayRemaining > 0) {
          actor.delayRemaining = Math.max(0, actor.delayRemaining - dt);
          if (actor.delayRemaining > 0) continue;
        }
        if (actor.collapseActor && !actor.started) {
          actor.started = true;
          if (Array.isArray(game.collapsingLevels) && !game.collapsingLevels.includes(actor.level)) game.collapsingLevels.push(actor.level);
        }
        actor.vy += 520 * dt;
        actor.x += actor.vx * dt;
        actor.y += actor.vy * dt;
        actor.angle += actor.spin * dt;
        actor.age += dt;
      }
      game.fallingActors = game.fallingActors.filter(actor => actor.collapseActor && !actor.started || (actor.age < 1.2 && actor.y < HEIGHT + 40));
    }

    function sendMultiplayerDrop(auto = false, requestId = null) {
      if (!multiplayer.active || multiplayer.role !== 'player' || !multiplayer.connected || !game || !game.moving || game.phase !== 'playing') {
        if (requestId && requestId === multiplayer.pendingDropId) clearMultiplayerPendingDrop(requestId);
        return false;
      }
      if (multiplayer.mode === 'teamwork' && (game.currentPlayerId !== multiplayer.playerId || !game.currentTurnId)) {
        if (requestId && requestId === multiplayer.pendingDropId) clearMultiplayerPendingDrop(requestId);
        return false;
      }
      if (multiplayer.mode === 'competitive') {
        const self = (game.remotePlayers || []).find(player => player.playerId === multiplayer.playerId);
        if (!self || !self.connected || self.ended || self.collapsed) {
          if (requestId && requestId === multiplayer.pendingDropId) clearMultiplayerPendingDrop(requestId);
          return false;
        }
      }
      if (auto && (multiplayer.mode !== 'teamwork' || !game.awaitingAutoDrop)) {
        if (requestId && requestId === multiplayer.pendingDropId) clearMultiplayerPendingDrop(requestId);
        return false;
      }
      const activeRequestId = requestId || (multiplayer.pendingDropId || startMultiplayerPendingDrop(auto));
      if (!multiplayer.dropPending || activeRequestId !== multiplayer.pendingDropId) return false;
      const message = {
        type: 'player.drop', requestId: activeRequestId, x: game.moving.left,
        sequence: Math.max(-1, multiplayer.positionSequence - 1),
        auto: Boolean(auto)
      };
      if (multiplayer.mode === 'teamwork') message.turnId = game.currentTurnId;
      if (!sendMultiplayer(message)) {
        clearMultiplayerPendingDrop(activeRequestId);
        return false;
      }
      if (auto) game.statusMessage = 'Automatic drop sent.';
      syncHud(true);
      return true;
    }
    function requestDrop() {
      if (multiplayer.active) {
        if (!canDropMultiplayer()) return;
        const requestId = startMultiplayerPendingDrop(false);
        sendMultiplayerDrop(false, requestId);
        return;
      }
      if (!game || game.phase !== 'playing' || game.soloPaused) return;
      if (game.devMode) game.devLastDrop = null;
      completeDrop();
    }
    function completeDrop() {
      if (!game || game.phase !== 'playing' || !game.moving) return;
      const level = game.stack.length;
      const { outcome } = Core.resolveLanding(game.stack[level - 1], game.moving, {
        speed: speedAtLanding(), effects: moverEffects(), level, color: game.moving.color, placer: 'You'
      });
      for (const piece of outcome.fallen) {
        game.fallenPieces.push({ ...piece });
        spawnFallingPiece(piece, outcome.status === 'miss' ? 'miss' : 'trim');
      }
      if (outcome.status === 'miss') {
        if (game.devMode) {
          const automatic = Boolean(game.devLastDrop && game.devLastDrop.automatic);
          game.devLastDrop = { ...(game.devLastDrop || {}), status: 'miss' };
          elements.devFeedback.textContent = automatic
            ? 'The automatic practice drop missed; the tower will reset. No real run ended.'
            : 'The practice drop missed. Adjust your timing or reset the tower.';
          syncHud(true);
          return;
        }
        playCue('block.miss');
        game.statusMessage = 'No overlap. The tower has collapsed.';
        announceGame('No overlap. The tower has collapsed.');
        game.toastText = 'NO OVERLAP · TOWER COLLAPSED';
        startCollapse();
        syncHud(true);
        return;
      }
      landSoloEffects();
      game.stack.push(outcome.placed);
      playCue(outcome.perfect ? 'block.perfect' : 'block.land');
      game.score = heightOf(game);
      if (game.devMode && !(game.devLastDrop && game.devLastDrop.automatic)) {
        const placedWidth = Math.round(outcome.placed.right - outcome.placed.left);
        const devName = devSelectedId === 'normal' ? 'Normal (no sabotage)' : effectById(devSelectedId) ? effectById(devSelectedId).name : 'practice sample';
        elements.devFeedback.textContent = `${devName}: manual ${outcome.perfect ? 'perfect landing' : 'safe overlap'} at sample height ${heightOf(game)}, placed width ${placedWidth} px. No real score saved.`;
      }
      if (!game.devMode) sessionBest = Math.max(sessionBest, game.score);
      if (outcome.perfect) {
        game.perfects += 1;
        game.perfectTime = 1.25;
        game.statusMessage = 'Perfect drop! The block snapped into line.';
      }
      if (outcome.perfect) {
        if (!game.devMode) announceGame(`Perfect drop. Height ${heightOf(game)}.`);
      }
      if (!game.devMode) {
        game.flavorCounter = (game.flavorCounter || 0) + 1;
        if (game.flavorCounter % 3 === 0) showChatFlavor(ROASTS[(game.flavorCounter / 3 - 1) % ROASTS.length]);
      }
      spawnMovingBlock();
      updateBestLabels();
      syncHud(true);
    }

    function startCollapse() {
      if (!game) return;
      game.vote = null;
      clearSoloEffects();
      game.phase = 'collapse';
      game.collapseClock = 1.1;
      game.toastTime = 1.1;
      game.collapseLevel = game.stack.length - 1;
      game.collapseStartLevel = Math.max(0, game.stack.length - 6);
      game.collapseShake = reducedMotion ? 0 : 0.62;
      game.collapsingLevels = [];
      const topWorldY = BASELINE - (game.stack.length + 1) * BLOCK_H;
      const targetCamera = Math.max(0, 200 - topWorldY);
      const blocks = game.stack.slice(-6).reverse();
      blocks.forEach((block, index) => {
        const level = Number.isInteger(block.level) ? block.level : game.stack.length - 1 - index;
        const width = Math.max(1, block.right - block.left);
        const side = (block.left + block.right) / 2 < WIDTH / 2 ? -1 : 1;
        const reducedX = Math.max(0, Math.min(WIDTH - width, WIDTH / 2 - width / 2 + ((index % 3) - 1) * 12));
        if (reducedMotion) game.collapsingLevels.push(level);
        game.fallingActors.push({
          x: reducedMotion ? reducedX : block.left,
          y: reducedMotion ? BASELINE + 10 + (index % 3) * 5 - targetCamera : BASELINE - (level + 1) * BLOCK_H,
          width, height: BLOCK_H,
          vx: reducedMotion ? 0 : side * randomBetween(24, 58),
          vy: reducedMotion ? 0 : randomBetween(-34, 4),
          angle: reducedMotion ? ((index % 2) ? -0.12 : 0.12) : 0,
          spin: reducedMotion ? 0 : side * randomBetween(0.7, 2.2),
          color: block.color || '#2F8478', age: 0,
          delayRemaining: reducedMotion ? 0 : index * 0.08,
          level, collapseActor: true, started: reducedMotion
        });
      });
    }
    function makeResultData() {
      const collapsedBlocks = game.collapseStartLevel == null ? []
        : game.stack.filter(block => block.level >= game.collapseStartLevel).map(block => ({ left: block.left, right: block.right, color: block.color, perfect: Boolean(block.perfect), placer: block.placer, level: block.level }));
      return {
        blocks: game.stack.map(block => ({ left: block.left, right: block.right, color: block.color, perfect: Boolean(block.perfect), placer: block.placer, level: block.level })),
        fallen: game.fallenPieces.map(piece => ({ left: piece.left, right: piece.right, level: piece.level, color: piece.color, kind: piece.kind })),
        collapsedBlocks, collapsed: true,
        collapseLevel: game.collapseLevel == null ? Math.max(0, game.stack.length - 1) : game.collapseLevel,
        height: heightOf(game), perfects: game.perfects, best: sessionBest, newBest: heightOf(game) > game.bestAtStart,
        assisted: Boolean(game.assisted)
      };
    }
    function finishGame() {
      if (!game) return;
      resultShownAt = performance.now();
      game.phase = 'over';
      game.vote = null;
      clearSoloEffects();
      sessionBest = Math.max(sessionBest, heightOf(game));
      resultData = makeResultData();
      stopAmbientBed(3);
      playCue('run.result');
      resultReveal = reducedMotion ? 1 : 0;
      updateBestLabels();
      populateResults(resultData);
      setScreen('results');
      if (!reducedMotion) resultReveal = 0;
      elements.again.focus({ preventScroll: true });
    }

    function moverEffects() {
      const effect = game && game.activeEffect;
      return effect ? { [effect.id]: { elapsed: Number(effect.elapsed) || 0 } } : {};
    }
    function stepLocalMover(dt, options = {}) {
      if (!game) return false;
      return Core.stepMoverBehavior(game, game.stack[game.stack.length - 1], heightOf(game), {
        dt, effects: moverEffects(), reduced: reducedMotion, random: Math.random,
        policy: Core.MOVER_POLICIES.local, ...options
      });
    }
    function gameSpeed() {
      return game ? Core.moverBehaviorSpeed(game, heightOf(game), moverEffects(), reducedMotion, Core.MOVER_POLICIES.local) : 140;
    }

    function speedAtLanding() {
      return game ? Core.landingSpeed(game, game.stack[game.stack.length - 1], heightOf(game), moverEffects(), reducedMotion, Core.MOVER_POLICIES.local) : 140;
    }

    function updateMultiplayerView(dt) {
      if (!multiplayer.active || !game || game.phase !== 'playing') return;
      game.toastTime = Math.max(0, game.toastTime - dt);
      game.perfectTime = Math.max(0, game.perfectTime - dt);
      updateChatFlavor(dt);
      if (game.paused) return;
      game.elapsed += dt;
      game.remainingSeconds = Math.max(0, game.remainingSeconds - dt);
      if (game.vote) game.vote.remaining = Math.max(0, game.vote.remaining - dt);
      advanceRoomEffects();
      if (game.mode === 'teamwork') {
        if (game.awaitingAutoDrop) game.autoDropRemaining = Math.max(0, game.autoDropRemaining - dt);
        else game.turnRemaining = Math.max(0, game.turnRemaining - dt);
        if (!game.vote && game.currentPlayerId === multiplayer.playerId && !game.turnWarningSent && game.turnRemaining > 0 && game.turnRemaining <= 3) {
          game.turnWarningSent = true;
          announceGame('Three seconds left in your turn.', 2000);
        }
      }
      stepLocalMover(dt, { advanceDrunk: !game.multiplayer, advance: false });
      const self = (game.remotePlayers || []).find(player => player.playerId === multiplayer.playerId);
      const actorTurn = game.mode === 'teamwork'
        ? game.currentPlayerId === multiplayer.playerId && !game.awaitingAutoDrop
        : Boolean(self && self.connected && !self.ended && !self.collapsed);
      const mayMove = multiplayer.role === 'player' && multiplayer.connected && game.moving && actorTurn &&
        !multiplayer.dropPending;
      if (mayMove) {
        stepLocalMover(dt, { prepare: false, advanceDrunk: false });
        const now = performance.now();
        if (now - multiplayer.lastPositionSentAt >= 75) {
          const sequence = multiplayer.positionSequence++;
          const message = { type: 'player.position', sequence, x: game.moving.left, width: game.moving.width };
          if (game.mode === 'teamwork') message.turnId = game.currentTurnId;
          if (sendMultiplayer(message)) multiplayer.lastPositionSentAt = now;
        }
      }
      updateFallingActors(dt);
    }
    function updateGame(dt) {
      if (!game) return;
      if (game.phase === 'collapse') {
        updateFallingActors(dt);
        game.collapseClock -= dt;
        game.collapseShake = Math.max(0, (game.collapseShake || 0) - dt);
        game.toastTime = Math.max(0, game.toastTime - dt);
        updateChatFlavor(dt);
        if (game.collapseClock <= 0) finishGame();
        return;
      }
      if (game.phase !== 'playing') return;
      game.elapsed += dt;
      game.toastTime = Math.max(0, game.toastTime - dt);
      game.perfectTime = Math.max(0, game.perfectTime - dt);
      updateChatFlavor(dt);
      advanceSoloEffects();
      if (game.vote && !game.devMode) {
        game.vote.remaining -= dt;
        addDueChatVotes();
        if (game.vote.remaining <= 0) resolveVote();
      }
      if (!game.devMode && !game.vote && game.elapsed >= game.nextVoteAt) startVote();
      // Round timing and auto-drop remain local; mover behavior is shared.
      stepLocalMover(dt);
      if (game.moving) {
        if (!game.devMode && !game.multiplayer && game.autoDropSeconds > 0) {
          const pause = Math.min(dt, Math.max(0, Number(game.autoDropPauseRemaining) || 0));
          game.autoDropPauseRemaining = Math.max(0, (Number(game.autoDropPauseRemaining) || 0) - pause);
          game.blockClock = (Number(game.blockClock) || 0) + dt - pause;
          if (game.blockClock >= game.autoDropSeconds) completeDrop();
        }
      }
      updateFallingActors(dt);
    }
    function syncAutoDropRing() {
      const ring = elements.autoDropRing;
      const show = Boolean(game && !game.devMode && !game.multiplayer && game.phase === 'playing' && game.moving && game.autoDropSeconds > 0
        && (Number(game.blockClock) || 0) >= SOLO_AUTO_DROP_RING_AFTER);
      if (ring.classList.contains('is-on') !== show) ring.classList.toggle('is-on', show);
      if (!show) return;
      const left = Math.max(0, game.autoDropSeconds - (Number(game.blockClock) || 0));
      const offset = String(1 - Math.min(1, left / game.autoDropSeconds));
      if (elements.autoDropLeft.style.strokeDashoffset !== offset) elements.autoDropLeft.style.strokeDashoffset = offset;
      const urgent = left <= 1;
      if (ring.classList.contains('is-urgent') !== urgent) ring.classList.toggle('is-urgent', urgent);
    }
    function syncGameOverlays() {
      syncAutoDropRing();
      if (game.toastTime > 0 && game.toastText) { if (elements.toast.textContent !== game.toastText) elements.toast.textContent = game.toastText; elements.toast.classList.add('is-visible'); }
      else elements.toast.classList.remove('is-visible');
      if (game.perfectTime > 0) elements.perfect.classList.add('is-visible');
      else elements.perfect.classList.remove('is-visible');
    }
    function drawGame() {
      if (game) syncGameOverlays();
    }

    function drawMultiplayerStack(canvas, blocks, fallen, maxHeight, collapseLevel, teamwork = false) {
      const w = teamwork ? 360 : 220;
      const h = teamwork ? 470 : 300;
      if (stackHost.snapshot) stackHost.snapshot(canvas, { blocks, fallen, maxHeight, collapseLevel, teamwork, width: w, height: h });
    }
    function appendResultHeading(titleText, descriptionText) {
      const heading = document.createElement('h3'); heading.textContent = titleText;
      const summary = document.createElement('p'); summary.className = 'multiplayer-result-summary'; summary.textContent = descriptionText;
      elements.mpResults.append(heading, summary);
    }
