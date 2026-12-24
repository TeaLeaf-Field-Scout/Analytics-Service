import { EffectiveRevisionProjection, type SyntheticCaptureApplication } from './effective-revision.js';

const initial: SyntheticCaptureApplication = {
  provenance: 'synthetic-capture', kind: 'original-finalized', evidenceId: 'evidence one',
  observationId: ' OBS / X ', revisionId: ' REV #1 ', revisionNumber: 1, previousRevisionId: null,
  estateId: ' EST-X ', divisionId: ' DIV/X ', capturedAt: '2026-10-02T06:30:00Z',
  appliedAt: '2026-10-02T10:00:00Z', suspectedDiseaseId: 'disease-02',
};
const second: SyntheticCaptureApplication = {
  ...initial, kind: 'correction-applied', evidenceId: 'evidence two',
  revisionId: ' REV #2 ', previousRevisionId: initial.revisionId, revisionNumber: 2,
  appliedAt: '2026-10-12T10:00:00Z', suspectedDiseaseId: 'disease-01',
};
const third: SyntheticCaptureApplication = {
  ...second, evidenceId: 'evidence three', revisionId: ' REV #3 ',
  previousRevisionId: second.revisionId, revisionNumber: 3,
  appliedAt: '2026-10-13T10:00:00Z', suspectedDiseaseId: null,
};
const projection = () => new EffectiveRevisionProjection(Date.parse('2026-10-24T15:00:00Z'));
function seeded() {
  const model = projection();
  expect(model.apply(initial)).toBe('applied');
  return model;
}

describe('Synthetic effective revisions', () => {
  it('establishes the first revision and treats the same finalization as a duplicate', () => {
    const model = seeded();
    expect(model.apply(initial)).toBe('duplicate');
    expect(model.effective(initial.observationId)).toEqual(initial);
    expect(model.effective(initial.observationId.trim())).toBeUndefined();
  });

  it('rejects conflicting original finalization', () => {
    const model = seeded();
    expect(model.apply({ ...initial, revisionId: 'conflicting revision' })).toBe('conflict');
    expect(model.effective(initial.observationId)).toEqual(initial);
  });

  it.each([
    'correction-pending', 'correction-submitted', 'review-approved',
    'review-rejected', 'correction-withdrawn',
  ])('preserves Revision 1 on %s', kind => {
    const model = seeded();
    expect(model.apply({ kind, provenance: 'synthetic-review', observationId: initial.observationId, revisionId: second.revisionId }))
      .toBe('workflow-only');
    expect(model.effective(initial.observationId)).toEqual(initial);
  });

  it('applies consecutive Capture revisions and preserves opaque identity, scope and capture time', () => {
    const model = seeded();
    expect(model.apply(second)).toBe('applied');
    expect(model.effective(initial.observationId)).toEqual(second);
    expect(model.apply(third)).toBe('applied');
    expect(model.effective(initial.observationId)).toEqual(third);
    expect(model.effective(initial.observationId)?.capturedAt).toBe(initial.capturedAt);
    expect(model.effective(initial.observationId)?.divisionId).toBe(initial.divisionId);
  });

  it('keeps the latest effective state on duplicate and older evidence', () => {
    const model = seeded();
    expect(model.apply(second)).toBe('applied');
    expect(model.apply(second)).toBe('duplicate');
    expect(model.apply(third)).toBe('applied');
    expect(model.apply({ ...second, evidenceId: 'another received copy' })).toBe('duplicate');
    expect(model.effective(initial.observationId)).toEqual(third);
  });

  it('rejects conflicting contents for an applied revision', () => {
    const model = seeded();
    expect(model.apply(second)).toBe('applied');
    expect(model.apply({ ...second, evidenceId: 'new evidence id', suspectedDiseaseId: null })).toBe('conflict');
    expect(model.effective(initial.observationId)).toEqual(second);
  });

  it.each([
    ['missing revision', { revisionId: undefined }, 'malformed'],
    ['malformed ordering', { revisionNumber: 2.5 }, 'malformed'],
    ['malformed time', { appliedAt: '2026-02-31T10:00:00Z' }, 'malformed'],
    ['untrusted provenance', { provenance: 'external-input' }, 'untrusted'],
    ['different Estate', { estateId: 'other Estate' }, 'conflict'],
    ['different Division', { divisionId: 'other Division' }, 'conflict'],
    ['changed capture time', { capturedAt: '2026-10-03T06:30:00Z' }, 'conflict'],
    ['wrong predecessor', { previousRevisionId: 'wrong revision' }, 'conflict'],
    ['unresolved gap', { revisionNumber: 4 }, 'revision-gap'],
    ['unknown observation', { observationId: 'unknown' }, 'unknown-observation'],
    ['beyond snapshot', { appliedAt: '2026-10-25T10:00:00Z' }, 'after-cutoff'],
  ] as const)('preserves last valid state on %s', (_, override, expected) => {
    const model = seeded();
    expect(model.apply({ ...second, ...override })).toBe(expected);
    expect(model.effective(initial.observationId)).toEqual(initial);
    expect(model.effective('unknown')).toBeUndefined();
    expect(model.apply(second)).toBe('applied');
  });
});
