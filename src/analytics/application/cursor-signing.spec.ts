import { describe, expect, it } from 'vitest';
import {
  resolveCursorKeyRing,
  signCursorToken,
  verifyCursorToken,
} from './cursor-signing.js';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const KEY_C = 'c'.repeat(64);

describe('Shared cursor signing key ring & rotation', () => {
  it('signs and verifies identically across independent instances sharing a configured key', () => {
    const ring1 = resolveCursorKeyRing({ NODE_ENV: 'production', ANALYTICS_CURSOR_SIGNING_KEY: KEY_A });
    const ring2 = resolveCursorKeyRing({ NODE_ENV: 'production', ANALYTICS_CURSOR_SIGNING_KEY: KEY_A });

    const token = signCursorToken('binding-1', 'obs-01', ring1);
    expect(verifyCursorToken(token, 'binding-1', 'obs-01', ring2)).toBe(true);
    expect(verifyCursorToken(token, 'binding-2', 'obs-01', ring2)).toBe(false);
    expect(verifyCursorToken(token, 'binding-1', 'obs-02', ring2)).toBe(false);
  });

  it('verifies tokens signed by previous keys during rotation while signing new tokens with primary', () => {
    const oldRing = resolveCursorKeyRing({ NODE_ENV: 'production', ANALYTICS_CURSOR_SIGNING_KEY: KEY_A });
    const rotatedRing = resolveCursorKeyRing({
      NODE_ENV: 'production',
      ANALYTICS_CURSOR_SIGNING_KEY: KEY_B,
      ANALYTICS_CURSOR_SIGNING_KEY_PREVIOUS: `${KEY_A},${KEY_C}`,
    });

    const oldToken = signCursorToken('binding-r', 'obs-10', oldRing);
    const newToken = signCursorToken('binding-r', 'obs-10', rotatedRing);

    expect(verifyCursorToken(oldToken, 'binding-r', 'obs-10', rotatedRing)).toBe(true);
    expect(verifyCursorToken(newToken, 'binding-r', 'obs-10', rotatedRing)).toBe(true);
    expect(verifyCursorToken(newToken, 'binding-r', 'obs-10', oldRing)).toBe(false);
  });

  it('fails closed in production and staging when no key is configured', () => {
    expect(() => resolveCursorKeyRing({ NODE_ENV: 'production' })).toThrow('required');
    expect(() => resolveCursorKeyRing({ NODE_ENV: 'staging' })).toThrow('required');
  });

  it('rejects malformed keys, conflicting env vars, and invalid tokens', () => {
    expect(() => resolveCursorKeyRing({ NODE_ENV: 'test', ANALYTICS_CURSOR_SIGNING_KEY: 'short' })).toThrow('64-character');
    expect(() => resolveCursorKeyRing({
      NODE_ENV: 'test',
      ANALYTICS_CURSOR_SIGNING_KEY: KEY_A,
      ANALYTICS_CURSOR_SIGNING_KEY_FILE: 'some-file',
    })).toThrow('at most one');
    expect(() => resolveCursorKeyRing({
      NODE_ENV: 'test',
      ANALYTICS_CURSOR_SIGNING_KEY: KEY_A,
      ANALYTICS_CURSOR_SIGNING_KEY_PREVIOUS: 'bad',
    })).toThrow('64-character');

    const devRing = resolveCursorKeyRing({ NODE_ENV: 'test' });
    expect(verifyCursorToken('not-a-valid-token', 'b', 'obs-01', devRing)).toBe(false);
  });
});
