#!/usr/bin/env node
/**
 * Idempotent MDNCompany Workshop (`mdn-company-workshop`) SolutionPackage installer & upgrader.
 *
 * Adopts the live MDNCompany v0.7.2 ontology on :4780 in-place via Foundry's
 * SolutionInstaller.reconcileLegacyInstall (or upgrades cleanly if already installed with a new
 * solutionConfigDigest), then seeds default object_views for Decision, Opportunity, OutreachThread,
 * SalesCollateralRequest, and CommunicationIntake.
 *
 * Usage:
 *   node mdn-foundry/deploy/install-workshop-solution.mjs [--dry-run]
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MDN_COMPANY_OBJECT_VIEWS,
  buildMdnCompanyOverlay,
  buildMdnCompanySolutionPackage,
} from '../workshop/solution-package.mjs';
import {
  installOrUpgradeWorkshopSolution,
  loadEnvIntoProcess,
  loadOperatorAuth,
} from '../../scripts/workshop-installer-lib.mjs';

const dryRun = process.argv.includes('--dry-run');
const homeDir = resolve(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'));
const envPath = join(homeDir, 'env');
const vars = loadEnvIntoProcess(envPath);

const engineDir = resolve(process.env.MDN_FOUNDRY_ENGINE_DIR ?? vars.MDN_FOUNDRY_ENGINE_DIR);
const manifestPath = resolve(
  process.env.FOUNDRY_SOLUTION_MANIFEST ??
    vars.FOUNDRY_SOLUTION_MANIFEST ??
    join(homeDir, 'installation', 'installation.json'),
);
const tokensPath = resolve(
  process.env.MDN_COMPANY_TOKENS_FILE ??
    vars.MDN_COMPANY_TOKENS_FILE ??
    join(homeDir, 'tokens.json'),
);
const auth = loadOperatorAuth(tokensPath);
const gatewayUrl = (
  process.env.MDN_COMPANY_GATEWAY_URL ??
  auth.gatewayUrl ??
  'http://127.0.0.1:4780'
).replace(/\/+$/, '');

const pkg = await buildMdnCompanySolutionPackage({
  engineDir,
  ontologyPackagePath: join(homeDir, 'installation', 'ontology.json'),
});
const overlay = buildMdnCompanyOverlay();

const report = await installOrUpgradeWorkshopSolution({
  engineDir,
  manifestPath,
  owner: auth.owner || 'sonic',
  gatewayUrl,
  token: auth.token,
  pkg,
  overlay,
  objectViews: MDN_COMPANY_OBJECT_VIEWS,
  outputDir: join(homeDir, 'installation', 'workshop'),
  dryRun,
  retryOptions: { retries: 5, timeoutMs: 60_000, backoffMs: 2000 },
});

console.log(JSON.stringify(report, null, 2));
