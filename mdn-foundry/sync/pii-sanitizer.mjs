/**
 * Pure PII / Secret Sanitizer & Leakage Guard for MDNCompany Read-Only Extractors.
 * Decoupled from retired `sync-crm-state.mjs` in v0.7.0.
 */
export const DEFAULT_OWNER_PERSON_ID = 'person-sonic';

const SENSITIVE_PATTERNS = [
  { name: 'cn_mobile', re: /(?:^|[^\d])1[3-9]\d{9}(?:[^\d]|$)/ },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: 'api_secret', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/ },
  { name: 'cn_id_card', re: /(?:^|[^\d])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?:[^\d]|$)/ },
  { name: 'bank_card', re: /(?:^|[^\d])62\d{14,17}(?:[^\d]|$)/ },
];

export function sanitizeText(raw, maxLen = 2000) {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[SECRET_REDACTED]');
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL_REDACTED]');
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[PHONE_REDACTED]');
  text = text.replace(/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, '[ID_REDACTED]');
  text = text.replace(/(?<!\d)62\d{14,17}(?!\d)/g, '[CARD_REDACTED]');
  text = text.replace(/\s+/g, ' ').trim();
  return maxLen > 0 ? text.slice(0, maxLen) : text;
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
    for (const [k, v] of Object.entries(value)) {
      scanSensitiveLeakage(v, `${path}.${k}`, findings);
    }
  }
  return findings;
}

export function assertNoSensitiveLeakage(value, contextLabel = 'payload') {
  const findings = scanSensitiveLeakage(value);
  if (findings.length > 0) {
    const summary = findings.slice(0, 5).map((f) => `${f.path}(${f.kind})`).join(', ');
    throw new Error(`Sensitive PII/secret leakage blocked in ${contextLabel}: ${summary}`);
  }
}
