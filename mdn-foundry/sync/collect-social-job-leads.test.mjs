import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import {
  collectSocialJobLeads,
  createLoopbackGatewayClient,
  desensitizeLeadText,
  executeOntologyActionsForLead,
  maskEmailForSanitizedReport,
  parseCliArgs,
  planOntologyActionsForLead,
  renderMarkdownReport,
  validateOntologyActionPayload,
} from './collect-social-job-leads.mjs';
import { register as registerMdnImplementation } from '../implementation.mjs';
import {
  classifyBossThread,
  collectBossLeads,
  parseBossConversationTitle,
  parseBossTimestamp,
} from './social-job-leads-boss.mjs';
import {
  DEFAULT_XHS_QUERIES,
  MAX_IMAGES_PER_NOTE_HARD_CAP,
  MAX_NOTES_PER_QUERY_DEFAULT,
  VISION_EXTRACTION_SYSTEM_PROMPT,
  buildVisionChatRequest,
  collectXhsLeads,
  computePoliteDelayMs,
  detectXhsFailClosed,
  extractContactsFromText,
  extractNoteImageUrls,
  extractXhsLeadWithVision,
  inferStartupAndFilterSignals,
  readProxyApiKeyFromYaml,
  resolveDefaultXhsQueries,
  resolveVisionConfig,
} from './social-job-leads-xhs.mjs';

const REQUIRED_TOP_LEVEL_LEAD_FIELDS = [
  'sourceTimestamp',
  'sourceChannel',
  'sourceUrl',
  'companyName',
  'contactName',
  'contactTitle',
  'contactEmail',
  'contactWechat',
  'positionTitle',
  'leadType',
  'intentSignal',
  'location',
  'salaryOrBudget',
  'summary',
];

test('gemini-4-neon-xhigh Vision config, YAML key resolution, multimodal base64 payload & JSON email de-obfuscation', async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'mdn-vlm-cfg-'));
  try {
    const yamlPath = join(tmpDir, 'config.yaml');
    await writeFile(
      yamlPath,
      [
        'host: "127.0.0.1"',
        'port: 8317',
        'api-keys:',
        '  # local key',
        '  - "sk-local-proxy-test-key-9999"',
      ].join('\n'),
      'utf8',
    );
    assert.equal(readProxyApiKeyFromYaml(yamlPath), 'sk-local-proxy-test-key-9999');

    const cfg = resolveVisionConfig({
      visionBaseUrl: 'http://127.0.0.1:8317/v1/',
      visionModel: 'gemini-4-neon-xhigh',
      proxyConfigPath: yamlPath,
    });
    assert.equal(cfg.chatCompletionsUrl, 'http://127.0.0.1:8317/v1/chat/completions');
    assert.equal(cfg.model, 'gemini-4-neon-xhigh');
    assert.equal(cfg.hasApiKey, true);

    // Multimodal request caps images at MAX_IMAGES_PER_NOTE_HARD_CAP (4)
    const req = buildVisionChatRequest({
      model: 'gemini-4-neon-xhigh',
      query: 'AI Agent 招聘',
      note: {
        noteId: 'note-vlm-1',
        noteUrl: 'https://www.xiaohongshu.com/explore/note-vlm-1',
        publishedAt: '2026-12-08T08:00:00.000Z',
        title: '上海急招 AI Agent 架构师',
        desc: '岗位要求与投递邮箱见配图',
        author: '星途AI招聘',
        tags: ['AI招聘', 'Agent'],
      },
      topComments: [{ nickname: '星途AI招聘', content: '欢迎直接发简历' }],
      imageDataUrls: [
        'data:image/jpeg;base64,AAA=',
        'data:image/jpeg;base64,BBB=',
        'data:image/jpeg;base64,CCC=',
        'data:image/jpeg;base64,DDD=',
        'data:image/jpeg;base64,EEE=', // 5th must be dropped!
      ],
    });
    assert.equal(req.model, 'gemini-4-neon-xhigh');
    assert.equal(req.response_format.type, 'json_object');
    const imgParts = req.messages[1].content.filter((p) => p.type === 'image_url');
    assert.equal(imgParts.length, MAX_IMAGES_PER_NOTE_HARD_CAP);
    assert.equal(imgParts[0].image_url.url, 'data:image/jpeg;base64,AAA=');

    // Call extractXhsLeadWithVision against mock local proxy returning markdown-fenced JSON with obfuscated email
    let capturedAuth = null;
    let capturedBody = null;
    const extracted = await extractXhsLeadWithVision({
      note: {
        noteId: 'note-vlm-1',
        publishedAt: '2026-12-08T08:00:00.000Z',
        title: '上海急招 AI Agent 架构师',
        desc: '详见海报图片',
        author: '星途AI招聘',
      },
      topComments: [],
      imageDataUrls: ['data:image/jpeg;base64,ZmFrZQ=='],
      query: 'AI Agent 招聘',
      visionConfig: cfg,
      fetchImpl: async (url, init) => {
        assert.equal(url, 'http://127.0.0.1:8317/v1/chat/completions');
        capturedAuth = init.headers.authorization;
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '```json\n' +
                      JSON.stringify({
                        isRelevant: true,
                        leadType: 'personal_ai_role',
                        sourceTimestamp: '2026-12-08T08:00:00.000Z',
                        companyName: '星途智能科技',
                        contactName: '林女士',
                        contactTitle: '技术招聘负责人',
                        contactEmail: 'talent[at]xingtu-ai.com',
                        contactWechat: 'XingTuAI2026',
                        positionTitle: 'AI Agent 架构师',
                        location: '上海·张江',
                        salaryOrBudget: '45-70K·15薪',
                        summary: '星途智能科技招聘上海 AI Agent 架构师，海报含投递邮箱。',
                        confidence: 0.94,
                      }) +
                      '\n```',
                  },
                },
              ],
            }),
        };
      },
    });

    assert.equal(capturedAuth, 'Bearer sk-local-proxy-test-key-9999');
    assert.equal(capturedBody.model, 'gemini-4-neon-xhigh');
    assert.equal(extracted.isRelevant, true);
    assert.equal(extracted.leadType, 'personal_ai_role');
    assert.equal(extracted.companyName, '星途智能科技');
    assert.equal(extracted.contactName, '林女士');
    assert.equal(extracted.contactTitle, '技术招聘负责人');
    assert.equal(extracted.contactEmail, 'talent@xingtu-ai.com');
    assert.equal(extracted.contactWechat, 'XingTuAI2026');
    assert.equal(extracted.positionTitle, 'AI Agent 架构师');
    assert.equal(extracted.location, '上海·张江');
    assert.equal(extracted.salaryOrBudget, '45-70K·15薪');
    assert.equal(extracted.confidence, 0.94);

    // Extra email de-obfuscation checks
    const c = extractContactsFromText('hr#neuralforge.ai / jobs (at) agentlabs [dot] io / ceo @ enterprise-ai . cn');
    assert.deepEqual(c.emails, ['hr@neuralforge.ai', 'jobs@agentlabs.io', 'ceo@enterprise-ai.cn']);
    assert.equal(extractNoteImageUrls({ image_list: Array.from({ length: 7 }, (_, i) => ({ url_default: `https://x/${i}.jpg` })) }).length, 4);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('Boss Zhipin timestamp parser & strict 14-day recency window reject 2026-03 and 2026-11-08 stale threads while keeping fresh Dec threads', async () => {
  const refDate = new Date('2026-12-09T06:00:00.000Z'); // 2026-12-09 14:00 CST

  // 1. Timestamp parsing accuracy
  assert.equal(parseBossTimestamp('12月02日', '2026-12-08T05:24:01.164Z', refDate).slice(0, 10), '2026-12-02');
  assert.equal(parseBossTimestamp('03月19日', '2026-03-23T07:53:59.605Z', refDate).slice(0, 10), '2026-03-19');
  assert.equal(parseBossTimestamp('10-22 18:46', '2026-11-08T06:03:07.868Z', refDate).slice(0, 10), '2026-10-22');
  assert.equal(parseBossTimestamp('昨天 12:08', '2026-12-07T03:56:45.878Z', refDate).slice(0, 10), '2026-12-06');
  // Year boundary rollover: "12月28日" observed on 2026-01-05 must resolve to 2025-12-28!
  assert.equal(parseBossTimestamp('12月28日', '2026-01-05T04:00:00.000Z', new Date('2026-01-05T04:00:00.000Z')).slice(0, 10), '2025-12-28');

  // 2. Boss classification & UI guards
  assert.equal(
    classifyBossThread({
      messages: [
        { direction: 'incoming', text: '你这边的收费大概是怎样的' },
        { direction: 'outgoing', text: '不好意思刚才没接到' },
      ],
    }).classification,
    'warm_pricing_or_b2b',
  );
  assert.equal(
    classifyBossThread({
      messages: [
        { direction: 'incoming', text: '您是否接受此工作地点? 新江湾城 暂不考虑可以接受' },
        { direction: 'incoming', text: '有兴趣聊聊岗位吗？' },
      ],
    }).classification,
    'warm_engaged',
  );
  assert.equal(parseBossConversationTitle('杨晨上海有色网招聘者').companyHint, '上海有色网');
  assert.equal(parseBossConversationTitle('CHENXUN上海卓陟网络科技CEO').recruiterName, 'CHENXUN');

  // 3. Full local directory test: chat-snapshot-latest.json + chat-threads.ndjson + ledger.json + gate-decisions.jsonl
  const dir = await mkdtemp(join(tmpdir(), 'mdn-boss-v2-'));
  try {
    const objDir = join(dir, 'gate-decisions.jsonl.objects');
    await mkdir(objDir, { recursive: true });

    // chat-snapshot-latest.json with fresh Dec 2 + Dec 1 + rejected Nov 29 + stale Nov 17
    await writeFile(
      join(dir, 'chat-snapshot-latest.json'),
      JSON.stringify({
        generatedAt: '2026-12-08T05:24:01.164Z',
        buckets: {
          replied: [
            {
              title: '阮琴艾沃格林咨询合伙人',
              timeText: '11月29日',
              observedAt: '2026-11-29T04:00:00.000Z',
              status: 'replied',
              preview: '11月29日 阮琴艾沃格林咨询合伙人 感谢您的投递，但是很抱歉我们正在寻找其他背景的候选人。祝您在BOSS直聘找到完美的工作机会！',
            },
            {
              title: '傅女士上海圆盛HRBP',
              timeText: '11月17日',
              observedAt: '2026-11-17T04:00:00.000Z',
              status: 'replied',
              preview: '11月17日 傅女士上海圆盛HRBP 收到您的简历，我们会认真查看',
            },
          ],
          no_reply: [
            {
              title: '韦女士零氪云人事总监',
              timeText: '12月02日',
              observedAt: '2026-12-02T04:00:00.000Z',
              status: 'no_reply',
              preview: '12月02日 韦女士零氪云人事总监 您的附件简历 Sonic-企业... 已发送给Boss点击查看附件',
            },
            {
              title: '李女士VeevaHR',
              timeText: '12月01日',
              observedAt: '2026-12-01T04:00:00.000Z',
              status: 'no_reply',
              preview: '12月01日 李女士VeevaHR 对方已同意，您的附件简历已发送给对方',
            },
          ],
          rejected: [
            {
              title: '袁先生拉拓科技招聘主管',
              timeText: '11月26日',
              observedAt: '2026-11-26T04:00:00.000Z',
              status: 'rejected',
              preview: '11月26日 袁先生拉拓科技招聘主管 [已读] 哦 那可能不太合适',
            },
          ],
        },
      }),
      'utf8',
    );

    // chat-threads.ndjson: 1 stale Nov 8 thread + 1 fresh Dec 7 thread
    await writeFile(
      join(dir, 'chat-threads.ndjson'),
      [
        JSON.stringify({
          conversation_key: '王明珠观缪AD',
          conversation_title: '王明珠观缪AD',
          message_key: 'old1',
          index: 0,
          direction: 'incoming',
          text: '10-22 18:46 你这边的收费大概是怎样的',
          captured_at: '2026-11-08T06:03:07.868Z',
        }),
        JSON.stringify({
          conversation_key: '冯珍艳安慧兴人事',
          conversation_title: '冯珍艳安慧兴人事',
          message_key: 'fresh1',
          index: 0,
          direction: 'incoming',
          text: '12-05 19:19 您好，我们是AI初创公司，正在组建核心技术团队，麻烦发一下简历',
          captured_at: '2026-12-07T03:56:45.878Z',
        }),
      ].join('\n'),
      'utf8',
    );

    // ledger.json: stale March 2026 conversations (MUST BE EXCLUDED!) + restricted siteHealth + job lookup
    await writeFile(
      join(dir, 'ledger.json'),
      JSON.stringify({
        updatedAt: '2026-12-08T19:04:01.102Z',
        siteHealth: {
          status: 'restricted',
          reason: '访问受限',
          restrictedAt: '2026-12-08T19:04:01.102Z',
          updatedAt: '2026-12-08T19:04:01.102Z',
        },
        jobs: {
          j1: {
            company: '零氪云',
            title: 'FDE前沿部署工程师-上海',
            location: '上海·虹桥',
            salary: '35-60K',
            url: 'https://www.zhipin.com/job_detail/demo1.html',
            updatedAt: '2026-12-02T01:00:00Z',
          },
        },
        conversations: {
          '.user-list-content li:2': {
            title: '徐怡菲上海耀素创始人助理',
            timeText: '03月19日',
            preview: '03月19日 徐怡菲上海耀素创始人助理 谢谢！可以麻烦把过往项目经历一并发到邮箱吗？',
            updatedAt: '2026-03-23T07:53:59.605Z',
          },
          '.user-list-content li:3': {
            title: '陈先生潜链科技CEO',
            timeText: '03月18日',
            preview: '03月18日 陈先生潜链科技CEO [送达] 不只是agent 经验 已经在开发 Harness Engineering',
            updatedAt: '2026-03-23T07:53:59.605Z',
          },
        },
      }),
      'utf8',
    );

    // gate-decisions.jsonl: 1 fresh Dec 8 + 1 stale Nov 1
    await writeFile(
      join(objDir, 'snap-fresh.json'),
      JSON.stringify({
        url: 'https://www.zhipin.com/job_detail/fresh.html',
        input: { title: 'AI Agent 架构师', company: '未来智能', location: '上海', salaryText: '40-65K', recruiterTitle: 'CTO' },
      }),
      'utf8',
    );
    await writeFile(
      join(dir, 'gate-decisions.jsonl'),
      [
        JSON.stringify({ decidedAt: '2026-12-08T10:00:00Z', allow: true, snapshotRef: 'snap-fresh', identityKey: '未来智能::aiagent架构师' }),
        JSON.stringify({ decidedAt: '2026-11-01T10:00:00Z', allow: true, snapshotRef: 'snap-fresh', identityKey: '旧公司::ai' }),
      ].join('\n'),
      'utf8',
    );

    const res = await collectBossLeads({ bossDataDir: dir, windowDays: 14, referenceDate: refDate });
    assert.equal(res.readOnly, true);
    assert.equal(res.windowDays, 14);
    assert.equal(res.warmLeads.length, 3); // 冯珍艳(Dec 5), 韦女士(Dec 2), 李女士(Dec 1)
    assert.ok(res.warmLeads.some((l) => l.companyName === '零氪云' && l.positionTitle === 'FDE前沿部署工程师-上海'));
    assert.ok(res.warmLeads.some((l) => l.companyName === 'Veeva'));
    assert.ok(res.warmLeads.some((l) => l.companyName === '安慧兴'));
    // Stale 2026-03, 2026-11-08, 2026-11-17 MUST be excluded!
    assert.ok(!res.warmLeads.some((l) => l.conversationTitle.includes('王明珠')));
    assert.ok(!res.warmLeads.some((l) => l.conversationTitle.includes('徐怡菲')));
    assert.ok(!res.warmLeads.some((l) => l.conversationTitle.includes('陈先生潜链科技')));
    assert.ok(!res.warmLeads.some((l) => l.conversationTitle.includes('傅女士')));
    assert.equal(res.counts.excludedStaleWarm, 4); // 王明珠, 傅女士, 徐怡菲, 陈先生
    assert.equal(res.icpCompanies.length, 1); // 未来智能 (old Nov 1 decision excluded!)
    assert.equal(res.icpMeta.staleDecisionsExcluded, 1);
    assert.ok(res.bossDataFreshnessAt >= '2026-12-08T19:04:01.102Z');
    assert.match(res.bossPausedWarning, /访问受限/);

    // Verify every Boss lead has all 14 required structured top-level fields
    for (const lead of [...res.warmLeads, ...res.icpCompanies]) {
      for (const field of REQUIRED_TOP_LEVEL_LEAD_FIELDS) {
        assert.ok(field in lead, `Boss lead missing required field: ${field}`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('XHS collector: recency gate, Vision extraction, fail-closed CAPTCHA/429 stop & 2-5s polite pacing', async () => {
  const refDate = new Date('2026-12-09T06:00:00.000Z');
  const sleeps = [];

  const res = await collectXhsLeads({
    queries: ['AI Agent 招聘'],
    maxNotesPerQuery: 4,
    windowDays: 14,
    referenceDate: refDate,
    sleepFn: async (ms) => sleeps.push(ms),
    randomFn: () => 0.5,
    imageLoader: async (urls) => ({ dataUrls: urls.map(() => 'data:image/jpeg;base64,ZmFrZQ=='), warnings: [] }),
    runXhsCli: async (args) => {
      if (args[0] === 'search') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              { id: 'note-stale', note_card: { display_title: '半年前AI招聘' } },
              { id: 'note-fresh-b2b', xsec_token: 't1', note_card: { display_title: '寻找企业AI Agent外包合作团队' } },
              { id: 'note-irrelevant', xsec_token: 't2', note_card: { display_title: 'AI行业趋势讨论' } },
            ],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'note-stale') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [{ id: 'note-stale', note_card: { title: '半年前AI招聘', desc: '招人', time: Date.parse('2026-10-01T00:00:00Z'), image_list: [] } }],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'note-fresh-b2b') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              {
                id: 'note-fresh-b2b',
                note_card: {
                  title: '寻找企业AI Agent外包合作团队',
                  desc: '有明确项目预算，详细需求与联系邮箱见配图',
                  time: Date.parse('2026-12-07T10:00:00Z'),
                  user: { nickname: '云帆科技VP' },
                  interact_info: { comment_count: '0' },
                  image_list: [{ info_list: [{ image_scene: 'WB_DFT', url: 'https://img.example.invalid/b2b.jpg' }] }],
                },
              },
            ],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'note-irrelevant') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [{ id: 'note-irrelevant', note_card: { title: 'AI行业趋势讨论', desc: '随便聊聊', time: Date.parse('2026-12-08T10:00:00Z'), image_list: [] } }],
          },
        };
      }
      return { ok: true, exitCode: 0, data: {} };
    },
    visionExtractor: async ({ note }) => {
      if (note.noteId === 'note-irrelevant') {
        return {
          isRelevant: false,
          leadType: 'irrelevant',
          sourceTimestamp: note.publishedAt,
          companyName: null,
          contactName: null,
          contactTitle: null,
          contactEmail: null,
          contactWechat: null,
          positionTitle: null,
          location: null,
          salaryOrBudget: null,
          summary: '非招聘非商业合作讨论帖',
          confidence: 0.9,
        };
      }
      return {
        isRelevant: true,
        leadType: 'company_b2b',
        sourceTimestamp: note.publishedAt,
        companyName: '云帆智能科技',
        contactName: '周总',
        contactTitle: 'VP',
        contactEmail: 'biz@yunfan-ai.com',
        contactWechat: 'YunFanVP88',
        positionTitle: '企业级 AI Agent 工作流外包开发',
        location: '上海',
        salaryOrBudget: '30-50万项目预算',
        summary: '云帆智能科技寻企业级 AI Agent 合作交付团队，配图提供商务邮箱。',
        confidence: 0.93,
      };
    },
  });

  assert.equal(res.failClosed, false);
  assert.equal(res.counts.excludedStaleCount, 1); // note-stale excluded before Vision!
  assert.equal(res.counts.visionCalls, 2);
  assert.equal(res.counts.visionEmailHits, 1);
  assert.equal(res.leads.length, 1);
  assert.equal(res.leads[0].contactEmail, 'biz@yunfan-ai.com');
  assert.equal(res.leads[0].emailFromVisionImage, true);
  assert.ok(sleeps.every((ms) => ms >= 2000 && ms <= 5000));
  for (const field of REQUIRED_TOP_LEVEL_LEAD_FIELDS) {
    assert.ok(field in res.leads[0], `XHS lead missing required field: ${field}`);
  }

  // Fail-closed immediately on verification_required
  const calls = [];
  const fc = await collectXhsLeads({
    queries: ['AI Agent 招聘', 'AI 外包 合作'],
    skipVision: true,
    sleepFn: async () => {},
    runXhsCli: async (args) => {
      calls.push(args);
      if (args[0] === 'search') return { ok: true, exitCode: 0, data: { items: [{ id: 'a', note_card: { display_title: 'AI招聘' } }, { id: 'b', note_card: { display_title: 'AI架构' } }] } };
      return { ok: false, exitCode: 1, errorCode: 'verification_required', errorMessage: 'CAPTCHA required (461)' };
    },
  });
  assert.equal(fc.failClosed, true);
  assert.equal(calls.length, 2); // Stopped immediately after first failed read!
  assert.equal(computePoliteDelayMs(() => 0), 2000);
  assert.equal(computePoliteDelayMs(() => 0.999999), 5000);
  assert.equal(detectXhsFailClosed({ ok: false, stderr: 'HTTP 429 Too Many Requests' }).failClosed, true);
});

test('Native MDNCompany Ontology (:4780) schema validation, dedupe, LinkCrmRelationships guard & Scenario Tier-2 apply (ZERO auto-send)', async () => {
  // 1. Direct Ontology schema & runtime invariant validation checks
  assert.ok(
    validateOntologyActionPayload('LinkCrmRelationships', { person: { type: 'Person', id: 'person-1' } }).some((e) =>
      /NEVER pass person without organizations/.test(e),
    ),
  );
  assert.deepEqual(
    validateOntologyActionPayload('LinkCrmRelationships', {
      opportunity: { type: 'Opportunity', id: 'opp-1' },
      primaryContact: { type: 'Person', id: 'person-1' },
      organization: { type: 'Organization', id: 'org-1' },
    }),
    [],
  );
  assert.ok(
    validateOntologyActionPayload('RegisterOrganization', { id: 'org-acc_bad', name: 'Bad', orgRole: 'prospect' }).some((e) =>
      /reserved CRM prefix/.test(e),
    ),
  );

  const outDir = await mkdtemp(join(tmpdir(), 'mdn-ont-apply-'));
  try {
    const outJson = join(outDir, 'leads.json');
    const outMd = join(outDir, 'leads.md');

    const executedCalls = [];
    const mockFetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/health')) return { status: 200, text: async () => '{"status":"ok"}' };
      if (u.endsWith('/ontology/query')) {
        const q = JSON.parse(init.body).query;
        if (q.type === 'Organization') {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [{ ref: { type: 'Organization', id: 'org-existing-yunfan' }, properties: { id: 'org-existing-yunfan', name: '云帆智能科技' } }],
              }),
          };
        }
        if (q.type === 'Person') {
          // Generic honorific at an UNRELATED org MUST NOT falsely match a lead at a different org!
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [
                  { ref: { type: 'Person', id: 'person-other-org' }, properties: { id: 'person-other-org', name: '冯珍艳', organizationId: 'org-unrelated' } },
                ],
              }),
          };
        }
        return { status: 200, text: async () => '{"items":[]}' };
      }
      if (u.endsWith('/ontology/scenarios')) {
        const body = JSON.parse(init.body);
        executedCalls.push({ endpoint: '/ontology/scenarios', body });
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-test-1', revision: 1 }) };
      }
      if (u.includes('/ontology/scenarios/scen-test-1')) {
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-test-1', revision: 2 }) };
      }
      if (u.endsWith('/ontology/actions')) {
        const body = JSON.parse(init.body);
        executedCalls.push({ endpoint: '/ontology/actions', action: body.action, scenarioId: body.scenarioId ?? null, input: body.input });
        return { status: 200, text: async () => JSON.stringify({ ok: true, id: body.input?.id || 'ok' }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const sampleBossLead = {
      sourceTimestamp: '2026-12-07T03:56:45.878Z',
      sourceChannel: 'boss_zhipin',
      sourceUrl: 'https://www.zhipin.com/job_detail/ahx.html',
      companyName: '北京安慧兴智能科技',
      contactName: '冯珍艳',
      contactTitle: '招聘专员',
      contactEmail: null,
      contactWechat: null,
      positionTitle: 'AI 核心技术架构师',
      leadType: 'personal_ai_role',
      intentSignal: 'warm_resume_or_email',
      location: '北京',
      salaryOrBudget: '40-65K',
      summary: '北京安慧兴智能科技正在组建核心技术团队，已同意查看简历。',
      confidence: 0.9,
      conversationKey: '冯珍艳安慧兴人事',
    };

    const sampleXhsLead = {
      sourceTimestamp: '2026-12-08T08:00:00.000Z',
      sourceChannel: 'xiaohongshu',
      sourceUrl: 'https://www.xiaohongshu.com/explore/6b0508fd000000002b00794f',
      companyName: '云帆智能科技', // Already exists in live :4780 -> MUST NOT re-create Organization!
      contactName: '周总',
      contactTitle: 'VP',
      contactEmail: 'biz@yunfan-ai.com',
      contactWechat: 'YunFanVP88',
      positionTitle: '企业级 AI Agent 定制落地合作',
      leadType: 'company_b2b',
      intentSignal: 'xhs_b2b_inquiry',
      location: '上海',
      salaryOrBudget: '30-50万',
      summary: '云帆智能科技寻求 AI Agent 外包与技术落地合作伙伴。',
      confidence: 0.94,
      noteId: '6b0508fd000000002b00794f',
      visionModel: 'gemini-4-neon-xhigh',
      emailFromVisionImage: true,
    };

    // 2. Run --dry-run first -> verify ZERO mutations, live dedupe works, and ZERO schema errors
    const dryReport = await collectSocialJobLeads({
      mode: 'dry-run',
      channels: ['boss', 'xhs'],
      windowDays: 14,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'test-op-token',
      fetchImpl: mockFetch,
      outputJsonPath: outJson,
      outputMdPath: outMd,
      bossCollector: async () => ({
        channel: 'boss_zhipin',
        readOnly: true,
        windowDays: 14,
        bossDataFreshnessAt: '2026-12-08T19:04:01.102Z',
        bossPausedWarning: 'paused',
        excludedStaleCount: 5,
        counts: { totalThreadsScanned: 6 },
        warmLeads: [sampleBossLead],
        icpCompanies: [],
        warnings: [],
      }),
      xhsCollector: async () => ({
        channel: 'xiaohongshu',
        readOnly: true,
        visionModel: 'gemini-4-neon-xhigh',
        failClosed: false,
        stoppedReason: null,
        counts: { queriesExecuted: 1, notesScanned: 1, notesRead: 1, visionCalls: 1, visionImagesSent: 2, visionEmailHits: 1, excludedStaleCount: 0, filteredOut: 0 },
        leads: [sampleXhsLead],
        warnings: [],
      }),
    });

    assert.equal(dryReport.status, 'ok');
    assert.equal(dryReport.gatewayConnected, true);
    assert.equal(dryReport.ontologyPlan.schemaValidationErrorCount, 0, JSON.stringify(dryReport.ontologyPlan.schemaValidationErrors));
    assert.equal(dryReport.ontologyPlan.organizationsToCreate, 1); // Only 安慧兴! 云帆智能科技 matched existing org!
    assert.equal(dryReport.ontologyPlan.personsToCreate, 2);
    assert.equal(dryReport.ontologyPlan.opportunitiesPlanned, 2);
    assert.equal(dryReport.ontologyPlan.linksPlanned, 2);
    assert.equal(dryReport.ontologyPlan.signalsPlanned, 1); // B2B lead
    assert.equal(dryReport.ontologyPlan.evidencesPlanned, 2);
    assert.equal(dryReport.ontologyPlan.outreachThreadsPlanned, 2);
    assert.equal(dryReport.ontologyPlan.outreachProposalsPlanned, 2);
    assert.equal(executedCalls.length, 0); // ZERO writes in dry-run!

    // Check Markdown table columns & masked contact display
    const md = await readFile(outMd, 'utf8');
    assert.match(md, /\| 时间 \| 渠道 \| 公司\(类型\/阶段\) \| 联系人 \| Email\/微信 \| 职位\/需求 \| 拟写入 MDNCompany 本体动作 \|/);
    assert.ok(md.includes(maskEmailForSanitizedReport('biz@yunfan-ai.com')));
    assert.ok(!md.includes('biz@yunfan-ai.com'));
    assert.ok(!md.includes('YunFanVP88'));
    assert.ok(renderMarkdownReport(dryReport).includes('RegisterOrganization'));

    // 3. Run --apply -> verify full governed Ontology execution & Scenario Tier-2 staging (ZERO auto-send!)
    const applyReport = await collectSocialJobLeads({
      mode: 'apply',
      channels: ['boss', 'xhs'],
      windowDays: 14,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'test-op-token',
      fetchImpl: mockFetch,
      bossCollector: async () => ({
        channel: 'boss_zhipin',
        readOnly: true,
        windowDays: 14,
        excludedStaleCount: 0,
        counts: { totalThreadsScanned: 1 },
        warmLeads: [sampleBossLead],
        icpCompanies: [],
        warnings: [],
      }),
      xhsCollector: async () => ({
        channel: 'xiaohongshu',
        readOnly: true,
        visionModel: 'gemini-4-neon-xhigh',
        failClosed: false,
        stoppedReason: null,
        counts: { queriesExecuted: 1, notesScanned: 1, notesRead: 1, visionCalls: 1, visionImagesSent: 2, visionEmailHits: 1, excludedStaleCount: 0, filteredOut: 0 },
        leads: [sampleXhsLead],
        warnings: [],
      }),
    });

    assert.equal(applyReport.applyErrors.length, 0);
    const actionNames = executedCalls.filter((c) => c.endpoint === '/ontology/actions').map((c) => c.action);
    assert.ok(actionNames.includes('RegisterOrganization'));
    assert.ok(actionNames.includes('RegisterPerson'));
    assert.ok(actionNames.includes('RecordOpportunity'));
    assert.ok(actionNames.includes('LinkCrmRelationships'));
    assert.ok(actionNames.includes('SubmitCrmSalesSignal'));
    assert.ok(actionNames.includes('RecordEvidence'));
    assert.ok(actionNames.includes('UpsertOutreachThread'));
    assert.ok(actionNames.includes('ProposeOutreachFollowUp'));
    assert.ok(actionNames.includes('SubmitScenarioReviewForMerge'));

    // Ensure EVERY UpsertOutreachThread uses awaiting_reply (never follow_up_due)
    const upsertCalls = executedCalls.filter((c) => c.action === 'UpsertOutreachThread');
    assert.equal(upsertCalls.length, 2);
    for (const u of upsertCalls) {
      assert.equal(u.input.forceReplyState, 'awaiting_reply');
      assert.notEqual(u.input.forceReplyState, 'follow_up_due');
    }

    // Ensure SubmitCrmSalesSignal passed numeric expectedRevision when opportunity + nextAction are present
    const signalCall = executedCalls.find((c) => c.action === 'SubmitCrmSalesSignal');
    assert.ok(signalCall);
    assert.equal(signalCall.input.expectedRevision, 1);

    // Ensure EVERY ProposeOutreachFollowUp was staged inside a Scenario (never live auto-send!)
    const proposeCalls = executedCalls.filter((c) => c.action === 'ProposeOutreachFollowUp');
    assert.equal(proposeCalls.length, 2);
    for (const p of proposeCalls) {
      assert.equal(p.scenarioId, 'scen-test-1');
      assert.notEqual(p.input.dispatchOperation, 'mail_send');
      assert.notEqual(p.input.dispatchOperation, 'im_send');
    }

    // Ensure LinkCrmRelationships NEVER passed `person` without `organizations`
    for (const l of executedCalls.filter((c) => c.action === 'LinkCrmRelationships')) {
      assert.equal(l.input.person, undefined);
      assert.ok(l.input.opportunity && l.input.primaryContact);
    }

    // Verify all applied records confirm autoSent=false
    assert.ok(applyReport.appliedActions.every((a) => a.autoSent === false));

    // Verify RecordEvidence preserves full provenance metadata
    const evCall = executedCalls.find((c) => c.action === 'RecordEvidence' && c.input.sourceSystem === 'xiaohongshu');
    const evNotes = JSON.parse(evCall.input.notes);
    assert.equal(evNotes.contactEmail, 'biz@yunfan-ai.com');
    assert.equal(evNotes.visionModel, 'gemini-4-neon-xhigh');
    assert.equal(evNotes.sourceTimestamp, '2026-12-08T08:00:00.000Z');

    // Verify CLI parser & WeChat redaction helper
    const cli = parseCliArgs(['--window-days', '14', '--max-notes-per-query', '5', '--vision-model', 'gemini-4-neon-xhigh', '--offline']);
    assert.equal(cli.windowDays, 14);
    assert.equal(cli.maxNotesPerQuery, 5);
    assert.equal(cli.visionModel, 'gemini-4-neon-xhigh');
    assert.equal(cli.offline, true);
    assert.ok(!desensitizeLeadText('AIXKDZMM 顾先生的微信号 AIXKDZMM', 200, '', ['AIXKDZMM']).includes('AIXKDZMM'));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('run-social-leads-sync.sh expands empty MODE_ARGS and zero args safely under macOS /bin/bash 3.2 set -u', async () => {
  const runnerPath = fileURLToPath(new URL('../deploy/run-social-leads-sync.sh', import.meta.url));
  const collectorPath = fileURLToPath(new URL('./collect-social-job-leads.mjs', import.meta.url));
  const tmpDir = await mkdtemp(join(tmpdir(), 'mdn-bash32-test-'));
  try {
    // 1. Passing BOTH --dry-run and --window-days leaves MODE_ARGS=() empty (reproduces Bash 3.2 unbound variable bug)
    const bothArgs = await execFileAsync(
      '/bin/bash',
      [runnerPath, '--dry-run', '--window-days', '14', '--help'],
      { env: { ...process.env, MDN_SOCIAL_LEADS_SCRIPT: collectorPath } },
    );
    assert.match(bothArgs.stdout, /Usage: node mdn-foundry\/sync\/collect-social-job-leads\.mjs/);

    // 2. Passing --apply and --window-days also leaves MODE_ARGS=() empty
    const applyArgs = await execFileAsync(
      '/bin/bash',
      [runnerPath, '--apply', '--window-days', '7', '--help'],
      { env: { ...process.env, MDN_SOCIAL_LEADS_SCRIPT: collectorPath } },
    );
    assert.match(applyArgs.stdout, /Usage: node mdn-foundry\/sync\/collect-social-job-leads\.mjs/);

    // 3. Passing --help alone populates MODE_ARGS=(--window-days 14)
    const helpOnly = await execFileAsync('/bin/bash', [runnerPath, '--help'], {
      env: { ...process.env, MDN_SOCIAL_LEADS_SCRIPT: collectorPath },
    });
    assert.match(helpOnly.stdout, /Usage: node mdn-foundry\/sync\/collect-social-job-leads\.mjs/);

    // 4. Zero-arg dry invocation against a stub collector verifies ${1+"$@"} safety & default --dry-run --window-days 14
    const stubScript = join(tmpDir, 'stub-collector.mjs');
    await writeFile(stubScript, 'console.log(JSON.stringify(process.argv.slice(2)));\n', 'utf8');
    const zeroArgs = await execFileAsync('/bin/bash', [runnerPath], {
      env: { ...process.env, MDN_SOCIAL_LEADS_SCRIPT: stubScript },
    });
    const received = JSON.parse(zeroArgs.stdout.trim());
    assert.ok(received.includes('--dry-run'), `Expected default --dry-run in ${JSON.stringify(received)}`);
    const winIdx = received.indexOf('--window-days');
    assert.ok(winIdx >= 0 && received[winIdx + 1] === '14', `Expected default --window-days 14 in ${JSON.stringify(received)}`);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('collect-social-job-leads.mjs loads & runs cleanly from a deployed runtime/sync dir without ../ontology.mjs', async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'mdn-deployed-sync-'));
  try {
    const syncDir = join(tmpDir, 'runtime', 'sync');
    const bossDir = join(tmpDir, 'boss-data');
    await mkdir(syncDir, { recursive: true });
    await mkdir(bossDir, { recursive: true });

    // Copy ONLY sync/*.mjs files (deliberately NO ../ontology.mjs — mirrors live ~/.mdn-company/runtime/sync/)
    for (const fileName of [
      'collect-social-job-leads.mjs',
      'social-job-leads-boss.mjs',
      'social-job-leads-xhs.mjs',
      'pii-sanitizer.mjs',
      'organization-names.mjs',
    ]) {
      const src = fileURLToPath(new URL(`./${fileName}`, import.meta.url));
      await copyFile(src, join(syncDir, fileName));
    }

    const nowIso = new Date().toISOString();
    await writeFile(
      join(bossDir, 'chat-threads.ndjson'),
      JSON.stringify({
        conversation_key: '王总测试科技CEO',
        conversation_title: '王总测试科技CEO',
        message_key: 'deploy-m1',
        index: 0,
        direction: 'incoming',
        text: '你这边的收费大概是怎样的？我们可以合作',
        captured_at: nowIso,
      }) + '\n',
      'utf8',
    );

    const { stdout } = await execFileAsync(process.execPath, [
      join(syncDir, 'collect-social-job-leads.mjs'),
      '--dry-run',
      '--offline',
      '--channels',
      'boss',
      '--boss-data-dir',
      bossDir,
      '--window-days',
      '14',
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.status, 'ok');
    assert.equal(report.ontologyPlan.schemaValidationErrorCount, 0);
    assert.equal(report.leads.length, 1);
    assert.equal(report.leads[0].sourceChannel, 'boss_zhipin');
    assert.equal(report.leads[0].leadType, 'company_b2b');
    assert.ok(report.leads[0].plannedActionNames.includes('RegisterOrganization'));
    assert.ok(report.leads[0].plannedActionNames.includes('ProposeOutreachFollowUp(Scenario/Tier-2)'));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('XHS AI-native startup targeting: upgraded default queries, non-literal AI-native detection, intern/big-tech default filters & overrides', async () => {
  // 1. Upgraded 8 high-signal AI-native startup default queries & conservative max notes default
  assert.deepEqual(DEFAULT_XHS_QUERIES, [
    'AI 创业 招聘',
    'AI native 招聘',
    'Founding Engineer 招聘',
    'AI 出海 招聘',
    'Agent 创业 招聘',
    'AI 初创 团队 招人',
    'Forward Deployed Engineer 招聘',
    'AI 产品 早期 招聘',
  ]);
  assert.ok(MAX_NOTES_PER_QUERY_DEFAULT >= 5 && MAX_NOTES_PER_QUERY_DEFAULT <= 6);
  assert.deepEqual(resolveDefaultXhsQueries('Founding Engineer 招聘, AI 出海 招聘'), [
    'Founding Engineer 招聘',
    'AI 出海 招聘',
  ]);
  assert.match(VISION_EXTRACTION_SYSTEM_PROMPT, /ai_native_startup/);
  assert.match(VISION_EXTRACTION_SYSTEM_PROMPT, /isInternOrCampusOnly/);
  assert.match(VISION_EXTRACTION_SYSTEM_PROMPT, /isAiNativeOrStartup/);

  // 2. CLI defaults: includeBigTech=false, includeInterns=false; overrides toggle cleanly
  const cliDefaults = parseCliArgs([]);
  assert.equal(cliDefaults.includeBigTech, false);
  assert.equal(cliDefaults.includeInterns, false);
  const cliOverrides = parseCliArgs(['--include-big-tech', '--include-interns', '--xhs-queries', 'AI native 招聘']);
  assert.equal(cliOverrides.includeBigTech, true);
  assert.equal(cliOverrides.includeInterns, true);
  assert.deepEqual(cliOverrides.xhsQueries, ['AI native 招聘']);

  // 3. Deterministic fallback signal inference (non-literal AI-native startup, ex-big-tech founder, big tech, lab intern)
  const indieStartupSig = inferStartupAndFilterSignals({
    title: '出海效率工具团队招 Founding Engineer',
    desc: '12人早期种子轮团队，面向北美用户的开发工具，老板直招，期权丰厚',
    companyName: 'FlowCraft',
    positionTitle: 'Founding Engineer',
  });
  assert.equal(indieStartupSig.companyCategory, 'ai_native_startup');
  assert.equal(indieStartupSig.companyStage, 'seed_or_angel');
  assert.equal(indieStartupSig.isAiNativeOrStartup, true);
  assert.equal(indieStartupSig.isInternOrCampusOnly, false);

  const exBigTechFounderSig = inferStartupAndFilterSignals({
    title: '前阿里CTO创业团队招全栈产品工程师',
    desc: '天使轮融资，打造海外工作流产品，创始人直招',
    positionTitle: 'Full-stack Product Engineer',
  });
  assert.equal(exBigTechFounderSig.companyCategory, 'ai_native_startup');
  assert.equal(exBigTechFounderSig.isAiNativeOrStartup, true);

  const bigTechSig = inferStartupAndFilterSignals({
    title: '阿里云招高级架构师，负责大模型从0到1落地',
    companyName: '阿里云',
    positionTitle: 'AI 架构师',
  });
  assert.equal(bigTechSig.companyCategory, 'big_tech');
  assert.equal(bigTechSig.companyStage, 'public_or_giant');
  assert.equal(bigTechSig.isAiNativeOrStartup, false);

  const labInternSig = inferStartupAndFilterSignals({
    title: '上海人工智能实验室暑期科研实习生招募',
    companyName: '上海人工智能实验室',
    positionTitle: 'Agent 科研实习生',
  });
  assert.equal(labInternSig.companyCategory, 'research_lab');
  assert.equal(labInternSig.isInternOrCampusOnly, true);

  // 4. End-to-end collector filtering: AI-native startup (without literal "AI公司") + B2B enterprise kept;
  //    intern-only, big_tech, research_lab, traditional_enterprise (personal_ai_role) excluded by default!
  const refDate = new Date('2026-12-09T06:00:00.000Z');
  const noteFixtures = {
    'note-ai-native': {
      title: '10人出海协作工具团队招 Founding Engineer',
      desc: 'Seed 轮融资，硅谷+上海分布式小团队，创始人直招，不写空话，邮件见海报',
      author: 'Alex创始人',
      time: Date.parse('2026-12-08T10:00:00Z'),
      vision: {
        isRelevant: true,
        leadType: 'personal_ai_role',
        companyCategory: 'ai_native_startup',
        companyStage: 'seed_or_angel',
        isAiNativeOrStartup: true,
        isInternOrCampusOnly: false,
        sourceTimestamp: '2026-12-08T10:00:00.000Z',
        companyName: 'RelayFlow Labs',
        contactName: 'Alex',
        contactTitle: 'Founder & CEO',
        contactEmail: 'founders[at]relayflow.dev',
        contactWechat: null,
        positionTitle: 'Founding Engineer (Full-stack & Agent Workflow)',
        location: '上海 / Remote',
        salaryOrBudget: '40-65K + 期权',
        summary: '出海 Seed 轮 AI-native 效率工具团队创始人直招 Founding Engineer（全文未写“AI公司”）。',
        confidence: 0.95,
      },
    },
    'note-intern-lab': {
      title: '上海人工智能实验室 2026 暑期科研实习生招募',
      desc: '面向在校硕博生，多智能体方向日常实习',
      author: 'Lab招募',
      time: Date.parse('2026-12-08T08:00:00Z'),
      vision: {
        isRelevant: true,
        leadType: 'personal_ai_role',
        companyCategory: 'research_lab',
        companyStage: 'public_or_giant',
        isAiNativeOrStartup: false,
        isInternOrCampusOnly: true,
        sourceTimestamp: '2026-12-08T08:00:00.000Z',
        companyName: '上海人工智能实验室',
        contactName: '研究员',
        contactTitle: '课题组',
        contactEmail: 'lab@shlab.org.cn',
        contactWechat: null,
        positionTitle: '大模型科研实习生',
        location: '上海',
        salaryOrBudget: '400/天',
        summary: '上海人工智能实验室招募科研实习生。',
        confidence: 0.92,
      },
    },
    'note-big-tech': {
      title: '阿里云通义工程团队社招 AI 应用工程师',
      desc: '杭州/上海社招 P7/P8',
      author: '阿里云HR',
      time: Date.parse('2026-12-08T07:00:00Z'),
      vision: {
        isRelevant: true,
        leadType: 'personal_ai_role',
        companyCategory: 'big_tech',
        companyStage: 'public_or_giant',
        isAiNativeOrStartup: false,
        isInternOrCampusOnly: false,
        sourceTimestamp: '2026-12-08T07:00:00.000Z',
        companyName: '阿里云',
        contactName: '阿里云招聘',
        contactTitle: 'HR',
        contactEmail: 'ali-recruiting@alibaba-inc.com',
        contactWechat: null,
        positionTitle: '高级 AI 应用工程师',
        location: '杭州',
        salaryOrBudget: '50-80K',
        summary: '阿里云社招高级 AI 应用工程师。',
        confidence: 0.9,
      },
    },
    'note-trad-enterprise-role': {
      title: '博世中国招聘 AI 架构师',
      desc: '传统汽车零部件巨头数字化部门社招',
      author: 'BoschHR',
      time: Date.parse('2026-12-07T10:00:00Z'),
      vision: {
        isRelevant: true,
        leadType: 'personal_ai_role',
        companyCategory: 'traditional_enterprise',
        companyStage: 'public_or_giant',
        isAiNativeOrStartup: false,
        isInternOrCampusOnly: false,
        sourceTimestamp: '2026-12-07T10:00:00.000Z',
        companyName: '博世中国',
        contactName: 'HR',
        contactTitle: '招聘经理',
        contactEmail: 'jobs@bosch-demo.cn',
        contactWechat: null,
        positionTitle: 'AI 架构师',
        location: '苏州',
        salaryOrBudget: '40-55K',
        summary: '博世中国社招 AI 架构师。',
        confidence: 0.88,
      },
    },
    'note-trad-b2b': {
      title: '寻企业 AI Agent 研发转型顾问与定制交付团队',
      desc: '传统制造业集团有明确年度预算，找成熟 B2B 顾问团队导入 AI-Native 研发流程',
      author: 'CIO办公室',
      time: Date.parse('2026-12-07T09:00:00Z'),
      vision: {
        isRelevant: true,
        leadType: 'company_b2b',
        companyCategory: 'traditional_enterprise',
        companyStage: 'public_or_giant',
        isAiNativeOrStartup: false,
        isInternOrCampusOnly: false,
        sourceTimestamp: '2026-12-07T09:00:00.000Z',
        companyName: '华工智造集团',
        contactName: '陈总监',
        contactTitle: '数字化总监',
        contactEmail: 'cio@huagong-mfg.cn',
        contactWechat: null,
        positionTitle: '企业 AI Agent 研发体系咨询与落地外包',
        location: '上海',
        salaryOrBudget: '百万级预算',
        summary: '传统制造集团采购企业 AI 研发转型咨询与落地服务（ManDoNothing B2B 需求）。',
        confidence: 0.91,
      },
    },
  };

  const makeMockRunXhsCli = () => async (args) => {
    if (args[0] === 'search') {
      return {
        ok: true,
        exitCode: 0,
        data: {
          items: Object.entries(noteFixtures).map(([id, n]) => ({
            id,
            note_card: { display_title: n.title },
          })),
        },
      };
    }
    if (args[0] === 'read') {
      const f = noteFixtures[args[1]];
      return {
        ok: true,
        exitCode: 0,
        data: {
          items: [
            {
              id: args[1],
              note_card: {
                title: f.title,
                desc: f.desc,
                time: f.time,
                user: { nickname: f.author },
                interact_info: { comment_count: '0' },
                image_list: [],
              },
            },
          ],
        },
      };
    }
    return { ok: true, exitCode: 0, data: {} };
  };

  const mockVisionExtractor = async ({ note }) => noteFixtures[note.noteId].vision;

  // Default mode: includeBigTech=false, includeInterns=false
  const defaultRes = await collectXhsLeads({
    queries: ['Founding Engineer 招聘'],
    maxNotesPerQuery: 6,
    windowDays: 14,
    referenceDate: refDate,
    sleepFn: async () => {},
    imageLoader: async () => ({ dataUrls: [], warnings: [] }),
    runXhsCli: makeMockRunXhsCli(),
    visionExtractor: mockVisionExtractor,
  });
  assert.equal(defaultRes.counts.excludedInternCount, 1); // note-intern-lab
  assert.equal(defaultRes.counts.excludedBigTechCount, 2); // note-big-tech + note-trad-enterprise-role
  assert.equal(defaultRes.leads.length, 2); // note-ai-native + note-trad-b2b (B2B kept!)
  assert.equal(defaultRes.leads[0].companyName, 'RelayFlow Labs'); // AI-native startup prioritized #1!
  assert.equal(defaultRes.leads[0].companyCategory, 'ai_native_startup');
  assert.equal(defaultRes.leads[0].companyStage, 'seed_or_angel');
  assert.equal(defaultRes.leads[0].isAiNativeOrStartup, true);
  assert.equal(defaultRes.leads[0].isInternOrCampusOnly, false);
  assert.equal(defaultRes.leads[0].contactEmail, 'founders@relayflow.dev');
  assert.equal(defaultRes.leads[1].companyName, '华工智造集团'); // Enterprise B2B consulting preserved!
  assert.equal(defaultRes.leads[1].leadType, 'company_b2b');

  // Override mode: --include-big-tech (still excludes interns by default!)
  const withBigTech = await collectXhsLeads({
    queries: ['Founding Engineer 招聘'],
    maxNotesPerQuery: 6,
    windowDays: 14,
    referenceDate: refDate,
    includeBigTech: true,
    includeInterns: false,
    sleepFn: async () => {},
    imageLoader: async () => ({ dataUrls: [], warnings: [] }),
    runXhsCli: makeMockRunXhsCli(),
    visionExtractor: mockVisionExtractor,
  });
  assert.equal(withBigTech.counts.excludedInternCount, 1);
  assert.equal(withBigTech.counts.excludedBigTechCount, 0);
  assert.equal(withBigTech.leads.length, 4);
  assert.equal(withBigTech.leads[0].companyName, 'RelayFlow Labs'); // AI-native startup STILL ranked ahead of big_tech!

  // Override mode: --include-big-tech + --include-interns
  const withAll = await collectXhsLeads({
    queries: ['Founding Engineer 招聘'],
    maxNotesPerQuery: 6,
    windowDays: 14,
    referenceDate: refDate,
    includeBigTech: true,
    includeInterns: true,
    sleepFn: async () => {},
    imageLoader: async () => ({ dataUrls: [], warnings: [] }),
    runXhsCli: makeMockRunXhsCli(),
    visionExtractor: mockVisionExtractor,
  });
  assert.equal(withAll.counts.excludedInternCount, 0);
  assert.equal(withAll.counts.excludedBigTechCount, 0);
  assert.equal(withAll.leads.length, 5);

  // Verify XHS-only orchestrator dry-run summary, RecordEvidence provenance, and exact Markdown table header
  const orchestratorReport = await collectSocialJobLeads({
    mode: 'dry-run',
    offline: true,
    channels: ['xhs'],
    windowDays: 14,
    now: refDate,
    xhsQueries: ['Founding Engineer 招聘'],
    maxNotesPerQuery: 6,
    sleepFn: async () => {},
    imageLoader: async () => ({ dataUrls: [], warnings: [] }),
    xhsCliRunner: makeMockRunXhsCli(),
    visionExtractor: mockVisionExtractor,
  });
  assert.equal(orchestratorReport.ontologyPlan.schemaValidationErrorCount, 0);
  assert.equal(orchestratorReport.summary.excludedInternCount, 1);
  assert.equal(orchestratorReport.summary.excludedBigTechCount, 2);
  assert.equal(orchestratorReport.summary.xhsAiNativeOrStartupLeads, 1);
  assert.equal(orchestratorReport.leads[0].companyCategory, 'ai_native_startup');
  assert.equal(orchestratorReport.leads[0].companyStage, 'seed_or_angel');
  assert.equal(orchestratorReport.leads[0].isAiNativeOrStartup, true);
  assert.equal(orchestratorReport.leads[0].isInternOrCampusOnly, false);

  const evAction = orchestratorReport.leads[0].plannedOntologyActions.find((a) => a.action === 'RecordEvidence');
  const evNotes = JSON.parse(evAction.input.notes);
  assert.equal(evNotes.companyCategory, 'ai_native_startup');
  assert.equal(evNotes.companyStage, 'seed_or_angel');
  assert.equal(evNotes.isAiNativeOrStartup, true);
  assert.equal(evNotes.isInternOrCampusOnly, false);

  const xhsMd = renderMarkdownReport(orchestratorReport, { maskContacts: true });
  assert.match(xhsMd, /\| 时间 \| 公司\(类型\/阶段\) \| 联系人 \| Email\/微信 \| 职位\/需求 \| 拟写入本体动作 \|/);
  assert.match(xhsMd, /RelayFlow Labs \(ai_native_startup\/seed_or_angel\)/);
  assert.match(xhsMd, /excludedInternCount=1/);
  assert.match(xhsMd, /excludedBigTechCount=2/);
});

test('Item #96 regression: SubmitCrmSalesSignal resolves exact live Opportunity expectedRevision (rev 1, rev > 1, read_object fallback, minimal mock fallback) and passes real implementation handler', async () => {
  const b2bLead = {
    sourceTimestamp: '2026-12-08T08:00:00.000Z',
    sourceChannel: 'xiaohongshu',
    sourceUrl: 'https://www.xiaohongshu.com/explore/6b0508fd000000002b009601',
    companyName: '智链星河科技',
    contactName: '陈总',
    contactTitle: 'CTO',
    contactEmail: 'cto@zhilian-ai.cn',
    contactWechat: null,
    positionTitle: '企业级 AI Agent 架构咨询与落地',
    leadType: 'company_b2b',
    intentSignal: 'xhs_b2b_inquiry',
    location: '上海',
    salaryOrBudget: '50万预算',
    summary: '智链星河科技寻求企业级 AI Agent 架构咨询与落地服务。',
    confidence: 0.95,
    noteId: '6b0508fd000000002b009601',
  };

  // Case 1: Newly created Opportunity (rev 1 via POST /ontology/query after RecordOpportunity)
  {
    const opportunitiesById = new Map();
    const signalPayloads = [];
    const queryWhereIds = [];
    const fetchImpl = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/health')) return { status: 200, text: async () => '{"status":"ok"}' };
      if (u.endsWith('/ontology/query')) {
        const q = JSON.parse(init.body).query;
        if (q.type === 'Opportunity' && q.where?.id) {
          queryWhereIds.push(q.where.id);
          const found = opportunitiesById.get(q.where.id);
          return { status: 200, text: async () => JSON.stringify({ items: found ? [found] : [] }) };
        }
        return { status: 200, text: async () => '{"items":[]}' };
      }
      if (u.endsWith('/ontology/actions')) {
        const body = JSON.parse(init.body);
        if (body.action === 'RecordOpportunity') {
          opportunitiesById.set(body.input.id, {
            ref: { type: 'Opportunity', id: body.input.id },
            revision: 1,
            properties: { ...body.input },
          });
        } else if (body.action === 'SubmitCrmSalesSignal') {
          signalPayloads.push(body.input);
        }
        return { status: 200, text: async () => JSON.stringify({ ok: true }) };
      }
      if (u.endsWith('/ontology/scenarios')) {
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-rev1', revision: 1 }) };
      }
      if (u.includes('/ontology/scenarios/scen-rev1')) {
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-rev1', revision: 2 }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const report = await collectSocialJobLeads({
      mode: 'apply',
      channels: ['xhs'],
      windowDays: 14,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'test-op-token',
      fetchImpl,
      xhsCollector: async () => ({
        channel: 'xiaohongshu',
        readOnly: true,
        counts: { queriesExecuted: 1, notesScanned: 1, notesRead: 1, excludedStaleCount: 0, filteredOut: 0 },
        leads: [b2bLead],
        warnings: [],
      }),
    });

    assert.equal(report.applyErrors.length, 0);
    assert.equal(signalPayloads.length, 1);
    assert.equal(signalPayloads[0].expectedRevision, 1);
    assert.equal(queryWhereIds.length, 1);
    assert.equal(queryWhereIds[0], signalPayloads[0].opportunity.id);
  }

  // Case 2: Existing Opportunity with rev > 1 (e.g. rev 5) resolved via POST /ontology/services/read_object fallback
  {
    const plannedProbe = planOntologyActionsForLead(b2bLead);
    const oppId = 'opp-existing-rev5';
    const orgId = 'org-existing-zhilian';
    const signalPayloads = [];
    const readObjectCalls = [];

    const fetchImpl = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/health')) return { status: 200, text: async () => '{"status":"ok"}' };
      if (u.endsWith('/ontology/query')) {
        const q = JSON.parse(init.body).query;
        if (q.type === 'Organization') {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [{ ref: { type: 'Organization', id: orgId }, revision: 2, properties: { id: orgId, name: '智链星河科技', orgRole: 'prospect' } }],
              }),
          };
        }
        if (q.type === 'Opportunity' && !q.where?.id) {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [{ ref: { type: 'Opportunity', id: oppId }, revision: 3, properties: { id: oppId, sourceId: plannedProbe.sourceId, name: '智链星河科技 · 企业级 AI Agent 架构咨询与落地' } }],
              }),
          };
        }
        // Force query-by-id empty so getObject exercises POST /ontology/services/read_object fallback
        return { status: 200, text: async () => '{"items":[]}' };
      }
      if (u.endsWith('/ontology/services/read_object')) {
        const body = JSON.parse(init.body);
        readObjectCalls.push(body);
        assert.deepEqual(body, { object: { type: 'Opportunity', id: oppId } });
        // Live rev advanced from 3 -> 5 since initial dedupe snapshot
        return {
          status: 200,
          text: async () =>
            JSON.stringify({
              ref: { type: 'Opportunity', id: oppId },
              revision: 5,
              properties: { id: oppId, stage: 'lead' },
            }),
        };
      }
      if (u.endsWith('/ontology/actions')) {
        const body = JSON.parse(init.body);
        if (body.action === 'SubmitCrmSalesSignal') {
          signalPayloads.push(body.input);
        }
        return { status: 200, text: async () => JSON.stringify({ ok: true }) };
      }
      if (u.endsWith('/ontology/scenarios')) {
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-rev5', revision: 1 }) };
      }
      if (u.includes('/ontology/scenarios/scen-rev5')) {
        return { status: 200, text: async () => JSON.stringify({ id: 'scen-rev5', revision: 2 }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const report = await collectSocialJobLeads({
      mode: 'apply',
      channels: ['xhs'],
      windowDays: 14,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'test-op-token',
      fetchImpl,
      xhsCollector: async () => ({
        channel: 'xiaohongshu',
        readOnly: true,
        counts: { queriesExecuted: 1, notesScanned: 1, notesRead: 1, excludedStaleCount: 0, filteredOut: 0 },
        leads: [b2bLead],
        warnings: [],
      }),
    });

    assert.equal(report.applyErrors.length, 0);
    assert.equal(readObjectCalls.length, 1);
    assert.equal(signalPayloads.length, 1);
    assert.equal(signalPayloads[0].opportunity.id, oppId);
    assert.equal(signalPayloads[0].expectedRevision, 5);
    assert.deepEqual(validateOntologyActionPayload('SubmitCrmSalesSignal', signalPayloads[0]), []);

    // Verify exact payload against the real MDNCompany SubmitCrmSalesSignal implementation handler!
    const handlers = registerMdnImplementation().handlers;
    const submitHandler = handlers.get('SubmitCrmSalesSignal');
    const createdNodes = [];
    await submitHandler(signalPayloads[0], {
      edit: async (_anchor, fn) =>
        fn({
          queryAll: async () => [],
          read: async (refObj) => {
            if (refObj.type === 'Organization') return { ref: refObj, revision: 2, properties: { orgRole: 'prospect' } };
            return { ref: refObj, revision: 5, properties: {} };
          },
          follow: async (_refObj, link) =>
            link === 'organization' ? [{ ref: { type: 'Organization', id: orgId }, properties: {} }] : [],
          create: async (refObj, props) => createdNodes.push({ ref: refObj, props }),
          link: async () => {},
        }),
    });
    assert.equal(createdNodes.length, 1);
    assert.equal(createdNodes[0].props.salesTargetRevision, 5);
  }

  // Case 3: Minimal unit-test mock client WITHOUT getObject falls back cleanly to 1
  {
    const planned = planOntologyActionsForLead(b2bLead);
    const invoked = [];
    const minimalClient = {
      invokeAction: async (action, _reqId, input) => {
        invoked.push({ action, input });
        return { ok: true };
      },
      createScenario: async () => ({ id: 'scen-min', revision: 1 }),
      inspectScenario: async () => ({ id: 'scen-min', revision: 2 }),
    };
    const { errors } = await executeOntologyActionsForLead(planned, minimalClient);
    assert.equal(errors.length, 0);
    const sig = invoked.find((c) => c.action === 'SubmitCrmSalesSignal');
    assert.ok(sig);
    assert.equal(sig.input.expectedRevision, 1);
  }
});

test('Item #96 regression: UpsertOutreachThread uses awaiting_reply (never follow_up_due), avoids DueOutreachFollowUpRule & CheckOutreachSilence, and passes real ProposeOutreachFollowUp handler', async () => {
  const lead = {
    sourceTimestamp: '2026-12-08T08:00:00.000Z',
    sourceChannel: 'boss_zhipin',
    sourceUrl: 'https://www.zhipin.com/job_detail/reply-state-check.html',
    companyName: '星辰智算科技',
    contactName: '林女士',
    contactTitle: 'HRD',
    contactEmail: null,
    contactWechat: null,
    positionTitle: 'AI Agent 架构师',
    leadType: 'personal_ai_role',
    intentSignal: 'warm_resume_or_email',
    location: '上海',
    salaryOrBudget: '45-70K',
    summary: '星辰智算科技招聘 AI Agent 架构师，欢迎发简历交流。',
    confidence: 0.92,
    conversationKey: '林女士星辰智算HRD',
  };

  const planned = planOntologyActionsForLead(lead);
  assert.deepEqual(planned.schemaValidationErrors, []);

  const upsertAct = planned.plannedOntologyActions.find((a) => a.action === 'UpsertOutreachThread');
  const proposeAct = planned.plannedOntologyActions.find((a) => a.action === 'ProposeOutreachFollowUp');
  assert.ok(upsertAct, 'Expected UpsertOutreachThread action');
  assert.ok(proposeAct, 'Expected ProposeOutreachFollowUp action');
  assert.equal(upsertAct.input.forceReplyState, 'awaiting_reply');
  assert.notEqual(upsertAct.input.forceReplyState, 'follow_up_due');

  // Execute UpsertOutreachThread -> CheckOutreachSilence -> ProposeOutreachFollowUp against the REAL mdn-foundry/implementation.mjs handlers!
  const handlers = registerMdnImplementation().handlers;
  const upsertHandler = handlers.get('UpsertOutreachThread');
  const silenceHandler = handlers.get('CheckOutreachSilence');
  const proposeHandler = handlers.get('ProposeOutreachFollowUp');

  const store = new Map();
  const links = [];
  const keyOf = (r) => `${r.type}:${r.id}`;
  // Seed referenced objects (ownerPerson, organization, opportunity)
  store.set(keyOf(upsertAct.input.ownerPerson), { ref: upsertAct.input.ownerPerson, revision: 1, properties: { id: upsertAct.input.ownerPerson.id, name: 'Sonic' } });
  if (upsertAct.input.organization) {
    store.set(keyOf(upsertAct.input.organization), { ref: upsertAct.input.organization, revision: 1, properties: { id: upsertAct.input.organization.id, name: lead.companyName, orgRole: 'prospect' } });
  }
  if (upsertAct.input.opportunity) {
    store.set(keyOf(upsertAct.input.opportunity), { ref: upsertAct.input.opportunity, revision: 1, properties: { id: upsertAct.input.opportunity.id, stage: 'lead', nextAction: 'initial' } });
  }

  const graphApi = {
    read: async (r) => {
      const row = store.get(keyOf(r));
      if (!row) throw new Error(`Missing ${keyOf(r)}`);
      return row;
    },
    queryAll: async (q) => {
      if (q.from) {
        const matched = links
          .filter((l) => keyOf(l.from) === keyOf(q.from.object) && l.linkName === q.from.link)
          .map((l) => store.get(keyOf(l.to)))
          .filter(Boolean);
        return matched;
      }
      const all = [...store.values()].filter((row) => row.ref.type === q.type);
      if (q.where?.id) return all.filter((row) => row.ref.id === q.where.id);
      return all;
    },
    follow: async (r, linkName) =>
      links
        .filter((l) => keyOf(l.from) === keyOf(r) && l.linkName === linkName)
        .map((l) => store.get(keyOf(l.to)))
        .filter(Boolean),
    create: async (r, props) => {
      store.set(keyOf(r), { ref: r, revision: 1, properties: { ...props } });
    },
    edit: async (r, expectedRev, patch) => {
      const cur = store.get(keyOf(r));
      assert.equal(cur.revision, expectedRev);
      store.set(keyOf(r), { ref: r, revision: cur.revision + 1, properties: { ...cur.properties, ...patch } });
    },
    link: async ({ type, from, to }) => {
      const linkNameMap = {
        OutreachThreadOwner: 'ownerPerson',
        OutreachThreadOrganization: 'organization',
        OutreachThreadOpportunity: 'opportunity',
        OutreachThreadLatestIntake: 'latestIntake',
        ExternalDispatchOwner: 'ownerPerson',
        ExternalDispatchOrganization: 'organization',
        ExternalDispatchOpportunity: 'opportunity',
        ExternalDispatchOutreachThread: 'outreachThread',
      };
      links.push({ type, linkName: linkNameMap[type] || type, from, to });
    },
  };
  const ctx = { edit: async (_anchor, fn) => fn(graphApi) };

  // 1. UpsertOutreachThread creates thread with replyState='awaiting_reply' and NO nextFollowUpAt
  await upsertHandler(upsertAct.input, ctx);
  const threadRow = store.get(keyOf(proposeAct.input.thread));
  assert.ok(threadRow, 'Expected OutreachThread to be created');
  assert.equal(threadRow.properties.replyState, 'awaiting_reply');
  assert.equal(threadRow.properties.nextFollowUpAt, undefined);
  assert.notEqual(threadRow.properties.replyState, 'follow_up_due'); // DueOutreachFollowUpRule does NOT fire!

  // 2. CheckOutreachSilence (dwell rule effect) MUST be a complete no-op while nextFollowUpAt is unset
  await silenceHandler({ thread: proposeAct.input.thread, asOfIso: '2026-12-30T00:00:00.000Z' }, ctx);
  assert.equal(store.get(keyOf(proposeAct.input.thread)).properties.replyState, 'awaiting_reply');

  // 3. ProposeOutreachFollowUp inside Scenario accepts awaiting_reply cleanly and transitions to follow_up_proposed + Tier-2 pending_approval ExternalDispatch!
  await proposeHandler(proposeAct.input, ctx);
  const stagedThread = store.get(keyOf(proposeAct.input.thread));
  assert.equal(stagedThread.properties.replyState, 'follow_up_proposed');
  const stagedDispatches = [...store.values()].filter((r) => r.ref.type === 'ExternalDispatch');
  assert.equal(stagedDispatches.length, 1);
  assert.equal(stagedDispatches[0].properties.status, 'pending_approval');
  assert.equal(stagedDispatches[0].properties.governanceTier, 'tier2_hitl');
});

test('Item #96 regression: repeat --apply idempotency prevents duplicate Scenarios (existing OutreachThread AND 409 createScenario)', async () => {
  const sampleLead = {
    sourceTimestamp: '2026-12-08T08:00:00.000Z',
    sourceChannel: 'xiaohongshu',
    sourceUrl: 'https://www.xiaohongshu.com/explore/6b0508fd000000002b009602',
    companyName: '量子工坊科技',
    contactName: '赵总',
    contactTitle: 'Founder',
    contactEmail: 'founder@quantumforge.ai',
    contactWechat: null,
    positionTitle: 'Founding AI Agent Architect',
    leadType: 'company_b2b',
    intentSignal: 'xhs_b2b_inquiry',
    location: '上海',
    salaryOrBudget: '40万',
    summary: '量子工坊科技寻求企业级 AI Agent 合作。',
    confidence: 0.94,
    noteId: '6b0508fd000000002b009602',
  };

  // Part A: Stateful two-pass --apply run (Run 1 creates thread + 1 Scenario; Run 2 sees existing thread -> 0 duplicate Scenarios!)
  const liveStore = {
    Organization: [],
    Person: [],
    Opportunity: [],
    CommunicationIntake: [],
    OutreachThread: [],
  };
  const usedActionReqIds = new Set();
  let scenariosCreated = 0;

  const statefulFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/health')) return { status: 200, text: async () => '{"status":"ok"}' };
    if (u.endsWith('/ontology/query')) {
      const q = JSON.parse(init.body).query;
      const list = liveStore[q.type] ?? [];
      const items = q.where?.id ? list.filter((row) => row.ref.id === q.where.id) : list;
      return { status: 200, text: async () => JSON.stringify({ items }) };
    }
    if (u.endsWith('/ontology/scenarios')) {
      scenariosCreated += 1;
      return { status: 200, text: async () => JSON.stringify({ id: `scen-run-${scenariosCreated}`, revision: 1 }) };
    }
    if (u.includes('/ontology/scenarios/scen-run-')) {
      const sid = u.split('/').pop();
      return { status: 200, text: async () => JSON.stringify({ id: sid, revision: 2 }) };
    }
    if (u.endsWith('/ontology/actions')) {
      const body = JSON.parse(init.body);
      if (usedActionReqIds.has(body.requestId)) {
        return { status: 409, text: async () => JSON.stringify({ error: `Request ID ${body.requestId} already used` }) };
      }
      usedActionReqIds.add(body.requestId);
      if (body.action === 'RegisterOrganization') {
        liveStore.Organization.push({ ref: { type: 'Organization', id: body.input.id }, revision: 1, properties: { ...body.input } });
      } else if (body.action === 'RegisterPerson') {
        liveStore.Person.push({ ref: { type: 'Person', id: body.input.id }, revision: 1, properties: { ...body.input } });
      } else if (body.action === 'RecordOpportunity') {
        liveStore.Opportunity.push({ ref: { type: 'Opportunity', id: body.input.id }, revision: 1, properties: { ...body.input } });
      } else if (body.action === 'UpsertOutreachThread') {
        const tid = `outreach-${body.input.threadRef}`;
        liveStore.OutreachThread.push({
          ref: { type: 'OutreachThread', id: tid },
          revision: 1,
          properties: {
            id: tid,
            channel: body.input.channel,
            threadRef: body.input.threadRef,
            sourceId: body.input.sourceId,
            replyState: body.input.forceReplyState,
          },
        });
      }
      return { status: 200, text: async () => JSON.stringify({ ok: true }) };
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const runOpts = () => ({
    mode: 'apply',
    channels: ['xhs'],
    windowDays: 14,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'test-op-token',
    fetchImpl: statefulFetch,
    xhsCollector: async () => ({
      channel: 'xiaohongshu',
      readOnly: true,
      counts: { queriesExecuted: 1, notesScanned: 1, notesRead: 1, excludedStaleCount: 0, filteredOut: 0 },
      leads: [sampleLead],
      warnings: [],
    }),
  });

  const run1 = await collectSocialJobLeads(runOpts());
  assert.equal(run1.applyErrors.length, 0);
  assert.equal(scenariosCreated, 1);
  assert.equal(liveStore.OutreachThread.length, 1);
  assert.equal(liveStore.OutreachThread[0].properties.replyState, 'awaiting_reply');

  // Repeat --apply Run 2: existing OutreachThread matched -> ZERO duplicate Scenarios created!
  const run2 = await collectSocialJobLeads(runOpts());
  assert.equal(run2.applyErrors.length, 0);
  assert.equal(scenariosCreated, 1, 'Repeat --apply MUST NOT create duplicate Scenarios when OutreachThread exists');
  assert.equal(run2.leads[0].dedupe.outreachThreadExists, true);
  assert.equal(run2.leads[0].dedupe.outreachThreadStatus, 'matched_existing');
  assert.equal(run2.ontologyPlan.outreachThreadsPlanned, 0);
  assert.equal(run2.ontologyPlan.outreachProposalsPlanned, 0);

  // Part B: Direct executeOntologyActionsForLead guard when dedupe.outreachThreadExists=true
  {
    const planned = planOntologyActionsForLead(sampleLead);
    planned.dedupe.outreachThreadExists = true;
    planned.dedupe.outreachThreadStatus = 'existing';
    let createScenarioCalled = 0;
    const { executed, errors } = await executeOntologyActionsForLead(planned, {
      getObject: async () => ({ revision: 2 }),
      invokeAction: async () => ({ ok: true }),
      createScenario: async () => {
        createScenarioCalled += 1;
        return { id: 'should-not-happen', revision: 1 };
      },
      inspectScenario: async () => ({ id: 'should-not-happen', revision: 2 }),
    });
    assert.equal(errors.length, 0);
    assert.equal(createScenarioCalled, 0);
    const proposeRes = executed.find((e) => e.action === 'ProposeOutreachFollowUp');
    const upsertRes = executed.find((e) => e.action === 'UpsertOutreachThread');
    assert.equal(proposeRes?.status, 'idempotent_existing');
    assert.equal(upsertRes?.status, 'idempotent_existing');
  }

  // Part C: createScenario returning HTTP 409 ("Request ID already used") via real createLoopbackGatewayClient
  {
    const planned = planOntologyActionsForLead(sampleLead);
    const scenarioOnlyLead = {
      ...planned,
      plannedOntologyActions: planned.plannedOntologyActions.filter((a) => a.action === 'ProposeOutreachFollowUp'),
    };
    const actionCallsAfter409 = [];
    const client409 = createLoopbackGatewayClient('http://127.0.0.1:4780', 'test-token', {
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.endsWith('/ontology/scenarios')) {
          return {
            status: 409,
            text: async () => JSON.stringify({ error: 'Request ID already used' }),
          };
        }
        if (u.endsWith('/ontology/actions')) {
          actionCallsAfter409.push(JSON.parse(init.body).action);
          return { status: 200, text: async () => '{"ok":true}' };
        }
        throw new Error(`Unexpected URL: ${u}`);
      },
    });
    const { executed, errors } = await executeOntologyActionsForLead(scenarioOnlyLead, client409);
    assert.equal(errors.length, 0, JSON.stringify(errors));
    assert.equal(actionCallsAfter409.length, 0, 'Must NOT call ProposeOutreachFollowUp/SubmitScenarioReviewForMerge after 409 createScenario');
    assert.equal(executed.length, 1);
    assert.equal(executed[0].action, 'ProposeOutreachFollowUp');
    assert.equal(executed[0].status, 'idempotent_existing');
    assert.equal(executed[0].autoSent, false);
  }
});

test('XHS CLI K1 评论触发验证后停止，不再调用视觉服务或导出当前笔记', async () => {
  const calls = [];
  const result = await collectXhsLeads({
    queries: ['AI 招聘', '下一条'], proxyConfigPath: null, sleepFn: async () => {},
    runXhsCli: async ([cmd]) => {
      calls.push(cmd);
      if (cmd === 'search') return { ok: true, data: { items: [{ id: 'a' }] } };
      if (cmd === 'read') return { ok: true, data: {
        id: 'a', title: 'AI 初创团队招聘工程师', interact_info: { comment_count: 1 },
      } };
      return { ok: false, errorCode: 'verification_required' };
    },
    visionExtractor: async () => { calls.push('vision'); },
  });
  assert.deepEqual(calls, ['search', 'read', 'comments']);
  assert.equal(result.failClosed, true);
  assert.deepEqual(result.leads, []);
});

for (const [name, script, failClosed] of [
  ['K2 空 stdout 记录格式错误', 'exit 0', false],
  ['K3 成功结果伴随 stderr 限流信号时立即停止',
    'echo \'{"ok":true,"data":{"items":[]}}\'; echo "HTTP 429 ... retrying" >&2', true],
]) {
  test('XHS CLI ' + name, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'xhs-legacy-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const xhsBin = join(dir, 'xhs');
    await writeFile(xhsBin, '#!/bin/sh\n' + script + '\n', { mode: 0o700 });
    const result = await collectXhsLeads({
      queries: ['AI 招聘', '下一条'], proxyConfigPath: null, sleepFn: async () => {}, xhsBin,
    });
    assert.equal(result.failClosed, failClosed);
    assert.equal(result.counts.queriesExecuted, failClosed ? 1 : 2);
    assert.deepEqual(result.leads, []);
    assert.match(result.warnings[0], failClosed ? /rate_limited_risk/ : /小红书返回格式无效/);
  });
}
