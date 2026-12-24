import type {
  ExamplesObject,
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ResponseObject,
  SchemaObject,
} from '@nestjs/swagger';
import { REPORTS, type Report } from '../../application/report-query.js';
import { REVIEW_STATUSES } from '../../domain/reporting.js';
import { reportSchemas } from './report-schemas.js';
import { examples } from './report-examples.js';

const descriptions: Record<Report, [string, string]> = {
  dashboard: [
    'Analytics dashboard',
    'Observation review totals, referral and diagnosis counts, trends and estate summaries.',
  ],
  estates: [
    'Estate overview',
    'Scoped estate totals and observation summaries.',
  ],
  divisions: [
    'Division overview',
    'Scoped division summaries and the leading suspected disease.',
  ],
  observations: [
    'Observation statistics',
    'Capture-date trends and grouped observation review metrics.',
  ],
  diseases: [
    'Disease distribution',
    'Dynamic disease catalog counts by estate and division.',
  ],
  'suspected-vs-confirmed': [
    'Suspected versus confirmed',
    'Capture-date suspected trends and confirmation-date diagnoses, with cursor pagination.',
  ],
  bottlenecks: [
    'Review bottlenecks',
    'Review waiting ages and a cursor-paged queue.',
  ],
  filters: [
    'Reporting filters',
    'Filter options and an applied preview within the trusted reporting scope.',
  ],
  freshness: [
    'Data freshness',
    'Publication and dataset freshness metadata. Query parameters are rejected.',
  ],
};
const hint =
  'Local synthetic data. Filters can narrow the server-selected estate and division scope.';
const text: SchemaObject = { type: 'string', maxLength: 128 };
const id: SchemaObject = { ...text, minLength: 1 };
function query(
  name: string,
  description: string,
  schema: SchemaObject,
  example?: string | number,
): ParameterObject {
  return {
    name,
    in: 'query',
    required: false,
    description,
    schema,
    ...(example === undefined ? {} : { example }),
  };
}
function choice(values: string[], defaultValue: string): SchemaObject {
  return { type: 'string', enum: values, default: defaultValue };
}
const commonParameters = [
  query(
    'estateId',
    'Estate identifier within the trusted scope. No surrounding whitespace.',
    id,
    'est-02',
  ),
  query(
    'divisionId',
    'Division identifier within the trusted scope. It must belong to estateId when both are provided.',
    id,
    'div-04',
  ),
  query(
    'diseaseId',
    'Known disease catalog identifier. No surrounding whitespace.',
    id,
    'disease-107',
  ),
  query(
    'query',
    'Case-insensitive division ID or name search. Maximum 128 raw characters and 100 after trimming.',
    text,
    'div-04',
  ),
  query(
    'period',
    'Reporting window ending on the snapshot day, or a custom inclusive date range.',
    choice(['7', '30', '90', 'custom'], '30'),
    '30',
  ),
  query(
    'from',
    'Required with period=custom only. Start date in Asia/Colombo.',
    { type: 'string', format: 'date' },
    '2026-10-02',
  ),
  query(
    'to',
    'Required with period=custom only. Must not precede from. The permitted difference is fewer than 3660 days.',
    { type: 'string', format: 'date' },
    '2026-10-24',
  ),
  query(
    'version',
    'Optional snapshot version. Pin the returned snapshotId when continuing a page.',
    id,
    'practice-v1',
  ),
];
const granularity = query(
  'granularity',
  'Requested bucket size. Long ranges can coarsen grouping.',
  choice(['auto', 'day', 'week', 'month'], 'auto'),
  'week',
);
const pagination = [
  query(
    'limit',
    'Page size. Default 50, accepted range 1 through 100.',
    { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    2,
  ),
  query(
    'cursor',
    'Opaque nextCursor from the preceding response. Keep the same filters and snapshot. Expired or invalid cursors return 400.',
    { ...id, maxLength: 2048 },
  ),
];
const direction = query(
  'direction',
  'Row sort direction.',
  choice(['asc', 'desc'], 'asc'),
  'desc',
);
const sorting = (verified: boolean) => [
  query(
    'sort',
    'Row sort field.',
    choice(
      [
        'name',
        'totalObservations',
        'awaitingReview',
        ...(verified ? ['verified'] : []),
      ],
      'name',
    ),
    'totalObservations',
  ),
  direction,
];
const parameters: Record<Report, ParameterObject[]> = {
  dashboard: [granularity],
  estates: sorting(true),
  divisions: sorting(false),
  observations: [granularity],
  diseases: [],
  'suspected-vs-confirmed': [granularity, ...pagination],
  bottlenecks: pagination,
  filters: [
    query(
      'statuses',
      'One comma-separated string of unique review statuses. Omit for all or supply an empty string for none. Values: ' +
        REVIEW_STATUSES.join(', ') +
        '.',
      { ...text, default: REVIEW_STATUSES.join(',') },
      'submitted,resubmitted',
    ),
    query(
      'measure',
      'Which disease measures to preview.',
      choice(['suspected', 'confirmed', 'both'], 'suspected'),
      'both',
    ),
  ],
  freshness: [],
};
const errors = {
  '400': [
    'VALIDATION_ERROR',
    'Invalid query field: unsupported parameter',
    'Query validation or cursor failure.',
  ],
  '403': [
    'FORBIDDEN',
    'The requested reporting scope is unavailable.',
    'The requested estate or division scope is unavailable.',
  ],
  '409': [
    'SNAPSHOT_EXPIRED',
    'Requested practice dataset version is unavailable.',
    'Requested snapshot version is no longer available.',
  ],
  '500': [
    'INTERNAL_ERROR',
    'The report could not be generated.',
    'Unexpected report failure.',
  ],
  '503': [
    'ANALYTICS_UNAVAILABLE',
    'The local Analytics database report is unavailable.',
    'The report data service is unavailable.',
  ],
};
const ref = (key: keyof typeof reportSchemas) => ({
  $ref: '#/components/schemas/' + key,
});
function errorResponses(
  statuses: Array<keyof typeof errors>,
): OperationObject['responses'] {
  return Object.fromEntries(
    statuses.map((status) => {
      const [code, message, description] = errors[status];
      return [
        status,
        {
          description,
          content: {
            'application/json': {
              schema: ref('reportError'),
              example: {
                error: { code, message, correlationId: 'analytics-example' },
              },
            },
          },
        },
      ];
    }),
  );
}
function response(
  name: Exclude<keyof typeof reportSchemas, 'reportError'>,
): ResponseObject {
  const entry = { value: examples[name], summary: 'Synthetic practice data' };
  const responseExamples: ExamplesObject = { sample: entry };
  if (name === 'observations')
    responseExamples.empty = {
      value: examples.emptyObservations,
      summary: 'Custom date range with zero observations',
    };
  return {
    description: 'Successful report',
    content: {
      'application/json': {
        schema: ref(name),
        examples: responseExamples,
      },
    },
  };
}
export function describeAnalytics(document: OpenAPIObject): void {
  document.components ??= {};
  document.components.schemas = {
    ...document.components.schemas,
    ...reportSchemas,
  };
  for (const report of REPORTS) {
    const [summary, description] = descriptions[report];
    for (const canonical of [true, false]) {
      const path = (canonical ? '/api/v1/analytics/' : '/analytics/') + report;
      const operation = document.paths[path]?.get;
      if (!operation)
        throw new Error(
          'Expected GET route is missing from OpenAPI generation: ' + path,
        );
      const legacy = !canonical && report === 'dashboard';
      Object.assign(operation, {
        summary: legacy ? 'Legacy dashboard counters' : summary,
        description:
          (legacy
            ? 'Compatibility endpoint with four dashboard counters. Query parameters are ignored. '
            : (canonical
                ? ''
                : 'Compatibility alias for the same versioned report. ') +
              description +
              ' ') + hint,
        tags: [canonical ? 'Analytics v1' : 'Compatibility'],
        operationId:
          (canonical ? 'analyticsV1_' : 'analyticsCompatibility_') +
          report.replaceAll('-', '_'),
        parameters:
          legacy || report === 'freshness'
            ? []
            : [...commonParameters, ...parameters[report]],
        responses: {
          '200': response(legacy ? 'legacyDashboard' : report),
          ...errorResponses(
            legacy
              ? ['500', '503']
              : report === 'freshness'
                ? ['400', '500', '503']
                : ['400', '403', '409', '500', '503'],
          ),
        },
      } satisfies OperationObject);
    }
  }
  const root = document.paths['/']?.get;
  if (!root)
    throw new Error('Expected root route is missing from OpenAPI generation.');
  Object.assign(root, {
    operationId: 'serviceRoot',
    tags: ['Service'],
    summary: 'Service greeting',
    responses: {
      '200': {
        description: 'Service greeting',
        content: {
          'text/html': { schema: { type: 'string' }, example: 'Hello World!' },
        },
      },
    },
  } satisfies OperationObject);
}
