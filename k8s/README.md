# Kubernetes configuration

The application and worker receive separate environment configuration, matching
`src/config/keys.ts` and `src/config/worker-keys.ts`. Both also receive the shared
PostgreSQL/queue Redis configuration from `src/config/database-keys.ts`. The base
also deploys a separate Redis for adaptive caching; only the application receives
its `CACHE_REDIS_HOST` and `CACHE_REDIS_PORT` settings.

Kubernetes does not read Compose-style `env_file` entries. The repository-root
`kustomization.yaml` centralizes every ConfigMap and Secret generator. It also
includes the namespace and cache Redis resources. `k8s/kustomization.yaml`
contains only API/worker resources and their image patch. Their `envFrom`
entries use the stable resource names created by the root bundle. The two
stages are independent because Kustomize cannot import an ancestor directory
as a base from inside that directory tree.

| Workload | ConfigMaps | Secrets |
| --- | --- | --- |
| Application | `algosense-database-config`, `algosense-application-config` | `algosense-database-secrets`, `algosense-application-secrets` |
| Worker | `algosense-database-config`, `algosense-worker-config` | `algosense-database-secrets`, `algosense-worker-secrets` |
| Migration Job | `algosense-database-config` | `algosense-database-secrets` |
| Optional PostgreSQL | `PGUSER` and `PGDATABASE` from `algosense-database-config` | `PGPASSWORD` from `algosense-database-secrets` |
| Cache Redis | Hashed server configuration, bootstrap script, and Lua function ConfigMaps | None; internal access is restricted by NetworkPolicy |

The worker receives no application/Auth0 credentials, and the application receives
no OpenRouter credentials.

## Environment placeholders

Kubernetes and Docker Compose share the `env/` directory at the repository root.
For each missing file, copy its adjacent `.example` template, remove the
`.example` suffix, and fill in the values. Keep existing files intact.
Apply the root `kustomization.yaml` before the application stage to create the
ConfigMaps and Secrets. All paths in this table are relative to the repository root.

| Configuration | Local input |
| --- | --- |
| Shared database/queue settings | `env/.env.database` |
| Database password | `env/.env.database.secrets` |
| Application settings | `env/.env.application` |
| Application credentials | `env/.env.application.secrets` |
| Worker settings | `env/.env.worker` |
| Worker credentials | `env/.env.worker.secrets` |

Local environment files and `.local/` are ignored by Git. Sensitive values are
generated as Secrets, while non-sensitive values become ConfigMaps. Rendered
manifests contain Secret data; handle them as deployment credentials.

`LOAD_TEST` is separate in the application and worker files because it controls
different behavior: the application disables MCP, and the worker uses evaluation
fixtures. The application validator requires its additional test credentials when
that setting is enabled.

## Supply application images at deployment time

`application.example.yaml` intentionally contains no API/worker `image` fields or
image pull policy. Supply images through the ignored deployment-time patch before
applying it. Kubernetes requires a container image for new pods.

Create the `k8s/.local/` directory, then create `k8s/.local/images.patch.yaml`
with the following content. Replace the value with your published application
image. Your deployment system can generate this file instead:

```yaml
- op: add
  path: /spec/template/spec/containers/0/image
  value: your-registry/algosense-backend:your-version
```

The Kustomize patch targets both Deployments. Both processes use the same backend
image and different commands. Separate patch targets can be used if different
image references are needed. Configure `imagePullSecrets` through your deployment
system if your registry requires credentials. Also set the same immutable image
tag in `jobs/migrate.yaml`; that standalone Job is deliberately excluded from the
application bundle. Configure its `imagePullSecrets` too for a private registry.

Render the completed configuration without printing generated Secrets:

```powershell
kubectl kustomize . | Out-Null
kubectl kustomize k8s | Out-Null
```

Do not apply `application.example.yaml` directly. The application build requires
the local image patch. The root infrastructure bundle requires the six local
environment files but does not require an application image patch. There are
only two Kustomizations: root infrastructure/configuration and `k8s/` application.
Environment-file ConfigMaps and Secrets use stable names to support the
separately applied database example.
Cache-specific ConfigMaps use content hashes and update their workload references
automatically. After changing environment-file inputs, reapply and restart the
Deployments so their processes receive the new values:

```powershell
kubectl apply -k .
if ($LASTEXITCODE -ne 0) { throw "Infrastructure apply failed" }
kubectl -n algosense rollout restart deployment/algosense-api deployment/algosense-worker
```

## Release order and migrations

Build/push a new image, then set its tag in both `.local/images.patch.yaml` and
`jobs/migrate.yaml`. The image contains the production `node-pg-migrate` dependency
and root `migrations/` SQL files. PostgreSQL must be version 18+ for `uuidv7()`.

From the repository root, provision the namespace and configuration/cache without
updating API/worker:

```powershell
kubectl apply -k .
if ($LASTEXITCODE -ne 0) { throw "Infrastructure apply failed" }
```

For the bundled PostgreSQL and queue Redis, apply `dependencies.example.yaml`
when first provisioning them or changing their definitions, then wait for readiness:

```powershell
kubectl apply -f k8s/dependencies.example.yaml
if ($LASTEXITCODE -ne 0) { throw "Dependency apply failed" }
kubectl -n algosense rollout status statefulset/postgres --timeout=300s
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL is not ready" }
kubectl -n algosense rollout status statefulset/redis --timeout=300s
if ($LASTEXITCODE -ne 0) { throw "Queue Redis is not ready" }
```

Skip those dependency commands for externally provisioned services. Existing
databases initialized with the old SQL scripts require the one-time
[baseline adoption](../documentation/database-migrations.md#existing-databases)
before their first normal migration Job. No live database is baselined automatically.

Run migrations separately. `generateName` creates a fresh Job per invocation, so
use `create`, not `apply`. The migration runner tracks which files already ran:

```powershell
$migrationJob = kubectl create -f k8s/jobs/migrate.yaml -o name
if ($LASTEXITCODE -ne 0) { throw "Migration Job creation failed" }
kubectl -n algosense wait --for=condition=complete $migrationJob --timeout=660s
if ($LASTEXITCODE -ne 0) {
  kubectl -n algosense logs $migrationJob
  throw "Migration failed or timed out; application rollout stopped"
}
kubectl -n algosense logs $migrationJob

# Only execute after migrations succeed.
kubectl apply -k k8s
if ($LASTEXITCODE -ne 0) { throw "Application apply failed" }
kubectl -n algosense rollout status deployment/redis-cache --timeout=300s
if ($LASTEXITCODE -ne 0) { throw "Cache rollout failed" }
kubectl -n algosense rollout status deployment/algosense-api --timeout=300s
if ($LASTEXITCODE -ne 0) { throw "API rollout failed" }
kubectl -n algosense rollout status deployment/algosense-worker --timeout=300s
if ($LASTEXITCODE -ne 0) { throw "Worker rollout failed" }
```

The Job has no automatic retries, a ten-minute deadline, and one-day retention.
Inspect a failed Job before retrying; keep the runner's advisory locking enabled.
The Job does not need Redis, Auth0, OpenRouter, or mounted SQL ConfigMaps.
Do not put it in either Kustomization: applying a Job alongside Deployments
does not wait for that Job before starting those Deployments.

Old application pods may remain active during migrations. Use additive schema
changes first and remove obsolete columns only after older code has drained.

## Dedicated cache Redis

`cache/redis-cache.yaml` is included by the root Kustomization. It creates the internal
`redis-cache:6379` Service and a single-replica `redis-cache` Deployment using
`redis:8-alpine`. The existing `redis` endpoint remains for BullMQ and rate
limiting. Add the cache connection settings to `env/.env.application`:

```dotenv
CACHE_REDIS_HOST=redis-cache
CACHE_REDIS_PORT=6379
```

Use a hostname without a `redis://` prefix. Kustomize includes these settings in
`algosense-application-config`, which only the API consumes. Do not put them in
`.env.database` or the worker environment. After changing `.env.application`, run
`kubectl apply -k .` from the repository root and restart
`deployment/algosense-api` so the process reads the updated environment.

The cache uses the following configuration:

- `maxmemory 256mb`, with a pod memory request of `256Mi` and limit of `512Mi`.
  The remaining memory allows for clients, allocator overhead, and process RSS.
  Application cache entry capacities are still configured in TypeScript, not by
  `maxmemory`; size them with room for values, linked metadata, and ghost history.
- `maxmemory-policy noeviction`. Native Redis eviction must not remove individual
  top-level hashes belonging to the adaptive cache's coordinated structures.
- Snapshots and AOF disabled. Cache values, history, and statistics start fresh on
  a Redis restart. No PVC or default StorageClass is needed for the cache pod.
- One replica with `Recreate` updates. Adding independent replicas behind this
  Service would split values and policy state; it does not configure Redis
  replication or failover. Replacement causes a brief cold-cache period, during
  which the current read use cases fall back to PostgreSQL.
- A non-root container, a read-only root filesystem, and an `emptyDir` at `/data`.

The root Kustomization packages `src/infrastructure/cache/adaptiveCache.lua`
directly alongside the Redis configuration and bootstrap script. All source
paths are within the repository root, so default file-loading restrictions work.
Render from a full repository checkout; no generated Lua copy, `--load-restrictor`
override, deployment Job, or backend image change is required.

The Redis container's `postStart` hook runs `cache/load-functions.sh`. It waits
for its own Redis process, then executes `FUNCTION LOAD REPLACE` from the mounted
Lua source. Loading occurs on every container start and fails the hook if the
library is invalid. An ordinary init container could not load this library
because Redis would not yet be running. Startup and readiness probes require
`adaptive_cache_v7_execute` to be registered; liveness checks `PING`.

Changes to the Lua source, bootstrap script, or `cache/redis.conf` change the
generated ConfigMap names and trigger a cache Deployment replacement on the next
`kubectl apply -k .` from the repository root.
That replacement starts with an empty cache. Applying the
same content again does not replace the cache pod. Inspect it with:

```powershell
kubectl -n algosense get pods -l app.kubernetes.io/component=redis-cache
kubectl -n algosense exec deployment/redis-cache -- redis-cli --raw FUNCTION LIST LIBRARYNAME adaptive_cache_v7
kubectl -n algosense exec deployment/redis-cache -- redis-cli INFO memory
```

The Service has no public port or Ingress. The cache NetworkPolicy permits TCP
6379 only from API pods in the same namespace. It requires a CNI that enforces
NetworkPolicy. The current cache client supports unauthenticated host/port
connections; using an authenticated or TLS endpoint requires updating that client.
Existing additional NetworkPolicies must also permit API-to-cache egress.

## PostgreSQL and queue Redis

The base expects existing PostgreSQL and queue Redis endpoints. For external services,
edit `PGHOST`, `REDIS_HOST`, and the other shared values in `env/.env.database`.
The current queue Redis client configuration supports host/port; TLS, password, and
Sentinel support require application changes before using endpoints needing them.

For the optional single-instance setup, use `PGHOST=postgres` and `REDIS_HOST=redis`
in `env/.env.database`. Apply infrastructure with `kubectl apply -k .` from the
repository root, then:

```powershell
kubectl apply -f k8s/dependencies.example.yaml
```

The database example retains the PostgreSQL/queue Redis images and requires a default
StorageClass. Each dependency has one instance; increasing its replica count alone
does not configure replication or failover. PostgreSQL creates the database/user;
the migration Job creates and updates the schema. The old `algosense-db-init`
ConfigMap and init-script volume are no longer used. Existing PVCs are preserved.

## Public routing

`ingress.example.yaml` is optional and is not included in the base. Replace its
Ingress class and hostnames, provide the `algosense-tls` TLS Secret, and configure
your controller for MCP streaming and the correct trusted proxy headers. Match
the hostnames to the public URLs in `env/.env.application`.

Before exposing MCP over HTTPS, align the current verifier's derived HTTP audience
with `MCP_PUBLIC_URL` and the configured Auth0 MCP audience. That application
change is independent of these environment-file mappings.
