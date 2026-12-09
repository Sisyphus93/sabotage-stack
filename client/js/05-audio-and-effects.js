    function heightOf(state = game) { return state ? Math.max(0, state.stack.length - 1) : 0; }
    function updateBestLabels() {
      elements.titleBest.textContent = String(sessionBest);
      elements.titleBestMobile.textContent = String(sessionBest);
      elements.bestInline.textContent = String(sessionBest);
    }
    function effectById(id) { return id ? SABOTAGE_BY_ID.get(id) || null : null; }
    function effectCountdownText(effect) {
      if (!effect) return 'Ready';
      if (game && game.devMode) return 'Sandbox preview';
      if (effect.untilDrop) return Number.isInteger(effect.dropsRemaining) ? `${effect.dropsRemaining} ${effect.dropsRemaining === 1 ? 'drop' : 'drops'} left` : 'Until landing';
      const seconds = `${Math.max(0, Math.ceil(Number(effect.remaining) || 0))}s`;
      return Number.isInteger(effect.dropsRemaining) ? `${effect.dropsRemaining} drops · ${seconds} max` : `${seconds} left`;
    }
    function compactSabotageName(sabotage) {
      return sabotage ? sabotage.short : 'Waiting';
    }
    function stageEffectStatus(effect) {
      const sabotage = effectById(effect && effect.id);
      return `${compactSabotageName(sabotage)} · ${effect && effect.untilDrop ? effectCountdownText(effect) : `${Math.max(0, Math.ceil(Number(effect && effect.remaining) || 0))}s left`}`;
    }
    function randomBetween(min, max) { return min + Math.random() * (max - min); }

    function syncSoundButton() {
      const supported = Boolean(AudioContextConstructor) && !audioUnavailable;
      elements.soundToggle.disabled = !supported;
      elements.soundToggle.setAttribute('aria-pressed', String(soundEnabled));
      if (!supported) {
        elements.soundLabel.textContent = 'Sound unavailable';
        elements.soundToggle.setAttribute('aria-label', 'Sound unavailable in this browser. Gameplay is unchanged.');
        elements.soundStatus.textContent = 'Audio is unavailable in this browser. Gameplay is unchanged.';
      } else if (soundEnabled) {
        elements.soundLabel.textContent = 'Sound on';
        elements.soundToggle.setAttribute('aria-label', 'Sound on. Activate to turn quiet synthesized music and sound effects off.');
        elements.soundStatus.textContent = 'Sound is on. Quiet synthesized music and sound effects will play.';
      } else {
        elements.soundLabel.textContent = 'Sound off';
        elements.soundToggle.setAttribute('aria-label', 'Sound off. Activate to enable quiet synthesized music and sound effects.');
        elements.soundStatus.textContent = 'Sound is off. Activate the button to enable quiet synthesized music and sound effects.';
      }
    }

    function scheduleTone(frequency, offset, duration, peak, waveform = 'sine', slideTo = 0) {
      if (!audioContext || !masterGain) return;
      const start = audioContext.currentTime + offset;
      const oscillator = audioContext.createOscillator();
      const envelope = audioContext.createGain();
      oscillator.type = waveform;
      oscillator.frequency.setValueAtTime(frequency, start);
      if (slideTo > 0) oscillator.frequency.exponentialRampToValueAtTime(slideTo, start + duration * .82);
      envelope.gain.setValueAtTime(.0001, start);
      envelope.gain.exponentialRampToValueAtTime(Math.max(.0002, peak), start + Math.min(.025, duration * .18));
      envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
      oscillator.connect(envelope);
      envelope.connect(masterGain);
      oscillator.start(start);
      oscillator.stop(start + duration + .025);
    }

    function playCue(eventName) {
      if (game && game.devMode) return;
      if (!soundEnabled || !audioContext || !AUDIO_CUES[eventName]) return;
      const note = (frequency, offset, duration = .16, peak = .16, waveform = 'sine', slideTo = 0) =>
        scheduleTone(frequency, offset, duration, peak, waveform, slideTo);
      try {
        switch (AUDIO_CUES[eventName]) {
          case 'signature':
            note(392, 0, .2, .15); note(523, .14, .22, .16); note(659, .3, .3, .18); break;
          case 'soft-thump':
            note(152, 0, .2, .24, 'triangle', 72); break;
          case 'bell-triad':
            note(523, 0, .22, .15); note(659, .105, .22, .16); note(784, .21, .3, .18); break;
          case 'ascending-call':
            note(330, 0, .14, .11); note(440, .1, .16, .13); note(554, .2, .22, .15); break;
          case 'paper-swish':
            note(740, 0, .24, .09, 'triangle', 245); note(460, .025, .18, .045, 'sine', 190); break;
          case 'low-thud':
            note(108, 0, .28, .25, 'triangle', 44); note(68, .02, .24, .12, 'sine', 38); break;
          case 'closing-motif':
            note(392, 0, .18, .12); note(523, .14, .2, .14); note(659, .28, .22, .15); note(784, .42, .34, .17); break;
          default: break;
        }
      } catch (_) {
        soundEnabled = false;
        audioUnavailable = true;
        try { if (masterGain && audioContext) masterGain.gain.setTargetAtTime(0, audioContext.currentTime, .02); } catch (_) {}
        syncSoundButton();
      }
    }

    function startAmbientBed() {
      if (!soundEnabled || !audioContext || !masterGain || ambientBed || !game || game.phase !== 'playing' || AUDIO_CUES['music.bed'] !== 'warm-chord-bed') return;
      const now = audioContext.currentTime;
      const bus = audioContext.createGain();
      const oscillators = [];
      try {
        bus.gain.setValueAtTime(0, now);
        bus.connect(masterGain);
        const chord = AMBIENT_CHORDS[0];
        const levels = [.18, .12, .08];
        for (let i = 0; i < chord.length; i += 1) {
          const oscillator = audioContext.createOscillator();
          const voiceGain = audioContext.createGain();
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(chord[i], now);
          voiceGain.gain.value = levels[i];
          oscillator.connect(voiceGain);
          voiceGain.connect(bus);
          oscillators.push(oscillator);
        }
        ambientBed = { bus, oscillators, chordIndex: 0, nextChange: now + 8 };
        for (const oscillator of oscillators) oscillator.start(now);
        bus.gain.linearRampToValueAtTime(.18, now + 2.4);
      } catch (_) {
        ambientBed = null;
        for (const oscillator of oscillators) { try { oscillator.stop(); } catch (_) {} }
        soundEnabled = false;
        audioUnavailable = true;
        syncSoundButton();
      }
    }

    function stopAmbientBed(fadeSeconds = 3) {
      if (!ambientBed || !audioContext) return;
      const bed = ambientBed;
      ambientBed = null;
      const now = audioContext.currentTime;
      const duration = Math.max(.03, Number(fadeSeconds) || 0);
      try {
        bed.bus.gain.cancelScheduledValues(now);
        bed.bus.gain.setTargetAtTime(.0001, now, Math.max(.01, duration / 5));
        for (const oscillator of bed.oscillators) oscillator.stop(now + duration + .05);
      } catch (_) {
        for (const oscillator of bed.oscillators) { try { oscillator.stop(now + .05); } catch (_) {} }
      }
    }

    function updateAmbientBed() {
      if (game && game.devMode) { if (ambientBed) stopAmbientBed(.15); return; }
      if (!ambientBed || !soundEnabled || !audioContext || !game || game.phase !== 'playing') return;
      const now = audioContext.currentTime;
      if (now < ambientBed.nextChange) return;
      ambientBed.chordIndex = (ambientBed.chordIndex + 1) % AMBIENT_CHORDS.length;
      const chord = AMBIENT_CHORDS[ambientBed.chordIndex];
      for (let i = 0; i < ambientBed.oscillators.length; i += 1) {
        ambientBed.oscillators[i].frequency.setTargetAtTime(chord[i], now, 1.25);
      }
      ambientBed.nextChange = now + 8;
    }

    function syncPositionAudioButtons() {
      document.querySelectorAll('.position-audio-toggle').forEach(button => {
        button.setAttribute('aria-pressed', String(positionAudioEnabled));
        button.textContent = `Position tone ${positionAudioEnabled ? 'on' : 'off'}`;
      });
    }
    function stopPositionTone() {
      if (!positionTone || !audioContext) return;
      const tone = positionTone; positionTone = null;
      try { tone.gain.gain.setTargetAtTime(0, audioContext.currentTime, .015); tone.oscillator.stop(audioContext.currentTime + .1); } catch (_) {}
    }
    function updatePositionTone() {
      const active = positionAudioEnabled && soundEnabled && audioContext && audioContext.state === 'running' && masterGain &&
        game && game.phase === 'playing' && !game.soloPaused && game.moving && game.stack && game.stack.length &&
        document.body.dataset.screen === 'game' && !document.hidden && !document.querySelector('dialog[open]') &&
        (!game.multiplayer || canDropMultiplayer());
      if (!active) { stopPositionTone(); return; }
      const below = game.stack[game.stack.length - 1];
      const offset = game.moving.left + game.moving.width / 2 - (below.left + below.right) / 2;
      const frequency = 440 * Math.pow(2, Math.max(-1, Math.min(1, offset / 180)));
      try {
        if (!positionTone) {
          const oscillator = audioContext.createOscillator(); const gain = audioContext.createGain();
          oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(frequency, audioContext.currentTime);
          gain.gain.setValueAtTime(0, audioContext.currentTime); oscillator.connect(gain); gain.connect(masterGain);
          oscillator.start(); gain.gain.setTargetAtTime(.08, audioContext.currentTime, .03);
          positionTone = { oscillator, gain };
        } else positionTone.oscillator.frequency.setTargetAtTime(frequency, audioContext.currentTime, .035);
      } catch (_) { stopPositionTone(); }
    }
    document.querySelectorAll('.position-audio-toggle').forEach(button => button.addEventListener('click', () => {
      positionAudioEnabled = !positionAudioEnabled;
      try { if (window.localStorage) window.localStorage.setItem(POSITION_AUDIO_KEY, positionAudioEnabled ? 'on' : 'off'); } catch (_) {}
      syncPositionAudioButtons();
      if (!positionAudioEnabled) stopPositionTone();
    }));
    syncPositionAudioButtons();
    function saveSoundPreference() {
      try { if (window.localStorage) window.localStorage.setItem(SOUND_STORAGE_KEY, soundEnabled ? 'on' : 'off'); } catch (_) {}
    }
    async function unlockSound() {
      if (!soundEnabled || audioUnavailable || !AudioContextConstructor || audioStarting || (audioContext && audioContext.state === 'running')) return;
      audioStarting = true;
      try {
        if (!audioContext) {
          audioContext = new AudioContextConstructor();
          masterGain = audioContext.createGain();
          masterGain.gain.value = 0;
          masterGain.connect(audioContext.destination);
        }
        await audioContext.resume();
        if (!soundEnabled) return;
        masterGain.gain.cancelScheduledValues(audioContext.currentTime);
        masterGain.gain.setTargetAtTime(.32, audioContext.currentTime, .035);
        if (game && game.phase === 'playing') { playCue('run.start'); startAmbientBed(); }
      } catch (_) {
        audioUnavailable = true;
        syncSoundButton();
      } finally { audioStarting = false; }
    }
    function toggleSound() {
      if (audioUnavailable || !AudioContextConstructor) { syncSoundButton(); return; }
      soundEnabled = !soundEnabled;
      saveSoundPreference();
      if (!soundEnabled) {
        stopAmbientBed(.08);
        stopPositionTone();
        try { if (audioContext && masterGain) masterGain.gain.setTargetAtTime(0, audioContext.currentTime, .025); }
        catch (_) { audioUnavailable = true; }
      } else if (audioContext && audioContext.state === 'running') {
        try { masterGain.gain.setTargetAtTime(.32, audioContext.currentTime, .035); startAmbientBed(); } catch (_) { audioUnavailable = true; }
      } else unlockSound();
      syncSoundButton();
    }
    // Restoring a preference never creates or resumes an AudioContext on load.
    // A subsequent player gesture unlocks audio; the toggle handles its own gesture.
    function unlockSoundOnGesture(event) {
      if (elements.soundToggle.contains(event.target)) return;
      unlockSound();
    }
    document.addEventListener('click', unlockSoundOnGesture, true);
    document.addEventListener('keydown', unlockSoundOnGesture, true);

    // Serialize game announcements so simultaneous turn, vote and effect changes are not overwritten.
    const announcementQueue = [];
    let announcementTimer = null;
    function resetGameAnnouncements() {
      announcementQueue.length = 0;
      if (announcementTimer !== null) clearTimeout(announcementTimer);
      announcementTimer = null;
      elements.gameAnnouncement.textContent = '';
    }
    function announceGame(text, expiresIn = 0) {
      if (!text) return;
      // Bound the backlog without displacing vote or turn updates for a burst of perfects.
      if (announcementQueue.length >= 20) {
        const perfect = announcementQueue.findIndex(item => item.text.startsWith('Perfect drop.'));
        if (perfect >= 0) announcementQueue.splice(perfect, 1);
        else if (text.startsWith('Perfect drop.')) return;
        else announcementQueue.shift();
      }
      announcementQueue.push({ text, expiresAt: expiresIn ? Date.now() + expiresIn : 0 });
      if (announcementTimer !== null) return;
      function next() {
        while (announcementQueue.length && announcementQueue[0].expiresAt && announcementQueue[0].expiresAt <= Date.now()) announcementQueue.shift();
        if (!announcementQueue.length) { announcementTimer = null; return; }
        const message = announcementQueue.shift().text;
        // Separate clearing from writing so consecutive identical messages are announced again.
        elements.gameAnnouncement.textContent = '';
        announcementTimer = setTimeout(() => {
          elements.gameAnnouncement.textContent = message;
          announcementTimer = setTimeout(next, Math.max(1200, Math.min(6000, message.length * 45)));
        }, 50);
      }
      next();
    }
    function announceVoteOptions(options) {
      const names = (options || []).map(id => effectById(id)).filter(Boolean).map(item => item.name);
      if (names.length) announceGame(`Vote open. Options: ${names.join(', ')}.`);
    }
    function announceVoteWinner(id) {
      const sabotage = effectById(id);
      if (!sabotage) return;
      const teamwork = Boolean(game && game.multiplayer && game.mode === 'teamwork');
      announceGame(`Vote winner: ${sabotage.name}. ${Core.sabotageRules(id, { untilDrop: teamwork })}`);
    }
    function announceEffectEnd(id) {
      const sabotage = effectById(id);
      if (sabotage) announceGame(`${sabotage.name} ended.`);
    }

