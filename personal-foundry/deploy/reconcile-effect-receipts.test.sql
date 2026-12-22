-- 仅在临时的空 PostgreSQL 17 数据库执行。若已有同名 schema，立即退出。
\set ON_ERROR_STOP on
CREATE SCHEMA eigos_personal_v100;
SET search_path = eigos_personal_v100;
CREATE TABLE ontology(id text, release text);
CREATE TABLE releases(digest text, state text, projection text);
CREATE TABLE objects(owner text, projection text, id text, type text, properties jsonb);
CREATE TABLE action_effects(id text, owner text, ontology text, handler text, payload jsonb, state text, attempts int, lease_until timestamptz);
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
  CASE WHEN i=3 THEN 'completed' ELSE 'failed' END,3,NULL FROM generate_series(1,4) i;
INSERT INTO objects SELECT 'a', 'live', 'r'||i, 'ExternalSyncRecord',
  jsonb_build_object('operation','self_notify','connector','feishu_im','status',
    CASE WHEN i=8 THEN 'dispatched' ELSE 'queued' END) FROM generate_series(5,8) i;
INSERT INTO action_effects SELECT 'e'||i, 'a', 'PersonalLife',
  CASE WHEN i=6 THEN 'FeishuConnectorEffect' ELSE 'FeishuConnectorEffectV2' END,
  jsonb_build_object('syncRecordId','r'||i,'operation','self_notify','connector','feishu_im'),
  CASE WHEN i=5 THEN 'pending' ELSE 'working' END,1,
  CASE WHEN i=7 THEN now()-interval '1 minute' WHEN i>5 THEN now()+interval '10 minutes' END
  FROM generate_series(5,8) i;
-- e1/e2 delivery_unknown, e4 missing_record, e5/e6 pending_delivery_or_receipt,
-- e7 lease_expired, e8 pending_finalization. The completed e3 is not a blocker.
\ir reconcile-effect-receipts.sql

-- Both published handler generations block a switch, even if the lease expired
-- or the business receipt is already final. Simulate in a disposable txn.
BEGIN;
SAVEPOINT before_check;
\set ON_ERROR_STOP off
\ir effect-dispatch-preflight.sql
\set refusal :SQLSTATE
\set ON_ERROR_STOP on
ROLLBACK TO SAVEPOINT before_check;
SELECT :'refusal' = '55000' AS blocked \gset
\if :blocked
\else
  DO $$ BEGIN RAISE EXCEPTION 'Upgrade allowed with live effects'; END $$;
\endif
ROLLBACK;

-- Prove successful drain checks never requeue unknown deliveries.
BEGIN;
UPDATE action_effects SET state='completed', lease_until=NULL WHERE id IN ('e5','e6','e7','e8');
UPDATE objects SET properties=jsonb_set(properties,'{status}','"dispatched"') WHERE id IN ('r5','r6','r7');
\ir effect-dispatch-preflight.sql
DO $$
BEGIN
  IF (SELECT count(*) FROM action_effects WHERE id IN ('e1','e2') AND state='failed' AND attempts=3) <> 2
     OR NOT EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND granted AND mode='ExclusiveLock'
                    AND relation='eigos_personal_v100.action_effects'::regclass) THEN
    RAISE EXCEPTION 'Unexpected replay or missing dispatch fence';
  END IF;
END $$;
ROLLBACK;
