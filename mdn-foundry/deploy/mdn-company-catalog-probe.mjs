import { timingSafeEqual, createHash } from 'node:crypto';

// Catalog-side statements in Foundry 852d507 for an existing Solution.
// Tenant-scoped receipt and bundle writes run after the role is reset.
export const companyPublicationCatalogPrivileges = {
  storage_identity: ['SELECT'],
  ontology: ['SELECT', 'INSERT', 'UPDATE'],
  releases: ['SELECT', 'INSERT', 'UPDATE'],
  solution_installation_alignments: ['SELECT'],
  solution_installations: ['SELECT'],
  candidate_bundles: ['SELECT'],
  candidate_bundle_evaluations: ['SELECT'],
  bundle_evaluation_policy: ['SELECT'],
  bundle_activation_receipts: ['SELECT', 'INSERT', 'UPDATE'],
  release_evaluation_policy: ['SELECT'],
  release_evaluation_receipts: ['INSERT'],
  pipeline_definitions: ['SELECT'],
  ml_model_artifacts: ['SELECT'],
  resource_grants: ['SELECT'],
  security_memberships: ['SELECT'],
  security_epoch: ['SELECT'],
  accounts: ['SELECT'],
  object_policies: ['SELECT'],
  property_security: ['SELECT'],
  ontology_resource_projects: ['SELECT'],
  object_sets: ['SELECT', 'UPDATE'], // SHARE lock requires a write privilege.
  reservation_dispatches: ['SELECT'],
  tasks: ['SELECT', 'UPDATE'], // FOR UPDATE and continuation migration.
  index_transactions: ['SELECT'],
  workflow_runs: ['SELECT', 'UPDATE'], // FOR UPDATE for waiting approvals.
  workflow_steps: ['SELECT'], // Online queue receipt inspection.
  action_effects: ['SELECT'],
  scenarios: ['SELECT', 'UPDATE'],
  scenario_actions: ['SELECT'],
  objects: ['SELECT', 'INSERT'],
  links: ['SELECT', 'INSERT'],
  object_edits: ['SELECT', 'INSERT', 'DELETE'],
  source_values: ['SELECT', 'INSERT', 'DELETE'],
  edit_policies: ['SELECT'],
  change_commits: ['SELECT'],
  semantic_indexes: ['SELECT', 'INSERT', 'DELETE'],
  semantic_vectors: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  semantic_index_cursors: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
};

export const runtimeQueueBlockerStates = Object.freeze({
  tasks: Object.freeze(['submitted', 'working', 'input-required']),
  indexTransactions: Object.freeze(['pending', 'working', 'failed']),
  workflowRuns: Object.freeze(['pending', 'working', 'failed', 'waiting-proposal', 'waiting-approval']),
  actionEffects: Object.freeze(['pending', 'working']),
});

// Publication uses the runtime pool plus the configured catalog role on each
// maintenance host. Expose only an authenticated, read-only result from that pool.
export function mountCompanyCatalogProbe(app, { db, token, catalogRole = null }) {
  const digest = value => createHash('sha256').update(value).digest();
  const expected = digest('Bearer ' + token);
  app.get('/forge-rollout/catalog-access', async (req, res) => {
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const evidence = { protocol: 'mdn-company-catalog-access-v1', ontology: 'MDNCompany', authorized: false };
    try {
      Object.assign(evidence, await db.transaction(async tx => {
        await db.query('SET TRANSACTION READ ONLY', [], tx);
        if (catalogRole !== null) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(catalogRole)) throw new Error('Invalid catalog role');
          await db.query(`SET LOCAL ROLE "${catalogRole}"`, [], tx);
        }
        const checks = Object.entries(companyPublicationCatalogPrivileges).flatMap(([table, privileges]) =>
          privileges.map(privilege => [db.schema + '.' + table, privilege]));
        const { rows: [row] } = await db.query(`
          SELECT s.id::text AS "storageId", o.release,
            (SELECT required_policy FROM ${db.schema}.release_evaluation_policy WHERE ontology=o.id) AS "releasePolicy",
            NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS checked(rel)
              WHERE to_regclass(rel) IS NULL OR row_security_active(to_regclass(rel))) AND
            (SELECT bool_and(coalesce(has_table_privilege(current_user, to_regclass(rel), privilege), false))
               FROM unnest($2::text[], $3::text[]) AS needed(rel, privilege)) AS authorized
          FROM ${db.schema}.storage_identity s CROSS JOIN ${db.schema}.ontology o
          WHERE s.singleton AND o.id='MDNCompany'`, [
          [
            'objects',
            'solution_installations',
            'solution_installation_alignments',
            'tasks',
            'index_transactions',
            'workflow_runs',
            'workflow_steps',
            'action_effects',
            'scenarios',
            'scenario_actions',
          ].map(table => db.schema + '.' + table),
          checks.map(([table]) => table),
          checks.map(([, privilege]) => privilege),
        ], tx);
        if (!row) return {};
        if (row.authorized === true) {
          const { rows: [queue] } = await db.query(`
            SELECT
              (SELECT count(*)::int FROM ${db.schema}.tasks
                WHERE ontology = 'MDNCompany' AND state = ANY($1::text[])) AS tasks,
              (SELECT count(*)::int FROM ${db.schema}.index_transactions
                WHERE ontology = 'MDNCompany' AND state = ANY($2::text[])) AS "indexTransactions",
              (SELECT count(*)::int FROM ${db.schema}.workflow_runs
                WHERE ontology = 'MDNCompany' AND state = ANY($3::text[])) AS "workflowRuns",
              (SELECT count(*)::int FROM ${db.schema}.action_effects
                WHERE ontology = 'MDNCompany' AND state = ANY($4::text[])) AS "actionEffects",
              (SELECT count(*)::int FROM ${db.schema}.workflow_runs w
                WHERE w.ontology = 'MDNCompany'
                  AND w.state = 'waiting-approval'
                  AND jsonb_typeof(w.body->'proposal') = 'object'
                  AND w.proposal_task IS NOT NULL
                  AND w.proposal_scenario IS NOT NULL
                  AND w.proposal_deadline IS NOT NULL
                  AND w.token IS NULL
                  AND w.lease_until IS NULL
                  AND w.error IS NULL
                  AND (
                    w.release = $5::text
                    OR EXISTS (
                      SELECT 1 FROM ${db.schema}.releases prior
                      JOIN ${db.schema}.releases live_r ON live_r.digest = $5::text
                      WHERE prior.digest = w.release
                        AND prior.state = 'retired'
                        AND prior.projection = live_r.projection
                    )
                  )
                  AND EXISTS (
                    SELECT 1 FROM ${db.schema}.scenarios sc
                    WHERE sc.id = w.proposal_scenario
                      AND sc.owner = w.owner
                      AND sc.state = 'open'
                      AND sc.workflow_run_id = w.id
                      AND (sc.review_status IS NULL OR sc.review_status <> 'rejected')
                      AND (
                        sc.release = w.release
                        OR EXISTS (
                          SELECT 1 FROM ${db.schema}.releases sc_r
                          JOIN ${db.schema}.releases live_r ON live_r.digest = $5::text
                          WHERE sc_r.digest = sc.release
                            AND sc_r.projection = live_r.projection
                        )
                      )
                  )
                  AND EXISTS (
                    SELECT 1 FROM ${db.schema}.tasks pt
                    WHERE pt.id = w.proposal_task
                      AND pt.owner = w.owner
                      AND pt.state = 'completed'
                      AND (pt.cognitive_context IS NULL OR pt.cognitive_context->>'evidenceVersion' IS NULL)
                  )) AS "migratableWaitingApprovals"`, [
            [...runtimeQueueBlockerStates.tasks],
            [...runtimeQueueBlockerStates.indexTransactions],
            [...runtimeQueueBlockerStates.workflowRuns],
            [...runtimeQueueBlockerStates.actionEffects],
            row.release,
          ], tx);
          const tasks = Number(queue?.tasks ?? 0);
          const indexTransactions = Number(queue?.indexTransactions ?? 0);
          const workflowRuns = Number(queue?.workflowRuns ?? 0);
          const actionEffects = Number(queue?.actionEffects ?? 0);
          const migratableWaitingApprovals = Math.min(
            workflowRuns,
            Math.max(0, Number(queue?.migratableWaitingApprovals ?? 0)),
          );
          row.runtimeQueue = {
            blockers: tasks + indexTransactions + workflowRuns + actionEffects,
            tasks,
            indexTransactions,
            workflowRuns,
            actionEffects,
            migratableWaitingApprovals,
          };
        }
        return row;
      }));
    } catch { /* Role assumption or catalog read failed. */ }
    res.json(evidence);
  });
}
