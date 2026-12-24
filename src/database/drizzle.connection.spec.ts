import { Test } from '@nestjs/testing';
import { createServer } from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDatabaseConfig } from './database.config.js';
import { DatabaseModule } from './database.module.js';
import {
  DRIZZLE_CONNECTION,
  DRIZZLE_CONNECTION_CONFIG,
  DrizzleConnection,
} from './drizzle.connection.js';

describe('Drizzle connection foundation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('leaves the Drizzle pool inactive in fixture mode', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
    vi.stubEnv('ANALYTICS_POSTGRES_ORM', undefined);
    const module = await Test.createTestingModule({
      imports: [DatabaseModule],
    }).compile();
    try {
      await module.init();
      expect(module.get(DRIZZLE_CONNECTION_CONFIG)).toBeNull();
      const connection = module.get<DrizzleConnection>(DRIZZLE_CONNECTION);
      await expect(connection.readOnly(async () => 1)).rejects.toThrow(
        'disabled or not initialized',
      );
    } finally {
      await module.close();
    }
  });

  it('uses the existing configuration guard for explicit activation', () => {
    expect(readDatabaseConfig({ NODE_ENV: 'test' })).toBeNull();
    expect(() =>
      readDatabaseConfig({
        NODE_ENV: 'test',
        ANALYTICS_DB_ENABLED: 'true',
      }),
    ).toThrow('Set exactly one');
    expect(() =>
      readDatabaseConfig({
        NODE_ENV: 'test',
        ANALYTICS_DB_ENABLED: 'true',
        ANALYTICS_DB_HOST: 'example.invalid',
      }),
    ).toThrow('127.0.0.1');
    expect(() =>
      readDatabaseConfig({
        NODE_ENV: 'production',
        ANALYTICS_DB_ENABLED: 'true',
      }),
    ).toThrow('development or test');
  });

  it('sanitizes startup failure when explicitly selected', async () => {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No test port');
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    const config = readDatabaseConfig({
      NODE_ENV: 'test',
      ANALYTICS_DB_ENABLED: 'true',
      ANALYTICS_DB_PORT: String(address.port),
      ANALYTICS_DB_TIMEOUT_MS: '100',
      ANALYTICS_DB_PASSWORD: 'invalid-test-password',
    });
    const module = await Test.createTestingModule({ imports: [DatabaseModule] })
      .overrideProvider(DRIZZLE_CONNECTION_CONFIG)
      .useValue(config)
      .compile();
    try {
      await expect(module.init()).rejects.toEqual(
        new Error('Could not initialize the local Drizzle connection.'),
      );
    } finally {
      await module.get<DrizzleConnection>(DRIZZLE_CONNECTION).onModuleDestroy();
    }
  });
});

describe('Drizzle checked-out client lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['success', 'query error', 'connection loss'])(
    'releases exactly once and removes its listener after %s',
    async (scenario) => {
      const config = readDatabaseConfig({
        NODE_ENV: 'test',
        ANALYTICS_DB_ENABLED: 'true',
        ANALYTICS_DB_PASSWORD: 'unit-test-password',
      });
      if (!config) throw new Error('Expected database test configuration');
      const client = Object.assign(new pg.Client(), { release: vi.fn() });
      const query = vi
        .spyOn(client, 'query')
        .mockImplementation(async () => ({ rows: [] }));
      vi.spyOn(pg.Pool.prototype, 'query').mockImplementation(async () => ({
        rows: [
          {
            database: config.database,
            username: config.username,
            readOnly: 'on',
            version: '180007',
            elevated: false,
          },
        ],
      }));
      vi.spyOn(pg.Pool.prototype, 'connect').mockImplementation((callback) => {
        callback(undefined, client, client.release);
      });
      const end = vi
        .spyOn(pg.Pool.prototype, 'end')
        .mockImplementation(() => {});
      const connection = new DrizzleConnection(config);
      await connection.onModuleInit();
      try {
        const report = connection.readOnly(async () => {
          expect(client.listenerCount('error')).toBe(1);
          if (scenario === 'query error')
            throw new Error('private SQL failure');
          if (scenario === 'connection loss') {
            query.mockImplementationOnce(async () => {
              throw new Error('private rollback failure');
            });
            client.emit('error', new Error('private connection failure'));
            await new Promise((resolve) => setImmediate(resolve));
            throw new Error('private late report failure');
          }
          return 33;
        });
        if (scenario === 'success') {
          await expect(report).resolves.toBe(33);
        } else {
          await expect(report).rejects.toEqual(
            new Error('The local Drizzle database read failed.'),
          );
        }
        await new Promise((resolve) => setImmediate(resolve));
        expect(query).toHaveBeenCalledTimes(2);
        expect(client.release).toHaveBeenCalledExactlyOnceWith(
          scenario !== 'success',
        );
        expect(client.listenerCount('error')).toBe(0);
      } finally {
        await connection.onModuleDestroy();
      }
      expect(end).toHaveBeenCalledTimes(1);
    },
  );
});
