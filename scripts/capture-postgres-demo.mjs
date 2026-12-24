import assert from 'node:assert/strict';
import { readFile, mkdir, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { readDatabaseConfig } from '../dist/database/database.config.js';

const frontend = resolve('../../tealeaf-analytics-integration');
const require = createRequire(resolve(frontend, 'package.json'));
const { chromium, expect } = require('@playwright/test');
const spec = await readFile(
  resolve(frontend, 'tests/e2e/analytics-local-http.spec.ts'),
  'utf8',
);
const username = spec.match(/name: 'User ID' \}\)\.fill\('([^']+)'\)/)?.[1];
const password = spec
  .match(
    /name: 'Password'[^\n]*\.fill\('([^']+)'\)|getByLabel\('Password'[^\n]*\.fill\('([^']+)'\)/,
  )
  ?.slice(1)
  .find(Boolean);
assert(
  username && password,
  'Existing synthetic login values could not be located.',
);
const output = resolve('../docs/evidence/analytics-postgres-demo');
await mkdir(output, { recursive: true });

const config = readDatabaseConfig(process.env);
if (!config)
  throw Error('Enable the local runtime connection for evidence collection.');
const assets = resolve(frontend, 'dist/assets');
const bundles = (await readdir(assets)).filter((file) => file.endsWith('.js'));
assert(bundles.length > 0);
for (const file of bundles) {
  const contents = await readFile(resolve(assets, file));
  assert(
    !contents.includes(config.password),
    'A frontend bundle contains the database password.',
  );
}
console.log(
  'Checked',
  bundles.length,
  'frontend JavaScript bundles for the runtime password.',
);
const client = new Client({
  host: config.host,
  port: config.port,
  database: config.database,
  user: config.username,
  password: config.password,
  application_name: 'tealeaf-demo-evidence',
  connectionTimeoutMillis: config.timeoutMs,
  statement_timeout: config.timeoutMs,
});
const dbEvidence = async () => {
  const activity = await client.query(
    `
    SELECT usename, application_name, client_addr::text, state,
           query = 'COMMIT' AS last_completed_transaction
    FROM pg_stat_activity
    WHERE application_name = $1 AND usename = current_user
    ORDER BY pid
  `,
    ['tealeaf-analytics-practice'],
  );
  const {
    rows: [stats],
  } = await client.query(
    `
    SELECT (seq_scan + coalesce(idx_scan, 0))::integer AS scans
    FROM pg_stat_user_tables WHERE schemaname = $1 AND relname = $2
  `,
    ['analytics_source', 'observations'],
  );
  return { sessions: activity.rows, observationsScans: stats.scans };
};

const pages = [
  ['dashboard', '', 'Analytics Dashboard'],
  ['estates', '/estates', 'Estate Overview'],
  ['divisions', '/divisions', 'Division Overview'],
  ['observations', '/observations', 'Observation Statistics'],
  ['diseases', '/diseases', 'Disease Distribution'],
  [
    'suspected-vs-confirmed',
    '/suspected-vs-confirmed',
    'Suspected vs Confirmed Disease Trends',
  ],
  ['bottlenecks', '/bottlenecks', 'Review Bottlenecks'],
  ['filters', '/filters', 'Reporting Filters'],
  ['freshness', '/freshness', 'Data Freshness Information'],
];
let browser;
try {
  await client.connect();
  const before = await dbEvidence();
  browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({
    baseURL: 'http://127.0.0.1:5184',
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console error');
  });
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'User ID' }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log In', exact: true }).click();
  await expect(page).toHaveURL(/\/analytics$/);

  async function verify([name, path, title], screenshot = false) {
    const responsePromise = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/analytics/' + name,
    );
    await page.goto('/analytics' + path);
    const response = await responsePromise;
    assert.equal(response.status(), 200);
    assert.equal(new URL(response.url()).port, '5184');
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    const payload = await response.json();
    assert(
      !JSON.stringify(payload).includes(config.password),
      'A report contains the database password.',
    );
    assert.equal(payload.meta.asOf, '2026-10-24T15:00:00.000Z');
    const direct = new URL(response.url());
    direct.port = '3100';
    const directResponse = await fetch(direct, {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(directResponse.status, 200);
    const normalized = (data) =>
      JSON.parse(
        JSON.stringify(data, (key, value) =>
          key === 'nextCursor' && value ? '<present>' : value,
        ),
      );
    assert.deepEqual(
      normalized(await directResponse.json()),
      normalized(payload),
    );
    await expect(
      page.getByRole('heading', { name: title, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(/Local Analytics API/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Export', exact: true }),
    ).toBeDisabled();
    if (name === 'dashboard') {
      for (const [key, value] of Object.entries({
        totalObservations: 33,
        verified: 5,
        awaitingReview: 15,
        expertReferrals: 6,
        confirmedDiagnoses: 2,
      }))
        assert.equal(payload[key], value);
      await expect(
        page.getByRole('link', { name: /Total observations/ }),
      ).toContainText(String(payload.totalObservations));
    }
    if (name === 'filters') {
      assert.equal(payload.options.estates.length, 2);
      assert.equal(payload.options.divisions.length, 4);
      assert.equal(payload.options.diseases.length, 3);
    }
    if (screenshot) {
      await page.screenshot({
        path: resolve(output, name + '.png'),
        fullPage: true,
        animations: 'disabled',
      });
      console.log(
        name,
        response.status(),
        'proxied body matches database backend; screenshot saved',
      );
    }
    return page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
      graphics: document.querySelectorAll('svg[role="img"], canvas').length,
      tables: document.querySelectorAll('table').length,
      wide: [...document.querySelectorAll('main *')]
        .filter(
          (element) => element.getBoundingClientRect().right > innerWidth + 1,
        )
        .slice(0, 8)
        .map((element) => element.getAttribute('class')),
    }));
  }

  for (const route of pages) await verify(route, true);
  for (const width of [1440, 1280, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const results = [];
    for (const route of pages) results.push(await verify(route));
    const overflow = results.flatMap((result, index) =>
      result.document > result.viewport
        ? [pages[index][0] + ':' + result.document]
        : [],
    );
    console.log(
      JSON.stringify({
        width,
        pages: results.length,
        overflow,
        elements: results.flatMap((result) =>
          result.document > result.viewport ? result.wide : [],
        ),
      }),
    );
    assert.deepEqual(overflow, []);
  }
  assert.deepEqual(errors, []);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/analytics/estates');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const filterDialog = page.getByRole('dialog', { name: 'Reporting filters' });
  await filterDialog.getByLabel('Sort by').selectOption('totalObservations');
  await filterDialog.getByLabel('Sort direction').selectOption('desc');
  const sortedEstates = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/v1/analytics/estates' &&
      url.searchParams.get('direction') === 'desc'
    );
  });
  await filterDialog.getByRole('button', { name: 'Apply filters' }).click();
  const sorted = await (await sortedEstates).json();
  assert.deepEqual(
    sorted.rows.map((row) => row.totalObservations),
    [17, 16],
  );
  const estateTable = page.getByRole('table', { name: 'Estate overview' });
  await expect(estateTable.getByRole('row').nth(1)).toContainText(
    sorted.rows[0].name,
  );
  await estateTable.getByRole('link', { name: sorted.rows[0].name }).click();
  await expect(page).toHaveURL(/\/analytics\/divisions\?.*estateId=est-01/);
  await page.goto('/analytics/filters');
  await page.getByLabel('Estate', { exact: true }).selectOption('est-02');
  assert.deepEqual(
    await page
      .getByLabel('Division', { exact: true })
      .locator('option')
      .evaluateAll((options) => options.map((option) => option.value)),
    ['', 'div-03', 'div-04'],
  );
  const comparisons = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/v1/analytics/suspected-vs-confirmed' &&
      url.searchParams.has('from')
    );
  });
  await page.goto(
    '/analytics/suspected-vs-confirmed?period=custom&from=2026-10-21&to=2026-10-21&diseaseId=disease-01',
  );
  const comparison = await (await comparisons).json();
  assert.equal(comparison.confirmedDiagnoses, 1);
  assert.equal(comparison.trend.buckets[0].suspected, 0);
  await expect(
    page.getByRole('heading', {
      name: 'Suspected vs Confirmed Disease Trends',
      level: 1,
    }),
  ).toBeVisible();
  console.log(
    'Estate sorting and drill-down, dependent division options, and independent confirmation date verified in Edge.',
  );

  const delayed = '**/api/v1/analytics/estates?*';
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(delayed, async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/analytics/estates?period=7');
    await expect(
      page.getByRole('status').filter({ hasText: 'Loading Analytics report' }),
    ).toHaveCount(1);
  } finally {
    release();
  }
  await expect(
    page.getByRole('table', { name: 'Estate overview' }),
  ).toBeVisible();
  await page.unroute(delayed);
  const tamper = (url) =>
    url.pathname === '/api/v1/analytics/bottlenecks' &&
    url.searchParams.has('cursor');
  await page.route(tamper, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('cursor', 'invalid-practice-cursor');
    return route.continue({ url: url.href });
  });
  await page.goto('/analytics/bottlenecks');
  const rejectedCursor = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/v1/analytics/bottlenecks' &&
      response.status() === 400,
  );
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  assert.equal((await rejectedCursor).status(), 400);
  await expect(page.getByRole('alert')).toContainText(
    'Invalid or expired report cursor',
  );
  await page.unroute(tamper);
  await page.getByRole('button', { name: 'Load latest snapshot' }).click();
  await expect(page.getByText('Page 1', { exact: true })).toBeVisible();
  console.log(
    'Loading state verified with a delayed real response; altered cursor produced a real 400 and the UI returned to page 1.',
  );
  await new Promise((resolve) => setTimeout(resolve, 1250));
  const after = await dbEvidence();
  assert(
    after.sessions.some(
      (session) =>
        session.usename === 'tealeaf_analytics_runtime' &&
        session.last_completed_transaction,
    ),
  );
  assert(after.observationsScans > before.observationsScans);
  console.log('Live backend runtime sessions:', after.sessions);
  console.log(
    'PostgreSQL observation table scans:',
    before.observationsScans,
    'to',
    after.observationsScans,
  );
} finally {
  await browser?.close();
  await client.end();
}
