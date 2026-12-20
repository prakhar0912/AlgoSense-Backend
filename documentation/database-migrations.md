# Database migrations

Root-level `migrations/` is the schema history for both fresh and existing
databases. `node-pg-migrate` is a production dependency, and the Docker runtime
copies the directory to `/app/migrations`. The API and worker never run migrations
on startup; a separate command or Kubernetes Job runs them before rollout.

## Local commands

Use PostgreSQL 18+ because the initial schema uses `uuidv7()`. Configure
`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, and `PGDATABASE`, or `DATABASE_URL`.
The CLI loads the root `.env` through the installed `dotenv` dependency; shell
environment variables take precedence. An explicit `DATABASE_URL` takes
precedence over individual `PG*` variables, so use one connection configuration.
No API, Redis, Auth0, or OpenRouter settings are needed by the migration runner.

```powershell
npm run migrate:up
npm run migrate:create -- add-problem-updated-at
npm run migrate:down
```

`up` applies pending migrations in order. `down` reverts the latest applied
migration if it defines a down section. The initial-schema baseline is
intentionally irreversible: undoing it would remove application data.

The first migrations preserve the previous initialization schema:

- `1796342400000_initial-schema`: enums, users/problems/submissions, constraints,
  UUID defaults, and existing indexes.
- `1796342400001_problem-search`: `pg_trgm` and active-problem search indexes.

History is stored in `public.pgmigrations`, which is retained in PostgreSQL's
data volume. Rerunning `up` skips applied files. Do not edit, rename, delete, or
reorder an applied migration; write a new migration instead. The runner does not
compare checksums of old migration contents.

To inspect history using a PostgreSQL client:

```sql
SELECT name, run_on FROM public.pgmigrations ORDER BY id;
```

There is no `status` CLI command in the installed node-pg-migrate 9.0.1. Its
`up --dry-run` previews pending SQL but can still initialize the history table
and acquire an advisory lock; do not treat it as a strictly read-only check.

## Writing a migration

`migrate:create` creates a timestamp-prefixed SQL file. For example:

```sql
-- Up Migration
ALTER TABLE public.problems ADD COLUMN updated_at timestamptz;

-- Down Migration
ALTER TABLE public.problems DROP COLUMN updated_at;
```

Only `.sql` files belong directly in `migrations/`; keep notes and fixtures
elsewhere. A SQL file without a down section is explicitly irreversible.
Test an upgrade against representative data and consider the data loss involved
before using `down`. Deployment rollback does not automatically reverse schema
migrations; a forward fix is often preferable.

Normal CLI runs hold an advisory lock and combine pending migrations in one
transaction. Eligible DDL and migration-history writes roll back together on
failure. Keep locking enabled. Concurrent runs fail if another runner holds the
lock, allowing deployment orchestration to stop instead of racing schema changes.
Long data backfills should run in bounded batches separately from schema changes.
For operations such as `CREATE INDEX CONCURRENTLY`, which cannot run in a
transaction, use a separately reviewed JavaScript migration with
`pgm.noTransaction()` and plan recovery for partial execution.

During rolling updates the old API and worker can still be active. Add new
columns/tables first, deploy compatible code, migrate data, and remove old fields
in a later release. Back up important data before destructive migrations.

## Existing databases

Databases created using the previous `src/infrastructure/data-access/init/`
scripts already have schema objects but no migration history. Do not run the
initial-schema migration against them, reset their volumes, or fake every pending
migration. First compare the live schema with the baseline SQL (including column
types/defaults/nullability, enum labels, foreign keys, and indexes).

After confirming that the initial-schema baseline is already present, record
only that exact migration without executing its SQL:

```powershell
npm run migrate:up -- 1796342400000_initial-schema --fake
```

If both search indexes and `pg_trgm` already match the second baseline, also
record that exact migration:

```powershell
npm run migrate:up -- 1796342400001_problem-search --fake
```

If search initialization was never applied (as with the old Compose setup),
skip the second fake command. Run `npm run migrate:up` normally to create search
support and apply future pending migrations. Verify any partially initialized
objects before proceeding: `IF NOT EXISTS` does not validate an existing object's
definition. Schema drift must be reconciled before marking a baseline applied.

For a database accessible only inside Kubernetes, port-forward PostgreSQL and
run these local commands with its credentials, or use a separate one-time Job
from `k8s/jobs/migrate.yaml` whose command is:

```yaml
command:
  - npm
  - run
  - migrate:up
  - --
  - 1796342400000_initial-schema
  - --fake
```

Use a separate Job for the second baseline only if it was verified. Restore the
normal `migrate:up` command for releases. Baseline adoption is an explicit
operator action; normal deployments never fake migrations automatically.

## Docker Compose

For a fresh database, `docker compose up --build` runs the one-shot `migrate`
service after PostgreSQL is healthy. The API and worker wait for its successful
completion. PostgreSQL no longer mounts initialization SQL. Existing volumes
must complete baseline adoption first, including the initial-schema-only case
described above.

To adopt the first baseline on an old Compose database:

```powershell
docker compose up -d postgres
docker compose run --build --rm migrate npm run migrate:up -- 1796342400000_initial-schema --fake
docker compose run --rm migrate
docker compose up -d --build
```

The one-shot service and Kubernetes Job use the same image and command. Neither
needs an SQL bind mount or ConfigMap.

## Kubernetes releases

See [the release commands](../k8s/README.md#release-order-and-migrations).
Set the same unique published image tag in `k8s/.local/images.patch.yaml` and
`k8s/jobs/migrate.yaml`. Provision the namespace, configuration/cache, and
PostgreSQL first. From the repository root, `kubectl apply -k .` provisions the
namespace, generated configuration, and cache without starting API/worker.
Create a migration Job and wait for success; only then run `kubectl apply -k k8s`
to roll out API/worker. These two Kustomizations are independent; `-k k8s`
does not regenerate configuration or update cache Redis. Always apply the root
stage first when configuration changes. A failed or timed-out Job stops the release.

The Job uses `generateName`, so create it with `kubectl create -f`, not `apply`.
Finished Jobs expire after one day. SQL is read from the image, and credentials
come from the existing database ConfigMap/Secret. Use migration credentials with
the privileges required by the SQL, including creating the `pg_trgm` extension.

Changing environment files does not restart existing application pods by itself.
A new image tag triggers a rollout; for environment-only releases explicitly
restart API/worker after successful migrations.

## Verification

Migration integration tests create and drop only uniquely named test databases
on the supplied PostgreSQL server. Use an isolated PostgreSQL 18+ test instance
and a role allowed to create databases:

```powershell
$env:MIGRATIONS_TEST_DATABASE_URL = 'postgres://postgres:test-password@localhost:15432/postgres'
npm test -- src/infrastructure/data-access/integration-tests/migrations.integration.test.ts --runInBand
```

The suite is skipped when the test URL is absent. It verifies fresh setup,
repeat runs, existing-data baseline adoption, rollback after failure, and
concurrent-run protection. It does not use the application's configured database.

## References

- [node-pg-migrate CLI](https://salsita.github.io/node-pg-migrate/cli)
- [SQL migration format](https://salsita.github.io/node-pg-migrate/migrations/)
- [Kubernetes Jobs](https://kubernetes.io/docs/concepts/workloads/controllers/job/)
