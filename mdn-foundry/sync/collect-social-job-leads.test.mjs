import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildMdnLeadPayloads,
  buildOutreachDraft,
  collectSocialJobLeads,
  desensitizeLeadText,
  maskEmailForSanitizedReport,
  parseCliArgs,
} from './collect-social-job-leads.mjs';
import { assertNoSensitiveLeakage } from './pii-sanitizer.mjs';
import {
  classifyBossThread,
  collectBossLeads,
  parseBossConversationTitle,
  parseMegaSidebarPreview,
} from './social-job-leads-boss.mjs';
import {
  checkXhsSpamOrNonLead,
  classifyXhsLead,
  collectXhsLeads,
  computePoliteDelayMs,
  detectXhsFailClosed,
  extractContactsFromText,
  extractNoteImageUrls,
  runMacOsVisionOcrOnImageUrls,
} from './social-job-leads-xhs.mjs';

test('Boss Zhipin classification: pricing/B2B, resume/email, WeChat, engaged, rejection & UI boilerplate guards', () => {
  // 1. warm_pricing_or_b2b — Sonic's own outgoing "不好意思" MUST NOT trigger rejection!
  const b2bRes = classifyBossThread({
    messages: [
      { direction: 'outgoing', text: '10-11 14:21 已读 你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢' },
      { direction: 'incoming', text: '10-14 15:26 您这边是一个工作室是吗？' },
      { direction: 'incoming', text: '你这边的收费大概是怎样的' },
      { direction: 'outgoing', text: '已读 你好不好意思 那个电话是 agent 接了就挂掉了' },
    ],
  });
  assert.equal(b2bRes.classification, 'warm_pricing_or_b2b');
  assert.equal(b2bRes.isWarmLead, true);
  assert.equal(b2bRes.leadTrack, 'company_b2b');
  assert.equal(b2bRes.priority, 'high');

  // 2. warm_resume_or_email
  const resumeRes = classifyBossThread({
    messages: [
      { direction: 'outgoing', text: '你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢' },
      { direction: 'incoming', text: '09:25 麻烦发一下简历' },
      { direction: 'incoming', text: '我想要一份您的附件简历，您是否同意 拒绝 同意' },
    ],
  });
  assert.equal(resumeRes.classification, 'warm_resume_or_email');
  assert.equal(resumeRes.isWarmLead, true);
  assert.equal(resumeRes.priority, 'high');

  // 3. warm_engaged with WeChat shared + PK banner noise filtered out
  const wxRes = classifyBossThread({
    messages: [
      { direction: 'incoming', text: '你与该职位竞争者PK情况 共人投递，你超过竞争者 优秀竞争者会，建议你 查看详细分析' },
      { direction: 'incoming', text: '11-05 11:57 烦请您添加微信号 我们微信上详聊' },
      { direction: 'incoming', text: '11-05 12:43 AIXKDZMM 顾先生的微信号 AIXKDZMM 复制微信号' },
    ],
  });
  assert.equal(wxRes.classification, 'warm_engaged');
  assert.equal(wxRes.isWarmLead, true);
  assert.equal(wxRes.wechatShared, true);
  assert.ok(wxRes.wechatHandles.includes('AIXKDZMM'));

  // 4. UI button text "暂不考虑可以接受" MUST NOT falsely trigger rejected
  const uiButtonRes = classifyBossThread({
    messages: [
      { direction: 'incoming', text: '14:09 您是否接受此工作地点? 新江湾城(上海杨浦区新江湾城101) 暂不考虑可以接受' },
      { direction: 'incoming', text: '学历是计算机相关专业、4年制全日制本科学信可查的学历吗？' },
    ],
  });
  assert.equal(uiButtonRes.classification, 'warm_engaged');
  assert.equal(uiButtonRes.isWarmLead, true);

  // 5. Explicit rejections excluded
  for (const rejectText of [
    '不好意思，不太合适哦',
    '我们认真审阅了您的简历，但暂不完全匹配岗位情况。祝您在BOSS直聘找到更合适的机会！',
    '抱歉，该岗位已招满，暂不考虑新候选人。',
  ]) {
    const rejRes = classifyBossThread({
      messages: [
        { direction: 'incoming', text: '你与该职位竞争者PK情况 共人投递，你超过竞争者 优秀竞争者会，建议你 查看详细分析' },
        { direction: 'incoming', text: rejectText },
      ],
    });
    assert.equal(rejRes.classification, 'rejected', `Expected rejected for: ${rejectText}`);
    assert.equal(rejRes.isWarmLead, false);
  }

  // 6. Standard outbound auto-greeting with zero replies -> cold_or_no_reply
  const coldRes = classifyBossThread({
    messages: [
      { direction: 'outgoing', text: '16:55 送达 你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢' },
    ],
  });
  assert.equal(coldRes.classification, 'cold_or_no_reply');
  assert.equal(coldRes.isWarmLead, false);
});

test('Boss Zhipin local collector: reads chat-threads + ledger + gate-decisions, dedupes, handles missing files gracefully', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mdn-boss-test-'));
  try {
    const objDir = join(dir, 'gate-decisions.jsonl.objects');
    await mkdir(objDir, { recursive: true });

    // chat-threads.ndjson (includes one warm_pricing_or_b2b + one rejected + one malformed line)
    await writeFile(
      join(dir, 'chat-threads.ndjson'),
      [
        JSON.stringify({
          conversation_key: '王明珠观缪AD',
          conversation_title: '王明珠观缪AD',
          message_key: 'm1',
          index: 0,
          direction: 'incoming',
          text: '你这边的收费大概是怎样的',
          captured_at: '2026-12-08T01:00:00Z',
        }),
        JSON.stringify({
          conversation_key: '韩先生长城汽车招聘经理',
          conversation_title: '韩先生长城汽车招聘经理',
          message_key: 'm2',
          index: 0,
          direction: 'incoming',
          text: '不好意思，不太合适哦',
          captured_at: '2026-12-08T02:00:00Z',
        }),
        '{broken json line',
      ].join('\n'),
      'utf8',
    );

    // ledger.json with mega-sidebar containing duplicate rejected + new email request + active CEO thread
    await writeFile(
      join(dir, 'ledger.json'),
      JSON.stringify({
        updatedAt: '2026-12-08T10:00:00Z',
        siteHealth: { status: 'restricted', reason: '访问受限', restrictedAt: '2026-12-08T19:04:01Z' },
        conversations: {
          '.chat-user:0:全部': {
            id: '.chat-user:0:全部',
            title: '全部',
            preview:
              '全部 未读 新招呼 仅沟通 更多 17:37 徐怡菲上海耀素创始人助理 谢谢！可以麻烦把过往项目经历（英文）一并发到邮箱吗？ 16:08 董女士美团HR 我们认真审阅了您的简历，但暂不完全匹配岗位情况。祝您在BOSS直聘找到更合适的机会！ 15:00 陈先生潜链科技CEO [送达] 不只是agent 经验 已经在开发 Harness Engineering 14:00 侯先生益海嘉里HR [已读] 你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢 滚动加载更多',
            updatedAt: '2026-12-08T10:00:00Z',
          },
        },
      }),
      'utf8',
    );

    // gate-decisions.jsonl + object store with high-ICP AI company
    await writeFile(
      join(objDir, 'snap-1.json'),
      JSON.stringify({
        url: 'https://www.zhipin.com/job_detail/abc.html',
        input: {
          title: 'AI Agent 架构师',
          company: '星云智能科技',
          location: '上海·浦东新区',
          companySize: '100-499人',
          stage: 'B轮',
          recruiterTitle: 'CTO',
          salaryText: '40-70K·15薪',
          jdRef: 'jd-1',
        },
      }),
      'utf8',
    );
    await writeFile(
      join(objDir, 'jd-1.json'),
      JSON.stringify('负责企业级 AI Agent 从 0→1 架构设计，主导 MCP / Workflow / Tool Calling 与 Evaluation 评估体系落地。'),
      'utf8',
    );
    await writeFile(
      join(dir, 'gate-decisions.jsonl'),
      JSON.stringify({
        decidedAt: '2026-12-08T08:00:00Z',
        allow: true,
        snapshotRef: 'snap-1',
        identityKey: '星云智能科技::aiagent架构师',
      }) + '\n',
      'utf8',
    );

    const res = await collectBossLeads({ bossDataDir: dir, includeIcpCompanies: true });
    assert.equal(res.readOnly, true);
    assert.equal(res.siteHealth.status, 'restricted');
    assert.equal(res.counts.warm_pricing_or_b2b, 1);
    assert.equal(res.counts.warm_resume_or_email, 1);
    assert.equal(res.counts.warm_engaged, 1);
    assert.equal(res.counts.rejected, 2);
    assert.equal(res.counts.cold_or_no_reply, 1);
    assert.equal(res.warmLeads.length, 3);
    assert.equal(res.warmLeads[0].classification, 'warm_pricing_or_b2b');
    assert.equal(res.warmLeads[1].classification, 'warm_resume_or_email');
    assert.equal(res.icpCompanies.length, 1);
    assert.equal(res.icpCompanies[0].company, '星云智能科技');
    assert.equal(res.icpCompanies[0].hasExecutiveRecruiter, true);
    assert.ok(res.icpCompanies[0].icpScore >= 80);
    assert.ok(res.icpCompanies[0].jdPainPoints.length >= 2);
    assert.ok(res.warnings.some((w) => w.includes('malformed')));

    // Missing directory must degrade gracefully with zero throw
    const emptyRes = await collectBossLeads({ bossDataDir: join(dir, 'nonexistent') });
    assert.equal(emptyRes.warmLeads.length, 0);
    assert.equal(emptyRes.icpCompanies.length, 0);
    assert.ok(emptyRes.warnings.length >= 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('XHS contact extraction & de-obfuscation + spam/bootcamp filtering + classification', () => {
  const contacts = extractContactsFromText(
    '简历请发 hr[at]acme-ai.com 或 talent#neuralforge.ai 或 jobs (at) agentlabs [dot] io，也可 ceo @ enterprise-ai . cn，加微：SonicLead88，忽略 demo@example.com 和 icon@2x.png',
  );
  assert.deepEqual(contacts.emails, [
    'hr@acme-ai.com',
    'talent@neuralforge.ai',
    'jobs@agentlabs.io',
    'ceo@enterprise-ai.cn',
  ]);
  assert.equal(contacts.wechatMentioned, true);
  assert.deepEqual(contacts.wechatHandles, ['SonicLead88']);

  // Spam / bootcamp filtering
  assert.equal(
    checkXhsSpamOrNonLead({
      title: '0基础学AI Agent训练营，评论区回复666免费领取资料包！',
      desc: '月入过万保就业',
    }).filtered,
    true,
  );
  assert.equal(
    checkXhsSpamOrNonLead({
      title: '26届求职求助：投了100份AI Agent简历被拒了求内推',
      desc: '本人求职，求各位大佬捞一捞',
    }).filtered,
    true,
  );
  assert.equal(
    checkXhsSpamOrNonLead({
      title: '上海 AI Agent 工程师急招（35-60K）',
      desc: '团队正在落地多智能体与 MCP 工具链，欢迎投递简历',
    }).filtered,
    false,
  );

  // Classification: company_b2b vs personal_ai_role
  const b2b = classifyXhsLead({
    title: '寻 AI 外包开发团队合作｜企业级 Agent 工作流定制',
    desc: '甲方有明确预算，寻找靠谱的企业 AI 落地顾问 / 技术合作团队承接 POC 交付',
    query: 'AI 外包 合作',
  });
  assert.equal(b2b.leadTrack, 'company_b2b');

  const role = classifyXhsLead({
    title: '急招 AI Agent 架构师 / 工程师 Base上海 40-70K',
    desc: '全职社招，负责智能体系统架构，简历直投邮箱',
    query: 'AI Agent 招聘',
  });
  assert.equal(role.leadTrack, 'personal_ai_role');

  // WB_DFT image extraction
  const urls = extractNoteImageUrls({
    image_list: [
      {
        url_pre: 'https://cdn.example.net/pre1.jpg',
        info_list: [
          { image_scene: 'WB_PRV', url: 'https://cdn.example.net/prv1.jpg' },
          { image_scene: 'WB_DFT', url: 'https://cdn.example.net/dft1.jpg' },
        ],
      },
      { url_default: 'https://cdn.example.net/fallback2.jpg' },
    ],
  });
  assert.deepEqual(urls, ['https://cdn.example.net/dft1.jpg', 'https://cdn.example.net/fallback2.jpg']);
});

test('XHS collector: mocked OCR extracts email embedded in carousel image, enforces 2-5s polite pacing & fails closed on CAPTCHA/risk', async () => {
  // 1. Happy path with mocked OCR extracting an image-only email + polite delay check
  const sleeps = [];
  const cliCalls = [];
  const res = await collectXhsLeads({
    queries: ['AI Agent 招聘', 'AI 外包 合作'],
    maxNotesPerQuery: 3,
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
    randomFn: () => 0.5, // 2000 + floor(0.5 * 3001) = 3500ms
    runXhsCli: async (args) => {
      cliCalls.push(args);
      if (args[0] === 'search' && args[1] === 'AI Agent 招聘') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              { id: 'note-spam', note_card: { display_title: 'AI Agent训练营0基础转行速成班', user: { nickname: '卖课号' } } },
              { id: 'note-ocr-1', xsec_token: 'tok1', note_card: { display_title: '上海AI Agent工程师直招，岗位详情看图', user: { nickname: '星途AI招聘' } } },
            ],
          },
        };
      }
      if (args[0] === 'search' && args[1] === 'AI 外包 合作') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              { id: 'note-b2b-1', xsec_token: 'tok2', note_card: { display_title: '寻找企业AI外包合作团队，有预算', user: { nickname: '甲方负责人' } } },
            ],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'note-ocr-1') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              {
                id: 'note-ocr-1',
                note_card: {
                  title: '上海AI Agent工程师直招，岗位详情看图',
                  desc: '公司：星途智能科技，急招 AI Agent 架构师，投递方式见配图！',
                  user: { nickname: '星途AI招聘' },
                  interact_info: { liked_count: '25', comment_count: '0' },
                  image_list: [
                    { info_list: [{ image_scene: 'WB_DFT', url: 'https://img.example.invalid/jd-card.jpg' }] },
                  ],
                },
              },
            ],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'note-b2b-1') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              {
                id: 'note-b2b-1',
                note_card: {
                  title: '寻找企业AI外包合作团队，有预算',
                  desc: '甲方寻 AI 落地咨询与工作流定制合作团队，欢迎私信或评论对接。',
                  user: { nickname: '甲方负责人' },
                  interact_info: { liked_count: '12', comment_count: '0' },
                  image_list: [],
                },
              },
            ],
          },
        };
      }
      return { ok: true, exitCode: 0, data: {} };
    },
    ocrRunner: async (urls) => {
      assert.deepEqual(urls, ['https://img.example.invalid/jd-card.jpg']);
      return {
        available: true,
        skipped: false,
        imagesProcessed: 1,
        texts: ['星途智能科技\nAI Agent 工程师 40-65K\n投递邮箱：recruit[at]xingtu-ai.com'],
        joinedText: '星途智能科技\nAI Agent 工程师 40-65K\n投递邮箱：recruit[at]xingtu-ai.com',
        warnings: [],
      };
    },
  });

  assert.equal(res.failClosed, false);
  assert.equal(res.xhsDmSupportedByCli, false);
  assert.equal(res.counts.filteredOut, 1); // note-spam pre-filtered before read!
  assert.equal(res.counts.notesRead, 2);
  assert.equal(res.counts.ocrImagesProcessed, 1);
  assert.equal(res.counts.ocrEmailHitCount, 1);
  assert.equal(res.leads.length, 2);
  assert.ok(sleeps.length >= 2);
  assert.ok(sleeps.every((ms) => ms >= 2000 && ms <= 5000));

  const ocrLead = res.leads.find((l) => l.noteId === 'note-ocr-1');
  assert.ok(ocrLead);
  assert.equal(ocrLead.leadTrack, 'personal_ai_role');
  assert.deepEqual(ocrLead.extractedEmails, ['recruit@xingtu-ai.com']);
  assert.deepEqual(ocrLead.emailsFromOcr, ['recruit@xingtu-ai.com']);

  const b2bLead = res.leads.find((l) => l.noteId === 'note-b2b-1');
  assert.ok(b2bLead);
  assert.equal(b2bLead.leadTrack, 'company_b2b');
  assert.deepEqual(b2bLead.extractedEmails, []);

  // 2. Fail-closed immediately on CAPTCHA / verification_required / 429 — ZERO subsequent calls!
  const failCalls = [];
  const fcRes = await collectXhsLeads({
    queries: ['AI Agent 招聘', 'AI 外包 合作'],
    maxNotesPerQuery: 5,
    skipOcr: true,
    sleepFn: async () => {},
    runXhsCli: async (args) => {
      failCalls.push(args);
      if (args[0] === 'search') {
        return {
          ok: true,
          exitCode: 0,
          data: {
            items: [
              { id: 'n1', note_card: { display_title: 'AI Agent 招聘' } },
              { id: 'n2', note_card: { display_title: 'AI 架构师 招聘' } },
            ],
          },
        };
      }
      if (args[0] === 'read' && args[1] === 'n1') {
        return {
          ok: false,
          exitCode: 1,
          errorCode: 'verification_required',
          errorMessage: '安全验证 / CAPTCHA required (461)',
        };
      }
      throw new Error(`Should have stopped fail-closed before calling: ${args.join(' ')}`);
    },
  });

  assert.equal(fcRes.failClosed, true);
  assert.match(fcRes.stoppedReason, /verification_required/);
  assert.equal(failCalls.length, 2); // Only search #1 + read n1; NEVER read n2 or search #2!

  // 3. Non-macOS OCR graceful fallback
  const fallbackOcr = await runMacOsVisionOcrOnImageUrls(['https://example.invalid/a.jpg'], {
    platform: 'linux',
  });
  assert.equal(fallbackOcr.available, false);
  assert.equal(fallbackOcr.imagesProcessed, 0);
  assert.ok(fallbackOcr.warnings.length === 1);
  assert.equal(computePoliteDelayMs(() => 0), 2000);
  assert.equal(computePoliteDelayMs(() => 0.999999), 5000);
  assert.equal(detectXhsFailClosed({ ok: false, errorCode: 'not_authenticated' }).failClosed, true);
  assert.equal(detectXhsFailClosed({ ok: false, stderr: 'HTTP 429 Too Many Requests' }).failClosed, true);
});

test('End-to-end MDNCompany Tier-2 payload formatting, dedupe, PII guard & ZERO auto-send invariant', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'mdn-social-e2e-'));
  try {
    const outJson = join(outDir, 'leads.json');
    const outMd = join(outDir, 'leads.md');

    const gatewayCalls = [];
    const mockFetch = async (url, init) => {
      gatewayCalls.push({ url: String(url), method: init?.method || 'GET', body: init?.body });
      if (String(url).endsWith('/health')) {
        return { status: 200, text: async () => JSON.stringify({ status: 'ok' }) };
      }
      if (String(url).endsWith('/ontology/query')) {
        const req = JSON.parse(init.body);
        if (req.query.type === 'Organization') {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [{ ref: { type: 'Organization', id: 'org-xingtu' }, properties: { id: 'org-xingtu', name: '星途智能科技' } }],
              }),
          };
        }
        return { status: 200, text: async () => JSON.stringify({ items: [] }) };
      }
      throw new Error(`Unexpected gateway write in dry-run: ${url}`);
    };

    const report = await collectSocialJobLeads({
      mode: 'dry-run',
      channels: ['boss', 'xhs'],
      gatewayUrl: 'http://127.0.0.1:4780',
      gatewayExplicit: true,
      token: 'test-token-not-real',
      fetchImpl: mockFetch,
      outputJsonPath: outJson,
      outputMdPath: outMd,
      bossCollector: async () => ({
        channel: 'boss_zhipin',
        readOnly: true,
        siteHealth: { status: 'restricted', reason: '访问受限' },
        counts: { totalThreadsScanned: 2, warm_pricing_or_b2b: 1, warm_resume_or_email: 0, warm_engaged: 0, rejected: 1, cold_or_no_reply: 0 },
        warmLeads: [
          {
            sourceChannel: 'boss_zhipin',
            conversationKey: '王明珠观缪AD',
            conversationTitle: '王明珠观缪AD',
            company: '观缪',
            recruiterTitle: 'AD',
            classification: 'warm_pricing_or_b2b',
            priority: 'high',
            leadTrack: 'company_b2b',
            reason: 'Incoming pricing inquiry',
            latestAt: '2026-12-08T05:00:00Z',
            extractedEmails: [],
            wechatShared: false,
            wechatHandles: [],
            lastMessageSnippet: '你这边的收费大概是怎样的',
          },
        ],
        icpCompanies: [],
        warnings: [],
      }),
      xhsCollector: async () => ({
        channel: 'xiaohongshu',
        readOnly: true,
        xhsDmSupportedByCli: false,
        failClosed: false,
        stoppedReason: null,
        counts: {
          queriesExecuted: 1,
          notesScanned: 2,
          notesRead: 2,
          commentsFetched: 0,
          ocrImagesProcessed: 1,
          ocrEmailHitCount: 1,
          qualifiedLeads: 2,
          company_b2b: 1,
          personal_ai_role: 1,
          withEmail: 1,
          filteredOut: 0,
        },
        leads: [
          {
            sourceChannel: 'xiaohongshu',
            noteId: 'note-role-1',
            noteUrl: 'https://www.xiaohongshu.com/explore/note-role-1',
            title: 'AI Agent 架构师招聘',
            author: '星途HR',
            company: '星途智能科技',
            roleOrNeed: 'AI Agent 架构师',
            leadTrack: 'personal_ai_role',
            confidence: 88,
            classificationReason: 'role match',
            extractedEmails: ['recruit@xingtu-ai.com'],
            emailsFromOcr: ['recruit@xingtu-ai.com'],
            wechatMentioned: false,
            wechatHandles: [],
          },
          {
            sourceChannel: 'xiaohongshu',
            noteId: 'note-b2b-noemail',
            noteUrl: 'https://www.xiaohongshu.com/explore/note-b2b-noemail',
            title: '寻找企业AI外包合作团队',
            author: '某甲方',
            company: '云帆数科',
            roleOrNeed: '企业AI外包合作',
            leadTrack: 'company_b2b',
            confidence: 85,
            classificationReason: 'b2b match',
            extractedEmails: [],
            emailsFromOcr: [],
            wechatMentioned: true,
            wechatHandles: ['YunFanAI2026'],
          },
        ],
        warnings: [],
      }),
    });

    assert.equal(report.status, 'ok');
    assert.equal(report.governance.tier, 'tier2_hitl');
    assert.equal(report.governance.autoSendEnabled, false);
    assert.equal(report.governance.bossNetworkRequests, 0);
    assert.equal(report.governance.xhsDmSupportedByCli, false);
    assert.equal(report.gatewayConnected, true);
    assert.equal(report.appliedActions.length, 0);
    assert.equal(report.leads.length, 3);

    // Every single lead MUST be strictly Tier-2 draft with autoSend=false & pass PII guard
    for (const lead of report.leads) {
      const disp = lead.payloads.externalDispatchDraft;
      assert.equal(disp.governanceTier, 'tier2_hitl');
      assert.equal(disp.status, 'draft');
      assert.equal(disp.autoSend, false);
      assert.equal(disp.requiresHumanApproval, true);
      assert.notEqual(disp.operation, 'mail_send');
      assert.notEqual(disp.operation, 'im_send');
    }

    // Verify Boss B2B lead uses ManDoNothing / Operation Front intro & manual_boss_reply
    const bossLead = report.leads.find((l) => l.sourceChannel === 'boss_zhipin');
    assert.equal(bossLead.outreachChannel, 'manual_boss_reply');
    assert.match(bossLead.payloads.proposeOutreachFollowUp.draftBody, /ManDoNothing/);
    assert.match(bossLead.payloads.proposeOutreachFollowUp.draftBody, /Operation Front/);

    // Verify XHS email lead matched existing MDN Organization + noted missing CV PDF path + masked email
    const xhsEmailLead = report.leads.find((l) => l.noteUrl?.includes('note-role-1'));
    assert.equal(xhsEmailLead.outreachChannel, 'email');
    assert.equal(xhsEmailLead.matchedOrganizationId, 'org-xingtu');
    assert.equal(xhsEmailLead.dedupeStatus, 'matched_existing_org');
    assert.match(xhsEmailLead.cvAttachmentNotice, /PDF CV 路径尚未配置/);
    assert.deepEqual(xhsEmailLead.contactsSummary.emailsFromOcrMasked, [maskEmailForSanitizedReport('recruit@xingtu-ai.com')]);

    // Verify XHS non-email lead routes to manual_xhs_dm_or_comment and explicitly states CLI lacks web DM
    const xhsManualLead = report.leads.find((l) => l.noteUrl?.includes('note-b2b-noemail'));
    assert.equal(xhsManualLead.outreachChannel, 'manual_xhs_dm_or_comment');
    assert.match(xhsManualLead.channelNotice, /不支持小红书网页私信/);

    // Verify zero PII leakage in written JSON and Markdown files
    const jsonContent = await readFile(outJson, 'utf8');
    const mdContent = await readFile(outMd, 'utf8');
    assertNoSensitiveLeakage(JSON.parse(jsonContent), 'written_json_report');
    assertNoSensitiveLeakage(mdContent, 'written_md_report');
    assert.ok(!jsonContent.includes('recruit@xingtu-ai.com'));
    assert.ok(!jsonContent.includes('YunFanAI2026'));

    // Verify gateway was ONLY queried read-only (zero /ontology/actions calls in dry-run)
    assert.ok(gatewayCalls.every((c) => !c.url.includes('/ontology/actions')));

    // Verify CLI parser defaults & flags
    const parsed = parseCliArgs(['--channels', 'boss,xhs', '--max-notes-per-query', '5', '--skip-ocr', '--no-include-icp-companies']);
    assert.equal(parsed.mode, 'dry-run');
    assert.deepEqual(parsed.channels, ['boss', 'xhs']);
    assert.equal(parsed.maxNotesPerQuery, 5);
    assert.equal(parsed.skipOcr, true);
    assert.equal(parsed.includeIcpCompanies, false);

    // Direct helper smoke check
    const rawDraft = buildOutreachDraft({
      sourceChannel: 'xiaohongshu',
      leadTrack: 'personal_ai_role',
      company: 'TestCo',
      roleOrNeed: 'AI Agent Engineer',
      extractedEmails: ['hr@testco.ai'],
    });
    assert.equal(rawDraft.autoSend, false);
    assert.equal(rawDraft.outreachChannel, 'email');
    assert.ok(parseMegaSidebarPreview('10:00 张三测试公司CEO [已读] 可以合作').length === 1);
    const singlePayload = buildMdnLeadPayloads({
      sourceChannel: 'xiaohongshu',
      leadKind: 'xhs_post',
      noteId: 'abc',
      company: 'TestCo',
      roleOrNeed: 'AI Agent',
      leadTrack: 'company_b2b',
      extractedEmails: [],
    });
    assert.equal(singlePayload.payloads.externalDispatchDraft.governanceTier, 'tier2_hitl');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('Offline dry-run makes ZERO gateway requests; opt-in --apply stages only SubmitCrmSalesSignal and skips existing intake duplicates', async () => {
  // 1. Offline dry-run must never touch gateway/fetch
  const offlineReport = await collectSocialJobLeads({
    mode: 'dry-run',
    channels: ['boss'],
    fetchImpl: async () => {
      throw new Error('Default dry-run must not perform any HTTP requests to MDNCompany gateway');
    },
    bossCollector: async () => ({
      channel: 'boss_zhipin',
      readOnly: true,
      counts: { totalThreadsScanned: 1, warm_pricing_or_b2b: 1, warm_resume_or_email: 0, warm_engaged: 0, rejected: 0, cold_or_no_reply: 0 },
      warmLeads: [
        {
          sourceChannel: 'boss_zhipin',
          conversationKey: '测试公司CEO',
          conversationTitle: '测试公司CEO',
          company: '测试公司',
          recruiterTitle: 'CEO',
          classification: 'warm_pricing_or_b2b',
          priority: 'high',
          leadTrack: 'company_b2b',
          reason: 'pricing',
          extractedEmails: [],
          wechatShared: false,
          wechatHandles: [],
          lastMessageSnippet: '报价多少',
        },
      ],
      icpCompanies: [],
      warnings: [],
    }),
  });
  assert.equal(offlineReport.gatewayConnected, false);
  assert.equal(offlineReport.leads.length, 1);

  // 2. Opt-in --apply stages ONLY SubmitCrmSalesSignal for matched orgs & skips duplicates
  const existingSourceId = buildMdnLeadPayloads({
    sourceChannel: 'boss_zhipin',
    leadKind: 'boss_warm_reply',
    conversationKey: '重复客户CEO',
    conversationTitle: '重复客户CEO',
    company: '重复客户',
    leadTrack: 'company_b2b',
    extractedEmails: [],
  }).sourceId;

  const invokedActions = [];
  const applyReport = await collectSocialJobLeads({
    mode: 'apply',
    channels: ['boss'],
    gatewayUrl: 'http://127.0.0.1:4780',
    gatewayExplicit: true,
    token: 'test-token-apply',
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/health')) return { status: 200, text: async () => '{"status":"ok"}' };
      if (String(url).endsWith('/ontology/query')) {
        const q = JSON.parse(init.body).query;
        if (q.type === 'Organization') {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [
                  { ref: { type: 'Organization', id: 'org-matched' }, properties: { id: 'org-matched', name: '测试公司' } },
                  { ref: { type: 'Organization', id: 'org-dup' }, properties: { id: 'org-dup', name: '重复客户' } },
                ],
              }),
          };
        }
        if (q.type === 'CommunicationIntake') {
          return {
            status: 200,
            text: async () =>
              JSON.stringify({
                items: [{ ref: { type: 'CommunicationIntake', id: 'ci-1' }, properties: { sourceId: existingSourceId } }],
              }),
          };
        }
        return { status: 200, text: async () => '{"items":[]}' };
      }
      if (String(url).endsWith('/ontology/actions')) {
        const body = JSON.parse(init.body);
        invokedActions.push(body);
        return { status: 200, text: async () => '{"type":"Evidence","id":"ev-1"}' };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    bossCollector: async () => ({
      channel: 'boss_zhipin',
      readOnly: true,
      counts: { totalThreadsScanned: 2, warm_pricing_or_b2b: 2, warm_resume_or_email: 0, warm_engaged: 0, rejected: 0, cold_or_no_reply: 0 },
      warmLeads: [
        {
          sourceChannel: 'boss_zhipin',
          conversationKey: '测试公司CEO',
          conversationTitle: '测试公司CEO',
          company: '测试公司',
          recruiterTitle: 'CEO',
          classification: 'warm_pricing_or_b2b',
          priority: 'high',
          leadTrack: 'company_b2b',
          reason: 'pricing',
          extractedEmails: [],
          wechatShared: false,
          wechatHandles: [],
          lastMessageSnippet: '报价多少',
        },
        {
          sourceChannel: 'boss_zhipin',
          conversationKey: '重复客户CEO',
          conversationTitle: '重复客户CEO',
          company: '重复客户',
          recruiterTitle: 'CEO',
          classification: 'warm_pricing_or_b2b',
          priority: 'high',
          leadTrack: 'company_b2b',
          reason: 'pricing',
          extractedEmails: [],
          wechatShared: false,
          wechatHandles: [],
          lastMessageSnippet: '报价多少',
        },
      ],
      icpCompanies: [],
      warnings: [],
    }),
  });

  assert.equal(applyReport.appliedActions.length, 1);
  assert.equal(invokedActions.length, 1);
  assert.equal(invokedActions[0].action, 'SubmitCrmSalesSignal');
  assert.equal(applyReport.appliedActions[0].autoSent, false);

  // Regression guards from live dry-run inspection:
  // 1. Both occurrences of shared Boss WeChat ID are redacted
  const redacted = desensitizeLeadText('AIXKDZMM 顾先生的微信号 AIXKDZMM 复制微信号', 200, '', ['AIXKDZMM']);
  assert.ok(!redacted.includes('AIXKDZMM'), `Expected WeChat handle fully redacted, got: ${redacted}`);
  // 2. 2-char Chinese name before city prefix does not clip city name
  assert.equal(parseBossConversationTitle('杨晨上海有色网招聘者').companyHint, '上海有色网');
  assert.equal(parseBossConversationTitle('李冉海南中安赋集团招聘者').companyHint, '海南中安赋集团');
  // 3. Outsourcing buyer query classifies as company_b2b
  assert.equal(
    classifyXhsLead({ title: '求推荐可以承接AI项目的公司或个人外包', desc: '有实际项目外包预算', query: 'AI 外包 合作' }).leadTrack,
    'company_b2b',
  );
});
