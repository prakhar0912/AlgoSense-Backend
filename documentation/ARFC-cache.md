# ARFC: Adaptive Recency–Frequency Cache

ARFC combines an LRU partition for recently used entries, an LFU partition for
frequently used entries, bounded history for entries whose values have been
removed, and fixed TTL durations for each resident partition. History refills
adapt the partition targets and recover a frequency discounted by inactivity.

This document describes the policy implemented by the current
[`adaptive_cache_v7` Redis Functions](../src/infrastructure/cache/adaptiveCache.lua).
ARFC is the descriptive name used for this implementation. The diagrams use
Mermaid; examples describe cache policy independently of a particular database
schema or application endpoint.

## 1. The questions the policy answers

For every request, the cache needs to decide:

1. Is a usable value already resident?
2. If a value is filled, how much of its previous popularity should be retained?
3. Does the entry belong in the recency partition or frequency partition?
4. If capacity is exceeded, which resident should lose its value?
5. Should future capacity favor recency or frequency?

ARFC uses different evidence for these decisions. Recency chooses cold victims;
frequency and recency together choose hot victims; partition TTLs bound idle
residency; history refills provide feedback about previous removals. Generation
tokens separately determine whether a resident value is still valid after a
database mutation.

## 2. Resident values and retained history

There are five policy locations. A tracked key belongs to exactly one of them.

| Location | Contains the value? | Ordering | Purpose |
| --- | --- | --- | --- |
| LRU | Yes | Oldest to newest resident use/replacement, including demotion into LRU | Give new and recently used entries an opportunity to become popular |
| LFU | Yes | Increasing frequency; oldest to newest within equal-frequency buckets | Retain entries with demonstrated popularity |
| B1 | No | Oldest to newest history insertion | Remember valid entries removed from LRU |
| B2 | No | Oldest to newest history insertion | Remember valid entries removed from LFU |
| Invalidated history, written as I below | No | Oldest to newest history insertion | Retain popularity after invalidation without changing partition targets |

A history or **ghost** entry contains a key, retained frequency, previous
`lastUsed`, and list links. It contains no cached response. Querying a key in
B1, B2, or I is therefore a cache miss; the application must obtain its value
from the backing database before refilling it.

```mermaid
flowchart LR
    Fill["New value fill"] --> LRU["LRU: recency and short idle TTL"]
    LRU -->|"Promotion gate passes"| LFU["LFU: frequency and longer idle TTL"]
    LFU -->|"Live promotion victim is demoted"| LRU
    LRU -->|"Valid expiration or capacity eviction"| B1["B1: LRU history, no value"]
    LFU -->|"Valid expiration or capacity eviction"| B2["B2: LFU history, no value"]
    LRU -->|"Obsolete generation discovered"| I["I: invalidated history, no value"]
    LFU -->|"Obsolete generation discovered"| I
    B1 -->|"Refill: adapt target and decay score"| LRU
    B2 -->|"Refill: adapt target and decay score"| LRU
    I -->|"Refill: decay score, preserve target"| LRU
```

All history refills initially enter LRU and then face the same promotion gate.
A B2 refill is not automatically placed in LFU, and a B1 refill can qualify for
LFU. The diagram's removal edges classify resident entries when they leave a
partition; an already-existing normal ghost retains its history origin.

## 3. Capacity, targets, and bounds

| Symbol | Meaning | Corresponding option/state |
| --- | --- | --- |
| C | Maximum number of resident values, at least two | `capacity` |
| p | Current LRU target, between 1 and C − 1 | `state.target` |
| C − p | Current LFU target | Derived from capacity and LRU target |
| T | Minimum score considered for promotion, at least two | `promotionThreshold` |
| G | Maximum history entries in **each** of B1 and B2 | `ghostCapacity` |
| Imax | Independent invalidated-history capacity | `invalidatedCapacity` |
| B | Expiration cleanup budget per maintenance pass | `cleanupBatchSize` |
| H | Inactivity period used to halve a restored score | `ghostHalfLifeMs` |
| L, F | Fixed LRU and LFU TTL durations, with F ≥ L | `lruTtlMs`, `lfuTtlMs` |

The initial target is:

```text
p = clamp(round(C × initialLruRatio), 1, C − 1)
```

At completed ordinary operations, the resident capacity invariant is:

```text
|LRU| + |LFU| <= C
|B1| <= G
|B2| <= G
|invalidated history| <= Imax
```

The partition targets are **soft targets**, not two independently enforced
capacity limits. For example, LRU can temporarily exceed p while total residency
is below C. Changing p does not immediately scan and rebalance all residents.

When a new fill makes resident occupancy exceed C, one victim is sufficient
because that fill added at most one value:

```text
if |LRU| > p or LFU is empty:
    remove the oldest LRU resident
else:
    remove the weakest LFU resident
```

The victim normally becomes B1 or B2 history. If its generation is obsolete,
removal sends it to I instead. Each overflowing history list forgets its own
oldest entry, including that entry's frequency and `lastUsed`. I does not consume
the B1/B2 budgets. A pruned key is treated as new on a later fill.

Capacity counts entries, not bytes. Four large JSON responses and four small
responses consume the same entry budget but different amounts of Redis memory.

## 4. What a frequency score measures

Frequency is a retained use count, with the following update rules:

| Event | Frequency change | `lastUsed` change |
| --- | --- | --- |
| Brand-new value fill | Set to 1 | Set to now |
| Successful resident get | Add 1 | Set to now |
| Replace an existing valid resident value | Preserve score | Set to now |
| Refill B1, B2, or I history | Decay previous score, then add 1 | Set to now, after decay uses the old timestamp |
| Miss without a successful fill | Preserve retained history score | Preserve timestamp |
| Promotion or demotion by itself | Preserve score | Preserve timestamp |
| Expiration or capacity eviction | Preserve score in history | Preserve timestamp |
| History pruning or explicit deletion | Forget score | Forget timestamp |

`lastUsed` means the last **successful resident lookup or accepted fill/replacement**.
It is not the time of every attempted query. Repeated misses against a ghost do
not refresh its popularity while the database work is pending.

An ordinary resident's score does not decay merely because time passes. It
accumulates until the entry is removed, restored with a reduced score, or forgotten.
Consequently, this is not a uniformly aged estimate of all requests in a recent
time window.

## 5. LFU buckets and the promotion gate

LFU maintains linked, nonempty frequency buckets. Each bucket contains a linked
list ordered by recency within that frequency. The weakest LFU resident is the
oldest entry in the lowest-frequency bucket.

```mermaid
flowchart TB
    F3["Frequency 3"] <--> F5["Frequency 5"]
    F5 <--> F9["Frequency 9"]
    F3 --> A["A: oldest at frequency 3"]
    A <--> B["B: newest at frequency 3"]
    F5 --> C["C: only entry at frequency 5"]
    F9 --> D["D: oldest at frequency 9"]
    D <--> E["E: newest at frequency 9"]
```

In this snapshot A is the weakest entry. A hit on A moves it from frequency 3 to
4. If bucket 4 does not exist, it belongs immediately after bucket 3; the position
is known without searching. Empty buckets are removed from the bucket chain.

A cold or restored candidate with score f is considered for LFU as follows:

1. If f < T, it remains in LRU.
2. If LFU has room relative to C − p, it is promoted.
3. If LFU is at or above its target, inspect its weakest resident.
4. If that resident is invalidated or expired, remove it to the appropriate
   history. Admit the candidate only if removing that one victim makes room;
   otherwise defer promotion instead of scanning more victims.
5. If the weakest resident is live, the candidate must have a **strictly greater**
   score. On success, demote the victim to the newest end of LRU and promote the
   candidate. On a tie or lower score, leave the candidate in LRU.

Demotion preserves the victim's value and score and renews its shorter LRU TTL.
It does not count as a successful query and does not change `lastUsed`.

## 6. How history adapts the partition targets

A refill is evidence that removing a value may have been premature. ARFC treats
the source history as feedback about which partition should receive more room.
Only an accepted history refill changes p; a ghost lookup by itself does not.

Let n1 and n2 be the current B1 and B2 sizes, measured **before** removing the
refilled history entry:

```text
B1 refill:
    delta = max(1, floor(n2 / n1))
    p = clamp(p + delta, 1, C − 1)

B2 refill:
    delta = max(1, floor(n1 / n2))
    p = clamp(p − delta, 1, C − 1)

I refill:
    p stays unchanged
```

The relevant denominator cannot be zero: the returning key is still in its
source list when the calculation runs. The other list may be empty; the minimum
step remains one.

For separate snapshots with C = 10 and p = 4:

| Returning history | Sizes before refill | Calculation | New p | New LFU target |
| --- | --- | --- | --- | --- |
| B1 | n1 = 2, n2 = 6 | 4 + max(1, floor(6 / 2)) | 7 | 3 |
| B2 | n1 = 6, n2 = 2 | 4 − max(1, floor(6 / 2)) | 1 | 9 |
| I | Any allowed sizes | No adjustment | 4 | 6 |

B1 and B2 record both valid capacity evictions and valid TTL expirations.
Adaptation therefore responds to TTL settings as well as capacity pressure.
Invalidation is separated because a database update does not, by itself, show
that the recency/frequency allocation was wrong.

## 7. Worked example: filling, promoting, and adapting

Use this illustrative configuration rather than the class defaults:

```text
C = 4, initialLruRatio = 0.5, so p = 2
T = 3, G = 4, Imax = 2
LRU TTL = 60 seconds, LFU TTL = 300 seconds
H = 300 seconds, B = 2
```

All operations below happen before any TTL expires and within the same half-life
period. `A:3` means key A has frequency 3. LRU and history lists are shown oldest
to newest. LFU entries are ordered by frequency and then recency. A **fill** is
an accepted insertion, normally after a cache miss and database read.

| Step | Operation | p | LRU | LFU | B1 | B2 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Fill A | 2 | A:1 | — | — | — |
| 2 | Hit A | 2 | A:2 | — | — | — |
| 3 | Hit A; promote at score 3 | 2 | — | A:3 | — | — |
| 4 | Fill B | 2 | B:1 | A:3 | — | — |
| 5 | Hit B | 2 | B:2 | A:3 | — | — |
| 6 | Hit B; promote at score 3 | 2 | — | A:3, B:3 | — | — |
| 7 | Fill C | 2 | C:1 | A:3, B:3 | — | — |
| 8 | Fill D | 2 | C:1, D:1 | A:3, B:3 | — | — |
| 9 | Fill E; evict oldest LRU C | 2 | D:1, E:1 | A:3, B:3 | C:1 | — |
| 10 | Miss C, then refill C | 3 | D:1, E:1, C:2 | B:3 | — | A:3 |
| 11 | Miss A, then refill A | 2 | E:1, C:2 | B:3, A:4 | D:1 | — |

At step 10, C's B1 refill increases p from 2 to 3. Its score becomes 1 + 1 = 2,
which is below the promotion threshold. The fill briefly creates five residents.
LRU has exactly its new target of three, so capacity trimming selects LFU's
weakest entry. A and B tie at frequency 3, and A is older, so A becomes B2 history.

At step 11, A's B2 refill decreases p back to 2 and restores A at score 4.
LFU currently has only B, so A is promoted into the available second LFU place.
Total capacity still requires one removal, and LRU is above its target: D becomes
B1 history.

Continue from step 11 to illustrate strict promotion:

| Operation | Result |
| --- | --- |
| Hit C: score 2 → 3 | C meets T, but ties the weakest hot entry B:3, so C remains in LRU |
| Hit C again: score 3 → 4 | C beats B:3; B is demoted to newest LRU and C enters LFU |

After those two hits, LRU is `[E:1, B:3]`, and LFU's frequency-4 bucket contains
`[A:4, C:4]` in oldest-to-newest order. B receives a fresh 60-second deadline,
while C receives a fresh 300-second deadline.

## 8. Partition TTLs are sliding idle deadlines

Scheduling an entry sets:

```text
expiresAt = now + TTL(current partition)
```

New fills, resident hits, and value replacements renew the deadline. Promotion
uses the LFU duration, and demotion uses the LRU duration. These durations are
fixed per partition, but each entry's absolute deadline depends on when it was
last scheduled.

For example, a cold entry scheduled at 0 seconds has a deadline of 60 seconds.
A successful hit at 40 seconds moves its deadline to 100 seconds. If it is
promoted at 50 seconds, its new hot deadline is 350 seconds.

The entry expires when `now >= expiresAt`. These are sliding idle deadlines,
not a maximum value age: an entry accessed before each deadline can remain
resident indefinitely. Database mutations still require invalidation.

### Ordered queues without a sorted set

Each resident also belongs to one of two expiration queues, independently of
its LRU or LFU policy links:

```mermaid
flowchart LR
    LH["LRU expiry head"] --> L1["A: deadline 60"]
    L1 --> L2["B: deadline 70"]
    L2 --> L3["C: deadline 80"]
    FH["LFU expiry head"] --> F1["X: deadline 300"]
    F1 --> F2["Y: deadline 310"]
    LH -.-> Pick["Compare the two head deadlines"]
    FH -.-> Pick
    Pick --> Budget["Process the earliest due head; stop after B removals"]
```

Within a partition, scheduling times are nondecreasing and the TTL duration is
constant. Deadlines are therefore nondecreasing, so scheduling can append to a
queue tail. Renewal first unlinks the entry's old expiry node; it cannot leave
duplicate expiration records. Different TTLs require separate queues: appending
an LRU deadline of 80 behind an LFU deadline of 300 would break a shared queue.

One Redis server timestamp is used per operation and clamped against the cache's
previous operation time. This prevents a backward wall-clock step from breaking
deadline order. Arbitrary per-entry TTL durations would require a different
ordering mechanism.

### Logical expiration and physical cleanup

Every get/fill checks the requested entry directly and then processes at most B
due expiration-queue heads across both partitions. A promotion can additionally
remove one obsolete or expired hot victim. These extra checks are separate from
the queue budget.

With B = 2 and 100 overdue entries, one queue pass removes at most two. If a get
requests the hundredth expired entry, that key's direct deadline check still
produces a miss; being beyond the cleanup budget never makes it a valid hit.

There is no autonomous background loop inside a Redis Function. Unvisited expired
values may remain physically stored until ordinary traffic or an explicitly
scheduled `cleanupExpired()` call processes them. Removing 100 overdue values
still requires 100 removals overall; the work is distributed across bounded calls.
Redis's native expiration is not used to delete linked entry fields individually.

## 9. Lazy popularity decay from the previous use

When refilling B1, B2, or I, the policy reads the old frequency f and old
`lastUsed` before updating either:

```text
idle = max(0, now − lastUsed)
periods = floor(idle / H)
reduced = floor(f / 2^periods)
newFrequency = reduced + 1
```

The decay is discrete: only complete inactivity periods count. The final +1
represents the new accepted fill. At 63 or more periods the implementation
directly uses zero for `reduced`, avoiding a large exponent calculation.

Consider an LFU entry X with frequency 80 and `lastUsed` at time zero. With a
five-minute LFU TTL and five-minute half-life, its value expires at minute five.
If it is refilled at minute fifteen:

```text
periods = floor(15 / 5) = 3
reduced = floor(80 / 8) = 10
newFrequency = 10 + 1 = 11
```

All fifteen idle minutes count, including the five minutes before expiration.
Using time spent as a ghost alone would count only ten minutes and would produce
21 instead. Retaining the previous `lastUsed` avoids that difference.

| Elapsed time since X's old `lastUsed` | Complete periods | Score on refill from f = 80 |
| --- | --- | --- |
| 5 minutes | 1 | 41 |
| 10 minutes | 2 | 21 |
| 15 minutes | 3 | 11 |
| 20 minutes | 4 | 6 |
| 30 minutes | 6 | 2 |
| 35 minutes | 7 | 1 |

The restored score still passes through the promotion gate. Score 11 can enter
LFU if there is room or it beats the live weakest hot score; it does not
automatically displace a live score-20 resident.

This preserves evidence of previous popularity while reducing it after
inactivity. It does not reproduce full-scan aging: a resident receiving occasional
hits before its deadline can preserve a large historical score indefinitely.

## 10. The get path

```mermaid
flowchart TD
    Start["get or getWithToken"] --> Valid{"Resident generation obsolete?"}
    Valid -->|"Yes"| Invalidate["Remove value; retain history in I"]
    Valid -->|"No"| Expire{"Requested deadline reached?"}
    Invalidate --> Clean["Process at most B other due queue heads"]
    Expire -->|"Yes"| Ghost["Remove value; retain history in B1 or B2"]
    Expire -->|"No"| Clean
    Ghost --> Clean
    Clean --> Present{"Usable resident value remains?"}
    Present -->|"No"| Miss["Record miss; return no cached value"]
    Present -->|"Yes"| Hit["Record hit; increment frequency and update policy links"]
    Hit --> Renew["Set lastUsed; renew current partition deadline"]
    Renew --> Return["Return cached value"]
```

An LFU hit advances to the next frequency bucket. An LRU hit moves to the newest
LRU position and can trigger promotion. `getWithToken()` additionally captures
the current generation for a possible later conditional fill.

An invalidated or directly expired value is not fetched merely to return a miss.
A miss does not itself refill a value, adjust p, or increment a ghost's score.
Bounded maintenance can still prune unrelated or requested history, so history
retention is not guaranteed between the miss and a later fill.

## 11. The fill and replacement paths

```mermaid
flowchart TD
    Start["put or putIfToken"] --> Conditional{"Conditional fill with obsolete token?"}
    Conditional -->|"Yes"| Reject["Reject before policy maintenance or insertion"]
    Conditional -->|"No"| Prepare["Classify requested stale/expired resident; run bounded cleanup"]
    Prepare --> Existing{"Valid resident already exists?"}
    Existing -->|"Yes"| Replace["Replace value; preserve frequency; touch policy recency"]
    Existing -->|"No"| History{"B1, B2, or I history remains?"}
    History -->|"Yes"| Restore["Adjust target for B1/B2 only; decay retained frequency and add 1"]
    History -->|"No"| New["Start frequency at 1"]
    Restore --> Insert["Insert value into LRU; consider LFU promotion"]
    New --> Insert
    Insert --> Trim["Trim at most one capacity victim"]
    Trim --> Finish["Record lastUsed; stamp and schedule value if retained"]
    Replace --> Finish
```

A replacement is distinct from a lookup: it renews the resident and its recency
position, but does not increment frequency or independently attempt promotion.

An accepted fill can itself become the capacity victim. Acceptance means the
token comparison and fill operation succeeded; it does not promise the value
will remain resident. The application can still return the database result.

## 12. Invalidation history and stale-fill protection

TTL expiration answers whether residency is still allowed. Generation checking
answers whether the value predates an application invalidation. They solve
different problems.

Each cache has an epoch E. In key mode it also has an individual generation g(k):

```text
key-mode current token for k = (E, g(k))
cache-mode current token     = E
```

Each resident stores the token under which its value was filled. On lookup, its
stored token must match the registry's current token. Ghost histories have no
resident value stamp. In the implementation the token components combine a
monotonic invalidation serial and a UUID.

`invalidateMany()` rotates selected generation fields without scanning cached
values. Old residents are discovered lazily on lookup, expiration cleanup,
capacity eviction, or promotion-victim inspection. They enter I instead of B1/B2.
A direct key-mode `invalidate(key)` can move the named resident into I immediately.

On an I refill, popularity is decayed and recovered as usual, but p remains
unchanged. For example, an invalidated score-80 hot entry returning after three
half-life periods refills at score 11 without telling the policy to enlarge
either partition. If I overflows before that refill, the key returns as a new
score-1 entry.

Capture a token before the database read, and compare it atomically when filling:

```mermaid
sequenceDiagram
    participant R as Reader
    participant C as Cache
    participant DB as Database
    participant W as Writer
    R->>C: getWithToken(K)
    C-->>R: Miss and token t0
    R->>DB: Read K
    DB-->>R: Old value v0
    W->>DB: Update K and commit v1
    W->>C: Invalidate K and advance token to t1
    C-->>W: Invalidation complete
    R->>C: putIfToken(K, v0, t0)
    C-->>R: Rejected because t0 differs from t1
```

The rejected fill cannot reinstall v0 after that invalidation. An ordinary
unconditional `put()` does not provide this stale-fill protection.

Generation tokens do not make a PostgreSQL commit and Redis invalidation one
transaction. There can still be a gap before invalidation, or a failed
invalidation after a successful commit. Rejection also does not update the old
database result already held by the reader. Stronger cross-system freshness
requires additional application coordination.

Separate cache namespaces own separate registries. Sharing `generationName`
places their Redis keys in the same cluster hash slot; it does not merge their
epochs. The application explicitly chooses which namespaces to invalidate.

An explicit `delete(key)` forgets that key's value and policy history. In key
mode it rotates that key's generation; in cache mode it rotates the entire epoch
to prevent an older pending fill from restoring the deleted value. `clear()`
removes local values/history and rotates the epoch while retaining the registry.

## 13. Why the common paths avoid a cache-size scan

The policy is implemented with Redis hashes representing linked structures:

| Structure | Direct operation |
| --- | --- |
| Value, score, membership, and timestamp maps | Find an entry's current state by key |
| Entry previous/next links and list endpoints | Remove or append a known LRU/history member |
| Linked frequency buckets and per-bucket recency lists | Select the weakest LFU resident; update a hot hit using the known successor position |
| Independent expiry links and two ordered queues | Renew an entry without stale nodes; find the next expiration from queue heads |
| Resident stamps and generation registry | Validate a value or reject a superseded fill |

The hot-bucket chain contains only nonempty buckets. Its length K is at most the
resident capacity C. Selecting its first entry is constant work; searching it is
not always avoidable.

For example, suppose surviving LFU buckets have frequencies 3, 5, 9, and 20.
A restored candidate with frequency 7 needs a new bucket between 5 and 9.
Unlike a hot hit from f to f + 1, its insertion predecessor is not already known.
The implementation walks the bucket chain to find that position. An LRU hit can
also reach this path when promotion first admits its accumulated score.

### Complexity

Assume expected constant-time hash access and bounded-size metadata fields. The
table excludes payload serialization, transfer, network latency, and database
work; a payload of S bytes adds work proportional to S.

| Operation/path | Expected metadata cost |
| --- | --- |
| Miss, requested-key expiration, ordinary LFU hit, or LRU hit without an interior-bucket insertion | O(1 + B) |
| New fill, resident replacement, or history refill without an interior-bucket insertion | O(1 + B) |
| Promotion requiring a missing interior frequency bucket, from either get or fill | O(K + B) in the worst bucket arrangement |
| Decay one restored score, move/prune one history entry, or remove one known victim | O(1) |
| Explicit expiration cleanup | O(B) |
| Delete one entry or read/reset aggregate statistics | O(1) |
| Invalidate N registries and Fg generation fields | O(N + Fg), without scanning resident values |
| Clear local values and policy history | O(C + G + Imax) |

For a fixed cleanup budget B, ordinary metadata paths are expected O(1) in cache
capacity. ARFC does **not** guarantee O(1) for every get or fill: arbitrary
interior-bucket insertion remains O(K). A burst of C expirations still requires
O(C) total removal work even though each maintenance pass is bounded.

Resident and history metadata use O(C + 2G + Imax) space, plus serialized values.
The key-mode generation registry adds O(Tkeys) for registered keys and is retained
independently of resident/history limits. Cache-mode generation state is constant
size per cache. Entry-count capacity therefore does not bound every source of
memory consumption.

Redis Functions execute without interleaving other commands on the same primary.
Independent application database reads can overlap, but extra Redis connections
do not make these policy functions execute concurrently on that primary.
Bounded work reduces per-call maintenance; it does not turn a Function into a
background task or provide rollback of arbitrary Redis runtime failures.

## 14. Benefits, tradeoffs, and useful observations

| Design choice | Benefit | Consequence to account for |
| --- | --- | --- |
| Separate recency and frequency partitions | New entries can build popularity while established entries receive frequency protection | Admission still depends on threshold, target, and existing scores |
| History-driven target adjustment | Returning removed keys influence allocation | Ghost pruning loses feedback; TTL removals also influence the target |
| Longer LFU idle TTL | Popular entries tolerate longer gaps between uses | Historically popular entries can remain influential with occasional traffic |
| Lazy history decay | Recover discounted popularity without a global aging pass | Resident scores are not continuously or globally aged |
| Fixed partition TTLs and bounded cleanup | Ordered expiry queues and bounded maintenance per pass | Idle memory and cleanup backlogs persist until processed; live entries can be evicted while overdue entries elsewhere remain |
| Separate invalidated history | Preserve popularity without treating updates as partition-allocation evidence | Extra bounded metadata and additional transitions to maintain |
| Generation-checked fills | Reject fills superseded by an observed invalidation | Database/Redis atomicity and invalidation delivery remain application concerns |

The current implementation exposes counters and gauges to evaluate these choices:

- Use `hits / gets` for an overall hit rate, and counter deltas for interval rates.
- Compare `lruHits`, `lfuHits`, occupancy, and targets to see where reuse occurs.
- Compare expirations with capacity evictions to understand why values leave.
- Track `b1Restores`, `b2Restores`, `invalidatedRestores`, and `ghostDecays` to
  observe how retained history is used.
- Track history pruning to see when bounded memory discards learning evidence.
- Use `bucketSearches` and `bucketSearchSteps` to measure the remaining search path.
- Compare oldest expiry deadlines with `sampledAtMs` to detect overdue maintenance.

Occupancy gauges describe physically stored entries and can include overdue or
generation-obsolete residents awaiting discovery. Connection failures, database
latency, and end-to-end request latency need separate application monitoring.
Hit-ratio and latency improvements are workload-dependent and require measurement.

## 15. Implementation references

- [Redis Functions policy](../src/infrastructure/cache/adaptiveCache.lua):
  `promote`, `restore`, `trim`, `schedule`, `cleanup`, and the get/fill branches.
- [TypeScript wrapper](../src/infrastructure/cache/redisAdaptiveCache.ts):
  options, namespace construction, token-aware operations, and bulk invalidation.
- [Statistics schema](../src/infrastructure/cache/cacheStats.ts): counters and gauges.
- [Redis integration tests](../src/infrastructure/cache/tests/redisAdaptiveCache.integration.test.ts):
  policy transitions, expiration, restoration, invalidation, and structural invariants.
- [Cache integration guide](../src/infrastructure/cache/README.md): operational API
  and configuration details.
- [Implementation decisions](implementation-decisions.md): the earlier full-scan
  frequency-decay design and the transition to TTL plus `lastUsed` restoration.
