// Typed, immutable operational telemetry events in MDNCompany OperationalTelemetryRecord.
// Decoupled from business Evidence in v0.9.0; never attach messages, chat identifiers, or sender names.
import { createHash } from 'node:crypto';

const labels = {
  DataSourceHealth: '采集健康检查', DataGap: '数据缺口',
  BackfillRun: '候选补录', DataReconciliation: '账本对账',
};
const digest = s => createHash('sha256').update(s).digest('hex').slice(0, 32);
function metrics(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj ?? {})) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) continue;
    if (typeof value === 'boolean' || Number.isSafeInteger(value) || value === null) out[key] = value;
    else if (typeof value === 'string' && ['state','status','kind','reason','gapId','phase'].includes(key)
      && /^[a-zA-Z0-9._-]{1,100}$/.test(value)) out[key] = value;
    else if (typeof value === 'string' && key.endsWith('At') && Number.isFinite(Date.parse(value)))
      out[key] = new Date(value).toISOString();
    else if (value && typeof value === 'object' && ['coverage','counts','reconciliation'].includes(key))
      out[key] = metrics(value);
  }
  return out;
}

export async function publishOperationalTelemetry({ type, id, at, details }, client) {
  if (!Object.hasOwn(labels, type) || !id || typeof id !== 'string' || !Number.isFinite(Date.parse(at)))
    throw new Error('invalid_integrity_event');
  const key = digest(type + ':' + id);
  const metricsJson = JSON.stringify({ type, channel: 'wechat', ...metrics(details) });
  if (metricsJson.length > 2000) throw new Error('event_too_large');
  const input = {
    id: 'wx-health-' + key,
    name: '微信' + labels[type] + ' ' + at,
    telemetryKind: type,
    channel: 'wechat',
    sourceSystem: 'wechat-integrity.' + type,
    sourceId: key,
    sourceRef: 'wechat-integrity/' + type + '/' + key,
    sourceVersion: '1',
    occurredAt: new Date(at).toISOString(),
    confirmationState: 'confirmed',
    metricsJson,
  };
  const service = client ?? (await (await import('./wechat-reconcile.mjs')).createReconcileClient()).company;
  async function read() {
    const rows = await service.queryAll('OperationalTelemetryRecord', { id: input.id });
    if (!rows.length) return false;
    const p = rows[0].properties;
    if (rows.length !== 1 || p.id !== input.id || p.sourceSystem !== input.sourceSystem ||
        p.sourceId !== key || p.metricsJson !== input.metricsJson || Date.parse(p.occurredAt) !== Date.parse(at))
      throw new Error('integrity_event_mismatch');
    return true;
  }
  if (!await read()) {
    await service.applyAction('RecordOperationalTelemetry', 'wx-health-' + key, input);
    if (!await read()) throw new Error('integrity_event_not_found');
  }
  return { verified: true, id: input.id };
}

export async function publishEvidence(event, client) {
  return publishOperationalTelemetry(event, client);
}
