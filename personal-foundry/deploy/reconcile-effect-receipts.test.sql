-- 仅在临时的空 PostgreSQL 17 数据库执行。若已有同名 schema，立即退出。
\set ON_ERROR_STOP on
CREATE SCHEMA eigos_personal_v100;
SET search_path = eigos_personal_v100;
CREATE TABLE ontology(id text, release text);
CREATE TABLE releases(digest text, state text, projection text);
CREATE TABLE objects(owner text, projection text, id text, type text, properties jsonb);
CREATE TABLE action_effects(id text, owner text, ontology text, handler text, payload jsonb, state text, attempts int);
INSERT INTO ontology VALUES ('PersonalLife','current');
INSERT INTO releases VALUES ('current','active','live'), ('previous','retired','old');
INSERT INTO objects SELECT 'a', 'live', 'r'||i, 'ExternalSyncRecord',
  jsonb_build_object('operation','self_notify','connector','feishu_im','status',
  CASE WHEN i=1 THEN 'queued' WHEN i=2 THEN 'failed' ELSE 'dispatched' END,
  'errorMessage',CASE WHEN i=2 THEN 'DELIVERY_UNKNOWN: verify' END) FROM generate_series(1,3) i;
INSERT INTO objects VALUES ('b','live','r1','ExternalSyncRecord','{"status":"approved"}'),
                            ('a','old','r1','ExternalSyncRecord','{"status":"dispatched"}');
INSERT INTO action_effects SELECT 'e'||i, 'a', 'PersonalLife','FeishuConnectorEffect',
  jsonb_build_object('syncRecordId','r'||i,'operation','self_notify','connector','feishu_im'),
  CASE WHEN i=3 THEN 'completed' ELSE 'failed' END,3 FROM generate_series(1,4) i;
-- 预期 e1、e2 为 delivery_unknown，e4 为 missing_record，其余不输出。
\ir reconcile-effect-receipts.sql
