/**
 * Pure PII & Secret Sanitizer / Leakage Guard for MDNCompany CRM Evolve Harness.
 *
 * Ensures zero raw customer emails, phone numbers (CN mobile/formatted/landline/E.164),
 * WeChat IDs, Feishu open/chat IDs, Chinese ID cards, bank cards, or API/bearer secrets
 * leak into:
 *   1. EvalCase payloads uploaded to local :8787 MDN-Agents Evolve runs
 *   2. Runtime snapshots stored under ~/.mdn-company/runtime/evolve-runs/
 *   3. Any Git-committed reports, fixtures, or source files under mdn-foundry/evolve/
 */
import crypto from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const SENSITIVE_PATTERNS = Object.freeze([
  {
    name: 'cn_mobile',
    re: /(?:^|[^\dA-Za-z])(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?:[^\dA-Za-z]|$)/,
  },
  {
    name: 'cn_landline',
    re: /(?:^|[^\dA-Za-z])0\d{2,3}[-\s]\d{7,8}(?:[^\dA-Za-z]|$)/,
  },
  {
    name: 'intl_phone',
    re: /(?:^|[^\dA-Za-z])\+[1-9]\d{0,2}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?:[^\dA-Za-z]|$)/,
  },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  {
    name: 'api_secret',
    re: /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/,
  },
  {
    name: 'bearer_token',
    re: /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  },
  {
    name: 'cn_id_card',
    re: /(?:^|[^\d])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?:[^\d]|$)/,
  },
  { name: 'bank_card', re: /(?:^|[^\d])62\d{14,17}(?:[^\d]|$)/ },
  { name: 'wechat_id', re: /\bwxid_[A-Za-z0-9_-]{4,}\b/i },
  { name: 'feishu_id', re: /\b(?:ou|oc|on|om)_[0-9a-f]{16,}\b/i },
]);

/**
 * Deterministically pseudonymize a canonical peerFingerprint.
 * Lowercases & trims before hashing; fails closed on missing/empty peerFingerprint.
 */
export function pseudonymizePeer(rawPeerFingerprint, salt = 'mdncompany-crm-evolve-v1') {
  const normalized = String(rawPeerFingerprint ?? '').trim().toLowerCase();
  if (!normalized) {
    throw new Error('Missing or empty peerFingerprint: refusing to fabricate fallback peer key');
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${salt}::${normalized}`)
    .digest('hex')
    .slice(0, 12);
  return `peer_${digest}`;
}

export function sanitizeText(raw, maxLen = 1200) {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  text = text.replace(
    /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/gi,
    'Bearer [SECRET_REDACTED]',
  );
  text = text.replace(
    /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    '[SECRET_REDACTED]',
  );
  text = text.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    '[EMAIL_REDACTED]',
  );
  text = text.replace(
    /(?<![\dA-Za-z])(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?![\dA-Za-z])/g,
    '[PHONE_REDACTED]',
  );
  text = text.replace(
    /(?<![\dA-Za-z])0\d{2,3}[-\s]\d{7,8}(?![\dA-Za-z])/g,
    '[PHONE_REDACTED]',
  );
  text = text.replace(
    /(?<![\dA-Za-z])\+[1-9]\d{0,2}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?![\dA-Za-z])/g,
    '[PHONE_REDACTED]',
  );
  text = text.replace(
    /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
    '[ID_REDACTED]',
  );
  text = text.replace(/(?<!\d)62\d{14,17}(?!\d)/g, '[CARD_REDACTED]');
  text = text.replace(/\bwxid_[A-Za-z0-9_-]{4,}\b/gi, '[WECHAT_ID_REDACTED]');
  text = text.replace(/\b(?:ou|oc|on|om)_[0-9a-f]{16,}\b/gi, '[FEISHU_ID_REDACTED]');
  text = text.replace(/\s+/g, ' ').trim();
  return maxLen > 0 ? text.slice(0, maxLen) : text;
}

export function sanitizeValue(value, maxStringLen = 1200) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeText(value, maxStringLen);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, maxStringLen));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) continue;
      out[key] = sanitizeValue(val, maxStringLen);
    }
    return out;
  }
  return value;
}

export function scanSensitiveLeakage(value, path = '$', findings = []) {
  if (value === null || value === undefined) return findings;
  if (typeof value === 'string') {
    for (const { name, re } of SENSITIVE_PATTERNS) {
      if (re.test(value)) {
        findings.push({ path, kind: name });
      }
    }
    return findings;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanSensitiveLeakage(value[i], `${path}[${i}]`, findings);
    }
    return findings;
  }
  if (typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      scanSensitiveLeakage(val, `${path}.${key}`, findings);
    }
  }
  return findings;
}

export function assertNoSensitiveLeakage(value, contextLabel = 'payload') {
  const findings = scanSensitiveLeakage(value);
  if (findings.length > 0) {
    const summary = findings
      .slice(0, 8)
      .map((f) => `${f.path}(${f.kind})`)
      .join(', ');
    throw new Error(`Sensitive PII/secret leakage blocked in ${contextLabel}: ${summary}`);
  }
  return true;
}

/**
 * Recursively scan files under given directories/files to ensure zero PII/secrets
 * are committed into Git-tracked code or aggregate reports.
 */
export function scanFilesForLeakage(targetPaths, { ignoreFiles = new Set() } = {}) {
  const findings = [];

  function walk(currentPath) {
    const st = statSync(currentPath);
    if (st.isDirectory()) {
      for (const entry of readdirSync(currentPath)) {
        if (entry === 'node_modules' || entry === '.git') continue;
        walk(join(currentPath, entry));
      }
      return;
    }
    if (!st.isFile()) return;
    if (ignoreFiles.has(currentPath)) return;
    const text = readFileSync(currentPath, 'utf8');
    const lines = text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const { name, re } of SENSITIVE_PATTERNS) {
        if (re.test(line)) {
          findings.push({ file: currentPath, line: idx + 1, kind: name });
        }
      }
    }
  }

  for (const p of targetPaths) {
    walk(p);
  }
  return findings;
}
