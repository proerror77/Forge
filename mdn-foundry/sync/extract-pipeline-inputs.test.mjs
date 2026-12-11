import assert from 'node:assert/strict';
import test from 'node:test';
import { FIELD_AUTHORITY } from '../implementation.mjs';
import * as extractor from './extract-pipeline-inputs.mjs';

const live = (type, id, properties = {}) => ({ ref: { type, id }, revision: 2, properties: { id, name: id, ...properties } });

// 这两个文件经 D1 管道写回 CrmOrganizationSource / CrmPersonSource。字段权威上线后这两个数据源的字段
// 取最新值：写回 MDN 登记的对象，会让抽取之后、管道运行之前的 MDN 修改被旧值盖掉。
test('CRM 回写只导出 CRM 来源的组织和联系人', () => {
  const orgs = extractor.crmOrganizationRows([
    live('Organization', 'org-acc_1', { sourceId: '1' }),
    live('Organization', 'org-par_2', { sourceId: '2' }),
    live('Organization', 'org-mandonothing'),
  ]);
  assert.deepEqual(orgs.map(row => row.id), ['org-acc_1', 'org-par_2']);
  assert.equal(orgs[0].externalId, 'crm:1');

  const persons = extractor.crmPersonRows([live('Person', 'person-con_1', { sourceId: '1' }), live('Person', 'person-sonic')]);
  assert.deepEqual(persons.map(row => row.id), ['person-con_1']);
});

test('CRM 回写判定 CRM 对象的前缀与字段权威规则一致', () => {
  assert.deepEqual(extractor.CRM_ORGANIZATION_ID_PREFIXES, FIELD_AUTHORITY.Organization.sourceObject.idPrefixes);
  assert.deepEqual(extractor.CRM_PERSON_ID_PREFIXES, FIELD_AUTHORITY.Person.sourceObject.idPrefixes);
});
