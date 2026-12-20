#!lua name=adaptive_cache_v7

-- Fixed-size wire schema shared with cacheStats.ts. Only Redis's execution API
-- must be resolved inside the callback; this immutable list is safe to capture.
local counters = {
  'gets', 'hits', 'misses', 'lruHits', 'lfuHits',
  'b1Misses', 'b2Misses', 'invalidatedMisses', 'coldMisses', 'expiredMisses',
  'puts', 'inserts', 'updates', 'b1Restores', 'b2Restores', 'invalidatedRestores', 'ghostDecays',
  'promotions', 'demotions', 'lruEvictions', 'lfuEvictions',
  'lruExpirations', 'lfuExpirations', 'ghostPrunes', 'invalidatedRemovals', 'invalidatedPrunes',
  'deletes', 'deletedEntries', 'cleanupCalls', 'cleanupExpiredEntries',
  'bucketSearches', 'bucketSearchSteps',
}

local function uuid(s)
  if type(s) ~= 'string' or #s ~= 36 or string.sub(s, 9, 9) ~= '-' or string.sub(s, 14, 14) ~= '-'
    or string.sub(s, 19, 19) ~= '-' or string.sub(s, 24, 24) ~= '-' then return false end
  local compact, removed = string.gsub(s, '-', '')
  return removed == 4 and #compact == 32 and string.match(compact, '^[0-9a-f]+$') ~= nil
    and string.sub(s, 15, 15) == '4' and string.match(string.sub(s, 20, 20), '^[89ab]$') ~= nil
end

-- Each KEYS member is an explicit registry; ARGV contains a UUID and parallel
-- arrays of registry fields. Validate every target before the first mutation.
local function invalidateMany(keys, args)
  ---@diagnostic disable-next-line: undefined-global
  local redis = redis
  if #keys < 1 or #keys > 64 or #args ~= 2 or not uuid(args[1]) then
    return redis.error_reply('CACHE_INVALID_ARGUMENTS')
  end
  ---@diagnostic disable-next-line: undefined-global
  local decoded, targets = pcall(cjson.decode, args[2])
  if not decoded or type(targets) ~= 'table' or #targets ~= #keys then
    return redis.error_reply('CACHE_INVALID_ARGUMENTS')
  end
  local count, seen = 0, {}
  for i, registry in ipairs(keys) do
    local fields = targets[i]
    if seen[registry] or type(fields) ~= 'table' or #fields < 1 then
      return redis.error_reply('CACHE_INVALID_ARGUMENTS')
    end
    seen[registry] = true
    count = count + #fields
    if count > 1024 then return redis.error_reply('CACHE_INVALID_ARGUMENTS') end
    for _, field in ipairs(fields) do
      if type(field) ~= 'string' or
        (field == 'epoch' and #fields ~= 1) or
        (field ~= 'epoch' and string.sub(field, 1, 4) ~= 'key:') then
        return redis.error_reply('CACHE_INVALID_ARGUMENTS')
      end
    end
  end
  for i, registry in ipairs(keys) do
    local kind = redis.call('TYPE', registry).ok
    if kind ~= 'none' and kind ~= 'hash' then
      return redis.error_reply('CACHE_INVALID_GENERATION_REGISTRY')
    end
    local serial = redis.call('HGET', registry, 'serial')
    if serial and (not (serial == '0' or string.match(serial, '^[1-9]%d*$')) or #serial > 19 or
      (#serial == 19 and serial > '9223372036854775806')) then
      return redis.error_reply('CACHE_INVALID_GENERATION_SERIAL')
    end
    local mode = redis.call('HGET', registry, 'mode')
    if mode and mode ~= 'key' and mode ~= 'cache' then return redis.error_reply('CACHE_CONFIG_MISMATCH') end
    if mode == 'cache' and targets[i][1] ~= 'epoch' then
      return redis.error_reply('CACHE_INVALIDATION_MODE_MISMATCH')
    end
  end
  for i, registry in ipairs(keys) do
    redis.call('HINCRBY', registry, 'serial', 1)
    local generation = redis.call('HGET', registry, 'serial') .. ':' .. args[1]
    local fields = {}
    if targets[i][1] ~= 'epoch' then
      -- Targeting individual keys also declares key mode before first use.
      fields[#fields + 1] = 'mode'
      fields[#fields + 1] = 'key'
    end
    for _, field in ipairs(targets[i]) do
      fields[#fields + 1] = field
      fields[#fields + 1] = generation
    end
    redis.call('HSET', registry, unpack(fields))
  end
  return 1
end

-- Fixed partition TTLs use separate ordered expiry queues. Every Redis key is
-- supplied explicitly; all collections are hashes and entry IDs may be empty.
local function execute(keys, args)
  -- Redis supplies different APIs at load and execution time. Bind the command
  -- API inside the callback, rather than capturing the registration-only API.
  ---@diagnostic disable-next-line: undefined-global
  local redis = redis
  if #keys ~= 21 or #args ~= 14 then
    return redis.error_reply('CACHE_INVALID_ARGUMENTS')
  end
  local op, k, value = args[1], args[2], args[3]
  if op ~= 'get' and op ~= 'put' and op ~= 'delete' and op ~= 'clear' and op ~= 'cleanup'
    and op ~= 'stats' and op ~= 'resetStats' and op ~= 'getGeneration'
    and op ~= 'getWithToken' and op ~= 'putIfToken' and op ~= 'invalidate' then
    return redis.error_reply('CACHE_UNKNOWN_OPERATION')
  end
  local token, mode = args[13], args[14]
  if mode ~= 'key' and mode ~= 'cache' then return redis.error_reply('CACHE_INVALID_MODE') end
  if op == 'getGeneration' or op == 'getWithToken' or op == 'invalidate'
    or op == 'delete' or op == 'clear' or op == 'put' then
    if not uuid(token) then return redis.error_reply('CACHE_INVALID_TOKEN') end
  elseif op == 'putIfToken' then
    if mode == 'cache' then
      local serial, candidate = string.match(token, '^(%d+):([^:]+)$')
      if not serial or #serial > 19 or not uuid(candidate) then return redis.error_reply('CACHE_INVALID_TOKEN') end
    else
      local epochSerial, epoch, serial, candidate = string.match(token, '^(%d+):([^:]+):(%d+):([^:]+)$')
      if not epoch or #epochSerial > 19 or not uuid(epoch) or #serial > 19 or not uuid(candidate) then
        return redis.error_reply('CACHE_INVALID_TOKEN')
      end
    end
  end
  local function integer(s, minimum)
    local n = tonumber(s)
    if not n or n ~= math.floor(n) or n < minimum or n > 9007199254740991 then return nil end
    return n
  end
  local cap, initial = integer(args[4], 2), integer(args[5], 1)
  local threshold, gcap = integer(args[6], 2), integer(args[7], 1)
  local lruTtl, lfuTtl = integer(args[8], 1), integer(args[9], 1)
  local halfLife, batch = integer(args[10], 1), integer(args[11], 1)
  local icap = integer(args[12], 1)
  if not cap or not initial or initial >= cap or not threshold or not gcap or not icap or
    not lruTtl or not lfuTtl or lfuTtl < lruTtl or not halfLife or not batch or batch > 1000 then
    return redis.error_reply('CACHE_INVALID_OPTIONS')
  end

  local data, freq, state, lists, prev, next, heads, tails, sizes, bucketPrev, bucketNext, hotTime,
    lastUsed, expiresAt, expiryPrev, expiryNext, expiryHeads, expiryTails, expiryLists,
    generations, entryTokens = unpack(keys)
  local epochField = 'epoch'
  local generationField = mode == 'cache' and epochField or ('key:' .. k)
  local storedMode = redis.call('HGET', generations, 'mode')
  if storedMode and storedMode ~= mode then return redis.error_reply('CACHE_CONFIG_MISMATCH') end
  local function currentToken(key)
    local epoch = redis.call('HGET', generations, epochField)
    if not epoch or mode == 'cache' then return epoch end
    local generation = redis.call('HGET', generations, 'key:' .. (key or k))
    return generation and (epoch .. ':' .. generation) or false
  end
  local function isInvalidated(key)
    local stamp = redis.call('HGET', entryTokens, key)
    return stamp and stamp ~= currentToken(key)
  end
  local function initializeToken()
    redis.call('HSETNX', generations, 'mode', mode)
    redis.call('HSETNX', generations, epochField, '0:' .. token)
    if mode == 'key' then redis.call('HSETNX', generations, generationField, '0:' .. token) end
    return currentToken()
  end
  local function nextGeneration()
    -- HGET retains all integer digits; Lua numbers cannot represent every int64.
    -- A serial also makes command replay produce a fresh generation even if the
    -- client resends the same UUID after another invalidation has taken place.
    redis.call('HINCRBY', generations, 'serial', 1)
    return redis.call('HGET', generations, 'serial') .. ':' .. token
  end
  if op == 'clear' then
    local owned = {}
    for i, key in ipairs(keys) do if i ~= 20 then owned[#owned + 1] = key end end
    redis.call('DEL', unpack(owned))
    -- Retain this cache's registry and rotate its epoch to reject pending fills.
    redis.call('HSET', generations, epochField, nextGeneration(), 'mode', mode)
    return 1
  end

  local config = table.concat(args, ':', 4, 12) .. ':' .. mode
  local oldConfig = redis.call('HGET', state, 'config')
  if oldConfig and oldConfig ~= config then return redis.error_reply('CACHE_CONFIG_MISMATCH') end
  local time = redis.call('TIME')
  local wallNow = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  -- A backward wall-clock step must not put an earlier deadline at a queue tail.
  local now = math.max(wallNow, tonumber(redis.call('HGET', state, 'lastNow') or '0'))
  if now + lfuTtl > 9007199254740991 then return redis.error_reply('CACHE_INVALID_OPTIONS') end
  if op == 'getGeneration' then return initializeToken() end
  if op == 'putIfToken' and currentToken() ~= token then return 0 end
  local readToken
  if op == 'getWithToken' or op == 'put' then readToken = initializeToken() end
  if op == 'putIfToken' then readToken = token end
  local function numberId(n) return string.format('%.0f', n) end
  local function size(list) return tonumber(redis.call('HGET', sizes, list) or '0') end
  -- Aggregate counters use a fixed number of fields in the state hash,
  -- regardless of the number of cache entries.
  local function stat(name, amount)
    if amount == 0 then return end
    redis.call('HINCRBY', state, 'stats:' .. name, amount or 1)
  end
  if op == 'stats' then
    local result = {}
    local function field(name, n)
      result[#result + 1] = name
      result[#result + 1] = n
    end
    for _, name in ipairs(counters) do
      field(name, tonumber(redis.call('HGET', state, 'stats:' .. name) or '0'))
    end
    local lru, hot = size('lru'), tonumber(redis.call('HGET', state, 'hotSize') or '0')
    local b1, b2, invalidated = size('b1'), size('b2'), size('invalidated')
    local target = tonumber(redis.call('HGET', state, 'target')) or initial
    field('residentEntries', redis.call('HLEN', data))
    field('lruEntries', lru)
    field('lfuEntries', hot)
    field('b1Entries', b1)
    field('b2Entries', b2)
    field('invalidatedEntries', invalidated)
    field('frequencyBuckets', redis.call('HLEN', sizes) - (lru > 0 and 1 or 0)
      - (b1 > 0 and 1 or 0) - (b2 > 0 and 1 or 0) - (invalidated > 0 and 1 or 0))
    field('lruTarget', target)
    field('lfuTarget', cap - target)
    field('capacity', cap)
    field('ghostCapacity', gcap)
    field('promotionThreshold', threshold)
    field('lruTtlMs', lruTtl)
    field('lfuTtlMs', lfuTtl)
    field('ghostHalfLifeMs', halfLife)
    field('cleanupBatchSize', batch)
    field('invalidatedCapacity', icap)
    for _, partition in ipairs({'lru', 'lfu'}) do
      local head = redis.call('HGET', expiryHeads, partition)
      field(partition == 'lru' and 'oldestLruExpiryAtMs' or 'oldestLfuExpiryAtMs',
        head and tonumber(redis.call('HGET', expiresAt, head)) or 0)
    end
    field('sinceMs', tonumber(redis.call('HGET', state, 'stats:sinceMs') or '0'))
    field('sampledAtMs', now)
    return result
  end
  if op == 'resetStats' then
    local fields = {}
    for _, name in ipairs(counters) do fields[#fields + 1] = 'stats:' .. name end
    redis.call('HDEL', state, unpack(fields))
    redis.call('HSET', state, 'stats:sinceMs', numberId(now))
    return 1
  end
  if not oldConfig then
    redis.call('HSET', state, 'config', config, 'target', initial, 'clock', 0, 'hotSize', 0)
  end
  redis.call('HSET', state, 'lastNow', string.format('%.0f', now))
  redis.call('HSETNX', state, 'stats:sinceMs', numberId(now))
  local target = tonumber(redis.call('HGET', state, 'target'))

  -- Never use an entry ID as a sentinel: the empty string is a valid ID.
  local function write(hash, field, v)
    if v then redis.call('HSET', hash, field, v)
    else redis.call('HDEL', hash, field) end
  end
  local function count(key) return tonumber(redis.call('HGET', freq, key) or '0') end
  local function seq() return redis.call('HINCRBY', state, 'clock', 1) end
  local function isHot(list) return list and string.sub(list, 1, 4) == 'hot:' end

  -- Entries belong to exactly one list: lru, b1, b2, invalidated, or hot:<frequency>.
  -- heads/tails are oldest/newest. prev/next are addressed directly by entry ID.
  local function unlink(key)
    local list = redis.call('HGET', lists, key)
    if not list then return false end
    local p, n = redis.call('HGET', prev, key), redis.call('HGET', next, key)
    if p then write(next, p, n) else write(heads, list, n) end
    if n then write(prev, n, p) else write(tails, list, p) end
    redis.call('HDEL', prev, key)
    redis.call('HDEL', next, key)
    redis.call('HDEL', lists, key)
    if redis.call('HINCRBY', sizes, list, -1) == 0 then redis.call('HDEL', sizes, list) end
    return list
  end

  local function append(key, list)
    local tail = redis.call('HGET', tails, list)
    write(prev, key, tail)
    redis.call('HDEL', next, key)
    if tail then redis.call('HSET', next, tail, key)
    else redis.call('HSET', heads, list, key) end
    redis.call('HSET', tails, list, key)
    redis.call('HSET', lists, key, list)
    redis.call('HINCRBY', sizes, list, 1)
  end

  local function touch(key, list)
    unlink(key)
    append(key, list)
  end

  -- Nonempty hot buckets form a second doubly linked list, in frequency order.
  local function insertBucket(f, p, n)
    write(bucketPrev, f, p)
    write(bucketNext, f, n)
    if p then redis.call('HSET', bucketNext, p, f)
    else redis.call('HSET', state, 'firstBucket', f) end
    if n then redis.call('HSET', bucketPrev, n, f)
    else redis.call('HSET', state, 'lastBucket', f) end
  end

  local function removeBucket(f)
    local p, n = redis.call('HGET', bucketPrev, f), redis.call('HGET', bucketNext, f)
    if p then write(bucketNext, p, n) else write(state, 'firstBucket', n) end
    if n then write(bucketPrev, n, p) else write(state, 'lastBucket', p) end
    redis.call('HDEL', bucketPrev, f)
    redis.call('HDEL', bucketNext, f)
  end

  local function ensureBucket(f, incrementFrom)
    if redis.call('HEXISTS', heads, 'hot:' .. f) == 1 then return end
    if incrementFrom then
      -- A hit moves f -> f+1; its insertion position is already known.
      insertBucket(f, incrementFrom, redis.call('HGET', bucketNext, incrementFrom))
      return
    end
    local first = redis.call('HGET', state, 'firstBucket')
    local last = redis.call('HGET', state, 'lastBucket')
    if not first or tonumber(f) < tonumber(first) then
      insertBucket(f, false, first)
    elseif tonumber(f) > tonumber(last) then
      insertBucket(f, last, false)
    else
      -- Cold/ghost promotions may arrive at an arbitrary retained frequency.
      -- Existing buckets and endpoints are O(1); a missing interior bucket is O(K).
      local p = first
      local n = redis.call('HGET', bucketNext, p)
      local steps = 0
      while n and tonumber(n) < tonumber(f) do
        p = n
        n = redis.call('HGET', bucketNext, p)
        steps = steps + 1
      end
      stat('bucketSearches')
      stat('bucketSearchSteps', steps)
      insertBucket(f, p, n)
    end
  end

  local function hotRemove(key)
    local list = redis.call('HGET', lists, key)
    if not isHot(list) then return end
    unlink(key)
    redis.call('HDEL', hotTime, key)
    redis.call('HINCRBY', state, 'hotSize', -1)
    if redis.call('HEXISTS', heads, list) == 0 then removeBucket(string.sub(list, 5)) end
  end

  local function hotAdd(key, t)
    local f = numberId(count(key))
    ensureBucket(f)
    append(key, 'hot:' .. f)
    redis.call('HSET', hotTime, key, t)
    redis.call('HINCRBY', state, 'hotSize', 1)
  end

  local function hotHit(key, t)
    local oldList = redis.call('HGET', lists, key)
    local oldFrequency = string.sub(oldList, 5)
    local n = count(key) + 1
    local f = numberId(n)
    -- Create the successor before unlinking an entry that may empty its bucket.
    ensureBucket(f, oldFrequency)
    hotRemove(key)
    redis.call('HSET', freq, key, n)
    append(key, 'hot:' .. f)
    redis.call('HSET', hotTime, key, t)
    redis.call('HINCRBY', state, 'hotSize', 1)
  end

  local function weakest()
    local f = redis.call('HGET', state, 'firstBucket')
    if not f then return nil, nil end
    return redis.call('HGET', heads, 'hot:' .. f), tonumber(f)
  end

  -- Expiration links are independent from LRU/frequency links. Rescheduling
  -- always removes the old node first, so renewals cannot leave stale records.
  local function unschedule(key)
    local partition = redis.call('HGET', expiryLists, key)
    if not partition then return end
    local p, n = redis.call('HGET', expiryPrev, key), redis.call('HGET', expiryNext, key)
    if p then write(expiryNext, p, n) else write(expiryHeads, partition, n) end
    if n then write(expiryPrev, n, p) else write(expiryTails, partition, p) end
    redis.call('HDEL', expiryPrev, key)
    redis.call('HDEL', expiryNext, key)
    redis.call('HDEL', expiryLists, key)
    redis.call('HDEL', expiresAt, key)
  end

  local function schedule(key, partition)
    unschedule(key)
    local tail = redis.call('HGET', expiryTails, partition)
    write(expiryPrev, key, tail)
    if tail then redis.call('HSET', expiryNext, tail, key)
    else redis.call('HSET', expiryHeads, partition, key) end
    redis.call('HSET', expiryTails, partition, key)
    redis.call('HSET', expiryLists, key, partition)
    local ttl = partition == 'lru' and lruTtl or lfuTtl
    redis.call('HSET', expiresAt, key, numberId(now + ttl))
  end

  local function toGhost(key, ghost)
    -- Expiry, eviction, and promotion victims may have been invalidated without
    -- a preceding lookup. Inspect this entry's generation, not the request key's.
    if ghost ~= 'invalidated' and isInvalidated(key) then ghost = 'invalidated' end
    unschedule(key)
    if isHot(redis.call('HGET', lists, key)) then hotRemove(key) else unlink(key) end
    redis.call('HDEL', data, key)
    redis.call('HDEL', entryTokens, key)
    append(key, ghost)
    if ghost == 'invalidated' then stat('invalidatedRemovals') end
    local limit = ghost == 'invalidated' and icap or gcap
    if size(ghost) > limit then
      stat(ghost == 'invalidated' and 'invalidatedPrunes' or 'ghostPrunes')
      local forgotten = redis.call('HGET', heads, ghost)
      unlink(forgotten)
      redis.call('HDEL', freq, forgotten)
      redis.call('HDEL', lastUsed, forgotten)
    end
  end

  local function expireKey(key)
    local deadline = redis.call('HGET', expiresAt, key)
    if not deadline or tonumber(deadline) > now then return false end
    local partition = redis.call('HGET', expiryLists, key)
    toGhost(key, partition == 'lfu' and 'b2' or 'b1')
    stat(partition == 'lfu' and 'lfuExpirations' or 'lruExpirations')
    return true
  end

  local function cleanup()
    local processed = 0
    while processed < batch do
      local cold = redis.call('HGET', expiryHeads, 'lru')
      local hot = redis.call('HGET', expiryHeads, 'lfu')
      local coldAt = cold and tonumber(redis.call('HGET', expiresAt, cold)) or math.huge
      local hotAt = hot and tonumber(redis.call('HGET', expiresAt, hot)) or math.huge
      if math.min(coldAt, hotAt) > now then break end
      local key = coldAt <= hotAt and cold or hot
      if not expireKey(key) then break end
      processed = processed + 1
    end
    stat('cleanupExpiredEntries', processed)
    return processed
  end

  local function promote(key, t)
    local n = count(key)
    if n < threshold then return end
    if tonumber(redis.call('HGET', state, 'hotSize')) >= cap - target then
      local victim, vf = weakest()
      if not victim then return end
      local removed
      if isInvalidated(victim) then
        toGhost(victim, 'invalidated')
        removed = true
      else
        removed = expireKey(victim)
      end
      if removed then
        -- Do not renew an expired/invalidated victim by demoting it. If a target change left
        -- hot overfull, defer admission rather than scan more expired buckets.
        if tonumber(redis.call('HGET', state, 'hotSize')) >= cap - target then return end
      else
        if n <= vf then return end
        hotRemove(victim)
        append(victim, 'lru')
        schedule(victim, 'lru')
        stat('demotions')
      end
    end
    unlink(key)
    hotAdd(key, t)
    stat('promotions')
  end

  local function restore(key)
    local list = redis.call('HGET', lists, key)
    if list ~= 'b1' and list ~= 'b2' and list ~= 'invalidated' then return 0 end
    if list == 'invalidated' then
      stat('invalidatedRestores')
    else
      stat(list == 'b1' and 'b1Restores' or 'b2Restores')
      local n1, n2 = size('b1'), size('b2')
      if list == 'b1' then target = math.max(1, math.min(cap - 1, target + math.max(1, math.floor(n2 / n1))))
      else target = math.max(1, math.min(cap - 1, target - math.max(1, math.floor(n1 / n2)))) end
      redis.call('HSET', state, 'target', target)
    end
    local idle = math.max(0, now - tonumber(redis.call('HGET', lastUsed, key)))
    local periods = math.floor(idle / halfLife)
    -- Bound exponentiation even for very old ghosts and millisecond half-lives.
    local reduced = periods >= 63 and 0 or math.floor(count(key) / (2 ^ periods))
    if reduced < count(key) then stat('ghostDecays') end
    unlink(key)
    return reduced
  end

  local function trim()
    if redis.call('HLEN', data) <= cap then return end
    if size('lru') > target or tonumber(redis.call('HGET', state, 'hotSize')) == 0 then
      toGhost(redis.call('HGET', heads, 'lru'), 'b1')
      stat('lruEvictions')
    else
      local victim = weakest()
      toGhost(victim, 'b2')
      stat('lfuEvictions')
    end
  end

  local function forget(key)
    local removed = redis.call('HDEL', data, key)
    unschedule(key)
    if isHot(redis.call('HGET', lists, key)) then hotRemove(key) else unlink(key) end
    redis.call('HDEL', freq, key)
    redis.call('HDEL', lastUsed, key)
    redis.call('HDEL', entryTokens, key)
    return removed
  end

  if op == 'invalidate' or op == 'delete' then
    redis.call('HSET', generations, generationField, nextGeneration(), 'mode', mode)
    if op == 'invalidate' then
      if mode == 'key' and redis.call('HEXISTS', data, k) == 1 then toGhost(k, 'invalidated') end
      return 1
    end
  end

  if op == 'cleanup' then
    stat('cleanupCalls')
    return cleanup()
  end
  if op == 'delete' then
    stat('deletes')
    -- Explicit deletion discards history directly, avoiding a temporary ghost
    -- insertion that could prune another key's retained history.
    local deadline = redis.call('HGET', expiresAt, k)
    local expired = deadline and tonumber(deadline) <= now
    if expired then
      local partition = redis.call('HGET', expiryLists, k)
      stat(partition == 'lfu' and 'lfuExpirations' or 'lruExpirations')
    end
    local removed = forget(k)
    if expired then removed = 0 end
    stat('deletedEntries', removed)
    return removed
  end

  -- The requested key is checked even if the maintenance budget is exhausted.
  -- This guarantees that a backlog can never make get return an expired value.
  -- Batch invalidation can rotate this registry without touching local policy.
  -- Validate the stored stamp on reads before serving any value.
  local requestedInvalidated = false
  if op == 'get' or op == 'getWithToken' or op == 'put' or op == 'putIfToken' then
    redis.call('HSETNX', generations, 'mode', mode)
    if isInvalidated(k) then
      toGhost(k, 'invalidated')
      requestedInvalidated = true
    end
  end
  local requestedExpired = expireKey(k)
  cleanup()

  if op == 'get' or op == 'getWithToken' then
    stat('gets')
    local v = false
    if not requestedInvalidated and not requestedExpired then v = redis.call('HGET', data, k) end
    if not v then
      stat('misses')
      if requestedExpired then stat('expiredMisses') end
      local list = redis.call('HGET', lists, k)
      stat(list == 'b1' and 'b1Misses' or (list == 'b2' and 'b2Misses' or
        (list == 'invalidated' and 'invalidatedMisses' or 'coldMisses')))
      if op == 'getWithToken' then return {false, readToken} end
      return false
    end
    stat('hits')
    local t = seq()
    if isHot(redis.call('HGET', lists, k)) then
      stat('lfuHits')
      hotHit(k, t)
    else
      stat('lruHits')
      redis.call('HINCRBY', freq, k, 1)
      touch(k, 'lru')
      promote(k, t)
    end
    redis.call('HSET', lastUsed, k, numberId(now))
    schedule(k, isHot(redis.call('HGET', lists, k)) and 'lfu' or 'lru')
    if op == 'getWithToken' then return {v, readToken} end
    return v
  end

  stat('puts')
  if redis.call('HEXISTS', data, k) == 1 then
    stat('updates')
    local t = seq()
    redis.call('HSET', data, k, value)
    local list = redis.call('HGET', lists, k)
    touch(k, list)
    if isHot(list) then redis.call('HSET', hotTime, k, t) end
  else
    stat('inserts')
    local n = restore(k) + 1
    local t = seq()
    redis.call('HSET', data, k, value)
    redis.call('HSET', freq, k, n)
    append(k, 'lru')
    promote(k, t)
    trim()
  end
  -- A successful fill/replacement is a use. Decay reads the OLD timestamp first.
  redis.call('HSET', lastUsed, k, numberId(now))
  if redis.call('HEXISTS', data, k) == 1 then
    schedule(k, isHot(redis.call('HGET', lists, k)) and 'lfu' or 'lru')
    redis.call('HSET', entryTokens, k, readToken)
  elseif redis.call('HEXISTS', freq, k) == 0 then
    -- The newly filled entry can itself be evicted and its ghost pruned.
    redis.call('HDEL', lastUsed, k)
  end
  return 1
end

---@diagnostic disable-next-line: undefined-global
redis.register_function('adaptive_cache_v7_execute', execute)
---@diagnostic disable-next-line: undefined-global
redis.register_function('adaptive_cache_v7_invalidate', invalidateMany)
