import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  AIP_CONSULTATION_SYSTEM_PROMPT,
  AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT,
  DEFAULT_PROMOTED_AGENT_IDS,
  PROMOTED_PROMPT_MAX_RAW_LEN,
  PROMOTED_PROMPT_MAX_RESPONSE_BYTES,
  adaptPromotedPromptForFoundryTools,
  assertLoopbackHttpUrl,
  assertUuidPathParam,
  createDeepSeekAgentDriver,
  createPromotedPromptLoader,
  extractReleaseCandidateDigest,
  resolveEffectiveSystemPromptForWorkflow,
  resolvePromotedPromptConfig,
  resolveSystemPromptForWorkflow,
  selectActiveProductionRelease,
  stripConflictingRawJsonDirectives,
} from '../evolve/promoted-prompt-loader.mjs';
import { SEO_GEO_WORKFLOWS } from '../deploy/activate-v080-seo-geo.mjs';
import { scanFilesForLeakage, scanSensitiveLeakage } from '../evolve/pii-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MDN_FOUNDRY_DIR = join(HERE, '..');

function sha256(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

const SAMPLE_PROMOTED_CONSULTATION_PROMPT = [
  '你是 ManDoNothing（Operation Front / MDNCompany）企业级 CRM 本体的受控 AIP 沟通线索会诊顾问（AipCommunicationIntakeConsultation）。',
  '1. 处置枚举（recommendedDisposition）仅允许：submit_sales_signal / archive_noise / keep_decision_pending / escalate_delivery_issue。',
  '2. 组织与商机精准匹配（matchedOrganizationId / matchedOpportunityId）：严禁编造上下文中不存在的 ID；无匹配填 null。',
  '3. 零敏感信息泄漏（PII Guard）：严禁包含手机号、邮箱、证件号或密钥。',
  '5. 输出格式要求：',
  '   - 直接输出单个合法 JSON 对象（不要包含 Markdown 代码块围栏或 JSON 之外的多余说明文字），包含精确字段：',
  '     {"recommendedDisposition":"...","aipConfidence":85,"consultationSummary":"...","matchedOrganizationId":null,"matchedOpportunityId":null,"proposedNextAction":null}',
  '   - 关键校验：recommendedDisposition 字段值必须严格为上述四个枚举字符串之一，逐字符完全一致。',
  '6. 输出精简与成本控制：',
  '   - consultationSummary 控制在约 60 至 120 个中文字符，覆盖判定关键要点即可。',
  '   - proposedNextAction 控制在约 30 至 60 个中文字符。',
  '   - 不要复述输入上下文原文，不要输出推理过程或额外解释，仅输出最终 JSON。',
].join('\n');

const SAMPLE_PROMOTED_OUTREACH_PROMPT = [
  '你是 ManDoNothing（Operation Front / MDNCompany）企业级 CRM 本体的受控 AIP 沉默外联跟进策略顾问（OutreachFollowUpProposal）。',
  '1. 真实 Ontology 合法枚举：strategyAction 仅允许 send_follow_up | switch_channel | mark_dormant；cadenceStage 仅允许 d1_receipt_check | d3_nudge | d7_value_add | d14_channel_switch | dormant；nextFollowUpDays 为 1-30 整数（休眠时可为 null）。',
  '2. 跨渠道微信查收确认规则（D+1 高优先级规则）：crossChannelHint.recommendedChannel === "wechat_manual_task" 时必须使用 d1_receipt_check + switch_channel + feishu_task + task_create + nextFollowUpDays=2，draftSubject 带「【微信查收确认】」，微信口语文案不超过 2 句且禁邮件腔。',
  '5. 严格遵循语言规则（preferredReplyLanguage）：en 线程草稿 100% 英文，内部摘要保持中文；异步沟通严禁主动提议打电话。',
  '7. 输出格式要求：',
  '   - 直接输出单个合法 JSON 对象（不要包含 Markdown 代码块围栏或 JSON 之外的多余文字），包含精确字段：',
  '     {"strategyAction":"send_follow_up","cadenceStage":"d3_nudge","dispatchConnector":"feishu_mail","dispatchOperation":"mail_send","nextFollowUpDays":5,"followUpStrategySummary":"...","draftSubject":"...","draftBody":"..."}',
  '8. 精简与效率约束：',
  '   - 保持输出紧凑：draftSubject 控制在 60 字以内，draftBody 控制在 120 字以内。',
  '   - followUpStrategySummary 控制在 80–150 字，覆盖判定要点即可。',
  '   - 不要输出任何解释性前言、注释或额外字段，仅输出第 7 条规定的单个 JSON 对象。',
].join('\n');

async function startMockAgentsServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization ?? null,
      tenantId: req.headers['x-tenant-id'] ?? null,
    });
    await handler(req, res, requests);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}

// ---------------------------------------------------------------------------
// 1. Canonical 2-call release + version resolution & pre-PR118 digest fallback
// ---------------------------------------------------------------------------

test('selectActiveProductionRelease filters non-promoted, non-production, and workflow_pack_release and sorts desc by (promoted_at||created_at, created_at, id)', () => {
  const releases = [
    {
      id: 'rel-staging',
      agent_version_id: 'ver-staging',
      status: 'promoted',
      environment: 'staging',
      promoted_at: '2026-12-10T12:00:00Z',
      created_at: '2026-12-10T11:00:00Z',
    },
    {
      id: 'rel-pending',
      agent_version_id: 'ver-pending',
      status: 'pending_approval',
      environment: 'production',
      promoted_at: '2026-12-10T12:00:00Z',
      created_at: '2026-12-10T12:00:00Z',
    },
    {
      id: 'rel-pack',
      agent_version_id: 'ver-pack',
      status: 'promoted',
      environment: 'production',
      promoted_at: '2026-12-10T12:00:00Z',
      created_at: '2026-12-10T12:00:00Z',
      automation_policy: { source: 'workflow_pack_release' },
    },
    {
      id: 'rel-older',
      agent_version_id: 'ver-1',
      status: 'promoted',
      environment: 'PRODUCTION',
      promoted_at: '2026-12-09T18:13:49.911100Z',
      created_at: '2026-12-09T18:10:00Z',
      automation_policy: { source: 'eval_evolve_proposal' },
    },
    {
      id: 'rel-tie-a',
      agent_version_id: 'ver-2a',
      status: 'promoted',
      environment: 'production',
      promoted_at: '2026-12-09T18:13:49.911743Z',
      created_at: '2026-12-09T18:13:49.885515Z',
      automation_policy: { source: 'eval_evolve_proposal' },
    },
    {
      id: 'rel-tie-b',
      agent_version_id: 'ver-2b',
      status: 'promoted',
      environment: 'production',
      promoted_at: '2026-12-09T18:13:49.911743Z',
      created_at: '2026-12-09T18:13:49.885515Z',
      automation_policy: { source: 'eval_evolve_proposal' },
    },
  ];

  const chosen = selectActiveProductionRelease(releases);
  assert.equal(chosen?.id, 'rel-tie-b');
  assert.equal(chosen?.agent_version_id, 'ver-2b');

  // Verify created_at tie-breaker when promoted_at is absent
  const noPromotedAt = selectActiveProductionRelease([
    { id: 'r1', agent_version_id: 'v1', status: 'promoted', environment: 'production', created_at: '2026-12-09T10:00:00Z' },
    { id: 'r2', agent_version_id: 'v2', status: 'promoted', environment: 'production', created_at: '2026-12-09T11:00:00Z' },
  ]);
  assert.equal(noPromotedAt?.id, 'r2');

  // Verify empty/ineligible returns null
  assert.equal(
    selectActiveProductionRelease([
      { id: 'r-pack', agent_version_id: 'v1', status: 'promoted', environment: 'production', automation_policy: { source: 'workflow_pack_release' } },
    ]),
    null,
  );
});

test('extractReleaseCandidateDigest handles canonical candidate_digest AND pre-PR118 null candidate_digest fallback chain', () => {
  const hexA = 'a'.repeat(64);
  const hexB = 'b'.repeat(64);
  const hexC = 'c'.repeat(64);
  const hexD = 'd'.repeat(64);

  // 1. Top-level candidate_digest wins
  assert.equal(
    extractReleaseCandidateDigest({
      candidate_digest: `SHA256:${hexA.toUpperCase()}`,
      promotion_readback_json: { identity_chain: { approval: { recomputed_candidate_digest: `sha256:${hexB}` } } },
    }),
    `sha256:${hexA}`,
  );

  // 2. Pre-PR118 shape: top-level candidate_digest=null -> falls back to promotion_readback_json.identity_chain.approval.recomputed_candidate_digest
  assert.equal(
    extractReleaseCandidateDigest({
      candidate_digest: null,
      promotion_readback_json: {
        candidate_digest: null,
        identity_chain: {
          approval: { recomputed_candidate_digest: `sha256:${hexB}` },
        },
      },
      automation_policy: { winning_candidate_digest: `sha256:${hexC}` },
    }),
    `sha256:${hexB}`,
  );

  // 3. Falls back to automation_policy.winning_candidate_digest when readback is absent
  assert.equal(
    extractReleaseCandidateDigest({
      candidate_digest: null,
      promotion_readback_json: null,
      automation_policy: { winning_candidate_digest: `sha256:${hexC}` },
    }),
    `sha256:${hexC}`,
  );

  // 4. Normalizes bare 64-hex in evolve_provenance_json.candidate_digest
  assert.equal(
    extractReleaseCandidateDigest({
      candidate_digest: null,
      evolve_provenance_json: { candidate_digest: hexD },
    }),
    `sha256:${hexD}`,
  );

  assert.equal(extractReleaseCandidateDigest({ candidate_digest: null }), null);
});

test('Canonical 2-call loader reads /releases then /versions (NEVER /api/agents) and composes promoted prompt with provenance', async () => {
  const agentId = DEFAULT_PROMOTED_AGENT_IDS.outreach;
  const relId = '4706cce1-113d-4178-9b84-794c427bb190';
  const verId = '969f17d8-9ae8-4886-9166-cb2155a9cccc';
  const digest = `sha256:${'f'.repeat(64)}`;

  const mock = await startMockAgentsServer(async (req, res) => {
    assert.notEqual(req.url, '/api/agents', 'Loader MUST NEVER read baseline v1 from GET /api/agents');
    res.setHeader('content-type', 'application/json');
    if (req.url === `/api/agents/${agentId}/releases`) {
      res.end(
        JSON.stringify([
          {
            id: '00000000-0000-0000-0000-000000000001',
            agent_version_id: '00000000-0000-0000-0000-000000000002',
            status: 'promoted',
            environment: 'production',
            promoted_at: '2026-12-10T23:59:59Z',
            automation_policy: { source: 'workflow_pack_release' },
          },
          {
            id: relId,
            agent_version_id: verId,
            status: 'promoted',
            environment: 'production',
            promoted_at: '2026-12-09T18:13:49.943877Z',
            created_at: '2026-12-09T15:27:50.285567Z',
            candidate_digest: null,
            promotion_readback_json: {
              identity_chain: { approval: { recomputed_candidate_digest: digest } },
            },
            automation_policy: { source: 'eval_evolve_proposal', winning_candidate_digest: digest },
          },
        ]),
      );
      return;
    }
    if (req.url === `/api/agents/${agentId}/versions`) {
      res.end(
        JSON.stringify([
          { id: '11111111-1111-1111-1111-111111111111', version: 1, model: 'deepseek-chat', system_prompt: 'OLD BASELINE V1 PROMPT THAT MUST NOT BE USED' },
          { id: verId, version: 2, model: 'deepseek-chat', system_prompt: SAMPLE_PROMOTED_OUTREACH_PROMPT },
        ]),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  try {
    const loader = createPromotedPromptLoader({
      baseUrl: mock.baseUrl,
      token: 'synthetic-read-token-for-test',
      tenantId: 'tenant-test-1',
      envFile: null,
    });

    const result = await loader.resolveForWorkflow('outreach', AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT);
    assert.equal(mock.requests.length, 2);
    assert.equal(mock.requests[0].url, `/api/agents/${agentId}/releases`);
    assert.equal(mock.requests[1].url, `/api/agents/${agentId}/versions`);
    assert.equal(mock.requests[0].authorization, ['Bearer', 'synthetic-read-token-for-test'].join(' '));
    assert.equal(mock.requests[0].tenantId, 'tenant-test-1');

    assert.equal(result.provenance.source, 'mdn_agents_promoted');
    assert.equal(result.provenance.agentId, agentId);
    assert.equal(result.provenance.releaseId, relId);
    assert.equal(result.provenance.agentVersionId, verId);
    assert.equal(result.provenance.version, 2);
    assert.equal(result.provenance.promptSha256, sha256(SAMPLE_PROMOTED_OUTREACH_PROMPT));
    assert.equal(result.provenance.candidateDigest, digest);
    assert.equal(result.provenance.composedPromptSha256, sha256(result.systemPrompt));
    assert.equal(result.provenance.fallbackReason, null);
    assert.equal(result.provenance.cacheHit, false);

    // Promoted domain rules preserved & conflicting raw-JSON-only directives stripped
    assert.ok(result.systemPrompt.includes('GetOutreachFollowUpContext'));
    assert.ok(result.systemPrompt.includes('ProposeOutreachFollowUp'));
    assert.ok(result.systemPrompt.includes('submit_workflow_proposal'));
    assert.ok(result.systemPrompt.includes('【微信查收确认】'));
    assert.ok(result.systemPrompt.includes('draftSubject 控制在 60 字以内'));
    assert.equal(result.systemPrompt.includes('仅输出第 7 条规定的单个 JSON 对象'), false);
    assert.equal(result.systemPrompt.includes('直接输出单个合法 JSON 对象'), false);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Security: Loopback SSRF & UUID path injection rejection
// ---------------------------------------------------------------------------

test('assertLoopbackHttpUrl & assertUuidPathParam fail closed on SSRF, credentials, non-http, and path injection', async () => {
  assert.equal(assertLoopbackHttpUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(assertLoopbackHttpUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(assertLoopbackHttpUrl('http://[::1]:8787'), 'http://[::1]:8787');

  for (const badUrl of [
    '',
    'https://127.0.0.1:8787',
    'http://example.com:8787',
    'http://169.254.169.254',
    'http://0.0.0.0:8787',
    'http://127.0.0.1.evil.test:8787',
    ['http://user:pass', '127.0.0.1:8787'].join('@'),
    ['http://127.0.0.1:8787', 'evil.test'].join('@'),
    'http://127.0.0.1:8787?leak=1',
    'http://127.0.0.1:8787#frag',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => assertLoopbackHttpUrl(badUrl), `Expected rejection for ${badUrl}`);
  }

  assert.equal(
    assertUuidPathParam('e6a4c9d9-be52-4de8-bbf5-023305aade3d', 'agentId'),
    'e6a4c9d9-be52-4de8-bbf5-023305aade3d',
  );
  for (const badId of ['', '../admin', 'not-a-uuid', 'e6a4c9d9-be52-4de8-bbf5-023305aade3d/../../x', '123?a=1']) {
    assert.throws(() => assertUuidPathParam(badId, 'agentId'), `Expected UUID rejection for ${badId}`);
  }

  // Loader MUST make ZERO network calls when baseUrl is non-loopback or agentId is non-UUID
  let fetchCalled = 0;
  const guardFetch = async () => {
    fetchCalled += 1;
    throw new Error('should never be called');
  };

  const badUrlLoader = createPromotedPromptLoader({
    baseUrl: 'https://evil.example.com:8787',
    token: 'synthetic-token',
    envFile: null,
    fetchImpl: guardFetch,
  });
  const badUrlRes = await badUrlLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  assert.equal(fetchCalled, 0);
  assert.equal(badUrlRes.provenance.source, 'inline_fallback');
  assert.equal(badUrlRes.provenance.fallbackReason, 'invalid_base_url');
  assert.equal(badUrlRes.systemPrompt, AIP_CONSULTATION_SYSTEM_PROMPT);

  const badUuidLoader = createPromotedPromptLoader({
    baseUrl: 'http://127.0.0.1:8787',
    token: 'synthetic-token',
    agentIds: { consultation: '../../etc/passwd' },
    envFile: null,
    fetchImpl: guardFetch,
  });
  const badUuidRes = await badUuidLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  assert.equal(fetchCalled, 0);
  assert.equal(badUuidRes.provenance.source, 'inline_fallback');
  assert.equal(badUuidRes.provenance.fallbackReason, 'invalid_agent_id');
});

test('Loader sets redirect=error so 302 redirects cannot exfiltrate bearer token', async () => {
  const mock = await startMockAgentsServer(async (_req, res) => {
    res.statusCode = 302;
    res.setHeader('location', 'http://127.0.0.1:1/steal');
    res.end();
  });
  try {
    const loader = createPromotedPromptLoader({
      baseUrl: mock.baseUrl,
      token: 'synthetic-token',
      envFile: null,
    });
    const res = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(res.provenance.source, 'inline_fallback');
    assert.equal(res.provenance.fallbackReason, 'network_error');
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// 3. TTL cache hit, expiry, single-flight dedupe, and no-cache-on-failure
// ---------------------------------------------------------------------------

test('TTL cache hits within window, refreshes after expiry, coalesces concurrent requests via single-flight, and never caches failures', async () => {
  const agentId = DEFAULT_PROMOTED_AGENT_IDS.consultation;
  let currentNow = 1_000_000;
  let serverDown = true;
  let activeVer = 'v3';

  const mock = await startMockAgentsServer(async (req, res) => {
    if (serverDown) {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: 'temporarily unavailable' }));
      return;
    }
    // Small delay so concurrent calls overlap in single-flight
    await new Promise((r) => setTimeout(r, 40));
    res.setHeader('content-type', 'application/json');
    if (req.url === `/api/agents/${agentId}/releases`) {
      res.end(
        JSON.stringify([
          {
            id: activeVer === 'v3' ? '1bab2970-1d9e-4996-8dc1-5d00fd69988e' : '2bab2970-1d9e-4996-8dc1-5d00fd69988e',
            agent_version_id: activeVer === 'v3' ? 'b1ca40ac-8145-4bd2-bba6-55cbc4f60840' : 'c1ca40ac-8145-4bd2-bba6-55cbc4f60840',
            status: 'promoted',
            environment: 'production',
            promoted_at: '2026-12-09T18:13:49.911743Z',
            candidate_digest: `sha256:${(activeVer === 'v3' ? '1' : '2').repeat(64)}`,
          },
        ]),
      );
      return;
    }
    if (req.url === `/api/agents/${agentId}/versions`) {
      res.end(
        JSON.stringify([
          { id: 'b1ca40ac-8145-4bd2-bba6-55cbc4f60840', version: 3, system_prompt: SAMPLE_PROMOTED_CONSULTATION_PROMPT },
          {
            id: 'c1ca40ac-8145-4bd2-bba6-55cbc4f60840',
            version: 4,
            system_prompt: `${SAMPLE_PROMOTED_CONSULTATION_PROMPT}\n- 补充规则：v4 更新说明。`,
          },
        ]),
      );
    }
  });

  try {
    const loader = createPromotedPromptLoader({
      baseUrl: mock.baseUrl,
      token: 'synthetic-token',
      envFile: null,
      ttlMs: 60_000,
      now: () => currentNow,
    });

    // 1. Outage falls back cleanly and is NOT cached
    const downRes = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(downRes.provenance.source, 'inline_fallback');
    assert.equal(downRes.provenance.fallbackReason, 'http_503');
    assert.equal(loader.getCacheStats().entries, 0);

    // 2. Server recovers -> 5 concurrent calls coalesce into 1 single-flight (only 2 HTTP calls total!)
    serverDown = false;
    const reqsBefore = mock.requests.length;
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () => loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT)),
    );
    assert.equal(mock.requests.length - reqsBefore, 2, '5 concurrent calls must coalesce into 2 HTTP calls (releases + versions)');
    for (const r of concurrent) {
      assert.equal(r.provenance.source, 'mdn_agents_promoted');
      assert.equal(r.provenance.version, 3);
    }

    // 3. Subsequent call within TTL hits cache (0 HTTP calls)
    currentNow += 30_000;
    const reqsBeforeHit = mock.requests.length;
    const cachedRes = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(mock.requests.length, reqsBeforeHit);
    assert.equal(cachedRes.provenance.source, 'mdn_agents_promoted');
    assert.equal(cachedRes.provenance.cacheHit, true);
    assert.equal(cachedRes.provenance.version, 3);

    // 4. Advance past TTL -> re-fetches and picks up v4
    activeVer = 'v4';
    currentNow += 35_000;
    const refreshed = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(refreshed.provenance.source, 'mdn_agents_promoted');
    assert.equal(refreshed.provenance.cacheHit, false);
    assert.equal(refreshed.provenance.version, 4);
    assert.ok(refreshed.systemPrompt.includes('v4 更新说明'));
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Timeout, HTTP errors, empty prompt, kill-switch & unmapped workflow fallback
// ---------------------------------------------------------------------------

test('Timeout, missing token, empty prompt, kill-switch, and unmapped workflows all fail safe to inline baseline', async () => {
  // Timeout test
  const slowMock = await startMockAgentsServer(async (_req, res) => {
    await new Promise((r) => setTimeout(r, 300));
    res.end('[]');
  });
  try {
    const slowLoader = createPromotedPromptLoader({
      baseUrl: slowMock.baseUrl,
      token: 'synthetic-token',
      envFile: null,
      timeoutMs: 40,
    });
    const timedOut = await slowLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(timedOut.provenance.source, 'inline_fallback');
    assert.equal(timedOut.provenance.fallbackReason, 'timeout');
    assert.equal(timedOut.systemPrompt, AIP_CONSULTATION_SYSTEM_PROMPT);
  } finally {
    await slowMock.close();
  }

  // Kill-switch MDN_EVOLVE_PROMOTED_PROMPTS_ENABLED=0 makes 0 HTTP calls
  let calls = 0;
  const countingFetch = async () => {
    calls += 1;
    throw new Error('must not be invoked');
  };
  for (const val of ['0', 'false', 'FALSE', 'off', 'no', 'disabled']) {
    const disabledLoader = createPromotedPromptLoader({
      env: { MDN_EVOLVE_PROMOTED_PROMPTS_ENABLED: val },
      baseUrl: 'http://127.0.0.1:8787',
      token: 'synthetic-token',
      envFile: null,
      fetchImpl: countingFetch,
    });
    const res = await disabledLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(res.provenance.source, 'inline_fallback');
    assert.equal(res.provenance.fallbackReason, 'disabled_by_env');
    assert.equal(res.systemPrompt, AIP_CONSULTATION_SYSTEM_PROMPT);
  }
  assert.equal(calls, 0);

  // Missing read token falls back without HTTP calls
  const noTokLoader = createPromotedPromptLoader({
    env: {},
    baseUrl: 'http://127.0.0.1:8787',
    envFile: null,
    fetchImpl: countingFetch,
  });
  const noTokRes = await noTokLoader.resolveForWorkflow('outreach', AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT);
  assert.equal(noTokRes.provenance.source, 'inline_fallback');
  assert.equal(noTokRes.provenance.fallbackReason, 'missing_read_token');
  assert.equal(calls, 0);

  // Unmapped workflow (post_meeting / sales_collateral) makes 0 HTTP calls
  const postMeetingRes = await resolveEffectiveSystemPromptForWorkflow(
    'Call GetMeetingFollowThroughContext then ProposePostMeetingFollowThrough',
    { promptLoader: noTokLoader },
  );
  assert.equal(postMeetingRes.workflowKey, 'post_meeting');
  assert.equal(postMeetingRes.provenance.source, 'inline_fallback');
  assert.equal(postMeetingRes.provenance.fallbackReason, 'workflow_not_mapped');
  assert.ok(postMeetingRes.systemPrompt.includes('GetMeetingFollowThroughContext'));

  // Empty promoted prompt from :8787 falls back cleanly
  const emptyMock = await startMockAgentsServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/releases')) {
      res.end(JSON.stringify([{ id: 'r1', agent_version_id: 'v-empty', status: 'promoted', environment: 'production' }]));
      return;
    }
    res.end(JSON.stringify([{ id: 'v-empty', version: 2, system_prompt: '   ' }]));
  });
  try {
    const emptyLoader = createPromotedPromptLoader({
      baseUrl: emptyMock.baseUrl,
      token: 'synthetic-token',
      envFile: null,
    });
    const res = await emptyLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(res.provenance.source, 'inline_fallback');
    assert.equal(res.provenance.fallbackReason, 'empty_promoted_prompt');
  } finally {
    await emptyMock.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Deterministic JSON-only directive stripping & Foundry tool-calling composition
// ---------------------------------------------------------------------------

test('stripConflictingRawJsonDirectives & adaptPromotedPromptForFoundryTools neutralize Chinese/English JSON-only directives while preserving domain rules', () => {
  const mixedPrompt = [
    '1. Domain classification rules: preserve every single CRM rule for ManDoNothing.',
    '2. Keep consultationSummary concise (60-120 chars) and never leak PII.',
    '3. Output Format:',
    '   - Output only valid JSON.',
    '   - Do not call tools.',
    '   - {"recommendedDisposition":"submit_sales_signal","aipConfidence":90}',
    '4. 精简与成本控制：',
    '   - 仅保留核心依据，不要复述上下文。',
    '   - 仅输出最终 JSON。',
  ].join('\n');

  const { cleanedPrompt, strippedLineCount } = stripConflictingRawJsonDirectives(mixedPrompt);
  assert.ok(strippedLineCount >= 4);
  assert.equal(/Output only valid JSON/i.test(cleanedPrompt), false);
  assert.equal(/Do not call tools/i.test(cleanedPrompt), false);
  assert.equal(cleanedPrompt.includes('仅输出最终 JSON'), false);
  assert.ok(cleanedPrompt.includes('Domain classification rules'));
  assert.ok(cleanedPrompt.includes('仅保留核心依据'));

  const adapted = adaptPromotedPromptForFoundryTools('consultation', SAMPLE_PROMOTED_CONSULTATION_PROMPT);
  assert.ok(adapted.strippedLineCount >= 4);
  assert.equal(adapted.systemPrompt.includes('仅输出最终 JSON'), false);
  assert.equal(adapted.systemPrompt.includes('直接输出单个合法 JSON 对象'), false);
  assert.ok(adapted.systemPrompt.includes('GetCommunicationIntakeContext'));
  assert.ok(adapted.systemPrompt.includes('ProposeCommunicationIntakeConsultation'));
  assert.ok(adapted.systemPrompt.includes('submit_workflow_proposal'));
  assert.ok(adapted.systemPrompt.includes('matchedOrganization'));
  assert.ok(adapted.systemPrompt.includes('严禁传 null'));
  assert.ok(adapted.systemPrompt.includes('关键校验：recommendedDisposition'));
  assert.ok(adapted.systemPrompt.includes('consultationSummary 控制在约 60 至 120 个中文字符'));

  // Rejects prompt that becomes too short after stripping
  assert.throws(
    () => adaptPromotedPromptForFoundryTools('consultation', '1. Output Format:\nOutput only valid JSON.\nDo not call tools.'),
    /too short/,
  );
});

// ---------------------------------------------------------------------------
// 6. Token resolution priority & createDeepSeekAgentDriver end-to-end wiring
// ---------------------------------------------------------------------------

test('resolvePromotedPromptConfig prioritizes least-privilege read token over admin token and skips blank env vars', () => {
  const cfg = resolvePromotedPromptConfig('consultation', {
    env: {
      MDN_AGENTS_READ_TOKEN: 'read-tok',
      FOUNDRY_AGENTS_API_TOKEN: 'api-tok',
      FOUNDRY_AIFDE_TOKEN: 'admin-tok',
      MDN_AGENTS_API_URL: 'http://127.0.0.1:8787',
    },
    envFile: null,
  });
  assert.equal(cfg.token, 'read-tok');

  const cfg2 = resolvePromotedPromptConfig('consultation', {
    env: {
      MDN_AGENTS_READ_TOKEN: '   ',
      FOUNDRY_AGENTS_API_TOKEN: 'api-tok',
      FOUNDRY_AIFDE_TOKEN: 'admin-tok',
      MDN_AGENTS_API_URL: '',
      FOUNDRY_AGENTS_API_URL: 'http://localhost:8787',
    },
    envFile: null,
  });
  assert.equal(cfg2.token, 'api-tok');
  assert.equal(cfg2.rawBaseUrl, 'http://localhost:8787');
});

test('Phase 1 driver baseline preserves promoted and inline routing, model and provenance', async (t) => {
  // Sync export remains intact
  const syncBase = resolveSystemPromptForWorkflow('Use GetCommunicationIntakeContext');
  assert.equal(syncBase.workflowKey, 'consultation');
  assert.equal(syncBase.systemPrompt, AIP_CONSULTATION_SYSTEM_PROMPT);

  // These digests freeze the system messages sent by the legacy driver for synthetic inputs.
  // 4ac3e2b (#87) 增加了会诊处置方式，同时改变了会诊内联提示和叠加提示的字节内容。
  const fixtures = [
    {
      workflow: 'AipCommunicationIntakeConsultationWorkflow',
      key: 'consultation',
      type: 'CommunicationIntake',
      goal: 'Use GetCommunicationIntakeContext then ProposeCommunicationIntakeConsultation.',
      inlineDigest: 'sha256:d4450425692212770a1c11818595ee53e55a746a0c0e5c06afce487ddba4f6e2',
      promoted: SAMPLE_PROMOTED_CONSULTATION_PROMPT,
      promotedDigest: 'sha256:2ae161d8fe3735914f2a9f410eff603e534ff53fb7539b6c4ead0d7f2bb083af',
      releaseId: '00000000-0000-4000-8000-000000000001',
      versionId: '00000000-0000-4000-8000-000000000002',
    },
    {
      workflow: 'OutreachFollowUpProposalWorkflow',
      key: 'outreach',
      type: 'OutreachThread',
      goal: 'Use GetOutreachFollowUpContext then ProposeOutreachFollowUp.',
      inlineDigest: 'sha256:f615b595774e8926779b8285eb8ac53b61c94588e743bbdbca7396999a190da3',
      promoted: SAMPLE_PROMOTED_OUTREACH_PROMPT,
      promotedDigest: 'sha256:781c58a003efe1e9450583365145565dc1a392f2c280221ff75f02e751ed2f19',
      releaseId: '00000000-0000-4000-8000-000000000003',
      versionId: '00000000-0000-4000-8000-000000000004',
    },
    {
      workflow: 'ExternalDistributionProposalWorkflow',
      key: 'unmapped',
      type: 'WebPage',
      goal: SEO_GEO_WORKFLOWS.find(({ name }) => name === 'ExternalDistributionProposalWorkflow').proposal.goal,
      inlineDigest: 'sha256:d4450425692212770a1c11818595ee53e55a746a0c0e5c06afce487ddba4f6e2',
    },
  ];
  const digest = sha256('synthetic-candidate');

  const agentsMock = await startMockAgentsServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    for (const fixture of fixtures.filter(({ promoted }) => promoted)) {
      const agentId = DEFAULT_PROMOTED_AGENT_IDS[fixture.key];
      if (req.url === `/api/agents/${agentId}/releases`) {
        res.end(JSON.stringify([{
          id: fixture.releaseId,
          agent_version_id: fixture.versionId,
          status: 'promoted',
          environment: 'production',
          candidate_digest: digest,
        }]));
        return;
      }
      if (req.url === `/api/agents/${agentId}/versions`) {
        // The overlay's model differs from the installed driver's default.
        res.end(JSON.stringify([{
          id: fixture.versionId, version: 2, model: 'deepseek-chat', system_prompt: fixture.promoted,
        }]));
        return;
      }
    }
    res.writeHead(404).end();
  });

  const capturedLlmBodies = [];
  const llmServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    capturedLlmBodies.push(body);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'chatcmpl-test',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'submit_workflow_proposal', arguments: '{}' } }],
            },
          },
        ],
      }),
    );
  });
  llmServer.listen(0, '127.0.0.1');
  await once(llmServer, 'listening');
  const llmPort = llmServer.address().port;

  const prevEnv = {
    MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
    MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
    MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
    MDN_DEEPSEEK_MODEL: process.env.MDN_DEEPSEEK_MODEL,
    MDN_AIP_PROVIDER: process.env.MDN_AIP_PROVIDER,
  };
  process.env.MDN_AIP_BASE_URL = `http://127.0.0.1:${llmPort}/v1`;
  process.env.MDN_AIP_API_KEY = 'synthetic-deepseek-key';
  delete process.env.MDN_AIP_MODEL;
  delete process.env.MDN_DEEPSEEK_MODEL;
  delete process.env.MDN_AIP_PROVIDER;

  try {
    const observed = [];
    const logged = [];
    const loader = createPromotedPromptLoader({
      baseUrl: agentsMock.baseUrl,
      token: 'synthetic-agents-token',
      tenantId: 'tenant-test',
      env: {},
      envFile: null,
    });
    const disabledLoader = createPromotedPromptLoader({
      baseUrl: agentsMock.baseUrl,
      env: { MDN_EVOLVE_PROMOTED_PROMPTS_ENABLED: 'off' },
      envFile: null,
    });
    const drivers = [loader, disabledLoader].map((promptLoader) => createDeepSeekAgentDriver({
      promptLoader,
      onPromptResolved: (p) => observed.push(p),
      logger: (p) => logged.push(p),
    }));

    const submissions = [];
    const tools = new Map([
      ['submit_workflow_proposal', {
        description: 'submit',
        invoke: async (args) => {
          submissions.push(args);
          return { completed: true };
        },
      }],
    ]);

    for (const [index, driver] of drivers.entries()) {
      assert.equal(driver.provider, 'deepseek');
      assert.equal(driver.model, 'deepseek-flash');
      for (const fixture of fixtures) {
        const prompt = [
          'Use only the assigned Scenario and listed Ontology tools.',
          JSON.stringify({ scenarioId: 'synthetic-scenario', object: { type: fixture.type, id: 'synthetic-object' }, goal: fixture.goal }),
        ].join('\n');
        const promoted = index === 0 && fixture.promoted;
        const expectedDigest = promoted ? fixture.promotedDigest : fixture.inlineDigest;
        const previousReads = agentsMock.requests.length;
        const previousCompletions = capturedLlmBodies.length;
        await driver.run(prompt, tools, AbortSignal.timeout(5000));

        assert.equal(agentsMock.requests.length - previousReads, promoted ? 2 : 0, fixture.workflow);
        assert.equal(capturedLlmBodies.length, previousCompletions + 1, fixture.workflow);
        const request = capturedLlmBodies.at(-1);
        assert.equal(request.model, 'deepseek-flash');
        const [systemMessage, userMessage] = request.messages;
        const effectivePromptSha256 = sha256(systemMessage.content);
        assert.equal(systemMessage.role, 'system');
        assert.equal(effectivePromptSha256, expectedDigest, fixture.workflow);
        assert.deepEqual(userMessage, { role: 'user', content: prompt });

        const provenance = driver.lastPromptProvenance;
        const fallbackReason = fixture.key === 'unmapped' ? 'workflow_not_mapped' : 'disabled_by_env';
        assert.equal(provenance.workflowKey, fixture.key);
        assert.equal(provenance.source, promoted ? 'mdn_agents_promoted' : 'inline_fallback');
        assert.equal(provenance.fallbackReason, promoted ? null : fallbackReason);
        assert.equal(provenance.model, request.model);
        if (promoted) {
          assert.equal(provenance.releaseId, fixture.releaseId);
          assert.equal(provenance.promptSha256, sha256(fixture.promoted));
          assert.equal(provenance.candidateDigest, digest);
          assert.equal(provenance.composedPromptSha256, effectivePromptSha256);
          assert.equal(request.messages[0].content.includes('仅输出最终 JSON'), false);
        }
        assert.deepEqual(scanSensitiveLeakage(provenance), []);
        assert.doesNotMatch(JSON.stringify(provenance), /synthetic-agents-token|synthetic-deepseek-key/);
        t.diagnostic(JSON.stringify({
          workflow: fixture.workflow,
          provider: driver.provider,
          model: request.model,
          source: provenance.source,
          fallbackReason: provenance.fallbackReason,
          effectivePromptSha256,
        }));
      }
      assert.equal(driver.getPromptProvenanceHistory().length, fixtures.length);
    }
    assert.deepEqual(logged, observed);
    assert.equal(observed.length, fixtures.length * drivers.length);
    assert.deepEqual(submissions, Array.from({ length: observed.length }, () => ({})));

    // Verify caller AbortSignal aborts before LLM call
    const abortedCtrl = new AbortController();
    abortedCtrl.abort(new Error('task-cancelled'));
    await assert.rejects(
      () => drivers[0].run('GetCommunicationIntakeContext', tools, abortedCtrl.signal),
      /task-cancelled/,
    );
    assert.equal(capturedLlmBodies.length, observed.length);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await agentsMock.close();
    await new Promise((r) => llmServer.close(r));
  }
});

// ---------------------------------------------------------------------------
// 7. P0-1, P1-1, P2-1 Regression Tests (Bounded I/O, Workflow Routing, Env File)
// ---------------------------------------------------------------------------

test('P0-1: fetchJson cancels !res.ok bodies and rejects oversized Content-Length, oversized chunked streams, and oversized system_prompt', async () => {
  // 1. !res.ok cancels response body
  let errorBodyCancelled = 0;
  const errLoader = createPromotedPromptLoader({
    baseUrl: 'http://127.0.0.1:8787',
    token: 'synthetic-token',
    envFile: null,
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      headers: new Headers(),
      body: {
        async cancel() {
          errorBodyCancelled += 1;
        },
      },
    }),
  });
  const errRes = await errLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  assert.equal(errRes.provenance.source, 'inline_fallback');
  assert.equal(errRes.provenance.fallbackReason, 'http_503');
  assert.equal(errorBodyCancelled, 1, '!res.ok response body must be cancelled');

  // 2. Oversized Content-Length cancels body immediately without reading
  let oversizedBodyCancelled = 0;
  let readerCalled = 0;
  const clLoader = createPromotedPromptLoader({
    baseUrl: 'http://127.0.0.1:8787',
    token: 'synthetic-token',
    envFile: null,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(PROMOTED_PROMPT_MAX_RESPONSE_BYTES + 1) }),
      body: {
        async cancel() {
          oversizedBodyCancelled += 1;
        },
        getReader() {
          readerCalled += 1;
          throw new Error('should not read oversized Content-Length body');
        },
      },
    }),
  });
  const clRes = await clLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  assert.equal(clRes.provenance.source, 'inline_fallback');
  assert.equal(clRes.provenance.fallbackReason, 'response_too_large');
  assert.equal(oversizedBodyCancelled, 1);
  assert.equal(readerCalled, 0);

  // 3. Oversized streamed chunked response (NO Content-Length header) aborts & falls back cleanly
  const chunkServer = await startMockAgentsServer(async (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const chunk = Buffer.alloc(64 * 1024, 0x61); // 64 KiB
    const chunksNeeded = Math.ceil((PROMOTED_PROMPT_MAX_RESPONSE_BYTES + 128 * 1024) / chunk.length);
    for (let i = 0; i < chunksNeeded; i += 1) {
      if (res.destroyed || res.writableEnded) break;
      res.write(chunk);
    }
    res.end();
  });
  try {
    const chunkLoader = createPromotedPromptLoader({
      baseUrl: chunkServer.baseUrl,
      token: 'synthetic-token',
      envFile: null,
    });
    const chunkRes = await chunkLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(chunkRes.provenance.source, 'inline_fallback');
    assert.equal(chunkRes.provenance.fallbackReason, 'response_too_large');
  } finally {
    await chunkServer.close();
  }

  // 4. Minimal mock Response without res.body still enforces byte limit via res.text()
  const textOnlyLoader = createPromotedPromptLoader({
    baseUrl: 'http://127.0.0.1:8787',
    token: 'synthetic-token',
    envFile: null,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => 'x'.repeat(PROMOTED_PROMPT_MAX_RESPONSE_BYTES + 10),
    }),
  });
  const textOnlyRes = await textOnlyLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  assert.equal(textOnlyRes.provenance.source, 'inline_fallback');
  assert.equal(textOnlyRes.provenance.fallbackReason, 'response_too_large');

  // 5. Oversized system_prompt (> 64,000 chars) rejected in both adaptPromotedPromptForFoundryTools and loader
  const hugePrompt = '规则说明：请遵守企业 CRM 规范。'.repeat(Math.ceil((PROMOTED_PROMPT_MAX_RAW_LEN + 500) / 16));
  assert.ok(hugePrompt.length > PROMOTED_PROMPT_MAX_RAW_LEN);
  assert.throws(
    () => adaptPromotedPromptForFoundryTools('consultation', hugePrompt),
    /exceeds maximum length/,
  );

  const hugeMock = await startMockAgentsServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/releases')) {
      res.end(JSON.stringify([{ id: 'r-huge', agent_version_id: 'v-huge', status: 'promoted', environment: 'production' }]));
      return;
    }
    res.end(JSON.stringify([{ id: 'v-huge', version: 9, system_prompt: hugePrompt }]));
  });
  try {
    const hugeLoader = createPromotedPromptLoader({
      baseUrl: hugeMock.baseUrl,
      token: 'synthetic-token',
      envFile: null,
    });
    const hugeRes = await hugeLoader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(hugeRes.provenance.source, 'inline_fallback');
    assert.equal(hugeRes.provenance.fallbackReason, 'promoted_prompt_too_large');
    assert.equal(hugeLoader.getCacheStats().entries, 0, 'rejected huge prompt must never be cached');
  } finally {
    await hugeMock.close();
  }
});

test('P0-1: mid-body stall timeout after 200 OK headers reports fallbackReason=timeout (not invalid_*_json)', async () => {
  const stallTimers = [];
  const stallServer = await startMockAgentsServer(async (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('[{"id":"partial-json"');
    res.flushHeaders?.();
    const timer = setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) res.end('}]');
    }, 500);
    stallTimers.push(timer);
  });
  try {
    const loader = createPromotedPromptLoader({
      baseUrl: stallServer.baseUrl,
      token: 'synthetic-token',
      envFile: null,
      timeoutMs: 60,
    });
    const res = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(res.provenance.source, 'inline_fallback');
    assert.equal(res.provenance.fallbackReason, 'timeout');
  } finally {
    for (const t of stallTimers) clearTimeout(t);
    await stallServer.close();
  }
});

test('P1-1: unmapped workflows (including ExternalDistributionProposalWorkflow) never trigger :8787 consultation prompt injection', async () => {
  let httpCalls = 0;
  const loader = createPromotedPromptLoader({
    baseUrl: 'http://127.0.0.1:8787',
    token: 'synthetic-token',
    envFile: null,
    fetchImpl: async () => {
      httpCalls += 1;
      throw new Error('must not call :8787 for unmapped workflows');
    },
  });

  const externalDistPrompt = [
    'Use only the assigned Scenario and listed Ontology tools.',
    JSON.stringify({
      scenarioId: 'sc-ext-dist',
      object: { type: 'GrowthHypothesis', id: 'gh-1' },
      goal: 'Call ListWebPages, ListBuyerIntentClusters, ListDistributionAssets, ProposeExternalDistribution and ValidateExternalDistributionProposal.',
    }),
  ].join('\n');

  const syncExt = resolveSystemPromptForWorkflow(externalDistPrompt);
  assert.equal(syncExt.workflowKey, 'unmapped');

  const effExt = await resolveEffectiveSystemPromptForWorkflow(externalDistPrompt, { promptLoader: loader });
  assert.equal(effExt.workflowKey, 'unmapped');
  assert.equal(effExt.provenance.source, 'inline_fallback');
  assert.equal(effExt.provenance.fallbackReason, 'workflow_not_mapped');
  assert.equal(httpCalls, 0);

  for (const arbitrary of ['', 'Perform generic read-only check on Project status', 'UnknownWorkflowAction']) {
    const syncUnk = resolveSystemPromptForWorkflow(arbitrary);
    assert.equal(syncUnk.workflowKey, 'unmapped');
    const effUnk = await resolveEffectiveSystemPromptForWorkflow(arbitrary, { promptLoader: loader });
    assert.equal(effUnk.workflowKey, 'unmapped');
    assert.equal(effUnk.provenance.fallbackReason, 'workflow_not_mapped');
  }
  assert.equal(httpCalls, 0);

  // Explicit consultation markers still route to 'consultation'
  for (const marker of ['GetCommunicationIntakeContext', 'ProposeCommunicationIntakeConsultation', 'CommunicationIntake']) {
    assert.equal(resolveSystemPromptForWorkflow(`Workflow using ${marker}`).workflowKey, 'consultation');
  }
});

test('P2-1: resolvePromotedPromptConfig honors MDN_COMPANY_ENV_FILE and fileEnv.MDN_AGENTS_EVOLVE_URL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mdn-env-file-test-'));
  try {
    const customEnvPath = join(dir, 'custom.env');
    await writeFile(
      customEnvPath,
      [
        'MDN_AGENTS_EVOLVE_URL=http://localhost:8787',
        'FOUNDRY_AGENTS_API_TOKEN=custom-file-read-tok',
        'FOUNDRY_AGENTS_TENANT_ID=custom-tenant-42',
      ].join('\n') + '\n',
      'utf8',
    );
    const cfg = resolvePromotedPromptConfig('consultation', {
      env: { MDN_COMPANY_ENV_FILE: customEnvPath },
    });
    assert.equal(cfg.rawBaseUrl, 'http://localhost:8787');
    assert.equal(cfg.token, 'custom-file-read-tok');
    assert.equal(cfg.tenantId, 'custom-tenant-42');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Single-file Foundry installation portability (file copy + data: URI) & zero PII/secrets
// ---------------------------------------------------------------------------

test('implementation.mjs remains 100% self-contained when copied standalone or loaded via data:text/javascript;base64 URI', async () => {
  const isolatedDir = await mkdtemp(join(tmpdir(), 'mdn-impl-standalone-'));
  try {
    const implSrcPath = join(MDN_FOUNDRY_DIR, 'implementation.mjs');
    const copiedPath = join(isolatedDir, 'implementation.mjs');
    await copyFile(implSrcPath, copiedPath);
    const mod = await import(`${pathToFileURL(copiedPath).href}?t=${Date.now()}`);
    assert.equal(typeof mod.register, 'function');
    assert.equal(typeof mod.createDeepSeekAgentDriver, 'function');
    assert.equal(typeof mod.createPromotedPromptLoader, 'function');
    assert.equal(typeof mod.adaptPromotedPromptForFoundryTools, 'function');
    const reg = mod.register();
    assert.equal(typeof reg.driver, 'function');

    // Mirror Foundry engine packages/runtime/installation.js data:-URI dynamic import contract
    const bytes = await readFile(implSrcPath);
    const dataMod = await import(`data:text/javascript;base64,${bytes.toString('base64')}`);
    const dataReg = dataMod.register();
    assert.equal(typeof dataReg.driver, 'function');
    assert.ok(dataReg.handlers.size > 0);
  } finally {
    await rm(isolatedDir, { recursive: true, force: true });
  }
});

test('Promoted prompt loader module, E2E verifier, prompt/envelope constants, and tests contain ZERO PII or secret patterns', () => {
  const findings = scanFilesForLeakage([
    join(MDN_FOUNDRY_DIR, 'evolve', 'promoted-prompt-loader.mjs'),
    join(MDN_FOUNDRY_DIR, 'evolve', 'verify-promoted-prompt-e2e.mjs'),
    fileURLToPath(import.meta.url),
  ]);
  assert.deepEqual(findings, [], `Unexpected PII/secret patterns found in files: ${JSON.stringify(findings)}`);

  const adaptedConsultation = adaptPromotedPromptForFoundryTools('consultation', SAMPLE_PROMOTED_CONSULTATION_PROMPT);
  const adaptedOutreach = adaptPromotedPromptForFoundryTools('outreach', SAMPLE_PROMOTED_OUTREACH_PROMPT);
  const promptConstantFindings = scanSensitiveLeakage({
    inlineConsultation: AIP_CONSULTATION_SYSTEM_PROMPT,
    inlineOutreach: AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT,
    adaptedConsultation: adaptedConsultation.systemPrompt,
    adaptedOutreach: adaptedOutreach.systemPrompt,
  });
  assert.deepEqual(
    promptConstantFindings,
    [],
    `Unexpected PII/secret patterns found in prompt/envelope constants: ${JSON.stringify(promptConstantFindings)}`,
  );
});
