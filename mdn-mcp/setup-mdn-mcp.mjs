import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOME_DIR = resolve(process.env.MDN_MCP_HOME ?? join(homedir(), '.mdn-mcp'));
const RUNTIME_DIR = join(HOME_DIR, 'runtime');
const LOGS_DIR = join(HOME_DIR, 'logs');
const CLIENTS_DIR = join(HOME_DIR, 'mcp-clients');
const TOKENS_FILE = join(HOME_DIR, 'tokens.json');
const PORT = Number(process.env.MDN_MCP_PORT ?? 4782);
const LABEL = 'com.mandonothing.mdn-mcp.gateway';
const PLIST_PATH = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const NODE_BIN = existsSync(join(homedir(), '.hermes/node/bin/node'))
  ? join(homedir(), '.hermes/node/bin/node')
  : process.execPath;

export const GEO_BOT_ALLOWED_TOOLS = Object.freeze([
  'mdn_whoami',
  'mdn_ontology_overview',
  'mdn_handoff_to_hermes_pa',
  'company_query_objects',
  'company_get_object',
  'company_GetSeoGeoOpsOverview',
  'company_ListWebPages',
  'company_ListBuyerIntentClusters',
  'company_ListGeoCitationRuns',
  'company_ListDistributionAssets',
  'company_ListGrowthHypotheses',
  'company_CheckGrowthMachineryCompliance',
  'company_RegisterWebPage',
  'company_RegisterBuyerIntentCluster',
  'company_ProposeGrowthHypothesis',
  'company_AdvanceGrowthHypothesisStage',
  'company_RecordGrowthPrMerged',
  'company_ConfirmWebPageDeployment',
  'company_VerifySearchRecrawl',
  'company_RecordGeoCitationRun',
  'company_ProposeExternalDistribution',
  'company_VerifyExternalDistribution',
  'company_RecordDependency',
  'company_ResolveDependency',
  'company_SubmitScenarioReview',
  'company_SubmitScenarioReviewForMerge',
  'company_create_scenario',
  'company_list_scenarios',
  'company_inspect_scenario',
]);

export const DEFAULT_TOKEN_SPECS = Object.freeze({
  operator: {
    clientId: 'mdn-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  },
  hermes: {
    clientId: 'mdn-hermes-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  },
  codex: {
    clientId: 'mdn-codex-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  },
  'company-viewer': {
    clientId: 'pa-hermes-readonly',
    role: 'viewer',
    ontologies: ['company'],
    upstreamAliases: { company: 'hermes-readonly' },
  },
  'company-sales-viewer': {
    clientId: 'pa-sales-readonly',
    role: 'viewer',
    ontologies: ['company'],
    upstreamAliases: { company: 'sales-readonly' },
  },
  'company-reviewer': {
    clientId: 'pa-curator-internal',
    role: 'reviewer',
    ontologies: ['company'],
    upstreamAliases: { company: 'pa-curator' },
  },
  'geo-bot': {
    clientId: 'geo-bot',
    role: 'reviewer',
    ontologies: ['company'],
    upstreamAliases: { company: 'geo-bot' },
    allowLiveActions: true,
    allowedTools: [...GEO_BOT_ALLOWED_TOOLS],
  },
});

function ensureDir(dir, mode = 0o700) {
  mkdirSync(dir, { recursive: true, mode });
  chmodSync(dir, mode);
}

function writeSecretJson(filePath, obj) {
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  chmodSync(filePath, 0o600);
}

export function makeToken() {
  return `mdn_mcp_${randomBytes(24).toString('base64url')}`;
}

export function buildProvisionedTokensDoc(existingDoc = {}, port = PORT) {
  const prev = existingDoc?.tokens && typeof existingDoc.tokens === 'object' ? existingDoc.tokens : {};
  const tokens = {};

  // Preserve custom scoped client tokens configured outside DEFAULT_TOKEN_SPECS
  for (const [alias, rec] of Object.entries(prev)) {
    if (!Object.hasOwn(DEFAULT_TOKEN_SPECS, alias) && rec) {
      if (typeof rec === 'object' && !Array.isArray(rec) && typeof rec.token === 'string') {
        tokens[alias] = { ...rec };
      }
    }
  }

  // Provision / upgrade standard operator & least-privilege PA tokens idempotently,
  // strictly preserving any administrator-configured authorization restrictions on existing records.
  for (const [alias, spec] of Object.entries(DEFAULT_TOKEN_SPECS)) {
    const prevRec = prev[alias];
    const isPrevObj = Boolean(prevRec) && typeof prevRec === 'object' && !Array.isArray(prevRec);
    const existingTok = typeof prevRec === 'string' ? prevRec : isPrevObj ? prevRec.token : undefined;
    const preservedClientId =
      isPrevObj && typeof prevRec.clientId === 'string' && prevRec.clientId.trim().length > 0
        ? prevRec.clientId.trim()
        : spec.clientId;
    const preservedRole =
      isPrevObj && typeof prevRec.role === 'string' && prevRec.role.trim().length > 0
        ? prevRec.role.trim()
        : spec.role;
    const preservedOntologies =
      isPrevObj && Array.isArray(prevRec.ontologies)
        ? [...prevRec.ontologies]
        : [...spec.ontologies];

    const entry = {
      ...(isPrevObj ? prevRec : {}),
      token: typeof existingTok === 'string' && existingTok.length >= 24 ? existingTok : makeToken(),
      clientId: preservedClientId,
      role: preservedRole,
      ontologies: preservedOntologies,
    };

    if (isPrevObj && Object.hasOwn(prevRec, 'upstreamAliases')) {
      if (prevRec.upstreamAliases && typeof prevRec.upstreamAliases === 'object' && !Array.isArray(prevRec.upstreamAliases)) {
        entry.upstreamAliases = { ...prevRec.upstreamAliases };
      } else {
        delete entry.upstreamAliases;
      }
    } else if (spec.upstreamAliases) {
      entry.upstreamAliases = { ...spec.upstreamAliases };
    }

    if (isPrevObj && Object.hasOwn(prevRec, 'allowLiveActions')) {
      if (typeof prevRec.allowLiveActions === 'boolean') {
        entry.allowLiveActions = prevRec.allowLiveActions;
      } else {
        delete entry.allowLiveActions;
      }
    } else if (typeof spec.allowLiveActions === 'boolean') {
      entry.allowLiveActions = spec.allowLiveActions;
    }

    if (isPrevObj && Array.isArray(prevRec.allowedTools)) {
      entry.allowedTools = [...prevRec.allowedTools];
    } else if (Array.isArray(spec.allowedTools)) {
      entry.allowedTools = [...spec.allowedTools];
    }
    if (isPrevObj && Array.isArray(prevRec.deniedTools)) {
      entry.deniedTools = [...prevRec.deniedTools];
    } else if (Array.isArray(spec.deniedTools)) {
      entry.deniedTools = [...spec.deniedTools];
    }
    if (isPrevObj && prevRec.upstreamTokens && typeof prevRec.upstreamTokens === 'object' && !Array.isArray(prevRec.upstreamTokens)) {
      entry.upstreamTokens = { ...prevRec.upstreamTokens };
    }
    tokens[alias] = entry;
  }

  return {
    schemaVersion: '2.0.0',
    service: 'mdn-mcp',
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    healthUrl: `http://127.0.0.1:${port}/health`,
    upstreams: {
      company: 'http://127.0.0.1:4780/mcp',
      personal: 'http://127.0.0.1:4781/mcp',
    },
    tokens,
  };
}

function runLaunchctl(args, ignoreError = false) {
  try {
    return execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (ignoreError) return '';
    throw err;
  }
}

async function waitForHealth(url, bearerToken, timeoutMs = 10_000) {
  const start = Date.now();
  const headers = bearerToken ? { authorization: `Bearer ${bearerToken}` } : {};
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export async function main() {
  ensureDir(HOME_DIR, 0o700);
  ensureDir(RUNTIME_DIR, 0o700);
  ensureDir(LOGS_DIR, 0o700);
  ensureDir(CLIENTS_DIR, 0o700);

  // Copy self-contained gateway runtime & OMCP App Scope manifest (zero worktree dependency)
  const srcGateway = join(__dirname, 'gateway.mjs');
  const dstGateway = join(RUNTIME_DIR, 'gateway.mjs');
  copyFileSync(srcGateway, dstGateway);
  chmodSync(dstGateway, 0o600);

  const srcScopes = join(__dirname, 'app-scopes.json');
  const dstScopes = join(RUNTIME_DIR, 'app-scopes.json');
  copyFileSync(srcScopes, dstScopes);
  chmodSync(dstScopes, 0o600);

  // Idempotent token provisioning (preserve existing tokens & custom scoped tokens across upgrades)
  const existing = existsSync(TOKENS_FILE)
    ? JSON.parse(readFileSync(TOKENS_FILE, 'utf8'))
    : { tokens: {} };
  const tokensDoc = buildProvisionedTokensDoc(existing, PORT);
  writeSecretJson(TOKENS_FILE, tokensDoc);

  // Export standard & scoped client configs (chmod 600)
  const exportedAliases = Object.keys(tokensDoc.tokens);
  for (const alias of exportedAliases) {
    writeSecretJson(join(CLIENTS_DIR, `${alias}.json`), {
      mcpServers: {
        mdn: {
          transport: 'streamable-http',
          url: `http://127.0.0.1:${PORT}/mcp`,
          headers: {
            Authorization: `Bearer ${tokensDoc.tokens[alias].token}`,
          },
        },
      },
    });
  }

  // Write macOS LaunchAgent plist
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${dstGateway}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${HOME_DIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${join(LOGS_DIR, 'gateway.out.log')}</string>
  <key>StandardErrorPath</key>
  <string>${join(LOGS_DIR, 'gateway.err.log')}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${homedir()}</string>
    <key>MDN_MCP_HOME</key>
    <string>${HOME_DIR}</string>
    <key>MDN_MCP_PORT</key>
    <string>${PORT}</string>
    <key>PATH</key>
    <string>${join(homedir(), '.hermes/node/bin')}:${join(homedir(), '.local/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>
`;
  writeFileSync(PLIST_PATH, plist, { mode: 0o644 });

  const uid = process.getuid();
  runLaunchctl(['bootout', `gui/${uid}/${LABEL}`], true);
  runLaunchctl(['bootstrap', `gui/${uid}`, PLIST_PATH]);
  runLaunchctl(['kickstart', '-k', `gui/${uid}/${LABEL}`]);

  const health = await waitForHealth(
    `http://127.0.0.1:${PORT}/health`,
    tokensDoc.tokens.operator.token,
  );
  console.log(
    JSON.stringify(
      {
        ok: true,
        label: LABEL,
        plist: PLIST_PATH,
        runtime: dstGateway,
        mcpUrl: `http://127.0.0.1:${PORT}/mcp`,
        clientConfigs: exportedAliases.map(a => join(CLIENTS_DIR, `${a}.json`)),
        health,
      },
      null,
      2,
    ),
  );
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
