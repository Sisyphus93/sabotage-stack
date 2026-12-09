    function showMultiplayerResults(result) {
      if (!result) return;
      if (game && game.multiplayer) game.phase = 'results';
      multiplayer.resultPayload = result;
      resultData = null;
      elements.soloResultLayout.hidden = true;
      elements.mpResults.hidden = false;
      const previousActions = elements.mpResults.querySelector('.multiplayer-result-actions');
      const focusedActionIndex = previousActions ? Array.from(previousActions.querySelectorAll('button')).indexOf(document.activeElement) : -1;
      elements.mpResults.replaceChildren();
      const canRematch = multiplayer.connected && (multiplayer.role === 'host' || (multiplayer.role === 'player' && multiplayer.room && multiplayer.room.canRematchWithoutHost));
      elements.again.textContent = canRematch ? 'Rematch' : 'Waiting for rematch';
      elements.again.disabled = !canRematch;
      elements.resultsMenu.textContent = 'Return to room';
      const heading = document.getElementById('results-heading');
      const eyebrow = elements.results.querySelector('.eyebrow');
      if (eyebrow) eyebrow.textContent = `${result.mode === 'teamwork' ? 'Teamwork' : 'Competitive'} · Round ${multiplayer.room ? multiplayer.room.roundNumber : ''} complete`;
      if (result.mode === 'teamwork') {
        multiplayer.sessionBest = Math.max(multiplayer.sessionBest || 0, Number(result.bestTeamScore) || Number(result.score) || 0);
        if (heading) heading.textContent = result.score > 0 ? 'The crew kept it up.' : 'The tower met the floor.';
        appendResultHeading(`Team score · ${result.score}`, `Shared height ${result.height} · ${result.perfects} perfect ${result.perfects === 1 ? 'drop' : 'drops'} · Session best ${multiplayer.sessionBest}.`);
        const canvas = document.createElement('canvas'); canvas.className = 'teamwork-result-canvas'; canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Shared teamwork tower at height ${result.height}. Player names label the blocks; the list below provides each placement in order.`);
        elements.mpResults.append(canvas);
        drawMultiplayerStack(canvas, result.blocks || [], result.fallen || [], (result.blocks || []).length - 1, result.collapseLevel, true);
        const legend = document.createElement('ul'); legend.className = 'room-player-list teamwork-result-legend';
        for (const player of result.players || []) {
          const li = document.createElement('li');
          const dot = document.createElement('span'); dot.className = 'player-color-dot'; dot.style.backgroundColor = themedColor(player.color) || themeInk(); dot.setAttribute('aria-hidden', 'true');
          const text = document.createElement('span'); text.textContent = `${player.name}: ${player.blocks} ${player.blocks === 1 ? 'block' : 'blocks'} · ${player.perfects} perfect`;
          li.append(dot, text); legend.append(li);
        }
        elements.mpResults.append(legend);
        const placements = document.createElement('details'); placements.className = 'teamwork-placements';
        const summary = document.createElement('summary'); summary.textContent = 'Who placed each block';
        const list = document.createElement('ol');
        for (const block of result.blocks || []) {
          if (!block || block.placer === 'Base' || !block.placer) continue;
          const item = document.createElement('li');
          item.textContent = `Block ${Number(block.level) || list.children.length + 1}: ${block.placer}${block.perfect ? ' · perfect' : ''}`;
          list.append(item);
        }
        if (!list.children.length) { const item = document.createElement('li'); item.textContent = 'No blocks placed.'; list.append(item); }
        placements.append(summary, list); elements.mpResults.append(placements);
      } else {
        const players = result.players || [];
        const winners = new Set(result.winnerIds || []);
        const maxHeight = Math.max(0, ...players.map(player => Number(player.height) || 0));
        if (heading) heading.textContent = winners.size > 1 ? 'A shared lead. Magnificent.' : 'The tallest stack takes the lead.';
        appendResultHeading(winners.size > 1 ? 'It’s a tie at the top.' : 'The stacks, ranked.', 'Every stack uses the same scale and baseline. Fallen pieces sit below the shared baseline.');
        const grid = document.createElement('div'); grid.className = 'multiplayer-result-grid';
        players.forEach((player, index) => {
          const card = document.createElement('article'); card.className = `multiplayer-result-card${winners.has(player.id) ? ' is-winner' : ''}`;
          const name = document.createElement('h4');
          const dot = document.createElement('span'); dot.className = 'player-color-dot'; dot.style.backgroundColor = themedColor(player.color) || themeInk(); dot.setAttribute('aria-hidden', 'true');
          name.append(dot);
          const nameText = document.createElement('span'); nameText.textContent = `${index + 1}. ${player.name}`; name.append(nameText);
          if (winners.has(player.id)) { const crown = document.createElement('span'); crown.textContent = '★'; crown.setAttribute('aria-label', 'Winner'); crown.style.color = 'var(--amber)'; name.append(crown); }
          const detail = document.createElement('p');
          const ended = player.disconnected ? 'Disconnected' : player.collapsed ? 'Collapsed' : 'Standing';
          detail.textContent = `${player.height} high · ${player.perfects} perfect · ${player.sabotageCount} sabotages · ${ended}`;
          const canvas = document.createElement('canvas'); canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `${player.name}'s stack, height ${player.height}, using the same scale as every other player.`);
          drawMultiplayerStack(canvas, player.blocks || [], player.fallen || [], maxHeight, player.collapseLevel, false);
          card.append(name, detail, canvas); grid.append(card);
        });
        elements.mpResults.append(grid);
      }
      const actions = document.createElement('div');
      actions.className = 'result-actions multiplayer-result-actions';
      const rematch = document.createElement('button');
      rematch.type = 'button'; rematch.className = 'button button-primary';
      rematch.textContent = canRematch ? 'Rematch' : 'Waiting for rematch';
      rematch.disabled = !canRematch;
      rematch.addEventListener('click', handleAgain);
      const roomButton = document.createElement('button');
      roomButton.type = 'button'; roomButton.className = 'button'; roomButton.textContent = 'Return to room';
      roomButton.addEventListener('click', returnToRoom);
      actions.append(rematch, roomButton);
      elements.mpResults.append(actions);
      if (focusedActionIndex >= 0) {
        const target = [rematch, roomButton][focusedActionIndex];
        (target && !target.disabled ? target : roomButton).focus({ preventScroll: true });
      }
    }
    function populateResults(data) {
      const score = data.height;
      elements.resultScore.textContent = String(score);
      elements.resultBest.textContent = String(data.best);
      elements.resultPerfects.textContent = `${data.perfects} perfect ${data.perfects === 1 ? 'drop' : 'drops'}`;
      elements.resultFallen.textContent = `${data.fallen.length} fallen ${data.fallen.length === 1 ? 'piece' : 'pieces'}`;
      document.getElementById('result-assist-label').hidden = !data.assisted;
      elements.resultTitle.textContent = data.newBest ? 'New session best!' : score === 0 ? 'Chat got you.' : 'Nice little tower.';
      elements.resultSubtitle.textContent = score === 0 ? 'The first block missed. The floor is feeling rather smug.' : `You stacked ${score} ${score === 1 ? 'block' : 'blocks'} before chat's interference became structural.`;
      const totalHeight = Math.max(BLOCK_H, data.blocks.length * BLOCK_H);
      resultScale = Math.min(1, 338 / totalHeight);
      elements.resultScale.textContent = resultScale < .999 ? `Stack fitted to ${(resultScale * 100).toFixed(1)}% so every block stays in frame. Fallen pieces are drawn beneath the shared baseline.` : 'Full-size block geometry. The collapse point and fallen pieces are shown below.';
    }
    // The HUD re-runs several times a second, so it only touches the DOM when a
    // rendered value actually changes. Unchanged writes dirty layout, and the 3D
    // layer reads that layout later in the same frame. `force` (set by syncHud)
    // keeps its old meaning: refresh even if the DOM already looks current.
    let hudForceWrites = false;
    function setText(element, value) {
      const text = String(value);
      if (hudForceWrites || element.textContent !== text) element.textContent = text;
    }
    function setHidden(element, hidden) {
      const next = Boolean(hidden);
      if (hudForceWrites || element.hidden !== next) element.hidden = next;
    }
    function setAttr(element, name, value) {
      const text = String(value);
      if (hudForceWrites || element.getAttribute(name) !== text) element.setAttribute(name, text);
    }
    function removeAttr(element, name) { if (hudForceWrites || element.hasAttribute(name)) element.removeAttribute(name); }
    function toggleClass(element, name, value) {
      const next = Boolean(value);
      if (hudForceWrites || element.classList.contains(name) !== next) element.classList.toggle(name, next);
    }
    function setWidth(element, value) {
      const width = String(value);
      if (hudForceWrites || element.style.width !== width) element.style.width = width;
    }
    function setTabIndex(element, value) {
      if (hudForceWrites || element.tabIndex !== value) element.tabIndex = value;
    }
    function setDisabled(element, value) {
      const next = Boolean(value);
      if (hudForceWrites || element.disabled !== next) element.disabled = next;
    }
    function setHtml(element, value) {
      if (hudForceWrites || element.innerHTML !== value) element.innerHTML = value;
    }
    function syncVotePanel() {
      if (!game) return;
      const voting = Boolean(game.vote && game.phase === 'playing');
      const remoteVote = Boolean(multiplayer.active && game.multiplayer);
      const { counts, total, pick } = voteTally() || { counts: {}, total: 0, pick: null };
      const soloChoice = pick;
      const hostChoice = voting && remoteVote && game.mode === 'competitive' && multiplayer.role === 'host' ? game.vote.hostChoice : null;
      setHidden(elements.stageVoteStrip, !voting);
      setAttr(elements.stageVoteStrip, 'aria-label', remoteVote && game.mode === 'teamwork' ? 'Teamwork vote options' : 'Chat vote options');
      for (const button of [...elements.voteButtons, ...elements.stageVoteButtons]) {
        const index = Number(button.dataset.optionIndex);
        const id = voting ? game.vote.options[index] : null;
        const sabotage = effectById(id);
        const teamworkVote = voting && game.mode === 'teamwork' && remoteVote;
        const hostCanVote = remoteVote && multiplayer.role === 'host';
        const hostCanChooseTieBreak = teamworkVote && multiplayer.role === 'host';
        const teammateCanVote = teamworkVote && multiplayer.role === 'player' && multiplayer.connected
          && game.currentPlayerId !== multiplayer.playerId;
        const canChoose = !remoteVote || hostCanVote || teammateCanVote;
        const isHostTieBreak = hostCanChooseTieBreak && game.vote.hostTiebreak === id;
        const isSoloPick = Boolean(id && soloChoice === id);
        const isCompetitivePick = Boolean(id && hostChoice === id);
        const icon = button.querySelector('.vote-icon-use, .stage-vote-icon-use');
        if (icon) setAttr(icon, 'href', `#sabotage-symbol-${sabotage ? sabotage.id : 'empty'}`);
        const name = button.querySelector('.vote-name, .stage-vote-name');
        const count = button.querySelector('.vote-count, .stage-vote-count');
        const fill = button.querySelector('.vote-fill');
        const description = button.querySelector('.vote-description');
        const pickTag = button.querySelector('.vote-pick');
        if (description) { setText(description, sabotage ? sabotage.hint : ''); setHidden(description, !sabotage); }
        if (pickTag) { setHidden(pickTag, !(isSoloPick || isCompetitivePick)); setText(pickTag, isCompetitivePick ? 'Your pick' : `Your pick ×${Core.SOLO_PICK_WEIGHT}`); }
        setText(name, sabotage ? (button.classList.contains('stage-vote-chip') ? compactSabotageName(sabotage) : sabotage.name) : 'Waiting for vote');
        const votes = sabotage && counts[sabotage.id] ? counts[sabotage.id] : 0;
        setText(count, votes);
        if (fill) setWidth(fill, `${total ? (votes / total) * 100 : 0}%`);
        setDisabled(button, !voting || !canChoose || Boolean(game.soloPaused));
        toggleClass(button, 'is-host-tiebreak', isHostTieBreak);
        toggleClass(button, 'is-your-pick', isSoloPick || isCompetitivePick);
        if (voting && (!remoteVote || (game.mode === 'competitive' && multiplayer.role === 'host'))) setAttr(button, 'aria-pressed', String(isSoloPick || isCompetitivePick));
        else removeAttr(button, 'aria-pressed');
        const choiceLabel = teamworkVote
          ? hostCanChooseTieBreak ? 'Set the tie-break to' : multiplayer.role === 'player' && game.currentPlayerId === multiplayer.playerId ? 'Unavailable while you are on turn:' : 'Vote for'
          : remoteVote && multiplayer.role !== 'host' ? 'Host vote option' : 'Vote for';
        setAttr(button, 'aria-label', sabotage ? `${choiceLabel} ${sabotage.name}. ${sabotage.hint} ${votes} votes${isSoloPick ? `, your pick worth ${Core.countWord(Core.SOLO_PICK_WEIGHT)} votes` : isCompetitivePick ? ', your pick' : ''}${isHostTieBreak ? ', selected as host tie-break' : ''}` : `Option ${index + 1}, voting closed`);
        if (button.classList.contains('stage-vote-chip')) {
          const title = sabotage ? `${sabotage.name}${isHostTieBreak ? ' · Host tie-break' : ''}` : '';
          if (button.title !== title) button.title = title;
        }
      }
      if (voting) {
        const seconds = Math.max(0, Math.ceil(game.vote.remaining));
        setText(elements.voteCountdown, `Closes in ${seconds}s`);
        if (remoteVote && game.mode === 'teamwork') {
          if (multiplayer.role === 'host') {
            setText(elements.voteHelp, 'Set a tie-break choice. It applies only if player votes tie; change it until the vote closes.');
            const tiebreak = game.vote.hostTiebreak ? effectById(game.vote.hostTiebreak) : null;
            setText(elements.voteSubtitle, tiebreak ? `Host tie-break set to ${tiebreak.name}. It applies only if player votes tie.` : 'The tower pauses between turns. Players vote; choose a tie-break, even if no one votes.');
          } else if (multiplayer.role === 'spectator') {
            setText(elements.voteHelp, 'Spectators can watch the vote but cannot vote.');
            setText(elements.voteSubtitle, 'The tower pauses between turns while players vote.');
          } else if (game.currentPlayerId === multiplayer.playerId) {
            setText(elements.voteHelp, 'You are taking a turn and cannot vote in this pause. Watch your teammates decide.');
            setText(elements.voteSubtitle, 'The tower pauses between turns. You are currently taking a turn, so watch the vote.');
          } else if (!multiplayer.connected) {
            setText(elements.voteHelp, 'Reconnect to vote during the between-turn pause.');
            setText(elements.voteSubtitle, 'The tower pauses between turns. Reconnecting…');
          } else {
            setText(elements.voteHelp, 'Choose one option. You can change your vote until the vote closes.');
            setText(elements.voteSubtitle, multiplayer.room && !multiplayer.room.hostConnected ? 'The tower pauses between turns. Host disconnected; tied votes are random.' : 'The tower pauses between turns. Pick one option for the room.');
          }
          const tiebreak = game.vote.hostTiebreak ? ` · Host tie-break: ${effectById(game.vote.hostTiebreak)?.name || 'selected'}` : '';
          setText(elements.voteState, `${total} ${total === 1 ? 'vote' : 'votes'} counted${tiebreak}`);
        } else {
          setText(elements.voteHelp, remoteVote
            ? multiplayer.role === 'host' ? 'You have one vote. Click a choice or press 1, 2, or 3; change it until the vote closes.' : 'The host has one changeable vote. The block keeps moving.'
            : 'Click a choice or press 1, 2, or 3. One choice per person; in Solo your choice carries four chat votes. Change it any time.');
          setText(elements.voteSubtitle, hostChoice
            ? `Vote counted: ${effectById(hostChoice)?.name || 'your pick'}. You can change it.`
            : !remoteVote && soloChoice
            ? `Vote counted: ${effectById(soloChoice)?.name || 'your pick'} ×${Core.SOLO_PICK_WEIGHT}. You can change it.`
            : multiplayer.active && multiplayer.role !== 'host'
              ? 'The block keeps moving. The host is choosing the room vote.'
              : 'The block keeps moving. Pick one to cast a vote.');
          setText(elements.voteState, `${total} ${total === 1 ? 'vote' : 'votes'} counted`);
        }
        setWidth(elements.voteProgress, `${Math.max(0, Math.min(100, (game.vote.remaining / game.vote.duration) * 100))}%`);
      } else if (game.phase === 'playing') {
        const seconds = Math.max(0, Math.ceil(game.nextVoteAt - game.elapsed));
        const hostAwayCompetitive = remoteVote && game.mode === 'competitive' && multiplayer.room && !multiplayer.room.hostConnected;
        setText(elements.voteCountdown, hostAwayCompetitive ? 'Voting paused' : `Next vote in ${seconds}s`);
        const teamworkRoomVote = remoteVote && game.mode === 'teamwork';
        setText(elements.voteSubtitle, game.statusMessage && game.statusMessage.startsWith('Vote') ? game.statusMessage
          : teamworkRoomVote ? (multiplayer.room && !multiplayer.room.hostConnected ? 'Host disconnected. Players vote; tied votes are random.' : 'Between turns, the tower pauses for a five-second vote. Players choose; the host breaks ties.')
          : hostAwayCompetitive ? 'Host disconnected. Competitive votes are skipped until the host returns.' : 'Pick a sabotage when voting opens.');
        setText(elements.voteHelp, teamworkRoomVote
          ? multiplayer.role === 'host' ? 'Players get one changeable vote. Set a tie-break only if their votes tie.' : multiplayer.role === 'spectator' ? 'Spectators watch the vote; only players can vote.' : 'Vote once during a between-turn pause; change your choice until it closes.'
          : remoteVote ? (multiplayer.role === 'host' ? 'You have one vote; change it until voting closes.' : 'The host has one changeable vote.')
          : 'Click a choice or press 1, 2, or 3. One choice per person; in Solo your choice carries four chat votes. Change it any time.');
        setText(elements.voteState, hostAwayCompetitive ? 'Voting paused while host is away' : `Vote opens in ${seconds} seconds`);
        setWidth(elements.voteProgress, '0%');
      } else {
        setText(elements.voteCountdown, 'Closed');
        setText(elements.voteSubtitle, 'This run has ended.');
        setText(elements.voteState, 'Votes closed');
        setWidth(elements.voteProgress, '0%');
      }
    }
    function syncHud(force = false) {
      if (!game) return;
      const previousForce = hudForceWrites;
      hudForceWrites = Boolean(force);
      try { syncHudNow(); } finally { hudForceWrites = previousForce; }
    }
    function syncHudNow() {
      setHidden(elements.pause, game.multiplayer || game.devMode || game.phase !== 'playing');
      setText(elements.pause, game.soloPaused ? 'Resume' : 'Pause');
      toggleClass(elements.gameStage, 'competitive-host', watchingArena());
      if (game.devMode) {
        setHidden(elements.stageVoteStrip, true);
        const normal = devSelectedId === 'normal';
        const sabotage = effectById(devSelectedId);
        const previewName = normal ? 'Normal' : sabotage ? sabotage.name : 'a sabotage';
        setHidden(elements.devPanel, false);
        setHidden(elements.mpCard, true);
        setHidden(elements.voteCard, true);
        setHidden(elements.statsCard, true);
        setHidden(elements.effectCard, true);
        setHidden(elements.controlRow, false);
        setHidden(elements.drop, false);
        setHidden(elements.canvasHint, false);
        setDisabled(elements.drop, false);
        setText(elements.dropLabel, 'TEST DROP');
        setHidden(elements.dropKey, false);
        setAttr(elements.drop, 'aria-label', 'Manually test-drop the sample block. No score is saved.');
        setText(elements.controlHelp, 'Manual test drop. No score saved.');
        setText(elements.canvasHint, 'Tap the stage or press Space to test-drop');
        setAttr(elements.gameCanvas, 'role', 'button');
        setTabIndex(elements.gameCanvas, 0);
        setAttr(elements.gameCanvas, 'aria-disabled', 'false');
        setAttr(elements.gameCanvas, 'aria-label', `Practice: ${normal ? 'Normal mode with no sabotage' : sabotage ? sabotage.name : 'sabotage'} sample. Press Space or tap to test-drop.`);
        setText(elements.gameModeKicker, 'Practice · offline');
        setText(elements.gameHeading, 'Test every sabotage.');
        setText(elements.roundStatus, 'PRACTICE');
        setText(elements.modeLabel, 'Practice · offline');
        setText(elements.menu, 'Exit practice');
        setAttr(elements.menu, 'aria-label', 'Exit practice');
        setText(elements.height, heightOf(game));
        setText(elements.motion, normal ? `NORMAL · ${Math.round(gameSpeed())} PX/S` : sabotage ? `PREVIEW · ${sabotage.name.toUpperCase()} · ${Math.round(gameSpeed())} PX/S` : 'PRACTICE PREVIEW');
        setText(elements.devPanelTitle, normal ? 'Normal (no sabotage)' : sabotage ? sabotage.name : 'Choose a sabotage.');
        setText(elements.devPanelDescription, `Local and scoreless—no votes or multiplayer messages. The sample starts lined up for a quick manual drop. Motion ${reducedMotion ? 'is reduced' : 'is full'}. Exit with Menu or Esc.`);
        setText(elements.devEffectDescription, normal ? 'Baseline: ordinary speed, width, camera, and placement rules; no sabotage is active.' : sabotage ? sabotage.effect : 'Pick any effect to see its mechanic and preview.');
        setText(elements.devDrop, devSelectedId === 'superglue' ? 'Test +10 px snap' : 'Simulate clean drop');
        setAttr(elements.devDrop, 'aria-label', devSelectedId === 'superglue' ? 'Automatically test a landing ten pixels off-centre' : `Automatically simulate a landing with ${previewName}`);
        syncDevSelection();
        return;
      }
      setHidden(elements.devPanel, true);
      setHidden(elements.voteCard, false);
      setHidden(elements.statsCard, false);
      setHidden(elements.effectCard, false);
      setHidden(elements.controlRow, false);
      setHidden(elements.drop, false);
      setHidden(elements.canvasHint, false);
      setHtml(elements.controlHelp, game.multiplayer && multiplayer.role === 'spectator' ? 'Watching the room.<br>Spectators do not play or vote.'
        : game.multiplayer && multiplayer.role === 'host'
        ? (game.mode === 'teamwork' ? 'Take turns building.<br>Only tied votes come to you.' : 'Watch the stacks.<br>Choose one sabotage per vote.')
        : game.multiplayer && game.mode === 'teamwork' ? 'Take turns building.<br>Vote on your phone between turns.'
        : 'One press, one drop.<br>Keep stacking during votes.');
      setText(elements.canvasHint, game.soloPaused ? 'Paused · use Resume to continue' : 'Tap anywhere to drop');
      setAttr(elements.drop, 'aria-label', 'Drop the moving block');
      setHidden(elements.mpCard, !game.multiplayer);
      if (!game.multiplayer) {
        setAttr(elements.gameCanvas, 'role', 'button');
        setTabIndex(elements.gameCanvas, 0);
        setAttr(elements.gameCanvas, 'aria-disabled', String(Boolean(game.soloPaused)));
        setAttr(elements.gameCanvas, 'aria-label', game.soloPaused ? 'Game paused. Use Resume to continue.' : 'Stacking game. Press Space to drop the moving block.');
        setHidden(elements.dropKey, false);
        setText(elements.gameHeading, 'Make it stack.');
        setText(elements.gameModeKicker, game.assisted ? 'Single player · Assisted' : 'Single player');
        setText(elements.menu, 'Menu');
        setAttr(elements.menu, 'aria-label', 'Return to menu');
        setText(elements.modeLabel, 'Offline solo');
      }
      const height = heightOf(game);
      setText(elements.height, height);
      setText(elements.statHeight, height);
      setText(elements.statPerfects, game.perfects);
      setText(elements.statSpeed, Math.round(gameSpeed()));
      setText(elements.bestInline, game.multiplayer ? multiplayer.sessionBest : sessionBest);
      setText(elements.roundStatus, game.soloPaused ? 'Paused' : game.phase === 'playing' ? 'Round live' : game.phase === 'collapse' ? 'Tower down' : 'Run complete');
      if (game.multiplayer) {
        setHidden(elements.mpCard, false);
        const turnName = game.currentPlayerName || 'Next player';
        const ownTurn = multiplayer.role === 'player' && game.currentPlayerId === multiplayer.playerId;
        setText(elements.mpTurnHeading, game.mode === 'teamwork' ? (game.vote ? 'Room vote' : ownTurn ? 'Your turn' : `${turnName}'s turn`) : multiplayer.role !== 'player' ? 'Room standings' : 'Your stack');
        if (game.paused) {
          setText(elements.mpTurnStatus, game.pauseReason === 'all-players-idle' ? 'All players are idle. Waiting for someone to return.' : 'Everyone is disconnected. The round is paused.');
          setText(elements.mpTurnTimer, 'Paused');
        } else if (!multiplayer.connected) {
          setText(elements.mpTurnStatus, 'Connection lost. Rejoining automatically…');
          setText(elements.mpTurnTimer, '—');
        } else if (game.mode === 'teamwork') {
          setText(elements.mpTurnStatus, game.vote ? 'Vote between turns. Teammates decide; the host breaks ties.'
            : ownTurn ? 'Drop before time runs out or your turn will be skipped.' : 'Shared tower · idle players are skipped until ready.');
          setText(elements.mpTurnTimerLabel, game.vote ? 'Vote closes' : 'Turn timer');
          setText(elements.mpTurnTimer, game.vote ? `${Math.max(0, Math.ceil(game.vote.remaining || 0))}s`
            : game.awaitingAutoDrop ? `${Math.max(0, Math.ceil(game.autoDropRemaining || 0))}s` : `${Math.max(0, Math.ceil(game.turnRemaining || 0))}s`);
        } else {
          setText(elements.mpTurnTimerLabel, 'Round timer');
          const self = (game.remotePlayers || []).find(player => player.playerId === multiplayer.playerId);
          setText(elements.mpTurnStatus, multiplayer.role !== 'player' ? 'Everyone builds independently. Room votes hit every active stack.'
            : self && (self.ended || self.collapsed) ? 'Your stack is finished. You can watch the room.' : 'Build your own tower. Room votes hit every active stack.');
          setText(elements.mpTurnTimer, `${Math.max(0, Math.ceil(game.remainingSeconds || 0))}s`);
        }
        const selfTeamPlayer = game.mode === 'teamwork' ? (game.remotePlayers || []).find(player => player.id === multiplayer.playerId) : null;
        setHidden(elements.teamReady, !(selfTeamPlayer && selfTeamPlayer.idle && multiplayer.connected && game.phase === 'playing'));
        setHidden(elements.teamSkip, !(game.mode === 'teamwork' && multiplayer.role === 'host' && multiplayer.connected && !game.paused && !game.vote && game.currentPlayerId && game.phase === 'playing'));
        const hostView = multiplayer.role !== 'player';
        const activePlayer = canDropMultiplayer();
        setHidden(elements.dropKey, hostView);
        setAttr(elements.gameCanvas, 'role', hostView ? 'img' : 'button');
        setTabIndex(elements.gameCanvas, hostView ? -1 : 0);
        setAttr(elements.gameCanvas, 'aria-disabled', String(hostView || !activePlayer));
        setAttr(elements.gameCanvas, 'aria-label', hostView
          ? (game.mode === 'teamwork' ? 'Live Teamwork shared tower. Players take turns on their phones.' : 'Live Competitive scoreboard showing each player’s independent stack.')
          : game.mode === 'teamwork' && !activePlayer ? `Shared tower. Waiting for ${turnName} to take their turn.` : 'Stacking game. Press Space or tap to drop the moving block.');
        setHidden(elements.canvasHint, hostView);
        setText(elements.canvasHint, hostView ? 'Live room view · players drop on their phones'
          : game.mode === 'teamwork' && !activePlayer ? `Waiting for ${turnName}…` : 'Tap anywhere to drop');
        if (game.phase !== 'playing') {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, 'ROUND OVER');
          setText(elements.motion, 'RESULTS READY');
        } else if (!multiplayer.connected) {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, 'RECONNECTING');
          setText(elements.motion, 'WAITING FOR SERVER');
        } else if (game.paused) {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, 'ROUND PAUSED');
          setText(elements.motion, 'WAITING FOR PLAYERS');
        } else if (multiplayer.role !== 'player') {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, multiplayer.role === 'host' ? 'HOST VIEW' : 'SPECTATOR');
          setText(elements.motion, game.vote ? 'ROOM VOTE LIVE' : 'WATCH THE TOWER');
        } else if (multiplayer.dropPending) {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, 'DROPPING…');
          setText(elements.motion, 'DROP SENT');
        } else if (canDropMultiplayer()) {
          setDisabled(elements.drop, false);
          setText(elements.dropLabel, 'DROP');
          const speed = Math.round(gameSpeed());
          const id = game.activeEffect && game.activeEffect.id;
          const motion = id ? `${effectById(id).name.toUpperCase()} · ${speed} PX/S` : `${speed} PX/S`;
          setText(elements.motion, game.vote ? `VOTE LIVE · ${motion}` : motion);
        } else {
          setDisabled(elements.drop, true);
          setText(elements.dropLabel, game.mode === 'teamwork' ? 'WAIT YOUR TURN' : 'STACK FINISHED');
          setText(elements.motion, game.mode === 'teamwork' ? `NEXT · ${turnName.toUpperCase()}` : 'SPECTATING');
        }
        const displayedEffect = game.activeEffect || game.pendingEffect;
        if (displayedEffect) {
          const sabotage = effectById(displayedEffect.id);
          setAttr(elements.effectIconUse, 'href', `#sabotage-symbol-${sabotage.id}`);
          setText(elements.effectName, sabotage.name);
          setText(elements.effectCaption, sabotage.caption);
          setText(elements.effectTime, (displayedEffect === game.pendingEffect ? 'Pending · ' : '') + effectCountdownText(displayedEffect));
          setWidth(elements.effectMeter, displayedEffect.untilDrop ? (Number.isInteger(displayedEffect.dropsRemaining) ? `${displayedEffect.dropsRemaining / 3 * 100}%` : '100%') : `${Math.max(0, Math.min(100, displayedEffect.remaining / displayedEffect.duration * 100))}%`);
        } else {
          setAttr(elements.effectIconUse, 'href', '#sabotage-symbol-empty');
          setText(elements.effectName, game.lastVote ? 'Sabotage over' : 'No sabotage active');
          setText(elements.effectCaption, game.mode === 'teamwork' ? 'Sabotage is scheduled between turns. First vote at 8s, then every 10s (7s from height 25).' : 'First vote at 8s, then every 10s (7s from height 25). Results are ranked at 90s.');
          setText(elements.effectTime, 'Ready');
          setWidth(elements.effectMeter, '0%');
        }
        if (game.activeEffect && game.phase === 'playing' && !game.paused && multiplayer.connected) setText(elements.motion, stageEffectStatus(game.activeEffect));
        syncVotePanel();
        return;
      }
      if (game.soloPaused) {
        setDisabled(elements.drop, true);
        setText(elements.dropLabel, 'PAUSED');
        setText(elements.motion, 'PAUSED');
      } else if (game.phase !== 'playing') {
        setDisabled(elements.drop, true);
        setText(elements.dropLabel, game.phase === 'collapse' ? 'TOWER DOWN' : 'RUN OVER');
        setText(elements.motion, 'STACK COLLAPSED');
      } else {
        setDisabled(elements.drop, false);
        setText(elements.dropLabel, 'DROP');
        const speed = Math.round(gameSpeed());
        const id = game.activeEffect && game.activeEffect.id;
        const motion = id ? `${effectById(id).name.toUpperCase()} · ${speed} PX/S` : `${speed} PX/S`;
        setText(elements.motion, game.vote ? `VOTE LIVE · ${motion}` : motion);
      }
      if (game.activeEffect) {
        const sabotage = effectById(game.activeEffect.id);
        setAttr(elements.effectIconUse, 'href', `#sabotage-symbol-${sabotage.id}`);
        setText(elements.effectName, sabotage.name);
        setText(elements.effectCaption, sabotage.caption);
        setText(elements.effectTime, effectCountdownText(game.activeEffect));
        setWidth(elements.effectMeter, `${Math.max(0, Math.min(100, game.activeEffect.remaining / game.activeEffect.duration * 100))}%`);
      } else {
        setAttr(elements.effectIconUse, 'href', '#sabotage-symbol-empty');
        setText(elements.effectName, game.lastVote ? 'Sabotage over' : 'No sabotage active');
        setText(elements.effectCaption, game.lastVote ? 'The tower lives to wobble another day.' : 'First vote at 8s, then every 10s (7s from height 25). Keep stacking.');
        setText(elements.effectTime, 'Ready');
        setWidth(elements.effectMeter, '0%');
      }
      if (game.activeEffect && game.phase === 'playing' && !game.soloPaused) setText(elements.motion, stageEffectStatus(game.activeEffect));
      syncVotePanel();
    }

    function frame(timestamp) {
      const dt = lastFrame ? Math.min(50, Math.max(0, timestamp - lastFrame)) / 1000 : 0;
      lastFrame = timestamp;
      if (game && game.soloPaused) { /* All solo simulation clocks stay frozen. */ }
      else if (multiplayer.active && game && game.multiplayer) updateMultiplayerView(dt);
      else updateGame(dt);
      updateAmbientBed();
      updatePositionTone();
      if (game && (document.body.dataset.screen === 'game' || game.phase === 'collapse')) drawGame();
      if (resultData && document.body.dataset.screen === 'results') {
        if (!reducedMotion && resultReveal < 1) resultReveal = Math.min(1, resultReveal + dt / .5);
      }
      uiClock += dt;
      if (uiClock >= .12) { uiClock = 0; if (game) syncHud(); }
      requestAnimationFrame(frame);
    }

