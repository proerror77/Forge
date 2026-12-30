-- psql -X -qAt -v ON_ERROR_STOP=1 -v schema=... -v owner=... -v ontology=... -v actor=... -f ...
-- 只输出一条 JSON 审核计划。缺失、多版本、不同身份及非完整文件快照不允许自动补齐。
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH active AS (
  SELECT s.owner, s.ontology, s.created_by, s.id AS schedule_id, s.interval_seconds, s.skip_unchanged,
         p.id AS pipeline_id, p.name AS pipeline, p.definition_digest, p.target_datasource,
         c.id AS connection_id, c.name AS connection_name, c.config->>'path' AS input_path, o.release
  FROM :"schema".pipeline_sync_schedules s
  JOIN :"schema".ontology o ON o.id = s.ontology
  JOIN :"schema".pipeline_definitions p ON p.id = s.pipeline_id AND p.owner = s.owner AND p.ontology = s.ontology
  JOIN :"schema".data_connections c ON c.owner = s.owner AND c.ontology = s.ontology
    AND c.name = p.definition #>> '{inputs,0,connectionName}'
  WHERE s.enabled AND s.owner = :'owner' AND s.ontology = :'ontology'
    AND jsonb_array_length(p.definition->'inputs') = 1
    AND c.kind = 'file_csv' AND c.sync_mode = 'snapshot' AND c.config->>'path' LIKE '/%'
), eligible AS (
  SELECT * FROM active WHERE created_by = :'actor' AND skip_unchanged AND (
    (ontology = 'MDNCompany' AND pipeline IN (
      'comm-intake-pipeline', 'comm-intake-wechat-pipeline',
      'crm-organizations-pipeline', 'crm-persons-pipeline', 'feishu-bound-task-completion-pipeline',
      'meeting-minutes-pipeline', 'schedule-events-pipeline', 'sales-assets-pipeline', 'pipe-mdn-site-crawl', 'pipe-mdn-crm-funnel-link'
    )) OR (ontology = 'PersonalLife' AND pipeline = 'personal-subs-billing-evidence-pipeline')
  )
), manifest AS (
  SELECT jsonb_build_object(
    'owner', owner, 'ontology', ontology, 'actor', created_by, 'release', release,
    'bindings', jsonb_agg(jsonb_build_object(
      'scheduleId', schedule_id, 'pipelineId', pipeline_id, 'pipeline', pipeline,
      'connectionId', connection_id, 'connection', connection_name, 'inputPath', input_path,
      'definitionDigest', definition_digest) ORDER BY pipeline)
  ) AS bindings
  FROM eligible GROUP BY owner, ontology, created_by, release
  HAVING count(*) = count(DISTINCT pipeline) AND count(*) = count(DISTINCT connection_id)
    AND ((ontology = 'MDNCompany' AND count(*) IN (8, 9, 10)) OR (ontology = 'PersonalLife' AND count(*) = 1))
), health AS (
  SELECT jsonb_build_object(
    'name', 'freshness-pipe-mdn-intent-cluster-refresh', 'kind', 'freshness',
    'target', jsonb_build_object('kind', 'pipeline', 'pipelineId', i.pipeline_id),
    'config', h.config, 'cooldownSeconds', h.cooldown_seconds, 'enabled', true, 'egressTarget', NULL
  ) AS candidate
  FROM active i JOIN active g ON g.owner = i.owner AND g.ontology = i.ontology
  JOIN :"schema".data_health_checks h ON h.owner = g.owner AND h.ontology = g.ontology
    AND h.kind = 'freshness' AND h.target->>'kind' = 'pipeline'
    AND h.target->>'pipelineId' = g.pipeline_id::text AND h.name = 'freshness-pipe-mdn-gsc-sync' AND h.enabled
  WHERE i.ontology = 'MDNCompany' AND i.pipeline = 'pipe-mdn-intent-cluster-refresh'
    AND i.target_datasource = 'BuyerIntentClusterRefreshSource' AND i.connection_name = 'mdn-gsc-queries-csv'
    AND g.pipeline = 'pipe-mdn-gsc-sync' AND g.connection_name = 'mdn-gsc-sync-csv'
    AND g.interval_seconds = 86400 AND i.interval_seconds = g.interval_seconds
    AND NOT EXISTS (
      SELECT 1 FROM :"schema".data_health_checks e WHERE e.owner = i.owner AND e.ontology = i.ontology AND
        (e.name = 'freshness-pipe-mdn-intent-cluster-refresh' OR
          (e.kind = 'freshness' AND e.target->>'pipelineId' = i.pipeline_id::text))
    )
)
SELECT jsonb_build_object(
  'manifest', (SELECT bindings FROM manifest),
  'healthCandidate', (SELECT candidate FROM health),
  'eligibleCount', (SELECT count(*) FROM eligible)
);
ROLLBACK;
