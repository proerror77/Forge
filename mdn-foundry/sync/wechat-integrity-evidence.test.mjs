import test from 'node:test';
import assert from 'node:assert/strict';
import { publishEvidence, publishOperationalTelemetry } from './wechat-integrity-evidence.mjs';
test('four audit series, sanitized and idempotent, write to OperationalTelemetryRecord and require a matching readback', async () => {
  const rows = new Map();
  const c = { queryAll: async (type, { id }) => {
    assert.equal(type, 'OperationalTelemetryRecord');
    return rows.has(id) ? [rows.get(id)] : [];
  },
    applyAction: async (action, key, properties) => {
      assert.equal(action, 'RecordOperationalTelemetry');
      assert.equal(rows.has(properties.id), false);
      assert.doesNotMatch(JSON.stringify(properties), /private/);
      rows.set(properties.id, { properties });
    } };
  for (const type of ['DataGap', 'DataSourceHealth', 'DataReconciliation', 'BackfillRun']) {
    const event = { type, id: 'one', at: '2026-12-15T10:00:00Z', details: { staleChatCount: 27, sender: 'private', text: 'private' } };
    const a = await publishOperationalTelemetry(event, c);
    assert.deepEqual(await publishEvidence(event, c), a);
    await assert.rejects(publishOperationalTelemetry({ ...event, details: {} }, c), /mismatch/);
    await assert.rejects(publishOperationalTelemetry(event, { queryAll: async () => [], applyAction: async () => {} }), /not_found/);
  }
  assert.equal(rows.size, 4);
});
