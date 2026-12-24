import { FixtureAnalyticsRepository } from './fixture-analytics.repository.js';

describe('FixtureAnalyticsRepository', () => {
  const repository = new FixtureAnalyticsRepository();

  it('returns immutable records and marks the version as synthetic', async () => {
    const dataset = await repository.readDashboard({
      scope: { kind: 'fixture-only' },
      version: 'practice-v1',
    });

    expect(dataset.observations).toHaveLength(33);
    expect(dataset.diagnoses).toHaveLength(2);
    expect(dataset.snapshot).toMatchObject({
      version: 'practice-v1',
      demo: true,
      checkedAt: null,
    });
    expect(Object.isFrozen(dataset)).toBe(true);
    for (const records of [dataset.observations, dataset.diagnoses]) {
      expect(Object.isFrozen(records)).toBe(true);
      expect(records.every((record) => Object.isFrozen(record))).toBe(true);
    }
    expect(Object.isFrozen(dataset.snapshot)).toBe(true);
  });

  it('intersects estate and division scope for observations and linked diagnoses', async () => {
    const dataset = await repository.readDashboard({
      scope: {
        kind: 'authorized',
        estateIds: ['est-02'],
        divisionIds: ['div-01', 'div-04'],
      },
    });

    expect(dataset.observations.length).toBeGreaterThan(0);
    expect(
      new Set(dataset.observations.map(({ divisionId }) => divisionId)),
    ).toEqual(new Set(['div-04']));
    expect(dataset.diagnoses.map(({ id }) => id)).toEqual(['diag-01']);

    const estateDataset = await repository.readDashboard({
      scope: { kind: 'authorized', estateIds: ['est-02'] },
    });
    expect(estateDataset.diagnoses.map(({ id }) => id)).toEqual([
      'diag-01',
      'diag-02',
    ]);
  });

  it.each([
    { kind: 'authorized' as const, estateIds: [] },
    { kind: 'authorized' as const, estateIds: ['est-01'], divisionIds: [] },
  ])('returns empty cohorts when scope grants no divisions', async (scope) => {
    const dataset = await repository.readDashboard({ scope });
    expect(dataset.observations).toEqual([]);
    expect(dataset.diagnoses).toEqual([]);
  });

  it('selects diagnoses by confirmation day independently of capture day', async () => {
    const dataset = await repository.readDashboard({
      scope: { kind: 'authorized', estateIds: ['est-02'] },
      period: { from: '2026-10-21', to: '2026-10-21' },
    });

    expect(dataset.observations).toEqual([]);
    expect(dataset.diagnoses.map(({ id }) => id)).toEqual(['diag-01']);

    const denied = await repository.readDashboard({
      scope: { kind: 'authorized', estateIds: ['est-01'] },
      period: { from: '2026-10-21', to: '2026-10-21' },
    });
    expect(denied.diagnoses).toEqual([]);
  });

  it('rejects a version that is unavailable', async () => {
    await expect(
      repository.readDashboard({
        scope: { kind: 'fixture-only' },
        version: 'unavailable',
      }),
    ).rejects.toThrow('Requested practice dataset version is unavailable.');
  });
});
