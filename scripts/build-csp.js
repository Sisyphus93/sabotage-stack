'use strict';
// Committed alongside the client so production needs no build step.
const fs = require('node:fs');
const path = require('node:path');
const { inlineMetadata } = require('../server/content-security-policy');
const ROOT = path.join(__dirname, '..');

function output(root = ROOT) {
  return JSON.stringify(inlineMetadata(fs.readFileSync(path.join(root, 'sabotage-stack.html'), 'utf8')), null, 2) + '\n';
}
function check(root = ROOT) {
  const file = path.join(root, 'public', 'csp-hashes.json');
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8') === output(root);
}
function build(root = ROOT) {
  const file = path.join(root, 'public', 'csp-hashes.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, output(root));
}
if (require.main === module) {
  if (process.argv.includes('--check')) {
    if (!check()) { console.error('public/csp-hashes.json is stale: run npm run build'); process.exitCode = 1; }
    else console.log('public/csp-hashes.json is up to date');
  } else build();
}
module.exports = { build, check };
