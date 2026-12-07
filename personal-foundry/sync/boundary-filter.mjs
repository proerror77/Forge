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

const COMPANY_ENGINEERING_WORKSPACE_RE =
  /(?:^|\/)(?:Forge|Monday|eigo\d*|eigos|picky|b2|toc|mdn-foundry|mdn-company|mdn-agents)(?:\/|$)/i;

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
export function classifyPersonalBoundary(input, { companyOrgNames = [] } = {}) {
  const title = typeof input === 'string' ? input : String(input?.title ?? input?.summary ?? '');
  const body =
    typeof input === 'string'
      ? ''
      : String(
          input?.description ??
            input?.purpose ??
            input?.deliverable ??
            input?.notes ??
            input?.excerpt ??
            '',
        );
  const workspacePath =
    typeof input === 'object' && input
      ? (input.workspacePath ?? input.externalProjectRef?.workspacePath ?? input.projectRef?.workspacePath ?? '')
      : '';
  const combined = `${title}\n${body}`.trim();

  if (TEST_ARTIFACT_RE.test(combined)) {
    return {
      excluded: true,
      category: 'test_artifact',
      reason: 'Matched one-off acceptance/test artifact pattern',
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
