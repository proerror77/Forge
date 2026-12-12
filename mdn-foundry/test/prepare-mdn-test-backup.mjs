import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const verifier = fileURLToPath(new URL('../deploy/verify-mdn-company-backup.mjs', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');

export async function prepareBackup({ fixture, db, target, identity, baseline }) {
  const container = process.env.MDN_TEST_PG_CONTAINER;
  if (!/^mdn-alignment-[a-z0-9]+$/u.test(container) || db.rawSchema !== 'eigos_v030') {
    throw new Error('A dedicated loopback backup fixture is required');
  }
  const path = join(fixture, randomUUID() + '.restore.json');
  const manifestPath = path + '.manifest';
  const dumpPath = path + '.pgdump';
  const { stdout: dump } = await run('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'postgres',
    '--format=custom', '--schema=eigos_v030'], { encoding: 'buffer', maxBuffer: 64_000_000 });
  const { rows: [storage] } = await db.query(`SELECT id::text FROM ${db.schema}.storage_identity WHERE singleton`);
  const manifest = { format:'mdn-company-schema-backup-v1',schema:'eigos_v030',target,
    installationId:identity.installationId,storageId:storage.id,dumpSha256:sha(dump),
    baseline:{workshop:baseline.workshop,resident:baseline.resident} };
  const bytes = JSON.stringify(manifest);
  await Promise.all([writeFile(dumpPath,dump,{mode:0o600}),writeFile(manifestPath,bytes,{mode:0o600})]);
  await run(process.execPath, [verifier, manifestPath, dumpPath, path], { timeout: 90_000 });
  return {path,sha256:sha(await readFile(path)),manifestPath,manifestSha256:sha(bytes),dumpPath};
}
