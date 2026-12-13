'use strict';

function safeSend(socket, message) {
  return safeSendRaw(socket, JSON.stringify(message));
}

// The same guard, for a text that was serialised once for many recipients.
function safeSendRaw(socket, text) {
  if (!socket || typeof socket.send !== 'function' || socket.readyState === 2 || socket.readyState === 3) return false;
  try {
    socket.send(text);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { safeSend, safeSendRaw };
