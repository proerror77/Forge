#!/usr/bin/env bash
# 隔离合成验收。仅挂载指定的只读引擎和本项目源码，不连接生产数据库。
set -euo pipefail
cd "$(dirname "$0")/.."
engine="${MDN_FOUNDRY_ROOT:?set MDN_FOUNDRY_ROOT to the standalone Foundry package root}"
test -f "$engine/dist/engine/packages/runtime/installation.js"
pg=$(docker run --rm -d --pull=never --network none --cpus=1 --memory=384m \
  -e POSTGRES_PASSWORD=synthetic-only -e POSTGRES_DB=rulefixture -e PGPORT=55448 \
  postgres:17 postgres -p 55448 -c listen_addresses=127.0.0.1)
trap 'docker stop --timeout 10 "$pg" >/dev/null' EXIT
for i in {1..60}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -p 55448 -U postgres -d rulefixture >/dev/null; then break; fi
  sleep 1
done
docker run --pull=never --rm --network "container:$pg" --cpus=1 --memory=512m \
  -v "$PWD:/proof:ro" -v "$engine:/engine:ro" -e HTTP_OBSERVATION_ISOLATED=1 \
  node:22.22.3-bookworm-slim node /proof/deploy/registered-crawl.pg.mjs
