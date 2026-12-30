import { createHash } from 'node:crypto';

const labels = { private_only: '这是私人事项', no_action: '无需继续跟进' };
const channelNames = { wechat: '微信', feishu_im: '飞书消息', feishu_mail: '飞书邮件', gmail: 'Gmail', unknown: '未知渠道' };
const choices = Object.keys(labels);
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 40);

function cleanSnippet(raw, maxLen = 140) {
  const s = String(raw ?? '')
    .replace(/\b(?:wxid_|oc_|ou_|om_)[A-Za-z0-9_-]+\b/gi, '')
    .replace(/\bdec-intake-[a-f0-9]+\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
}

export function makeDecisionBinding(decision, linked) {
  if (decision?.ref?.type !== 'Decision' || decision.properties?.status !== 'pending' ||
      !Number.isSafeInteger(decision.revision) || decision.revision < 1 ||
      !Array.isArray(linked) || linked.length !== 1) return null;
  const [intake] = linked;
  if (intake?.ref?.type !== 'CommunicationIntake' || intake.properties?.triageState !== 'decision_escalated' ||
      !Number.isSafeInteger(intake.revision) || intake.revision < 1) return null;
  const { id } = decision.ref;
  const key = hash(JSON.stringify([id, decision.revision, intake.ref.id, intake.revision]));
  const ip = intake.properties || {};
  const dp = decision.properties || {};
  return {
    key, decision: decision.ref, intake: intake.ref,
    revision: decision.revision, intakeRevision: intake.revision, kind: 'intake-disposition',
    channel: ['wechat', 'feishu_im', 'feishu_mail', 'gmail'].includes(ip.channel) ? ip.channel : 'unknown',
    date: /^\d{4}-\d{2}-\d{2}/.test(ip.occurredAt || '') ? ip.occurredAt.slice(0, 10) : null,
    peerLabel: cleanSnippet(ip.peerLabel || ip.name || '', 48) || null,
    topicSummary: cleanSnippet(ip.topicSummary || dp.question || dp.name || '', 150) || null,
    decisionTitle: cleanSnippet(dp.name || '', 64) || null,
  };
}

export function buildDecisionCard(binding, disposition = null) {
  const done = disposition !== null;
  if (done && !choices.includes(disposition)) throw new Error('unknown Decision disposition');
  const isAcceptance = binding.intake.id.startsWith('feishu-decision-acceptance-');
  const chName = channelNames[binding.channel] || binding.channel || '消息渠道';
  const who = binding.peerLabel || '未命名会话';
  const headerTitle = isAcceptance
    ? '【系统验收】Foundry Decision 卡片'
    : `CRM 待核实｜${who.slice(0, 32)}`;
  const infoLines = [
    `**来源**：${chName} · ${who}${binding.date ? `（${binding.date}）` : ''}`,
  ];
  if (binding.topicSummary) infoLines.push(`**消息摘要**：${binding.topicSummary}`);
  infoLines.push('**说明**：系统无法确定这条沟通是否属于公司商机，请确认归类（**仅更新内部账本，不会发任何消息**）。');
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      summary: { content: `[${done ? '已核实' : '待核实'}] ${who}（${chName}）` },
    },
    header: {
      template: done ? 'green' : 'blue',
      title: { tag: 'plain_text', content: headerTitle },
      subtitle: { tag: 'plain_text', content: done ? `已核实 · ${labels[disposition]}` : '沟通归属待确认 · 不对外发消息' },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: done ? '已处理' : '待确认' }, color: done ? 'green' : 'blue' }],
    },
    body: {
      direction: 'vertical',
      vertical_spacing: 'medium',
      padding: '12px 12px 16px 12px',
      elements: [
        {
          tag: 'markdown',
          content: done ? `**已归档确认**：${labels[disposition]}（${chName} · ${who}）` : infoLines.join('\n'),
        },
        ...(!done ? choices.map(choice => ({
          tag: 'button', type: 'default', width: 'fill', text: { tag: 'plain_text', content: labels[choice] },
          behaviors: [{ type: 'callback', value: { mdn_crm_action: 'mdn_decision_disposition', op: 'mdn_decision_disposition', key: binding.key, disposition: choice } }],
        })) : []),
      ],
    },
  };
}

export function decisionHandler({ owner, getBinding, readObject, invokeAction, patch }) {
  const inFlight = new Set();
  return async function handle(event, value) {
    if (event?.type !== 'card.action.trigger' || !owner || event.operator_id !== owner ||
        value?.op !== 'mdn_decision_disposition' || !choices.includes(value.disposition) ||
        typeof value.key !== 'string' || !/^[0-9a-f]{40}$/.test(value.key)) return 'ignored';
    const b = await getBinding(value.key);
    if (b?.kind !== 'intake-disposition' || b.key !== value.key || !b?.messageId ||
        !b?.chatId || event.message_id !== b.messageId ||
        event.chat_id !== b.chatId) return 'ignored';
    if (inFlight.has(b.key)) return 'pending';
    inFlight.add(b.key);
    try {
      const expectedOutcome = value.disposition === 'private_only' ? '私人事项，退出公司经营处理' : '无需处理：结束本次会诊';
      const done = ([d, i]) => d?.ref?.id === b.decision.id && d.properties?.status === 'decided' &&
        d.revision === b.revision + 1 && i?.ref?.id === b.intake.id &&
        i.revision === b.intakeRevision + 1 && i.properties?.triageState === 'archived_noise' &&
        i.properties?.triageOutcome === expectedOutcome && d.properties?.decisionOutcome === expectedOutcome;
      const check = () => Promise.all([readObject(b.decision), readObject(b.intake)]);
      const rows = await check();
      if (!done(rows)) {
        const [d, i] = rows;
        if (d?.ref?.id !== b.decision.id || i?.ref?.id !== b.intake.id ||
            d.revision !== b.revision || i.revision !== b.intakeRevision ||
            d.properties?.status !== 'pending' || i.properties?.triageState !== 'decision_escalated') return 'stale';
        const requestId = `feishu-decision-${hash(b.key)}`; // one mutation attempt identity per published revision
        await invokeAction('DismissCommunicationIntake', {
          decision: b.decision, intake: b.intake, expectedDecisionRevision: b.revision,
          expectedIntakeRevision: b.intakeRevision, disposition: value.disposition,
        }, requestId);
        if (!done(await check())) return 'awaiting_receipt';
      }
      await patch(b.messageId, buildDecisionCard(b, value.disposition));
      return 'confirmed';
    } finally { inFlight.delete(b.key); }
  };
}
