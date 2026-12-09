/**
 * Safe Non-Activating :8787 MDN-Agents Evolve API Client (PR #117 / Item #89).
 *
 * GATE 4 HARD SAFETY GUARANTEE:
 *   This client intentionally exposes ZERO production activation, release promotion,
 *   release approval, policy activation, or agent cutover methods.
 *   All target agents created for Evolve runs are strictly `release_state: "draft"`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function parseEnvFile(filePath) {
  const out = {};
  if (!existsSync(filePath)) return out;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Resolve local :8787 MDN-Agents credentials from environment or ~/.mdn-company/env
 * without ever printing or persisting secret values.
 */
export function resolveAgentsConfig({
  baseUrl,
  token,
  tenantId,
  envFile,
} = {}) {
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const resolvedEnvPath = resolve(envFile ?? join(homeDir, 'env'));
  const fileEnv = parseEnvFile(resolvedEnvPath);

  const resolvedBaseUrl = (
    baseUrl ||
    process.env.MDN_AGENTS_EVOLVE_URL ||
    process.env.FOUNDRY_AIFDE_URL ||
    process.env.FOUNDRY_AGENTS_API_URL ||
    fileEnv.FOUNDRY_AIFDE_URL ||
    fileEnv.FOUNDRY_AGENTS_API_URL ||
    'http://127.0.0.1:8787'
  )
    .trim()
    .replace(/\/+$/, '');

  const resolvedToken = (
    token ||
    process.env.MDN_AGENTS_EVOLVE_TOKEN ||
    process.env.FOUNDRY_AIFDE_TOKEN ||
    fileEnv.FOUNDRY_AIFDE_TOKEN ||
    ''
  ).trim();

  const resolvedTenantId = (
    tenantId ||
    process.env.MDN_AGENTS_TENANT_ID ||
    process.env.FOUNDRY_AGENTS_TENANT_ID ||
    fileEnv.FOUNDRY_AGENTS_TENANT_ID ||
    ''
  ).trim();

  if (!resolvedToken) {
    throw new Error(
      'Missing :8787 admin bearer token (set MDN_AGENTS_EVOLVE_TOKEN / FOUNDRY_AIFDE_TOKEN or configure ~/.mdn-company/env)',
    );
  }
  if (!resolvedTenantId) {
    throw new Error(
      'Missing :8787 tenant id (set MDN_AGENTS_TENANT_ID / FOUNDRY_AGENTS_TENANT_ID or configure ~/.mdn-company/env)',
    );
  }

  return {
    baseUrl: resolvedBaseUrl,
    token: resolvedToken,
    tenantId: resolvedTenantId,
  };
}

export function createEvolveClient({
  baseUrl,
  token,
  tenantId,
  envFile,
  defaultTimeoutMs = 60_000,
} = {}) {
  const cfg = resolveAgentsConfig({ baseUrl, token, tenantId, envFile });

  async function request(method, path, body, { timeoutMs = defaultTimeoutMs } = {}) {
    const headers = {
      authorization: `Bearer ${cfg.token}`,
      'x-tenant-id': cfg.tenantId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    };
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const detail =
        typeof data === 'object' && data !== null
          ? JSON.stringify(data).slice(0, 500)
          : String(data).slice(0, 500);
      const err = new Error(`:8787 ${method} ${path} failed (HTTP ${res.status}): ${detail}`);
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return data;
  }

  return {
    baseUrl: cfg.baseUrl,
    tenantId: cfg.tenantId,

    // Health & discovery
    readyz: () => request('GET', '/readyz'),
    listProviders: () => request('GET', '/api/providers'),
    listAgents: () => request('GET', '/api/agents'),
    listAgentVersions: (agentId) => request('GET', `/api/agents/${agentId}/versions`),
    listAgentReleases: (agentId) => request('GET', `/api/agents/${agentId}/releases`),

    /**
     * Create an isolated, strictly unactivated draft target agent (`release_state: "draft"`).
     * Never activates or releases to any environment.
     */
    createDraftTargetAgent: ({
      name,
      provider = 'deepseek',
      model = 'deepseek-chat',
      systemPrompt,
      tools = [],
    }) =>
      request('POST', '/api/agents', {
        name,
        kind: 'orchestrator',
        agent_role: 'specialist',
        provider,
        model,
        system_prompt: systemPrompt,
        tools,
        release_state: 'draft',
      }),

    // Eval datasets & cases
    listEvalDatasets: () => request('GET', '/api/eval/datasets'),
    createEvalDataset: ({ name, description }) =>
      request('POST', '/api/eval/datasets', { name, description }),
    listEvalCases: (datasetId) => request('GET', `/api/eval/datasets/${datasetId}/cases`),
    createEvalCase: (datasetId, evalCase) =>
      request('POST', `/api/eval/datasets/${datasetId}/cases`, evalCase),
    listDatasetEvalRuns: (datasetId) => request('GET', `/api/eval/datasets/${datasetId}/runs`),
    listEvalRuns: () => request('GET', '/api/eval/runs'),
    listEvolveProposals: () => request('GET', '/api/eval/evolve-proposals'),

    // Autonomous Multi-Round Evolve Jobs (PR #117)
    listEvolveJobs: () => request('GET', '/api/evolve/jobs'),
    createEvolveJob: (payload) => request('POST', '/api/evolve/jobs', payload),
    getEvolveJob: (jobId) => request('GET', `/api/evolve/jobs/${jobId}`),
    runEvolveJob: (jobId, { maxRoundsThisRun } = {}, { timeoutMs = 600_000 } = {}) =>
      request(
        'POST',
        `/api/evolve/jobs/${jobId}/run`,
        maxRoundsThisRun ? { max_rounds_this_run: maxRoundsThisRun } : {},
        { timeoutMs },
      ),
    cancelEvolveJob: (jobId, reason) =>
      request('POST', `/api/evolve/jobs/${jobId}/cancel`, { reason }),
  };
}
