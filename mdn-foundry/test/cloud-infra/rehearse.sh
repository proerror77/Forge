#!/usr/bin/env bash
# 仅在空目录和本机一次性 PostgreSQL 中演练，绝不使用现有云配置。
set -euo pipefail
umask 077
[[ $# == 4 ]] || { echo '参数为 Apollo 目录、Foundry 引擎目录、另一版 Company 源码、新输出目录' >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd -P)"
mkdir -- "$4"
out="$(cd "$4" && pwd -P)"
socket=/var/run/docker.sock
if [[ -S "$HOME/.docker/run/docker.sock" ]]; then socket="$HOME/.docker/run/docker.sock"; fi
[[ -S "$socket" ]]
local_docker() {
  env -i PATH="$PATH" HOME="$out" docker --host "unix://$socket" "$@"
}
pg="$(local_docker run --pull never --rm -d --tmpfs /var/lib/postgresql/data:rw,size=512m -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=synthetic-only postgres:17)"
trap 'local_docker stop "$pg" >/dev/null' EXIT
for attempt in {1..60}; do
  if local_docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q; then break; fi
  sleep 1
done
local_docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q
address="$(local_docker port "$pg" 5432/tcp)"
[[ "$address" =~ ^127\.0\.0\.1:[0-9]+$ ]]
mkdir "$out/bin"
ln -s "$(command -v node)" "$out/bin/node"
for name in aliyun gcloud; do
  cp "$here/fixture.mjs" "$out/bin/$name.mjs"
  ln -s "$name.mjs" "$out/bin/$name"
  chmod 700 "$out/bin/$name.mjs"
done
# 子进程只可按名找到 Node 与两个模拟命令。
env -i PATH="$out/bin" HOME="$out" node "$here/rehearse.mjs" "$1" "$2" "$3" "$out" "${address##*:}"
