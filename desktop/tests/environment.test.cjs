'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readEnvNumber, setEnvLine } = require('../electron/environment.cjs');

test('reads configured values without changing the saved text', () => {
  const text = 'PORT=8790\nEXCHANGE=gate\n';

  assert.equal(readEnvNumber(text, 'PORT'), 8790);
  assert.equal(readEnvNumber(text, 'MISSING'), 0);
});

test('writes one setting while preserving unrelated values', () => {
  const text = setEnvLine('PORT=8787\nEXCHANGE=gate\n', 'PORT', '8788');
  const appended = setEnvLine('EXCHANGE=gate\n', 'PORT', '8788');

  assert.equal(text, 'PORT=8788\nEXCHANGE=gate\n');
  assert.equal(appended, 'EXCHANGE=gate\nPORT=8788\n');
});
