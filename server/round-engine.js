'use strict';

const Core = require('../shared/game-core');
const { captureValue, captureHistory } = require('./publication-history');

const WORLD_WIDTH = 360;
// A drop lands where the player saw the block, provided that is within this much travel of the server's own position
// (covers network round-trip). Beyond it, the server's position wins. This keeps the landing independent of network
// latency and of where inside the 100 ms tick the message happened to arrive, without letting a client choose any x.
const LAG_COMPENSATION_SECONDS = 0.25;
const MAX_TURN_SECONDS = 10;
const AUTO_DROP_GRACE_MS = 2_000;
const FIRST_VOTE_AT = 8;
const VOTE_CYCLE_SECONDS = 10;
const VOTE_SECONDS = 5;
const EFFECT_SECONDS = Core.EFFECT_SECONDS;
const ROUND_SECONDS = 90;
const COMPETITIVE_DISCONNECT_GRACE_MS = 10_000;
// A Teamwork Effect stays with the player it targeted through a brief disconnect (F-009), but a player who never
// returns must not hold the whole stage hostage. After this grace the Effect moves to a player who can land it.
const TEAM_DISCONNECT_GRACE_MS = 30_000;
// Votes queue while an Effect is live. The queue is bounded so a stuck round can never grow it without limit.
const MAX_TEAM_SABOTAGE_QUEUE = 9;
const SABOTAGE_IDS = Core.SABOTAGE_IDS;
const TEAM_GLOBAL_EFFECTS = new Set(Core.TEAM_GLOBAL_IDS);
// Per-ballot bounds for future authenticated chat adapters.
const MAX_CHAT_VOTER_ID_LENGTH = 128;
const MAX_CHAT_VOTERS = 1000;
const MAX_CHAT_VOTES_PER_VOTER = 20;
const ROOM_GLOBAL_EFFECTS = new Set();

function clone(value) { return JSON.parse(JSON.stringify(value)); }

class RoundEngine {
  constructor({ mode, players, now = Date.now, random = Math.random, motionPrefersReduced = false, isHostConnected = () => true, onEvent = () => {}, onChange = () => {} }) {
    if (!['teamwork', 'competitive'].includes(mode)) throw new TypeError('Unknown round mode.');
    this.mode = mode;
    this.players = players;
    this.now = now;
    this.random = random;
    this.motionPrefersReduced = Boolean(motionPrefersReduced);
    this.isHostConnected = isHostConnected;
    this.onEvent = onEvent;
    this.onChange = onChange;
    this.manualVoteSequence = 0;
    this.dropRequestResults = new Map();
    this.legacyDropRequestSequence = 0;
    this.game = null;
  }

  start(roundNumber = 1) {
    const now = this.now();
    for (const player of this.players) {
      // A non-connected roster member starts un-ended (Competitive additionally schedules the grace deadline below),
      // so the room view and the game view never disagree; a reconnect or that grace decides when the seat ends.
      player.ended = false;
      player.teamIdle = false;
      player.disconnectDeadline = null;
      player.blocksPlaced = 0;
      player.perfects = 0;
      player.sabotageCount = 0;
      player.lastPositionSeq = -1;
    }
    this.dropRequestResults.clear();
    this.publishedResults = null;
    this.game = {
      mode: this.mode, phase: 'playing', roundNumber, startedAt: now, lastTickAt: now,
      elapsed: 0, nextVoteAt: FIRST_VOTE_AT, vote: null, lastVote: null, lastSabotageWinner: null,
      lastSabotage: null, sabotageSequence: 0, voteCancellationSequence: 0,
      activeEffects: [], pendingSabotage: null, teamSabotageQueue: [], paused: false, pausedAt: null, pauseReason: null,
      team: this.mode === 'teamwork' ? {
        stack: [Core.makeBase()], fallen: [], perfects: 0, score: 0,
        turnOrder: this.players.map(player => player.id), turnIndex: -1,
        currentPlayerId: null, turnId: 0, turnActive: false, turnExpiresAt: null,
        awaitingAutoDrop: false, autoDropDeadlineAt: null, moving: null,
        nextSpawnFromLeft: true, collapseLevel: null,
        drunkClock: 0, drunkHold: 0.625, drunkMode: 'stumble', drunkFrom: 1, drunkTarget: 0.35, drunkMultiplier: 1
      } : null,
      competitors: this.mode === 'competitive' ? this.players.map(player => ({
        playerId: player.id,
        stack: [{ ...Core.makeBase(), color: player.color, placer: player.name }],
        fallen: [], perfects: 0, sabotageCount: 0, collapsed: false, disconnected: !player.connected,
        ended: false, disconnectDeadline: player.connected ? null : now + COMPETITIVE_DISCONNECT_GRACE_MS,
        collapseLevel: null, moving: Core.spawnMover([{ ...Core.makeBase(), color: player.color }], { fromLeft: true, color: player.color }),
        nextSpawnFromLeft: false, lastPositionSeq: -1,
        drunkClock: 0, drunkHold: 0.625, drunkMode: 'stumble', drunkFrom: 1, drunkTarget: 0.35, drunkMultiplier: 1
      })) : null,
      endsAt: this.mode === 'competitive' ? now + ROUND_SECONDS * 1000 : null,
      results: null
    };
    if (this.mode === 'teamwork') this.startTeamTurn(now, false);
    this.changed('round.started');
    return this.snapshot();
  }

  makeMover(stack, fromLeft, color, playerId = null, now = this.now()) {
    return Core.spawnMover(stack, { fromLeft, color, effects: this.moverEffects(playerId, now), reduced: this.motionReductionEnabled() });
  }

  connectedPlayer(id) { return this.players.find(player => player.id === id && player.connected && !player.ended) || null; }
  player(id) { return this.players.find(player => player.id === id) || null; }
  expireCompetitiveDisconnect(competitor) {
    if (!competitor || competitor.ended || competitor.disconnectDeadline == null) return false;
    competitor.disconnectDeadline = null;
    competitor.disconnected = true;
    competitor.ended = true;
    const player = this.player(competitor.playerId);
    if (player) player.ended = true;
    return true;
  }
  competitiveRoundFinished() {
    return this.game.competitors.every(competitor => competitor.ended || competitor.collapsed);
  }
  teamMover() { return this.game && this.game.team ? this.game.team.moving : null; }
  effectFor(id, playerId = null, now = this.now()) {
    return this.game ? Core.effectFor(this.game.activeEffects, id, playerId, now) : null;
  }
  hasEffect(id, playerId = null, now = this.now()) { return Boolean(this.effectFor(id, playerId, now)); }
  effectElapsed(effect, now = this.now()) { return Core.effectElapsed(effect, now); }
  effectPolicy() { return Core.EFFECT_POLICIES[this.mode]; }
  motionReductionEnabled() {
    return this.motionPrefersReduced || this.players.some(player => player.connected && player.reducedMotion);
  }

  motionSnapshot(actor) {
    return {
      drunkClock: Number(actor.drunkClock) || 0, drunkHold: Number(actor.drunkHold) || 0.625,
      drunkMode: actor.drunkMode === 'lurch' ? 'lurch' : 'stumble',
      drunkFrom: Number(actor.drunkFrom) || 1, drunkTarget: Number(actor.drunkTarget) || 1,
      drunkMultiplier: Number(actor.drunkMultiplier) || 1
    };
  }

  moverEffects(playerId, now) {
    return Object.fromEntries(SABOTAGE_IDS.map(id => {
      const effect = this.effectFor(id, playerId, now);
      return [id, effect ? { elapsed: this.effectElapsed(effect, now) } : null];
    }));
  }

  movementSpeed(stack, actor, playerId, now) {
    return Core.moverBehaviorSpeed(actor, Math.max(0, stack.length - 1), this.moverEffects(playerId, now), this.motionReductionEnabled(), Core.MOVER_POLICIES.authoritative);
  }

  effectiveSpeedAt(stack, actor, playerId, now) {
    const below = Array.isArray(stack) ? stack[stack.length - 1] : null;
    return Core.landingSpeed(actor, below, Math.max(0, stack.length - 1), this.moverEffects(playerId, now), this.motionReductionEnabled(), Core.MOVER_POLICIES.authoritative);
  }

  advanceOneMover(actor, stack, playerId, dt, now) {
    if (!actor || !actor.moving || !Array.isArray(stack) || !stack.length || dt <= 0) return false;
    return Core.stepMoverBehavior(actor, stack[stack.length - 1], Math.max(0, stack.length - 1), {
      dt, effects: this.moverEffects(playerId, now), reduced: this.motionReductionEnabled(),
      random: this.random, policy: Core.MOVER_POLICIES.authoritative
    });
  }

  positionTolerance(stack, actor, playerId, now) {
    const speed = this.effectiveSpeedAt(stack, actor, playerId, now);
    return Math.max(18, speed * 0.35 + 12);
  }

  startTeamTurn(now = this.now(), reuseMoving = false) {
    const game = this.game;
    if (!game || game.phase !== 'playing' || game.vote) return false;
    const team = game.team;
    const count = team.turnOrder.length;
    let nextIndex = null;
    for (let offset = 1; offset <= count; offset += 1) {
      const index = (team.turnIndex + offset + count) % count;
      const candidate = this.connectedPlayer(team.turnOrder[index]);
      if (candidate && !candidate.teamIdle) { nextIndex = index; break; }
    }
    if (nextIndex == null) {
      this.pauseIfNoAvailable(now);
      return false;
    }
    const player = this.player(team.turnOrder[nextIndex]);
    team.turnIndex = nextIndex;
    team.currentPlayerId = player.id;
    team.turnId += 1;
    team.turnActive = true;
    team.turnExpiresAt = now + MAX_TURN_SECONDS * 1000;
    team.awaitingAutoDrop = false;
    team.autoDropDeadlineAt = null;

    if (game.pendingSabotage) {
      this.queueTeamSabotage(game.pendingSabotage);
      game.pendingSabotage = null;
    }
    // Do not replace a sabotage that has not consumed all its landings. Votes queue
    // until the stage is free, then target the player starting that turn.
    if (!game.activeEffects.length && game.teamSabotageQueue.length) {
      const id = game.teamSabotageQueue.shift();
      this.addEffect(id, TEAM_GLOBAL_EFFECTS.has(id) ? null : player.id, now);
      player.sabotageCount += 1;
    }
    if (!reuseMoving || !team.moving) {
      const fromLeft = team.nextSpawnFromLeft;
      team.nextSpawnFromLeft = !fromLeft;
      team.moving = this.makeMover(team.stack, fromLeft, player.color, player.id, now);
    }
    team.moving.portalWrap = this.hasEffect('portal', player.id, now);
    if (this.hasEffect('double', player.id, now)) team.moving.decoy = Core.createShellDecoy(team.moving);
    else delete team.moving.decoy;
    this.onEvent('turn.started', { playerId: player.id, turnId: team.turnId, deadline: team.turnExpiresAt });
    this.changed('game.state');
    return true;
  }

  // The next player who can actually take a turn (not the one who left, idle, or disconnected). A player already on
  // turn comes first: they are the next landing, so an Effect handed to them still changes what happens.
  nextActivePlayer(excludeId) {
    const team = this.game && this.game.team;
    if (!team) return null;
    const available = player => player && player.id !== excludeId && player.connected && !player.ended && !player.teamIdle;
    const onTurn = team.turnActive ? this.player(team.currentPlayerId) : null;
    if (available(onTurn)) return onTurn.id;
    const order = team.turnOrder;
    const start = Math.max(-1, order.indexOf(excludeId));
    for (let offset = 1; offset <= order.length; offset += 1) {
      const candidate = this.player(order[(start + offset) % order.length]);
      if (available(candidate)) return candidate.id;
    }
    return null;
  }

  queueTeamSabotage(id, { front = false } = {}) {
    if (!this.game || !this.game.team || typeof id !== 'string' || !id) return;
    const queue = this.game.teamSabotageQueue;
    if (front) queue.unshift(id); else queue.push(id);
    if (queue.length > MAX_TEAM_SABOTAGE_QUEUE) queue.length = MAX_TEAM_SABOTAGE_QUEUE;
  }

  // A player who can no longer land must not keep an until-drop Effect (and with it the whole vote queue) alive.
  // Hand the Effect to the next active player, or put it back at the front of the queue when there is nobody to land.
  releasePlayerEffects(playerId, now = this.now()) {
    const game = this.game;
    if (!game || this.mode !== 'teamwork' || game.phase !== 'playing') return false;
    const released = game.activeEffects.filter(effect => effect.targetPlayerId === playerId);
    if (!released.length) return false;
    game.activeEffects = game.activeEffects.filter(effect => effect.targetPlayerId !== playerId);
    const replacement = this.nextActivePlayer(playerId);
    for (const effect of released) {
      if (replacement) {
        const applied = this.addEffect(effect.id, replacement, now);
        if (applied && Number.isInteger(effect.dropsRemaining)) applied.dropsRemaining = effect.dropsRemaining;
      } else {
        this.queueTeamSabotage(effect.id, { front: true });
      }
    }
    this.changed('game.state');
    return true;
  }

  addEffect(id, targetPlayerId, now = this.now()) {
    // One Effect at a time per target (per stage in Teamwork). The client renders and predicts exactly one Effect;
    // stacking them made a queued sabotage (for example Spotlight) mechanically active but invisible.
    const { effects, effect } = Core.activateEffect(this.game.activeEffects, id, { targetPlayerId, now, random: this.random, policy: this.effectPolicy() });
    if (!effect) return null;
    this.game.activeEffects = effects;
    // The shared Teamwork Mover only wraps through a portal when the portal targets the player holding it.
    const actors = this.mode === 'teamwork'
      ? (id !== 'portal' || this.game.team.currentPlayerId === targetPlayerId ? [this.game.team] : [])
      : this.game.competitors.filter(item => item.playerId === targetPlayerId);
    for (const actor of actors) {
      const below = Array.isArray(actor.stack) ? actor.stack[actor.stack.length - 1] : null;
      Core.beginMoverBehavior(actor, below, id, { random: this.random, policy: Core.MOVER_POLICIES.authoritative });
    }
    this.onEvent('sabotage.active', {
      id, targetPlayerId,
      ...(effect.untilDrop ? { untilDrop: true } : { expiresAt: effect.expiresAt }),
      ...(Number.isInteger(effect.dropsRemaining) ? { dropsRemaining: effect.dropsRemaining } : {})
    });
    return effect;
  }

  openVote(now = this.now()) {
    const game = this.game;
    if (!game || game.phase !== 'playing' || game.vote) return false;
    if (this.mode === 'competitive' && !this.isHostConnected()) {
      game.nextVoteAt = game.elapsed + Core.voteIntervalForHeight(this.currentHeight());
      this.onEvent('vote.skipped', { reason: 'host-disconnected' });
      this.changed('game.state');
      return false;
    }
    game.vote = {
      options: Core.pickOptions(this.votePool(), this.random, game.lastSabotageWinner, this.motionReductionEnabled()),
      votes: new Map(), chatVoteUpdates: new Map(), ...(this.mode === 'teamwork' ? { hostTiebreak: null } : {}),
      openedAt: game.elapsed, closesAt: now + VOTE_SECONDS * 1000,
      duration: VOTE_SECONDS
    };
    game.nextVoteAt = game.elapsed + Core.voteIntervalForHeight(this.currentHeight());
    this.onEvent('vote.open', { options: game.vote.options.slice(), closesAt: game.vote.closesAt });
    this.changed('game.state');
    return true;
  }

  hostDisconnected() {
    const game = this.game;
    if (!game || game.phase !== 'playing' || !game.vote) return;
    if (this.mode === 'competitive') {
      game.vote = null;
      game.voteCancellationSequence += 1;
      this.onEvent('vote.cancelled', { reason: 'host-disconnected' });
      this.changed('game.state');
    } else if (game.vote.hostTiebreak) {
      game.vote.hostTiebreak = null;
      this.changed('game.state');
    }
  }

  votePool() {
    const reduced = this.motionReductionEnabled();
    const height = this.currentHeight();
    return SABOTAGE_IDS.filter(id => Core.sabotageAvailableAtHeight(id, height) && !(reduced && Core.REDUCED_MOTION_EXCLUDED_IDS.includes(id)));
  }

  currentHeight() {
    if (!this.game) return 0;
    if (this.mode === 'teamwork') return Math.max(0, this.game.team.stack.length - 1);
    return Math.max(0, ...this.game.competitors.map(item => item.stack.length - 1));
  }

  castManualVote(option) {
    const game = this.game;
    if (!game || !game.vote) return { ok: false, code: 'VOTE_CLOSED' };
    const event = { voterId: this.mode === 'competitive' ? 'competitive-host' : `manual-${++this.manualVoteSequence}`, option };
    const next = Core.recordVote(game.vote.votes, event, game.vote.options);
    if (next === game.vote.votes) return { ok: false, code: 'INVALID_OPTION' };
    game.vote.votes = next;
    this.onEvent('vote.updated', { counts: Core.countVotes(game.vote.votes, game.vote.options), totalVotes: game.vote.votes.size });
    this.changed('game.state');
    return { ok: true };
  }

  castTeamworkPlayerVote(playerId, option) {
    const game = this.game;
    if (this.mode !== 'teamwork') return { ok: false, code: 'PLAYER_VOTING_DISABLED' };
    if (!game || !game.vote) return { ok: false, code: 'VOTE_CLOSED' };
    if (!this.connectedPlayer(playerId)) return { ok: false, code: 'PLAYER_INACTIVE' };
    if (game.team.turnActive && game.team.currentPlayerId === playerId) return { ok: false, code: 'PLAYER_ON_TURN' };
    const voterId = `teamwork-player:${playerId}`;
    const next = Core.recordVote(game.vote.votes, { voterId, option }, game.vote.options);
    if (next === game.vote.votes) return { ok: false, code: 'INVALID_OPTION' };
    game.vote.votes = next;
    const counts = Core.countVotes(game.vote.votes, game.vote.options);
    this.onEvent('vote.updated', { counts, totalVotes: game.vote.votes.size });
    this.changed('game.state');
    return { ok: true };
  }

  castHostTiebreak(option) {
    const game = this.game;
    if (this.mode !== 'teamwork') return { ok: false, code: 'HOST_TIEBREAK_DISABLED' };
    if (!game || !game.vote) return { ok: false, code: 'VOTE_CLOSED' };
    if (typeof option !== 'string' || !game.vote.options.includes(option)) return { ok: false, code: 'INVALID_OPTION' };
    const selected = option;
    game.vote.hostTiebreak = selected;
    this.onEvent('vote.updated', {
      counts: Core.countVotes(game.vote.votes, game.vote.options),
      totalVotes: game.vote.votes.size,
      hostTiebreak: selected
    });
    this.changed('game.state');
    return { ok: true };
  }

  receiveChatVote(event) {
    const game = this.game;
    if (!game || !game.vote) return { ok: false, code: 'VOTE_CLOSED' };
    // The adapter must supply an authenticated platform identity; this seam does not authenticate it.
    // Legacy callers without a platform remain isolated under their own namespace.
    if (!event || typeof event.voterId !== 'string') return { ok: false, code: 'INVALID_VOTER' };
    const voter = event.voterId.trim();
    const platform = event.platform == null ? 'legacy' : typeof event.platform === 'string' ? event.platform.trim().toLowerCase() : '';
    if (!voter || voter.length > MAX_CHAT_VOTER_ID_LENGTH || !/^[a-z0-9_-]{1,32}$/.test(platform)) return { ok: false, code: 'INVALID_VOTER' };
    if (typeof event.option !== 'string' || !game.vote.options.includes(event.option)) return { ok: false, code: 'INVALID_OPTION' };
    const voterId = `chat:${platform}:${voter}`;
    const updates = game.vote.chatVoteUpdates;
    if (!updates.has(voterId) && updates.size >= MAX_CHAT_VOTERS) return { ok: false, code: 'CHAT_VOTER_LIMIT' };
    if ((updates.get(voterId) || 0) >= MAX_CHAT_VOTES_PER_VOTER) return { ok: false, code: 'CHAT_VOTE_LIMIT' };
    const next = Core.recordVote(game.vote.votes, { voterId, option: event.option }, game.vote.options);
    updates.set(voterId, (updates.get(voterId) || 0) + 1);
    game.vote.votes = next;
    this.onEvent('vote.updated', { counts: Core.countVotes(game.vote.votes, game.vote.options), totalVotes: game.vote.votes.size });
    this.changed('game.state');
    return { ok: true };
  }

  resolveVote(now = this.now()) {
    const game = this.game;
    if (!game || !game.vote) return false;
    const vote = game.vote;
    let outcome = null;
    if (this.mode === 'teamwork' && vote.hostTiebreak) {
      const counts = Core.countVotes(vote.votes, vote.options);
      const maximum = Math.max(0, ...Object.values(counts));
      const tied = vote.options.filter(option => counts[option] === maximum);
      if (tied.length > 1 && tied.includes(vote.hostTiebreak)) {
        outcome = { winner: vote.hostTiebreak, counts, totalVotes: vote.votes.size, tiebreak: 'host' };
      }
    }
    if (!outcome) outcome = Core.chooseWinner(vote.votes, vote.options, this.random);
    game.lastVote = outcome;
    game.vote = null;
    const winner = outcome && outcome.winner ? outcome.winner : null;
    if (winner) game.lastSabotageWinner = winner;
    game.pendingSabotage = winner;
    if (this.mode === 'teamwork') {
      this.startTeamTurn(now, false);
    } else {
      this.applyCompetitiveSabotage(now);
    }
    this.onEvent('vote.resolved', { winner, outcome });
    this.changed('game.state');
    return true;
  }

  applyCompetitiveSabotage(now = this.now()) {
    const game = this.game;
    const id = game.pendingSabotage;
    if (!id) return;
    const active = game.competitors.filter(item => !item.ended && this.connectedPlayer(item.playerId));
    const targets = active;
    if (ROOM_GLOBAL_EFFECTS.has(id) && targets.length) this.addEffect(id, null, now);
    for (const target of targets) {
      if (!ROOM_GLOBAL_EFFECTS.has(id)) this.addEffect(id, target.playerId, now);
      target.sabotageCount += 1;
      const player = this.player(target.playerId);
      if (player) player.sabotageCount = target.sabotageCount;
    }
    game.lastSabotage = targets.length ? {
      id, sequence: ++game.sabotageSequence,
      targetPlayerIds: targets.map(target => target.playerId)
    } : null;
    game.pendingSabotage = null;
    this.changed('game.state');
  }

  validX(moving, x) {
    const value = Number(x);
    if (!moving || !Number.isFinite(value)) return null;
    if (moving.portalWrap) return value < 0 || value >= WORLD_WIDTH ? null : value;
    const max = WORLD_WIDTH - moving.width;
    if (value < 0 || value > max) return null;
    return value;
  }

  validateReportedX(moving, stack, actor, playerId, reportedX, now, outOfSyncCode) {
    const x = this.validX(moving, reportedX);
    if (x == null) return { ok: false, code: 'POSITION_OUT_OF_BOUNDS', authoritativeX: moving ? moving.left : null };
    const rawDifference = Math.abs(x - moving.left);
    const difference = moving.portalWrap ? Math.min(rawDifference, WORLD_WIDTH - rawDifference) : rawDifference;
    if (difference > this.positionTolerance(stack, actor, playerId, now)) {
      return { ok: false, code: outOfSyncCode, authoritativeX: moving.left };
    }
    return { ok: true, x, authoritativeX: moving.left };
  }

  // Lag compensation: honour the reported position when it is within a quarter-second of travel.
  landingLeft(actor, reportedX, speed) {
    const moving = actor.moving;
    const serverLeft = moving.left;
    const rawDistance = Math.abs(reportedX - serverLeft);
    const distance = moving.portalWrap ? Math.min(rawDistance, WORLD_WIDTH - rawDistance) : rawDistance;
    return distance <= speed * LAG_COMPENSATION_SECONDS + 2 ? reportedX : serverLeft;
  }

  resolveDrop(actor, stack, player, reportedX, now) {
    const speed = this.effectiveSpeedAt(stack, actor, player.id, now);
    return Core.resolveLanding(stack[stack.length - 1], actor.moving, {
      left: this.landingLeft(actor, reportedX, speed), speed, effects: this.moverEffects(player.id, now),
      level: stack.length, color: player.color, placer: player.name
    });
  }

  position(playerId, message) {
    const game = this.game;
    if (!game || game.phase !== 'playing') return { ok: false, code: 'ROUND_NOT_LIVE' };
    const seq = Number(message.sequence);
    if (!Number.isInteger(seq) || seq < 0) return { ok: false, code: 'INVALID_SEQUENCE' };
    const player = this.connectedPlayer(playerId);
    if (!player) return { ok: false, code: 'PLAYER_INACTIVE' };
    const now = this.now();
    if (this.mode === 'teamwork') {
      const team = game.team;
      if (!team.turnActive || team.currentPlayerId !== playerId || Number(message.turnId) !== team.turnId) return { ok: false, code: 'NOT_YOUR_TURN' };
      if (seq <= player.lastPositionSeq) return { ok: false, code: 'STALE_POSITION' };
      const checked = this.validateReportedX(team.moving, team.stack, team, playerId, message.x, now, 'POSITION_OUT_OF_SYNC');
      if (!checked.ok) return checked;
      player.lastPositionSeq = seq;
      return { ok: true, authoritativeX: checked.authoritativeX };
    }
    const competitor = game.competitors.find(item => item.playerId === playerId);
    if (!competitor || competitor.ended || competitor.collapsed) return { ok: false, code: 'PLAYER_INACTIVE' };
    if (seq <= competitor.lastPositionSeq) return { ok: false, code: 'STALE_POSITION' };
    const checked = this.validateReportedX(competitor.moving, competitor.stack, competitor, playerId, message.x, now, 'POSITION_OUT_OF_SYNC');
    if (!checked.ok) return checked;
    competitor.lastPositionSeq = seq;
    return { ok: true, authoritativeX: checked.authoritativeX };
  }

  drop(playerId, message = {}) {
    const game = this.game;
    if (!game || game.phase !== 'playing') return { ok: false, code: 'ROUND_NOT_LIVE', requestId: message.requestId || null };
    const supplied = typeof message.requestId === 'string' ? message.requestId.trim() : '';
    const requestId = supplied || `legacy-${++this.legacyDropRequestSequence}`;
    if (requestId.length > 96) return { ok: false, code: 'INVALID_REQUEST_ID', requestId: null };
    const key = `${playerId}:${requestId}`;
    if (this.dropRequestResults.has(key)) return { ...this.dropRequestResults.get(key), duplicate: true };
    const now = this.now();
    const action = { ...message, requestId };
    const result = this.mode === 'teamwork' ? this.teamDrop(playerId, action, now) : this.competitiveDrop(playerId, action, now);
    result.requestId = requestId;
    this.dropRequestResults.set(key, { ...result });
    while (this.dropRequestResults.size > 512) this.dropRequestResults.delete(this.dropRequestResults.keys().next().value);
    return result;
  }

  teamDrop(playerId, message, now) {
    const game = this.game;
    const team = game.team;
    if (!team.turnActive || team.currentPlayerId !== playerId || Number(message.turnId) !== team.turnId) return { ok: false, code: 'NOT_YOUR_TURN' };
    const player = this.connectedPlayer(playerId);
    if (!player) return { ok: false, code: 'PLAYER_INACTIVE' };
    if (message.auto) return { ok: false, code: 'AUTO_DROP_NOT_REQUESTED' };
    if (now >= team.turnExpiresAt || game.paused) return { ok: false, code: 'TURN_EXPIRED' };
    const checked = this.validateReportedX(team.moving, team.stack, team, playerId, message.x, now, 'DROP_POSITION_OUT_OF_SYNC');
    if (!checked.ok) return { ...checked, requestId: message.requestId };
    if (message.sequence != null && Number(message.sequence) < player.lastPositionSeq) return { ok: false, code: 'STALE_POSITION', requestId: message.requestId, authoritativeX: team.moving.left };
    const { left, outcome } = this.resolveDrop(team, team.stack, player, checked.x, now);
    this.consumeDropEffects(playerId, now);
    if (outcome.status === 'miss') {
      team.fallen.push(...outcome.fallen.map(piece => ({ ...piece })));
      team.collapseLevel = team.stack.length - 1;
      this.finishTeamRound(now);
      return { ok: true, collapsed: true, authoritativeX: left, turnId: team.turnId };
    }
    team.stack.push(outcome.placed);
    team.fallen.push(...outcome.fallen.map(piece => ({ ...piece })));
    player.blocksPlaced += 1;
    if (outcome.perfect) { team.perfects += 1; player.perfects += 1; }
    team.score = Math.max(0, team.stack.length - 1) + team.perfects;
    team.turnActive = false;
    team.turnExpiresAt = null;
    team.awaitingAutoDrop = false;
    team.autoDropDeadlineAt = null;
    team.turnIndex = team.turnOrder.indexOf(playerId);
    team.currentPlayerId = null;
    team.moving = null;
    this.onEvent(outcome.perfect ? 'block.perfect' : 'block.land', { playerId, height: team.stack.length - 1, score: team.score });
    if (game.elapsed >= game.nextVoteAt) this.openVote(now);
    else this.startTeamTurn(now, false);
    this.changed('game.state');
    return { ok: true, outcome: clone(outcome), score: team.score, authoritativeX: left, turnId: team.turnId };
  }

  competitiveDrop(playerId, message, now) {
    const game = this.game;
    const player = this.connectedPlayer(playerId);
    const competitor = game.competitors.find(item => item.playerId === playerId);
    if (!player || !competitor || competitor.ended || competitor.collapsed) return { ok: false, code: 'PLAYER_INACTIVE' };
    const checked = this.validateReportedX(competitor.moving, competitor.stack, competitor, playerId, message.x, now, 'DROP_POSITION_OUT_OF_SYNC');
    if (!checked.ok) return { ...checked, requestId: message.requestId };
    if (message.sequence != null && Number(message.sequence) < competitor.lastPositionSeq) return { ok: false, code: 'STALE_POSITION', requestId: message.requestId, authoritativeX: competitor.moving.left };
    const { left, outcome } = this.resolveDrop(competitor, competitor.stack, player, checked.x, now);
    this.consumeDropEffects(playerId, now);
    if (outcome.status === 'miss') {
      competitor.fallen.push(...outcome.fallen.map(piece => ({ ...piece })));
      competitor.collapsed = true;
      competitor.ended = true;
      competitor.collapseLevel = competitor.stack.length - 1;
    } else {
      competitor.stack.push(outcome.placed);
      competitor.fallen.push(...outcome.fallen.map(piece => ({ ...piece })));
      player.blocksPlaced += 1;
      competitor.perfects += outcome.perfect ? 1 : 0;
      player.perfects = competitor.perfects;
      competitor.moving = this.nextCompetitorMover(competitor, player, now);
      this.onEvent(outcome.perfect ? 'block.perfect' : 'block.land', { playerId, height: competitor.stack.length - 1 });
    }
    if (this.competitiveRoundFinished()) this.finishCompetitiveRound(now);
    else this.changed('game.state');
    return { ok: true, outcome: clone(outcome), authoritativeX: left, collapsed: Boolean(competitor.collapsed) };
  }

  nextCompetitorMover(competitor, player, now = this.now()) {
    const fromLeft = competitor.nextSpawnFromLeft;
    competitor.nextSpawnFromLeft = !fromLeft;
    return this.makeMover(competitor.stack, fromLeft, player.color, player.id, now);
  }

  consumeDropEffects(playerId, now = this.now()) {
    if (!this.game) return [];
    const { effects, ended } = Core.landEffects(this.game.activeEffects, playerId, now, this.effectPolicy());
    this.game.activeEffects = effects;
    return ended;
  }

  finishTeamRound(now) {
    const team = this.game.team;
    this.game.phase = 'results';
    this.game.vote = null;
    this.game.activeEffects = [];
    team.turnActive = false;
    team.awaitingAutoDrop = false;
    team.currentPlayerId = null;
    team.moving = null;
    team.score = Math.max(0, team.stack.length - 1) + team.perfects;
    this.game.results = {
      mode: 'teamwork', teamName: 'Team', score: team.score, height: Math.max(0, team.stack.length - 1),
      perfects: team.perfects, blocks: clone(team.stack), fallen: clone(team.fallen),
      collapseLevel: team.collapseLevel, players: this.players.map(player => ({
        id: player.id, name: player.name, color: player.color, blocks: player.blocksPlaced || 0,
        perfects: player.perfects || 0
      }))
    };
    this.onEvent('round.results', { result: clone(this.game.results), endedAt: now });
    this.changed('game.state');
  }

  finishCompetitiveRound(now) {
    const game = this.game;
    if (game.phase !== 'playing') return;
    game.phase = 'results';
    game.vote = null;
    game.activeEffects = [];
    const sorted = game.competitors.slice().sort((a, b) => (b.stack.length - a.stack.length) || this.players.findIndex(p => p.id === a.playerId) - this.players.findIndex(p => p.id === b.playerId));
    const maxHeight = Math.max(0, ...sorted.map(item => item.stack.length - 1));
    game.results = {
      mode: 'competitive', remainingSeconds: 0,
      winnerIds: sorted.filter(item => item.stack.length - 1 === maxHeight).map(item => item.playerId),
      players: sorted.map(item => {
        const player = this.player(item.playerId);
        return {
          id: item.playerId, name: player ? player.name : 'Player', color: player ? player.color : '#2A2520',
          height: item.stack.length - 1, perfects: item.perfects, sabotageCount: item.sabotageCount,
          collapsed: item.collapsed, disconnected: item.disconnected, collapseLevel: item.collapseLevel,
          blocks: clone(item.stack), fallen: clone(item.fallen)
        };
      })
    };
    this.onEvent('round.results', { result: clone(game.results), endedAt: now });
    this.changed('game.state');
  }

  advanceMovers(fromTime, toTime) {
    const game = this.game;
    if (!game || toTime <= fromTime) return false;
    const active = [];
    if (this.mode === 'teamwork') {
      const team = game.team;
      if (team.turnActive && team.currentPlayerId && team.moving) {
        active.push({ actor: team, stack: team.stack, playerId: team.currentPlayerId, moving: team.moving });
      }
    } else {
      for (const competitor of game.competitors) {
        if (competitor.ended || competitor.collapsed || !competitor.moving || !this.connectedPlayer(competitor.playerId)) continue;
        active.push({ actor: competitor, stack: competitor.stack, playerId: competitor.playerId, moving: competitor.moving });
      }
    }
    if (!active.length) return false;
    let cursor = fromTime;
    while (cursor < toTime) {
      const stepMs = Math.min(50, toTime - cursor);
      cursor += stepMs;
      const dt = stepMs / 1000;
      for (const item of active) this.advanceOneMover(item.actor, item.stack, item.playerId, dt, cursor);
    }
    // One tick event carries every active Mover: a complete snapshot, not a delta.
    // The room serializes and broadcasts it once for all seats.
    const movers = [];
    for (const item of active) {
      const moving = item.actor.moving;
      if (!moving) continue;
      movers.push({
        playerId: item.playerId, x: moving.left, width: moving.width, direction: moving.direction,
        ...(moving.decoy ? { decoy: { left: moving.decoy.left, width: moving.decoy.width, direction: moving.decoy.direction } } : {}),
        motion: this.motionSnapshot(item.actor)
      });
    }
    if (movers.length) {
      this.onEvent('positions', {
        roundNumber: game.roundNumber,
        ...(this.mode === 'teamwork' ? { turnId: game.team.turnId } : {}),
        movers
      });
    }
    return true;
  }

  tick(now = this.now()) {
    const game = this.game;
    if (!game || game.phase !== 'playing' || game.paused) return false;
    const previousTickAt = game.lastTickAt;
    const delta = Math.max(0, now - previousTickAt);
    if (delta <= 0) return false;
    game.elapsed += delta / 1000;
    game.lastTickAt = now;
    const moved = this.advanceMovers(previousTickAt, now);
    const expiry = Core.expireEffects(game.activeEffects, now);
    game.activeEffects = expiry.effects;
    let changed = expiry.ended.length > 0;

    if (this.mode === 'competitive') {
      for (const competitor of game.competitors) {
        if (competitor.disconnectDeadline != null && now >= competitor.disconnectDeadline) {
          changed = this.expireCompetitiveDisconnect(competitor) || changed;
        }
      }
      if (this.competitiveRoundFinished()) {
        this.finishCompetitiveRound(now);
        return true;
      }
      if (now >= game.endsAt) {
        this.finishCompetitiveRound(now);
        return true;
      }
      if (game.vote) {
        if (now >= game.vote.closesAt) this.resolveVote(now);
        else if (changed) this.changed('game.state');
        return true;
      }
      if (game.elapsed >= game.nextVoteAt) {
        this.openVote(now);
        return true;
      }
      if (changed) this.changed('game.state');
      return changed || moved;
    }

    const team = game.team;
    // A disconnected owner stops holding an until-drop Effect once the grace expires.
    for (const player of this.players) {
      if (player.disconnectDeadline != null && now >= player.disconnectDeadline) {
        player.disconnectDeadline = null;
        changed = this.releasePlayerEffects(player.id, now) || changed;
      }
    }
    if (game.vote) {
      if (now >= game.vote.closesAt) this.resolveVote(now);
      else if (changed) this.changed('game.state');
      return true;
    }
    if (team.turnActive) {
      if (now >= team.turnExpiresAt) {
        const player = this.player(team.currentPlayerId);
        if (player) player.teamIdle = true;
        this.forfeitTeamTurn(now, 'timeout');
        return true;
      }
      if (changed) this.changed('game.state');
      return changed || moved;
    }
    if (game.elapsed >= game.nextVoteAt) this.openVote(now);
    else this.startTeamTurn(now, Boolean(team.moving));
    return true;
  }

  forfeitTeamTurn(now = this.now(), reason = 'forfeit') {
    const team = this.game.team;
    const playerId = team.currentPlayerId;
    if (!team.turnActive || !playerId) return false;
    // A forfeited turn has no landing, so its drop-based sabotage remains pending for the next affected block.
    team.turnActive = false;
    team.awaitingAutoDrop = false;
    team.turnExpiresAt = null;
    team.autoDropDeadlineAt = null;
    team.turnIndex = team.turnOrder.indexOf(playerId);
    team.currentPlayerId = null;
    this.onEvent('turn.forfeited', { playerId, turnId: team.turnId, reason });
    if (this.pauseIfNoAvailable(now)) return true;
    if (this.game.elapsed >= this.game.nextVoteAt) this.openVote(now);
    else this.startTeamTurn(now, true);
    this.changed('game.state');
  }

  // room.leave is permanent: unlike a disconnect it has no reconnect path, so the Effect is freed immediately.
  playerLeft(playerId, now = this.now()) {
    const player = this.player(playerId);
    if (player) player.disconnectDeadline = null;
    const game = this.game;
    if (this.mode !== 'teamwork' || !game || game.phase !== 'playing') {
      this.playerDisconnected(playerId, now);
      return;
    }
    const wasOnTurn = game.team.turnActive && game.team.currentPlayerId === playerId;
    this.releasePlayerEffects(playerId, now);
    if (wasOnTurn) this.forfeitTeamTurn(now, 'left');
    else if (!this.pauseIfNoAvailable(now)) this.changed('game.state');
  }

  playerDisconnected(playerId, now = this.now()) {
    const game = this.game;
    if (!game || game.phase !== 'playing') return;
    if (this.mode === 'teamwork') {
      const absent = this.player(playerId);
      if (absent) absent.disconnectDeadline = now + TEAM_DISCONNECT_GRACE_MS;
      if (!this.players.some(player => player.connected && !player.ended)) {
        if (!game.paused) game.pausedAt = now;
        game.paused = true;
        game.pauseReason = 'all-players-disconnected';
        this.onEvent('round.paused', { reason: game.pauseReason });
        this.changed('game.state');
        return;
      }
      if (game.team.turnActive && game.team.currentPlayerId === playerId) this.forfeitTeamTurn(now);
      else if (!this.pauseIfNoAvailable(now)) this.changed('game.state');
      return;
    }
    const competitor = game.competitors.find(item => item.playerId === playerId);
    if (competitor && !competitor.ended && !competitor.collapsed && competitor.disconnectDeadline == null) {
      competitor.disconnected = true;
      competitor.disconnectDeadline = now + COMPETITIVE_DISCONNECT_GRACE_MS;
      this.changed('game.state');
    }
  }

  playerReconnected(playerId, now = this.now()) {
    const game = this.game;
    if (!game || game.phase !== 'playing') return;
    const returning = this.player(playerId);
    if (returning) returning.disconnectDeadline = null;
    if (this.mode === 'teamwork' && game.paused && this.players.some(player => player.connected && !player.ended && !player.teamIdle)) {
      const shift = Math.max(0, now - game.pausedAt);
      const team = game.team;
      if (team.turnExpiresAt != null) team.turnExpiresAt += shift;
      if (team.autoDropDeadlineAt != null) team.autoDropDeadlineAt += shift;
      if (game.vote) game.vote.closesAt += shift;
      game.activeEffects = Core.shiftEffects(game.activeEffects, shift).effects;
      game.paused = false;
      game.pausedAt = null;
      game.pauseReason = null;
      game.lastTickAt = now;
      if (team.turnActive && !this.connectedPlayer(team.currentPlayerId)) this.forfeitTeamTurn(now);
      else if (!team.turnActive && !game.vote) this.startTeamTurn(now, Boolean(team.moving));
      this.onEvent('round.resumed', {});
      this.changed('game.state');
      return;
    }
    if (this.mode === 'competitive') {
      const competitor = game.competitors.find(item => item.playerId === playerId);
      if (competitor && !competitor.ended && competitor.disconnectDeadline != null) {
        if (now >= competitor.disconnectDeadline) {
          this.expireCompetitiveDisconnect(competitor);
          if (this.competitiveRoundFinished()) this.finishCompetitiveRound(now);
          else this.changed('game.state');
          return;
        }
        competitor.disconnectDeadline = null;
        competitor.disconnected = false;
      }
    }
    this.changed('game.state');
  }

  pauseIfNoAvailable(now = this.now()) {
    if (this.mode !== 'teamwork' || this.players.some(player => player.connected && !player.ended && !player.teamIdle)) return false;
    if (!this.game.paused) {
      this.game.paused = true;
      this.game.pausedAt = now;
      this.game.pauseReason = this.players.some(player => player.connected && !player.ended) ? 'all-players-idle' : 'all-players-disconnected';
      this.onEvent('round.paused', { reason: this.game.pauseReason });
      this.changed('game.state');
    }
    return true;
  }

  teamReady(playerId, now = this.now()) {
    const game = this.game;
    const player = this.connectedPlayer(playerId);
    if (this.mode !== 'teamwork' || !game || game.phase !== 'playing' || !player) return { ok: false, code: 'PLAYER_INACTIVE' };
    if (!player.teamIdle) return { ok: false, code: 'ALREADY_READY' };
    player.teamIdle = false;
    if (game.paused) this.playerReconnected(playerId, now);
    else this.changed('game.state');
    return { ok: true };
  }

  hostSkipTeamTurn(turnId, now = this.now()) {
    const game = this.game;
    if (this.mode !== 'teamwork' || !game || game.phase !== 'playing' || game.paused || game.vote || !game.team.turnActive || Number(turnId) !== game.team.turnId)
      return { ok: false, code: 'TURN_NOT_ACTIVE' };
    this.forfeitTeamTurn(now, 'host-skip');
    return { ok: true };
  }

  snapshot(now = this.now(), { publication = false } = {}) {
    const game = this.game;
    if (!game) return null;
    const history = publication ? captureHistory : clone;
    // Results are completed once (including RoomManager's bestTeamScore) before
    // their first publication. Later metadata changes must not re-copy towers.
    if (publication && game.results && this.publishedResults?.source !== game.results) {
      this.publishedResults = { source: game.results, value: captureValue(game.results) };
    }
    const vote = game.vote ? {
      options: game.vote.options.slice(),
      counts: Core.countVotes(game.vote.votes, game.vote.options),
      totalVotes: game.vote.votes.size,
      ...(this.mode === 'teamwork' ? { hostTiebreak: game.vote.hostTiebreak || null } : { hostChoice: game.vote.votes.get('competitive-host') || null }),
      remaining: Math.max(0, Math.ceil((game.vote.closesAt - now) / 1000)),
      duration: game.vote.duration
    } : null;
    const common = {
      mode: game.mode, phase: game.phase, roundNumber: game.roundNumber,
      elapsed: game.elapsed, paused: game.paused, pauseReason: game.pauseReason, voteCancellationSequence: game.voteCancellationSequence, vote, lastVote: game.lastVote ? clone(game.lastVote) : null,
      lastSabotage: game.lastSabotage ? clone(game.lastSabotage) : null,
      nextVoteIn: Math.max(0, game.nextVoteAt - game.elapsed),
      activeEffects: Core.effectsToWire(game.activeEffects, now),
      results: game.results ? (publication ? this.publishedResults.value : clone(game.results)) : null
    };
    if (this.mode === 'teamwork') {
      const team = game.team;
      const active = this.player(team.currentPlayerId);
      common.team = {
        stack: history(team.stack), fallen: history(team.fallen), perfects: team.perfects, score: team.score,
        turnOrder: team.turnOrder.slice(), turnIndex: team.turnIndex, currentPlayerId: team.currentPlayerId,
        currentPlayerName: active ? active.name : null, currentPlayerColor: active ? active.color : null,
        turnId: team.turnId, turnActive: team.turnActive,
        turnRemaining: team.turnExpiresAt == null ? 0 : Math.max(0, (team.turnExpiresAt - now) / 1000),
        awaitingAutoDrop: team.awaitingAutoDrop,
        autoDropRemaining: team.autoDropDeadlineAt == null ? 0 : Math.max(0, (team.autoDropDeadlineAt - now) / 1000),
        moving: team.moving ? clone(team.moving) : null, motion: this.motionSnapshot(team), collapseLevel: team.collapseLevel
      };
    } else {
      common.remainingSeconds = Math.max(0, (game.endsAt - now) / 1000);
      common.players = game.competitors.map(item => {
        const player = this.player(item.playerId);
        return {
          playerId: item.playerId, name: player ? player.name : 'Player', color: player ? player.color : '#2A2520',
          connected: Boolean(player && player.connected), ended: item.ended, disconnected: item.disconnected,
          collapsed: item.collapsed, height: item.stack.length - 1, perfects: item.perfects,
          sabotageCount: item.sabotageCount, blocks: history(item.stack), fallen: history(item.fallen),
          moving: item.moving ? clone(item.moving) : null, motion: this.motionSnapshot(item), lastPositionSeq: item.lastPositionSeq,
          collapseLevel: item.collapseLevel
        };
      });
    }
    common.players ||= this.players.map(player => ({
      id: player.id, name: player.name, color: player.color, connected: player.connected, idle: Boolean(player.teamIdle), ended: Boolean(player.ended),
      lastPositionSeq: Number.isInteger(player.lastPositionSeq) ? player.lastPositionSeq : -1,
      blocksPlaced: player.blocksPlaced || 0, perfects: player.perfects || 0, sabotageCount: player.sabotageCount || 0
    }));
    return common;
  }

  changed(type = 'game.state') {
    if (typeof this.onChange === 'function') this.onChange(type, this.game);
  }
}

module.exports = {
  RoundEngine, SABOTAGE_IDS, TEAM_GLOBAL_EFFECTS, ROOM_GLOBAL_EFFECTS,
  FIRST_VOTE_AT, VOTE_CYCLE_SECONDS, VOTE_SECONDS, EFFECT_SECONDS, ROUND_SECONDS,
  MAX_TURN_SECONDS, AUTO_DROP_GRACE_MS, COMPETITIVE_DISCONNECT_GRACE_MS,
  TEAM_DISCONNECT_GRACE_MS, MAX_TEAM_SABOTAGE_QUEUE
};
