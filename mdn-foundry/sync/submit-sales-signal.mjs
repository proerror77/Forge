import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const input = JSON.parse(await readFile('/dev/stdin', 'utf8'));
const { sourceSystem, sourceId, organization, projectKey } = input;
const digest = createHash('sha256').update(JSON.stringify([sourceSystem, sourceId, organization.id, projectKey])).digest('hex');
const gateway = new URL(process.env.MDN_GATEWAY_URL ?? 'http://127.0.0.1:4780');
if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1') throw new Error('需要本机 Foundry Gateway');
const token = process.env.MDN_CRM_SYNC_TOKEN ?? JSON.parse(await readFile(
  join(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'), 'tokens.json'), 'utf8',
)).tokens['crm-sync'].token;
const response = await fetch(new URL('/ontology/actions', gateway), {
  method: 'POST',
  redirect: 'error',
  headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'SubmitCrmSalesSignal', requestId: 'crm-signal-' + digest, input }),
  signal: AbortSignal.timeout(30_000),
});
if (!response.ok) throw new Error('SubmitCrmSalesSignal HTTP ' + response.status + '；保留原信号标识以便核对');
const result = await response.json();
console.log(JSON.stringify({ status: 'submitted', evidenceId: 'ev-sales-' + digest, result }));
