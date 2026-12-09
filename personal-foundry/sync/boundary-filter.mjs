/**
 * Canonical Company <-> Personal boundary guard and closed-status filter for PersonalLife.
 *
 * Shared across sync-personal-life.mjs, personal-pipeline-ingest.mjs, and run-life-automation.mjs
 * so Company CRM records, sales collateral/outreach, quant/company engineering workstreams, and
 * leftover acceptance-test artifacts never leak into PersonalLife or resurface in daily briefings.
 */

export const CLOSED_PERSONAL_STATUSES = Object.freeze(
  new Set([
    'fulfilled',
    'cancelled',
    'waived',
    'done',
    'dropped',
    'completed',
    'archived',
    'retracted',
    'superseded',
    'revoked',
    'merged',
  ]),
);

export const EXCLUDED_COMPANY_UNIFIED_CLASSES = Object.freeze(
  new Set([
    'internal',
    'vendor_partner',
    'existing_client',
    'delivery_issue',
    'prospect',
    'sales_lead',
    'investor',
    'partner',
    'crm',
  ]),
);

const COMPANY_PREFIX_RE = /^\s*\[(?:公司|company)\]/i;

const COMPANY_CRM_BRACKET_RE =
  /【(?:滴滴(?:出行)?|Walter[^】]*|王琦[^】]*|Kevin[^】]*|美设[^】]*|Manner[^】]*|南非[^】]*|Lucy[^】]*|群联[^】]*|Nova[^】]*)】/i;

const COMPANY_CRM_CONTENT_RE =
  /(?:Franziska|美设国际|货代(?:报价|客户|比价|业务)|pitch\s*deck|定制\s*Deck|公司介绍(?:材料|给|发|并)|提供(?:一份)?公司介绍|编写公司介绍|撰写公司介绍|南非车机|TPS\s*平台|Lucy.*(?:访华|试车|车机)|刘经纬|Wayne.*滴滴|企业版准入|A2A\s*文档|港理工.*金融\s*FDE|Manner.*(?:对接人|API\s*决策)|VC\s*融资|群联创投|Claude\s*Startups|OpenAI\s*(?:Partner\s*Network|Ads\s*Agency)|Shopify\s*Shop\s*Pay|Shop\s*Pay\s*(?:Wallet|自助申请)|MDNCompany|MandoForge|客户痛点清单|外联追踪|商机卫生|PA\s*Demo|孤岛系统整合)/i;

const COMPANY_ORG_CRM_CONTEXT_RE =
  /(?:商机|报价|外联|跟进|合同|签约|对接人|决策人|方案|pitch|deck|crm|客户|融资|引荐|转观察|长周期观察|访华|onboarding|代理|agency)/i;

const QUANT_ENGINEERING_RE =
  /(?:Colab\s*T4|Colab.*60\s*天|重训\s*V3|V3\s*(?:亏损|保护价|相对原版)|Bybit|东京.*(?:Bybit|交易主机|主机部署\s*Rust)|Rust\s*(?:版|版本|执行器|执行脚本)|Monday\s*(?:量化|CI\/CD|转\s*Ontology|Ontology\s*驱动|Foundry)|monday_foundry_ontology|Liquid-Top25|Cross-Asset\s*Transformer|OI\s*异动|妖币|价格\+OI|反趋势(?:脉冲|爆发)|预注册(?:反趋势)?爆发检验|微观高频|微观周期.*(?:DL|深度学习|预测)|实盘(?:波动|化|运行)|Shadow\s*方案|币种二维注意力|机器学习\/深度学习产出策略|量化策略推送上实盘)/i;

const COMPANY_ENGINEERING_RE =
  /(?:剩余\s*13\s*条公司任务|公司任务.*回写|Monorepo\s*CI|ACK\s*私有\s*runner|PR\s*#\d+|MDNCompany\s*本体|核查\s*Forge(?:\(Funge\)|\/Funge)?|复核\s*Forge|推进\s*Forge\s*本体|复核\s*Funnel|EIGOS.*(?:滴滴|MCP\s*Key|账号页|内核|Action|分散脚本|仓库代码库|Ontology)|分散脚本.*EIGOS|didi\.authorize|滴滴\s*(?:MCP|估价\s*Action|官方\s*API)|Ontology\s*Building.*Palantir|Palantir\s*新版\s*Ontology\s*SQL|多环境\s*Ontology\s*部署|个人本体中纳入个人\s*Gmail|个人\s*Gmail\s*线程接入观察源|每日维护同步(?:排程|的触发时间|新排程)|推进\s*(?:EIGOS|Forge|Monday|b2|Codex|picky|toc)\b)/i;

const TEST_ARTIFACT_RE =
  /(?:用一条(?:个人\s*Ontology\s*)?测试任务(?:实跑|跑通).*回写|个人\s*Ontology\s*用一条测试任务跑通回写|个人任务回写验收|PersonalFeishuCompletionAcceptance)/i;

const AI_PROMPT_LEAK_RE =
  /(?:#\s*AGENTS\.md\s+instructions|<INSTRUCTIONS>|<\/INSTRUCTIONS>|<SYSTEM_MESSAGE>|<USER_REQUEST>|Reference\s+links\s+in\s+this\s+file\s+resolve\s+from\s+`?~\/\.codex)/i;

const AI_TOOL_OR_LOCAL_CLEANUP_RE =
  /(?:为\s*[\w.-]+\s*生成\s*(?:\d+:\d+\s*)?[^\n]{0,30}(?:hero\.png|静物主图|封面图|配图)|content-covers|生成\s*16:9\s*hero\.png|用\s*mole\s*清理|mole\s*清理本地|清理本地不需要的档案|本地磁盘档案清理)/i;

const AUTOMATION_BOT_ALERT_RE =
  /(?:【BOSS\s*投递】|Chrome\s*手动过验证|面板点确认恢复|已停[：:]\s*(?:Chrome|手动过验证|自动投递|脚本|爬虫|机器人))/i;

const RECRUITING_COMMERCIAL_RE =
  /(?:烈熊科技|面试\/岗位进度|问[^\n]{0,8}面试(?:\/岗位)?进度|猎头(?:推荐|岗位|面试)|BOSS\s*直聘[^\n]{0,12}(?:投递|自动))/i;

const COMPANY_ENGINEERING_WORKSPACE_RE =
  /(?:^|\/)(?:Forge|Monday|eigo\d*|eigos|picky|b2|toc|mdn-foundry|mdn-company|mdn-agents)(?:\/|$)/i;

export const FEISHU_TASK_GUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const FEISHU_TASK_GUID_EMBEDDED_RE =
  /(?:feishu:\/\/task\/|client\/todo\/(?:task|detail)\?[^\s]*?\bguid=|\bguid=)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i;

export function extractFeishuTaskGuid(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (FEISHU_TASK_GUID_RE.test(trimmed)) return trimmed.toLowerCase();
    const embedded = trimmed.match(FEISHU_TASK_GUID_EMBEDDED_RE);
    return embedded ? embedded[1].toLowerCase() : null;
  }
  const props = input.properties ?? input;
  for (const field of [props.externalTaskId, props.taskId, props.sourceId, props.guid]) {
    if (typeof field === 'string') {
      const trimmed = field.trim();
      if (FEISHU_TASK_GUID_RE.test(trimmed)) return trimmed.toLowerCase();
    }
  }
  for (const textField of [props.description, props.notes, props.url]) {
    if (typeof textField === 'string') {
      const embedded = textField.match(FEISHU_TASK_GUID_EMBEDDED_RE);
      if (embedded) return embedded[1].toLowerCase();
    }
  }
  return null;
}

export function normalizeTitleFingerprint(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s\-_—–:：,，.。()（）【】[\]「」『』/|｜]+/g, '')
    .trim();
}

export function buildCompanyWorkItemIndex(workItems = []) {
  const workItemIds = new Set();
  const dedupeKeys = new Set();
  const sourceIds = new Set();
  const titleFingerprints = new Set();

  for (const item of workItems ?? []) {
    if (!item || typeof item !== 'object') continue;
    const props = item.properties ?? item;
    const status = String(props.status ?? '').trim().toLowerCase();
    if (status === 'cancelled' || status === 'dropped') continue;

    const id = String(item.ref?.id ?? item.id ?? props.id ?? '').trim();
    if (id) {
      workItemIds.add(id);
      if (id.startsWith('wi-')) {
        dedupeKeys.add(id.slice(3));
      }
    }
    const sourceId = String(props.sourceId ?? '').trim();
    if (sourceId) {
      sourceIds.add(sourceId);
    }
    const title = String(props.name ?? props.title ?? '').trim();
    const fp = normalizeTitleFingerprint(title);
    if (fp.length >= 4) {
      titleFingerprints.add(fp);
    }
  }

  return { workItemIds, dedupeKeys, sourceIds, titleFingerprints };
}

export function isTrackedInCompanyWorkItems(candidate, workItemIndex) {
  if (!candidate || !workItemIndex) return false;
  const taskId = String(candidate.taskId ?? candidate.externalTaskId ?? candidate.sourceId ?? '').trim();
  const dedupeKey = String(candidate.dedupeKey ?? '').trim();
  const title = String(candidate.title ?? candidate.summary ?? '').trim();

  if (taskId && workItemIndex.sourceIds?.has(taskId)) return true;
  if (dedupeKey) {
    if (workItemIndex.dedupeKeys?.has(dedupeKey)) return true;
    if (workItemIndex.workItemIds?.has(`wi-${dedupeKey}`)) return true;
    if (workItemIndex.workItemIds?.has(dedupeKey)) return true;
  }
  const fp = normalizeTitleFingerprint(title);
  if (fp.length >= 4 && workItemIndex.titleFingerprints?.has(fp)) return true;
  return false;
}

export function buildClosedTaskIndex(tasks = []) {
  const dedupeKeys = new Set();
  const taskIds = new Set();
  const externalTaskIds = new Set();
  const titleFingerprints = new Set();

  for (const item of tasks ?? []) {
    if (!item || typeof item !== 'object') continue;
    const props = item.properties ?? item;
    if (!isClosedPersonalStatus(props.status, props.isOpen)) continue;

    const id = String(item.ref?.id ?? item.id ?? props.id ?? '').trim();
    if (id) {
      taskIds.add(id);
      if (id.startsWith('task-')) {
        dedupeKeys.add(id.slice(5));
      }
    }
    const dedupeKey = String(props.dedupeKey ?? '').trim();
    if (dedupeKey) {
      dedupeKeys.add(dedupeKey);
    }
    const extRaw = String(props.externalTaskId ?? '').trim();
    if (extRaw) {
      externalTaskIds.add(extRaw.toLowerCase());
    }
    const extractedGuid = extractFeishuTaskGuid(props);
    if (extractedGuid) {
      externalTaskIds.add(extractedGuid);
    }
    const fp = normalizeTitleFingerprint(props.title ?? '');
    if (fp.length >= 2) {
      titleFingerprints.add(fp);
    }
  }

  return { dedupeKeys, taskIds, externalTaskIds, titleFingerprints };
}

export function isClosedOrDroppedTask(candidate, closedTaskIndex) {
  if (!candidate || !closedTaskIndex) return false;
  const dedupeKey = String(candidate.dedupeKey ?? '').trim();
  const id = String(candidate.id ?? '').trim();
  const title = String(candidate.title ?? candidate.summary ?? '').trim();
  const extRaw = String(candidate.externalTaskId ?? candidate.taskId ?? '').trim().toLowerCase();
  const extractedGuid = extractFeishuTaskGuid(candidate);

  if (id && closedTaskIndex.taskIds?.has(id)) return true;
  if (extRaw && closedTaskIndex.externalTaskIds?.has(extRaw)) return true;
  if (extractedGuid && closedTaskIndex.externalTaskIds?.has(extractedGuid)) return true;
  if (dedupeKey) {
    if (closedTaskIndex.dedupeKeys?.has(dedupeKey)) return true;
    if (closedTaskIndex.taskIds?.has(`task-${dedupeKey}`)) return true;
  }
  const fp = normalizeTitleFingerprint(title);
  if (fp.length >= 2 && closedTaskIndex.titleFingerprints?.has(fp)) return true;
  return false;
}

export function isClosedPersonalStatus(status, isOpen = undefined) {
  if (isOpen === false) return true;
  if (typeof status === 'string' && CLOSED_PERSONAL_STATUSES.has(status.trim().toLowerCase())) {
    return true;
  }
  return false;
}

export function isCompanyEngineeringWorkspace(workspacePath) {
  const raw = String(workspacePath ?? '').trim();
  if (!raw) return false;
  return COMPANY_ENGINEERING_WORKSPACE_RE.test(raw);
}

/**
 * Classifies whether a candidate text/item belongs outside PersonalLife.
 * Returns { excluded: boolean, category: string|null, reason: string|null }.
 */
export function classifyPersonalBoundary(input, { companyOrgNames = [], companyWorkItemIndex = null } = {}) {
  const title = typeof input === 'string' ? input : String(input?.title ?? input?.summary ?? '');
  const body =
    typeof input === 'string'
      ? ''
      : [
          input?.description,
          input?.purpose,
          input?.deliverable,
          input?.notes,
          input?.excerpt,
          input?.currentSummary,
        ]
          .filter(v => typeof v === 'string' && v.trim().length > 0)
          .join('\n');
  const sourceChannel =
    typeof input === 'object' && input
      ? String(input.sourceChannel ?? '').trim().toLowerCase()
      : '';
  const workspacePath =
    typeof input === 'object' && input
      ? (input.workspacePath ?? input.externalProjectRef?.workspacePath ?? input.projectRef?.workspacePath ?? '')
      : '';
  const combined = `${title}\n${body}`.trim();

  if (sourceChannel === 'ai_session') {
    return {
      excluded: true,
      category: 'ai_session_noise',
      reason: 'Excluded ai_session source from PersonalLife Task/Matter',
    };
  }
  if (AI_PROMPT_LEAK_RE.test(combined)) {
    return {
      excluded: true,
      category: 'ai_session_noise',
      reason: 'Matched raw AI prompt/instructions artifact (AGENTS.md / <INSTRUCTIONS>)',
    };
  }
  if (AI_TOOL_OR_LOCAL_CLEANUP_RE.test(combined)) {
    return {
      excluded: true,
      category: 'ai_session_noise',
      reason: 'Matched AI tool / image-gen / local cleanup instruction',
    };
  }
  if (AUTOMATION_BOT_ALERT_RE.test(combined)) {
    return {
      excluded: true,
      category: 'automation_alert',
      reason: 'Matched automated scraper/bot operational alert',
    };
  }
  if (RECRUITING_COMMERCIAL_RE.test(combined)) {
    return {
      excluded: true,
      category: 'recruiting_commercial',
      reason: 'Matched recruiting / commercial outreach pattern',
    };
  }
  if (TEST_ARTIFACT_RE.test(combined)) {
    return {
      excluded: true,
      category: 'test_artifact',
      reason: 'Matched one-off acceptance/test artifact pattern',
    };
  }
  if (
    companyWorkItemIndex &&
    typeof input === 'object' &&
    input &&
    isTrackedInCompanyWorkItems(input, companyWorkItemIndex)
  ) {
    return {
      excluded: true,
      category: 'company_work_item',
      reason: 'Matched existing MDNCompany WorkItem (cross-ontology dedupe)',
    };
  }
  if (COMPANY_PREFIX_RE.test(title)) {
    return {
      excluded: true,
      category: 'company_crm',
      reason: 'Matched explicit [公司]/[company] prefix',
    };
  }
  if (COMPANY_CRM_BRACKET_RE.test(combined)) {
    return {
      excluded: true,
      category: 'company_crm',
      reason: 'Matched company CRM bracketed account tag',
    };
  }
  if (COMPANY_CRM_CONTENT_RE.test(combined)) {
    return {
      excluded: true,
      category: 'company_crm',
      reason: 'Matched company CRM / sales / outreach pattern',
    };
  }
  if (
    Array.isArray(companyOrgNames) &&
    companyOrgNames.length > 0 &&
    COMPANY_ORG_CRM_CONTEXT_RE.test(combined)
  ) {
    const matchedOrg = companyOrgNames.find(
      org => typeof org === 'string' && org.trim().length >= 2 && combined.includes(org.trim()),
    );
    if (matchedOrg) {
      return {
        excluded: true,
        category: 'company_crm',
        reason: `Matched MDNCompany organization "${matchedOrg}" in CRM/business context`,
      };
    }
  }
  if (QUANT_ENGINEERING_RE.test(combined)) {
    return {
      excluded: true,
      category: 'company_quant_engineering',
      reason: 'Matched quant / trading engineering workstream',
    };
  }
  if (COMPANY_ENGINEERING_RE.test(combined)) {
    return {
      excluded: true,
      category: 'company_quant_engineering',
      reason: 'Matched company / platform engineering workstream',
    };
  }
  if (workspacePath && isCompanyEngineeringWorkspace(workspacePath)) {
    return {
      excluded: true,
      category: 'company_quant_engineering',
      reason: `Matched company/quant engineering workspace (${workspacePath})`,
    };
  }

  return { excluded: false, category: null, reason: null };
}

export function shouldExcludeFromPersonalLife(input, options = {}) {
  return classifyPersonalBoundary(input, options).excluded;
}
