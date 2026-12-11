/**
 * 引擎编辑冲突策略的唯一写入入口。
 *
 * 引擎的 setConflictPolicy 按整行保存（总策略、字段策略、来源优先级一起覆盖），
 * 少传一项就会把已有的字段策略或来源优先级清空。所以这里每次调用都传完整的
 * { propertyPolicies, sourcePriorities }，并在写入前先校验全部类型和字段，
 * 任何一项不在当前模型中就一条都不写。
 */
import { deriveEditPolicies } from '../implementation.mjs';

/** 字段权威上线前的策略：CRM 导入的组织与人员整体由 MDN 人工值优先。 */
export const LEGACY_EDIT_POLICIES = Object.freeze([
  Object.freeze({ type: 'Organization', policy: 'user_wins' }),
  Object.freeze({ type: 'Person', policy: 'user_wins' }),
]);

function modelProperties(model, type) {
  try {
    return model.object(type).properties ?? {};
  } catch {
    return undefined;
  }
}

/**
 * fieldAuthority: false 写入 LEGACY_EDIT_POLICIES（映射为空对象）；
 * fieldAuthority: true 写入 deriveEditPolicies() 推导的策略。返回每次 setConflictPolicy 的结果。
 */
export async function applyEditPolicies(db, access, model, setConflictPolicy, { fieldAuthority } = {}) {
  if (typeof fieldAuthority !== 'boolean') {
    throw new TypeError('applyEditPolicies 需要显式传入 fieldAuthority: true 或 false');
  }
  const policies = fieldAuthority
    ? deriveEditPolicies()
    : LEGACY_EDIT_POLICIES.map(({ type, policy }) => ({ type, policy, propertyPolicies: {}, sourcePriorities: {} }));
  for (const { type, propertyPolicies, sourcePriorities } of policies) {
    const properties = modelProperties(model, type);
    if (!properties) throw new Error(`编辑策略的类型 ${type} 不在当前模型中，未写入任何策略。`);
    for (const field of [...Object.keys(propertyPolicies), ...Object.keys(sourcePriorities)]) {
      if (!Object.hasOwn(properties, field)) throw new Error(`编辑策略的字段 ${type}.${field} 不在当前模型中，未写入任何策略。`);
    }
  }
  const applied = [];
  for (const { type, policy, propertyPolicies, sourcePriorities } of policies) {
    applied.push(await setConflictPolicy(db, access, model, type, policy, { propertyPolicies, sourcePriorities }));
  }
  return applied;
}
