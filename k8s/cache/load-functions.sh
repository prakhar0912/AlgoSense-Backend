#!/bin/sh
set -eu

functions_file="${1:-/cache-functions/adaptiveCache.lua}"
redis_port="${2:-6379}"

# postStart runs alongside redis-server, so wait for this container's own server.
# This cannot be a regular init container: the main server has not started then.
attempt=0
until [ "$(timeout 5 redis-cli --raw -h 127.0.0.1 -p "$redis_port" PING 2>/dev/null)" = "PONG" ]; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    echo "Cache Redis did not start in time" >&2
    exit 1
  fi
  sleep 1
done

# -e makes Redis errors fail the hook. Kubernetes restarts the container after
# hook failure; startup/readiness also require the registered function to exist.
library="$(timeout 10 redis-cli -e --raw -h 127.0.0.1 -p "$redis_port" -x FUNCTION LOAD REPLACE < "$functions_file")"
if [ "$library" != "adaptive_cache_v4" ]; then
  echo "Unexpected cache function library" >&2
  exit 1
fi
