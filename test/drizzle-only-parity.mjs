import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { AppModule } from '../dist/app.module.js';
import { ANALYTICS_REPOSITORY } from '../dist/analytics/application/analytics.repository.js';
import { AnalyticsReportsService } from '../dist/analytics/application/analytics-reports.service.js';
import { DrizzleAnalyticsRepository } from '../dist/analytics/infrastructure/drizzle-analytics.repository.js';
import { FixtureAnalyticsRepository } from '../dist/analytics/infrastructure/fixture-analytics.repository.js';
import { DRIZZLE_CONNECTION } from '../dist/database/drizzle.connection.js';

const reports = [
  'dashboard',
  'estates',
  'divisions',
  'observations',
  'diseases',
  'suspected-vs-confirmed',
  'bottlenecks',
  'filters',
  'freshness',
];
const prefix = '/api/v1/analytics/';
const dashboard = {
  totalObservations: 33,
  verified: 5,
  awaitingReview: 15,
  confirmedDiagnoses: 2,
};
const protectedValues = new Set();
const evidence = [];
const sourceScope = { kind: 'local-practice-postgres' };

function checkSubject(subject) {
  assert(
    ['tealeaf_p5_reference', 'tealeaf_p5_fresh', 'tealeaf_p5_clone'].includes(
      subject.database,
    ),
  );
  assert(
    Number.isInteger(subject.port) &&
      subject.port >= 1024 &&
      subject.port <= 65535,
  );
  assert(![3000, 3100, 5184, 5432].includes(subject.port));
  assert(/^[a-f0-9]{64}$/.test(subject.runtime));
}

async function start(orm, subject, apps) {
  if (orm !== 'fixture') checkSubject(subject);
  Object.assign(process.env, {
    NODE_ENV: 'development',
    ANALYTICS_DATA_SOURCE: orm === 'fixture' ? 'fixture' : 'postgres',
    ANALYTICS_DB_ENABLED: orm === 'fixture' ? 'false' : 'true',
    ANALYTICS_DB_HOST: '127.0.0.1',
    ANALYTICS_DB_PORT: String(subject.port),
    ANALYTICS_DB_NAME: subject.database,
    ANALYTICS_DB_USER: 'tealeaf_p5_reader',
    ANALYTICS_DB_PASSWORD: subject.runtime,
    ANALYTICS_DB_TIMEOUT_MS: '500',
    ANALYTICS_DB_POOL_SIZE: '4',
  });
  delete process.env.ANALYTICS_DB_PASSWORD_FILE;
  delete process.env.ANALYTICS_POSTGRES_ORM;
  if (orm === 'drizzle') process.env.ANALYTICS_POSTGRES_ORM = orm;
  const app = await NestFactory.create(AppModule, {
    logger: false,
    abortOnError: false,
  });
  apps.push(app);
  await app.listen(0, '127.0.0.1');
  return {
    app,
    url: await app.getUrl(),
    repository: app.get(ANALYTICS_REPOSITORY),
    service: app.get(AnalyticsReportsService),
    drizzle: app.get(DRIZZLE_CONNECTION),
  };
}

function scan(text) {
  assert(
    [...protectedValues].every((value) => !text.includes(value)),
    'Known protected value matched (redacted)',
  );
}

async function request(server, path) {
  const response = await fetch(server.url + path, {
    headers: { 'x-correlation-id': 'phase6-parity' },
    signal: AbortSignal.timeout(8000),
  });
  const media = response.headers.get('content-type')?.split(';')[0];
  assert.equal(media, 'application/json', path);
  const text = await response.text();
  scan(text);
  return { status: response.status, media, body: JSON.parse(text) };
}

async function restartCursor(subject, path) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), '--restart-probe'],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  try {
    const response = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(
        () => reject(new Error('Restart probe timed out')),
        12000,
      );
      child.stdout.on('data', (data) => {
        output += data;
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code) return reject(new Error('Restart probe failed'));
        try {
          resolve(JSON.parse(output));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(JSON.stringify({ subject, path }));
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

export async function verifyFullParity(
  targets,
  baselineFile,
  output,
  liveSecrets = [],
  controlDisposableDatabase,
) {
  for (const secret of [
    ...liveSecrets,
    ...targets.flatMap(({ admin, migrator, runtime }) => [
      admin,
      migrator,
      runtime,
    ]),
  ])
    if (/^[0-9a-f]{64}$/.test(secret)) protectedValues.add(secret);
  const apps = [];
  const [a, b, c] = targets;
  let admin;
  const originalDirectory = process.cwd();
  await mkdir(output, { recursive: true });
  try {
    const jobs = [
      ['A2', 'drizzle', a, DrizzleAnalyticsRepository],
      ['B1', 'drizzle', b, DrizzleAnalyticsRepository],
      ['C1', 'drizzle', c, DrizzleAnalyticsRepository],
      ['F1', 'fixture', a, FixtureAnalyticsRepository],
    ];
    const instances = [];
    for (const [id, orm, target, ctor] of jobs) {
      const instance = await start(orm, target, apps);
      assert(instance.repository instanceof ctor);
      if (orm !== 'drizzle')
        await assert.rejects(
          instance.drizzle.readOnly(async () => 1),
          /disabled or not initialized/,
        );
      instances.push(instance);
      console.log(id, instance.url, ctor.name);
    }
    const [a2, b1, c1, f1] = instances;
    const baseline = JSON.parse(await readFile(baselineFile, 'utf8'));
    const compare = async (path, status) => {
      const bodies = await Promise.all(
        [a2, b1, c1].map((app) => request(app, path)),
      );
      assert.equal(bodies[0].status, status, path);
      if (baseline[path] && !path.includes('cursor=')) {
        const body = JSON.parse(
          JSON.stringify(bodies[0].body, (key, value) =>
            key === 'nextCursor' && typeof value === 'string'
              ? '<opaque cursor>'
              : value,
          ),
        );
        if (body.error?.correlationId)
          body.error.correlationId = baseline[path].body.error.correlationId;
        assert.deepEqual(
          { status, body },
          baseline[path],
          'Phase 7 response: ' + path,
        );
      }
      for (const body of bodies.slice(1))
        assert.deepEqual(body, bodies[0], path);
      evidence.push({
        path: path.replace(/([?&]cursor=)[^&]*/, '$1<opaque>'),
        status,
        adapters: 4,
      });
      return bodies[0].body;
    };
    for (const root of ['/analytics/', prefix])
      for (const name of reports) {
        const path = root + name;
        const body = await compare(path, 200);
        assert.equal((await request(f1, path)).status, 200);
        if (path === '/analytics/dashboard') assert.deepEqual(body, dashboard);
        if (path === prefix + 'dashboard') {
          for (const [key, value] of Object.entries(dashboard))
            assert.equal(body[key], value);
          assert.equal(body.expertReferrals, 6);
          assert.equal(body.reviewed, 18);
          assert.equal(body.flagged, 6);
          assert.equal(body.reviewRatePercent, (18 / 33) * 100);
          assert.equal(body.flagRatePercent, (6 / 33) * 100);
          assert.deepEqual(body.countsByStatus, {
            submitted: 8,
            resubmitted: 1,
            in_review: 6,
            verified: 5,
            flagged: 6,
            correction_requested: 1,
            referred: 6,
          });
        }
        if (path === prefix + 'estates')
          assert.deepEqual(
            body.rows
              .map(({ totalObservations }) => totalObservations)
              .sort((a, b) => a - b),
            [16, 17],
          );
        if (path === prefix + 'divisions')
          assert.deepEqual(
            body.rows
              .map(({ totalObservations }) => totalObservations)
              .sort((a, b) => a - b),
            [8, 8, 8, 9],
          );
        if (path === prefix + 'diseases')
          assert.deepEqual(
            body.rows.map(({ suspected }) => suspected),
            [11, 11, 11],
          );
        if (path === prefix + 'bottlenecks')
          assert.equal(body.waitingOverSevenDays, 15);
        if (path === prefix + 'freshness')
          assert.deepEqual(body.summary, {
            total: 3,
            fresh: 1,
            delayed: 1,
            unknown: 1,
          });
      }
    const rawCases = [
      ['estates?sort=verified&direction=desc', 200],
      [
        'divisions?estateId=est-02&divisionId=div-04&sort=awaitingReview&direction=asc',
        200,
      ],
      ['divisions?divisionId=div-04&diseaseId=disease-107', 200],
      ['divisions?estateId=est-01&divisionId=div-04', 400],
      ['estates?estateId=unknown', 403],
      ['estates?estateId=unknown%27', 403],
      ['divisions?divisionId=unknown', 403],
      ['diseases?diseaseId=unknown', 400],
      ['dashboard?scope=authorized', 400],
      ['dashboard?period=7&period=30', 400],
      ['observations?query=div-04&granularity=week', 200],
      ['observations?period=7&granularity=day', 200],
      ['observations?period=90&granularity=month', 200],
      ['observations?period=custom&from=2025-10-21&to=2025-10-21', 200],
      ['observations?period=custom&from=2026-02-30&to=2026-03-01', 400],
      ['diseases?diseaseId=disease-107', 200],
      [
        'suspected-vs-confirmed?period=custom&from=2026-10-21&to=2026-10-21',
        200,
      ],
      ['filters?statuses=submitted,resubmitted&measure=both', 200],
      ['filters?statuses=&measure=confirmed', 200],
      ['filters?measure=suspected', 200],
      ['filters?statuses=verified,verified', 400],
      ['dashboard?version=missing', 409],
      ['bottlenecks?limit=0', 400],
      ['bottlenecks?limit=101', 400],
      ['freshness?version=missing', 400],
    ];
    for (const [path, status] of rawCases) await compare(prefix + path, status);
    for (const [name, key] of [
      ['bottlenecks', 'queue'],
      ['suspected-vs-confirmed', 'diagnoses'],
    ]) {
      const path = prefix + name + '?limit=1';
      const first = await compare(path, 200);
      const cursor = encodeURIComponent(first[key].nextCursor);
      assert(first[key].nextCursor);
      const second = await compare(path + '&cursor=' + cursor, 200);
      assert.notEqual(second[key].rows[0].id, first[key].rows[0].id);
      await compare(path + '&period=7&cursor=' + cursor, 400);
      await compare(path + '&cursor=invalid', 400);
      await restartCursor(b, path + '&cursor=' + cursor);
    }
    for (const scope of [
      sourceScope,
      { kind: 'authorized', estateIds: ['est-02'] },
      { kind: 'authorized', estateIds: ['est-02'], divisionIds: ['div-04'] },
      { kind: 'authorized', estateIds: [] },
    ]) {
      for (const method of ['readDashboard', 'readReports']) {
        const expected = await a2.repository[method]({ scope });
        for (const server of [b1, c1])
          assert.deepEqual(
            await server.repository[method]({ scope }),
            expected,
          );
      }
      for (const name of reports) {
        const baseline = await a2.service.read(name, {}, scope);
        for (const server of [b1, c1])
          assert.deepEqual(
            await server.service.read(name, {}, scope),
            baseline,
          );
      }
    }
    const restrictedOptions = await b1.service.read(
      'filters',
      {},
      {
        kind: 'authorized',
        estateIds: ['est-02'],
        divisionIds: ['div-04'],
      },
    );
    assert.deepEqual(
      restrictedOptions.options.estates.map(({ id }) => id),
      ['est-02'],
    );
    assert.deepEqual(
      restrictedOptions.options.divisions.map(({ id }) => id),
      ['div-04'],
    );
    const narrowed = {
      kind: 'authorized',
      estateIds: ['est-02'],
      divisionIds: ['div-04'],
    };
    for (const server of [a2, b1, c1]) {
      const dataset = await server.repository.readReports({ scope: narrowed });
      assert.deepEqual(
        dataset.estates.map(({ id }) => id),
        ['est-02'],
      );
      assert.deepEqual(
        dataset.divisions.map(({ id }) => id),
        ['div-04'],
      );
      assert.equal(dataset.observations.length, 8);
      await assert.rejects(server.repository.readReports({}), { status: 403 });
      for (const query of [{ estateId: 'est-01' }, { divisionId: 'div-03' }])
        await assert.rejects(
          server.service.read('divisions', query, narrowed),
          { status: 403 },
        );
    }
    console.log(
      'API',
      evidence.length,
      'comparisons; 44 scoped interface and service cases per PostgreSQL mode',
    );

    const read = b1.drizzle.readOnly.bind(b1.drizzle);
    const identity = await read(
      async (tx) =>
        (
          await tx.execute(sql`
      SELECT pg_backend_pid() pid, current_setting('transaction_isolation') isolation,
        current_setting('transaction_read_only') readonly,
        to_char(${'2026-10-24T18:29:59.123456Z'}::timestamptz at time zone 'UTC','SS.US') fraction,
        (${'2026-10-24T18:29:59.999999Z'}::timestamptz at time zone 'Asia/Colombo')::date::text before_day,
        (${'2026-10-24T18:30:00.000000Z'}::timestamptz at time zone 'Asia/Colombo')::date::text at_day
    `)
        ).rows[0],
    );
    assert.deepEqual(identity, {
      pid: identity.pid,
      isolation: 'repeatable read',
      readonly: 'on',
      fraction: '59.123456',
      before_day: '2026-10-24',
      at_day: '2026-10-25',
    });
    const oldReport = await b1.repository.readReports({ scope: sourceScope });
    const oldPage = (await request(b1, prefix + 'bottlenecks?limit=1')).body;
    admin = new pg.Pool({
      host: '127.0.0.1',
      port: b.port,
      database: b.database,
      user: 'tealeaf_p5_admin',
      password: b.admin,
    });
    admin.on('error', () => {});
    const {
      rows: [target],
    } = await admin.query('SELECT current_database() db');
    assert.equal(target.db, 'tealeaf_p5_fresh');
    const original = oldReport.estates[0];
    let firstQuery = true;
    try {
      b1.drizzle.readOnly = (load) =>
        read((tx) =>
          load(
            new Proxy(tx, {
              get(obj, key) {
                if (key === 'execute')
                  return async (...args) => {
                    const result = await obj.execute(...args);
                    if (firstQuery) {
                      firstQuery = false;
                      await admin.query(
                        'UPDATE analytics_source.estates SET name=$1 WHERE id=$2',
                        ['Phase 6 disposable marker', original.id],
                      );
                    }
                    return result;
                  };
                return Reflect.get(obj, key);
              },
            }),
          ),
        );
      assert.deepEqual(
        await b1.repository.readReports({ scope: sourceScope }),
        oldReport,
      );
      b1.drizzle.readOnly = read;
      const stale = await request(
        b1,
        prefix +
          'bottlenecks?limit=1&cursor=' +
          encodeURIComponent(oldPage.queue.nextCursor),
      );
      assert.equal(stale.status, 400);
    } finally {
      b1.drizzle.readOnly = read;
      await admin.query(
        'UPDATE analytics_source.estates SET name=$1 WHERE id=$2',
        [original.name, original.id],
      );
    }
    const failure = async () => {
      const r = await request(b1, prefix + 'dashboard');
      assert.equal(r.status, 503);
      assert.deepEqual(r.body, {
        error: {
          code: 'ANALYTICS_UNAVAILABLE',
          message: 'The local Analytics database report is unavailable.',
          correlationId: 'phase6-parity',
        },
      });
    };
    for (const bad of [sql`SELECT 1/0`, sql`SELECT pg_sleep(2)`]) {
      b1.drizzle.readOnly = (load) =>
        read(async (tx) => {
          await tx.execute(bad);
          return load(tx);
        });
      await failure();
      b1.drizzle.readOnly = read;
      const pid = await read(
        async (tx) =>
          (await tx.execute(sql`SELECT pg_backend_pid() pid`)).rows[0].pid,
      );
      assert.notEqual(pid, identity.pid);
      assert.equal((await request(b1, prefix + 'dashboard')).status, 200);
    }
    const phase61 = true;
    const terminate = (pid, state) =>
      admin.query(
        `SELECT pg_terminate_backend(pid, 5000) AS terminated
         FROM pg_stat_activity
         WHERE pid=$1 AND datname=current_database()
         AND usename='tealeaf_p5_reader'
         AND application_name='tealeaf-analytics-drizzle' AND state=$2`,
        [pid, state],
      );
    if (phase61) {
      const pool = b1.drizzle.active;
      const applicationPid = process.pid;
      const listenerCounts = [];
      const recordRelease = (_error, client) => {
        listenerCounts.push(client.listenerCount('error'));
      };
      pool.on('release', recordRelease);
      for (let attempt = 1; attempt <= 10; attempt++) {
        let failedPid;
        let termination = Promise.resolve({ rows: [] });
        b1.drizzle.readOnly = () =>
          read(async (tx) => {
            const { rows } = await tx.execute(sql`SELECT pg_backend_pid() pid`);
            failedPid = rows[0].pid;
            termination = terminate(failedPid, 'idle in transaction');
            await termination;
            // The production transaction must fail even between statements.
            await new Promise((resolve) => setTimeout(resolve, 150));
            return { partial: true };
          });
        try {
          await failure();
        } finally {
          b1.drizzle.readOnly = read;
        }
        assert.ok(failedPid);
        assert.deepEqual((await termination).rows, [{ terminated: true }]);
        assert.equal(process.pid, applicationPid);
        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);
        const pid = await read(async (tx) => {
          const { rows } = await tx.execute(sql`SELECT pg_backend_pid() pid`);
          return rows[0].pid;
        });
        assert.notEqual(pid, failedPid);
        const recovered = await request(b1, '/analytics/dashboard');
        assert.equal(recovered.status, 200);
        assert.deepEqual(recovered.body, dashboard);
        console.log(
          'P6-01',
          attempt,
          '/ 10: HTTP 503 -> 200, app PID',
          applicationPid,
          'PostgreSQL PID',
          failedPid,
          '->',
          pid,
          'pool',
          [pool.totalCount, pool.idleCount, pool.waitingCount].join('/'),
        );
      }
      assert.ok(listenerCounts.length >= 20);
      assert.ok(listenerCounts.every((count) => count === 1));
      pool.off('release', recordRelease);
      console.log(
        'Checked-out error listener removed on',
        listenerCounts.length,
        'releases; only the pool listener remained',
      );

      let termination = Promise.resolve({ rows: [] });
      b1.drizzle.readOnly = () =>
        read(async (tx) => {
          const { rows } = await tx.execute(sql`SELECT pg_backend_pid() pid`);
          const pid = rows[0].pid;
          const pending = tx.execute(
            sql`SELECT pg_sleep(10) /* phase61-active */`,
          );
          termination = (async () => {
            for (let check = 0; check < 30; check++) {
              const active = await admin.query(
                `SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state='active'
               AND datname=current_database() AND query LIKE '%phase61-active%'`,
                [pid],
              );
              if (active.rowCount) return terminate(pid, 'active');
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            throw new Error('The active PostgreSQL query was not observed.');
          })();
          await Promise.all([pending, termination]);
        });
      try {
        await failure();
        assert.deepEqual((await termination).rows, [{ terminated: true }]);
        assert.equal(process.pid, applicationPid);
      } finally {
        b1.drizzle.readOnly = read;
      }
      assert.equal((await request(b1, prefix + 'dashboard')).status, 200);
      console.log(
        'Active query terminated: HTTP 503 -> 200, same application PID',
      );
      if (controlDisposableDatabase) {
        let stopped = Promise.resolve();
        b1.drizzle.readOnly = () =>
          read(async (tx) => {
            await tx.execute(sql`SELECT pg_backend_pid()`);
            stopped = controlDisposableDatabase(b, 'stop');
            await stopped;
            await tx.execute(sql`SELECT 1`);
          });
        try {
          await failure();
          await stopped;
          b1.drizzle.readOnly = read;
          await Promise.all([failure(), failure()]);
          assert.equal((await request(a2, prefix + 'dashboard')).status, 200);
        } finally {
          b1.drizzle.readOnly = read;
          await controlDisposableDatabase(b, 'start');
        }
        assert.equal(process.pid, applicationPid);
        assert.deepEqual(
          (await request(b1, '/analytics/dashboard')).body,
          dashboard,
        );
        console.log(
          'Disposable server stop: in-flight and new reads HTTP 503, independent database HTTP 200, restored database HTTP 200',
        );
      }
    }
    try {
      if (process.env.PHASE8_UNUSED_REPRODUCTION === 'true') {
        b1.drizzle.readOnly = (load) =>
          read(async (tx) => {
            const {
              rows: [session],
            } = await tx.execute(sql`SELECT pg_backend_pid() pid`);
            await admin.query('ALTER ROLE tealeaf_p5_reader NOLOGIN');
            await admin.query('SELECT pg_terminate_backend($1)', [session.pid]);
            return load(tx);
          });
      } else {
        await admin.query('ALTER ROLE tealeaf_p5_reader NOLOGIN');
        await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname=current_database() AND usename='tealeaf_p5_reader'
          AND application_name='tealeaf-analytics-drizzle' AND state='idle'`);
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await failure();
    } finally {
      b1.drizzle.readOnly = read;
      await admin.query('ALTER ROLE tealeaf_p5_reader LOGIN');
    }
    assert.equal((await request(b1, prefix + 'dashboard')).status, 200);
    const closed = createServer();
    await new Promise((done) => closed.listen(0, '127.0.0.1', done));
    const closedPort = closed.address().port;
    await new Promise((done) => closed.close(done));
    await assert.rejects(
      start('drizzle', { ...b, port: closedPort }, apps),
      /Could not initialize the local Drizzle connection/,
    );
    console.log(
      'Read-only snapshot, mutation invalidation, restart cursor, microseconds, timeout and idle-session outage recovery passed',
    );

    await writeFile(
      join(output, 'api.json'),
      JSON.stringify(evidence, null, 2),
    );
  } finally {
    process.chdir(originalDirectory);
    for (const app of apps.reverse()) {
      try {
        await app.close();
      } catch {
        /* startup failed before opening a pool */
      }
    }
    await admin?.end();
  }
}

if (process.argv[2] === '--restart-probe') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const { subject, path } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const apps = [];
  try {
    console.log(
      JSON.stringify(
        await request(await start('drizzle', subject, apps), path),
      ),
    );
  } finally {
    for (const app of apps.reverse()) await app.close();
  }
}
