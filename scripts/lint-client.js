#!/usr/bin/env node
'use strict';
// Lints the assembled client/js/ IIFE so cross-file no-undef and no-unused-vars
// are checked in the exact scope the browser executes, with errors mapped back
// to the originating client/js/*.js file and line number.
const fs = require('node:fs');
const path = require('node:path');
const { ESLint } = require('eslint');

const ROOT = path.join(__dirname, '..');
const JS_DIR = path.join(ROOT, 'client', 'js');

async function lintClient() {
  const files = fs.readdirSync(JS_DIR).filter(name => name.endsWith('.js')).sort((a, b) => a.localeCompare(b));
  const chunks = [];
  const lineMap = [];
  let offset = 0;

  for (const file of files) {
    let content = fs.readFileSync(path.join(JS_DIR, file), 'utf8');
    if (content.length && !content.endsWith('\n')) content += '\n';
    const lineCount = content.split('\n').length - 1;
    lineMap.push({ file, start: offset + 1, end: offset + lineCount });
    offset += lineCount;
    chunks.push(content);
  }

  const assembled = `(() => {\n'use strict';\n${chunks.join('')}\n})();\n`;
  const config = require(path.join(ROOT, 'eslint.config.js'));
  const clientConfig = config.find(entry => Array.isArray(entry.files) && entry.files.includes('client/js/**/*.js'));
  const globals = clientConfig && clientConfig.languageOptions && clientConfig.languageOptions.globals ? clientConfig.languageOptions.globals : {};
  const baseRules = clientConfig && clientConfig.rules ? { ...clientConfig.rules } : {};
  baseRules['no-undef'] = 'error';
  baseRules['no-unused-vars'] = ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }];

  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{
      languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals },
      rules: baseRules
    }]
  });

  const results = await eslint.lintText(assembled, { filePath: path.join(ROOT, 'client', 'assembled-client.js') });
  const messages = results[0] ? results[0].messages : [];
  if (!messages.length) return 0;

  for (const message of messages) {
    const actualLine = message.line - 2;
    const entry = lineMap.find(item => actualLine >= item.start && actualLine <= item.end);
    const location = entry ? `client/js/${entry.file}:${actualLine - entry.start + 1}:${message.column}` : `assembled:${message.line}:${message.column}`;
    console.error(`${location}  ${message.severity === 2 ? 'error' : 'warning'}  ${message.message}  ${message.ruleId || ''}`);
  }
  return messages.filter(message => message.severity === 2).length;
}

lintClient().then(errors => {
  process.exitCode = errors > 0 ? 1 : 0;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
