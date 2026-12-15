#!/usr/bin/env node
/**
 * MDNCompany v0.5.1 Machinery & Workflow Activation:
 *   1. Adds native dwell rule `OutreachAwaitingReplyD1DwellRule` (24h = 86400s) calling
 *      `CheckOutreachSilence` so D+1 proposal / personal-email threads wake at T+24h
 *      while standard D+3 threads cleanly no-op until T+72h (`OutreachAwaitingReplyD3DwellRule`).
 *   2. Updates `OutreachFollowUpProposalWorkflow` goal to inspect `crossChannelHint`:
 *      when an outbound proposal/personal-email thread is silent at D+1 and the contact has
 *      a WeChat channel, stage a `d1_receipt_check` Tier-2 `feishu_task` reminder containing
 *      a ready-to-send WeChat receipt-check message.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mergeProposalPreservingPublishedConfig } from '../capabilities/provision-advanced-capabilities.mjs';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
const token = tokens.tokens.operator.token;

async function callService(op, body) {
  const res = await fetch(`${GATEWAY}/ontology/services/${op}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${op} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

const existingRules = (await callService('rules', {})).items ?? [];
const existingWfs = (await callService('workflows', {})).items ?? [];

async function upsertRule(def) {
  const found = existingRules.find((r) => r.name === def.name);
  const payload = found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 };
  return callService('save_rule', payload);
}

async function upsertWorkflow(def) {
  const found = existingWfs.find((w) => w.name === def.name);
  if (!found) {
    return callService('save_workflow', { ...def, revision: 0 });
  }
  const mergedProposal = def.proposal
    ? mergeProposalPreservingPublishedConfig(def.proposal, found.proposal)
    : undefined;
  return callService('save_workflow', {
    ...def,
    ...(mergedProposal ? { proposal: mergedProposal } : {}),
    id: found.id,
    revision: found.revision,
  });
}

const d1Rule = await upsertRule({
  name: 'OutreachAwaitingReplyD1DwellRule',
  enabled: true,
  process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 86400 },
  effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
});

const d3Rule = await upsertRule({
  name: 'OutreachAwaitingReplyD3DwellRule',
  enabled: true,
  process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 259200 },
  effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
});

const d5Rule = await upsertRule({
  name: 'OutreachFollowUpSentD5DwellRule',
  enabled: true,
  process: { type: 'OutreachThreadStateLog', to: 'follow_up_sent', dwellSeconds: 432000 },
  effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
});

const d2FollowUpRule = await upsertRule({
  name: 'OutreachFollowUpSentD2DwellRule',
  enabled: true,
  process: { type: 'OutreachThreadStateLog', to: 'follow_up_sent', dwellSeconds: 172800 },
  effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
});

const wfFollowUp = await upsertWorkflow({
  name: 'OutreachFollowUpProposalWorkflow',
  description: '当外联线程沉默超时（提案/个人邮箱 D+1 查收确认、常规 D+3/D+7/D+14）或商机逾期进入 follow_up_due 时，自动唤起受控 AIP 认知助手制定跟进策略并暂存 Tier-2 ExternalDispatch（含跨渠道微信查收提醒任务或邮件跟进草稿），提交独立审阅人把关。',
  steps: [],
  proposal: {
    name: 'OutreachFollowUpProposal',
    goal: '请先调用 GetOutreachFollowUpContext 读取该沉默/逾期外联线程（OutreachThread）、关联客户组织、商机、联系人渠道画像（contacts 与 crossChannelHint）、preferredReplyLanguage、近期沟通上下文与销售弹药库。重点规则：1) 若 crossChannelHint.recommendedChannel === "wechat_manual_task"（即发往外部个人邮箱或提案/方案/报价/公司介绍类外联，且联系人具备微信渠道，silentDays <= 2），请选用 cadenceStage="d1_receipt_check"、strategyAction="switch_channel"、dispatchConnector="feishu_task"、dispatchOperation="task_create"、nextFollowUpDays=2，在 draftSubject 写明「【微信查收确认】<客户/联系人>：<提案主题>」，在 draftBody 里给出供操作者自行发微信的短文案；微信文案硬约束：严禁使用邮件腔和正式称谓（禁止「<全名>，你好」「确认一下您这边」「随时跟我说」「感谢您」等官方客套），必须像熟人微信一样极简口语化、不超过 2 句（例如「昨天把 PDF 发你 QQ 邮箱了，有收到吗？」「没进垃圾箱吧，看完有想法直接说」）；2) 其余情况按已跟进轮次选择 d3_nudge / d7_value_add / d14_channel_switch / dormant 策略并起草对应渠道跟进草稿，邮件正文语言严格遵循 thread.preferredReplyLanguage（en 用英文，zh 用中文）。调用 ProposeOutreachFollowUp 暂存后，最后调用 submit_workflow_proposal 提交独立审阅人把关。',
    actions: ['ProposeOutreachFollowUp'],
    functions: ['GetOutreachFollowUpContext', 'ListOutreachThreads', 'ListActiveOpportunities'],
    reviewers: ['sonic-reviewer'],
    validation: {
      function: 'ValidateOutreachFollowUpProposal',
      objectParameter: 'thread',
    },
    mergeAction: 'MergeOutreachFollowUpProposal',
    mergeObjectParameter: 'thread',
    maxToolCalls: 12,
    timeoutSeconds: 86400,
  },
});

console.log(JSON.stringify({
  status: 'ok',
  d1Rule: { id: d1Rule.id, name: d1Rule.name, dwellSeconds: 86400 },
  d2FollowUpRule: { id: d2FollowUpRule.id, name: d2FollowUpRule.name, dwellSeconds: 172800 },
  d3Rule: { id: d3Rule.id, name: d3Rule.name, dwellSeconds: 259200 },
  d5Rule: { id: d5Rule.id, name: d5Rule.name, dwellSeconds: 432000 },
  wfFollowUp: { id: wfFollowUp.id, name: wfFollowUp.name },
}, null, 2));
