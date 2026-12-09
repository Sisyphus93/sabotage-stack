'use strict';

const NODE_GLOBALS = {
  Buffer: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  exports: 'writable',
  fetch: 'readonly',
  global: 'readonly',
  globalThis: 'readonly',
  module: 'writable',
  process: 'readonly',
  queueMicrotask: 'readonly',
  require: 'readonly',
  setImmediate: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  AbortController: 'readonly',
  WebSocket: 'readonly',
  performance: 'readonly'
};

const BROWSER_GLOBALS = {
  AbortController: 'readonly',
  AudioContext: 'readonly',
  Blob: 'readonly',
  CSS: 'readonly',
  CustomEvent: 'readonly',
  DOMException: 'readonly',
  Document: 'readonly',
  Element: 'readonly',
  Event: 'readonly',
  EventTarget: 'readonly',
  FileReader: 'readonly',
  HTMLCanvasElement: 'readonly',
  HTMLElement: 'readonly',
  HTMLSelectElement: 'readonly',
  Image: 'readonly',
  KeyboardEvent: 'readonly',
  Map: 'readonly',
  MutationObserver: 'readonly',
  Node: 'readonly',
  PerformanceObserver: 'readonly',
  PointerEvent: 'readonly',
  ResizeObserver: 'readonly',
  Set: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  WebGL2RenderingContext: 'readonly',
  WebGLRenderingContext: 'readonly',
  WebSocket: 'readonly',
  cancelAnimationFrame: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  crypto: 'readonly',
  devicePixelRatio: 'readonly',
  document: 'readonly',
  fetch: 'readonly',
  getComputedStyle: 'readonly',
  globalThis: 'readonly',
  history: 'readonly',
  localStorage: 'readonly',
  location: 'readonly',
  matchMedia: 'readonly',
  navigator: 'readonly',
  performance: 'readonly',
  queueMicrotask: 'readonly',
  requestAnimationFrame: 'readonly',
  self: 'readonly',
  sessionStorage: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
  window: 'readonly'
};

const BASE_RULES = {
  'eqeqeq': ['error', 'always', { null: 'ignore' }],
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
  'no-unused-vars': ['error', {
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrorsIgnorePattern: '^_'
  }]
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'public/**',
      'test/fixtures/**',
      'fonts/**'
    ]
  },
  {
    files: ['server.js', 'server/**/*.js', 'scripts/**/*.js', 'eslint.config.js', 'playwright.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: NODE_GLOBALS
    },
    rules: BASE_RULES
  },
  {
    files: ['shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...NODE_GLOBALS,
        window: 'readonly'
      }
    },
    rules: BASE_RULES
  },
  {
    files: ['client3d/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: BROWSER_GLOBALS
    },
    rules: BASE_RULES
  },
  {
    files: ['client/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: BROWSER_GLOBALS
    },
    rules: {
      ...BASE_RULES,
      // client/js/*.js fragments share a single IIFE scope when assembled;
      // scripts/lint-client.js checks no-undef and no-unused-vars on the assembled IIFE.
      'no-undef': 'off',
      'no-unused-vars': 'off'
    }
  },
  {
    files: ['test/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      globals: {
        ...NODE_GLOBALS,
        ...BROWSER_GLOBALS
      }
    },
    rules: {
      ...BASE_RULES,
      'no-unused-expressions': 'off'
    }
  }
];
