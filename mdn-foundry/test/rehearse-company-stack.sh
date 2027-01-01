#!/usr/bin/env bash
# 在一次性目录中演练，所有输入均为受信任的本地构建或源码。
set -euo pipefail
umask 077
[[ $# == 6 ]] || { echo '用法：bash rehearse-company-stack.sh <引擎目录> <Company 源码> <Agents 仓库> <API 二进制> <Apollo 仓库> <新输出目录>' >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd -P)"
engine="$(cd "$1" && pwd -P)"
company="$(cd "$2" && pwd -P)"
agents="$(cd "$3" && pwd -P)"
api="$(cd "$(dirname "$4")" && pwd -P)/$(basename "$4")"
apollo="$(cd "$5" && pwd -P)"
[[ -x "$api" && -f "$api" && -f "$engine/implementation.json" && -f "$apollo/platform-baseline.mjs" ]]
mkdir -- "$6"
cd "$6"
out="$(pwd -P)"
scratch="$(mktemp -d "$out/work.XXXXXXXX")"
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1], {recursive:true})" "$scratch"' EXIT
mkdir -p "$scratch/scripts/lib" "$scratch/config"
cp "$agents/config/policy.stage1.yaml" "$scratch/config/"
cp -R "$agents/db" "$scratch/"
cp "$agents/scripts/verify-three-repo-foundry-live-e2e.sh" "$scratch/scripts/"
cp "$agents/scripts/lib/"{live-replay-mock-server,mdn-foundry-e2e-harness}.mjs "$scratch/scripts/lib/"
cp "$here/company-stack/ledger.sh" "$scratch/"
(
  cd "$scratch"
  shasum -a 256 -c "$here/company-stack/harness.sha256"
  GIT_CEILING_DIRECTORIES="$out" git apply --no-index --unidiff-zero "$here/company-stack/harness.patch"
  bash -n scripts/verify-three-repo-foundry-live-e2e.sh
  for file in scripts/lib/*.mjs; do node --check "$file"; done
)
# 不继承业务账号、模型服务、代理、网关地址或生产数据库配置。
isolated() { env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" NO_PROXY=127.0.0.1,localhost "$@"; }
isolated node "$here/rehearse-company-p0.mjs" "$engine" "$company" "$out/company-p0.json"
isolated node "$company/package-installation.mjs" "$engine" "$scratch/pkg"
tar -cf "$scratch/company.tar" -C "$scratch/pkg" .
isolated COMPANY_RUN="$out/company-p0.json" EVIDENCE_DIR="$out" MDN_AGENTS_BIN="$api" \
  MDN_FOUNDRY_ENGINE_DIR="$engine" FORGE_MDN_FOUNDRY_DIR="$company" \
  bash "$scratch/scripts/verify-three-repo-foundry-live-e2e.sh"
isolated node "$here/company-stack/verify.mjs" "$apollo" "$engine" "$api" "$scratch" "$out"
