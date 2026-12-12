import { timingSafeEqual, createHash } from 'node:crypto';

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
        const requirements = {
          ontology: ['SELECT', 'INSERT', 'UPDATE'],
          releases: ['SELECT', 'INSERT', 'UPDATE'],
          objects: ['SELECT', 'INSERT'],
          links: ['SELECT', 'INSERT'],
          object_edits: ['SELECT', 'INSERT'],
          source_values: ['SELECT', 'INSERT'],
          candidate_bundles: ['SELECT', 'INSERT'],
          solution_installation_alignments: ['SELECT', 'INSERT'],
          solution_installations: ['SELECT', 'INSERT', 'UPDATE'],
        };
        const checks = Object.entries(requirements).flatMap(([table, privileges]) =>
          privileges.map(privilege => [db.schema + '.' + table, privilege]));
        const { rows: [row] } = await db.query(`
          SELECT s.id::text AS "storageId", o.release,
            NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS checked(rel)
              WHERE row_security_active(to_regclass(rel))) AND
            (SELECT bool_and(coalesce(has_table_privilege(current_user, to_regclass(rel), privilege), false))
               FROM unnest($2::text[], $3::text[]) AS needed(rel, privilege)) AS authorized
          FROM ${db.schema}.storage_identity s CROSS JOIN ${db.schema}.ontology o
          WHERE s.singleton AND o.id='MDNCompany'`, [
          ['objects', 'solution_installations', 'solution_installation_alignments'].map(table => db.schema + '.' + table),
          checks.map(([table]) => table),
          checks.map(([, privilege]) => privilege),
        ], tx);
        return row ?? {};
      }));
    } catch { /* Role assumption or catalog read failed. */ }
    res.json(evidence);
  });
}
