#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, openSync, closeSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const [manifestPath, dumpPath, receiptPath] = process.argv.slice(2);
const hashFile = async path => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
const bytes = await readFile(manifestPath);
const manifest = JSON.parse(bytes);
if (manifest.format !== 'mdn-company-schema-backup-v1' || manifest.schema !== 'eigos_v030' ||
    !/^[a-f0-9-]{36}$/u.test(manifest.installationId) || !/^[a-f0-9-]{36}$/u.test(manifest.baseline?.workshop?.id) ||
    await hashFile(dumpPath) !== manifest.dumpSha256) {
  throw new Error('Wrong MDNCompany backup manifest or dump');
}
const run = promisify(execFile);
const container = 'mdn-company-backup-verify-' + randomUUID().slice(0, 12);
const docker = (...args) => run('docker', args, { timeout: 180_000, maxBuffer: 512_000 });
await docker('run', '--rm', '--network', 'none', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=synthetic-only', 'postgres:17');
try {
  for (let i = 0; ; i++) {
    try {
      await docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      break;
    } catch (error) {
      if (i >= 25) throw error;
      await delay(1000);
    }
  }
  await docker('exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
    '-c', 'CREATE EXTENSION btree_gist WITH SCHEMA public');
  const fd = openSync(dumpPath, 'r');
  try {
    const restoredHash = createHash('sha256');
    await new Promise((resolve, reject) => {
      const child = execFile('docker', ['exec', '-i', container, 'pg_restore', '-U', 'postgres',
        '--exit-on-error', '--no-owner', '--no-acl', '-d', 'postgres'], { timeout: 180_000 },
      (error) => error ? reject(error) : resolve());
      const stream = createReadStream(dumpPath, { fd, autoClose: false });
      stream.on('data', chunk => restoredHash.update(chunk));
      stream.on('error', error => { child.kill(); reject(error); });
      stream.pipe(child.stdin);
      child.stdin.on('error', () => { /* The restore exit status is authoritative. */ });
    });
    if (restoredHash.digest('hex') !== manifest.dumpSha256) throw new Error('Dump bytes changed during restore');
  } finally { closeSync(fd); }
  const sql = `
    SELECT json_build_object(
      'schema','eigos_v030','storageId',s.id,'anchorId',a.id,
      'workshop',json_build_object('id',w.id,'version',w.solution_version,'release',w.ontology_release,
        'packageDigest',w.package_digest,'solutionConfigDigest',w.solution_config_digest,'bundleDigest',w.bundle_digest),
      'resident',json_build_object('version',r.body->>'version','release',r.digest,
        'definitionDigest',r.definition_digest,'runtimeId',r.runtime_id))
    FROM eigos_v030.storage_identity s
    JOIN eigos_v030.ontology o ON o.id='MDNCompany'
    JOIN eigos_v030.releases r ON r.digest=o.release
    JOIN eigos_v030.solution_installations a ON a.id='${manifest.installationId}'
    JOIN eigos_v030.solution_installations w ON w.id='${manifest.baseline.workshop.id}'
      AND w.ontology=a.ontology AND w.owner=a.owner AND w.customer_id=a.customer_id AND w.solution_id=a.solution_id
    WHERE s.singleton AND a.ontology=o.id AND a.solution_id='mdn-company-workshop' AND w.state='installed'
      AND to_regnamespace('eigos_personal_v100') IS NULL`;
  const { stdout } = await docker('exec', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql);
  const restored = JSON.parse(stdout);
  if (restored.storageId !== manifest.storageId || restored.anchorId !== manifest.installationId ||
      !isDeepStrictEqual(restored.workshop, manifest.baseline.workshop) ||
      !isDeepStrictEqual(restored.resident, manifest.baseline.resident)) {
    throw new Error('Restored baseline differs from the approved manifest');
  }
  const receipt = { format: 'mdn-company-backup-restore-v1', restoreExitCode: 0,
    manifestSha256: createHash('sha256').update(bytes).digest('hex'), dumpSha256: manifest.dumpSha256, restored };
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
} finally {
  await docker('stop', container).catch(() => {});
}
