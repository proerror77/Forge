#!/usr/bin/env bash
# 只使用本机新建的 PostgreSQL 17，拒绝远端 Docker 和已有数据库。
set -euo pipefail
umask 077
[[ $# -eq 5 ]] || { echo '需要 Foundry 引擎目录、Company 源码、隔离演练目录、可信推理程序和新输出目录' >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd -P)"
out="$5"
mkdir -- "$out"
socket=/var/run/docker.sock
if [[ -S "$HOME/.docker/run/docker.sock" ]]; then socket="$HOME/.docker/run/docker.sock"; fi
[[ -S "$socket" ]]
local_docker() {
  env -i PATH="$PATH" HOME="$out" docker --host "unix://$socket" "$@"
}
pg="$(local_docker run --pull never --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=synthetic-only postgres:17)"
trap 'local_docker stop "$pg" >/dev/null' EXIT
for attempt in {1..30}; do
  if local_docker exec "$pg" pg_isready -q; then break; fi
  sleep 1
done
local_docker exec "$pg" pg_isready -q
address="$(local_docker port "$pg" 5432/tcp)"
[[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]]
env -i PATH="$PATH" HOME="$out" node "$here/native.mjs" "$@" "${address##*:}"
