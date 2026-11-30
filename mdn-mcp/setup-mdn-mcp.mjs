import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

function ensureDir(dir, mode = 0o700) {
  mkdirSync(dir, { recursive: true, mode });
  chmodSync(dir, mode);
}

function writeSecretJson(filePath, obj) {
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  chmodSync(filePath, 0o600);
}

function makeToken() {
  return `mdn_mcp_${randomBytes(24).toString('base64url')}`;
}

function runLaunchctl(args, ignoreError = false) {
  try {
    return execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (ignoreError) return '';
    throw err;
  }
}

async function waitForHealth(url, timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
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

  // Idempotent token provisioning (preserve existing tokens across upgrades)
  const existing = existsSync(TOKENS_FILE)
    ? JSON.parse(readFileSync(TOKENS_FILE, 'utf8'))
    : { tokens: {} };
  const prev = existing.tokens ?? {};

  const aliases = {
    operator: { clientId: 'mdn-operator', role: 'operator' },
    hermes: { clientId: 'mdn-hermes-operator', role: 'operator' },
    codex: { clientId: 'mdn-codex-operator', role: 'operator' },
  };

  const tokens = {};
  for (const [alias, spec] of Object.entries(aliases)) {
    const existingTok = prev[alias]?.token;
    tokens[alias] = {
      token: typeof existingTok === 'string' && existingTok.length >= 24 ? existingTok : makeToken(),
      clientId: spec.clientId,
      role: spec.role,
    };
  }

  writeSecretJson(TOKENS_FILE, {
    schemaVersion: '1.0.0',
    service: 'mdn-mcp',
    mcpUrl: `http://127.0.0.1:${PORT}/mcp`,
    healthUrl: `http://127.0.0.1:${PORT}/health`,
    upstreams: {
      company: 'http://127.0.0.1:4780/mcp',
      personal: 'http://127.0.0.1:4781/mcp',
    },
    tokens,
  });

  // Export standard client configs (chmod 600)
  for (const alias of Object.keys(aliases)) {
    writeSecretJson(join(CLIENTS_DIR, `${alias}.json`), {
      mcpServers: {
        mdn: {
          transport: 'streamable-http',
          url: `http://127.0.0.1:${PORT}/mcp`,
          headers: {
            Authorization: `Bearer ${tokens[alias].token}`,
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

  const health = await waitForHealth(`http://127.0.0.1:${PORT}/health`);
  console.log(
    JSON.stringify(
      {
        ok: true,
        label: LABEL,
        plist: PLIST_PATH,
        runtime: dstGateway,
        mcpUrl: `http://127.0.0.1:${PORT}/mcp`,
        clientConfigs: Object.keys(aliases).map(a => join(CLIENTS_DIR, `${a}.json`)),
        health,
      },
      null,
      2,
    ),
  );
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
