#!/usr/bin/env node
/**
 * 字段权威上线脚本（docs/FIELD-AUTHORITY-DESIGN.md §6.7；--apply 需负责人单独批准）。
 *
 *   node deploy/apply-field-authority.mjs [--report]  只读：列出来源对象上、来源负责的字段里存有的人工值，
 *                                                     以及 D1 回写文件里还有没有 MDN 登记的对象
 *   node deploy/apply-field-authority.mjs --apply     预检查并发布工作流 → 补 mergedAliases → 写入字段权威策略 → 绑定规则 → 补全存量链接；
 *                                                     D1 回写文件里还有 MDN 登记的对象时拒绝执行
 *
 * 选项：--home <dir>（默认 MDN_COMPANY_HOME 或 ~/.mdn-company）、--engine <dir>（默认 env 中的
 * MDN_FOUNDRY_ENGINE_DIR）。引擎在进程内打开，方式与 setup-local-resident.mjs 相同；--apply 的
 * 操作和规则经网关以 operator 身份提交。
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { automationList, checkRule, checkWorkflow, matchesRule, matchesWorkflow, namedDefinition } from './automation-install-guard.mjs';
import { deriveEditPolicies, FIELD_AUTHORITY, fieldOwner, inspectSourceLinksInGraph, isSourceObject, mergeOrganizationAliases } from '../implementation.mjs';
import { applyEditPolicies } from './edit-policies.mjs';
import { parseEnvFile } from './engine-publish.mjs';
import { FIELD_AUTHORITY_AUTOMATE_RULES, FIELD_AUTHORITY_WORKFLOWS, LEGACY_SOURCE_LINK_WORKFLOW } from './field-authority-automation.mjs';

/** 写入引擎策略的类型。商机没有数据源，它的值都经操作写入，不在报告和策略之列。 */
const POLICY_TYPES = Object.freeze(deriveEditPolicies().map(({ type }) => type));
/** 补全存量链接的类型，与 ReconcileSourceLinks 接受的类型一致。 */
const RECONCILE_TYPES = Object.freeze(['ScheduleEvent', 'Evidence']);
const SAMPLE_LIMIT = 3;
const REQUEST_ID_MAX = 128;

export const FIELD_AUTHORITY_ROLLOUT_ORDER = Object.freeze([
  '1. 安装含字段权威的方案版本 MDNCompany 0.8.3（含 ReconcileSourceLinks、ReconcileTargetLinks 与 mergedAliases），同时更新运行目录里的权限矩阵和 runtime/sync 下改过的脚本（含只导出 CRM 对象的 extract-pipeline-inputs.mjs 和新增的 organization-names.mjs），并运行 capabilities/provision-advanced-capabilities.mjs 更新已保存的商机推进手册工作流和 Q4 经营方案评估套件：旧定义会写 CRM 字段，装上 0.8.3 后被守卫拒绝。',
  '2. 运行 --report，由负责人逐条决定导出的人工值保留还是放弃；要保留的值先在来源系统里改好。crmWriteback 里 MDN 登记的对象数必须为 0（新的抽取脚本约 10 分钟内重写这两个文件），否则 --apply 拒绝执行：切换策略后，回写的旧值会盖掉 MDN 登记对象上的修改。',
  '3. 运行 --apply：预检查并发布对账工作流 → 补 mergedAliases → 写入字段权威策略（含 indexStatus 的来源优先级：GSC 先于站点巡检）→ 绑定规则 → 补全存量链接。',
  '4. 策略写入之后，再重新安装新的站点巡检抽取器；顺序反过来时，巡检的 unknown 可能盖过 GSC 的 indexed，触发收录回退规则。',
  '5. 某个来源下一次提交某一行时，这一行上的旧人工值让位于来源的值（引擎每次收到数据行都会更新观测时间，值没变也一样）；来源不再提交的行、或数据行里没有的字段，人工值会一直保留，需要清除的另行处理并取得批准。',
]);

function dedupeNames(values) {
  return [...new Set(values.filter(value => typeof value === 'string' && value.length > 0))].sort();
}

function boundedRequestId(prefix, key) {
  const plain = `${prefix}-${key}`;
  return plain.length <= REQUEST_ID_MAX ? plain : `${prefix}-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** 一次回填内使用稳定请求号；下次回填重新对账。长 ID 用摘要满足引擎的 128 字符上限。 */
export function reconcileBackfillRequestId(type, id, runId) {
  return boundedRequestId(`reconcile-backfill-${type}`, `${id}-${runId}`);
}

function mergedAliasesRequestId(id, revision) {
  return boundedRequestId('field-authority-merged-aliases', `${id}-r${revision}`);
}

/** 来源字段实际由哪个来源写入：多来源字段按对象 ID 前缀落到对应来源，否则取优先级最高的来源。 */
function sourceWriterFor(type, id, owner) {
  if (owner.kind === 'source') return owner.writer;
  const byPrefix = Object.entries(FIELD_AUTHORITY[type].sourceObject.writerByPrefix ?? {})
    .find(([prefix]) => String(id).startsWith(prefix));
  return byPrefix && owner.writers.includes(byPrefix[1]) ? byPrefix[1] : owner.writers[0];
}

/**
 * rows: [{ type, id, overrides, properties, deleted }]，overrides 为引擎 object_edits 的字段映射。
 * 只统计来源对象上、负责方为 source / sources 的字段；已删除的对象不随新观测重新计算，不计入。
 */
/** D1 管道把这两个文件写回 CRM 数据源（deploy/activate-d1-pipelines.mjs），文件里只能有 CRM 对象。 */
export const CRM_WRITEBACK_FILES = Object.freeze([
  Object.freeze({ file: 'crm_organizations.csv', type: 'Organization' }),
  Object.freeze({ file: 'crm_persons.csv', type: 'Person' }),
]);

/** 按 RFC 4180 解析 CSV，返回表头为 column 的那一列；字段可含引号、逗号和换行。 */
export function csvColumn(text, column) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) rows.push([...row, field]);
  const [header = [], ...body] = rows.filter(cells => cells.some(cell => cell !== ''));
  const index = header.indexOf(column);
  if (index < 0) throw new Error(`CSV 缺少 ${column} 列`);
  return body.map(cells => cells[index] ?? '');
}

/** 读取 D1 回写文件，列出其中 MDN 登记（非 CRM）的对象；文件不存在时按 0 行计。 */
export function inspectCrmWriteback(inputDir) {
  return CRM_WRITEBACK_FILES.map(({ file, type }) => {
    const path = join(inputDir, file);
    const ids = existsSync(path)
      ? csvColumn(readFileSync(path, 'utf8'), 'id').map(id => id.trim()).filter(Boolean)
      : [];
    const mdnIds = ids.filter(id => !isSourceObject(type, id));
    return { file, type, rows: ids.length, mdnObjects: mdnIds.length, sampleIds: mdnIds.slice(0, SAMPLE_LIMIT) };
  });
}

function assertCrmWritebackHasOnlyCrmObjects(inputDir) {
  const blocked = inspectCrmWriteback(inputDir).filter(item => item.mdnObjects > 0);
  if (!blocked.length) return;
  const detail = blocked.map(item => `${item.file} 有 ${item.mdnObjects} 个（如 ${item.sampleIds.join('、')}）`).join('；');
  throw new Error(
    `D1 回写文件里还有 MDN 登记的对象：${detail}。切换策略后，回写的旧值会盖掉这些对象上的 MDN 修改。` +
      '请先把 sync/extract-pipeline-inputs.mjs 复制到运行目录的 runtime/sync/，等下一次抽取（约 10 分钟）重写这两个文件，再运行 --apply。',
  );
}

export function buildOverrideReport(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (row.deleted || !POLICY_TYPES.includes(row.type)) continue;
    if (!isSourceObject(row.type, row.id, row.properties ?? {})) continue;
    for (const field of Object.keys(row.overrides ?? {})) {
      const owner = fieldOwner(row.type, field);
      if (owner?.kind !== 'source' && owner?.kind !== 'sources') continue;
      const writer = sourceWriterFor(row.type, row.id, owner);
      const key = JSON.stringify([row.type, field, writer]);
      const group = groups.get(key) ?? { type: row.type, field, writer, count: 0, sampleIds: [] };
      group.count += 1;
      if (group.sampleIds.length < SAMPLE_LIMIT) group.sampleIds.push(row.id);
      groups.set(key, group);
    }
  }
  const items = [...groups.values()].sort((a, b) =>
    a.type.localeCompare(b.type) || a.field.localeCompare(b.field) || a.writer.localeCompare(b.writer));
  return { items };
}

/** 读取策略覆盖类型的 object_edits 及对象当前属性（只读）。 */
export async function readOverrideRows(db, model) {
  const { rows } = await db.query(
    `SELECT e.type, e.id, e.overrides, e.deleted, o.properties
       FROM ${db.schema}.object_edits e
       LEFT JOIN ${db.schema}.objects o
         ON o.projection = e.projection AND o.owner = e.owner AND o.type = e.type AND o.id = e.id
      WHERE e.projection = $1 AND e.type = ANY($2::text[])
      ORDER BY e.type, e.id, e.owner`,
    [model.projection, [...POLICY_TYPES]],
  );
  return rows.map(row => ({
    type: row.type,
    id: row.id,
    overrides: row.overrides ?? {},
    deleted: row.deleted === true,
    properties: row.properties ?? {},
  }));
}

/**
 * merges: [{ target: { id, revision, properties }, merged: [{ id, properties }] }]。
 * 旧的合并把被合并组织的名称写进了目标的 aliases；CRM 组织切换到 latest_value 后，aliases 会回到
 * CRM 的值，所以先把这些名称记进 MDN 负责的 mergedAliases。只与目标的 name 去重：旧合并写进
 * aliases 的名称正是要保留的，与 CRM 别名重复只是冗余。MDN 登记的组织不受策略影响，跳过。
 */
export function planMergedAliasBackfill(merges) {
  const plan = [];
  for (const { target, merged } of merges) {
    if (!isSourceObject('Organization', target.id, target.properties ?? {})) continue;
    const current = dedupeNames(target.properties?.mergedAliases ?? []);
    const next = mergeOrganizationAliases(target.properties ?? {}, merged.map(org => org.properties ?? {}));
    if (JSON.stringify(next) === JSON.stringify(current)) continue;
    plan.push({ organization: { type: 'Organization', id: target.id }, expectedRevision: target.revision, mergedAliases: next });
  }
  return plan;
}

// 仅当整套对账定义不存在时才能创建。不能因规则改名、删除或冻结而绕过原游标。
function checkInstallation(planned, bindings, workflows, rules, published) {
  const actions = new Set(FIELD_AUTHORITY_WORKFLOWS.flatMap(w => w.steps.map(step => step.action)));
  const named = new Set(planned.map(w => w.def.name));
  for (const draft of workflows) {
    if (named.has(draft.name)) continue;
    // 旧安装器可能只创建了旧版草稿，随后首次绑定即遭引擎拒绝。保留无发布、无绑定的原样草稿。
    if (matchesWorkflow(draft, LEGACY_SOURCE_LINK_WORKFLOW) && !draft.publication &&
        !published.some(w => w.id === draft.id || w.name === draft.name) &&
        !rules.some(r => r.workflow === draft.id)) continue;
    if (draft.name === LEGACY_SOURCE_LINK_WORKFLOW.name || draft.steps?.some(step => actions.has(step.action)))
      throw new Error('存在异名对账工作流，请先核实原安装和绑定');
  }
  const targets = new Set(planned.map(w => w.targetType));
  for (const rule of rules) {
    if (targets.has(rule.query?.type) && (!rule.workflow || !workflows.some(w => w.id === rule.workflow)))
      throw new Error('对账目标存在无法核实的工作流绑定，不能按新装处理');
  }
  const existing = [...planned, ...bindings].filter(item => item.found);
  if (!existing.length) return;
  if (existing.length !== planned.length + bindings.length)
    throw new Error('对账安装不完整，请单独核实原绑定并走保留游标的受控迁移');
  for (const { found } of bindings) {
    if (!found.workflow || rules.filter(r => r.workflow === found.workflow).length !== 1)
      throw new Error('对账规则的工作流绑定缺失或被其他规则复用');
  }
}

async function prepareFieldAuthorityAutomation(svc) {
  const [existingWorkflows, existingRules, published, access] = await Promise.all([
    automationList(svc, 'workflows'),
    automationList(svc, 'rules'),
    automationList(svc, 'published_workflows'),
    svc('workbench_access', {}),
  ]);
  if (!access.canPublishWorkflows) throw new Error('当前操作身份没有发布对账工作流的权限');

  // 所有现存绑定必须在首次写入前一致。旧定义和冻结状态均留给独立迁移。
  const planned = FIELD_AUTHORITY_WORKFLOWS.map(({ targetType, ...def }) => {
    const found = namedDefinition(existingWorkflows, def.name);
    checkWorkflow(found, def, targetType, published);
    return { targetType, def, found };
  });
  const bindings = FIELD_AUTHORITY_AUTOMATE_RULES.map(({ workflowName, ...def }) => {
    const plan = planned.find(item => item.def.name === workflowName);
    const found = namedDefinition(existingRules, def.name);
    checkRule(found, { ...def, workflow: plan.found?.id });
    return { def, workflowName, found };
  });

  checkInstallation(planned, bindings, existingWorkflows, existingRules, published);
  const workflows = [];
  for (const { targetType, def, found } of planned) {
    const { id, revision } = found ?? await svc('save_workflow', { ...def, revision: 0 });
    const visible = published.some(item => item.id === id && item.revision === revision && item.targetType === targetType);
    if (!visible) await svc('publish_workflow', { id, revision, targetType });
    workflows.push({ id, name: def.name, revision, targetType });
  }

  return async () => {
    // 规则绑定 Workflow ID，运行器选取该 ID 的当前发布态。保存规则前读回确切版本。
    const current = await automationList(svc, 'published_workflows');
    const drafts = await automationList(svc, 'workflows');
    for (const { id, name, revision, targetType } of workflows) {
      const draft = namedDefinition(drafts, name);
      const plan = planned.find(item => item.def.name === name);
      if (!current.some(item => item.id === id && item.revision === revision && item.targetType === targetType) ||
          draft?.id !== id || draft.revision !== revision || !matchesWorkflow(draft, plan.def)) {
        throw new Error(`无法确认对账工作流的确切发布定义：${name}@${revision}`);
      }
    }
    const currentRules = await automationList(svc, 'rules');
    for (const { def, workflowName, found } of bindings) {
      const workflow = workflows.find(item => item.name === workflowName).id;
      const currentRule = namedDefinition(currentRules, def.name);
      if (currentRule?.id !== found?.id || currentRule?.revision !== found?.revision ||
          currentRules.some(r => r.workflow === workflow && r.id !== found?.id))
        throw new Error(`对账绑定在安装期间已变化：${def.name}`);
      checkRule(currentRule, { ...def, workflow });
    }
    const rules = [];
    for (const { def, workflowName, found } of bindings) {
      const workflow = workflows.find(item => item.name === workflowName).id;
      const saved = found ?? await svc('save_rule', { ...def, workflow, revision: 0 });
      rules.push({ id: saved.id, name: saved.name, revision: saved.revision, workflow });
    }
    const installed = await automationList(svc, 'rules');
    for (const rule of rules) {
      const found = namedDefinition(installed, rule.name);
      if (found?.id !== rule.id || found.revision !== rule.revision || found.workflow !== rule.workflow ||
          !found.enabled || found.error || !matchesRule(found, { ...bindings.find(item => item.def.name === rule.name).def, workflow: rule.workflow })) {
        throw new Error(`无法确认已启用的对账规则：${rule.name}@${rule.revision}`);
      }
    }
    return { workflows, rules };
  };
}

export async function saveFieldAuthorityAutomation(svc) {
  return (await prepareFieldAuthorityAutomation(svc))();
}

function assertFieldAuthorityRelease(model) {
  try {
    model.action('ReconcileSourceLinks');
    model.action('ReconcileTargetLinks');
    if (!model.functions.has('InspectSourceLinks')) throw new Error('InspectSourceLinks 缺失');
  } catch {
    throw new Error('当前生效的方案版本没有 ReconcileSourceLinks 或 ReconcileTargetLinks：请先安装 MDNCompany 0.8.3，再运行 --apply。');
  }
}

/** 网关查询结果为 { ref: { type, id }, revision, properties }。 */
const queriedObject = item => ({ id: item.ref?.id, revision: item.revision, properties: item.properties ?? {} });

/**
 * --apply 的全部步骤，按顺序执行；gateway 提供 queryAll / follow / action / svc（见 createGatewayClient）。
 * pipelineInputDir 是 D1 回写文件所在目录（命令行总会传入），其中还有 MDN 登记的对象时一条都不写。
 * 合并名称回填失败时在切换策略前中止；单个对象对账失败记入 reconciled.failed，其余继续。
 */
export async function applyFieldAuthority({ db, access, model, setConflictPolicy, gateway, pipelineInputDir }) {
  assertFieldAuthorityRelease(model);
  if (pipelineInputDir !== undefined) assertCrmWritebackHasOnlyCrmObjects(pipelineInputDir);

  const bindAutomation = await prepareFieldAuthorityAutomation(gateway.svc);

  // 1. 切换 Organization 策略之前，把旧合并写进 aliases 的名称补进 mergedAliases。
  const merges = [];
  for (const target of (await gateway.queryAll('Organization')).map(queriedObject)) {
    if (!isSourceObject('Organization', target.id, target.properties)) continue;
    const merged = (await gateway.follow({ type: 'Organization', id: target.id }, 'mergedAliases', 'Organization')).map(queriedObject);
    if (merged.length) merges.push({ target, merged });
  }
  const backfill = planMergedAliasBackfill(merges);
  for (const input of backfill) {
    await gateway.action('UpdateOrganizationProfile', mergedAliasesRequestId(input.organization.id, input.expectedRevision), input);
  }

  // 2. 字段权威策略（每个类型完整映射）。
  const policies = await applyEditPolicies(db, access, model, setConflictPolicy, { fieldAuthority: true });

  // 3. 对账工作流与规则。
  const automation = await bindAutomation();

  // 4. 存量对账后从同一规则读回未决关系与拟变更。
  const reconciled = { failed: [] };
  const runId = randomUUID();
  for (const type of RECONCILE_TYPES) {
    reconciled[type] = 0;
    for (const object of (await gateway.queryAll(type)).map(queriedObject)) {
      if (!isSourceObject(type, object.id, object.properties)) continue;
      try {
        await gateway.action('ReconcileSourceLinks', reconcileBackfillRequestId(type, object.id, runId), { object: { type, id: object.id } });
      } catch (error) {
        reconciled.failed.push({ type, id: object.id, error: error instanceof Error ? error.message : String(error) });
        continue;
      }
      reconciled[type] += 1;
    }
  }

  return {
    mergedAliases: { targetsWithMerges: merges.length, updated: backfill.map(input => input.organization.id) },
    policies: policies.map(({ type }) => type),
    automation,
    reconciled,
    unresolved: (await inspectExistingLinks(gateway)).flatMap(row => row.differences.filter(item => item.issue)
      .map(item => ({ object: row.object, ...item }))),
  };
}

export async function inspectExistingLinks(gateway, { legacy = false, scanned = {} } = {}) {
  // 旧方案没有声明归属属性。旧网关能读取目标，所有旧边按归属不明处理。
  const graph = legacy && {
    read: object => gateway.svc('read_object', { object }),
    follow: (object, link) => gateway.svc('follow_links', { object, link }),
    async readLinks(object, link) {
      return (await this.follow(object, link)).map(target => ({ target, properties: {} }));
    },
  };
  const reports = [];
  for (const type of RECONCILE_TYPES) {
    const visible = await gateway.queryAll(type);
    const sources = visible.filter(({ ref, properties }) => isSourceObject(type, ref.id, properties));
    scanned[type] = { visible: visible.length, sources: sources.length };
    for (const { ref: object } of sources) {
      const report = legacy ? await inspectSourceLinksInGraph(graph, object) : await gateway.evaluate('InspectSourceLinks', { object });
      reports.push(report);
    }
  }
  return reports;
}

/** 网关客户端：POST JSON，查询按 cursor 翻页；错误信息不含令牌。 */
export function createGatewayClient({ gatewayUrl, token, fetchImpl = fetch }) {
  const base = gatewayUrl.replace(/\/+$/, '');
  async function post(path, body) {
    const res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (!res.ok) {
      const error = new Error(`${path} HTTP ${res.status}: ${text.slice(0, 500)}`);
      error.status = res.status;
      throw error;
    }
    return text ? JSON.parse(text) : {};
  }
  async function pages(query) {
    const items = [];
    let cursor;
    for (let page = 0; page < 1000; page += 1) {
      const data = await post('/ontology/query', { query: cursor ? { ...query, cursor } : query });
      items.push(...(data.items ?? []));
      const next = data.nextCursor ?? data.cursor;
      if (!next || next === cursor) return items;
      cursor = next;
    }
    throw new Error(`查询 ${query.type} 超过 1000 页`);
  }
  return {
    svc: (op, body = {}) => post(`/ontology/services/${op}`, body),
    queryAll: type => pages({ type }),
    follow: (objectRef, link, targetType) => pages({ type: targetType, from: { object: objectRef, link } }),
    evaluate: (name, input) => post('/ontology/functions', { function: name, input }),
    action: (name, requestId, input) => post('/ontology/actions', { action: name, requestId, input }),
  };
}

function parseArgs(argv) {
  const opts = { mode: 'report', home: undefined, engine: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--report') opts.mode = 'report';
    else if (arg === '--apply') opts.mode = 'apply';
    else if (arg === '--home') opts.home = resolve(argv[++i] ?? '');
    else if (arg === '--engine') opts.engine = resolve(argv[++i] ?? '');
    else throw new Error(`未知参数 ${arg}；用法：apply-field-authority.mjs [--report | --apply] [--home <dir>] [--engine <dir>]`);
  }
  return opts;
}

/** 按 setup-local-resident.mjs 的方式在进程内打开引擎；不初始化数据库结构。 */
async function openEngine({ engineDir, manifestPath }) {
  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
  const [
    { loadInstallation },
    { openInstallation },
    { Access },
    { setConflictPolicy },
    implModule,
    databaseModule,
    residentHost,
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/edit-history.js'),
    fromEngine('packages/runtime/implementation.js').catch(() => ({})),
    fromEngine('packages/runtime/database.js').catch(() => ({})),
    import('./resident-host.mjs'),
  ]);
  const coreDigest = typeof implModule.implementationDigest === 'function' ? implModule.implementationDigest() : null;
  const computeOntologyRuntimeId =
    typeof databaseModule.computeOntologyRuntimeId === 'function' ? databaseModule.computeOntologyRuntimeId : null;
  const installation = await residentHost.loadInstallationWithExtras(manifestPath, loadInstallation, process.env);
  const openOpts = residentHost.buildOpenInstallationOptions(installation, coreDigest, computeOntologyRuntimeId);
  const { db, metadata } = openInstallation(installation, openOpts);
  residentHost.applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId);
  return { db, metadata, Access, setConflictPolicy };
}

async function main(argv) {
  const opts = parseArgs(argv);
  const home = opts.home ?? process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company');
  const envFile = join(home, 'env');
  if (existsSync(envFile)) {
    for (const [key, value] of Object.entries(parseEnvFile(readFileSync(envFile, 'utf8')))) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
  const engineDir = opts.engine ?? process.env.MDN_FOUNDRY_ENGINE_DIR;
  if (!engineDir || !existsSync(engineDir)) {
    throw new Error('找不到 Foundry 引擎目录：用 --engine 指定，或在 env 中设置 MDN_FOUNDRY_ENGINE_DIR。');
  }
  // D1 管道读取的回写目录（deploy/activate-d1-pipelines.mjs 的 INPUT_DIR）。
  const pipelineInputDir = join(home, 'pipeline-inputs');
  const engine = await openEngine({ engineDir, manifestPath: join(home, 'installation', 'installation.json') });
  try {
    const model = await engine.metadata.active();
    const tokens = JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8'));
    const gateway = createGatewayClient({
      gatewayUrl: process.env.MDN_GATEWAY_URL ?? process.env.PUBLIC_URL ?? 'http://127.0.0.1:4780',
      token: tokens.tokens.operator.token,
    });
    if (opts.mode === 'report') {
      const report = buildOverrideReport(await readOverrideRows(engine.db, model));
      const scanned = {};
      const links = await inspectExistingLinks(gateway, { legacy: !model.functions.has('InspectSourceLinks'), scanned });
      console.log(JSON.stringify({
        mode: 'report',
        ontologyVersion: model.document.version,
        overrides: report.items,
        definitionDigest: model.digest,
        scanned,
        links,
        crmWriteback: inspectCrmWriteback(pipelineInputDir),
        rolloutOrder: FIELD_AUTHORITY_ROLLOUT_ORDER,
      }, null, 2));
      return;
    }
    const access = await engine.Access.load(engine.db, { owner: 'deployment', scopes: [] });
    const summary = await applyFieldAuthority({
      db: engine.db,
      access,
      model,
      setConflictPolicy: engine.setConflictPolicy,
      gateway,
      pipelineInputDir,
    });
    console.log(JSON.stringify({ mode: 'apply', ontologyVersion: model.document.version, ...summary }, null, 2));
    if (summary.reconciled.failed.length) process.exitCode = 1;
  } finally {
    await engine.db.close?.();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
