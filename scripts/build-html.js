#!/usr/bin/env node
'use strict';
// Assembles the committed single-file client (sabotage-stack.html) from modular sources under client/
// and shared/. Keeping the assembled HTML committed preserves zero-build offline play while allowing
// CSS and inline JS to be authored, reviewed, and linted as separate files.
//
//   node scripts/build-html.js            # assemble sabotage-stack.html
//   node scripts/build-html.js --check    # exit 1 if sabotage-stack.html differs from client/ sources
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FONT_BLOCK = /\/\* FONT-FACES:START \*\/[\s\S]*?\/\* FONT-FACES:END \*\//;

function readDirSorted(dir, ext) {
  return fs.readdirSync(dir)
    .filter(name => name.endsWith(ext))
    .sort((a, b) => a.localeCompare(b))
    .map(name => ({ name, content: fs.readFileSync(path.join(dir, name), 'utf8').replace(/\n$/, '') }));
}

function render(root = ROOT) {
  const htmlPath = path.join(root, 'sabotage-stack.html');
  const clientDir = path.join(root, 'client');
  let html = fs.readFileSync(path.join(clientDir, 'template.html'), 'utf8');

  // Preserve the current @font-face block if sabotage-stack.html already exists; scripts/fonts.js owns it.
  if (fs.existsSync(htmlPath)) {
    const existingFonts = fs.readFileSync(htmlPath, 'utf8').match(FONT_BLOCK);
    if (existingFonts) html = html.replace(FONT_BLOCK, () => existingFonts[0]);
  }

  const css = readDirSorted(path.join(clientDir, 'styles'), '.css').map(file => file.content).join('\n');
  const jsFiles = readDirSorted(path.join(clientDir, 'js'), '.js');
  const headJs = jsFiles.filter(file => file.name.startsWith('01-')).map(file => file.content).join('\n');
  const catalogueJs = jsFiles.filter(file => file.name.startsWith('02-')).map(file => file.content).join('\n');
  const bodyJs = jsFiles.filter(file => !file.name.startsWith('01-') && !file.name.startsWith('02-')).map(file => file.content).join('\n');

  html = html
    .replace('/* CLIENT_CSS */', () => css)
    .replace('/* CLIENT_JS:head */', () => headJs)
    .replace('/* CLIENT_JS:catalogue */', () => catalogueJs)
    .replace('/* CLIENT_JS:body */', () => bodyJs);

  const core = fs.readFileSync(path.join(root, 'shared', 'game-core.js'), 'utf8');
  const replication = fs.readFileSync(path.join(root, 'shared', 'room-replication.js'), 'utf8');
  html = html
    .replace('    /* SHARED_CORE_START */\n    /* SHARED_CORE_END */', () => `    /* SHARED_CORE_START */\n${core}    /* SHARED_CORE_END */`)
    .replace('    /* SHARED_REPLICATION_START */\n    /* SHARED_REPLICATION_END */', () => `    /* SHARED_REPLICATION_START */\n${replication}    /* SHARED_REPLICATION_END */`);

  return html;
}

function build(root = ROOT) {
  const htmlPath = path.join(root, 'sabotage-stack.html');
  const next = render(root);
  if (!fs.existsSync(htmlPath) || fs.readFileSync(htmlPath, 'utf8') !== next) {
    fs.writeFileSync(htmlPath, next);
  }
  return next;
}

function check(root = ROOT) {
  const htmlPath = path.join(root, 'sabotage-stack.html');
  return fs.existsSync(htmlPath) && fs.readFileSync(htmlPath, 'utf8') === render(root);
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    if (check()) {
      console.log('sabotage-stack.html is up to date with client/ sources');
      process.exit(0);
    }
    console.error('sabotage-stack.html is out of date with client/ sources. Run: npm run build');
    process.exit(1);
  }
  build();
  console.log('Assembled sabotage-stack.html from client/ sources');
}

module.exports = { build, check, render };
