// 只忽略网关添加的元数据。新增的执行选项必须经过明确审核，不能被旧安装器吞掉。
import { isDeepStrictEqual } from 'node:util';

export function namedDefinition(items, name) {
  const matches = items.filter(item => item.name === name);
  if (matches.length > 1) throw new Error(`有多个同名的自动化定义：${name}`);
  const item = matches[0];
  if (item && (!item.id || !Number.isSafeInteger(item.revision) || item.revision < 1 ||
      items.filter(other => other.id === item.id).length !== 1))
    throw new Error(`绑定标识或版本不明确：${name}`);
  return item;
}

export async function automationList(svc, operation) {
  const { items, hasMore } = await svc(operation, {});
  if (hasMore || !Array.isArray(items)) throw new Error(`${operation} 返回的定义不完整，无法安全安装`);
  return items;
}

export function matchesWorkflow(found, def) {
  if (!found) return false;
  const { id, revision, publication, publicationGeneration, ...body } = found;
  return isDeepStrictEqual(body, def);
}

export function checkWorkflow(found, def, targetType, published) {
  const matches = published.filter(w => w.name === def.name || (found && w.id === found.id));
  if (!found && !matches.length) return;
  if (!matchesWorkflow(found, def)) throw new Error(`同名工作流的定义不同：${def.name}`);
  const [live] = matches;
  if (matches.length !== 1 || live.id !== found.id || live.revision !== found.revision ||
      live.targetType !== targetType || found.publication?.revision !== found.revision ||
      found.publication.targetType !== targetType ||
      (live.name !== undefined && live.name !== def.name) ||
      (live.description !== undefined && live.description !== def.description))
    throw new Error(`工作流的草稿与发布指针不同，请先检查：${def.name}`);
}

export function matchesRule(found, def) {
  const { id, revision, lastScan, error, ...body } = found;
  return !error && isDeepStrictEqual(body, def.query ? { ...def, query: { where: {}, ...def.query } } : def);
}

export function checkRule(found, def) {
  if (!found) return;
  if (found.enabled !== true) throw new Error(`规则冻结或启用状态未知：${def.name}`);
  if (!matchesRule(found, def))
    throw new Error(`同名规则绑定或定义不同，请单独执行保留游标的受控迁移：${def.name}`);
}
