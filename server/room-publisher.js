'use strict';

const Replication = require('../shared/room-replication');
const { sharedHistoryPrefixLength } = require('./publication-history');
const { safeSendRaw } = require('./socket-send');

// One serialisation, however many seats. A socket awaiting its admission baseline
// is only withheld from publication packets; events still reach it.
function sendRoomWide(room, message, suppressedSockets) {
  const text = JSON.stringify(message);
  const send = socket => {
    if (suppressedSockets && suppressedSockets.has(socket)) return;
    safeSendRaw(socket, text);
  };
  send(room.host.socket);
  for (const player of room.players) if (player.connected) send(player.socket);
  for (const spectator of room.spectators) if (spectator.connected) send(spectator.socket);
}

// Room publication is one protocol, not one rule per handler: this module owns the
// revision, the published baseline, admission suppression, and the single
// serialisation Room-wide messages share. Per-Room state is keyed by the Room
// object, so a closed Room's publication state is collected with it.
class RoomPublisher {
  #publications = new WeakMap();

  constructor(project) {
    if (typeof project !== 'function') throw new TypeError('A Room projection callback is required.');
    this.project = project;
  }

  #publicationOf(room) {
    let publication = this.#publications.get(room);
    if (!publication) {
      publication = { revision: 0, baseline: null, pendingBaselineSockets: new Set() };
      this.#publications.set(room, publication);
    }
    return publication;
  }

  #publishIfUnchanged(room, publication, revision) {
    if (publication.revision === revision) this.publish(room);
  }

  baseline(room) {
    const publication = this.#publications.get(room);
    return publication ? publication.baseline : null;
  }

  publish(room) {
    const publication = this.#publicationOf(room);
    const revision = publication.revision + 1;
    const state = this.project(room, revision);
    const message = publication.baseline
      ? Replication.createDelta(publication.baseline, state, { historyPrefixLength: sharedHistoryPrefixLength })
      : { type: 'room.state', state };
    publication.revision = revision;
    publication.baseline = state;
    sendRoomWide(room, message, publication.pendingBaselineSockets);
    return state;
  }

  change(room, mutate) {
    const publication = this.#publicationOf(room);
    const revision = publication.revision;
    const result = mutate();
    this.#publishIfUnchanged(room, publication, revision);
    return result;
  }

  admit(room, socket, packet, update = () => {}) {
    const publication = this.#publicationOf(room);
    publication.pendingBaselineSockets.add(socket);
    const revision = publication.revision;
    try {
      update();
      this.#publishIfUnchanged(room, publication, revision);
      safeSendRaw(socket, JSON.stringify({ ...packet, state: publication.baseline }));
      return publication.baseline;
    } finally {
      publication.pendingBaselineSockets.delete(socket);
    }
  }

  sync(room, socket, fallback) {
    const state = this.baseline(room) || fallback();
    safeSendRaw(socket, JSON.stringify({ type: 'room.state', state }));
    return state;
  }

  broadcast(room, message) {
    sendRoomWide(room, message, null);
  }
}

module.exports = { RoomPublisher };
