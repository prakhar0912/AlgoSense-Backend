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
An expired valid LRU entry becomes a `b1` ghost; an expired valid LFU entry becomes
a `b2` ghost. Invalidated residents instead enter a separate bounded `invalidated`
history list. Refilling any history lazily discounts its retained frequency using elapsed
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

The loader uses `FUNCTION LOAD REPLACE` for `adaptive_cache_v7`, exits nonzero on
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
await cache.clear(); // local v7 policy only; rotates its epoch

await redis.quit(); // the connection owner handles shutdown
```

Construct one cache per namespace/process and share the connection. Constructors
perform no I/O. Reads/writes call `FCALL adaptive_cache_v7_execute`; cross-cache
invalidation calls `adaptive_cache_v7_invalidate`. No library is loaded on a
read/write. Import `index.js` or `redisAdaptiveCache.js`.

## Options and defaults

| Option | Default | Meaning |
| --- | --- | --- |
| `capacity` | Required | Maximum resident entries, integer >= 2 |
| `initialLruRatio` | 0.3 | Initial LRU target ratio, between 0 and 1 |
| `promotionThreshold` | 3 | Minimum frequency for hot admission, integer >= 2 |
| `ghostCapacity` | `capacity` | Maximum entries in each normal ghost list, b1 and b2 |
| `invalidatedCapacity` | `capacity` | Maximum entries in the independent invalidation-history list, integer >= 1 |
| `lruTtlMs` | 60,000 | LRU lifetime from its latest scheduling/renewal |
| `lfuTtlMs` | 300,000 | LFU lifetime; must be >= LRU TTL |
| `ghostHalfLifeMs` | 300,000 | Each full idle period halves a refilled ghost's score |
| `cleanupBatchSize` | 20 | Maximum queued expirations per pass, integer 1..1,000 |
| `generationName` | Cache namespace | Redis hash tag only; the application must co-locate caches invalidated together |
| `invalidationMode` | `key` | `key`: epoch plus individual key generations; `cache`: epoch alone, with no per-query generation records |

Durations must be positive safe integers. Redis rejects a configuration whose TTL
would overflow a safe-integer deadline. All clients in a namespace must use the
same effective configuration, including the cleanup budget. Mismatches raise
`CACHE_CONFIG_MISMATCH`. `clear()` permits a configuration reset, but stop old
clients before resetting or use a new namespace. Invalidation mode is fixed once
the namespace is first used; even `clear()` cannot change it. Use a new namespace
to change between key and cache modes.

`agingInterval` has been removed. Capacity counts entries, not bytes; ghost
metadata is additional and bounded independently.

## Generation tokens and invalidation

UUIDs are generated inside the class. Callers never supply a replacement
generation. `getWithToken(key)` returns `{ value, token }` from one atomic
lookup; capture this before reading PostgreSQL. A hit can be returned immediately.
On a miss, `putIfToken(key, value, token)` performs the comparison and fill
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

Each logical cache owns its generation registry. Different namespaces remain
independent even when they use the same `generationName`. Clients using the same
namespace and generationName share the same logical cache across application
processes; creating a new JavaScript object does not create a new physical cache.

`RedisAdaptiveCache` has no problem-specific invalidation method. After a database
mutation commits, supply the affected namespaces explicitly:

```ts
const details = new RedisAdaptiveCache<PublicProblem>(redis, 'catalog:details', {
  capacity: 1_000,
  generationName: 'catalog',
  invalidationMode: 'key',
});
const searches = new RedisAdaptiveCache<PublicProblem[]>(redis, 'catalog:search', {
  capacity: 500,
  generationName: 'catalog',
  invalidationMode: 'cache',
});
const queryKey = JSON.stringify(['arrays', 1, 10]);
const read = await searches.getWithToken(queryKey);
// On miss, fetch the results, then:
await searches.putIfToken(queryKey, results, read.token);

// After committing a mutation, invalidate detail aliases and every search:
await details.invalidateMany([
  { namespace: 'catalog:details', keys: [`id:${id}`, `slug:${oldSlug}`, `slug:${newSlug}`] },
  { namespace: 'catalog:search', all: true },
]);
```

`invalidateMany(targets)` accepts exported `RedisCacheInvalidation` objects:

- `namespace`: the target cache's logical namespace.
- `generationName`: optional hash tag, defaulting to the calling cache's tag.
- `keys`: logical keys in a key-mode cache, including absent keys. Targeting keys
  in an unused namespace declares key mode; targeting a cache-mode registry is
  rejected before any target is mutated.
- `all: true`: rotate the target cache epoch, invalidating all its keys in either
  mode. Do not combine `all: true` with nonempty keys on the same target.

One FCALL rotates all selected registries without scanning resident values or
querying other registries on normal reads. Values, ghost history, statistics,
configuration, and linked metadata remain physically present after bulk
invalidation. Both `get()` and `getWithToken()` reject obsolete resident stamps
and move their metadata into invalidation history on access. Obsolete values may
otherwise remain until expiration or eviction. Pending `putIfToken()` calls reject changed epochs
or generations before doing policy work.

Batches are bounded to 64 supplied targets and 1,024 supplied generation fields.
An empty batch does no I/O; other targets need at least one key or `all`.
Repeated registries/fields are merged; an epoch rotation supersedes narrower
targets for that registry. All fields, Redis key types, and serial ranges are
checked before mutation. This does not provide rollback for arbitrary Redis
runtime failures. `invalidateMany()` propagates Redis errors to its caller.

The application is responsible for supplying the same Redis endpoint/database
and compatible hash slots. Every accessed registry is passed explicitly in
FCALL's KEYS. Matching `generationName` values place different caches in one
slot; differing tags may cause Redis Cluster to reject a batch with CROSSSLOT.
The wrapper does not discover dependent caches or repair their slot placement.

Invalidation behavior is configured once in the constructor:

| Mode | Token | `invalidate()` behavior | Generation registry size |
| --- | --- | --- | --- |
| `key` | Cache epoch plus this key's generation | Requires a key: `invalidate(key)` rotates that key and moves resident history into `invalidated` | O(T) for T distinct registered keys |
| `cache` | Cache epoch only | `invalidate()` rotates the whole cache epoch, leaving values for lazy removal | O(1): mode, epoch, and optional serial |

`delete(key)` removes the named entry and its history and reports whether an
unexpired resident was removed. In key mode it rotates that key's generation.
In cache mode it rotates the entire cache epoch: without per-key generations,
this is needed to prevent a pending fill from restoring the deleted value. Other
cached values become obsolete too. Expiration and capacity eviction do not rotate
the epoch or invalidate unrelated entries.

`getGeneration(key)` returns the configured token without looking up a value or
counting a hit. The key selects an individual generation only in key mode. All
keys in cache mode receive the same epoch token. Missing generations initialize
atomically with HSETNX. There are no per-call scopes or invalidation groups.

`appCaches.ts` supplies the existing application's `invalidateProblem()` adapter.
It configures details in key mode and search/list in cache mode. It invalidates
detail ID/slug generations and rotates the separate search/list cache epochs in
one FCALL. Existing mutation use cases keep their current API;
other applications can use `RedisAdaptiveCache` without any problem DTOs or rules.

Tokens contain the cache epoch, plus an individual generation in key mode. Each rotation uses a
class-generated UUID and a registry-local Redis serial, so replaying the same
command cannot restore an earlier generation. Treat tokens as opaque strings.
`clear()` removes local policy/stamp hashes and rotates this cache's epoch while
retaining its registry; other registries are unaffected. A missing registry/epoch
rejects pending fills instead of initializing from an old supplied token.

Generation registries are retained independently of value eviction, expiration,
and ghost pruning. Key-mode registries use O(T) space for distinct registered
keys, outside resident/ghost capacity, with no automatic reclamation. Cache-mode
registries remain O(1) regardless of query count; resident stamps still occupy
O(C) space. A local generation check or epoch rotation takes expected O(1) hash work. Bulk
invalidation takes expected O(N + F) work for N target registries and F supplied
fields. Existing cleanup and O(K) bucket-insertion paths remain unchanged.

Ordinary `put()` is an unconditional write and cannot protect an earlier database
read from invalidation. Do not mix it with token-aware database fills. If Redis
token capture fails, fetch from PostgreSQL and skip the cache fill. Invalidations
still need reliable retry/outbox delivery after a database commit; Redis cannot
make that database transaction atomic with cache changes. These methods provide
invalidation, not in-flight request deduplication or stronger database snapshots.

## Invalidation history

Invalidated residents lose their value, entry token, and expiration links but
retain frequency and `lastUsed` in a separate `invalidated` list. It uses the
existing `lists`, `prev`, `next`, `heads`, `tails`, and `sizes` hashes; there is no
new Redis key or global scan. Its oldest record is pruned when appending would
exceed `invalidatedCapacity`. Pruning removes its frequency/timestamp too and does
not prune b1/b2. Missing or pruned history falls back to frequency-one admission.

An accepted fill restores retained frequency using the usual inactivity decay,
adds one use, and applies normal LRU/LFU admission rules. It does not change the
partition targets. Normal b1/b2 refills keep their original adjustment formulas,
counts, and independent capacity limits. Preserved frequency can immediately
qualify for LFU, including the existing O(K) missing-interior-bucket search.

Reads and accepted puts recognize obsolete resident stamps before ordinary TTL
handling. Expiration cleanup and capacity eviction classify their selected entry
using its own generation, not the request key's generation. Promotion also removes
a stale LFU victim into invalidation history instead of demoting/renewing it or
letting its old frequency block admission. These paths do bounded work and do not
search other residents for invalidation. Rejected conditional fills do no policy
or history work.

Repeated misses do not refresh a history record's frequency, timestamp, or list
position. Existing b1/b2 ghosts retain their original cause when a generation is
rotated while they are already ghosts. Explicit `delete()` discards all history;
`clear()` removes all local lists and counters. History has no independent timer;
its memory is capacity-bounded and its popularity is discounted on refill.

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
| `b1Misses`, `b2Misses`, `invalidatedMisses`, `coldMisses` | Miss membership after requested-key removal and bounded cleanup; their sum is `misses` |
| `expiredMisses` | Subset of misses where that get itself expired the requested resident; previously cleaned entries appear as ghost/cold misses |
| `puts`, `inserts`, `updates` | Fills versus replacements of existing unexpired values; ghost refills and expired replacements are inserts |
| `b1Restores`, `b2Restores`, `invalidatedRestores`, `ghostDecays` | History fills by source, and fills whose retained frequency actually decreased before adding the new use |
| `promotions`, `demotions` | LRU to LFU admissions and LFU to LRU replacements; hot frequency increments are not promotions |
| `lruEvictions`, `lfuEvictions` | Capacity removals by source partition, excluding expiration and explicit deletion |
| `lruExpirations`, `lfuExpirations` | All TTL removals actually processed, including requested entries, cleanup, and expired promotion victims |
| `ghostPrunes` | Old normal history discarded when b1/b2 exceeds its limit |
| `invalidatedRemovals`, `invalidatedPrunes` | Residents moved into invalidation history, and oldest invalidation records discarded when its independent limit is exceeded |
| `deletes`, `deletedEntries` | Explicit delete calls and unexpired resident values removed; deleting a ghost or expired value does not increment `deletedEntries` |
| `cleanupCalls`, `cleanupExpiredEntries` | Explicit cleanup calls, and entries expired by ALL bounded queue passes (including get/put maintenance); requested-key/victim expiration is excluded from the latter |
| `bucketSearches`, `bucketSearchSteps` | Missing interior frequency-bucket searches and additional bucket-link advances inside their search loops |
| `residentEntries`, `lruEntries`, `lfuEntries`, `b1Entries`, `b2Entries`, `invalidatedEntries`, `frequencyBuckets` | Current physically stored occupancy; expired or generation-invalid residents awaiting cleanup/access are included; history lists are excluded from frequency-bucket counts |
| `lruTarget`, `lfuTarget` | Current adaptive target sizes; these are policy targets, not strict partition limits |
| `capacity`, `ghostCapacity`, `invalidatedCapacity`, `promotionThreshold`, `lruTtlMs`, `lfuTtlMs`, `ghostHalfLifeMs`, `cleanupBatchSize` | Effective configuration |
| `oldestLruExpiryAtMs`, `oldestLfuExpiryAtMs` | Earliest queued partition deadlines, or 0 if empty; compare to `sampledAtMs` to detect overdue work without a scan |
| `sinceMs`, `sampledAtMs` | Counter-window start and snapshot time, in Unix milliseconds using the namespace's monotonic Redis clock; `sinceMs` is 0 before collection starts |

Snapshots are atomic and do not initialize policy state, clean entries, renew
TTLs, change frequencies, or count as cache lookups. Reading and resetting stats
take expected O(1) work in cache size because they access a fixed set of fields.
Ordinary operations add a bounded number of counter updates; their asymptotic
costs remain unchanged. Statistics use a fixed number of `stats:*` fields inside
the existing `state` hash, so they do not introduce new Redis keys.

Invalidated entries discovered during TTL cleanup or capacity eviction contribute
to both `invalidatedRemovals` and the corresponding expiration/eviction counter.
Invalidation classification determines their history list; those other counters
describe the removal path. Explicit deletion discards history directly and does
not temporarily insert a ghost or prune another entry's history.

`resetStats()` clears cumulative counters and starts a new window while preserving
values, configuration, adaptive targets, ghost history, and deadlines. `clear()`
also removes statistics and local policy state, but retains its own generation
registry and rotates this cache's epoch. A reset
from any pod affects every client of that namespace. For interval rates without
resetting shared state, poll snapshots and calculate counter deltas; detect resets
using `sinceMs` and decreasing counters.

Reload the v7 Lua library before using this wrapper. V7 starts cold and does not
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
an additional expired or invalidated hot victim, it converts that victim to history instead of
demoting/renewing it. Admission may be deferred if hot remains over its target.
This avoids walking an unbounded expiration backlog inside promotion.

Cleanup reconnects all policy/expiration links, removes the value/deadline, and
preserves frequency and `lastUsed` in `b1`/`b2`, or `invalidated` when the resident
generation is obsolete. When a history list overflows, its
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

Normal cache operations supply twenty-one keys explicitly. Every hash, including
the cache-owned registry, uses `{generationName}:v7:cache:<namespace>:<suffix>`.
The registry suffix is `generations`, with fields `mode`, `epoch`, `serial`, and
`key:<key>` in key mode only. `generationName` is only the hash tag; `namespace` separates
registries as well as policy data. Bulk invalidation supplies only its targeted
registry keys. Entry IDs are fields,
including empty IDs; missing pointer fields are the only sentinels.

| Suffix | Contents |
| --- | --- |
| `data`, `freq`, `lastUsed` | JSON values, retained frequencies, last successful use times |
| `state` | Configuration, LRU target, logical clock, monotonic wall time, hot size, first/last bucket, fixed `stats:*` counters |
| `lists`, `prev`, `next` | Entry membership and links in LRU, b1/b2, invalidated history, or `hot:<frequency>` |
| `heads`, `tails`, `sizes` | Policy-list endpoints and counts |
| `bucketPrev`, `bucketNext`, `hotTime` | Hot frequency-bucket links and access-order metadata |
| `generations` | This cache's mode, epoch, invalidation serial, and individual generations in key mode; retained independently of entry capacity |
| `entryTokens` | Resident generation stamps validated according to the configured mode |
| `expiresAt`, `expiryLists` | Resident deadline and expiration partition |
| `expiryPrev`, `expiryNext` | Independent expiration links |
| `expiryHeads`, `expiryTails` | Ordered expiration-queue endpoints |

Let C be resident capacity, G each normal ghost capacity, I invalidated capacity,
K hot bucket count, and B the
configured cleanup budget. Excluding JSON processing and network transfer:

| Operation | Expected metadata cost |
| --- | --- |
| Get/put without interior promotion | O(1 + B) |
| Cold/ghost promotion into a missing interior bucket | O(K + B) worst case |
| Explicit expiration cleanup | O(B) |
| Requested-key expiration or one capacity eviction | O(1) |
| Move/prune one invalidation-history entry | O(1) |
| Delete one entry | O(1) |
| Read/reset statistics | O(1) |
| Generation validation on get/conditional fill | O(1) additional work; own registry only |
| Invalidate N registries and F generation fields | O(N + F), without scanning values |
| Clear | O(C + G + I) |
| Resident frequency-aging scan | Removed |

For fixed B, ordinary request bookkeeping is expected O(1). Requests can also
expire the requested key and one promotion victim outside the queue batch.
Hash operations have real constant costs; benchmark latency at intended scale.
Entry/history metadata is O(C + 2G + I), excluding the independently retained
generation registry and serialized value sizes.

## Upgrade and integration

Deploy `adaptive_cache_v7` before backend pods using this wrapper. The automatic
`:v7:` layout starts a cold cache and isolates older v1/v2/v3/v4/v5/v6 metadata. There is
no automatic migration. Replace the old `generationNamespace` option with
`generationName`; the latter controls hash-slot placement, not registry sharing.
Configure `invalidationMode: 'cache'` for collections and use the default `key`
mode for individually invalidated entities. Remove scope arguments from reads,
fills, deletes, and invalidations; groups and the `entryScopes` hash are removed.
V7 adds `invalidatedCapacity` and invalidation-history counters/gauges. Deploy the
matching wrapper, Lua library, loader, and health-probe function names together.
The loader replaces only the v7 library; `clear()` removes this cache's local
hashes and rotates its epoch while retaining its registry. Retire old libraries
and namespace keys separately after old
clients have stopped.
Invalidations do not cross versioned layouts. Avoid concurrent mutation traffic
from old and new clients during rollout unless the application invalidates both.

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

# Dedicated disposable Redis 7+ only: loads v1 reference and v7 libraries.
$env:CACHE_REDIS_TEST_URL = 'redis://127.0.0.1:16379'
npm test -- src/infrastructure/cache/tests/redisAdaptiveCache.integration.test.ts --runInBand
```

Integration tests are skipped without CACHE_REDIS_TEST_URL. They use unique
namespaces and remove their keys, never FLUSHDB/FLUSHALL/FUNCTION FLUSH. Tests
advance the namespace's monotonic clock to exercise real Lua deadline boundaries
without sleeps or a production fake-clock parameter. Coverage includes renewal,
promotion/demotion, bounded backlogs, ghost decay, pointer invariants, concurrent
clients, separate registries, cross-cache invalidation, stale fills, independent
invalidation history, target isolation, removal-path classification, bounded
batches, shared statistics and reset semantics, and non-expiring traces against
the old policy with global aging disabled.
