// 仅在显式创建的验证沙箱里装配。业务对象、关系和审批事务均由原生引擎提供。
const policy = {
  apiName: 'OutreachReplyReview',
  description: '复核跟进派发后同一渠道和线程是否出现独立入站记录，不判断因果。',
  decisionType: 'CommercialDecisionRecord',
  observationType: 'CommercialDecisionObservation',
  observationLink: 'observation',
  adoptedFromLink: 'adoptedFrom',
  matchFunction: 'MatchOutreachReview',
  evaluateOutcomeFunction: 'EvaluateOutreachReply',
  verifyWindowSeconds: 14 * 86400,
  maxPriorLessons: 3,
  sandboxOnly: true,
};

const channelOf = ({ connector, operation }) => {
  if (operation === 'im_send' && connector === 'feishu_im') return 'feishu_im';
  if (operation === 'mail_send' && connector === 'feishu_mail') return 'feishu_mail';
  if (operation === 'mail_send' && connector === 'gws_gmail') return 'gmail';
};
const present = value => typeof value === 'string' && value.trim() !== '';
const isFollowUp = (p, threadId) => p?.sourceSystem === 'aip_outreach_followup' &&
  p.sourceId === threadId && p.governanceTier === 'tier2_hitl' && !!channelOf(p);
const same = (a, b) => a?.type === b.type && a?.id === b.id;
const revision = value => Number.isSafeInteger(value) && value > 0;
// 使用已有、由审批事务写入的标题精确标识该次派发，匹配键则跨轮次保留线程身份。
const title = dispatchId => '外联跟进 · ' + dispatchId;

export async function matchOutreachReview({ review }, { objects }) {
  const threads = review.objects.filter(item => item.ref.type === 'OutreachThread');
  const drafts = review.objects.filter(item => item.ref.type === 'ExternalDispatch');
  const links = review.links.filter(link => link.type === 'ExternalDispatchOutreachThread');
  const [thread] = threads, [draft] = drafts, [link] = links;
  if (threads.length !== 1 || drafts.length !== 1 || links.length !== 1 ||
      !present(thread.ref.id) || !present(draft.ref.id) || title(draft.ref.id).length > 200 ||
      link.removed !== false || !same(link.from, draft.ref) || !same(link.to, thread.ref) ||
      draft.before !== null || draft.after?.status !== 'pending_approval' ||
      thread.before?.replyState !== 'follow_up_due' || thread.after?.replyState !== 'follow_up_proposed' ||
      !isFollowUp(draft.after, thread.ref.id)) {
    return { matched: false };
  }
  const [current] = await objects.queryAll({ type: 'OutreachThread', where: { id: thread.ref.id }, select: ['channel'] });
  if (channelOf(draft.after) !== current?.properties.channel) return { matched: false };
  return { matched: true, matchKey: thread.ref.id, name: title(draft.ref.id), evidence: 'synthetic',
    context: { thread: thread.ref, dispatch: draft.ref } };
}

function requireEvidence(ok) {
  if (!ok) throw new Error('未能核实本次跟进派发和同线程独立回复');
}

// 观测仅提供定位信息。回读业务图中的版本、关联和时间，绝不信任上报的回复计数。
export async function evaluateOutreachReply({ decision, observation }, { objects }) {
  const { dispatchId, dispatchRevision, intakeId, intakeRevision, sourceId } = observation.metrics ?? {};
  requireEvidence(decision.decisionKind === policy.apiName && decision.state === 'ready_for_review' &&
    observation.evidence === 'synthetic' && present(decision.id) && observation.decisionId === decision.id &&
    revision(dispatchRevision) && revision(intakeRevision) && present(sourceId) &&
    present(dispatchId) && decision.name === title(dispatchId) && present(intakeId) && present(decision.matchKey));
  const thread = { type: 'OutreachThread', id: decision.matchKey };
  const [row] = await objects.queryAll({ type: thread.type, where: { id: thread.id },
    select: ['channel', 'threadRef', 'peerFingerprint', 'lastOutboundAt'] });
  requireEvidence(row);
  const t = row.properties;
  const [dispatch] = await objects.queryAll({
    type: 'ExternalDispatch', from: { object: thread, link: 'externalDispatches' }, where: { id: dispatchId },
    select: ['id', 'status', 'operation', 'connector', 'sourceSystem', 'sourceId', 'governanceTier',
      'confirmationState', 'updatedAt', 'externalResourceId'],
  });
  const d = dispatch?.properties;
  requireEvidence(dispatch?.ref.id === dispatchId && dispatch.revision === dispatchRevision &&
    isFollowUp(d, thread.id) && d.status === 'dispatched' && d.confirmationState === 'confirmed' &&
    channelOf(d) === t.channel && present(d.externalResourceId));
  const [intake] = await objects.queryAll({
    type: 'CommunicationIntake', from: { object: thread, link: 'latestIntake' },
    select: ['id', 'channel', 'threadRef', 'peerFingerprint', 'direction', 'sourceSystem', 'sourceId',
      'confirmationState', 'occurredAt'],
  });
  const i = intake?.properties;
  requireEvidence(intake?.ref.id === intakeId && intake.revision === intakeRevision &&
    i.direction === 'inbound' && i.confirmationState === 'confirmed' && i.channel === t.channel &&
    present(t.threadRef) && t.threadRef === i.threadRef && present(t.peerFingerprint) && t.peerFingerprint === i.peerFingerprint &&
    i.sourceId === sourceId && i.sourceSystem === 'synthetic' && i.sourceId.trim() !== dispatchId.trim() &&
    i.sourceId.trim() !== d.externalResourceId.trim());
  const sent = Date.parse(t.lastOutboundAt);
  const reply = Date.parse(i.occurredAt);
  requireEvidence(Date.parse(decision.approvedAt) <= Date.parse(d.updatedAt) && Date.parse(d.updatedAt) <= sent &&
    sent < reply && reply === Date.parse(observation.observedAt) && reply <= Date.parse(decision.verifyBy) && reply <= Date.now());
  // 只绑定本次已核实的两条业务事实。正常的新一轮跟进会更新线程，不应使旧经验失效。
  const evidenceRefs = [dispatch, intake].map(({ ref, revision }) => ({ ref, revision }));
  return { dispatchId, dispatchRevision, intakeId, intakeRevision, channel: i.channel, repliedAt: i.occurredAt, evidenceRefs };
}

export function outreachDecisionSandbox(document, db) {
  if (!db.sandboxEnabled || document.id !== 'MDNCompany' || document.decisionPolicies?.length) {
    throw new Error('需要尚未配置决策策略的 MDNCompany 隔离沙箱');
  }
  const handlers = new Map([
    [policy.matchFunction, matchOutreachReview],
    [policy.evaluateOutcomeFunction, evaluateOutreachReply],
  ]);
  const functions = [...handlers.keys()].map(apiName => ({
    apiName, description: policy.description, parameters: { type: 'object' }, returns: { type: 'object' },
  }));
  return {
    document: { ...document, functionTypes: [...document.functionTypes, ...functions], decisionPolicies: [{ ...policy }] },
    handlers,
  };
}
