import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ReportError } from '../application/report-query.js';

const lifetimeSeconds = 120;
const hash = (binding: string) => createHash('sha256').update(binding).digest();
const sign = (key: Buffer, value: string) => createHmac('sha256', key).update(value).digest();

export function issueEstateProof(key: Buffer, binding: string) {
  const payload = 'v1.' + (Math.floor(Date.now() / 1000) + lifetimeSeconds) + '.' + hash(binding).toString('hex');
  return payload + '.' + sign(key, payload).toString('hex');
}

export function validateEstateProof(key: Buffer | undefined, token: string, binding: string) {
  const invalid = () => new ReportError(400, 'VALIDATION_ERROR', 'Invalid view token.');
  if (!/^v1\.\d{10}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token)) throw invalid();
  if (!key) throw new ReportError(503, 'EXPORT_UNAVAILABLE', 'Synthetic exports are unavailable.');
  const [version, expiry, digest, signature] = token.split('.');
  if (!timingSafeEqual(sign(key, [version, expiry, digest].join('.')), Buffer.from(signature, 'hex'))) {
    throw invalid();
  }
  if (Number(expiry) <= Date.now() / 1000 || !timingSafeEqual(hash(binding), Buffer.from(digest, 'hex'))) {
    throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The displayed report changed or expired.');
  }
}
