import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { register } from '../implementation.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers } = register();
const ref = (type, id) => ({ type, id });
const AT = '2026-12-01T08:00:00.000Z';

const minutesEvidence = (id, extra = {}) => ({
  type: 'Evidence',
  id,
  properties: {
    id,
    name: '周会纪要',
    kind: 'meeting_minutes',
    sourceRef: `minutes:${id}`,
    sourceVersion: 'v1',
    occurredAt: AT,
    recordedAt: AT,
    sourceSystem: 'feishu_minutes',
    ...extra,
  },
});
const ownerPerson = { type: 'Person', id: 'person-sonic', properties: { id: 'person-sonic', name: 'Sonic' } };

test('会后跟进写入 followThroughSummary，不改 notes', async () => {
  const { context, objects } = makeFakeContext({
    objects: [minutesEvidence('ev-min-abc', { notes: '原始纪要' }), ownerPerson],
  });
  await handlers.get('ProposePostMeetingFollowThrough')({
    evidence: ref('Evidence', 'ev-min-abc'),
    followThroughSummary: '下周发方案',
    recapSubject: '会议纪要确认',
    recapBody: '请确认以下纪要与下一步。',
  }, context);
  const evidence = objects.get('Evidence/ev-min-abc').properties;
  assert.equal(evidence.notes, '原始纪要');
  assert.equal(evidence.followThroughSummary, '下周发方案');
  assert.equal(evidence.meetingFollowThroughStatus, 'proposed');
});

test('会前简报与会后上下文读取独立摘要并兼容历史纪要', async () => {
  const org = organization('org-brief', { name: '测试组织' });
  const rows = [
    minutesEvidence('ev-min-current'),
    minutesEvidence('ev-min-short', { name: '近期会议', notes: '原始纪要', followThroughSummary: '下周发方案' }),
    minutesEvidence('ev-min-empty', { name: '项目会', followThroughSummary: '本周确认预算' }),
    minutesEvidence('ev-min-legacy', { name: '历史会议', notes: '[AIP 会后跟进提案] 等待确认排期' }),
    minutesEvidence('ev-min-both', { name: '重复摘要', notes: '原纪要\n\n[AIP 会后跟进提案] 补发交付清单', followThroughSummary: '补发交付清单' }),
  ];
  const organizationRef = ref('Organization', org.id);
  const { context } = makeFakeContext({
    objects: [org, ...rows],
    links: rows.map(row => ({
      type: 'EvidenceOrganization', from: ref('Evidence', row.id), to: organizationRef,
    })),
  });
  const brief = await handlers.get('GeneratePreMeetingBrief')({ organization: organizationRef }, context);
  const follow = await handlers.get('GetMeetingFollowThroughContext')({ evidence: ref('Evidence', rows[0].id) }, context);
  assert.deepEqual(follow.recentOrgEvidence, brief.recentEvidence.filter(e => e.id !== rows[0].id));
  assert.equal(follow.recentOrgEvidence[0].notes, '原始纪要');
  assert.equal(follow.recentOrgEvidence[0].followThroughSummary, '下周发方案');
  assert.equal(follow.recentOrgEvidence[1].followThroughSummary, '本周确认预算');
  assert.match(brief.markdown, /原始纪要；\[会后跟进\] 下周发方案/);
  assert.match(brief.markdown, /项目会\*\*：\[会后跟进\] 本周确认预算/);
  assert.match(brief.markdown, /\[AIP 会后跟进提案\] 等待确认排期/);
  assert.equal(follow.recentOrgEvidence.find(e => e.id === 'ev-min-both').notes, '原纪要');
  assert.equal(brief.markdown.match(/补发交付清单/g)?.length, 1);
});

test('确认制作简报的 CLI 将独立摘要送入物料需求且只拼接一次', async t => {
  const home = await mkdtemp(join(tmpdir(), 'forge-brief-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(join(home, 'tokens.json'), JSON.stringify({ tokens: { operator: { token: 'synthetic' } } }));
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push(body);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body.function === 'GeneratePreMeetingBrief' ? {
      organization: { name: '测试组织' },
      markdown: '测试简报',
      recentEvidence: [
        { name: '近期会议', notes: '', followThroughSummary: '本周确认预算' },
        { name: '历史会议', notes: '[AIP 会后跟进提案] 补发交付清单', followThroughSummary: '补发交付清单' },
      ],
    } : { id: 'synthetic' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const script = fileURLToPath(new URL('../sync/run-pre-meeting-brief.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--confirm-deck', 'org-brief', '--apply'], {
    env: { MDN_COMPANY_HOME: home, MDN_GATEWAY_URL: `http://127.0.0.1:${server.address().port}` },
    timeout: 10_000,
  });
  assert.equal(JSON.parse(stdout).mode, 'apply-confirm-deck');
  const painPoints = calls.find(call => call.action === 'RequestSalesCollateral').input.painPointsSummary;
  assert.match(painPoints, /近期会议：\[会后跟进\] 本周确认预算/);
  assert.equal(painPoints.match(/补发交付清单/g)?.length, 1);
});

test('巡检只给 unknown 或 noindex_intended，不回写 lastCrawlAt 与 deployedSha', async () => {
  const { crawlSiteInventory, siteCrawlIndexStatus, SITE_CRAWL_HEADERS } = await import('../sync/extract-seo-geo-inputs.mjs');
  assert.equal(siteCrawlIndexStatus({ noindex: true }), 'noindex_intended');
  assert.equal(siteCrawlIndexStatus({ noindex: false }), 'unknown');
  assert.ok(!SITE_CRAWL_HEADERS.includes('lastCrawlAt'));
  assert.ok(!SITE_CRAWL_HEADERS.includes('deployedSha'));

  const url = 'https://www.mandonothing.com/en/';
  const fetcher = async target => (String(target).endsWith('/sitemap.xml')
    ? new Response(`<urlset><url><loc>${url}</loc></url></urlset>`)
    : new Response(`<html><head><title>Home</title><link rel="canonical" href="${url}"></head><body></body></html>`));
  const { rows } = await crawlSiteInventory({
    siteUrl: 'https://www.mandonothing.com/',
    existingWebPages: [{
      properties: {
        id: 'page-en-home', url, path: '/en/', locale: 'en', name: 'Home', pageRole: 'home',
        contentIdentity: 'brand_overview', indexStatus: 'indexed', lastCrawlAt: AT, deployedSha: 'abc1234def',
      },
    }],
    fetcher,
    now: new Date('2026-12-11T00:00:00.000Z'),
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].indexStatus, 'unknown');
  assert.ok(!Object.hasOwn(rows[0], 'lastCrawlAt'));
  assert.ok(!Object.hasOwn(rows[0], 'deployedSha'));
});

test('部署回读的 SHA 由 MDN 负责：巡检不映射，回读写入页面与假设', async () => {
  const { fieldOwner } = await import('../implementation.mjs');
  assert.deepEqual(fieldOwner('WebPage', 'deployedSha'), { kind: 'mdn' });
  assert.deepEqual(fieldOwner('WebPage', 'lastCrawlAt'), { kind: 'source', writer: 'WebPageGscSyncSource' });

  const sha = '8d72c3ddaa5817634bc9bfdf0816655e750c2890';
  const { context, objects } = makeFakeContext({
    objects: [
      { type: 'GrowthHypothesis', id: 'hyp-1', revision: 3, properties: { id: 'hyp-1', name: '假设', stage: 'pr_merged' } },
      { type: 'WebPage', id: 'page-en-home', properties: { id: 'page-en-home', path: '/en/', deployedSha: '1111111aaaa' } },
    ],
    links: [{ type: 'GrowthHypothesisTargetPage', from: ref('GrowthHypothesis', 'hyp-1'), to: ref('WebPage', 'page-en-home') }],
  });
  await handlers.get('ConfirmWebPageDeployment')({
    hypothesis: ref('GrowthHypothesis', 'hyp-1'),
    expectedRevision: 3,
    deploymentEvidenceRef: 'https://example.invalid/deploy/1',
    deployedSha: sha,
    deployedAt: AT,
  }, context);
  assert.equal(objects.get('GrowthHypothesis/hyp-1').properties.deployedSha, sha);
  assert.equal(objects.get('GrowthHypothesis/hyp-1').properties.stage, 'deployed');
  assert.equal(objects.get('WebPage/page-en-home').properties.deployedSha, sha);
});

const organization = (id, properties) => ({ type: 'Organization', id, properties: { id, confirmationState: 'confirmed', ...properties } });
const mergeDecision = { type: 'Decision', id: 'dec-merge', properties: { id: 'dec-merge', name: '合并', status: 'decided' } };

test('合并到 CRM 组织只写 mergedAliases', async () => {
  const { context, objects } = makeFakeContext({
    objects: [
      organization('org-acc_1', { name: 'Acc One', aliases: ['A', 'Old', 'Prior'], mergedAliases: ['Prior'], orgRole: 'client' }),
      organization('org-old', { name: 'Old', aliases: ['O2', 'Acc One'], mergedAliases: ['O2', 'Older'], orgRole: 'partner', partnerType: 'channel' }),
      mergeDecision,
    ],
  });
  await handlers.get('MergeOrganizations')({
    sourceOrganization: ref('Organization', 'org-old'),
    sourceExpectedRevision: 1,
    targetOrganization: ref('Organization', 'org-acc_1'),
    targetExpectedRevision: 1,
    decision: ref('Decision', 'dec-merge'),
  }, context);
  const target = objects.get('Organization/org-acc_1').properties;
  assert.deepEqual(target.mergedAliases, ['O2', 'Old', 'Older', 'Prior']);
  assert.deepEqual(target.aliases, ['A', 'Old', 'Prior']);
  assert.equal(target.orgRole, 'client');
  assert.equal(target.partnerType, undefined);
  assert.equal(objects.get('Organization/org-old').properties.confirmationState, 'superseded');
  const { matchFoundryEntity } = await import('../sync/collect-comm-intake.mjs');
  const organizations = [
    { ref: ref('Organization', 'org-acc_1'), properties: { ...target, aliases: ['A'] } },
    objects.get('Organization/org-old'),
  ];
  for (const peerName of ['Old', 'Prior']) {
    assert.equal(matchFoundryEntity({ peerName }, { organizations }).matchedOrganization?.ref.id, 'org-acc_1');
  }
});

test('合并到 MDN 组织仍合并角色', async () => {
  const { context, objects } = makeFakeContext({
    objects: [
      organization('org-acme', { name: 'Acme', aliases: ['ACM'], orgRole: 'client' }),
      organization('org-acme-partner', { name: 'Acme Partner', orgRole: 'partner', partnerType: 'channel' }),
      mergeDecision,
    ],
  });
  await handlers.get('MergeOrganizations')({
    sourceOrganization: ref('Organization', 'org-acme-partner'),
    sourceExpectedRevision: 1,
    targetOrganization: ref('Organization', 'org-acme'),
    targetExpectedRevision: 1,
    decision: ref('Decision', 'dec-merge'),
  }, context);
  const target = objects.get('Organization/org-acme').properties;
  assert.equal(target.orgRole, 'mixed');
  assert.equal(target.partnerType, 'channel');
  assert.deepEqual(target.mergedAliases, ['Acme Partner']);
  assert.deepEqual(target.aliases, ['ACM']);
});

test('UpdateOrganizationProfile 可维护 mergedAliases', async () => {
  const { context, objects } = makeFakeContext({ objects: [organization('org-acc_2', { name: 'Two', aliases: ['T'] })] });
  await handlers.get('UpdateOrganizationProfile')({
    organization: ref('Organization', 'org-acc_2'),
    expectedRevision: 1,
    mergedAliases: ['Two Old', 'Ex', 'Ex'],
  }, context);
  assert.deepEqual(objects.get('Organization/org-acc_2').properties.mergedAliases, ['Ex', 'Two Old']);
  const { ontology } = await import('../ontology.mjs');
  const fn = ontology.functionTypes.find(item => item.apiName === 'UpdateOrganizationProfile');
  const action = ontology.actionTypes.find(item => item.apiName === 'UpdateOrganizationProfile');
  for (const schema of [fn.parameters ?? fn.input, action.parameters]) {
    assert.equal(schema.properties.mergedAliases?.type, 'array', 'UpdateOrganizationProfile 应接受 mergedAliases');
  }
});

test('organizationNames 包含 mergedAliases', async () => {
  const { organizationNames } = await import('../sync/organization-names.mjs');
  const properties = { name: 'Acme', legalName: 'Acme Ltd', aliases: ['ACM', 'Acme', ''], mergedAliases: ['Old', 'ACM'] };
  assert.deepEqual(organizationNames(properties), ['Acme', 'ACM', 'Old']);
  assert.deepEqual(organizationNames(properties, { includeLegalName: true }), ['Acme', 'Acme Ltd', 'ACM', 'Old']);
  assert.deepEqual(organizationNames({}), []);
});

test('同步脚本只通过 organizationNames 读组织别名', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../sync/', import.meta.url);
  // organization-names 是读取函数本身；sync-crm-state 写 CRM 的别名；extract-pipeline-inputs 原样转存 CRM 数据行，不做名称匹配。
  const exempt = new Set(['organization-names.mjs', 'sync-crm-state.mjs', 'extract-pipeline-inputs.mjs']);
  const offenders = readdirSync(dir)
    .filter(file => file.endsWith('.mjs') && !file.endsWith('.test.mjs') && !file.startsWith('verify-') && !exempt.has(file))
    .filter(file => /\.aliases\b/.test(readFileSync(new URL(file, dir), 'utf8')));
  assert.deepEqual(offenders, []);
});

const scheduleEvent = (id, properties = {}) => ({
  type: 'ScheduleEvent',
  id,
  properties: {
    id,
    name: '周会',
    eventKind: 'internal_meeting',
    status: 'confirmed',
    startAt: '2026-12-20T10:00:00+08:00',
    endAt: '2026-12-20T11:00:00+08:00',
    sourceChannel: 'feishu_calendar',
    externalCalendarProvider: 'feishu_primary',
    externalCalendarEventId: 'cal-evt-1',
    calendarSyncState: 'synced',
    dataScope: 'company_internal',
    dedupeKey: `k-${id}`,
    confirmationState: 'confirmed',
    ...properties,
  },
});
const rescheduleInput = (id, extra = {}) => ({
  scheduleEvent: ref('ScheduleEvent', id),
  startAt: '2026-12-21T10:00:00+08:00',
  endAt: '2026-12-21T11:00:00+08:00',
  reason: '对方改到周一',
  ownerPerson: ref('Person', 'person-sonic'),
  ...extra,
});
const dispatchesOf = objects =>
  [...objects.values()].filter(row => row.ref.type === 'ExternalDispatch').map(row => row.properties);
const reschedule = async (event, extra) => {
  const fake = makeFakeContext({ objects: [event, ownerPerson] });
  const effects = [];
  fake.context.deferEffect = effect => effects.push(effect);
  const result = await handlers.get('RequestScheduleEventReschedule')(rescheduleInput(event.id, extra), fake.context);
  return { ...fake, effects, result };
};

test('内部行程改期自动发送日历更新', async () => {
  const { objects, effects, result } = await reschedule(scheduleEvent('sched-1'));
  const [dispatch] = dispatchesOf(objects);
  assert.equal(result.type, 'ExternalDispatch');
  assert.equal(dispatch.id, result.id);
  assert.equal(dispatch.operation, 'calendar_update');
  assert.equal(dispatch.connector, 'feishu_calendar');
  assert.equal(dispatch.governanceTier, 'tier1_auto');
  assert.deepEqual(JSON.parse(dispatch.payloadJson), {
    eventId: 'cal-evt-1',
    startAt: '2026-12-21T10:00:00+08:00',
    endAt: '2026-12-21T11:00:00+08:00',
  });
  assert.equal(effects.length, 1);
  assert.equal(effects[0].payload.args.eventId, 'cal-evt-1');
  assert.equal(objects.get('ScheduleEvent/sched-1').properties.startAt, '2026-12-20T10:00:00+08:00');
});

test('客户会议改期先审批', async () => {
  const { objects, effects } = await reschedule(
    scheduleEvent('sched-2', { eventKind: 'client_meeting', externalCalendarProvider: 'google_primary' }),
  );
  const [dispatch] = dispatchesOf(objects);
  assert.equal(dispatch.governanceTier, 'tier2_hitl');
  assert.equal(dispatch.status, 'pending_approval');
  assert.equal(dispatch.connector, 'gws_calendar');
  assert.equal(effects.length, 0);
});

test('匹配到客户组织的内部行程改期也先审批', async () => {
  const { objects, effects } = await reschedule(scheduleEvent('sched-4', { matchedOrganizationId: 'org-acc_1' }));
  assert.equal(dispatchesOf(objects)[0].governanceTier, 'tier2_hitl');
  assert.equal(effects.length, 0);
});

test('没有日历事件的行程不能改期', async () => {
  await assert.rejects(
    reschedule(scheduleEvent('sched-3', { externalCalendarEventId: undefined })),
    { message: '该行程还没有对应的日历事件，不能改期；请先在日历中创建，或等待日历同步。' },
  );
  await assert.rejects(
    reschedule(scheduleEvent('sched-5', { status: 'completed' })),
    { message: '已完成或已取消的行程不能改期。' },
  );
});

const T0 = { startAt: '2026-12-20T10:00:00+08:00', endAt: '2026-12-20T11:00:00+08:00' };
const T1 = { startAt: '2026-12-21T10:00:00+08:00', endAt: '2026-12-21T11:00:00+08:00' };
/** 在同一张图上连续改期；thenStatus 模拟外发单之后的结局（已发送、失败、被驳回）。 */
const rescheduleSequence = async (event, steps) => {
  let objects = [event, ownerPerson];
  let links = [];
  const runs = [];
  for (const { thenStatus, ...time } of steps) {
    const fake = makeFakeContext({ objects, links });
    const effects = [];
    fake.context.deferEffect = effect => effects.push(effect);
    const result = await handlers.get('RequestScheduleEventReschedule')(rescheduleInput(event.id, time), fake.context);
    if (thenStatus) fake.objects.get(`ExternalDispatch/${result.id}`).properties.status = thenStatus;
    objects = [...fake.objects.values()].map(row => ({ ...row.ref, properties: row.properties, revision: row.revision }));
    links = fake.links;
    runs.push({ result, effects });
  }
  return { runs, dispatches: objects.filter(row => row.type === 'ExternalDispatch').map(row => row.properties) };
};

test('被驳回或失败的改期可以再次申请同一时间', async () => {
  const rejected = await rescheduleSequence(scheduleEvent('sched-6', { eventKind: 'client_meeting' }), [
    { ...T1, thenStatus: 'rejected' },
    T1,
  ]);
  assert.equal(rejected.dispatches.length, 2);
  assert.notEqual(rejected.runs[1].result.id, rejected.runs[0].result.id);
  assert.equal(rejected.dispatches.find(row => row.id === rejected.runs[1].result.id).status, 'pending_approval');

  const failed = await rescheduleSequence(scheduleEvent('sched-7'), [{ ...T1, thenStatus: 'failed' }, T1]);
  assert.equal(failed.dispatches.length, 2);
  assert.equal(failed.runs[1].effects.length, 1);
});

test('改回原时间后再改期仍会发送日历更新', async () => {
  const { runs, dispatches } = await rescheduleSequence(scheduleEvent('sched-8'), [
    { ...T1, thenStatus: 'dispatched' },
    { ...T0, thenStatus: 'dispatched' },
    T1,
  ]);
  assert.equal(dispatches.length, 3);
  assert.equal(runs[2].effects.length, 1);
  assert.equal(runs[2].effects[0].payload.args.startAt, T1.startAt);
});

test('审批中或排队中的同一改期不重复创建', async () => {
  const pending = await rescheduleSequence(scheduleEvent('sched-9', { eventKind: 'client_meeting' }), [T1, T1]);
  assert.equal(pending.dispatches.length, 1);
  assert.equal(pending.runs[1].result.id, pending.runs[0].result.id);

  const queued = await rescheduleSequence(scheduleEvent('sched-10'), [T1, T1]);
  assert.equal(queued.dispatches.length, 1);
  assert.equal(queued.runs[1].effects.length, 0);
});

const linkedScheduleRow = {
  id: 'sched-1',
  ref: ref('ScheduleEvent', 'sched-1'),
  revision: 3,
  status: 'confirmed',
  name: '周会',
  eventKind: 'internal_meeting',
  agendaSummary: '原议程',
  dataScope: 'company_internal',
  dedupeKey: 'k-sched-1',
  ownerPersonRef: ref('Person', 'person-sonic'),
  externalCalendarEventId: 'cal-evt-1',
};
const scheduleMutation = (operation, extra = {}) => ({
  operation,
  scope: 'company',
  targetCalendarEventId: 'cal-evt-1',
  targetSummary: '[公司] 周会',
  title: '周会',
  calendarSummary: '[公司] 周会',
  startAt: '2026-12-21T10:00:00+08:00',
  endAt: '2026-12-21T11:00:00+08:00',
  sourceChannel: 'feishu_im',
  reason: '对方改到周一',
  ...extra,
});

test('同步脚本改期只发日历更新', async () => {
  const { planScheduleMutationActions } = await import('../sync/sync-schedules.mjs');
  const planned = planScheduleMutationActions(scheduleMutation('reschedule'), linkedScheduleRow, { calendarId: 'company-calendar' });
  assert.deepEqual(planned.map(item => item.action), ['RequestScheduleEventReschedule']);
  assert.deepEqual(planned[0].input.scheduleEvent, linkedScheduleRow.ref);
  assert.equal(planned[0].input.startAt, '2026-12-21T10:00:00+08:00');
  assert.equal(planned[0].input.endAt, '2026-12-21T11:00:00+08:00');
  assert.equal(planned[0].input.calendarId, 'company-calendar');
  const { effects, objects } = await reschedule(scheduleEvent(linkedScheduleRow.id), planned[0].input);
  assert.equal(JSON.parse(dispatchesOf(objects)[0].payloadJson).calendarId, 'company-calendar');
  assert.equal(effects[0].payload.args.calendarId, 'company-calendar');
  const { ontology } = await import('../ontology.mjs');
  for (const types of [ontology.actionTypes, ontology.functionTypes]) {
    const { parameters } = types.find(item => item.apiName === 'RequestScheduleEventReschedule');
    assert.equal(parameters.properties.calendarId.type, 'string');
    assert.ok(!parameters.required.includes('calendarId'));
  }
});

test('同一版本重复同步复用请求 ID，改回原时段后重用目标时间生成新请求 ID', async () => {
  const { planScheduleMutationActions } = await import('../sync/sync-schedules.mjs');
  const plan = (time, revision) => planScheduleMutationActions(
    scheduleMutation('reschedule', time), { ...linkedScheduleRow, revision }, { calendarId: 'company-calendar' },
  )[0];
  const first = plan(T1, 3);
  const back = plan(T0, 4);
  const later = plan(T1, 5);
  assert.equal(plan(T1, 3).requestId, first.requestId);
  assert.equal(plan(T1, 5).requestId, later.requestId);
  assert.equal(new Set([first.requestId, back.requestId, later.requestId]).size, 3);
});

test('同步脚本取消只改状态', async () => {
  const { planScheduleMutationActions } = await import('../sync/sync-schedules.mjs');
  const planned = planScheduleMutationActions(
    scheduleMutation('cancel', { startAt: undefined, endAt: undefined }),
    linkedScheduleRow,
    { calendarId: 'primary' },
  );
  assert.deepEqual(planned.map(item => item.action), ['UpdateScheduleEventStatus', 'RequestSelfExternalAction']);
  assert.deepEqual(planned[0].input, { scheduleEvent: linkedScheduleRow.ref, expectedRevision: 3, status: 'cancelled' });
  assert.equal(planned[1].input.operation, 'calendar_delete');
});

test('未关联行程的改期照旧直接更新日历', async () => {
  const { planScheduleMutationActions } = await import('../sync/sync-schedules.mjs');
  const planned = planScheduleMutationActions(scheduleMutation('reschedule'), null, { calendarId: 'primary' });
  assert.deepEqual(planned.map(item => item.action), ['RequestSelfExternalAction']);
  assert.equal(planned[0].input.operation, 'calendar_update');
});

test('改期动作只开放给操作者', async () => {
  const { readFile } = await import('node:fs/promises');
  const matrix = JSON.parse(await readFile(new URL('../pa/mcp-permissions-matrix.json', import.meta.url), 'utf8'));
  assert.ok(matrix.profiles.operator.exclusiveActions.includes('RequestScheduleEventReschedule'));
  for (const profile of ['crm_sync', 'operator_reviewer', 'pa_curator']) {
    assert.ok(matrix.profiles[profile].deniedActions.includes('RequestScheduleEventReschedule'), profile);
  }
});

const linkedIds = (links, linkType, fromId) =>
  links.filter(edge => edge.type === linkType && edge.from.id === fromId).map(edge => edge.to.id).sort();
const linkTargets = [
  { type: 'Person', id: 'person-sonic', properties: { id: 'person-sonic', name: 'Sonic' } },
  { type: 'Organization', id: 'org-acc_1', properties: { id: 'org-acc_1', name: 'A' } },
  { type: 'Organization', id: 'org-old', properties: { id: 'org-old', name: 'Old' } },
  { type: 'Opportunity', id: 'opp-1', properties: { id: 'opp-1', name: 'Deal', stage: 'lead' } },
];
const reconcileWith = async (objects, links, object) => {
  const { reconcileSourceLinksInGraph } = await import('../implementation.mjs');
  const fake = makeFakeContext({ objects: [...linkTargets, ...objects], links });
  const report = await reconcileSourceLinksInGraph(fake.graph, object);
  return { ...fake, report };
};

const sourceAuthority = { sourceAuthority: 'mdn-source-reconciliation' };
const proposedChanges = report => report.differences.filter(item => item.add || item.remove.length).map(item => item.field).sort();

test('对账替换已标记来源归属的过期链接', async () => {
  const event = scheduleEvent('sched-l1', { ownerPersonId: 'person-sonic', matchedOrganizationId: 'org-acc_1' });
  const { links, report } = await reconcileWith([event], [
    { type: 'ScheduleEventOrganization', from: ref('ScheduleEvent', 'sched-l1'), to: ref('Organization', 'org-old'), properties: sourceAuthority },
  ], ref('ScheduleEvent', 'sched-l1'));
  assert.deepEqual(linkedIds(links, 'ScheduleEventOrganization', 'sched-l1'), ['org-acc_1']);
  assert.deepEqual(linkedIds(links, 'ScheduleEventOwner', 'sched-l1'), ['person-sonic']);
  assert.deepEqual(proposedChanges(report), ['matchedOrganizationId', 'ownerPersonId']);
  assert.deepEqual(report.object, ref('ScheduleEvent', 'sched-l1'));

  const fake = makeFakeContext({ objects: [...linkTargets, event] });
  const result = await handlers.get('ReconcileSourceLinks')({ object: ref('ScheduleEvent', 'sched-l1') }, fake.context);
  assert.deepEqual(result, ref('ScheduleEvent', 'sched-l1'));
  assert.deepEqual(linkedIds(fake.links, 'ScheduleEventOrganization', 'sched-l1'), ['org-acc_1']);
});

test('来源字段清空时仅移除已标记来源的链接', async () => {
  const minutes = minutesEvidence('ev-min-l2', { matchedOrganizationId: 'org-acc_1' });
  const { links, report } = await reconcileWith([minutes], [
    { type: 'EvidenceOpportunity', from: ref('Evidence', 'ev-min-l2'), to: ref('Opportunity', 'opp-1'), properties: sourceAuthority },
    { type: 'EvidenceOrganization', from: ref('Evidence', 'ev-min-l2'), to: ref('Organization', 'org-old') },
  ], ref('Evidence', 'ev-min-l2'));
  assert.deepEqual(linkedIds(links, 'EvidenceOpportunity', 'ev-min-l2'), []);
  assert.deepEqual(linkedIds(links, 'EvidenceOrganization', 'ev-min-l2'), ['org-old']);
  assert.deepEqual(proposedChanges(report), ['matchedOpportunityId']);
  assert.equal(report.differences.find(item => item.field === 'matchedOrganizationId').issue, 'existing_edge_authority_unknown');
});

test('目标不存在时输出待确认并保留最近确认的边', async () => {
  const event = scheduleEvent('sched-l3', { matchedOrganizationId: 'org-missing' });
  const { links, report } = await reconcileWith([event], [
    { type: 'ScheduleEventOrganization', from: ref('ScheduleEvent', 'sched-l3'), to: ref('Organization', 'org-old'), properties: sourceAuthority },
  ], ref('ScheduleEvent', 'sched-l3'));
  assert.deepEqual(linkedIds(links, 'ScheduleEventOrganization', 'sched-l3'), ['org-old']);
  assert.equal(report.differences.find(item => item.field === 'matchedOrganizationId').issue, 'target_missing_or_unreadable');
  assert.deepEqual(proposedChanges(report), []);
});

test('MDN 证据不对账', async () => {
  const mdnEvidence = minutesEvidence('ev-qual-l4', { matchedOrganizationId: 'org-acc_1', sourceSystem: 'mdn' });
  const { links, report } = await reconcileWith([mdnEvidence], [
    { type: 'EvidenceOrganization', from: ref('Evidence', 'ev-qual-l4'), to: ref('Organization', 'org-old') },
  ], ref('Evidence', 'ev-qual-l4'));
  assert.equal(report.skipped, 'not_source_object');
  assert.deepEqual(report.differences, []);
  assert.deepEqual(linkedIds(links, 'EvidenceOrganization', 'ev-qual-l4'), ['org-old']);
});
