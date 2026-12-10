import assert from 'node:assert/strict';
import test from 'node:test';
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
      organization('org-acc_1', { name: 'Acc One', aliases: ['A'], orgRole: 'client' }),
      organization('org-old', { name: 'Old', aliases: ['O2'], orgRole: 'partner', partnerType: 'channel' }),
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
  assert.deepEqual(target.mergedAliases, ['O2', 'Old']);
  assert.deepEqual(target.aliases, ['A']);
  assert.equal(target.orgRole, 'client');
  assert.equal(target.partnerType, undefined);
  assert.equal(objects.get('Organization/org-old').properties.confirmationState, 'superseded');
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
