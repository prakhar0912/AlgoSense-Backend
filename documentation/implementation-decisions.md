# Implementation Decisions

This document records implementation choices we make across the project and why we make them.

## 2026-07-04: Use Argon2id for password hashing instead of PBKDF2

We are standardizing on Argon2id for new password hashing code.

### Why this decision

- Argon2id is the variant recommended when we want a safe default. The Argon2 RFC explicitly says to choose Argon2id if we do not have a special reason to prefer another variant, or if side-channel attacks are a realistic concern.
- Argon2id gives us a better balance than Argon2i or Argon2d. Argon2d favors maximum resistance to brute-force hardware but increases side-channel exposure. Argon2i favors side-channel resistance but gives weaker resistance to some time-memory tradeoff attacks. Argon2id is the hybrid intended to preserve the practical benefits of both.
- Argon2id is more resistant than PBKDF2 against modern offline cracking hardware because it is memory-hard, not just compute-hard. That matters if an attacker ever gets a copy of our password hashes and tries to crack them on GPUs or ASICs.
- Argon2id is still fast enough for our backend use case. The cost is paid during password hash and verify operations, which are low-frequency requests compared with ordinary reads. Modern guidance and real-world reports show that Argon2id can remain responsive while still increasing attacker cost materially.

### Why not PBKDF2

- PBKDF2 is still acceptable in some environments, but it is primarily a fallback choice now, not the preferred one.
- PBKDF2 scales mostly by increasing iterations. That raises cost for us and the attacker in roughly the same proportion.
- Argon2id lets us tune memory as well as time, which makes parallel cracking less efficient on GPUs and similar hardware.
- OWASP recommends Argon2id first and reserves PBKDF2 mainly for cases such as FIPS-140 compliance.

### Why not Argon2i or Argon2d

- We are not optimizing for a narrow edge case where only side-channel resistance or only raw GPU resistance dominates.
- For a web application backend, a balanced default is the right engineering choice. Argon2id is the mainstream recommendation for that balance.

### Practical implication for this project

- New password hashing utilities should emit and verify Argon2id hashes using the standard encoded Argon2 string format.
- Existing PBKDF2-based code can remain temporarily where needed for compatibility, but new work should target Argon2id unless there is a documented exception.

### Sources

- [RFC 9106: Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications](https://www.rfc-editor.org/rfc/rfc9106.html)
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [When to use Argon2i vs Argon2d vs Argon2id?](https://crypto.stackexchange.com/questions/72416/when-to-use-argon2i-vs-argon2d-vs-argon2id)
- [PBKDF2 vs Argon2 - which is better?](https://community.bitwarden.com/t/pbkdf2-vs-argon2-which-is-better/59187)

## 2026-07-07: Use Auth0 instead of self-managed password and JWT authentication

We are moving from locally managed password hashing and locally issued JWTs to Auth0-managed authentication.

### Why this decision

- Auth0 is a stronger default than a custom password-and-JWT stack because it centralizes identity, credential handling, token issuance, and token lifecycle in a platform built for that purpose.
- Our previous model required the backend to own several security-sensitive responsibilities directly: password hashing, password verification, token generation, token parsing, token expiry handling, and future additions such as MFA, breach detection, and account recovery.
- With Auth0, the application no longer needs to compare password hashes locally or mint its own login tokens from a local user id. Auth0 authenticates the user and returns standards-based OAuth/OIDC tokens instead.
- Auth0's guidance also makes the separation of responsibilities clearer: applications authenticate through Auth0, while APIs validate access tokens, verify audience, and verify scopes before serving protected endpoints.
- Cost, it is cheaper to get a secure relatively free solution for our current needs.

### Why this is better than our previous local JWT approach

- A self-managed JWT system is easy to get working, but the difficult part is not token creation itself. The difficult part is safely operating the whole authentication lifecycle over time.
- Auth0 reduces the amount of authentication code we need to maintain ourselves, which lowers the chance of implementation mistakes in token issuance, verification, claim design, and security hardening.
- Auth0 gives us a path to stronger features without redesigning the auth layer later, including hosted login flows, MFA, attack protection, and standardized OIDC claims.
- Auth0 tokens fit better with modern API authorization practices because they are issued as part of OAuth/OIDC flows and are designed to be validated for audience and scope by the API.

### Why not continue with backend-managed login tokens

- Our old design treated authentication as an internal utility problem: hash a password, compare it, then sign a token from a local user id. That is workable for simple systems, but it leaves identity security policy entirely on us.
- It also couples our login and registration use cases to implementation details that should not be core business logic, such as password storage format and local JWT claim construction.
- Auth0 lets us decouple identity from the rest of the application. Our backend can focus on application-specific concerns like roles, banned status, scores, submissions, and user profile data.

### Practical implication for this project

- Auth0 should become the source of truth for credential verification and token issuance.
- The backend should validate Auth0 access tokens instead of trusting locally generated login JWTs.
- The backend should map the Auth0 user identifier, typically the `sub` claim, to a local user record for application-specific authorization and data access.
- Password hashing and password comparison utilities should no longer be the long-term primary auth path for users managed by Auth0.
- New authorization work should be designed around OAuth/OIDC token validation, expected audience, and required scopes.


### Sources

- [Auth0: Resource Owner Password Flow](https://auth0.com/docs/get-started/authentication-and-authorization-flow/resource-owner-password-flow)
- [Auth0: Validate Access Tokens](https://auth0.com/docs/secure/tokens/access-tokens/validate-access-tokens)
- [Auth0: OpenID Connect Scopes](https://auth0.com/docs/get-started/apis/scopes/openid-connect-scopes)

## 2026-07-08: Move Auth0 user resolution to the implementation layer

We are moving user authentication and authorization into the implementation layer because Auth0 owns the identity flow.

### Why this decision

- The controller layer should remain free of Auth0-specific concerns so it only handles application behavior.
- The implementation layer is the right place to validate Auth0 access tokens, resolve the authenticated user, and enforce authorization before controller logic runs.
- This keeps the controller boundary stable even if the underlying identity provider changes later.

### Practical implication for this project

- The implementation layer should resolve the authenticated user and pass the validated `userId` into `IRequest`.
- Every controller function should receive an `IRequest` that already contains the validated `userId`.
- Controllers should use that `userId` directly instead of performing token parsing or Auth0 validation themselves.
- `IRequest` should represent the already authenticated request context, not the raw authentication mechanism.

## Moving from race condition imune SubmitSolution usecase to job queue architecture
1. Previous implementation flaws: The REST API directly called the AI provider while handling the user's HTTP request. This meant requests stayed open for several seconds, API performance was tied to AI latency/availability, traffic spikes could overwhelm the AI provider, and failures/retries were harder to handle reliably. It also tightly coupled submission handling with AI evaluation and Elo updates.

2. New architecture: The REST API now saves the submission to PostgreSQL with a pending status, adds a lightweight { submissionId } job to a queue such as Redis/BullMQ, and immediately returns the submissionId to the client. A separate AI worker consumes the job, loads the submission, calls the AI provider, validates the result, calculates scores, updates the submission, and performs the Elo transaction. The client polls GET /submissions/:id until the status becomes evaluated.

3. Why it's better: The API remains fast and responsive regardless of AI latency, while the queue absorbs traffic spikes and allows you to control AI concurrency. Workers can retry failed AI requests and scale independently from the API. Most importantly, it gives you a reliable place to handle evaluation and transactional Elo updates, making the system more resilient, scalable, and much easier to load-test.

## 2026-09-28: Use soft deletion for users and problems

We are retaining user and problem rows when they are deleted and recording the deletion time in a nullable `deleted_at` column.

### Why this decision

- Submissions reference users and problems through foreign keys. Physically deleting either parent row would violate those relationships unless we also changed or deleted the related submissions.
- Submission history must remain unchanged when a user or problem is deleted. Cascading deletion would destroy that history, while setting a foreign key to `NULL` would modify the submission rows and remove their original association.
- Keeping the parent rows preserves referential integrity and allows historical submissions to continue resolving their original user and problem identifiers.
- A timestamp records when deletion occurred and supports restoration by setting `deleted_at` back to `NULL`. It provides more useful audit information than a boolean deletion flag.

### Why not hard deletion

- `ON DELETE CASCADE` would remove submissions and their evaluation history.
- `ON DELETE SET NULL` would change submission rows and require nullable foreign keys.
- Removing the foreign-key constraints would permit hard deletion but leave dangling identifiers and move integrity enforcement into application code.
- Restricting deletion would preserve integrity but would prevent users or problems with submissions from being removed from normal application use.

### Practical implication for this project

- User and problem delete operations update `deleted_at` instead of issuing `DELETE` statements.
- User-facing reads, worker lookups, and writes for active records require `deleted_at IS NULL` so a deleted record behaves like a missing record.
- Administrative methods that manage or inspect deleted records deliberately omit the active-record filter.
- Administrators can restore a record by setting `deleted_at` to `NULL` through the validated update path.
- New users and problems are created with `deleted_at` set to `NULL`.
- Submission rows and their foreign keys remain unchanged when a user or problem is soft-deleted.
- Partial indexes cover active-user and active-problem listing order so routine queries do not need to scan deleted records.

## 2026-12-01: Replace cache-wide frequency decay with partition TTLs and lazy ghost decay

The adaptive Redis cache now uses fixed TTL durations for its LRU and LFU
partitions, ordered expiration queues, and frequency decay calculated from
`lastUsed` when a ghost is refilled. We removed the periodic scan that decreased
every tracked frequency. The implementation is in
[`adaptiveCache.lua`](../src/infrastructure/cache/adaptiveCache.lua), exposed by
[`RedisAdaptiveCache`](../src/infrastructure/cache/redisAdaptiveCache.ts).

This gives ordinary cache operations expected constant metadata cost when the
cleanup budget is fixed. It does **not** make every possible get/put path O(1):
inserting a missing interior frequency bucket can still require a linear walk
through the existing hot buckets.

### Previous implementation and reason for changing it

Previously, an operation counter triggered aging at a configured interval. Aging
visited the full frequency hash, halved retained counts, and updated the resident
LFU ordering. The preserved
[`sortedSetCacheV1.lua` fixture](../src/infrastructure/cache/tests/fixtures/sortedSetCacheV1.lua)
shows the original `tick()` using `HGETALL` and updating hot sorted-set scores.
With C resident entries, G entries allowed in each ghost list, and H hot entries,
that aging pass costs O(C + G + H log H) for the sorted-set implementation. The
later linked-structure implementation removed sorted-set updates, but aging still
required O(C + G) work across frequencies and affected buckets.

That work ran synchronously inside an atomic Redis operation. The request that
triggered aging paid for the whole pass, and other clients on the same Redis
server waited until it completed. Increasing the aging interval made the pauses
less frequent without bounding the work of a single aging pass. The new decision
removes this cache-wide maintenance path rather than moving the same scan to
another request.

### TTL and last-used semantics

Each partition has one fixed TTL duration. Every scheduling or renewal assigns
`expiresAt = now + partitionTtl`; the deadline itself changes on renewal. These
are sliding idle TTLs, not maximum ages for cached values.

| Setting | Wrapper default | Purpose |
| --- | --- | --- |
| `lruTtlMs` | 60,000 ms | Shorter residency window for LRU entries |
| `lfuTtlMs` | 300,000 ms | Longer residency window for LFU entries; must be >= LRU TTL |
| `ghostHalfLifeMs` | 300,000 ms | Idle interval used to discount a refilled ghost's frequency |
| `cleanupBatchSize` | 20 | Maximum queued expirations processed by one maintenance pass |

The current public-problem cache uses the same TTL values and a resident capacity
of 1,000 entries. Capacity limits entry count, with each ghost list separately
bounded by `ghostCapacity`.

- A successful get increments frequency, updates `lastUsed`, and renews the TTL of
  the entry's final partition. Promotion therefore schedules the LFU TTL.
- A new fill starts at frequency one unless it restores retained ghost history.
  Replacing an unexpired value preserves its frequency. Both fills and
  replacements update `lastUsed` and renew the partition TTL.
- Demotion schedules the shorter LRU TTL, but leaves `lastUsed` unchanged because
  moving a victim is not a user access. Expiration and capacity eviction also
  preserve the previous successful-use timestamp.
- An expired LRU entry becomes a `b1` ghost; an expired LFU entry becomes a `b2`
  ghost. The value and expiration links are removed while frequency and
  `lastUsed` remain until refill, explicit deletion, or ghost-history pruning.
- Ghost gets are cache misses. They do not renew a TTL, increment frequency, or
  update `lastUsed`. The application fetches the value from PostgreSQL and calls
  `put()` to restore it.

Here, `lastUsed` means the last **successful resident get or fill/replacement**,
not every attempted query. On ghost refill, `restore()` uses the old timestamp:

```text
idle = max(0, now - lastUsed)
periods = floor(idle / ghostHalfLifeMs)
reducedFrequency = floor(storedFrequency / 2^periods)
newFrequency = reducedFrequency + 1
```

For example, with the default five-minute half-life, a frequency-80 entry last
used at time t, expired after five minutes in LFU, and refilled at t + 15 minutes
gets `floor(80 / 8) + 1 = 11`. The calculation covers all 15 minutes since use,
including resident idle time before expiration. It is not based only on time
spent as a ghost. The implementation directly returns zero reduced frequency
when `periods >= 63`, avoiding unbounded exponentiation; the refill then starts
at one. The new `lastUsed` timestamp is written after this calculation.

Refills initially enter LRU and are considered for LFU admission using their
restored score. They must meet `promotionThreshold` and, when hot is full, have
a strictly greater score than its weakest entry. A `b1` refill increases the LRU
target and a `b2` refill decreases it; the ghost's source does not directly force
placement into LRU or LFU.

### How ordinary operations became constant time

Removing the decay scan is only part of the change. Hash-backed linked structures
provide direct access to the nodes that an operation needs to update:

| Structure | Constant-time operation it enables |
| --- | --- |
| `data`, `freq`, `lastUsed`, and membership hashes | Look up a value, frequency, timestamp, or partition by logical key |
| Entry `prev`/`next`, list `heads`/`tails`, and `sizes` | Unlink, append, or touch a known LRU/ghost entry without searching |
| Linked nonempty `hot:<frequency>` buckets | Select the weakest LFU entry from the first bucket's oldest entry |
| Bucket `bucketPrev`/`bucketNext` links | Insert or remove a bucket when its adjacent buckets are known |
| Independent expiry links and two partition queues | Remove an old expiration node and append its renewed deadline |

A hot hit moves an entry from frequency f to f+1. If the new bucket does not
exist, its position is immediately after the old bucket, so `hotHit()` does not
search. The successor is created before removing an entry that could empty its
old bucket. Entries within each hot bucket retain recency order for LFU ties.

Expiration uses two queues because LRU and LFU have different TTL durations.
Within either queue, scheduling times are nondecreasing and every node uses the
same duration, so deadlines are also nondecreasing. `schedule()` can append to
the tail without a sorted set or priority queue. It first calls `unschedule()`
to remove the previous node, so repeated renewals cannot accumulate stale expiry
records. Redis `TIME` supplies one timestamp per call, clamped against the
namespace's previous timestamp to prevent backward clock movement from breaking
queue order. All clients must use the same namespace configuration. Arbitrary
per-entry TTLs would break the ordering assumption.

Each get/put checks the requested key's deadline directly, then `cleanup()`
processes at most B expired queue heads, where B is `cleanupBatchSize`. Each
iteration compares only the two heads, removes the earlier expired entry, and
converts it into a ghost. Pointer updates and pruning at most one oldest ghost
take expected O(1). Consequently, a maintenance pass costs O(B), independently
of the number of resident entries. The requested-key check happens outside that
budget, ensuring a cleanup backlog cannot cause a get to return an expired value.

Promotion can additionally encounter one expired weakest hot victim. It expires
that victim instead of renewing it through demotion. If hot is still over its
target afterward, admission is deferred instead of scanning more victims.
Capacity trimming after a new fill removes at most one resident because a fill
adds at most one entry.

Native `EXPIRE`/`HEXPIRE` is not used to remove these entries: deleting a value or
metadata field alone would not reconnect its policy and expiry neighbors or
retain the right ghost history. The Lua function performs those changes
atomically. There is no autonomous expiration loop inside Redis Functions;
get/put calls perform bounded maintenance and an application lifecycle owner can
schedule `cleanupExpired()` during idle periods. The current `problemCache`
module does not install such a timer.

### Complexity and limits of the constant-time claim

Let C be resident capacity, G each ghost-list capacity, K the number of nonempty
hot frequency buckets (K <= C), and B the cleanup budget. The following assumes
expected O(1) hash access and bounded key lengths, and excludes payload encoding,
decoding, transfer, and network latency.

| Path | Expected metadata cost |
| --- | --- |
| Miss, including a requested expired key | O(1 + B) |
| Hot hit, or LRU hit without an interior-bucket search | O(1 + B) |
| Brand-new fill or replacement of a resident value | O(1 + B) |
| Ghost refill/promotion using an existing bucket or an endpoint insertion | O(1 + B) |
| Cold/ghost promotion requiring a missing interior bucket | O(K + B) worst case |
| Calculate one ghost's decayed frequency | O(1) |
| Expire one known entry or evict one capacity victim | O(1) |
| Explicit `cleanupExpired()` | O(B) |
| Delete a key, or read/reset aggregate statistics | O(1) |
| Clear a namespace | O(C + G) |

For a fixed B, ordinary metadata paths are expected O(1). `ensureBucket()` still
walks the frequency-bucket chain when an LRU/ghost promotion arrives at an
arbitrary frequency whose interior bucket is absent. This is the remaining
O(K) exception; the implementation does not guarantee constant time for every
get or put. Hash-backed bucket links make updates constant once the position is
known, but do not provide constant-time ordered insertion at an unknown position.

A burst of C expirations still requires O(C) total processing, spread across
bounded calls. JSON serialization/parsing and moving a payload of S bytes add
work proportional to S. The nineteen hashes use O(C + G) metadata space, with
additional expiry links per resident. Fixed-size aggregate statistics add a
bounded number of counter updates without changing these asymptotic costs.
Functions still serialize execution on a Redis primary; constant-time
bookkeeping does not mean parallel or nonblocking server execution.

### Benefits

- Maintenance work per ordinary request is bounded by configuration rather than
  total cache size, removing the periodic full-scan latency-spike path. Actual
  latency and throughput still require workload measurements.
- Short LRU residency retires idle one-off entries sooner, while the longer LFU
  TTL gives previously popular entries more time to be reused.
- Ghost history preserves evidence of previous popularity. A recently evicted
  popular key can regain LFU admission without always starting from frequency one.
- Decay uses elapsed inactivity for the returning key and does not need to visit
  unrelated keys or maintain a frequency sketch.
- Direct expiry checks preserve logical expiration correctness even when physical
  cleanup is delayed, and atomic updates preserve the linked-structure invariants.

### Costs and behavior changes

- **The popularity model changes.** Global aging discounted every tracked score
  at common aging events. The new policy leaves resident scores unchanged and
  discounts only ghosts on refill. Residents still have accumulated counts, not
  a common recent-demand estimate. An active historically popular key can keep a
  large score indefinitely, and comparing it with a decayed returning ghost does
  not reproduce global-aging rankings.
- A recent successful use resets the inactivity anchor without discounting older
  hits. Periodic accesses before TTL expiry can preserve old popularity and make
  admission harder for new candidates. The new policy does not guarantee the same
  hit ratio or response to workload shifts as the full-scan policy.
- Sliding TTLs do not bound data freshness: frequent accesses can retain a value
  indefinitely. Database updates and soft deletes still require cache invalidation
  and protection against concurrent reads refilling an older value.
- Expiration removes a value even if capacity is available. Short TTLs can increase
  database misses. Expiration-generated ghost refills also adjust the adaptive
  target, so that feedback reflects TTL choices as well as capacity pressure.
- Bounded maintenance can leave expired values physically allocated during idle
  periods or bursts. Capacity eviction may remove a live entry while expired
  entries elsewhere await cleanup. TTLs and maintenance cadence need tuning
  together; decreasing B reduces per-call work but drains backlogs more slowly.
- Independent expiry links add memory and more pointer invariants to maintain.
  Entry-count capacity does not bound payload bytes or actual Redis RSS. Native
  key eviction must stay disabled for these coordinated hashes (`noeviction`),
  with memory headroom and caller-controlled fallback on Redis failures.
- Infrequent interior-bucket promotion still has an O(K) path. Strict O(1) for
  every operation would require a further policy/data-structure change.

### Practical implication and verification

`agingInterval` is removed. The TTL-only version introduced `adaptive_cache_v3`
and `{namespace}:v3:*` keys. The subsequent token-invalidation extension uses
`adaptive_cache_v4` with separate resident stamps and a shared generation registry;
its current API and layout are described in the cache README. The nineteen-hash
space analysis above describes the TTL-only layout; v4 additionally retains O(T)
generation records independently of resident capacity. There is no automatic
migration of old frequency history. Each namespace must
use consistent TTL, promotion, capacity, and cleanup options across backend pods.

Existing
[`Redis integration tests`](../src/infrastructure/cache/tests/redisAdaptiveCache.integration.test.ts)
cover expiration at the deadline, renewal without duplicate nodes, promotion and
demotion TTLs, unchanged `lastUsed` on demotion, the frequency-80-to-11 refill,
very old ghosts, bounded cleanup with a requested key beyond its budget, expired
promotion victims, and pointer invariants through mixed and concurrent traffic.
These establish policy behavior and structural correctness, not a measured
performance improvement or equivalence with global aging.

Use `getStats()` to observe hit/miss rates, partition targets and occupancy,
expirations, ghost restores/decays, and `bucketSearches`/`bucketSearchSteps`.
Compare oldest expiry deadlines with `sampledAtMs` to detect overdue maintenance.
Compare workload traces and tail latency before drawing conclusions about the
tradeoff. Configuration and usage details are in the
[`cache README`](../src/infrastructure/cache/README.md); Redis's execution
guarantees are documented in
[Redis Functions](https://redis.io/docs/latest/develop/programmability/functions-intro/#what-are-redis-functions).
