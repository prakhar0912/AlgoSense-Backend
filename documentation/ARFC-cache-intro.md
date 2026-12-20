# ARFC: Adaptive Recency-Frequency Cache Intro 

**Adaptive Recency-Frequency Cache** keeps recently used entries in LRU and
frequently used entries in LFU. It remembers some removed keys so it can learn
from their return.

## 1. Two places store actual values

| Partition | What it favors | How it chooses a victim | Idle TTL |
| --- | --- | --- | --- |
| **LRU** | Recently used entries | Oldest entry | Shorter |
| **LFU** | Frequently used entries | Lowest score, then oldest among ties | Longer |

A new entry starts in LRU with a frequency score of **1**. Each successful cached
read adds one. Replacing an existing value preserves its score.

Once an LRU entry reaches the promotion threshold, it can enter LFU. If LFU is
full relative to its target, it must beat the weakest live LFU entry. The weaker
entry moves back to LRU. A tie does not earn promotion. Expired or invalidated
victims are removed instead of being demoted.

```mermaid
flowchart LR
    New["New entry"] --> LRU["LRU: recently used"]
    LRU -->|"Popular enough and admitted"| LFU["LFU: frequently used"]
    LFU -->|"Weaker entry demoted"| LRU
    LRU -->|"Expired or evicted while valid"| B1["B1: LRU history"]
    LFU -->|"Expired or evicted while valid"| B2["B2: LFU history"]
```

**Capacity limits the total number of values.** With capacity 100, LRU and LFU
together hold at most 100 values. Their individual targets guide admission and
eviction rather than acting as strict independent limits. If a fill exceeds
capacity, evict from LRU when it is above its target or LFU is empty. Otherwise,
evict the weakest LFU entry.

## 2. Removed values can leave a memory behind

A **ghost** remembers a key's frequency and last successful use, but contains
**no value**.

| History | Why the value was removed | What a refill teaches the cache |
| --- | --- | --- |
| **B1** | Valid entry expired or was evicted from LRU | Favor a larger LRU target |
| **B2** | Valid entry expired or was evicted from LFU | Favor a larger LFU target |
| **Invalidated history** | The value became obsolete after an application invalidation | Preserve popularity without changing targets |

These histories have separate size limits. An overflowing list forgets its
oldest history entry. If that key returns later, it starts as a new entry.

**A ghost lookup is still a cache miss.** The application reads the database and
then refills the cache. Target adjustment happens on the accepted refill, not
on the miss. Every refill is considered for promotion using its restored score,
regardless of which history it came from.

This feedback is what makes the cache **adaptive**: returning B1 keys suggest
recency needs more room, while returning B2 keys suggest frequency needs more
room. Larger imbalance between the ghost-list sizes can produce a larger target
adjustment.

## 3. TTL removes idle values

For these examples, use a promotion threshold of **3**, an LRU TTL of **1 minute**,
and an LFU TTL of **5 minutes**. These are configurable settings.

Each hit or accepted fill/replacement renews the entry's deadline. Promotion
switches to the LFU TTL; demotion switches to the LRU TTL.

| Event for key A | Result |
| --- | --- |
| First request misses, then fills A | A enters LRU with score 1 |
| Next request hits A | Score becomes 2 and its LRU deadline renews |
| Another request hits A | Score becomes 3 and A enters LFU if there is room |
| A receives no more requests for 5 minutes | Its value expires and becomes B2 history when processed |
| A is requested again | Cache miss, database read, then refill using its retained history |

An expired value is never served. Physical removal happens during bounded
cleanup: each ordinary get/fill checks its requested key and processes a limited
number of other expired entries. An optional maintenance caller can also run
cleanup during idle periods.

These are **sliding idle TTLs**. A frequently accessed value can remain cached
indefinitely, so database updates still need invalidation.

## 4. Old popularity fades when history is restored

On a history refill, the cache reduces the saved score according to inactivity.
Each complete `ghostHalfLifeMs` period halves the old score, rounding down. The
new fill then adds one:

```text
periods = floor(time since lastUsed / ghostHalfLifeMs)
new score = floor(old score / 2^periods) + 1
```

For example, a key with score **80**, unused for **15 minutes**, with a
**5-minute half-life**, returns with:

```text
floor(80 / 8) + 1 = 11
```

`lastUsed` is its last successful cached read or fill/replacement. Time before
expiration counts too. Misses, eviction, and demotion do not reset that timestamp.

The restored score must still pass the promotion rules. **Resident scores do not
decay while the value remains cached.** There is no periodic full-cache aging scan.

## 5. Version tokens prevent an older read from refilling the cache

TTL handles idle residency. Generation tokens handle invalidation after database
changes. Each cached value carries the generation under which it was filled.

```mermaid
flowchart TD
    Read["Cache miss returns token 7"] --> DB["Reader fetches the old database value"]
    DB --> Update["Writer commits an update and invalidates to token 8"]
    Update --> Fill["Reader attempts a fill with token 7"]
    Fill --> Reject["Cache rejects the outdated fill"]
```

Use `getWithToken()` before the database read and `putIfToken()` afterward.
Key mode versions individual keys as well as the cache epoch. Cache mode versions
the whole cache, which is useful for search results or lists.

When an obsolete resident is discovered, its value is removed into invalidated
history. A fresh refill can recover its discounted popularity without changing
the LRU/LFU targets. Tokens protect cache fills, but do not make the database
commit and Redis invalidation one transaction or replace the reader's old result.

## 6. What to remember about performance

- **Most metadata work is expected O(1)** for a fixed cleanup budget. Linked
  structures allow direct removal and movement of known entries.
- **Some promotions cost O(K)** when finding a missing frequency bucket among
  K existing LFU buckets. Not every get or fill is guaranteed constant time.
- Cleanup spreads expiration work across calls. It does not eliminate that work
  or immediately free every expired value.
- Capacity counts values, not bytes. Histories add bounded metadata, and key-mode
  generation records can grow independently of entry capacity.
- JSON processing, network traffic, and database queries add their own costs.

For exact adaptation formulas, expiration queues, race conditions, and the full
complexity analysis, see [the detailed ARFC guide](ARFC-cache.md).
