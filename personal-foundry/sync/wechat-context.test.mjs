import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectWechatReview, appendWechatReview, persistWechatReviewQueue, listPendingWechatReviews } from './wechat-action-review.mjs';
import { extractPersonalChunk } from './sync-personal-life.mjs';

const dm = (id, ...lines) => ({
  kind: 'wechat_thread', title: '甲', isGroup: false, _evidenceId: id, _interactionId: 'i' + id,
  transcript: lines.map((text, i) => '[2026-05-04T10:0' + i + ':00+08:00] ' + text).join('\n'),
});
const visit = ['甲: 明天你在家吗？', '甲: 想去看望你'];
const help = '甲: 今天方便帮我修车吗？';
const service = ['我: 明天可以去洗牙吗？', '甲: 你几点来？', '我: 大概下午四点左右'];
const setup = ['我: 改天再配置路由器', '甲: 可以'];

test('来访、求助、询问服务时段与未定日的安装都只保留待核原文行', async t => {
  const state = await mkdtemp(join(tmpdir(), 'wx-service-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const chunk = [dm('a', ...visit), dm('b', help), dm('c', ...service, '甲: 好'), dm('d', ...setup)];
  const e = { review: [] };
  appendWechatReview(e, chunk, collectWechatReview(chunk, []));
  assert.deepEqual(e.review.map(r => [r.kind,r.sourceNos,r.evidenceId]), [
    ['events',[1],'a'], ['tasks',[1],'b'], ['events',[1,3],'c'], ['tasks',[1],'d'],
  ]);
  assert.deepEqual(await persistWechatReviewQueue(state, e.review), { added: 4, duplicates: 0 });
  const pending = await listPendingWechatReviews(state);
  assert.equal(pending.length, 4);
  assert.ok(pending.every(r => !r.startAt && !r.endAt && r.origin === 'source'));
});

test('孤立时间、代转、已完成、工作和转述不构成私人待核', () => {
  for (const lines of [
    [visit[0]], [visit[0], '我: 想去看望你'], [visit[0], '甲: 公司领导要去看望你'],
    [help, '甲: 算了'], ['甲: 明天方便帮我修车吗？刚才修好了。'],
    ['甲: 朋友说“今天方便帮我修车吗？”'], ['甲: 下午方便帮我取客户的文件吗？'],
    ['甲: 今天方便帮我转账吗？'], ['甲: 今天方便帮我取款吗？'],
    [service[2]], service.slice(0, 2), [service[0], '甲: 几点开会？', service[2]],
    [service[0], service[1], '甲: 下午两点'], [setup[0]], [setup[0], '我: 好'],
    ['我: 改天再安装公司电脑', '甲: 行'], ['我: 改天去设置', '甲: 不用了'],
  ]) assert.deepEqual(collectWechatReview([dm('a', ...lines)]), [], lines.join('/'));
  assert.deepEqual(collectWechatReview([dm('a', visit[0]), dm('b', visit[1])]), []);
});

test('带时间或地点的完整陈述可以保留已核实的事实标签', async () => {
  const segment = dm('a', '我: 车站南侧有两排银杏树', '我: 今天道路通行正常', '甲: 明天');
  const z = await extractPersonalChunk({}, [segment], {}, async (_, __, receipt) => {
    receipt({ id: 'fixture' });
    return { audit: [1, 2, 3].map(n => [n, '事实', '说明']), people: [], tasks: [], events: [],
      decisions: [], commitments: [], matters: [], preferences: [] };
  });
  assert.deepEqual(z.auditRows.map(r => r.category), ['事实', '事实', '不确定']);
  assert.deepEqual(z.review, []);
});
