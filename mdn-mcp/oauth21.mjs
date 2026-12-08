/**
 * Self-Hosted OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591)
 * + Protected Resource Metadata (RFC 9728) + Authorization Server Metadata (RFC 8414)
 * for MDN OMCP Gateway (ChatGPT Dots & Remote MCP Connectors).
 *
 * Security invariants:
 * - Never grants `operator` role; only `mdn:readonly` (-> viewer) and `mdn:editor` (-> reviewer, Scenario-only).
 * - Strict redirect_uri allowlist (OpenAI / ChatGPT domains + loopback for local inspector tests).
 * - Mandatory PKCE S256 on every authorization_code flow.
 * - Owner approval passcode persisted 0600 in `~/.mdn-mcp/oauth-admin.json` with rate limiting.
 * - Issued access/refresh tokens stored as SHA-256 digests only in 0600 `~/.mdn-mcp/oauth-state.json`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ALLOWED_REDIRECT_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'platform.openai.com',
  'openai.com',
  'auth.openai.com',
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

const ACCESS_TOKEN_TTL_SEC = 24 * 3600;       // 24h
const REFRESH_TOKEN_TTL_SEC = 90 * 24 * 3600; // 90d
const AUTH_CODE_TTL_SEC = 300;                // 5 min
const MAX_FAILED_PASSCODES = 10;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

function sha256Hex(str) {
  return createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function sha256Base64Url(str) {
  return createHash('sha256').update(String(str), 'utf8').digest('base64url');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedRedirectUri(rawUri) {
  let u;
  try { u = new URL(rawUri); } catch { return false; }
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return u.protocol === 'http:' || u.protocol === 'https:';
  }
  if (u.protocol !== 'https:') return false;
  if (ALLOWED_REDIRECT_HOSTS.has(host)) return true;
  if (host.endsWith('.chatgpt.com') || host.endsWith('.openai.com')) return true;
  return false;
}

function writeJsonAtomic0600(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
  try { chmodSync(filePath, 0o600); } catch {}
}

function parseScopes(rawScope, fallback = 'mdn:readonly') {
  const parts = String(rawScope || '').trim().split(/\s+/).filter(Boolean);
  const allowed = new Set(['mdn:readonly', 'mdn:editor', 'offline_access']);
  const filtered = parts.filter(p => allowed.has(p));
  if (!filtered.includes('mdn:readonly') && !filtered.includes('mdn:editor')) {
    filtered.unshift(fallback);
  }
  if (!filtered.includes('offline_access')) filtered.push('offline_access');
  return [...new Set(filtered)].join(' ');
}

function inferDefaultScopeFromResource(resourceUrl) {
  const s = String(resourceUrl || '').toLowerCase();
  if (s.includes('/mdn-editor')) return 'mdn:editor';
  return 'mdn:readonly';
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
  });
  res.end(html);
}

function parseFormOrJson(rawBody, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('application/json')) {
    return JSON.parse(rawBody || '{}');
  }
  const params = new URLSearchParams(rawBody || '');
  const out = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

export function createOAuth21Controller({ homeDir, publicOrigin, readRequestBody }) {
  const origin = String(publicOrigin || process.env.MDN_MCP_PUBLIC_ORIGIN || 'http://127.0.0.1:4790').replace(/\/+$/, '');
  const adminFile = join(homeDir, 'oauth-admin.json');
  const stateFile = join(homeDir, 'oauth-state.json');
  const failedAttempts = new Map(); // ip -> [timestamps]

  function ensureAdminPasscode() {
    if (existsSync(adminFile)) {
      try {
        const doc = JSON.parse(readFileSync(adminFile, 'utf8'));
        if (doc && typeof doc.passcodeSha256 === 'string' && doc.passcodeSha256.length === 64) {
          return doc;
        }
      } catch {}
    }
    const rawPasscode = `MDN-${randomBytes(3).toString('hex').toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const doc = {
      version: 1,
      createdAt: new Date().toISOString(),
      note: 'Local-only owner passcode required to authorize ChatGPT Dots / remote MCP connectors on /oauth/authorize. File mode 0600; never commit or share.',
      passcode: rawPasscode,
      passcodeSha256: sha256Hex(rawPasscode),
    };
    writeJsonAtomic0600(adminFile, doc);
    return doc;
  }

  function loadState() {
    if (!existsSync(stateFile)) {
      return { version: 1, clients: {}, codes: {}, accessTokens: {}, refreshTokens: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      return {
        version: 1,
        clients: parsed?.clients ?? {},
        codes: parsed?.codes ?? {},
        accessTokens: parsed?.accessTokens ?? {},
        refreshTokens: parsed?.refreshTokens ?? {},
      };
    } catch {
      return { version: 1, clients: {}, codes: {}, accessTokens: {}, refreshTokens: {} };
    }
  }

  function saveState(st) {
    const now = Date.now();
    for (const [k, v] of Object.entries(st.codes)) {
      if (!v || v.expiresAt <= now) delete st.codes[k];
    }
    for (const [k, v] of Object.entries(st.accessTokens)) {
      if (!v || v.expiresAt <= now) delete st.accessTokens[k];
    }
    for (const [k, v] of Object.entries(st.refreshTokens)) {
      if (!v || v.expiresAt <= now) delete st.refreshTokens[k];
    }
    st.updatedAt = new Date().toISOString();
    writeJsonAtomic0600(stateFile, st);
  }

  // Ensure passcode exists immediately on gateway startup
  ensureAdminPasscode();

  function checkRateLimit(ip) {
    const now = Date.now();
    const list = (failedAttempts.get(ip) || []).filter(ts => now - ts < FAIL_WINDOW_MS);
    failedAttempts.set(ip, list);
    return list.length < MAX_FAILED_PASSCODES;
  }

  function recordFailure(ip) {
    const now = Date.now();
    const list = (failedAttempts.get(ip) || []).filter(ts => now - ts < FAIL_WINDOW_MS);
    list.push(now);
    failedAttempts.set(ip, list);
  }

  function buildAuthServerMetadata() {
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['mdn:readonly', 'mdn:editor', 'offline_access'],
    };
  }

  function buildProtectedResourceMetadata(mode) {
    const isEditor = mode === 'editor';
    const pathPrefix = isEditor ? '/mdn-editor/mcp' : '/mdn-readonly/mcp';
    const primaryScope = isEditor ? 'mdn:editor' : 'mdn:readonly';
    return {
      resource: `${origin}${pathPrefix}`,
      authorization_servers: [origin],
      scopes_supported: [primaryScope, 'offline_access'],
      bearer_methods_supported: ['header'],
      resource_name: isEditor
        ? 'MDN Foundry Ontology MCP (Proposal Editor / Curator)'
        : 'MDN Foundry Ontology MCP (Read-Only)',
    };
  }

  function wwwAuthenticateHeader(mode) {
    const isEditor = mode === 'editor';
    const metaPath = isEditor
      ? `${origin}/.well-known/oauth-protected-resource/mdn-editor/mcp`
      : `${origin}/.well-known/oauth-protected-resource/mdn-readonly/mcp`;
    const scope = isEditor ? 'mdn:editor offline_access' : 'mdn:readonly offline_access';
    return `Bearer realm="mdn-mcp", resource_metadata="${metaPath}", scope="${scope}"`;
  }

  function verifyAccessToken(rawToken, requiredMode) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith('mdn_oat_')) return null;
    const digest = sha256Hex(rawToken);
    const st = loadState();
    const rec = st.accessTokens[digest];
    if (!rec || rec.expiresAt <= Date.now()) return null;

    const scopes = new Set(String(rec.scope || '').split(/\s+/).filter(Boolean));
    const hasEditor = scopes.has('mdn:editor');
    const hasReadonly = scopes.has('mdn:readonly') || hasEditor;

    if (requiredMode === 'editor') {
      if (!hasEditor) {
        return { forbidden: true, error: 'Insufficient OAuth scope: mdn:editor required for /mdn-editor/mcp' };
      }
      return {
        principal: {
          alias: 'oauth-dots-editor',
          clientId: `dots-editor:${String(rec.clientId || 'oauth').slice(0, 20)}`,
          role: 'reviewer',
          ontologies: ['company', 'personal'],
          allowedTools: null,
          deniedTools: new Set(),
          upstreamAliases: { company: 'dots-curator', personal: 'dots-editor' },
          upstreamTokens: {},
          allowLiveActions: false,
          authSource: 'oauth21',
          oauthScope: rec.scope,
        },
      };
    }

    if (!hasReadonly) {
      return { forbidden: true, error: 'Insufficient OAuth scope: mdn:readonly required' };
    }
    return {
      principal: {
        alias: 'oauth-dots-readonly',
        clientId: `dots-readonly:${String(rec.clientId || 'oauth').slice(0, 20)}`,
        role: 'viewer',
        ontologies: ['company', 'personal'],
        allowedTools: null,
        deniedTools: new Set(),
        upstreamAliases: { company: 'dots-readonly', personal: 'dots-readonly' },
        upstreamTokens: {},
        allowLiveActions: false,
        authSource: 'oauth21',
        oauthScope: rec.scope,
      },
    };
  }

  function renderConsentHtml({ clientName, clientId, redirectUri, scope, state, codeChallenge, codeChallengeMethod, resource, errorMsg = '' }) {
    const isEditor = scope.includes('mdn:editor');
    const badgeColor = isEditor ? '#f59e0b' : '#22c55e';
    const badgeLabel = isEditor ? '提案编辑权限（Scenario 草案，不直改主账本）' : '纯只读权限（仅查询，不可写入）';
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>授权接入 MDN Foundry OMCP</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 32px 16px; display: flex; justify-content: center; }
  .card { width: 100%; max-width: 480px; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.45); }
  h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
  .sub { font-size: 13px; color: #94a3b8; margin-bottom: 18px; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${badgeColor}22; color: ${badgeColor}; border: 1px solid ${badgeColor}66; margin-bottom: 16px; }
  .meta { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 12px 14px; font-size: 13px; line-height: 1.65; margin-bottom: 18px; word-break: break-all; }
  .meta b { color: #cbd5e1; }
  label { display: block; font-size: 13px; color: #cbd5e1; margin-bottom: 6px; font-weight: 500; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 14px; margin-bottom: 14px; }
  .err { background: #7f1d1d66; border: 1px solid #ef4444; color: #fecaca; border-radius: 8px; padding: 10px 12px; font-size: 13px; margin-bottom: 14px; }
  .btns { display: flex; gap: 10px; }
  button { flex: 1; padding: 11px 14px; border-radius: 10px; border: 0; font-size: 14px; font-weight: 600; cursor: pointer; }
  .approve { background: #2563eb; color: #fff; }
  .deny { background: #334155; color: #e2e8f0; }
  .hint { margin-top: 14px; font-size: 12px; color: #64748b; }
</style>
</head>
<body>
  <div class="card">
    <h1>授权连接 MDN Foundry</h1>
    <div class="sub">ManDoNothing · Palantir OMCP OAuth 2.1</div>
    <div class="badge">${escapeHtml(badgeLabel)}</div>
    <div class="meta">
      <div><b>请求客户端：</b>${escapeHtml(clientName || clientId)}</div>
      <div><b>申请权限：</b><code>${escapeHtml(scope)}</code></div>
      <div><b>目标资源：</b><code>${escapeHtml(resource || origin)}</code></div>
      <div><b>回调地址：</b><code>${escapeHtml(redirectUri)}</code></div>
    </div>
    ${errorMsg ? `<div class="err">${escapeHtml(errorMsg)}</div>` : ''}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="scope" value="${escapeHtml(scope)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <input type="hidden" name="resource" value="${escapeHtml(resource)}" />
      <label for="passcode">本地管理员审批口令（见本机 ~/.mdn-mcp/oauth-admin.json）</label>
      <input id="passcode" name="passcode" type="password" autocomplete="off" placeholder="MDN-XXXXXX-XXXXXX-XXXXXX" required autofocus />
      <div class="btns">
        <button class="approve" type="submit" name="decision" value="approve">确认授权</button>
        <button class="deny" type="submit" name="decision" value="deny" formnovalidate>拒绝</button>
      </div>
    </form>
    <div class="hint">安全边界：公网 OAuth 绝不授予 operator 直写权限，也不开放外部邮件审批/发送动作。</div>
  </div>
</body>
</html>`;
  }

  async function handleRequest(req, res, url) {
    const pathname = url.pathname;

    // Handle CORS preflight cleanly for OAuth & discovery routes
    if (req.method === 'OPTIONS' && (pathname.startsWith('/.well-known/') || pathname.startsWith('/oauth/') || pathname.includes('/.well-known/'))) {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Accept',
      });
      res.end();
      return true;
    }

    // RFC 8414 Authorization Server Metadata
    if (
      req.method === 'GET' &&
      (pathname === '/.well-known/oauth-authorization-server' ||
        pathname === '/.well-known/openid-configuration' ||
        pathname === '/oauth/.well-known/oauth-authorization-server' ||
        pathname === '/mdn-readonly/.well-known/oauth-authorization-server' ||
        pathname === '/mdn-editor/.well-known/oauth-authorization-server')
    ) {
      sendJson(res, 200, buildAuthServerMetadata());
      return true;
    }

    // RFC 9728 Protected Resource Metadata
    if (req.method === 'GET') {
      if (
        pathname === '/.well-known/oauth-protected-resource/mdn-editor/mcp' ||
        pathname === '/.well-known/oauth-protected-resource/mdn-editor' ||
        pathname === '/mdn-editor/.well-known/oauth-protected-resource' ||
        pathname === '/mdn-editor/.well-known/oauth-protected-resource/mcp'
      ) {
        sendJson(res, 200, buildProtectedResourceMetadata('editor'));
        return true;
      }
      if (
        pathname === '/.well-known/oauth-protected-resource' ||
        pathname === '/.well-known/oauth-protected-resource/mdn-readonly/mcp' ||
        pathname === '/.well-known/oauth-protected-resource/mdn-readonly' ||
        pathname === '/mdn-readonly/.well-known/oauth-protected-resource' ||
        pathname === '/mdn-readonly/.well-known/oauth-protected-resource/mcp'
      ) {
        sendJson(res, 200, buildProtectedResourceMetadata('readonly'));
        return true;
      }
    }

    // RFC 7591 Dynamic Client Registration
    if (pathname === '/oauth/register' && req.method === 'POST') {
      let body;
      try {
        body = JSON.parse((await readRequestBody(req)) || '{}');
      } catch {
        sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'Invalid JSON body' });
        return true;
      }
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (redirectUris.length === 0 || !redirectUris.every(u => typeof u === 'string' && isAllowedRedirectUri(u))) {
        sendJson(res, 400, {
          error: 'invalid_redirect_uri',
          error_description: 'Redirect URI must be an OpenAI/ChatGPT HTTPS URL or loopback URL',
        });
        return true;
      }
      const clientId = `mdn_dcr_${randomBytes(12).toString('hex')}`;
      const authMethod = String(body.token_endpoint_auth_method || 'none');
      const needsSecret = authMethod === 'client_secret_post' || authMethod === 'client_secret_basic';
      const clientSecret = needsSecret ? `mdn_cs_${randomBytes(24).toString('hex')}` : undefined;
      const clientName = String(body.client_name || 'ChatGPT Dots Connector').slice(0, 120);
      const st = loadState();
      st.clients[clientId] = {
        clientId,
        clientName,
        redirectUris,
        tokenEndpointAuthMethod: authMethod,
        ...(clientSecret ? { clientSecretSha256: sha256Hex(clientSecret) } : {}),
        createdAt: new Date().toISOString(),
      };
      saveState(st);
      sendJson(res, 201, {
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: authMethod,
      });
      return true;
    }

    // OAuth 2.1 Authorization Endpoint (GET consent form)
    if (pathname === '/oauth/authorize' && req.method === 'GET') {
      const q = url.searchParams;
      const clientId = q.get('client_id') || '';
      const redirectUri = q.get('redirect_uri') || '';
      const responseType = q.get('response_type') || '';
      const codeChallenge = q.get('code_challenge') || '';
      const codeChallengeMethod = (q.get('code_challenge_method') || '').toUpperCase();
      const state = q.get('state') || '';
      const resource = q.get('resource') || '';
      const scope = parseScopes(q.get('scope'), inferDefaultScopeFromResource(resource));

      const st = loadState();
      const client = st.clients[clientId];
      if (!client) {
        sendJson(res, 400, { error: 'invalid_client', error_description: 'Unknown client_id' });
        return true;
      }
      if (!client.redirectUris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
        sendJson(res, 400, { error: 'invalid_redirect_uri', error_description: 'Unregistered redirect_uri' });
        return true;
      }
      if (responseType !== 'code') {
        sendJson(res, 400, { error: 'unsupported_response_type' });
        return true;
      }
      if (!codeChallenge || codeChallengeMethod !== 'S256') {
        sendJson(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 code_challenge is required' });
        return true;
      }
      sendHtml(
        res,
        200,
        renderConsentHtml({
          clientName: client.clientName,
          clientId,
          redirectUri,
          scope,
          state,
          codeChallenge,
          codeChallengeMethod,
          resource,
        }),
      );
      return true;
    }

    // OAuth 2.1 Authorization Endpoint (POST consent submission)
    if (pathname === '/oauth/authorize' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      const form = parseFormOrJson(rawBody, req.headers['content-type']);
      const clientId = String(form.client_id || '');
      const redirectUri = String(form.redirect_uri || '');
      const state = String(form.state || '');
      const codeChallenge = String(form.code_challenge || '');
      const codeChallengeMethod = String(form.code_challenge_method || '').toUpperCase();
      const resource = String(form.resource || '');
      const scope = parseScopes(form.scope, inferDefaultScopeFromResource(resource));
      const decision = String(form.decision || '');
      const passcode = String(form.passcode || '').trim();

      const st = loadState();
      const client = st.clients[clientId];
      if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) {
        sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid client or redirect_uri' });
        return true;
      }
      if (!codeChallenge || codeChallengeMethod !== 'S256') {
        sendJson(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 required' });
        return true;
      }

      const redir = new URL(redirectUri);
      if (decision !== 'approve') {
        redir.searchParams.set('error', 'access_denied');
        if (state) redir.searchParams.set('state', state);
        res.writeHead(302, { location: redir.toString(), 'cache-control': 'no-store' });
        res.end();
        return true;
      }

      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
      if (!checkRateLimit(ip)) {
        sendHtml(
          res,
          429,
          renderConsentHtml({
            clientName: client.clientName,
            clientId,
            redirectUri,
            scope,
            state,
            codeChallenge,
            codeChallengeMethod,
            resource,
            errorMsg: '口令尝试次数过多，请 15 分钟后再试。',
          }),
        );
        return true;
      }

      const adminDoc = ensureAdminPasscode();
      if (!passcode || !safeEqualHex(sha256Hex(passcode), adminDoc.passcodeSha256)) {
        recordFailure(ip);
        sendHtml(
          res,
          403,
          renderConsentHtml({
            clientName: client.clientName,
            clientId,
            redirectUri,
            scope,
            state,
            codeChallenge,
            codeChallengeMethod,
            resource,
            errorMsg: '审批口令不正确，请核对本机 ~/.mdn-mcp/oauth-admin.json。',
          }),
        );
        return true;
      }

      const code = `mdn_code_${randomBytes(24).toString('hex')}`;
      st.codes[sha256Hex(code)] = {
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod: 'S256',
        scope,
        resource,
        expiresAt: Date.now() + AUTH_CODE_TTL_SEC * 1000,
      };
      saveState(st);

      redir.searchParams.set('code', code);
      if (state) redir.searchParams.set('state', state);
      res.writeHead(302, { location: redir.toString(), 'cache-control': 'no-store' });
      res.end();
      return true;
    }

    // OAuth 2.1 Token Endpoint
    if (pathname === '/oauth/token' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      let form;
      try {
        form = parseFormOrJson(rawBody, req.headers['content-type']);
      } catch {
        sendJson(res, 400, { error: 'invalid_request' });
        return true;
      }

      // Extract optional Basic auth client credentials
      let clientId = String(form.client_id || '');
      let clientSecret = String(form.client_secret || '');
      const authHeader = String(req.headers.authorization || '');
      if (authHeader.startsWith('Basic ')) {
        try {
          const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
          const idx = decoded.indexOf(':');
          if (idx >= 0) {
            clientId = clientId || decodeURIComponent(decoded.slice(0, idx));
            clientSecret = clientSecret || decodeURIComponent(decoded.slice(idx + 1));
          }
        } catch {}
      }

      const grantType = String(form.grant_type || '');
      const st = loadState();
      const client = st.clients[clientId];
      if (!client) {
        sendJson(res, 401, { error: 'invalid_client' });
        return true;
      }
      if (client.clientSecretSha256) {
        if (!clientSecret || !safeEqualHex(sha256Hex(clientSecret), client.clientSecretSha256)) {
          sendJson(res, 401, { error: 'invalid_client' });
          return true;
        }
      }

      if (grantType === 'authorization_code') {
        const code = String(form.code || '');
        const redirectUri = String(form.redirect_uri || '');
        const codeVerifier = String(form.code_verifier || '');
        const codeDigest = sha256Hex(code);
        const rec = st.codes[codeDigest];
        delete st.codes[codeDigest]; // Single-use immediately!
        if (!rec || rec.expiresAt <= Date.now()) {
          saveState(st);
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Expired or invalid code' });
          return true;
        }
        if (rec.clientId !== clientId || rec.redirectUri !== redirectUri) {
          saveState(st);
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Client or redirect_uri mismatch' });
          return true;
        }
        if (!codeVerifier || sha256Base64Url(codeVerifier) !== rec.codeChallenge) {
          saveState(st);
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
          return true;
        }

        const accessToken = `mdn_oat_${randomBytes(32).toString('base64url')}`;
        const refreshToken = `mdn_ort_${randomBytes(32).toString('base64url')}`;
        const now = Date.now();
        st.accessTokens[sha256Hex(accessToken)] = {
          clientId,
          scope: rec.scope,
          resource: rec.resource,
          issuedAt: now,
          expiresAt: now + ACCESS_TOKEN_TTL_SEC * 1000,
        };
        st.refreshTokens[sha256Hex(refreshToken)] = {
          clientId,
          scope: rec.scope,
          resource: rec.resource,
          issuedAt: now,
          expiresAt: now + REFRESH_TOKEN_TTL_SEC * 1000,
        };
        saveState(st);

        sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: refreshToken,
          scope: rec.scope,
        });
        return true;
      }

      if (grantType === 'refresh_token') {
        const rt = String(form.refresh_token || '');
        const rtDigest = sha256Hex(rt);
        const rec = st.refreshTokens[rtDigest];
        if (!rec || rec.expiresAt <= Date.now() || rec.clientId !== clientId) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' });
          return true;
        }
        delete st.refreshTokens[rtDigest]; // Rotate refresh token
        const accessToken = `mdn_oat_${randomBytes(32).toString('base64url')}`;
        const nextRefreshToken = `mdn_ort_${randomBytes(32).toString('base64url')}`;
        const now = Date.now();
        st.accessTokens[sha256Hex(accessToken)] = {
          clientId,
          scope: rec.scope,
          resource: rec.resource,
          issuedAt: now,
          expiresAt: now + ACCESS_TOKEN_TTL_SEC * 1000,
        };
        st.refreshTokens[sha256Hex(nextRefreshToken)] = {
          clientId,
          scope: rec.scope,
          resource: rec.resource,
          issuedAt: now,
          expiresAt: now + REFRESH_TOKEN_TTL_SEC * 1000,
        };
        saveState(st);

        sendJson(res, 200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: nextRefreshToken,
          scope: rec.scope,
        });
        return true;
      }

      sendJson(res, 400, { error: 'unsupported_grant_type' });
      return true;
    }

    // OAuth 2.1 Revocation Endpoint (RFC 7009)
    if (pathname === '/oauth/revoke' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      let form = {};
      try { form = parseFormOrJson(rawBody, req.headers['content-type']); } catch {}
      const tok = String(form.token || '');
      if (tok) {
        const st = loadState();
        const digest = sha256Hex(tok);
        delete st.accessTokens[digest];
        delete st.refreshTokens[digest];
        saveState(st);
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    return false;
  }

  return {
    origin,
    adminFile,
    stateFile,
    handleRequest,
    verifyAccessToken,
    wwwAuthenticateHeader,
  };
}
