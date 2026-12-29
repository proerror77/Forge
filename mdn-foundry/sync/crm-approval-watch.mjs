#!/usr/bin/env node
// 本机审批值班。只读工作流和外联状态，禁止写审批、重放过期提议或联系客户。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const hour = 3600000;
const terminal = new Set(['completed', 'canceled', 'expired', 'failed']);
const stateFile = 'crm-approval-watch.json';
const read = (path, fallback) => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;

// 只看当前投影仍待跟进的线程。提案可跨发布，历史运行也可能没有 rule_id 或 Scenario。
// 按创建时间选择最新提案，同时标记仍有其他未结束流程的线程。历史派发不能证明本轮已完成。
export async function readDueOutreach(db, owner) {
  const s = db.schema;
  const { rows } = await db.query(`WITH due AS (
      SELECT t.id,t.projection,t.owner
      FROM ${s}.ontology o JOIN ${s}.releases p ON p.digest=o.release
      JOIN ${s}.objects t ON t.projection=coalesce(p.projection,p.digest)
      WHERE o.id='MDNCompany' AND t.owner=$1 AND t.type='OutreachThread'
        AND t.properties->>'replyState'='follow_up_due'
    ), latest AS (
      SELECT DISTINCT ON (t.id) t.id, r.id AS run, r.state,
        bool_or(r.state NOT IN ('completed','canceled','expired','failed')) OVER (PARTITION BY t.id) AS active
      FROM due t JOIN ${s}.workflow_runs r ON r.owner=t.owner
        AND r.ontology='MDNCompany' AND r.object_ref->>'type'='OutreachThread' AND r.object_ref->>'id'=t.id
      JOIN ${s}.workflows w ON w.id=r.workflow_id AND w.owner=r.owner AND w.ontology=r.ontology
      WHERE coalesce(r.body->>'name', w.name)='OutreachFollowUpProposalWorkflow'
      ORDER BY t.id, r.created_at DESC, r.id DESC
    ), history AS (
      SELECT t.id, bool_or(d.properties->>'status'='dispatched') AS dispatched
      FROM due t JOIN ${s}.links l ON l.projection=t.projection AND l.owner=t.owner
        AND l.type='ExternalDispatchOutreachThread' AND l.to_type='OutreachThread' AND l.to_id=t.id
        AND coalesce(l.to_owner,l.owner)=t.owner AND coalesce(l.from_owner,l.owner)=t.owner
      JOIN ${s}.objects d ON d.projection=t.projection AND d.owner=t.owner AND d.type='ExternalDispatch'
        AND l.from_type=d.type AND l.from_id=d.id
      GROUP BY t.id
    )
    SELECT t.id AS "threadId", a.run AS "runId", coalesce(a.state,'missing') AS state,
      coalesce(a.active,false) AS active, h.id IS NOT NULL AS "hasDispatch", coalesce(h.dispatched,false) AS dispatched
    FROM due t LEFT JOIN latest a USING(id) LEFT JOIN history h USING(id) ORDER BY t.id`, [owner]);
  return rows;
}

export async function readProposals(env) {
  const { MDN_COMPANY_OWNER: owner, MDN_COMPANY_REVIEWER_OWNER: reviewer } = env;
  if (!owner || !reviewer || reviewer === owner) throw new Error('请配置独立的公司所有者和审批人');
  const runtime = file => import(pathToFileURL(join(env.MDN_FOUNDRY_ENGINE_DIR, 'packages/runtime', file)));
  const { loadInstallation } = await runtime('installation.js');
  const { openInstallation } = await runtime('open-installation.js');
  const installation = await loadInstallation(env.FOUNDRY_SOLUTION_MANIFEST || env.EIGOS_SOLUTION_MANIFEST);
  if (installation.model.document.id !== 'MDNCompany') throw new Error('非公司安装');
  const { db } = openInstallation(installation);
  try {
    return await db.withOwner(owner, async () => {
      // workflow_runs 服务只返回按 UUID 排序的前 101 条，不能据此判定审批是否已处理。
      const { rows } = await db.query(`SELECT id, proposal_scenario AS scenario, owner,
          body->>'name' AS workflow, body->'proposal'->'reviewers' AS reviewers,
          state, proposal_deadline AS deadline, updated_at AS updated, created_at AS created
        FROM ${db.schema}.workflow_runs
        WHERE ontology = 'MDNCompany' AND owner = $1 AND proposal_scenario IS NOT NULL
        ORDER BY proposal_deadline,id`, [owner]);
      return { rows, owner, reviewer, outreach: await readDueOutreach(db, owner) };
    });
  } finally { await db.close(); }
}

export function reconcile({ rows, owner, reviewer, outreach = [] }, cards, previous, now) {
  const records = {};
  const due = [];
  const receipts = new Set(Object.values(cards.pushed).filter(x => x.messageId).map(x => x.scenarioId));
  const counts = { waiting: 0, expired7d: 0, expiredWithCard7d: 0, unmapped: 0, newlyDue: 0 };
  for (const row of rows) {
    const old = previous.records[row.id];
    const matched = row.owner === owner && Array.isArray(row.reviewers) && row.reviewers.includes(reviewer);
    const hasCard = receipts.has(row.scenario);
    const remaining = Date.parse(row.deadline) - now;
    if (!Number.isFinite(remaining)) throw new Error('审批缺少有效截止时间');
    const status = row.state;
    const recent = Date.parse(row.updated) >= now - 7 * 24 * hour;
    const closed = terminal.has(status);
    if (status === 'expired' && recent) {
      counts.expired7d++;
      if (hasCard) counts.expiredWithCard7d++;
    }
    if (status === 'waiting-approval') counts.waiting++;
    if (!matched && !closed) counts.unmapped++;
    const item = records[row.id] = {
      id: row.id, scenario: row.scenario, workflow: row.workflow, owner: row.owner,
      reviewer: matched ? reviewer : null, state: status, deadline: row.deadline,
      updated: row.updated, hasCard, notices: old?.scenario === row.scenario ? old.notices : {},
    };
    // 已到期的审批只能复核，绝不让人点击已失效的批准操作。
    let reason;
    if (!matched) continue;
    if (status === 'expired' && recent) reason = 'expired_review';
    else if (!closed && remaining <= 0) reason = 'past_deadline';
    else if (status === 'waiting-approval') {
      if (remaining <= 2 * hour) reason = 'escalate_owner';
      else if (remaining <= 8 * hour) reason = 'remind_reviewer';
      else if (!hasCard) reason = 'missing_card';
    } else if (!closed && remaining <= 2 * hour) reason = 'proposal_stalled';
    if (!reason) continue;
    item.reason = reason;
    item.assignedTo = ['remind_reviewer', 'missing_card'].includes(reason) ? reviewer : owner;
    if (!item.notices[reason]) due.push(item);
  }
  const previousQueue = previous.outreach;
  const prior = new Map((previousQueue?.owner === owner ? previousQueue.items : []).map(item => [item.threadId, item]));
  const items = outreach.map(({ threadId, runId, state, active, hasDispatch, dispatched }) => {
    const old = prior.get(threadId);
    const notices = old?.runId === runId && old.state === state ? old.notices : {};
    const item = { threadId, runId, state, active, hasDispatch, dispatched, notices };
    // 已有过期提醒的提案只在复核清单中保留，避免重复通知。未结束的流程沿用审批提醒。
    if (terminal.has(state) || state === 'missing') {
      item.reason = 'outreach_review';
      item.assignedTo = owner;
      const approval = records[runId];
      if (!notices.outreach_review && !approval?.notices.expired_review && approval?.reason !== 'expired_review') {
        due.push(item);
      }
    }
    return item;
  });
  counts.newlyDue = due.length;
  return { snapshot: { version: 1, checkedAt: new Date(now).toISOString(), counts, records,
    outreach: { owner, reviewer, items } }, due };
}

function notify(due) {
  const counts = {};
  for (const item of due) counts[item.reason] = (counts[item.reason] || 0) + 1;
  const names = { missing_card: '审批人待查卡片', remind_reviewer: '审批人剩余≤8小时',
    escalate_owner: '负责人剩余≤2小时', proposal_stalled: '提议生成延迟', past_deadline: '超时待核',
    expired_review: '过期仅供复核', outreach_review: '外联待人工复核' };
  const message = Object.entries(counts).map(([key, n]) => names[key] + ' ' + n).join('，');
  // 仅向部署该安装的 macOS 登录会话提供汇总，无客户、审批正文或自动执行链接。
  execFileSync('/usr/bin/osascript', ['-e', 'on run argv', '-e',
    'display notification (item 1 of argv) with title "MDNCompany CRM · 请查看本机审批台"',
    '-e', 'end run', '--', message], { timeout: 10000, stdio: 'ignore' });
}

export async function monitor({ env = process.env, apply = false, source = readProposals,
  sendLocal = notify, now = Date.now() } = {}) {
  const dir = join(env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'state');
  const path = join(dir, stateFile);
  const previous = read(path, { version: 1, records: {} });
  if (previous.version !== 1 || !previous.records) throw new Error('审批提醒记录不可读');
  const { snapshot, due } = reconcile(await source(env),
    read(join(dir, 'feishu-review-cards.json'), { pushed: {} }), previous, now);
  const persist = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = path + '.' + process.pid + '.tmp';
    writeFileSync(temp, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
    renameSync(temp, path);
  };
  if (apply) {
    persist();
    if (due.length) {
      await sendLocal(due);
      for (const row of due) row.notices[row.reason] = { submittedAt: snapshot.checkedAt, channel: 'macOS' };
      persist();
    }
  }
  return { mode: apply ? 'apply' : 'dry-run', ...snapshot.counts, tracked: Object.keys(snapshot.records).length,
    outreachReview: snapshot.outreach.items.filter(item => item.reason).length, submitted: apply ? due.length : 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await monitor({ apply: process.argv.includes('--apply') });
    console.log(JSON.stringify({ event: 'crm_approval_watch', ...result }));
    if (result.unmapped) process.exitCode = 1;
  } catch {
    console.error('CRM 审批监测失败，请检查安装、负责人、状态文件及本机通知权限');
    process.exitCode = 1;
  }
}
