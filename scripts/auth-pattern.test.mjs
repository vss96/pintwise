import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../functions/_lib/auth.js';

const env = pattern => ({
  AUTH_SECRET: 'test-secret',
  ADMIN_PIN: '159632',
  ADMIN_PATTERN: pattern,
});

test('admin pattern accepts revisiting dots without consecutive repeats', () => {
  assert.equal(getConfig(env('1-5-9-5-1')).adminPattern, '15951');
  assert.equal(getConfig(env('1596')).adminPattern, '1596');
});

test('admin pattern rejects 0, fewer than 4 steps, and adjacent repeats', () => {
  assert.equal(getConfig(env('0-1-2-3')).adminPattern, '');
  assert.equal(getConfig(env('159')).adminPattern, '');
  assert.equal(getConfig(env('1159')).adminPattern, '');
  assert.equal(getConfig(env('1-1-5-9')).adminPattern, '');
});
