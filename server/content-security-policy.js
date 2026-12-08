'use strict';
const { createHash } = require('node:crypto');

// Hash the browser's inline text, including whitespace (HTML normalizes line endings).
function inlineHashes(html) {
  const hashes = { scripts: [], styles: [] };
  for (const match of html.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    if (match[1].toLowerCase() === 'script' && /\bsrc\s*=|\btype\s*=\s*["']application\/json["']/i.test(match[2])) continue;
    const hash = createHash('sha256').update(match[3].replace(/\r\n?/g, '\n')).digest('base64');
    hashes[match[1].toLowerCase() === 'script' ? 'scripts' : 'styles'].push(`'sha256-${hash}'`);
  }
  return hashes;
}

function documentHash(html) { return createHash('sha256').update(html).digest('hex'); }
function inlineMetadata(html) { return { documentHash: documentHash(html), ...inlineHashes(html) }; }

// A Host header is a bare host[:port]. Validate before handing the value to the URL parser, because `new URL`
// silently accepts values a Host header can never contain: it treats "a@b" as userinfo, drops "/path" and accepts
// semicolons inside the hostname. Whitespace, slashes, userinfo and semicolons are all rejected here. A DNS label is
// 1-63 letters, digits or hyphens and may not start or end with one; an optional trailing dot is the absolute-name
// form. IPv4 literals fit the label shape, and the URL parser validates bracketed IPv6.
const BARE_HOST = /^(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*\.?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

// Canonicalize a bare host[:port] the way a browser compares authorities: lowercase the hostname and elide the
// scheme's default port. `protocol` only decides which port is the default; any non-default port is preserved.
// Returns null for anything that is not a bare host or names port 0, which is not an HTTP endpoint.
function canonicalAuthority(value, protocol = 'http:') {
  if (typeof value !== 'string' || !BARE_HOST.test(value)) return null;
  try {
    const url = new URL(`${protocol}//${value}`);
    if (!url.hostname || url.username || url.password || url.port === '0') return null;
    return url.host;
  } catch (_) { return null; }
}

function contentSecurityPolicy(hashes, host) {
  // Explicit same-host WebSocket sources also cover browsers that do not match ws: against 'self'.
  // Permit both schemes for direct HTTP and TLS-terminating proxies, never arbitrary hosts. The authority is
  // canonicalized, so Host: Example.com and Host: example.com:80 still name this host instead of dropping the sockets.
  const authority = canonicalAuthority(host);
  const sockets = authority ? ` ws://${authority} wss://${authority}` : '';
  return ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'",
    `script-src 'self' ${hashes.scripts.join(' ')}`, `style-src 'self' ${hashes.styles.join(' ')}`,
    "font-src 'self'", "img-src 'self' data:", `connect-src 'self'${sockets}`].join('; ');
}

module.exports = { inlineHashes, inlineMetadata, documentHash, canonicalAuthority, contentSecurityPolicy };
