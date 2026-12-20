-- 使用有权只读 PersonalLife 的本地 psql 会话，按当前投影与 owner 核对。
-- 仅输出不一致和待复核项。脚本不会重发、回填或认定外部服务未收到。
\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = pg_catalog, eigos_personal_v100;
-- 无有效安装时不能把空结果解释成核对成功。
DO $$
BEGIN
  IF (SELECT count(*) FROM ontology o JOIN releases r ON r.digest = o.release
      WHERE o.id = 'PersonalLife' AND r.state = 'active' AND r.projection IS NOT NULL) <> 1 THEN
    RAISE EXCEPTION 'PersonalLife active projection missing';
  END IF;
END $$;
WITH active AS (
  SELECT r.projection FROM ontology o JOIN releases r ON r.digest = o.release
  WHERE o.id = 'PersonalLife' AND r.state = 'active'
), records AS (
  SELECT o.owner, o.id, o.properties->>'status' AS status,
         o.properties->>'operation' AS operation, o.properties->>'connector' AS connector,
         o.properties->>'errorMessage' LIKE 'DELIVERY\_UNKNOWN:%' AS uncertain
  FROM objects o JOIN active a ON a.projection = o.projection
  WHERE o.type = 'ExternalSyncRecord'
), effects AS (
  SELECT e.id, e.owner, e.payload->>'syncRecordId' AS record_id, e.payload->>'operation' AS operation,
         e.payload->>'connector' AS connector, e.state, e.attempts, e.lease_until,
         count(*) OVER (PARTITION BY e.owner, e.payload->>'syncRecordId') AS copies
  FROM action_effects e
  WHERE e.ontology = 'PersonalLife' AND e.handler IN (
    'FeishuConnectorEffect', 'GwsConnectorEffect', 'FeishuConnectorEffectV2', 'GwsConnectorEffectV2')
), checks AS (
  SELECT e.id AS effect_id, e.attempts, e.state AS effect_state, r.status AS record_state,
         CASE
           WHEN e.id IS NULL AND r.status IN ('queued', 'dispatched', 'failed') THEN 'missing_effect'
           WHEN e.id IS NULL THEN NULL
           WHEN r.id IS NULL THEN 'missing_record'
           WHEN e.copies > 1 THEN 'multiple_effects'
           WHEN (r.connector, r.operation) IS DISTINCT FROM (e.connector, e.operation) THEN 'identity_mismatch'
           WHEN r.uncertain OR (e.state = 'failed' AND r.status = 'queued') THEN 'delivery_unknown'
           WHEN e.state = 'completed' AND r.status <> 'dispatched' THEN 'missing_success_receipt'
           WHEN e.state IN ('failed', 'canceled') AND r.status = 'dispatched' THEN 'check_external_success'
           WHEN e.state = 'canceled' AND r.status = 'queued' THEN 'canceled_still_queued'
           WHEN e.state = 'working' AND e.lease_until < now() THEN 'lease_expired'
           WHEN e.state IN ('pending', 'working') AND r.status = 'queued' THEN 'pending_delivery_or_receipt'
           WHEN e.state IN ('pending', 'working') THEN 'pending_finalization'
         END AS issue
  FROM effects e FULL JOIN records r ON r.owner = e.owner AND r.id = e.record_id
)
SELECT effect_id, attempts, effect_state, record_state, issue
FROM checks WHERE issue IS NOT NULL ORDER BY issue, effect_id;
ROLLBACK;
