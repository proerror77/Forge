import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installProcessDiagnostics } from './process-diagnostics.mjs';

function parseEnvFile(content) {
  const out = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadPersonalEnv() {
  const homeDir = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  const envFile = join(homeDir, 'env');
  const vars = parseEnvFile(readFileSync(envFile, 'utf8'));
  for (const [k, v] of Object.entries(vars)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
  return {
    homeDir,
    engineDir: resolve(process.env.MDN_FOUNDRY_ENGINE_DIR ?? vars.MDN_FOUNDRY_ENGINE_DIR),
    manifestPath: resolve(process.env.EIGOS_SOLUTION_MANIFEST ?? vars.EIGOS_SOLUTION_MANIFEST),
    tokensFile: resolve(process.env.MDN_PERSONAL_TOKENS_FILE ?? vars.MDN_PERSONAL_TOKENS_FILE),
  };
}

function createTokenVerifier(tokensFile) {
  const doc = JSON.parse(readFileSync(tokensFile, 'utf8'));
  const byToken = new Map();
  for (const [alias, rec] of Object.entries(doc.tokens ?? {})) {
    if (rec && typeof rec.token === 'string' && rec.token.length >= 16) {
      byToken.set(rec.token, {
        owner: rec.owner,
        scopes: rec.scopes,
        clientId: rec.clientId ?? alias,
      });
    }
  }
  return async token => {
    const p = byToken.get(token);
    if (!p) throw new Error('Invalid PersonalLife access token');
    return p;
  };
}

// Foundry 0.19 在各进程内部创建连接池。三个角色都通过 assemble 接收自己的 db。
// 仅调整主池后续借用和空闲回收策略，保留现有容量、SQL 超时和只读副本设置。
export function withResidentPrimaryPool(installation, role) {
  return {
    ...installation,
    assemble(db) {
      const options = db.pool?.options;
      if (!options || !Number.isInteger(options.max) || options.max < 1) {
        throw new Error('Expected a bounded Foundry primary pool');
      }
      const floor = role === 'gateway' ? 4 : 2;
      options.min = Math.min(options.max, Math.max(options.min ?? 0, floor));
      options.idleTimeoutMillis = 90_000;
      options.connectionTimeoutMillis = 20_000;
      options.keepAlive = true;
      options.keepAliveInitialDelayMillis = 30_000;
      console.log(JSON.stringify({
        event: 'resident_primary_pool', role, min: options.min, max: options.max,
        connectMs: options.connectionTimeoutMillis, idleMs: options.idleTimeoutMillis,
      }));
      return installation.assemble(db);
    },
  };
}

async function main() {
  installProcessDiagnostics(process.argv[2] ?? 'resident');
  const mode = process.argv[2];
  if (!['gateway', 'worker', 'indexer'].includes(mode)) {
    throw new Error('用法: node personal-foundry/deploy/resident-host.mjs <gateway|worker|indexer>');
  }

  const paths = loadPersonalEnv();
  const fromEngine = rel => import(pathToFileURL(resolve(paths.engineDir, rel)).href);
  const engineRequire = createRequire(resolve(paths.engineDir, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [{ loadInstallation }] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
  ]);
  const installation = withResidentPrimaryPool(await loadInstallation(paths.manifestPath), mode);

  if (mode === 'worker') {
    const { startWorker } = await fromEngine('apps/worker/start.js');
    console.log(JSON.stringify({
      event: 'personal_resident_start',
      role: 'worker',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    }));
    await startWorker(installation);
    return;
  }

  if (mode === 'indexer') {
    const { startIndexer } = await fromEngine('apps/indexer/start.js');
    console.log(JSON.stringify({
      event: 'personal_resident_start',
      role: 'indexer',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    }));
    await startIndexer(installation);
    return;
  }

  const [
    { openInstallation },
    { createHostApp },
    { readConfig },
    expressModule,
  ] = await Promise.all([
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
    importEngineDep('express'),
  ]);
  const express = expressModule.default;
  const { db } = openInstallation(installation);
  const capabilities = installation.assemble(db);
  let verifyToken = createTokenVerifier(paths.tokensFile);
  let sessions;
  if (process.env.FOUNDRY_AIFDE_URL?.replace(/\/$/, '') === 'http://127.0.0.1:8787') {
    const { assertResident, loadBinding, sessionHost } = await import(join(homedir(), '.local/share/mdn-agents-local/bin/workbench-sessions.mjs'));
    assertResident('PersonalLife', paths);
    sessions = sessionHost(loadBinding('PersonalLife'), JSON.parse(readFileSync(paths.tokensFile, 'utf8')).tokens.operator);
    verifyToken = sessions.verify(verifyToken);
  }
  const config = readConfig({
    DATABASE_URL: process.env.DATABASE_URL,
    HOST: process.env.HOST ?? '127.0.0.1',
    PORT: process.env.PORT ?? '4781',
    PUBLIC_URL: process.env.PUBLIC_URL ?? 'http://127.0.0.1:4781',
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: process.env.EIGOS_DEV_TOKEN,
    // Foundry D1 pipelines for the personal stream sources (2026-12-04): the gateway builds its
    // data connection and snapshot services from these, as the MDN Company host does.
    EIGOS_PIPELINE_SNAPSHOT_DIR: process.env.EIGOS_PIPELINE_SNAPSHOT_DIR,
    EIGOS_PIPELINE_INPUT_ROOTS: process.env.EIGOS_PIPELINE_INPUT_ROOTS,
  });

  const host = createHostApp(config, db, capabilities, installation.model.document.id, verifyToken, undefined,
    sessions ? { aiFde: { env: sessions.env } } : undefined);
  const app = express();
  sessions?.install(app);
  app.use(express.json({ limit: '4mb' }));
  app.use(host.app);

  const port = Number(process.env.PORT ?? 4781);
  const bindHost = process.env.HOST ?? '127.0.0.1';
  const server = app.listen(port, bindHost, () => {
    console.log(JSON.stringify({
      event: 'personal_resident_start',
      role: 'gateway',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      url: `http://${bindHost}:${port}`,
      startedAt: new Date().toISOString(),
    }));
  });

  const shutdown = async () => {
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}
