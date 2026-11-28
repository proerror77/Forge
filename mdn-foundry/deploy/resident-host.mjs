import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function parseEnvFile(content) {
  const parsed = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

function loadEnvIntoProcess() {
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const envFile = resolve(process.env.MDN_COMPANY_ENV_FILE ?? join(homeDir, 'env'));
  if (existsSync(envFile)) {
    const vars = parseEnvFile(readFileSync(envFile, 'utf8'));
    for (const [key, value] of Object.entries(vars)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
  if (!process.env.MDN_COMPANY_HOME) process.env.MDN_COMPANY_HOME = homeDir;
  if (!process.env.EIGOS_SOLUTION_MANIFEST) {
    process.env.EIGOS_SOLUTION_MANIFEST = join(homeDir, 'installation', 'installation.json');
  }
  if (!process.env.MDN_COMPANY_TOKENS_FILE) {
    process.env.MDN_COMPANY_TOKENS_FILE = join(homeDir, 'tokens.json');
  }
  if (!process.env.MDN_COMPANY_POLICY_FILE) {
    process.env.MDN_COMPANY_POLICY_FILE = join(homeDir, 'runtime', 'mcp-permissions-matrix.json');
  }
  if (!process.env.MDN_FOUNDRY_ENGINE_DIR) {
    process.env.MDN_FOUNDRY_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
  }
  return {
    homeDir: resolve(process.env.MDN_COMPANY_HOME),
    envFile,
    engineDir: resolve(process.env.MDN_FOUNDRY_ENGINE_DIR),
    manifestPath: resolve(process.env.EIGOS_SOLUTION_MANIFEST),
    tokensFile: resolve(process.env.MDN_COMPANY_TOKENS_FILE),
    policyFile: resolve(process.env.MDN_COMPANY_POLICY_FILE),
  };
}

function sha256Buffer(text) {
  return createHash('sha256').update(String(text)).digest();
}

function createTokenVerifier(tokensDoc) {
  const entries = [];
  for (const [alias, record] of Object.entries(tokensDoc.tokens ?? {})) {
    if (!record || typeof record.token !== 'string' || record.token.length < 16) continue;
    entries.push({
      alias,
      digest: sha256Buffer(record.token),
      principal: {
        owner: record.owner ?? tokensDoc.owner ?? 'sonic',
        scopes: Array.isArray(record.scopes) ? [...record.scopes] : [],
        clientId: record.clientId ?? alias,
      },
    });
  }
  return async token => {
    if (typeof token !== 'string' || !token) throw new Error('Invalid access token');
    const candidate = sha256Buffer(token);
    let matched = null;
    for (const entry of entries) {
      if (entry.digest.length === candidate.length && timingSafeEqual(entry.digest, candidate)) {
        matched = entry.principal;
      }
    }
    if (!matched) throw new Error('Invalid access token');
    return matched;
  };
}

function resolveRoleForPrincipal(matrix, principal) {
  for (const [roleName, profile] of Object.entries(matrix.profiles ?? {})) {
    if (profile.clients?.some(entry => entry.clientId === principal.clientId)) {
      return { roleName, profile };
    }
  }
  return null;
}

function allowedActionsFor(profile, ontologyVersion) {
  if (Array.isArray(profile.allowedActions)) return new Set(profile.allowedActions);
  const actions = new Set();
  if (ontologyVersion.startsWith('0.1.')) {
    for (const name of profile.allowedActions?.v0_1_0 ?? []) actions.add(name);
  } else {
    for (const name of profile.allowedActions?.v0_2_0 ?? []) actions.add(name);
  }
  return actions;
}

function excludedFunctionsFor(profile, ontologyId) {
  const excluded = new Set();
  const prefix = `${ontologyId}/function/`;
  for (const entry of profile.resourceGrants?.functions?.exclude ?? []) {
    excluded.add(entry.startsWith(prefix) ? entry.slice(prefix.length) : entry);
  }
  return excluded;
}

function normalizePath(rawPath) {
  if (!rawPath || rawPath === '/') return '/';
  return rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
}

function matchesDeniedEndpoint(deniedEndpoints, method, rawPath) {
  const path = normalizePath(rawPath);
  const exact = `${method} ${path}`;
  if (deniedEndpoints.has(exact)) return true;
  if ((path === '/a2a' || path.startsWith('/a2a/')) && deniedEndpoints.has(`${method} /a2a`)) {
    return true;
  }
  if (
    method === 'POST' &&
    /^\/ontology\/scenarios\/[^/]+\/discard$/.test(path) &&
    deniedEndpoints.has('POST /ontology/scenarios/:id/discard')
  ) {
    return true;
  }
  return false;
}

function createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion) {
  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return next();

    let principal;
    try {
      principal = await verifyToken(token);
    } catch {
      return next();
    }
    if (!principal) return next();

    const resolved = resolveRoleForPrincipal(matrix, principal);
    if (!resolved || resolved.roleName === 'operator') return next();

    const { roleName, profile } = resolved;
    const denyHttp = (message, actionName) => {
      res.status(403).json({
        error: message,
        policyRole: roleName,
        ...(actionName ? { deniedAction: actionName } : {}),
      });
    };
    const buildMcpDenyPayload = (id, message, actionName) => ({
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: {
          status: 403,
          error: message,
          policyRole: roleName,
          ...(actionName ? { deniedAction: actionName } : {}),
        },
      },
    });

    const allowedActions = allowedActionsFor(profile, ontologyVersion);
    const deniedActions = new Set(profile.deniedActions ?? []);
    const deniedTools = new Set(profile.deniedMcpTools ?? []);
    const deniedEndpoints = new Set(profile.deniedHttpEndpoints ?? []);
    const excludedFunctions = excludedFunctionsFor(profile, ontologyId);

    const isActionDenied = actionName => {
      if (!actionName || typeof actionName !== 'string') return true;
      if (deniedActions.has('*') || deniedActions.has(actionName)) return true;
      if (allowedActions.has('*')) return false;
      return !allowedActions.has(actionName);
    };

    const reqPath = normalizePath(req.path);

    // 1. Enforce denied HTTP endpoints (including /a2a, /tasks, /ontology/function-artifacts, /ontology/scenarios, etc.)
    if (matchesDeniedEndpoint(deniedEndpoints, req.method, reqPath)) {
      return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${reqPath}'`);
    }

    // 2. Enforce action-level policy on HTTP POST /ontology/actions
    if (req.method === 'POST' && reqPath === '/ontology/actions') {
      const actionName = req.body?.action;
      if (isActionDenied(actionName)) {
        return denyHttp(
          `Policy role '${roleName}' is denied action '${actionName ?? '<unspecified>'}'`,
          actionName,
        );
      }
      return next();
    }

    // 3. Enforce function-level policy on HTTP POST /ontology/functions
    if (req.method === 'POST' && reqPath === '/ontology/functions') {
      const fnName = req.body?.function;
      if (typeof fnName === 'string' && excludedFunctions.has(fnName)) {
        return denyHttp(`Policy role '${roleName}' is denied function '${fnName}'`);
      }
      return next();
    }

    // 4. Enforce service-level policy on HTTP POST /ontology/services/:operation
    if (req.method === 'POST' && reqPath.startsWith('/ontology/services/')) {
      const operation = reqPath.slice('/ontology/services/'.length);
      if (deniedTools.has('ontology_' + operation)) {
        return denyHttp(`Policy role '${roleName}' is denied service '${operation}'`);
      }
      if (operation === 'validate_action' && isActionDenied(req.body?.action)) {
        return denyHttp(
          `Policy role '${roleName}' is denied validating action '${req.body?.action ?? '<unspecified>'}'`,
          req.body?.action,
        );
      }
      return next();
    }

    // 5. Enforce tool/action/function policy on MCP POST /mcp (supports single and batch JSON-RPC calls)
    if (req.method === 'POST' && reqPath === '/mcp') {
      const evaluateRpc = rpc => {
        if (!rpc || typeof rpc !== 'object' || rpc.method !== 'tools/call') return null;
        const toolName = rpc.params?.name;
        const toolArgs = rpc.params?.arguments ?? {};
        if (deniedTools.has(toolName)) {
          return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied MCP tool '${toolName}'`);
        }
        if (toolName === 'apply_ontology_action' || toolName === 'ontology_validate_action') {
          const actionName = toolArgs.action;
          if (isActionDenied(actionName)) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied action '${actionName ?? '<unspecified>'}'`,
              actionName,
            );
          }
        }
        if (toolName === 'evaluate_ontology' || toolName === 'stream_ontology_function') {
          const fnName = toolArgs.function;
          if (typeof fnName === 'string' && excludedFunctions.has(fnName)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied function '${fnName}'`);
          }
        }
        return null;
      };

      if (Array.isArray(req.body)) {
        for (const item of req.body) {
          const denied = evaluateRpc(item);
          if (denied) {
            res.status(200).json(req.body.map(entry => evaluateRpc(entry) ?? denied));
            return;
          }
        }
      } else {
        const denied = evaluateRpc(req.body);
        if (denied) {
          res.status(200).json(denied);
          return;
        }
      }
    }

    return next();
  };
}

async function main() {
  const mode = process.argv[2];
  if (!['gateway', 'worker', 'indexer'].includes(mode)) {
    throw new Error('用法: node resident-host.mjs <gateway|worker|indexer>');
  }

  const paths = loadEnvIntoProcess();
  const fromEngine = rel => import(pathToFileURL(resolve(paths.engineDir, rel)).href);
  const engineRequire = createRequire(resolve(paths.engineDir, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [{ loadInstallation }] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
  ]);
  const installation = await loadInstallation(paths.manifestPath);

  if (mode === 'worker') {
    const { startWorker } = await fromEngine('apps/worker/start.js');
    console.log(JSON.stringify({
      event: 'resident_start',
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
      event: 'resident_start',
      role: 'indexer',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    }));
    await startIndexer(installation);
    return;
  }

  // Gateway mode with Layer 3 Action Policy Gate
  const [
    { readConfig },
    { openInstallation, checkInstallation },
    { assertOwnerIsolation },
    { createHostApp },
    expressModule,
  ] = await Promise.all([
    fromEngine('packages/core/config.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/owner-isolation.js'),
    fromEngine('apps/gateway/host.js'),
    importEngineDep('express'),
  ]);

  const express = expressModule.default;
  const config = readConfig();
  const tokensDoc = JSON.parse(await readFile(paths.tokensFile, 'utf8'));
  const matrix = JSON.parse(await readFile(paths.policyFile, 'utf8'));
  const verifyToken = createTokenVerifier(tokensDoc);

  const { db } = openInstallation(installation);
  await assertOwnerIsolation(db);

  const capabilities = installation.assemble(db);
  const ontologyId = installation.model.document.id;
  const ontologyVersion = installation.model.document.version;
  const gateway = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  await checkInstallation(installation, gateway.metadata, capabilities);

  const outerApp = express();
  outerApp.disable('x-powered-by');
  outerApp.use(
    [
      '/mcp',
      '/ontology/services',
      '/ontology/actions',
      '/ontology/functions',
      '/ontology/query',
      '/ontology/scenarios',
      '/tasks',
      '/a2a',
    ],
    express.json({ limit: '2mb' }),
  );
  outerApp.use(createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion));
  outerApp.use(gateway.app);

  const server = outerApp.listen(config.PORT, config.HOST, () => {
    console.log(JSON.stringify({
      event: 'resident_start',
      role: 'gateway',
      host: config.HOST,
      port: config.PORT,
      publicUrl: config.PUBLIC_URL,
      ontology: ontologyId,
      version: ontologyVersion,
      definitionDigest: installation.model.digest,
      owner: tokensDoc.owner ?? process.env.MDN_COMPANY_OWNER ?? 'sonic',
      profilesLoaded: Object.keys(matrix.profiles ?? {}),
      identitiesLoaded: Object.keys(tokensDoc.tokens ?? {}),
      startedAt: new Date().toISOString(),
    }));
  });

  let shuttingDown = false;
  const close = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
