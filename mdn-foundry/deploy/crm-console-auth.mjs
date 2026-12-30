/**
 * MDNCompany CRM Console Human Authentication Engine
 *
 * Provides human-friendly, cryptographic loopback authentication for http://localhost:4780/crm-console:
 *   1. 30-day HttpOnly + SameSite=Lax HMAC-signed session cookie (`mdn_crm_session`) with custom-header CSRF guard
 *   2. WebAuthn Platform Passkey (macOS Touch ID) registration & assertion verification via pure Node `node:crypto`
 *   3. Feishu Interactive Card 2.0 one-click passwordless login & approval-card jump tickets (bound to owner open_id)
 *
 * Machine callers (`Authorization: Bearer ...`) remain 100% unchanged and strictly dual-role separated.
 */
import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SESSION_COOKIE_NAME = 'mdn_crm_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const FEISHU_LOGIN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CARD_JUMP_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const WEBAUTHN_CHALLENGE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const RP_ID = 'localhost';
const RP_ID_HASH = createHash('sha256').update(RP_ID, 'utf8').digest();

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function sha256Buf(input) {
  return createHash('sha256').update(input).digest();
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function b64urlDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('Invalid base64url value');
  }
  return Buffer.from(str, 'base64url');
}

function safeEqualHexOrAscii(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

/**
 * Minimal deterministic CBOR decoder for WebAuthn COSE_Key maps (EC2 P-256 alg -7 & RSA alg -257).
 */
function decodeCborItem(buf, offset = 0) {
  if (offset >= buf.length) throw new Error('CBOR unexpected EOF');
  const first = buf[offset++];
  const major = first >> 5;
  const info = first & 0x1f;

  function readLength() {
    if (info < 24) return info;
    if (info === 24) {
      if (offset + 1 > buf.length) throw new Error('CBOR EOF');
      return buf[offset++];
    }
    if (info === 25) {
      if (offset + 2 > buf.length) throw new Error('CBOR EOF');
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (info === 26) {
      if (offset + 4 > buf.length) throw new Error('CBOR EOF');
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    throw new Error(`Unsupported CBOR length info ${info}`);
  }

  if (major === 0) return { value: readLength(), offset };
  if (major === 1) return { value: -1 - readLength(), offset };
  if (major === 2) {
    const len = readLength();
    if (offset + len > buf.length) throw new Error('CBOR bytes EOF');
    const value = buf.subarray(offset, offset + len);
    return { value, offset: offset + len };
  }
  if (major === 3) {
    const len = readLength();
    if (offset + len > buf.length) throw new Error('CBOR text EOF');
    const value = buf.subarray(offset, offset + len).toString('utf8');
    return { value, offset: offset + len };
  }
  if (major === 4) {
    const len = readLength();
    const arr = [];
    for (let i = 0; i < len; i++) {
      const item = decodeCborItem(buf, offset);
      arr.push(item.value);
      offset = item.offset;
    }
    return { value: arr, offset };
  }
  if (major === 5) {
    const len = readLength();
    const map = new Map();
    for (let i = 0; i < len; i++) {
      const k = decodeCborItem(buf, offset);
      const v = decodeCborItem(buf, k.offset);
      map.set(k.value, v.value);
      offset = v.offset;
    }
    return { value: map, offset };
  }
  if (major === 7) {
    if (info === 20) return { value: false, offset };
    if (info === 21) return { value: true, offset };
    if (info === 22) return { value: null, offset };
  }
  throw new Error(`Unsupported CBOR major type ${major}`);
}

export function coseKeyToPublicKeyPem(coseBytes) {
  const { value: cose } = decodeCborItem(coseBytes, 0);
  if (!(cose instanceof Map)) throw new Error('Invalid COSE_Key structure');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7) {
    // EC2 P-256
    const crv = cose.get(-1);
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || x.length !== 32 || !Buffer.isBuffer(y) || y.length !== 32) {
      throw new Error('Invalid COSE P-256 coordinates');
    }
    const keyObj = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: b64urlEncode(x), y: b64urlEncode(y) },
      format: 'jwk',
    });
    return { pem: keyObj.export({ type: 'spki', format: 'pem' }), alg: -7 };
  }
  if (kty === 3 && alg === -257) {
    // RSA RS256
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256) {
      throw new Error('Invalid COSE RSA parameters');
    }
    const keyObj = createPublicKey({
      key: { kty: 'RSA', n: b64urlEncode(n), e: b64urlEncode(e) },
      format: 'jwk',
    });
    return { pem: keyObj.export({ type: 'spki', format: 'pem' }), alg: -257 };
  }
  throw new Error(`Unsupported COSE key algorithm (kty=${kty}, alg=${alg})`);
}

function parseAttestedAuthData(authDataBuf) {
  if (!Buffer.isBuffer(authDataBuf) || authDataBuf.length < 55) {
    throw new Error('Authenticator data too short');
  }
  const rpIdHash = authDataBuf.subarray(0, 32);
  if (!timingSafeEqual(rpIdHash, RP_ID_HASH)) {
    throw new Error('WebAuthn rpIdHash mismatch (must use localhost)');
  }
  const flags = authDataBuf[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const attestedDataIncluded = (flags & 0x40) !== 0;
  if (!userPresent || !userVerified) {
    throw new Error('Touch ID / user verification required');
  }
  if (!attestedDataIncluded) {
    throw new Error('Missing attested credential data');
  }
  const signCount = authDataBuf.readUInt32BE(33);
  const credIdLen = authDataBuf.readUInt16BE(53);
  if (credIdLen < 16 || credIdLen > 1024 || 55 + credIdLen >= authDataBuf.length) {
    throw new Error('Invalid credentialId length');
  }
  const credentialIdBuf = authDataBuf.subarray(55, 55 + credIdLen);
  const coseKeyBuf = authDataBuf.subarray(55 + credIdLen);
  const { pem, alg } = coseKeyToPublicKeyPem(coseKeyBuf);
  return {
    credentialId: b64urlEncode(credentialIdBuf),
    publicKeyPem: pem,
    alg,
    signCount,
  };
}

function parseAssertionAuthData(authDataBuf) {
  if (!Buffer.isBuffer(authDataBuf) || authDataBuf.length < 37) {
    throw new Error('Authenticator assertion data too short');
  }
  const rpIdHash = authDataBuf.subarray(0, 32);
  if (!timingSafeEqual(rpIdHash, RP_ID_HASH)) {
    throw new Error('WebAuthn rpIdHash mismatch');
  }
  const flags = authDataBuf[32];
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent || !userVerified) {
    throw new Error('Touch ID / user verification required');
  }
  const signCount = authDataBuf.readUInt32BE(33);
  return { signCount };
}

function buildFeishuLoginCard(loginUrl, requestedAtIso) {
  const when = new Date(requestedAtIso).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: '[MDNCompany 驾驶舱] 点击一键授权本机浏览器登录' },
    },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'MDNCompany 驾驶舱｜一键免密登录' },
      subtitle: { tag: 'plain_text', content: `本机回环请求 · ${when} · 10 分钟内单次有效` },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: '本人确认' }, color: 'blue' }],
    },
    body: {
      direction: 'vertical',
      vertical_spacing: 'medium',
      padding: '12px 12px 16px 12px',
      elements: [
        {
          tag: 'markdown',
          content: '**登录说明**：点击下方按钮即可在本机浏览器自动建立 **30 天持久安全会话**（无需输入密码或粘贴 Token）。进入后可一键绑定 **Mac Touch ID 指纹**。',
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '✓ 批准并打开 CRM 驾驶舱（30天免重登）' },
          type: 'primary_filled',
          width: 'fill',
          behaviors: [{ type: 'open_url', default_url: loginUrl }],
        },
      ],
    },
  };
}

async function defaultSendFeishuLoginCard({ ownerFeishuUserId, loginUrl, requestedAt }) {
  const card = buildFeishuLoginCard(loginUrl, requestedAt);
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', '+messages-send', '--as', 'bot',
      '--user-id', ownerFeishuUserId,
      '--msg-type', 'interactive',
      '--content', JSON.stringify(card),
      '--format', 'json',
    ],
    { timeout: 25_000 },
  );
  const parsed = JSON.parse(stdout);
  const messageId = parsed?.data?.message_id;
  if (parsed?.ok !== true || !messageId) {
    throw new Error('Feishu login card delivery not confirmed');
  }
  return { messageId };
}

export function createCrmAuthController({
  homeDir,
  port,
  distinctReviewerConfigured,
  verifyOperatorToken,
  verifyReviewerToken,
  ownerFeishuUserId,
  sendFeishuCard = defaultSendFeishuLoginCard,
}) {
  const statePath = join(homeDir, 'state', 'crm-auth-state.json');
  const canonicalOrigin = `http://localhost:${port}`;

  function loadAuthState() {
    let doc = null;
    if (existsSync(statePath)) {
      try { doc = JSON.parse(readFileSync(statePath, 'utf8')); } catch { doc = null; }
    }
    let dirty = false;
    if (!doc || typeof doc !== 'object' || typeof doc.sessionSecret !== 'string' || doc.sessionSecret.length < 64) {
      doc = {
        version: 1,
        sessionSecret: randomBytes(32).toString('hex'),
        sessions: {},
        tickets: {},
        feishuPolls: {},
        webauthnChallenges: {},
        passkeys: [],
      };
      dirty = true;
    }
    doc.sessions ??= {};
    doc.tickets ??= {};
    doc.feishuPolls ??= {};
    doc.webauthnChallenges ??= {};
    doc.passkeys = Array.isArray(doc.passkeys) ? doc.passkeys : [];

    const now = Date.now();
    for (const [k, v] of Object.entries(doc.sessions)) {
      if (!v?.expiresAt || Date.parse(v.expiresAt) <= now) { delete doc.sessions[k]; dirty = true; }
    }
    for (const [k, v] of Object.entries(doc.tickets)) {
      if (!v?.expiresAt || Date.parse(v.expiresAt) <= now) { delete doc.tickets[k]; dirty = true; }
    }
    for (const [k, v] of Object.entries(doc.feishuPolls)) {
      if (!v?.expiresAt || Date.parse(v.expiresAt) <= now) { delete doc.feishuPolls[k]; dirty = true; }
    }
    for (const [k, v] of Object.entries(doc.webauthnChallenges)) {
      if (!v?.expiresAt || Date.parse(v.expiresAt) <= now) { delete doc.webauthnChallenges[k]; dirty = true; }
    }
    if (dirty) saveAuthState(doc);
    return doc;
  }

  function saveAuthState(doc) {
    mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
    const tmp = `${statePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...doc, version: 1, updatedAt: new Date().toISOString() }, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    try { chmodSync(tmp, 0o600); } catch {}
    renameSync(tmp, statePath);
  }

  function signSessionId(sessionId, secret) {
    return createHmac('sha256', secret).update(sessionId, 'utf8').digest('hex');
  }

  function issueSession(res, state, { method, label }) {
    const id = randomBytes(24).toString('hex');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    state.sessions[id] = {
      id,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt,
      method,
      label,
    };
    saveAuthState(state);
    const sig = signSessionId(id, state.sessionSecret);
    const cookieVal = `${id}.${sig}`;
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${cookieVal}; Max-Age=${SESSION_MAX_AGE_SEC}; Path=/; HttpOnly; SameSite=Lax`,
    );
    return state.sessions[id];
  }

  function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`);
  }

  function verifyCookieSession(req, { allowWithoutCsrfHeader = false } = {}) {
    const cookies = parseCookies(req.get('cookie'));
    const raw = cookies[SESSION_COOKIE_NAME];
    if (!raw || typeof raw !== 'string') return null;
    const dot = raw.indexOf('.');
    if (dot <= 0) return null;
    const id = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!/^[a-f0-9]{48}$/.test(id) || !/^[a-f0-9]{64}$/.test(sig)) return null;

    // Require custom header on state-changing requests authenticated via cookie
    const isReadMethod = req.method === 'GET' || req.method === 'HEAD';
    if (!isReadMethod && !allowWithoutCsrfHeader && req.get('x-crm-session') !== '1') {
      return { csrfBlocked: true };
    }

    const state = loadAuthState();
    const expectedSig = signSessionId(id, state.sessionSecret);
    if (!safeEqualHexOrAscii(sig, expectedSig)) return null;
    const record = state.sessions[id];
    if (!record || Date.parse(record.expiresAt) <= Date.now()) return null;
    return {
      session: record,
      operator: true,
      reviewer: Boolean(distinctReviewerConfigured),
    };
  }

  function requireCsrfHeader(req, res) {
    if (req.get('x-crm-session') !== '1') {
      res.status(403).json({ error: 'Forbidden: missing X-CRM-Session header' });
      return false;
    }
    return true;
  }

  function mountAuthRoutes(app, { requireAnyOwnerAuth }) {
    app.get('/api/crm/auth/status', (req, res) => {
      const state = loadAuthState();
      const cookieSess = verifyCookieSession(req, { allowWithoutCsrfHeader: true });
      const validCookie = cookieSess && !cookieSess.csrfBlocked ? cookieSess : null;
      return res.json({
        status: 'ok',
        authenticated: Boolean(validCookie),
        authMode: validCookie ? 'cookie' : null,
        reviewerAuthenticated: Boolean(validCookie?.reviewer),
        sessionExpiresAt: validCookie?.session?.expiresAt ?? null,
        sessionMethod: validCookie?.session?.method ?? null,
        passkeyCount: state.passkeys.length,
        passkeys: state.passkeys.map(k => ({
          idSuffix: k.credentialId.slice(-8),
          credentialId: k.credentialId,
          label: k.label || 'Mac Touch ID',
          createdAt: k.createdAt,
          lastUsedAt: k.lastUsedAt ?? null,
        })),
        feishuAvailable: Boolean(ownerFeishuUserId),
        canonicalOrigin,
      });
    });

    app.post('/api/crm/auth/feishu/start', async (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      if (!ownerFeishuUserId) {
        return res.status(503).json({ error: '未配置本机负责人飞书 ID (MDN_SELF_FEISHU_USER_ID)' });
      }
      const state = loadAuthState();
      const now = Date.now();
      const recent = Object.values(state.tickets).find(
        t => t.kind === 'feishu_login' && now - Date.parse(t.createdAt) < 12_000,
      );
      if (recent) {
        return res.status(429).json({ error: '飞书登录卡片刚刚已发送，请直接在飞书私聊中点击按钮（12 秒后可重发）' });
      }

      const rawTicket = randomBytes(32).toString('base64url');
      const ticketHash = sha256Hex(rawTicket);
      const rawPoll = randomBytes(24).toString('base64url');
      const pollHash = sha256Hex(rawPoll);
      const createdAt = new Date(now).toISOString();
      const expiresAt = new Date(now + FEISHU_LOGIN_TTL_MS).toISOString();
      const loginUrl = `${canonicalOrigin}/crm-console?ticket=${encodeURIComponent(rawTicket)}`;

      try {
        await sendFeishuCard({ ownerFeishuUserId, loginUrl, requestedAt: createdAt });
      } catch (err) {
        return res.status(502).json({ error: '发送飞书登录卡片失败：' + (err instanceof Error ? err.message : String(err)) });
      }

      state.tickets[ticketHash] = {
        kind: 'feishu_login',
        createdAt,
        expiresAt,
        pollHash,
      };
      state.feishuPolls[pollHash] = {
        createdAt,
        expiresAt,
        approvedSessionId: null,
      };
      saveAuthState(state);
      return res.json({ status: 'ok', expiresAt, pollToken: rawPoll });
    });

    app.post('/api/crm/auth/feishu/poll', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      const rawPoll = String(req.body?.pollToken || '').trim();
      if (!rawPoll) return res.status(400).json({ error: 'pollToken required' });
      const state = loadAuthState();
      const pollHash = sha256Hex(rawPoll);
      const entry = state.feishuPolls[pollHash];
      if (!entry) return res.json({ status: 'expired' });
      if (!entry.approvedSessionId) return res.json({ status: 'pending' });

      const sess = state.sessions[entry.approvedSessionId];
      delete state.feishuPolls[pollHash];
      saveAuthState(state);
      if (!sess) return res.json({ status: 'expired' });
      const sig = signSessionId(sess.id, state.sessionSecret);
      res.setHeader(
        'Set-Cookie',
        `${SESSION_COOKIE_NAME}=${sess.id}.${sig}; Max-Age=${SESSION_MAX_AGE_SEC}; Path=/; HttpOnly; SameSite=Lax`,
      );
      return res.json({ status: 'approved', expiresAt: sess.expiresAt });
    });

    app.post('/api/crm/auth/redeem', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      const rawTicket = String(req.body?.ticket || '').trim();
      if (!rawTicket || rawTicket.length < 24) {
        return res.status(400).json({ error: '无效的登录票据' });
      }
      const state = loadAuthState();
      const ticketHash = sha256Hex(rawTicket);
      const record = state.tickets[ticketHash];
      if (!record || Date.parse(record.expiresAt) <= Date.now()) {
        return res.status(401).json({ error: '登录链接已过期或已使用，请重新发起登录' });
      }

      const pollHash = record.pollHash || null;
      const scenarioId = record.scenarioId || null;
      if (record.kind !== 'feishu_card_jump') {
        delete state.tickets[ticketHash]; // strictly single-use for login cards
      }
      const sess = issueSession(res, state, {
        method: 'feishu',
        label: record.kind === 'feishu_card_jump' ? '飞书审批卡片直进' : '飞书一键确认登录',
      });
      if (pollHash && state.feishuPolls[pollHash]) {
        state.feishuPolls[pollHash].approvedSessionId = sess.id;
        saveAuthState(state);
      }
      return res.json({ status: 'ok', method: 'feishu', expiresAt: sess.expiresAt, scenarioId });
    });

    app.post('/api/crm/auth/mint-jump-ticket', (req, res) => {
      // Strictly machine Operator Bearer auth (used by feishu-approval-cards.mjs)
      const ownerOk = requireAnyOwnerAuth(req, res, { operatorOnlyAllowed: true });
      if (!ownerOk) return;
      const scenarioId = req.body?.scenarioId ? String(req.body.scenarioId).trim() : null;
      const state = loadAuthState();
      const rawTicket = randomBytes(32).toString('base64url');
      const ticketHash = sha256Hex(rawTicket);
      const now = Date.now();
      state.tickets[ticketHash] = {
        kind: 'feishu_card_jump',
        scenarioId,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + CARD_JUMP_TTL_MS).toISOString(),
      };
      saveAuthState(state);
      const hashPart = scenarioId ? `#scenario=${encodeURIComponent(scenarioId)}` : '';
      return res.json({
        status: 'ok',
        url: `${canonicalOrigin}/crm-console?ticket=${encodeURIComponent(rawTicket)}${hashPart}`,
      });
    });

    app.post('/api/crm/auth/token-login', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      const op = String(req.body?.operatorToken || '').trim();
      const rev = String(req.body?.reviewerToken || '').trim();
      if (!verifyOperatorToken(op) || !verifyReviewerToken(rev)) {
        return res.status(401).json({ error: '应急凭证校验未通过（需同时提供有效的 Operator 与 Reviewer Token）' });
      }
      const state = loadAuthState();
      const sess = issueSession(res, state, { method: 'token', label: '本地应急凭证兑换' });
      return res.json({ status: 'ok', method: 'token', expiresAt: sess.expiresAt });
    });

    app.post('/api/crm/auth/passkey/register-options', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      if (!requireAnyOwnerAuth(req, res, { operatorOnlyAllowed: false })) return;
      const origin = String(req.get('origin') || '').trim().toLowerCase();
      if (origin && origin !== canonicalOrigin) {
        return res.status(400).json({ error: `Touch ID 绑定必须在 ${canonicalOrigin} 域名下进行` });
      }
      const state = loadAuthState();
      const challenge = b64urlEncode(randomBytes(32));
      const now = Date.now();
      state.webauthnChallenges[challenge] = {
        kind: 'register',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + WEBAUTHN_CHALLENGE_TTL_MS).toISOString(),
      };
      saveAuthState(state);
      return res.json({
        status: 'ok',
        options: {
          rp: { name: 'Operation Front CRM', id: RP_ID },
          user: {
            id: b64urlEncode(Buffer.from('sonic-crm-owner', 'utf8')),
            name: 'sonic',
            displayName: 'Sonic · Operation Front',
          },
          challenge,
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          timeout: 60_000,
          attestation: 'none',
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          excludeCredentials: state.passkeys.map(k => ({
            type: 'public-key',
            id: k.credentialId,
            transports: ['internal'],
          })),
        },
      });
    });

    app.post('/api/crm/auth/passkey/register-verify', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      if (!requireAnyOwnerAuth(req, res, { operatorOnlyAllowed: false })) return;
      try {
        const { clientDataJSON, authenticatorData, publicKeySpki, label } = req.body ?? {};
        const clientDataBuf = b64urlDecode(clientDataJSON);
        const clientData = JSON.parse(clientDataBuf.toString('utf8'));
        if (clientData.type !== 'webauthn.create' || clientData.origin !== canonicalOrigin) {
          return res.status(400).json({ error: 'WebAuthn clientData origin/type 校验失败' });
        }
        const state = loadAuthState();
        const ch = state.webauthnChallenges[clientData.challenge];
        delete state.webauthnChallenges[clientData.challenge];
        saveAuthState(state);
        if (!ch || ch.kind !== 'register' || Date.parse(ch.expiresAt) <= Date.now()) {
          return res.status(400).json({ error: 'Touch ID 绑定挑战已过期，请重试' });
        }

        const authDataBuf = b64urlDecode(authenticatorData);
        const parsed = parseAttestedAuthData(authDataBuf);

        // If browser also supplied getPublicKey() SPKI DER, cross-check it matches COSE public key
        if (publicKeySpki) {
          const spkiPem = createPublicKey({
            key: b64urlDecode(publicKeySpki),
            format: 'der',
            type: 'spki',
          }).export({ type: 'spki', format: 'pem' });
          if (spkiPem !== parsed.publicKeyPem) {
            return res.status(400).json({ error: 'Passkey SPKI 与 COSE 公钥不一致' });
          }
        }

        if (state.passkeys.some(k => k.credentialId === parsed.credentialId)) {
          return res.status(409).json({ error: '该 Touch ID 凭证已绑定' });
        }
        const nowIso = new Date().toISOString();
        state.passkeys.push({
          credentialId: parsed.credentialId,
          publicKeyPem: parsed.publicKeyPem,
          alg: parsed.alg,
          signCount: parsed.signCount,
          label: String(label || 'Mac Touch ID').slice(0, 40),
          createdAt: nowIso,
          lastUsedAt: nowIso,
        });
        saveAuthState(state);
        return res.json({
          status: 'ok',
          passkeyCount: state.passkeys.length,
          idSuffix: parsed.credentialId.slice(-8),
        });
      } catch (err) {
        return res.status(400).json({ error: 'Touch ID 绑定校验失败：' + (err instanceof Error ? err.message : String(err)) });
      }
    });

    app.post('/api/crm/auth/passkey/login-options', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      const state = loadAuthState();
      if (state.passkeys.length === 0) {
        return res.status(404).json({ error: '尚未绑定 Mac Touch ID，请先通过飞书一键登录后绑定指纹' });
      }
      const challenge = b64urlEncode(randomBytes(32));
      const now = Date.now();
      state.webauthnChallenges[challenge] = {
        kind: 'login',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + WEBAUTHN_CHALLENGE_TTL_MS).toISOString(),
      };
      saveAuthState(state);
      return res.json({
        status: 'ok',
        options: {
          challenge,
          rpId: RP_ID,
          timeout: 60_000,
          userVerification: 'required',
          allowCredentials: state.passkeys.map(k => ({
            type: 'public-key',
            id: k.credentialId,
            transports: ['internal'],
          })),
        },
      });
    });

    app.post('/api/crm/auth/passkey/login-verify', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      try {
        const { credentialId, clientDataJSON, authenticatorData, signature } = req.body ?? {};
        const clientDataBuf = b64urlDecode(clientDataJSON);
        const clientData = JSON.parse(clientDataBuf.toString('utf8'));
        if (clientData.type !== 'webauthn.get' || clientData.origin !== canonicalOrigin) {
          return res.status(401).json({ error: 'WebAuthn 登录 origin/type 不匹配' });
        }
        const state = loadAuthState();
        const ch = state.webauthnChallenges[clientData.challenge];
        delete state.webauthnChallenges[clientData.challenge];
        saveAuthState(state);
        if (!ch || ch.kind !== 'login' || Date.parse(ch.expiresAt) <= Date.now()) {
          return res.status(401).json({ error: 'Touch ID 登录挑战已过期，请重试' });
        }

        const keyRecord = state.passkeys.find(k => k.credentialId === String(credentialId || ''));
        if (!keyRecord) {
          return res.status(401).json({ error: '未找到匹配的本机 Touch ID 凭证' });
        }

        const authDataBuf = b64urlDecode(authenticatorData);
        const { signCount } = parseAssertionAuthData(authDataBuf);
        const signedPayload = Buffer.concat([authDataBuf, sha256Buf(clientDataBuf)]);
        const sigBuf = b64urlDecode(signature);
        const sigValid = cryptoVerify('sha256', signedPayload, keyRecord.publicKeyPem, sigBuf);
        if (!sigValid) {
          return res.status(401).json({ error: 'Touch ID 签名校验失败' });
        }
        if ((keyRecord.signCount > 0 || signCount > 0) && signCount <= keyRecord.signCount) {
          return res.status(401).json({ error: 'Passkey 计数器异常' });
        }
        keyRecord.signCount = signCount;
        keyRecord.lastUsedAt = new Date().toISOString();
        const sess = issueSession(res, state, { method: 'passkey', label: keyRecord.label || 'Mac Touch ID' });
        return res.json({ status: 'ok', method: 'passkey', expiresAt: sess.expiresAt });
      } catch (err) {
        return res.status(401).json({ error: 'Touch ID 验证失败：' + (err instanceof Error ? err.message : String(err)) });
      }
    });

    app.post('/api/crm/auth/passkey/delete', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      if (!requireAnyOwnerAuth(req, res, { operatorOnlyAllowed: false })) return;
      const credId = String(req.body?.credentialId || '').trim();
      const state = loadAuthState();
      const before = state.passkeys.length;
      state.passkeys = state.passkeys.filter(k => k.credentialId !== credId);
      if (state.passkeys.length !== before) saveAuthState(state);
      return res.json({ status: 'ok', passkeyCount: state.passkeys.length });
    });

    app.post('/api/crm/auth/logout', (req, res) => {
      if (!requireCsrfHeader(req, res)) return;
      const cookies = parseCookies(req.get('cookie'));
      const raw = cookies[SESSION_COOKIE_NAME] || '';
      const dot = raw.indexOf('.');
      if (dot > 0) {
        const id = raw.slice(0, dot);
        const state = loadAuthState();
        if (state.sessions[id]) {
          delete state.sessions[id];
          saveAuthState(state);
        }
      }
      clearSessionCookie(res);
      return res.json({ status: 'ok' });
    });
  }

  return {
    verifyCookieSession,
    mountAuthRoutes,
  };
}
