import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Client } from 'pg';
import { PG_MIGRATE_LOCK_ID, runner } from 'node-pg-migrate';

const testUrl = process.env.MIGRATIONS_TEST_DATABASE_URL;
const describePostgres = testUrl ? describe : describe.skip;
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../../../../migrations/', import.meta.url));
const initial = '1796342400000_initial-schema';
const search = '1796342400001_problem-search';
const quietLogger = { debug() {}, info() {}, warn() {}, error() {} };

describePostgres('database migrations on isolated PostgreSQL databases', () => {
  let admin: Client;
  let client: Client | undefined;
  let databaseName: string;
  let databaseUrl: string;

  beforeAll(async () => {
    admin = new Client({ connectionString: testUrl!, connectionTimeoutMillis: 5_000 });
    await admin.connect();
    const version = await admin.query<{ server_version_num: string }>('SHOW server_version_num');
    expect(Number(version.rows[0]!.server_version_num)).toBeGreaterThanOrEqual(180000);
  });

  beforeEach(async () => {
    databaseName = `algosense_migration_test_${randomUUID().replaceAll('-', '')}`;
    const connection = new URL(testUrl!);
    connection.pathname = `/${databaseName}`;
    databaseUrl = connection.toString();
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
    await client.connect();
  });

  afterEach(async () => {
    try {
      await client?.end();
    } finally {
      client = undefined;
      // Cleanup is restricted to the unique database created by this test.
      if (databaseName && /^algosense_migration_test_[0-9a-f]{32}$/.test(databaseName)) {
        await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      }
    }
  });

  afterAll(async () => {
    await admin?.end();
  });

  function migrate(options: Partial<Parameters<typeof runner>[0]> = {}) {
    return runner({
      databaseUrl,
      dir: migrationsDir,
      direction: 'up',
      schema: 'public',
      migrationsSchema: 'public',
      migrationsTable: 'pgmigrations',
      checkOrder: true,
      singleTransaction: true,
      verbose: false,
      logger: quietLogger,
      ...options,
    });
  }

  function withFixture(kind: 'success' | 'failure') {
    const fixtureDir = fileURLToPath(new URL(`./fixtures/migrations/${kind}/`, import.meta.url));
    return {
      dir: [migrationsDir, fixtureDir].map(path => `${path.replaceAll('\\', '/').replace(/\/$/, '')}/*.sql`),
      useGlob: true,
    };
  }

  async function legacySchema(includeSearch = false) {
    for (const name of includeSearch ? [initial, search] : [initial]) {
      const sql = await readFile(`${migrationsDir}/${name}.sql`, 'utf8');
      await client!.query(sql.split('-- Down Migration')[0]!);
    }
  }

  async function seedUser() {
    await client!.query(`
      INSERT INTO public.users
        (id, email, email_notifications_enabled, role, banned, created_at, email_verified)
      VALUES ('auth0|migration-test', 'migration@example.test', false, 'user', false,
        '2026-12-04T00:00:00Z', true)
    `);
    return (await client!.query('SELECT * FROM public.users')).rows;
  }

  async function history() {
    return (await client!.query<{ name: string; run_on: Date }>(
      'SELECT name, run_on FROM public.pgmigrations ORDER BY id',
    )).rows;
  }

  it('creates the schema, UUID defaults, constraints, and search indexes on an empty database', async () => {
    expect((await migrate()).map(migration => migration.name)).toEqual([initial, search]);
    expect((await history()).map(row => row.name)).toEqual([initial, search]);
    const enums = await client!.query(`
      SELECT enumlabel FROM pg_enum JOIN pg_type ON pg_type.oid = enumtypid
      WHERE typname = 'difficulty_enum' ORDER BY enumsortorder
    `);
    expect(enums.rows.map(row => row.enumlabel)).toEqual(['easy', 'medium', 'hard', 'expert']);
    await seedUser();
    const problem = await client!.query<{ id: string }>(`
      INSERT INTO public.problems
        (title, description, difficulty, approaches, evaluation_criteria, rating, slug)
      VALUES ('Two Sum', 'Find two numbers', 'easy', '{}', '{}', 1, 'two-sum') RETURNING id
    `);
    expect(problem.rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await expect(client!.query(`
      INSERT INTO public.submissions (problem_id, user_id, submitted_at, user_input, status)
      VALUES ('00000000-0000-0000-0000-000000000000', 'auth0|migration-test',
        '2026-12-04T00:00:00Z', 'An explanation', 'pending')
    `)).rejects.toMatchObject({ code: '23503' });
    const indexes = await client!.query('SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1', ['public']);
    expect(indexes.rows.map(row => row.indexname)).toEqual(expect.arrayContaining([
      'submissions_user_submitted_idx', 'submissions_user_problem_idx', 'submissions_status_idx',
      'users_active_created_at_id_idx', 'problems_active_title_id_idx',
      'problems_active_title_trgm_idx', 'problems_active_slug_trgm_idx',
    ]));
    expect(indexes.rows.find(row => row.indexname === 'problems_active_title_trgm_idx')?.indexdef)
      .toMatch(/USING gin .*lower.*title.*gin_trgm_ops.*WHERE \(deleted_at IS NULL\)/);
  });

  it('skips applied migrations and preserves data and history on repeat runs', async () => {
    await migrate();
    const users = await seedUser();
    const applied = await history();
    expect(await migrate()).toEqual([]);
    expect((await client!.query('SELECT * FROM public.users')).rows).toEqual(users);
    expect(await history()).toEqual(applied);
  });

  it('adopts an initial-schema-only database and applies missing search support without losing rows', async () => {
    await legacySchema();
    const users = await seedUser();
    await migrate({ fake: true, file: initial });
    expect((await history()).map(row => row.name)).toEqual([initial]);
    expect((await migrate()).map(migration => migration.name)).toEqual([search]);
    expect((await client!.query('SELECT * FROM public.users')).rows).toEqual(users);
    expect((await client!.query("SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'")).rowCount).toBe(1);
  });

  it('records only explicitly selected baselines and still executes a future pending migration', async () => {
    await legacySchema(true);
    const users = await seedUser();
    await migrate({ ...withFixture('success'), fake: true, file: initial });
    await migrate({ ...withFixture('success'), fake: true, file: search });
    expect((await history()).map(row => row.name)).toEqual([initial, search]);
    expect((await client!.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'migration_probe'`)).rowCount).toBe(0);
    expect((await migrate(withFixture('success'))).map(migration => migration.name))
      .toEqual(['1796342400002_add-probe']);
    const user = (await client!.query('SELECT * FROM public.users')).rows[0]!;
    expect(user).toEqual({ ...users[0], migration_probe: null });
  });

  it('rolls back pending DDL and history after a failure, then allows a corrected run', async () => {
    await expect(migrate(withFixture('failure'))).rejects.toThrow();
    expect(await history()).toEqual([]);
    const tables = await client!.query(`SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename IN ('users', 'problems', 'submissions')`);
    expect(tables.rowCount).toBe(0);
    expect((await client!.query("SELECT typname FROM pg_type WHERE typname = 'difficulty_enum'")).rowCount).toBe(0);
    await migrate(withFixture('success'));
    expect((await history()).map(row => row.name)).toEqual([initial, search, '1796342400002_add-probe']);
  });

  it('rejects a concurrent runner while its advisory lock is held and succeeds after release', async () => {
    await client!.query('SELECT pg_advisory_lock($1)', [PG_MIGRATE_LOCK_ID]);
    try {
      await expect(migrate()).rejects.toThrow('Another migration is already running');
      expect((await client!.query("SELECT to_regclass('public.pgmigrations') AS history")).rows[0]!.history).toBeNull();
    } finally {
      await client!.query('SELECT pg_advisory_unlock($1)', [PG_MIGRATE_LOCK_ID]);
    }
    expect((await migrate()).map(migration => migration.name)).toEqual([initial, search]);
  });

  it('reverts and reapplies search indexes but refuses to drop the initial schema', async () => {
    await migrate();
    const users = await seedUser();
    await migrate({ direction: 'down' });
    expect((await history()).map(row => row.name)).toEqual([initial]);
    expect((await client!.query("SELECT to_regclass('public.problems_active_title_trgm_idx') AS idx")).rows[0]!.idx).toBeNull();
    expect((await client!.query("SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'")).rowCount).toBe(1);
    await expect(migrate({ direction: 'down' })).rejects.toThrow();
    expect((await client!.query('SELECT * FROM public.users')).rows).toEqual(users);
    expect((await history()).map(row => row.name)).toEqual([initial]);
    expect((await migrate()).map(migration => migration.name)).toEqual([search]);
  });

  it('runs the installed CLI with connection settings supplied by the environment', async () => {
    const args = ['node_modules/node-pg-migrate/bin/node-pg-migrate.js', 'up', '--migrations-dir', 'migrations', '--schema', 'public'];
    const options = { cwd: root, env: { ...process.env, DATABASE_URL: databaseUrl, PGSSLMODE: 'disable' } };
    const firstRun = await promisify(execFile)(process.execPath, args, options);
    expect(firstRun.stdout).toContain('Migrations complete!');
    const repeatRun = await promisify(execFile)(process.execPath, args, options);
    expect(repeatRun.stdout).toContain('No migrations to run!');
    expect((await history()).map(row => row.name)).toEqual([initial, search]);
  }, 15_000);
});
