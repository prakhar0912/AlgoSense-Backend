# Fault tolerance in AlgoSense

AlgoSense combines fallback behavior, controlled retries, dependency checks, and
database protections to handle failures. This document describes measures present
in the code and deployment configuration, including their practical limits.

## The three core protections

- **Cache failures fall back to PostgreSQL.** Problem reads can continue when
  cache access fails. A failed cache fill does not discard a successful database
  result. See [a cache-backed problem lookup](../src/use-cases/user/getProblemById.ts).
- **Retryable jobs use exponential backoff.** The evaluation queue allows five
  total attempts, with configured retry delays of 5, 10, 20, and 40 seconds.
  Queue rate limits or dependency pauses can delay execution further. See
  [evaluation queue settings](../src/infrastructure/queue/bullmq/evaluationQueue.ts).
- **Final results and rating updates use a database transaction.** The worker
  saves the completed submission, ratings, and profile submission history together.
  An error rolls back that transaction instead of committing a partial update.
  See [the worker](../src/infrastructure/queue/bullmq/worker.ts) and
  [transaction helper](../src/infrastructure/data-access/client.ts).

## Additional protections

### 1. Automatic worker pause and recovery

The worker checks PostgreSQL and its main and blocking Redis connections.

- After **three consecutive failed dependency checks**, it pauses new job consumption.
- After **two consecutive successful checks**, it starts or resumes processing
  when the probe controls that paused/stopped state.
- Pausing new consumption does not cancel jobs already in progress.

The consecutive-check thresholds avoid repeatedly pausing and resuming after a
single brief connection failure. A worker paused independently by an operator is
not automatically resumed merely because dependencies become healthy.

Source: [worker health probe](../src/infrastructure/health-probes/workerProbe.ts).

### 2. Dependency-aware health probes

The API and worker expose separate endpoints:

| Endpoint | What it checks |
| --- | --- |
| `/startupz` | The listener has started |
| `/livez` | The process can respond, independently of database/Redis health |
| `/readyz` | Startup, shutdown state, dependency health, and local readiness |

Dependency checks run every five seconds without overlapping. Readiness becomes
false if the most recent completed check is at least fifteen seconds old.
PostgreSQL health queries have a two-second timeout, and failed query connections
are discarded rather than returned to the pool for reuse.

Kubernetes readiness probes allow Services to avoid unready API pods. Keeping
liveness independent prevents a database outage from causing unnecessary
application restart loops. Worker readiness also reflects whether it is running
and not paused.

Sources: [shared probe](../src/infrastructure/health-probes/probe.ts),
[API readiness](../src/infrastructure/health-probes/restApiProbe.ts), and
[database check](../src/infrastructure/health-probes/dependency/checkDatabase.ts).

### 3. Graceful shutdown

On `SIGTERM` or `SIGINT`, processes mark themselves as shutting down and stop
probe timers before closing resources.

- The API closes its HTTP listeners before closing PostgreSQL and Redis resources.
- The worker awaits `worker.close()` before closing its database pool and queue
  connection, keeping dependencies available while active jobs finish.
- The worker health listener stays available during that drain and closes afterward.
- Independent resource cleanup uses `Promise.allSettled`, so one failure does not
  prevent attempts to close other resources.
- Shutdown handlers guard against duplicate execution.

Compose and Kubernetes supply termination grace periods. Shutdown still has to
finish within those periods to avoid a forced termination.

Sources: [API shutdown](../src/server.ts),
[worker shutdown](../src/infrastructure/queue/bullmq/worker.ts),
[Compose](../compose.yaml), and [Kubernetes workloads](../k8s/application.example.yaml).

### 4. Overload protection

The project limits how quickly work can enter and leave the queue:

| Control | Current setting |
| --- | --- |
| Submission requests | Two per user per 60 seconds |
| Worker concurrency | Up to five active jobs per worker |
| Worker processing-rate limiter | Five job starts per 60 seconds |

The submission limiter returns a rate-limit error with retry information when a
user exceeds the allowance. If its Redis dependency fails, it rejects the request
as unavailable rather than silently allowing unlimited submissions.

Sources: [submission limit](../src/infrastructure/rate-limiting/rate-limiter-flexible/submissionRateLimiter.ts),
[limiter failure handling](../src/infrastructure/rate-limiting/rate-limiter-flexible/userRateLimiter.ts),
and [worker limits](../src/infrastructure/queue/bullmq/worker.ts).

### 5. Provider-aware error handling

The OpenRouter request helper distinguishes rate limits, retryable failures, and
permanent errors. The worker responds differently to each:

- Provider rate limits use `Retry-After` when available. The worker applies a
  queue rate limit and reschedules through BullMQ's rate-limit path. The fallback
  delay is 60 seconds, with a minimum delay of one second.
- Ordinary retryable failures use the configured exponential backoff.
- Non-retryable provider errors and missing required users/problems become
  `UnrecoverableError` failures, avoiding pointless repeated attempts.
- Started attempts are capped at 20, including protection against repeatedly
  rate-limited executions.
- AI responses are validated before they are used to save final results.

Permanent/exhausted failures trigger an attempt to save the submission's failure
reason and timestamp. A database failure can prevent that final status write;
the handler logs the error rather than guaranteeing it was persisted.

Sources: [OpenRouter handling](../src/infrastructure/utils/logic/askJev.ts),
[worker error handling](../src/infrastructure/queue/bullmq/worker.ts), and
[failure persistence](../src/infrastructure/data-access/submissionDAO.ts).

### 6. Submission state guards

At worker entry, a submission can be moved to `evaluating` only when its database
status is `pending` or `evaluating`. Already completed or failed submissions are
skipped. Failure recording similarly only changes a pending/evaluating row, so
it cannot overwrite a completed result with a late failure.

These are useful state protections, but they are not an exactly-once processing
guarantee: concurrent duplicate executions can both observe an evaluating row.

Source: [`updateStatus()` and `markFailed()`](../src/infrastructure/data-access/submissionDAO.ts).

### 7. Row-level locking for concurrent evaluations

The worker obtains the user's row with `SELECT ... FOR UPDATE` inside the final
results transaction. Jobs updating the same user therefore serialize their score
updates, helping prevent one evaluation from overwriting another's rating changes.

This complements transaction atomicity: the transaction groups the writes, while
the row lock coordinates competing updates to the same user.

Sources: [user row lock](../src/infrastructure/data-access/userDAO.ts) and
[worker transaction](../src/infrastructure/queue/bullmq/worker.ts).

### 8. Bounded waits for Redis and database health checks

Cache and submission rate-limit Redis clients use:

```text
connectTimeout: 1,000 ms
commandTimeout: 1,000 ms
maxRetriesPerRequest: 1
enableOfflineQueue: false
```

These settings help failures surface promptly instead of accumulating commands
while Redis is offline. PostgreSQL pool acquisition also has a two-second
connection timeout, in addition to the health-query timeout described above.

These are specific dependency settings, not a universal deadline for every
database query or AI request.

Sources: [cache connection](../src/infrastructure/cache/redisConnection.ts),
[rate-limit connection](../src/infrastructure/rate-limiting/rate-limiter-flexible/userRateLimiter.ts),
and [PostgreSQL pool](../src/infrastructure/data-access/client.ts).

### 9. Persistent data and process recovery

Compose uses named volumes for PostgreSQL data and queue Redis data. Queue Redis
enables AOF persistence with `appendfsync everysec`. Its `noeviction` policy
prevents Redis from automatically evicting queue keys under memory pressure,
although writes can then fail when memory is exhausted.

Long-running Compose services use `restart: unless-stopped`, allowing recovery
after process exits. A Compose health check reports health but does not by itself
restart an unhealthy container. Kubernetes additionally defines liveness probes,
three API replicas, two worker replicas, and rolling-update settings.

ARFC Redis is deliberately rebuildable: it starts cold after recreation and
reloads its Functions. Application reads can fall back to PostgreSQL during that
period.

Sources: [Compose](../compose.yaml),
[application deployments](../k8s/application.example.yaml), and
[cache configuration](../k8s/cache/redis.conf).

### 10. Startup and migration gating

Compose waits for PostgreSQL health before running migrations. The API and worker
wait for successful migration completion and healthy PostgreSQL/queue Redis before
starting. This avoids beginning normal processing against an uninitialized schema.

Cache Redis loads its Function library on startup, and its health check verifies
the expected function exists. The API does not require cache health to start,
because cache reads have a database fallback.

For Kubernetes, the documented release flow explicitly waits for the migration
Job before applying the application workloads; applying a Job and Deployment
together would not provide that ordering.

Sources: [Compose dependencies](../compose.yaml),
[cache loader](../k8s/cache/load-functions.sh), and
[migration release flow](../k8s/README.md#release-order-and-migrations).

## Scope of these protections

These measures improve resilience but do not make the bundled deployment fully
highly available. PostgreSQL and queue Redis are single instances in Compose and
the optional Kubernetes dependency manifests. Persistent volumes are not backups,
and AOF `everysec` does not promise zero data loss on a crash.

Database writes and Redis operations also remain separate systems. The measures
above do not make submission creation/enqueueing or database mutation/cache
invalidation a single atomic operation.
