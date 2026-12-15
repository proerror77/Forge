#!/usr/bin/env bash
# Stage, never activate. Pass an untouched 0.8.1 backup and the reviewed fix commit.
# Keep the original definition, co-hosted solutions, audit links and series IDs.
set -euo pipefail
umask 077
backup=${1:?usage: stage-seo-identity-v081.sh /absolute/original-backup reviewed-commit}
commit=${2:?reviewed commit required}
[[ "$backup" == /* ]]
root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
commit="$(git -C "$root" rev-parse --verify --end-of-options "$commit^{commit}")"
candidate="$backup/seo-candidate"
test ! -e "$candidate"
stage="$(mktemp -d "$backup/.stage-seo-identity.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
mkdir -p mdn-foundry/sync
cp -R "$backup/installation" installation
cp installation/implementation.mjs mdn-foundry/
cp "$backup/extract-seo-geo-inputs.mjs" mdn-foundry/sync/
# Exact preimages prevent unrelated versions or upstream changes entering 0.8.1.
shasum -a 256 -c <<'CHECK'
5d98553b2f1a0588dbe8049eb6a54434a16fe9d0b777f217d274fc574267c614  mdn-foundry/implementation.mjs
b2f6c2b8d92b279c71fab9a8837a7292054c426641a9ced4ff36618e40ef808b  mdn-foundry/sync/extract-seo-geo-inputs.mjs
CHECK
git -C "$root" diff -U2 f2b3acf0ff9788195d9a15d7e62a52290b379b28 "$commit" -- mdn-foundry/implementation.mjs mdn-foundry/sync/extract-seo-geo-inputs.mjs > identity.patch
git apply --whitespace=error identity.patch
mv mdn-foundry/implementation.mjs installation/
mv mdn-foundry/sync/extract-seo-geo-inputs.mjs .
rmdir mdn-foundry/sync mdn-foundry
node --check installation/implementation.mjs
node --check extract-seo-geo-inputs.mjs
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { canonicalWebPages } from './installation/implementation.mjs';
assert.ok(readFileSync('extract-seo-geo-inputs.mjs', 'utf8').includes(canonicalWebPages.toString()));
const path = 'installation/installation.json';
const manifest = JSON.parse(readFileSync(path));
assert.equal(manifest.definitionDigest, '12a4921ccd1e595d92e1b32a2f1f940bce9ded06589636e397875a02b34a24e1');
assert.equal(manifest.implementation.file, 'implementation.mjs');
manifest.implementation.sha256 = createHash('sha256').update(readFileSync('installation/implementation.mjs')).digest('hex');
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
JS
mv "$stage" "$candidate"
trap - EXIT
printf 'Staged %s in %s\n' "$commit" "$candidate"
