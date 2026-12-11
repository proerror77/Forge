// 按名称匹配组织时统一使用的读取函数。
// aliases 归 CRM（CRM 组织）或 MDN（MDN 登记的组织），mergedAliases 是合并进来的组织名称，由 MDN 维护；
// 两者都要参与匹配，被合并组织的名称才能继续匹配到目标组织。

const usable = value => typeof value === 'string' && value.trim().length > 0;
const list = value => (Array.isArray(value) ? value : []);

/** 组织的全部名称：name、可选的 legalName、aliases、mergedAliases，去重并保持这个顺序。 */
export function organizationNames(properties = {}, { includeLegalName = false } = {}) {
  const p = properties ?? {};
  const names = [
    p.name,
    ...(includeLegalName ? [p.legalName] : []),
    ...list(p.aliases),
    ...list(p.mergedAliases),
  ];
  return [...new Set(names.filter(usable))];
}
