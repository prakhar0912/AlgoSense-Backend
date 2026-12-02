#!lua name=adaptive_cache_v1
-- All eight Redis keys must be supplied explicitly in a single hash slot.
-- Logical entry keys are hash fields / ZSET members, never generated Redis keys.
local function execute(keys, args)
  ---@diagnostic disable-next-line: undefined-global
  local redis = redis
  if #keys ~= 8 or #args ~= 8 then
    return redis.error_reply('CACHE_INVALID_ARGUMENTS')
  end
  if args[1] ~= 'get' and args[1] ~= 'put' and args[1] ~= 'delete' and args[1] ~= 'clear' then
    return redis.error_reply('CACHE_UNKNOWN_OPERATION')
  end
  local data, lru, lfu, freq, state, b1, b2, order = unpack(keys)
  local op, k, value = args[1], args[2], args[3]
  local function integer(s, minimum)
    local n = tonumber(s)
    if not n or n ~= math.floor(n) or n < minimum or n > 9007199254740991 then return nil end
    return n
  end
  local cap, initial, threshold, interval, gcap = integer(args[4], 2), integer(args[5], 1), integer(args[6], 2),
      integer(args[7], 1), integer(args[8], 1)
  if not cap or not initial or initial >= cap or not threshold or not interval or not gcap then
    return redis.error_reply('CACHE_INVALID_OPTIONS')
  end
  -- Reset permits a configuration change and removes all eviction history.
  if op == 'clear' then
    redis.call('DEL', unpack(keys))
    return 1
  end
  local function clamp(x) return math.max(1, math.min(cap - 1, x)) end
  local config = table.concat({ args[4], args[5], args[6], args[7], args[8] }, ':')
  local oldConfig = redis.call('HGET', state, 'config')
  if oldConfig and oldConfig ~= config then return redis.error_reply('CACHE_CONFIG_MISMATCH') end
  if not oldConfig then
    redis.call('HSET', state, 'config', config, 'target', initial, 'clock', 0, 'ticks', 0)
  end
  local target = tonumber(redis.call('HGET', state, 'target'))
  local function count(key) return tonumber(redis.call('HGET', freq, key) or '0') end
  local function seq() return redis.call('HINCRBY', state, 'clock', 1) end
  local function member(key, t) return string.format('%016.0f', t) .. ':' .. key end
  local function hotRemove(key)
    local m = redis.call('HGET', order, key)
    if m then
      redis.call('ZREM', lfu, m); redis.call('HDEL', order, key)
    end
  end
  local function hotAdd(key, t)
    hotRemove(key)
    local m = member(key, t)
    redis.call('ZADD', lfu, count(key), m)
    redis.call('HSET', order, key, m)
  end
  local function weakest()
    local r = redis.call('ZRANGE', lfu, 0, 0, 'WITHSCORES')
    if #r == 0 then return nil, nil end
    return string.sub(r[1], 18), tonumber(r[2])
  end
  local function tick()
    if redis.call('HINCRBY', state, 'ticks', 1) < interval then return end
    redis.call('HSET', state, 'ticks', 0)
    -- Bounded but synchronous O(n) / O(n log n) aging; not intended for huge caches.
    local all = redis.call('HGETALL', freq)
    for i = 1, #all, 2 do
      local key = all[i]
      local n = math.floor(tonumber(all[i + 1]) / 2)
      if redis.call('HEXISTS', data, key) == 1 then n = math.max(1, n) end
      redis.call('HSET', freq, key, n)
      local m = redis.call('HGET', order, key)
      if m then redis.call('ZADD', lfu, n, m) end
    end
  end
  local function promote(key, t)
    local n = count(key)
    if n < threshold then return end
    if redis.call('ZCARD', lfu) >= cap - target then
      local victim, vf = weakest()
      if not victim or n <= vf then return end
      hotRemove(victim)
      redis.call('ZADD', lru, t, victim)
    end
    redis.call('ZREM', lru, key)
    hotAdd(key, t)
  end
  local function restore(key)
    local a = redis.call('ZSCORE', b1, key)
    local b = redis.call('ZSCORE', b2, key)
    if not a and not b then return 0 end
    local n1, n2 = redis.call('ZCARD', b1), redis.call('ZCARD', b2)
    if a then
      target = clamp(target + math.max(1, math.floor(n2 / n1)))
    else
      target = clamp(target - math.max(1, math.floor(n1 / n2)))
    end
    redis.call('HSET', state, 'target', target)
    redis.call('ZREM', b1, key); redis.call('ZREM', b2, key)
    return count(key)
  end
  local function evict(key, ghost, other, t)
    redis.call('HDEL', data, key)
    redis.call('ZREM', other, key)
    redis.call('ZADD', ghost, t, key)
    if redis.call('ZCARD', ghost) > gcap then
      local removed = redis.call('ZPOPMIN', ghost, 1)
      if #removed > 0 then redis.call('HDEL', freq, removed[1]) end
    end
  end
  local function trim(t)
    while redis.call('HLEN', data) > cap do
      if redis.call('ZCARD', lru) > target or redis.call('ZCARD', lfu) == 0 then
        local r = redis.call('ZPOPMIN', lru, 1)
        evict(r[1], b1, b2, t)
      else
        local victim = weakest()
        hotRemove(victim)
        evict(victim, b2, b1, t)
      end
    end
  end
  if op == 'delete' then
    -- Explicit invalidation also forgets frequencies and ghost history.
    local removed = redis.call('HDEL', data, k)
    hotRemove(k)
    redis.call('ZREM', lru, k)
    redis.call('HDEL', freq, k)
    redis.call('ZREM', b1, k)
    redis.call('ZREM', b2, k)
    return removed
  elseif op == 'get' then
    local v = redis.call('HGET', data, k)
    if not v then return false end
    tick()
    local t = seq()
    redis.call('HINCRBY', freq, k, 1)
    if redis.call('HEXISTS', order, k) == 1 then
      hotAdd(k, t)
    else
      redis.call('ZADD', lru, t, k); promote(k, t)
    end
    return v
  elseif op == 'put' then
    if redis.call('HEXISTS', data, k) == 1 then
      local t = seq()
      redis.call('HSET', data, k, value)
      if redis.call('HEXISTS', order, k) == 1 then
        hotAdd(k, t)
      else
        redis.call('ZADD', lru, t, k)
      end
    else
      tick()
      local n = restore(k) + 1
      local t = seq()
      redis.call('HSET', data, k, value)
      redis.call('HSET', freq, k, n)
      redis.call('ZADD', lru, t, k)
      promote(k, t)
      trim(t)
    end
    return 1
  end
  return redis.error_reply('CACHE_UNKNOWN_OPERATION')
end

-- Even get writes recency/frequency. Use FCALL against the primary, not FCALL_RO.
---@diagnostic disable-next-line: undefined-global
redis.register_function('adaptive_cache_v1_execute', execute)
