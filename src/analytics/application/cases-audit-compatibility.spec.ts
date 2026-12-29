import { describe, expect, it } from 'vitest';
import {
  adaptSharedWireEnvelope,
  type SharedWireEnvelope,
} from './durable-event-inbox.js';
import {
  IsolatedUpstreamReconciliationProjector,
  mapCasesActiveCatalogDto,
  mapCasesCatalogDiseasesDto,
  resolveHistoricalDiseaseLabel,
} from './upstream-contract-reconciliation.js';

function wire(
  eventId: string,
  eventType: string,
  aggregateId: string,
  aggregateVersion: number,
  occurredAt: string,
  payload: Record<string, unknown>,
): SharedWireEnvelope {
  return {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt,
    correlationId: `COR-${eventId}`,
    aggregateId,
    aggregateVersion,
    payload,
  };
}

describe('Cases catalog DTO compatibility mapper (tealeaf-cases-service @ 8ea094a)', () => {
  it('maps GET /api/v1/catalog/diseases DiseaseSummaryDto[] (name -> displayName, active + inactive)', () => {
    const sample = [
      {
        diseaseId: 'DIS-000001',
        name: 'Blister Blight',
        pathogen: 'Exobasidium vexans',
        category: 'fungal',
        status: 'active',
        catalogVersion: 2,
        summary: 'Circular translucent spots on young shoots.',
        symptoms: [],
      },
      {
        diseaseId: 'DIS-000002',
        name: 'Legacy Leaf Spot',
        pathogen: null,
        category: 'fungal',
        status: 'inactive',
        catalogVersion: 1,
        summary: null,
        symptoms: [],
      },
    ];

    const mapped = mapCasesCatalogDiseasesDto(sample);
    expect(mapped).toEqual([
      {
        diseaseId: 'DIS-000001',
        displayName: 'Blister Blight',
        status: 'active',
        catalogVersion: 2,
      },
      {
        diseaseId: 'DIS-000002',
        displayName: 'Legacy Leaf Spot',
        status: 'inactive',
        catalogVersion: 1,
      },
    ]);
    expect(Object.isFrozen(mapped)).toBe(true);
    expect(Object.isFrozen(mapped[0])).toBe(true);
    expect(
      resolveHistoricalDiseaseLabel({ diseaseId: 'DIS-000002', diseaseName: null }, mapped),
    ).toBe('Legacy Leaf Spot');
  });

  it('maps GET /api/v1/catalog/active ActiveCatalogDto and normalizes Active -> active', () => {
    const sampleActive = {
      activeVersion: {
        versionNumber: 3,
        status: 'Active',
        releaseNotes: 'Published Q4 updates',
        publishedBy: 'USR-000010',
        publishedAt: '2026-12-20T09:00:00.000Z',
        createdAt: '2026-12-19T12:00:00.000Z',
      },
      diseases: [
        {
          diseaseId: 'DIS-000003',
          name: 'Grey Blight',
          pathogen: 'Pestalotiopsis theae',
          category: 'fungal',
          status: 'active',
          catalogVersion: 3,
          summary: 'Grey concentric lesions.',
          symptoms: [],
        },
      ],
    };

    const mapped = mapCasesActiveCatalogDto(sampleActive);
    expect(mapped).toEqual({
      activeVersionNumber: 3,
      activeVersionStatus: 'active',
      diseases: [
        {
          diseaseId: 'DIS-000003',
          displayName: 'Grey Blight',
          status: 'active',
          catalogVersion: 3,
        },
      ],
    });
    expect(Object.isFrozen(mapped)).toBe(true);

    // Lowercase 'active' is also accepted and preserved.
    const lowercaseMapped = mapCasesActiveCatalogDto({
      ...sampleActive,
      activeVersion: { ...sampleActive.activeVersion, status: 'active' },
    });
    expect(lowercaseMapped.activeVersionStatus).toBe('active');
  });

  it('rejects malformed, paginated, duplicate, or invalid-status catalog DTOs fail-closed', () => {
    // Missing or empty name
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DIS-000001', status: 'active', catalogVersion: 1 },
      ]),
    ).toThrow(/name/i);
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DIS-000001', name: '   ', status: 'active' },
      ]),
    ).toThrow(/name/i);

    // Paginated wrapper passed to unpaginated diseases mapper
    expect(() =>
      mapCasesCatalogDiseasesDto({
        items: [{ diseaseId: 'DIS-000001', name: 'Blister Blight', status: 'active' }],
        nextCursor: null,
        hasMore: false,
      }),
    ).toThrow(/array/i);

    // Invalid diseaseId format
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DISEASE-1', name: 'Blister Blight', status: 'active' },
      ]),
    ).toThrow(/DIS-\*/);

    // Duplicate diseaseId
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DIS-000001', name: 'Blister Blight', status: 'active' },
        { diseaseId: 'DIS-000001', name: 'Duplicate Blight', status: 'active' },
      ]),
    ).toThrow(/Duplicate/i);

    // Disease status must be lowercase active/inactive
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DIS-000001', name: 'Blister Blight', status: 'Active' },
      ]),
    ).toThrow(/status/i);

    // Invalid catalogVersion
    expect(() =>
      mapCasesCatalogDiseasesDto([
        { diseaseId: 'DIS-000001', name: 'Blister Blight', status: 'active', catalogVersion: 0 },
      ]),
    ).toThrow(/catalogVersion/i);

    // Wrong wrapper passed to active catalog mapper
    expect(() =>
      mapCasesActiveCatalogDto([
        { diseaseId: 'DIS-000001', name: 'Blister Blight', status: 'active' },
      ]),
    ).toThrow(/object/i);
    expect(() => mapCasesActiveCatalogDto({ diseases: [] })).toThrow(/activeVersion/i);

    // Invalid activeVersion.status
    expect(() =>
      mapCasesActiveCatalogDto({
        activeVersion: { versionNumber: 1, status: 'Draft' },
        diseases: [],
      }),
    ).toThrow(/status/i);
    expect(() =>
      mapCasesActiveCatalogDto({
        activeVersion: { versionNumber: 1, status: 'inactive' },
        diseases: [],
      }),
    ).toThrow(/status/i);

    // Inactive disease inside /catalog/active is rejected
    expect(() =>
      mapCasesActiveCatalogDto({
        activeVersion: { versionNumber: 2, status: 'Active' },
        diseases: [
          {
            diseaseId: 'DIS-000002',
            name: 'Legacy Leaf Spot',
            status: 'inactive',
            catalogVersion: 2,
          },
        ],
      }),
    ).toThrow(/active/i);
  });
});

describe('Diagnostic negative contract tests for Cases outbox gaps (8ea094a)', () => {
  it('rejects raw outbox_events row missing v0.9 envelope fields fail-closed', () => {
    const rawOutboxRow = {
      eventId: '11111111-1111-4111-8111-111111111111',
      aggregateType: 'case',
      aggregateId: 'CASE-000001',
      eventType: 'CaseLinked',
      payload: {
        caseId: 'CASE-000001',
        referralId: 'REF-000001',
        observationId: 'OBS-000001',
        estateId: 'EST-01',
        linkedBy: 'USR-000001',
      },
      status: 'pending',
      createdAt: '2026-12-26T10:00:00.000Z',
      publishedAt: null,
    };

    const adapted = adaptSharedWireEnvelope(rawOutboxRow, {
      producerId: 'cases-service',
      aggregateType: 'case',
      previousAggregateVersion: null,
    });
    expect(adapted.ok).toBe(false);

    const projector = new IsolatedUpstreamReconciliationProjector();
    const res = projector.applyWireEvent(rawOutboxRow, {
      producerId: 'cases-service',
      aggregateType: 'case',
      previousAggregateVersion: null,
    });
    expect(res.outcome).toBe('invalid-envelope');
  });

  it('rejects incomplete CaseLinked payload missing divisionId and linkedAt', () => {
    const projector = new IsolatedUpstreamReconciliationProjector();
    expect(
      projector.applyWireEvent(
        wire('EVT-REF-1', 'ExpertReviewRequested', 'REF-000001', 1, '2026-12-26T09:00:00.000Z', {
          referralId: 'REF-000001',
          observationId: 'OBS-000001',
          estateId: 'EST-01',
          divisionId: 'DIV-01',
          caseId: null,
        }),
        { producerId: 'review-service', aggregateType: 'referral', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');

    const res = projector.applyWireEvent(
      wire('EVT-CL-1', 'CaseLinked', 'CASE-000001', 1, '2026-12-26T10:00:00.000Z', {
        caseId: 'CASE-000001',
        referralId: 'REF-000001',
        observationId: 'OBS-000001',
        estateId: 'EST-01',
        linkedBy: 'USR-000001',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
    );
    expect(res.outcome).toBe('invalid-envelope');
    expect(res.reason).toContain('divisionId');
    expect(res.reason).toContain('linkedAt');
  });

  it('rejects incomplete DiagnosisConfirmed payload missing referralId/observationId/estateId/divisionId/confirmedAt', () => {
    const projector = new IsolatedUpstreamReconciliationProjector();
    expect(
      projector.applyWireEvent(
        wire('EVT-REF-2', 'ExpertReviewRequested', 'REF-000002', 1, '2026-12-26T09:00:00.000Z', {
          referralId: 'REF-000002',
          observationId: 'OBS-000002',
          estateId: 'EST-01',
          divisionId: 'DIV-01',
          caseId: null,
        }),
        { producerId: 'review-service', aggregateType: 'referral', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');
    expect(
      projector.applyWireEvent(
        wire('EVT-CL-2', 'CaseLinked', 'CASE-000002', 1, '2026-12-26T10:00:00.000Z', {
          caseId: 'CASE-000002',
          referralId: 'REF-000002',
          observationId: 'OBS-000002',
          estateId: 'EST-01',
          divisionId: 'DIV-01',
          linkedAt: '2026-12-26T10:00:00.000Z',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');

    const res = projector.applyWireEvent(
      wire('EVT-DC-2', 'DiagnosisConfirmed', 'CASE-000002', 2, '2026-12-26T11:00:00.000Z', {
        caseId: 'CASE-000002',
        diagnosisId: 'DIAG-000001',
        diseaseId: 'DIS-000001',
        catalogVersionPinned: 3,
        severity: 'moderate',
        recordedBy: 'USR-000001',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: 1 },
    );
    expect(res.outcome).toBe('invalid-envelope');
    expect(res.reason).toContain('referralId');
    expect(res.reason).toContain('observationId');
    expect(res.reason).toContain('estateId');
    expect(res.reason).toContain('divisionId');
    expect(res.reason).toContain('confirmedAt');
  });

  it('rejects CatalogVersionPublished using versionNumber instead of { catalogId, version }', () => {
    const projector = new IsolatedUpstreamReconciliationProjector();
    const res = projector.applyWireEvent(
      wire('EVT-CAT-1', 'CatalogVersionPublished', '3', 1, '2026-12-26T12:00:00.000Z', {
        versionNumber: 3,
        previousVersion: 2,
        publishedBy: 'USR-000001',
        releaseNotes: 'Q4 catalog release',
        diseaseCount: 4,
      }),
      { producerId: 'cases-service', aggregateType: 'catalog', previousAggregateVersion: null },
    );
    expect(res.outcome).toBe('invalid-envelope');
    expect(res.reason).toContain('catalogId');
    expect(res.reason).toContain('version');
  });
});
