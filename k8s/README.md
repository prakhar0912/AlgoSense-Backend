# Kubernetes configuration

The application and worker receive separate environment configuration, matching
`src/config/keys.ts` and `src/config/worker-keys.ts`. Both also receive the shared
PostgreSQL/queue Redis configuration from `src/config/database-keys.ts`. The base
also deploys a separate Redis for adaptive caching; only the application receives
its `CACHE_REDIS_HOST` and `CACHE_REDIS_PORT` settings.

Kubernetes does not read Compose-style `env_file` entries. This folder uses
Kustomize generators to create ConfigMaps and Secrets from environment files.
Container `envFrom` entries refer to those generated resources.

| Workload | ConfigMaps | Secrets |
| --- | --- | --- |
| Application | `algosense-database-config`, `algosense-application-config` | `algosense-database-secrets`, `algosense-application-secrets` |
| Worker | `algosense-database-config`, `algosense-worker-config` | `algosense-database-secrets`, `algosense-worker-secrets` |
| Optional PostgreSQL | `PGUSER` and `PGDATABASE` from `algosense-database-config` | `PGPASSWORD` from `algosense-database-secrets` |
| Cache Redis | Hashed server configuration, bootstrap script, and Lua function ConfigMaps | None; internal access is restricted by NetworkPolicy |

The worker receives no application/Auth0 credentials, and the application receives
no OpenRouter credentials.

## Environment placeholders

From the repository root, copy the templates once, then fill in the destination
files. Preserve any existing local environment files.

| Template | Local input referenced by `kustomization.yaml` |
| --- | --- |
| `env/database.env.example` | `env/.env.database` |
| `env/database.secrets.env.example` | `env/.env.database.secrets` |
| `env/application.env.example` | `env/.env.application` |
| `env/application.secrets.env.example` | `env/.env.application.secrets` |
| `env/worker.env.example` | `env/.env.worker` |
| `env/worker.secrets.env.example` | `env/.env.worker.secrets` |

For example:

```powershell
Copy-Item k8s/env/database.env.example k8s/env/.env.database
Copy-Item k8s/env/database.secrets.env.example k8s/env/.env.database.secrets
Copy-Item k8s/env/application.env.example k8s/env/.env.application
Copy-Item k8s/env/application.secrets.env.example k8s/env/.env.application.secrets
Copy-Item k8s/env/worker.env.example k8s/env/.env.worker
Copy-Item k8s/env/worker.secrets.env.example k8s/env/.env.worker.secrets
```

Local environment files and `.local/` are ignored by Git. Sensitive values are
generated as Secrets, while non-sensitive values become ConfigMaps. Rendered
manifests contain Secret data; handle them as deployment credentials.

`LOAD_TEST` is separate in the application and worker files because it controls
different behavior: the application disables MCP, and the worker uses evaluation
fixtures. The application validator requires its additional test credentials when
that setting is enabled; the template comments identify those fields.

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
system if your registry requires credentials.

With `kubectl` installed, render and apply the completed configuration:

```powershell
kubectl kustomize k8s
kubectl apply -k k8s
kubectl -n algosense rollout status deployment/redis-cache
kubectl -n algosense rollout status deployment/algosense-api
kubectl -n algosense rollout status deployment/algosense-worker
```

Do not apply `application.example.yaml` directly. The Kustomize build requires the
six local environment files and the local image patch. Environment-file ConfigMaps
and Secrets use stable names to support the separately applied database example.
Cache-specific ConfigMaps use content hashes and update their workload references
automatically. After changing environment-file inputs, reapply and restart the
Deployments so their processes receive the new values:

```powershell
kubectl -n algosense rollout restart deployment/algosense-api deployment/algosense-worker
```

## Dedicated cache Redis

`cache/` is included by the base Kustomization. It creates the internal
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
`kubectl apply -k k8s` and restart `deployment/algosense-api` so the process reads
the updated environment.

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

Kustomize packages `src/infrastructure/cache/adaptiveCache.lua` directly through
the small Kustomization alongside that source file. Render from a full repository
checkout; no generated Lua copy, `--load-restrictor` override, deployment Job, or
backend image change is required.

The Redis container's `postStart` hook runs `cache/load-functions.sh`. It waits
for its own Redis process, then executes `FUNCTION LOAD REPLACE` from the mounted
Lua source. Loading occurs on every container start and fails the hook if the
library is invalid. An ordinary init container could not load this library
because Redis would not yet be running. Startup and readiness probes require
`adaptive_cache_v4_execute` to be registered; liveness checks `PING`.

Changes to the Lua source, bootstrap script, or `cache/redis.conf` change the
generated ConfigMap names and trigger a cache Deployment replacement on the next
`kubectl apply -k k8s`. That replacement starts with an empty cache. Applying the
same content again does not replace the cache pod. Inspect it with:

```powershell
kubectl -n algosense get pods -l app.kubernetes.io/component=redis-cache
kubectl -n algosense exec deployment/redis-cache -- redis-cli --raw FUNCTION LIST LIBRARYNAME adaptive_cache_v4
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

For the optional single-instance setup, keep the template's `postgres` and `redis`
hostnames. After applying the completed application configuration, create the SQL
ConfigMap from the repository's source files and apply the dependency resources:

```powershell
kubectl -n algosense create configmap algosense-db-init --from-file=001-schema.sql=src/infrastructure/data-access/init/1-schema.sql --from-file=002-problem-search.sql=src/infrastructure/data-access/init/2-problem-search.sql
kubectl apply -f k8s/dependencies.example.yaml
```

Application pods may stay unready while these dependencies initialize. The
database example retains the PostgreSQL/queue Redis images and requires a default
StorageClass. Each dependency has one instance; increasing its replica count alone
does not configure replication or failover. SQL initialization runs only for an
empty database directory.

## Public routing

`ingress.example.yaml` is optional and is not included in the base. Replace its
Ingress class and hostnames, provide the `algosense-tls` TLS Secret, and configure
your controller for MCP streaming and the correct trusted proxy headers. Match
the hostnames to the public URLs in `env/.env.application`.

Before exposing MCP over HTTPS, align the current verifier's derived HTTP audience
with `MCP_PUBLIC_URL` and the configured Auth0 MCP audience. That application
change is independent of these environment-file mappings.
