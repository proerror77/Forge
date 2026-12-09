#!/usr/bin/env node
/**
 * Idempotent PersonalLife Workshop (`personal-life-workshop`) SolutionPackage installer & upgrader.
 *
 * Adopts the live PersonalLife v1.4.0 ontology on :4781 in-place via Foundry's
 * SolutionInstaller.reconcileLegacyInstall (or upgrades cleanly if already installed with a new
 * solutionConfigDigest), then seeds default object_views for Commitment, Task, Event, Matter,
 * Person, and Relationship.
 *
 * Usage:
 *   node personal-foundry/deploy/install-workshop-solution.mjs [--dry-run]
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PERSONAL_LIFE_OBJECT_VIEWS,
  buildPersonalLifeOverlay,
  buildPersonalLifeSolutionPackage,
} from '../workshop/solution-package.mjs';
import {
  installOrUpgradeWorkshopSolution,
  loadEnvIntoProcess,
  loadOperatorAuth,
} from '../../scripts/workshop-installer-lib.mjs';

const dryRun = process.argv.includes('--dry-run');
const homeDir = resolve(process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal'));
const envPath = join(homeDir, 'env');
const vars = loadEnvIntoProcess(envPath);

const engineDir = resolve(process.env.MDN_FOUNDRY_ENGINE_DIR ?? vars.MDN_FOUNDRY_ENGINE_DIR);
const manifestPath = resolve(
  process.env.EIGOS_SOLUTION_MANIFEST ??
    vars.EIGOS_SOLUTION_MANIFEST ??
    join(homeDir, 'installation', 'installation.json'),
);
const tokensPath = resolve(
  process.env.MDN_PERSONAL_TOKENS_FILE ??
    vars.MDN_PERSONAL_TOKENS_FILE ??
    join(homeDir, 'tokens.json'),
);
const auth = loadOperatorAuth(tokensPath);
const gatewayUrl = (
  process.env.PERSONAL_GATEWAY_URL ??
  auth.gatewayUrl ??
  'http://127.0.0.1:4781'
).replace(/\/+$/, '');

const pkg = await buildPersonalLifeSolutionPackage({
  engineDir,
  ontologyPackagePath: join(homeDir, 'installation', 'ontology.json'),
});
const overlay = buildPersonalLifeOverlay();

const report = await installOrUpgradeWorkshopSolution({
  engineDir,
  manifestPath,
  owner: auth.owner || 'sonic-personal',
  gatewayUrl,
  token: auth.token,
  pkg,
  overlay,
  objectViews: PERSONAL_LIFE_OBJECT_VIEWS,
  outputDir: join(homeDir, 'installation', 'workshop'),
  dryRun,
  retryOptions: { retries: 4, timeoutMs: 45_000, backoffMs: 1500 },
});

console.log(JSON.stringify(report, null, 2));
