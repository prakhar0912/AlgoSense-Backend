# Adaptive Redis Functions cache

`RedisAdaptiveCache<V>` uses Redis 7+ Functions, hash-backed linked lists, hot
frequency buckets, and two ordered expiration queues. LRU and LFU each have a
fixed TTL duration. Scheduling or renewing an entry assigns
`deadline = Redis server time + partition TTL`.

A hit, value replacement, new fill, promotion, or demotion schedules/renews the
appropriate TTL. These are sliding idle TTLs, not a maximum value age: a frequently
accessed value can stay resident indefinitely. Continue invalidating on database
updates and soft deletes.

There is no global frequency-aging scan. Resident frequencies accumulate normally.
An expired LRU entry becomes a `b1` ghost; an expired LFU entry becomes a `b2`
ghost. Refilling a ghost lazily discounts its retained frequency using elapsed
time since its previous successful use/fill.

## Deploy the library

Set the cache endpoint explicitly. The loader does not read `.env` automatically
or fall back to the BullMQ `REDIS_HOST` settings.

```powershell
$env:CACHE_REDIS_HOST = 'redis-cache'
$env:CACHE_REDIS_PORT = '6379'
node src/infrastructure/cache/loadFunctions.mjs
```

Alternatively supply `CACHE_REDIS_URL` (`redis://` or `rediss://`, including ACL
credentials if needed). URL settings take precedence. Host/port mode supports
`CACHE_REDIS_USERNAME` and `CACHE_REDIS_PASSWORD`; use a `rediss://` URL for TLS.
Keep credentials in deployment secrets.

The loader uses `FUNCTION LOAD REPLACE` for `adaptive_cache_v4`, exits nonzero on
failure, and closes its connection. Deploy it before application traffic. A
deployment Job or bootstrap process must wait for Redis to accept connections.
An init container in the Redis pod cannot connect to the main Redis container
before that container starts. Load the library on every primary in Redis Cluster.

Functions persist/replicate with Redis data. An ephemeral Redis instance needs
the loader rerun after recreation. TypeScript compilation does not copy `.lua`
or `.mjs`, and the current backend image includes only compiled application files.
Package/mount `adaptiveCache.lua` and `loadFunctions.mjs` in the deployment runner,
with `ioredis` installed. The backend only needs the compiled TypeScript wrapper.

## Usage

```ts
import { Redis } from 'ioredis';
import { RedisAdaptiveCache } from './infrastructure/cache/index.js';

// Supply validated settings from your composition root.
const redis = new Redis({
  host: 'redis-cache',
  port: 6379,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 1_000,
  commandTimeout: 1_000,
});
redis.on('error', () => console.error('Cache Redis connection failed'));

type PublicProblem = { id: string; title: string };
const cache = new RedisAdaptiveCache<PublicProblem>(
  redis,
  'algosense:problems:public',
  {
    capacity: 1_000,
    lruTtlMs: 60_000,
    lfuTtlMs: 300_000,
    ghostHalfLifeMs: 300_000,
    cleanupBatchSize: 20,
  },
);

await cache.put('id:123', { id: '123', title: 'Two Sum' });
const problem = await cache.get('id:123'); // DTO | undefined; expired means miss
await cache.cleanupExpired(); // returns the number expired, at most 20
const stats = await cache.getStats(); // shared namespace counters and occupancy
console.log(stats.hitRate); // fraction in [0, 1]
await cache.delete('id:123'); // also forgets ghost history
await cache.clear(); // local v4 policy only; rotates its epoch

await redis.quit(); // the connection owner handles shutdown
```

Construct one cache per namespace/process and share the connection. Constructors
perform no I/O. Requests only call `FCALL adaptive_cache_v4_execute`; no library is
loaded on a read/write. Import `index.js` or `redisAdaptiveCache.js`.

## Options and defaults

| Option | Default | Meaning |
| --- | --- | --- |
| `capacity` | Required | Maximum resident entries, integer >= 2 |
| `initialLruRatio` | 0.3 | Initial LRU target ratio, between 0 and 1 |
| `promotionThreshold` | 3 | Minimum frequency for hot admission, integer >= 2 |
| `ghostCapacity` | `capacity` | Maximum entries in each ghost list |
| `lruTtlMs` | 60,000 | LRU lifetime from its latest scheduling/renewal |
| `lfuTtlMs` | 300,000 | LFU lifetime; must be >= LRU TTL |
| `ghostHalfLifeMs` | 300,000 | Each full idle period halves a refilled ghost's score |
| `cleanupBatchSize` | 20 | Maximum queued expirations per pass, integer 1..1,000 |
| `generationNamespace` | Cache namespace | Shared generation family for related detail/search/list caches; also determines the cluster hash tag |

Durations must be positive safe integers. Redis rejects a configuration whose TTL
would overflow a safe-integer deadline. All clients in a namespace must use the
same effective configuration, including the cleanup budget. Mismatches raise
`CACHE_CONFIG_MISMATCH`. `clear()` permits a configuration reset, but stop old
clients before resetting or use a new namespace.

`agingInterval` has been removed. Capacity counts entries, not bytes; ghost
metadata is additional and bounded independently.

## Generation tokens and invalidation

UUIDs are generated inside the class. Callers never supply a replacement
generation. `getWithToken(key, scope)` returns `{ value, token }` from one atomic
lookup; capture this before reading PostgreSQL. A hit can be returned immediately.
On a miss, `putIfToken(key, value, token, scope)` performs the comparison and fill
in one Function, returning false if invalidation or clear superseded the read.

```ts
const key = `id:${problemId}`;
const { value, token } = await problemCache.getWithToken(key);
if (value !== undefined) return value;

const problem = await problemDAO.findByIdForUsers(problemId);
if (!problem) throw new Error('Problem not found');
await problemCache.putIfToken(key, problem, token);
return problem;
```

After the database mutation commits:

```ts
await problemCache.invalidateProblem({
  id: updatedProblem.id,
  oldSlug: previousSlug,
  newSlug: updatedProblem.slug,
});
```

This atomically rotates `key:id:<id>`, the supplied old/new `key:slug:<slug>`
fields, and `scope:search`/`scope:list` to the same new generation. It completely
removes the affected local detail values, ghost histories, and policy/expiry
links. ID/slug tokens rotate even if their values do not exist. Other problem IDs
retain their generations. Omit absent slugs for creation/deletion as appropriate;
the writer must supply the old slug when a rename occurs.

`invalidate(key, scope)` rotates the chosen scope and removes the key locally.
`delete(key, scope)` also rotates that scope, preserving its existing boolean return
value for whether an unexpired resident was removed. `getGeneration(key, scope)`
provides the current opaque token without performing a value lookup or counting
a hit. It initializes missing generations atomically with HSETNX.
Scope defaults to `key`; pass the same scope used for token-aware reads/fills.
Passing `search` or `list` invalidates that entire collection scope, including
other query results, even if the supplied key is not resident.

For separate caches, give them the same `generationNamespace` and use explicit
collection scopes:

```ts
const searches = new RedisAdaptiveCache<PublicProblem[]>(redis, 'public-searches', {
  capacity: 500,
  generationNamespace: 'algosense:problem:public', // matches problemCache's family
});
const queryKey = JSON.stringify(['arrays', 1, 10]);
const read = await searches.getWithToken(queryKey, 'search');
// On miss, fetch the results, then:
await searches.putIfToken(queryKey, results, read.token, 'search');
```

Scope defaults to `key`. Use `search` for all problem searches and `list` for all
problem lists, with all result-affecting parameters in the logical key. Related
caches share the same Redis endpoint and family, while their capacity, policy,
statistics, and configuration remain independent. The existing `problemCache`
defaults its family to its own namespace (`algosense:problem:public`).

Collection generation changes need no scan or generation suffix in query keys:
each resident stores its generation stamp. Both `get()` and `getWithToken()`
validate that stamp before returning a value, removing obsolete local entries on
access. A generation-invalid entry in another cache may remain physically stored
until accessed, expired, or evicted, but cannot be returned as a valid hit.
Using a different scope for the same logical key discards its old scoped value.

Tokens include a cache-specific epoch and a shared-scope generation. Each rotation
combines the class-generated UUID with a Redis serial, so even an automatic replay
of the same command cannot make an earlier generation current again. Treat the
returned token as an opaque string. `clear()` rotates the local cache epoch;
captured fills fail afterward without invalidating other caches in the family.
A missing registry/epoch also rejects conditional fills instead of reinitializing
them from the supplied old token.

Value eviction, expiration, and ghost pruning remove resident stamps while
retaining the generation registry. Registry storage is O(T), where T includes
distinct registered logical keys and cache epochs; it is not bounded by resident
or ghost capacity and has no automatic reclamation. Validate IDs and account for
that memory. Scope rotation is O(1); problem invalidation touches at most three
detail aliases plus two collection fields. Existing O(K) bucket-insertion paths
still apply to accepted fills.

Ordinary `put()` is an unconditional write and cannot protect an earlier database
read from invalidation. Do not mix it with token-aware database fills. If Redis
token capture fails, fetch from PostgreSQL and skip the cache fill. Invalidations
still need reliable retry/outbox delivery after a database commit; Redis cannot
make that database transaction atomic with cache changes. These methods provide
invalidation, not in-flight request deduplication or stronger database snapshots.

## Statistics

Statistics are collected automatically inside the same atomic Redis Function as
each operation. Every backend pod using the same namespace contributes to the
same counters. Different namespaces (for example, problem details and searches)
have separate statistics. No extra request round trips or per-entry metric
records are added.

```ts
const stats = await problemSearchCache.getStats();
console.log({
  hitRatePercent: stats.hitRate * 100,
  requests: stats.gets,
  entries: stats.residentEntries,
  lruTarget: stats.lruTarget,
  lfuTarget: stats.lfuTarget,
  capacityEvictions: stats.lruEvictions + stats.lfuEvictions,
  expirations: stats.lruExpirations + stats.lfuExpirations,
});

await problemSearchCache.resetStats(); // resets counters for ALL clients in this namespace
```

`getStats()` returns an exported `RedisAdaptiveCacheStats` object:

| Fields | Meaning |
| --- | --- |
| `gets`, `hits`, `misses`, `hitRate` | Redis lookup outcomes; `gets = hits + misses`, rate is `hits / gets` (0 for no gets) |
| `lruHits`, `lfuHits` | Hit partition before any promotion; their sum is `hits` |
| `b1Misses`, `b2Misses`, `coldMisses` | Miss membership after requested-key expiration and bounded cleanup; their sum is `misses` |
| `expiredMisses` | Subset of misses where that get itself expired the requested resident; previously cleaned entries appear as ghost/cold misses |
| `puts`, `inserts`, `updates` | Fills versus replacements of existing unexpired values; ghost refills and expired replacements are inserts |
| `b1Restores`, `b2Restores`, `ghostDecays` | Ghost fills by source, and fills whose retained frequency actually decreased before adding the new use |
| `promotions`, `demotions` | LRU to LFU admissions and LFU to LRU replacements; hot frequency increments are not promotions |
| `lruEvictions`, `lfuEvictions` | Capacity removals by source partition, excluding expiration and explicit deletion |
| `lruExpirations`, `lfuExpirations` | All TTL removals actually processed, including requested entries, cleanup, and expired promotion victims |
| `ghostPrunes` | Old history discarded when either ghost list exceeds its limit |
| `deletes`, `deletedEntries` | Explicit delete calls and unexpired resident values removed; deleting a ghost or expired value does not increment `deletedEntries` |
| `cleanupCalls`, `cleanupExpiredEntries` | Explicit cleanup calls, and entries expired by ALL bounded queue passes (including get/put maintenance); requested-key/victim expiration is excluded from the latter |
| `bucketSearches`, `bucketSearchSteps` | Missing interior frequency-bucket searches and additional bucket-link advances inside their search loops |
| `residentEntries`, `lruEntries`, `lfuEntries`, `b1Entries`, `b2Entries`, `frequencyBuckets` | Current physically stored occupancy; expired or generation-invalid residents awaiting cleanup/access are included |
| `lruTarget`, `lfuTarget` | Current adaptive target sizes; these are policy targets, not strict partition limits |
| `capacity`, `ghostCapacity`, `promotionThreshold`, `lruTtlMs`, `lfuTtlMs`, `ghostHalfLifeMs`, `cleanupBatchSize` | Effective configuration |
| `oldestLruExpiryAtMs`, `oldestLfuExpiryAtMs` | Earliest queued partition deadlines, or 0 if empty; compare to `sampledAtMs` to detect overdue work without a scan |
| `sinceMs`, `sampledAtMs` | Counter-window start and snapshot time, in Unix milliseconds using the namespace's monotonic Redis clock; `sinceMs` is 0 before collection starts |

Snapshots are atomic and do not initialize policy state, clean entries, renew
TTLs, change frequencies, or count as cache lookups. Reading and resetting stats
take expected O(1) work in cache size because they access a fixed set of fields.
Ordinary operations add a bounded number of counter updates; their asymptotic
costs remain unchanged. Statistics use a fixed number of `stats:*` fields inside
the existing `state` hash, so they do not introduce new Redis keys.

`resetStats()` clears cumulative counters and starts a new window while preserving
values, configuration, adaptive targets, ghost history, and deadlines. `clear()`
also removes statistics and local policy state, but retains the shared generation
registry and rotates this cache's epoch. A reset
from any pod affects every client of that namespace. For interval rates without
resetting shared state, poll snapshots and calculate counter deltas; detect resets
using `sinceMs` and decreasing counters.

Reload the v4 Lua library before using this wrapper. V4 starts cold and does not
reconstruct traffic, values, or policy history from older layouts. These are Redis-side policy metrics; connection failures, JSON
decoding errors, database latency, response latency, and memory bytes require
application/Redis monitoring and are not represented as cache misses here.

## Expiration and renewal

Every resident belongs to exactly one expiration queue, `lru` or `lfu`, in
addition to its normal policy list. Within a partition, every scheduling event
uses the same TTL duration, so new deadlines can be appended in constant time.
Renewal first unlinks the existing expiration node, preventing stale duplicates.
Promotion resets the longer LFU TTL; demotion resets the shorter LRU TTL. A
demotion renews residency without updating `lastUsed`, because it is not a query.

The Redis Function reads `TIME` once. The namespace clock never moves backward,
preserving queue order if the server wall clock steps backward. Expiration uses
`deadline <= now`. Expired values are never returned or renewed as live values.

Each get/put first checks its requested key, then processes at most
`cleanupBatchSize` due queue heads across both partitions. If promotion encounters
an additional expired hot victim, it converts that victim to a ghost instead of
demoting/renewing it. Admission may be deferred if hot remains over its target.
This avoids walking an unbounded expiration backlog inside promotion.

Cleanup reconnects all policy/expiration links, removes the value/deadline, and
preserves frequency and `lastUsed` in `b1`/`b2`. When a ghost list overflows, its
oldest history and timestamp are forgotten. Expiration-generated ghost hits adjust
the adaptive LRU target just like capacity-eviction ghost hits.

Expired values that nobody accesses may stay physically allocated until a cleanup
pass. For idle cleanup, call `cleanupExpired()` periodically from your lifecycle
owner. A simple overlap-protected example is:

```ts
let maintenance: Promise<void> | undefined;
const timer = setInterval(() => {
  if (maintenance) return;
  maintenance = cache.cleanupExpired()
    .then(() => undefined)
    .catch(() => console.error('Cache expiration cleanup failed'))
    .finally(() => { maintenance = undefined; });
}, 1_000);
timer.unref();

// During shutdown, before closing this Redis connection:
clearInterval(timer);
await maintenance;
```

One pass processes one bounded batch; choose its cadence/budget for your workload.
A burst of C expirations still takes O(C) total work, spread across calls.
Bounded cleanup can temporarily leave expired metadata elsewhere in the cache;
capacity eviction may remove a live entry while other expired entries await cleanup.
Native Redis EXPIRE/HEXPIRE is not used: automatically removing linked metadata
fields would not reconnect neighboring pointers.

## Ghost popularity decay

New fills start at frequency one. Successful resident gets increment frequency;
replacements preserve frequency. Successful gets, fills, and replacements update
`lastUsed`. Expiration, capacity eviction, demotion, cleanup, and ghost misses do
not overwrite it.

On refill, `restore()` computes from the OLD timestamp:

```text
periods = floor(max(0, now - lastUsed) / ghostHalfLifeMs)
reduced = floor(storedFrequency / 2^periods)
newFrequency = reduced + 1
```

Very large period counts directly produce zero rather than overflowing
exponentiation. The entry initially enters LRU; promotion uses the reduced score
and still requires beating the weakest hot entry when hot is full.

This is inactivity-based decay on ghost refill, not the previous global-aging
policy. Resident scores do not decay. Frequent accesses/rapid ghost refills can
preserve historical popularity. A recent access updates the inactivity anchor;
it does not retroactively discount older accesses.

## Hash layout and complexity

Twenty-two keys are supplied explicitly. Twenty-one policy/stamp hashes use
`{generationNamespace}:v4:cache:<namespace>:<suffix>`; the shared registry uses
`{generationNamespace}:v4:generations`. The hash tag keeps the whole family in
one Redis Cluster slot. Entry IDs are fields,
including empty IDs; missing pointer fields are the only sentinels.

| Suffix | Contents |
| --- | --- |
| `data`, `freq`, `lastUsed` | JSON values, retained frequencies, last successful use times |
| `state` | Configuration, LRU target, logical clock, monotonic wall time, hot size, first/last bucket, fixed `stats:*` counters |
| `lists`, `prev`, `next` | Entry membership and links in LRU, b1/b2, or `hot:<frequency>` |
| `heads`, `tails`, `sizes` | Policy-list endpoints and counts |
| `bucketPrev`, `bucketNext`, `hotTime` | Hot frequency-bucket links and access-order metadata |
| `generations` | Shared scope generations, cache epochs, and an invalidation serial; retained independently of entry capacity |
| `entryTokens`, `entryScopes` | Resident generation stamps and the scope used to validate them |
| `expiresAt`, `expiryLists` | Resident deadline and expiration partition |
| `expiryPrev`, `expiryNext` | Independent expiration links |
| `expiryHeads`, `expiryTails` | Ordered expiration-queue endpoints |

Let C be resident capacity, G each ghost capacity, K hot bucket count, and B the
configured cleanup budget. Excluding JSON processing and network transfer:

| Operation | Expected metadata cost |
| --- | --- |
| Get/put without interior promotion | O(1 + B) |
| Cold/ghost promotion into a missing interior bucket | O(K + B) worst case |
| Explicit expiration cleanup | O(B) |
| Requested-key expiration or one capacity eviction | O(1) |
| Delete one entry | O(1) |
| Read/reset statistics | O(1) |
| Clear | O(C + G) |
| Resident frequency-aging scan | Removed |

For fixed B, ordinary request bookkeeping is expected O(1). Requests can also
expire the requested key and one promotion victim outside the queue batch.
Hash operations have real constant costs; benchmark latency at intended scale.

## Upgrade and integration

Deploy `adaptive_cache_v4` before backend pods using this wrapper. The automatic
`:v4:` layout starts a cold cache and isolates older v1/v2/v3 metadata. There is
no automatic migration. The loader replaces only the v4 library; `clear()` removes
only this cache's local hashes and rotates its epoch without clearing its family's
generation registry. Retire old libraries and namespace keys separately after old
clients have stopped.

Keep a separate cache Redis instance with `maxmemory-policy noeviction` and pod
memory headroom. Do not expire/modify metadata keys manually or introduce a
`keyPrefix` that changes the hash slot. Read operations update metadata and must
use FCALL on the primary, never FCALL_RO.

Redis errors and invalid JSON propagate for caller-controlled fallback. A cached
JSON null is distinct from a miss (`undefined`); generic types do not validate
decoded DTOs. Use the token-aware methods for stale-fill protection. Existing
ordinary get/put call sites are not automatically converted to this protocol. This implementation
does not add invalidation to database mutation use cases or install cleanup timers;
transactional worker reads remain on PostgreSQL.

## Verification

```powershell
npm test -- src/infrastructure/cache/tests/redisAdaptiveCache.unit.test.ts --runInBand

# Dedicated disposable Redis 7+ only: loads v1 reference and v4 libraries.
$env:CACHE_REDIS_TEST_URL = 'redis://127.0.0.1:16379'
npm test -- src/infrastructure/cache/tests/redisAdaptiveCache.integration.test.ts --runInBand
```

Integration tests are skipped without CACHE_REDIS_TEST_URL. They use unique
namespaces and remove their keys, never FLUSHDB/FLUSHALL/FUNCTION FLUSH. Tests
advance the namespace's monotonic clock to exercise real Lua deadline boundaries
without sleeps or a production fake-clock parameter. Coverage includes renewal,
promotion/demotion, bounded backlogs, ghost decay, pointer invariants, concurrent
clients, shared statistics and reset semantics, and non-expiring traces against
the old policy with global aging disabled.
