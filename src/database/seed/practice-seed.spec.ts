import { practiceTables } from '../schema/practice-schema-v1.js';
import {
  buildPracticeSeed,
  validateSeed,
  type SeedData,
} from './practice-seed-data.js';
import { compareSeedRows, insertSeed } from './practice-seed-rows.js';

describe('Practice seed', () => {
  it('uses bound row values and sanitizes insertion failures', async () => {
    const fakeFailure = Object.assign(
      new Error('private database URL or secret value'),
      {
        driverError: { code: '23514' },
      },
    );
    const query = vi.fn().mockRejectedValue(fakeFailure);
    await expect(insertSeed(query, buildPracticeSeed())).rejects.toThrow(
      /^Seed insertion rejected for analytics_source.estates \(SQLSTATE 23514\). Transaction rolled back\.$/,
    );
    expect(query).toHaveBeenCalledWith(
      'INSERT INTO analytics_source.estates (id, name) VALUES ($1, $2), ($3, $4)',
      ['est-01', 'Fern Ridge Estate', 'est-02', 'Cloud Valley Estate'],
    );
  });

  it('maps existing fixtures without manufacturing users or access grants', () => {
    const seed = buildPracticeSeed();
    expect(seed.observations).toHaveLength(33);
    expect(
      seed.observation_review_history.filter(
        (row) => row.correction_approval_pending === true,
      ),
    ).toHaveLength(1);
    expect(seed.users).toEqual([]);
    expect(seed.estate_access_grants).toEqual([]);
    expect(seed.diagnoses.map((row) => row.confirmed_at)).toEqual([
      '2026-10-21T06:30:00Z',
      '2026-10-24T06:30:00Z',
    ]);
    expect(seed.report_snapshots[0]).toMatchObject({
      id: 'practice-v1',
      retained_artifact_key: null,
    });
    for (const [index, table] of practiceTables.entries()) {
      for (const ref of table.foreignKeys ?? []) {
        expect(
          practiceTables.findIndex(
            (candidate) => candidate.name === ref.target,
          ),
        ).toBeLessThan(index);
      }
    }
  });

  it('rejects duplicate, invalid and unlinked fixture data', () => {
    const seed = buildPracticeSeed();
    const modified = structuredClone(seed);
    modified.observations.push(modified.observations[0]);
    expect(() => validateSeed(modified)).toThrow(
      'Duplicate fixture primary key',
    );
    modified.observations.pop();
    modified.observations[0].division_id = 'unknown';
    expect(() => validateSeed(modified)).toThrow(
      'Missing fixture foreign key target',
    );
    modified.observations[0].division_id = seed.observations[0].division_id;
    modified.observation_review_history[0].status = 'unknown';
    expect(() => validateSeed(modified)).toThrow(
      'Invalid fixture review status',
    );
  });

  it('accepts exact canonical rows and rejects partial, changed or extra records', () => {
    const seed = buildPracticeSeed();
    const empty: SeedData = Object.fromEntries(
      Object.keys(seed).map((key) => [key, []]),
    );
    expect(compareSeedRows(seed, empty)).toBe('empty');
    const reversed = structuredClone(seed);
    for (const rows of Object.values(reversed)) rows.reverse();
    expect(compareSeedRows(seed, reversed)).toBe('identical');
    const microsecondDrift = structuredClone(seed);
    const timestamp = String(seed.observations[0].captured_at);
    microsecondDrift.observations[0].captured_at = timestamp.replace(
      'Z',
      '.000001Z',
    );
    expect(() => compareSeedRows(seed, microsecondDrift)).toThrow(
      'analytics_source.observations',
    );
    expect(() =>
      compareSeedRows(seed, { ...empty, estates: seed.estates }),
    ).toThrow('Existing practice data differs');
    reversed.observations[0].reportable = false;
    expect(() => compareSeedRows(seed, reversed)).toThrow(
      'analytics_source.observations',
    );
    const extra = structuredClone(seed);
    extra.users.push({ id: 'unexpected', active: true });
    expect(() => compareSeedRows(seed, extra)).toThrow(
      'analytics_identity.users',
    );
  });
});
