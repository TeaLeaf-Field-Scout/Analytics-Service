import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface CursorKeyRing {
  readonly primary: Buffer;
  readonly previous: readonly Buffer[];
}

const HEX_KEY_64 = /^[a-f0-9]{64}$/i;

function parseHexKey(raw: string, label: string): Buffer {
  const trimmed = raw.trim();
  if (!HEX_KEY_64.test(trimmed)) {
    throw new Error(`${label} must be a 64-character hexadecimal string (32 bytes).`);
  }
  return Buffer.from(trimmed, 'hex');
}

function readKeyFile(filePath: string, label: string): Buffer {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8').replace(/\r?\n$/, '');
  } catch {
    throw new Error(`${label} could not be read.`);
  }
  return parseHexKey(content, label);
}

/**
 * Resolves the HMAC-SHA256 cursor signing key ring from environment variables.
 * - Accepts `ANALYTICS_CURSOR_SIGNING_KEY` or `ANALYTICS_CURSOR_SIGNING_KEY_FILE` (exactly one if set).
 * - Accepts optional comma-separated `ANALYTICS_CURSOR_SIGNING_KEY_PREVIOUS` for seamless key rotation.
 * - Fails closed in `production` / `staging` when no valid key is configured.
 * - Falls back to an ephemeral 32-byte random key in `development` / `test` when unset.
 */
export function resolveCursorKeyRing(
  env: NodeJS.ProcessEnv = process.env,
): CursorKeyRing {
  const direct = env.ANALYTICS_CURSOR_SIGNING_KEY;
  const file = env.ANALYTICS_CURSOR_SIGNING_KEY_FILE;
  if (direct !== undefined && file !== undefined) {
    throw new Error(
      'Set at most one of ANALYTICS_CURSOR_SIGNING_KEY or ANALYTICS_CURSOR_SIGNING_KEY_FILE.',
    );
  }

  let primary: Buffer;
  if (direct !== undefined) {
    primary = parseHexKey(direct, 'ANALYTICS_CURSOR_SIGNING_KEY');
  } else if (file !== undefined) {
    primary = readKeyFile(file, 'ANALYTICS_CURSOR_SIGNING_KEY_FILE');
  } else if (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging') {
    throw new Error(
      'ANALYTICS_CURSOR_SIGNING_KEY or ANALYTICS_CURSOR_SIGNING_KEY_FILE is required in production or staging mode.',
    );
  } else {
    primary = randomBytes(32);
  }

  const previousRaw = env.ANALYTICS_CURSOR_SIGNING_KEY_PREVIOUS;
  const previous: Buffer[] = [];
  if (previousRaw !== undefined && previousRaw.trim().length > 0) {
    for (const part of previousRaw.split(',')) {
      previous.push(parseHexKey(part, 'ANALYTICS_CURSOR_SIGNING_KEY_PREVIOUS'));
    }
  }

  return Object.freeze({ primary, previous: Object.freeze(previous) });
}

function digestFor(key: Buffer, binding: string, id: string): Buffer {
  return createHmac('sha256', key)
    .update(JSON.stringify([binding, id]))
    .digest();
}

export function signCursorToken(
  binding: string,
  id: string,
  keyRing: CursorKeyRing,
): string {
  const signature = digestFor(keyRing.primary, binding, id).toString('base64url');
  return `${Buffer.from(id).toString('base64url')}.${signature}`;
}

export function verifyCursorToken(
  cursor: string,
  binding: string,
  id: string,
  keyRing: CursorKeyRing,
): boolean {
  const prefix = `${Buffer.from(id).toString('base64url')}.`;
  if (!cursor.startsWith(prefix)) return false;
  const providedRaw = cursor.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(providedRaw)) return false;
  const provided = Buffer.from(providedRaw, 'base64url');
  if (provided.length !== 32) return false;

  const candidates = [keyRing.primary, ...keyRing.previous];
  let matched = false;
  for (const key of candidates) {
    const expected = digestFor(key, binding, id);
    if (expected.length === provided.length && timingSafeEqual(expected, provided)) {
      matched = true;
    }
  }
  return matched;
}
