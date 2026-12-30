#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants as fsConstants, createReadStream, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

const protocol = 'mdn-company-rollout-v1';
const ontology = 'MDNCompany';
const solution = 'mdn-company-workshop';
const hex = /^[a-f0-9]{64}$/u;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
const phase = process.argv[2];
const prepareOperations = new Set(['prepare_solution_upgrade', 'prepare_solution_rollback']);
const stagedOperations = new Set(['activate_solution_upgrade', 'activate_prepared_solution_recovery', 'evaluate_bundle_gate']);
let input;
let observed;
let conflict;
let queueState;
let loadedConfig;
let loadedMode;

function requireCondition(condition, reason) {
  if (!condition) throw new Error(reason);
}

function absolute(path) {
  requireCondition(typeof path === 'string' && isAbsolute(path), 'ABSOLUTE_FILE_REQUIRED');
  return path;
}

const read = path => readFileSync(absolute(path));
const json = path => JSON.parse(read(path));
const sha = path => createHash('sha256').update(read(path)).digest('hex');

function origin(text) {
  const url = new URL(text);
  requireCondition(
    url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === text,
    'LOOPBACK_ORIGIN_REQUIRED',
  );
  return url.origin;
}

function token(path) {
  const value = read(path).toString('utf8').trim();
  requireCondition(value.length > 0 && !/[\r\n]/u.test(value), 'INVALID_CONFIGURED_BEARER');
  return value;
}

function requirePrivatePath(path, directory = false) {
  const info = lstatSync(absolute(path));
  requireCondition((directory ? info.isDirectory() : info.isFile()) &&
    info.uid === process.getuid() && (info.mode & 0o077) === 0, 'PRODUCTION_CONFIG_NOT_PRIVATE');
}

async function checkDeploymentMode(config, configPath) {
  const isolated = config.isolated === true && config.mode === undefined && config.production === undefined;
  const production = config.mode === 'production' && config.isolated === undefined;
  requireCondition(isolated || production, 'CONFIGURED_DEPLOYMENT_MODE_MISMATCH');
  if (!production) return 'isolated';

  requirePrivatePath(dirname(configPath), true);
  requirePrivatePath(configPath);
  for (const tokenPath of [config.residentTokenFile, config.omcpTokenFile, config.maintenanceTokenFile].filter(Boolean)) {
    requirePrivatePath(tokenPath);
  }
  const approval = config.production;
  requireCondition(approval?.archiveDigest === input.digest, 'PRODUCTION_ARCHIVE_NOT_APPROVED');
  requireCondition(approval.evaluationPlanDigest === null ||
    (typeof approval.evaluationPlanDigest === 'string' && hex.test(approval.evaluationPlanDigest)),
  'PRODUCTION_EVALUATION_POLICY_NOT_APPROVED');
  const backup = approval.backup;
  requireCondition(backup && hex.test(backup.sha256) && hex.test(backup.manifestSha256), 'PRODUCTION_BACKUP_RECEIPT_REQUIRED');
  for (const path of [backup.path, backup.manifestPath, backup.dumpPath]) requirePrivatePath(path);
  requireCondition(sha(backup.path) === backup.sha256 && sha(backup.manifestPath) === backup.manifestSha256,
    'PRODUCTION_BACKUP_RECEIPT_MISMATCH');
  const manifest = json(backup.manifestPath);
  const receipt = json(backup.path);
  requireCondition(manifest.format === 'mdn-company-schema-backup-v1' &&
    receipt.format === 'mdn-company-backup-restore-v1' && manifest.target === config.target &&
    manifest.schema === 'eigos_v030' && manifest.installationId === config.identity.installationId &&
    isDeepStrictEqual(manifest.baseline, approval.baseline) && uuid.test(manifest.storageId) &&
    receipt.restoreExitCode === 0 && receipt.manifestSha256 === backup.manifestSha256 &&
    hex.test(manifest.dumpSha256) && receipt.dumpSha256 === manifest.dumpSha256 &&
    receipt.restored?.schema === manifest.schema && receipt.restored.storageId === manifest.storageId &&
    receipt.restored.anchorId === config.identity.installationId &&
    isDeepStrictEqual(receipt.restored.workshop, manifest.baseline.workshop) &&
    isDeepStrictEqual(receipt.restored.resident, manifest.baseline.resident),
  'PRODUCTION_BACKUP_RESTORE_MISMATCH');
  const dumpHash = createHash('sha256');
  for await (const chunk of createReadStream(backup.dumpPath)) dumpHash.update(chunk);
  requireCondition(dumpHash.digest('hex') === manifest.dumpSha256, 'PRODUCTION_BACKUP_DUMP_MISMATCH');
  config.production.backupStorageId = manifest.storageId;
  return 'production';
}

function checkProductionBaseline(config, baseline) {
  const approved = config.production.baseline;
  requireCondition(approved?.workshop && approved.resident && baseline?.workshop && baseline.resident &&
    isDeepStrictEqual(approved.workshop, baseline.workshop) &&
    isDeepStrictEqual(approved.resident, baseline.resident), 'PRODUCTION_BASELINE_NOT_APPROVED');
}

function checkCandidate({ identity, expected, packagePath, implementationPath, overlayPath, runtimePath }) {
  requireCondition(identity.solutionId === solution && identity.ontologyId === ontology &&
    typeof identity.customerId === 'string' && typeof identity.owner === 'string' && uuid.test(identity.installationId),
  'INVALID_INSTALLATION_IDENTITY');
  requireCondition(typeof expected.version === 'string' && [
    expected.definitionDigest, expected.packageDigest, expected.implementationDigest, expected.runtimeId, expected.runtimeSha256,
  ].every(value => typeof value === 'string' && hex.test(value)), 'INVALID_EXPECTED_DIGESTS');
  const pkg = json(packagePath);
  const overlay = json(overlayPath);
  requireCondition(pkg.format === 'mdn-solution-package-v1' && pkg.solutionId === solution &&
    pkg.version === expected.version && pkg.packageDigest === expected.packageDigest &&
    pkg.ontologyPackage?.ontology === ontology && pkg.ontologyPackage?.version === expected.version &&
    pkg.ontologyPackage?.digest === expected.definitionDigest, 'SOLUTION_PACKAGE_MISMATCH');
  requireCondition(overlay.format === 'mdn-solution-overlay-v1' && overlay.customerId === identity.customerId &&
    (overlay.ontologyId ?? ontology) === ontology && (overlay.organizationId ?? null) === (identity.organizationId ?? null),
  'OVERLAY_IDENTITY_MISMATCH');
  requireCondition(sha(implementationPath) === expected.implementationDigest && sha(runtimePath) === expected.runtimeSha256,
    'PAYLOAD_FILE_DIGEST_MISMATCH');
  return { pkg, overlay };
}

function api(config, identity) {
  const resident = origin(config.residentOrigin);
  const omcp = origin(config.omcpOrigin);
  requireCondition(resident !== omcp, 'OMCP_PROCESS_MUST_BE_INDEPENDENT');
  const residentToken = token(config.residentTokenFile);
  const omcpToken = token(config.omcpTokenFile);
  async function request(base, route, bearer, body, timeout = 5000) {
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { authorization: 'Bearer ' + bearer, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      const reason = detail?.reason ?? detail?.code;
      const code = typeof reason === 'string' && /^[A-Z_]{1,80}$/u.test(reason) ? reason : undefined;
      throw Object.assign(new Error(code ?? 'FOUNDRY_HTTP_' + response.status), {
        status: response.status, code, nativeMessage: detail?.error,
      });
    }
    return response.json();
  }
  const svc = (name, values = {}) => request(resident, '/ontology/services/' + name, residentToken, {
    ...values, _ontology: ontology, ...(identity.organizationId && { _organization: identity.organizationId }),
  });
  const get = installationId => svc('get_solution_installation', { installationId });
  const checkIdentity = row => requireCondition(uuid.test(row?.id) && row.owner === identity.owner &&
    row.ontology === ontology && row.solutionId === solution && row.customerId === identity.customerId,
  'WORKSHOP_INSTALLATION_IDENTITY_MISMATCH');
  function maintenance(path, bearer = residentToken) {
    const base = origin(path);
    requireCondition(base !== resident && base !== omcp, 'MAINTENANCE_ORIGIN_MUST_BE_INDEPENDENT');
    const service = async (name, values = {}) => {
      const args = {...values, _ontology: ontology, ...(identity.organizationId && { _organization: identity.organizationId })};
      const route = '/ontology/services/' + name;
      if (!prepareOperations.has(name)) {
        if (!stagedOperations.has(name)) return request(base, route, bearer, args);
        return request(base, route, bearer, args).catch(cause => {
          if (!cause.failedStage) cause.failedStage = name;
          throw cause;
        });
      }
      try {
        const receipt = await request(base, route, bearer, args, 30_000);
        if (![receipt?.installation?.id, receipt?.preparedRelease, receipt?.bundleDigest].every(value =>
          typeof value === 'string') || !uuid.test(receipt.installation.id) ||
          !hex.test(receipt.preparedRelease) || !hex.test(receipt.bundleDigest)) {
          throw new SyntaxError('Invalid native prepare receipt');
        }
        return receipt;
      } catch (cause) {
        const reason = cause.status ? cause.message : cause.name === 'TimeoutError' ? 'FOUNDRY_PREPARE_TIMEOUT'
          : cause instanceof SyntaxError ? 'FOUNDRY_PREPARE_RESPONSE_INVALID' : 'FOUNDRY_PREPARE_TRANSPORT_ERROR';
        throw Object.assign(new Error(reason), { status: cause.status, code: cause.code,
          nativeMessage: cause.nativeMessage, failedStage: name });
      }
    };
    service.catalog = () => request(base, '/forge-rollout/catalog-access', bearer);
    service.evaluation = target => (target
      ? request(base, '/forge-rollout/release-evaluation/' + target.release + '/' + target.bundle, bearer, {}, 45_000)
      : request(base, '/forge-rollout/release-evaluation/ready/ready', bearer)
    ).catch(cause => {
      if (!cause.failedStage) cause.failedStage = 'release_evaluation';
      throw cause;
    });
    return service;
  }
  const previous = maintenance(config.previousMaintenanceOrigin);
  const candidate = maintenance(config.candidateMaintenanceOrigin);
  requireCondition(config.previousMaintenanceOrigin !== config.candidateMaintenanceOrigin, 'DISTINCT_MAINTENANCE_BINDINGS_REQUIRED');
  const reader = maintenance(config.maintenanceOrigin, token(config.maintenanceTokenFile ?? config.residentTokenFile));
  requireCondition(input.maintenance?.origin === config.maintenanceOrigin, 'MAINTENANCE_ORIGIN_MISMATCH');
  return {
    previous, candidate, reader,
    async installed() {
      const rows = (await reader('list_solution_installations', { solutionId: solution, customerId: identity.customerId }))
        .items.filter(row => row.state === 'installed');
      requireCondition(rows.length === 1, 'WORKSHOP_INSTALLATION_NOT_UNIQUE');
      const row = await reader('get_solution_installation', { installationId: rows[0].id });
      checkIdentity(row);
      requireCondition(row.state === 'installed' && row.id === rows[0].id && row.ontologyRelease === rows[0].ontologyRelease,
        'WORKSHOP_INSTALLATION_MOVED_DURING_READ');
      return row;
    },
    async readback() {
      const [foundry, access, gateway, list] = await Promise.all([
        request(resident, '/health', residentToken), svc('workbench_access'),
        request(omcp, '/health?fresh=1', omcpToken),
        svc('list_solution_installations', { solutionId: solution, customerId: identity.customerId }),
      ]);
      const company = gateway.ontologies?.company;
      const runtimeId = foundry.ontologyRuntimeIds?.[ontology] ?? foundry.implementationDigest;
      requireCondition(foundry.status === 'ok' && access.ontology === ontology && hex.test(foundry.definitionDigest) &&
        hex.test(foundry.ontologyRelease) && hex.test(runtimeId) && access.release === foundry.ontologyRelease &&
        (!foundry.extraSolutionsParity || foundry.extraSolutionsParity.ok === true), 'FOUNDRY_READBACK_NOT_HEALTHY');
      requireCondition(gateway.ok === true && gateway.service === 'mdn-mcp' && company?.ok === true &&
        company.ontology === ontology && company.endpoint === resident + '/mcp' && company.version === access.version &&
        company.releaseId === access.release && company.definitionDigest === foundry.definitionDigest,
      'OMCP_READBACK_MISMATCH');
      const installed = list.items.filter(row => row.state === 'installed');
      requireCondition(installed.length === 1, 'WORKSHOP_INSTALLATION_NOT_UNIQUE');
      const receipt = await get(installed[0].id);
      checkIdentity(receipt);
      requireCondition(receipt.state === 'installed' && receipt.ontologyRelease === installed[0].ontologyRelease,
        'WORKSHOP_INSTALLATION_MOVED_DURING_READ');
      let ancestor = receipt;
      const visited = new Set();
      while (ancestor.id !== identity.installationId) {
        const parent = ancestor.details?.baseInstallationId;
        requireCondition(uuid.test(parent) && !visited.has(parent) && visited.size < 32, 'WORKSHOP_LINEAGE_MISMATCH');
        visited.add(parent);
        ancestor = await get(parent);
        checkIdentity(ancestor);
        requireCondition(ancestor.id === parent && ancestor.state === 'superseded', 'WORKSHOP_LINEAGE_MISMATCH');
      }
      return {
        workshop: {
          id: receipt.id, version: receipt.solutionVersion, release: receipt.ontologyRelease, packageDigest: receipt.packageDigest,
          solutionConfigDigest: receipt.solutionConfigDigest, bundleDigest: receipt.bundleDigest,
        },
        resident: { version: access.version, release: access.release, definitionDigest: foundry.definitionDigest, runtimeId },
        omcp: { endpoint: company.endpoint, release: company.releaseId, version: company.version },
      };
    },
    resolvePackage: (pkg, overlay) => candidate('resolve_solution_for_customer', { package: pkg, overlay }),
  };
}

function durableRename(from, to) {
  renameSync(from, to);
  const directory = openSync(dirname(to), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

function writeJournal(path, state) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  durableRename(temp, path);
}

function runtimePayload(config, pkg) {
  const descriptor = json(input.runtimePath);
  requireCondition(descriptor.format === 'mdn-company-runtime-files-v1' && descriptor.files &&
    typeof descriptor.files === 'object' && !Array.isArray(descriptor.files) &&
    hex.test(descriptor.overlaySha256) && sha(input.overlayPath) === descriptor.overlaySha256,
  'RUNTIME_OVERLAY_SHA_MISMATCH');
  const keys = Object.keys(descriptor.files).sort();
  requireCondition(isDeepStrictEqual(keys, [...config.runtimeFiles].sort()) &&
    keys.includes('runtime/mcp-permissions-matrix.json') && keys.includes('omcp/runtime/gateway.mjs') &&
    keys.includes('omcp/runtime/app-scopes.json'), 'RUNTIME_INVENTORY_MISMATCH');
  const files = new Map(keys.map(key => {
    requireCondition(/^(?:runtime\/(?:(?:sync|lib)\/[\w.-]+\.mjs|sync\/(?:comm-intake-archive\.required\.json|[\w.-]+\.swift)|mcp-permissions-matrix\.json)|omcp\/runtime\/(?:gateway\.mjs|app-scopes\.json|oauth21\.mjs))$/u.test(key),
      'INVALID_RUNTIME_FILE_PATH');
    const value = descriptor.files[key];
    requireCondition(typeof value === 'string', 'INVALID_RUNTIME_FILE');
    const bytes = Buffer.from(value, 'base64');
    requireCondition(bytes.length > 0 && bytes.toString('base64') === value, 'INVALID_RUNTIME_FILE');
    return [key, bytes];
  }));
  const matrix = JSON.parse(files.get('runtime/mcp-permissions-matrix.json'));
  requireCondition(matrix.ontology?.definitionDigest === input.expected.definitionDigest &&
    matrix.ontology.version === input.expected.version, 'RUNTIME_POLICY_MATRIX_MISMATCH');
  files.set('installation/ontology.json', Buffer.from(JSON.stringify(pkg.ontologyPackage) + '\n'));
  files.set('installation/implementation.mjs', read(input.implementationPath));
  files.set('installation/installation.json', Buffer.from(JSON.stringify({
    format: 'ontology-installation-v1', definition: 'ontology.json', definitionDigest: input.expected.definitionDigest,
    implementation: { file: 'implementation.mjs', sha256: input.expected.implementationDigest },
  }) + '\n'));
  return { files };
}

function assertSlot(slot, files) {
  for (const [key, bytes] of files) {
    const path = join(slot, key);
    requireCondition(realpathSync(path) === path && read(path).equals(bytes), 'RUNTIME_SLOT_DRIFT');
  }
}

function previousSlotDigests(config, slot) {
  const required = ['installation/installation.json', 'installation/ontology.json', 'installation/implementation.mjs'];
  return Object.fromEntries([...required, ...config.runtimeFiles].map(key => {
    const path = join(slot, key);
    if (!existsSync(path)) {
      requireCondition(!required.includes(key), 'PREVIOUS_RUNTIME_FILE_MISMATCH');
      return [key, null];
    }
    requireCondition(realpathSync(path) === path, 'PREVIOUS_RUNTIME_FILE_MISMATCH');
    return [key, sha(path)];
  }));
}

function stageSlot(root, files) {
  const slot = join(root, input.digest);
  if (!existsSync(slot)) {
    const staging = join(root, '.stage-' + randomUUID());
    mkdirSync(staging, { mode: 0o700 });
    for (const [key, content] of files) {
      const path = join(staging, key);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, content, { mode: 0o600, flag: 'wx', flush: true });
    }
    durableRename(staging, slot);
  }
  assertSlot(slot, files);
  return slot;
}

function validateRuntimeConfig(config, mode, { checkAuditLog = true } = {}) {
  const pointer = absolute(config.activeSlot);
  const state = absolute(config.stateDirectory);
  requireCondition(lstatSync(pointer).isSymbolicLink() && realpathSync(state) === state &&
    lstatSync(state).isDirectory() && (lstatSync(state).mode & 0o077) === 0, 'INVALID_RUNTIME_DIRECTORY');
  const restart = realpathSync(absolute(config.restartCommand));
  requireCondition(!restart.startsWith(state + '/') && !restart.startsWith(realpathSync(config.previousSlot) + '/') &&
    lstatSync(restart).isFile() && (lstatSync(restart).mode & 0o100) !== 0, 'UNTRUSTED_RESTART_COMMAND');
  if (checkAuditLog && config.auditLogPath !== undefined) {
    const auditPath = absolute(config.auditLogPath);
    const auditDir = dirname(auditPath);
    requireCondition(existsSync(auditDir), 'INVALID_AUDIT_LOG_PATH');
    const resolvedDir = realpathSync(auditDir);
    requireCondition(resolvedDir !== state && !resolvedDir.startsWith(state + '/'), 'INVALID_AUDIT_LOG_PATH');
    if (mode === 'production') {
      requirePrivatePath(auditDir, true);
      if (existsSync(auditPath)) requirePrivatePath(auditPath);
    } else if (existsSync(auditPath)) {
      requireCondition(lstatSync(auditPath).isFile(), 'INVALID_AUDIT_LOG_PATH');
    }
  }
  return restart;
}

function sanitizeAuditErrorCode(cause) {
  const code = cause?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(code)) return code;
  const message = cause?.message;
  if (typeof message === 'string' && /^[A-Z0-9_]{1,64}$/u.test(message)) return message;
  return 'AUDIT_WRITE_ERROR';
}

function appendAuditEntry(config, mode, record) {
  if (typeof config?.auditLogPath !== 'string') return {};
  try {
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(config.auditLogPath, flags, 0o600);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || (mode === 'production' && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
        throw new Error('AUDIT_LOG_UNSAFE_FILE');
      }
      const entry = {
        recordedAt: new Date().toISOString(),
        protocol: record.protocol,
        phase: record.phase,
        target: record.target,
        digest: record.digest,
        identity: record.identity,
        status: record.status,
        ...(record.reason !== undefined && { reason: record.reason }),
        ...(record.failedStage !== undefined && { failedStage: record.failedStage }),
        ...(record.foundryStatus !== undefined && { foundryStatus: record.foundryStatus }),
        ...(record.runtimeQueue !== undefined && { runtimeQueue: record.runtimeQueue }),
        ...(record.recovery !== undefined && { recovery: record.recovery }),
        ...(record.supersedePrepared !== undefined && { supersedePrepared: record.supersedePrepared }),
        ...(record.installationId !== undefined && { installationId: record.installationId }),
        ...(record.release !== undefined && { release: record.release }),
        ...(record.bundleDigest !== undefined && { bundleDigest: record.bundleDigest }),
      };
      writeSync(fd, JSON.stringify(entry) + '\n', undefined, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return {};
  } catch (cause) {
    const auditErrorCode = sanitizeAuditErrorCode(cause);
    try {
      process.stderr.write(JSON.stringify({
        warning: 'AUDIT_LOG_WRITE_FAILED',
        phase: record.phase,
        status: record.status,
        auditErrorCode,
      }) + '\n');
    } catch { /* Never let stderr failure discard primary stdout receipt. */ }
    return { auditWriteFailed: true, auditErrorCode };
  }
}

async function switchRuntime(config, from, to) {
  const restartCommand = validateRuntimeConfig(config, config.mode === 'production' ? 'production' : 'isolated', { checkAuditLog: false });
  const pointer = absolute(config.activeSlot);
  const active = realpathSync(pointer);
  requireCondition(active === from || active === to, 'RUNTIME_POINTER_CHANGED');
  if (active !== to) {
    const link = pointer + '.' + randomUUID();
    symlinkSync(to, link, 'dir');
    durableRename(link, pointer);
  }
  // This executable is installed by the deployer, never extracted from the release.
  // It must restart the actual resident and OMCP with normal startup checks.
  await promisify(execFile)(restartCommand, [to], { timeout: 45_000, maxBuffer: 64 * 1024 })
    .catch(() => { throw new Error('RUNTIME_RESTART_FAILED'); });
}

const receiptContains = (row, id, release, bundle) =>
  row.id === id && row.ontologyRelease === release && row.bundleDigest === bundle;
const candidateSlot = config => join(realpathSync(absolute(config.stateDirectory)), input.digest);

async function assertPhaseState(client, config, receipt, activeRelease, slots) {
  const [installed, ...readbacks] = await Promise.all([
    client.installed(),
    ...[client.reader, client.previous, client.candidate].map(service => service('workbench_access')),
  ]);
  requireCondition(receiptContains(installed, receipt.id, receipt.release, receipt.bundle ?? receipt.bundleDigest) &&
    readbacks.every(result => result.ontology === ontology && result.release === activeRelease),
  'FOUNDRY_INSTALLATION_CHANGED');
  requireCondition(slots.includes(realpathSync(absolute(config.activeSlot))), 'RUNTIME_POINTER_CHANGED');
}

const evaluationProtocol = 'mdn-company-release-evaluation-v1';
const nativeEvaluationContract = 'solution-activation-evidence-v1';
const nativePreparedRecoveryContract = 'prepared-solution-recovery-v1';
const staticPolicy = 'mdn-company-release-gate-v1';
const scenarioPolicy = 'mdn-company-scenario-eval-suite-v1';
const expectedEvaluators = new Map([[staticPolicy, 'static_check'], [scenarioPolicy, 'agent_eval']]);
function canonicalPolicyDigest(value) {
  const ordered = item => Array.isArray(item) ? item.map(ordered)
    : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort((a, b) => a.localeCompare(b, 'en')).map(key => [key, ordered(item[key])]))
      : item;
  return createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
}
const validEvaluationSuites = suites => Array.isArray(suites) && suites.length === 2 &&
  new Set(suites.map(suite => suite.id)).size === suites.length &&
  suites.every(suite => uuid.test(suite.id) && Number.isSafeInteger(suite.revision) && suite.revision > 0 &&
    hex.test(suite.trialDigest) && uuid.test(suite.set?.id) && Number.isSafeInteger(suite.set?.revision) &&
    suite.set.revision > 0 && hex.test(suite.set.digest));
function isRollbackDataConflict(error, evaluation) {
  return error.status === 409 && (error.code === 'SOLUTION_ROLLBACK_DATA_CONFLICT' || (!evaluation && [
    'Rollback would change or hide live projection data', 'Rollback would hide live source or override fields',
  ].includes(error.nativeMessage)));
}

async function requireNativeEvaluation(service, activeRelease, runtimeId, actor) {
  let current;
  try {
    current = await service('workbench_access', {solutionEvaluation:true});
  } catch (error) {
    if (error.status !== 400 && error.status !== 404) throw error;
  }
  const capability = current?.solutionEvaluation;
  requireCondition(typeof actor === 'string' && actor.length > 0 && current?.ontology === ontology &&
    current.release === activeRelease && capability?.contract === nativeEvaluationContract &&
    capability.owner === input.identity.owner && capability.actor === actor && capability.runtimeId === runtimeId,
  'NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE');
}

async function requireNativePreparedRecovery(client, activeRelease, approval, { requireSupersede = false } = {}) {
  const actor = approval.evaluationActor ?? input.identity.owner;
  await Promise.all([
    [client.previous, input.alignmentProof.rollbackRuntimeId],
    [client.candidate, input.expected.runtimeId],
  ].map(async ([service, runtimeId]) => {
    let capability;
    try {
      capability = await service('prepared_solution_recovery_capability');
    } catch (error) {
      if (error.status !== 400 && error.status !== 404) throw error;
    }
    requireCondition(capability?.contract === nativePreparedRecoveryContract &&
      capability.ontology === ontology && capability.solutionId === solution &&
      capability.owner === input.identity.owner && capability.customerId === input.identity.customerId &&
      capability.actor === actor && capability.release === activeRelease &&
      capability.runtimeId === runtimeId && capability.engineCoreDigest === approval.recoveryEngineCoreDigest,
    'NATIVE_PREPARED_RECOVERY_UNAVAILABLE');
    if (requireSupersede) {
      requireCondition(capability.supportsSupersedePrepared === true &&
        Array.isArray(capability.operations) &&
        capability.operations.includes('supersede_prepared_solution_upgrade'),
      'NATIVE_PREPARED_SUPERSEDE_UNAVAILABLE');
    }
  }));
}

function allowLiveApprovalsEnabled() {
  return Boolean(
    loadedConfig?.allowLiveApprovals === true ||
    loadedConfig?.production?.allowLiveApprovals === true ||
    input?.allowLiveApprovals === true,
  );
}

function validRuntimeQueue(queue) {
  return Boolean(queue && typeof queue === 'object' && !Array.isArray(queue) &&
    ['blockers', 'tasks', 'indexTransactions', 'workflowRuns', 'actionEffects'].every(key =>
      Number.isSafeInteger(queue[key]) && queue[key] >= 0) &&
    queue.blockers === queue.tasks + queue.indexTransactions + queue.workflowRuns + queue.actionEffects &&
    (queue.migratableWaitingApprovals === undefined ||
      (Number.isSafeInteger(queue.migratableWaitingApprovals) &&
        queue.migratableWaitingApprovals >= 0 &&
        queue.migratableWaitingApprovals <= queue.workflowRuns)));
}

function assertEmptyRuntimeQueue(catalog) {
  if (!validRuntimeQueue(catalog?.runtimeQueue)) {
    throw Object.assign(new Error('MAINTENANCE_RUNTIME_QUEUE_UNAVAILABLE'), { failedStage: 'runtime_queue_guard' });
  }
  const allowApprovals = allowLiveApprovalsEnabled();
  const migratableApprovals = allowApprovals
    ? (Number.isSafeInteger(catalog.runtimeQueue.migratableWaitingApprovals)
        ? catalog.runtimeQueue.migratableWaitingApprovals
        : -1)
    : 0;
  if (allowApprovals && migratableApprovals < 0) {
    throw Object.assign(new Error('MAINTENANCE_RUNTIME_QUEUE_UNAVAILABLE'), { failedStage: 'runtime_queue_guard' });
  }
  const effectiveBlockers = catalog.runtimeQueue.blockers - migratableApprovals;
  if (effectiveBlockers > 0) {
    queueState = catalog.runtimeQueue;
    throw Object.assign(new Error('RUNTIME_QUEUE_NOT_EMPTY'), { failedStage: 'runtime_queue_guard' });
  }
}

async function requireEmptyRuntimeQueue(client, activeRelease, expectedStorageId) {
  for (const service of [client.previous, client.candidate]) {
    const catalog = await service.catalog();
    requireCondition(catalog.protocol === 'mdn-company-catalog-access-v1' && catalog.ontology === ontology &&
      catalog.release === activeRelease && catalog.authorized === true &&
      (expectedStorageId === undefined || catalog.storageId === expectedStorageId),
    'MAINTENANCE_CATALOG_PERMISSION_DENIED');
    assertEmptyRuntimeQueue(catalog);
  }
}

async function evaluatePolicyMode(service, approvedPlanDigest, activeRelease, catalog) {
  const policy = await service('get_bundle_policy');
  const required = policy.requiredPolicies;
  requireCondition(policy.ontology === ontology && Array.isArray(required), 'FOUNDRY_POLICY_CONFIGURATION_MISMATCH');
  const needsEvaluation = approvedPlanDigest === undefined
    ? required.some(item => expectedEvaluators.has(item.policy))
    : approvedPlanDigest !== null;
  if (approvedPlanDigest !== undefined) {
    catalog ??= await service.catalog();
    requireCondition(catalog.release === activeRelease &&
      catalog.releasePolicy === (needsEvaluation ? staticPolicy : null) &&
      required.length === (needsEvaluation ? expectedEvaluators.size : 0) &&
      Object.keys(policy).length === 2, 'FOUNDRY_POLICY_CONFIGURATION_MISMATCH');
  }
  if (needsEvaluation) {
    requireCondition([...expectedEvaluators].every(([name, kind]) => required.some(item =>
      item.policy === name && item.evaluatorKind === kind &&
      (approvedPlanDigest === undefined || Object.keys(item).length === 2))), 'FOUNDRY_POLICY_CONFIGURATION_MISMATCH');
  }
  return needsEvaluation ? canonicalPolicyDigest(policy) : null;
}

async function checkPublishers(client, activeRelease, approval, evaluationBaseline, { checkQueue = true } = {}) {
  let evaluation;
  for (const [service, expected] of [
    [client.previous, { runtimeId: input.alignmentProof?.rollbackRuntimeId,
      implementationDigest: input.alignmentProof?.implementationDigest,
      definitionDigest: evaluationBaseline?.resident.definitionDigest }],
    [client.candidate, input.expected],
  ]) {
    const [access, catalog] = await Promise.all([service('workbench_access'), service.catalog()]);
    requireCondition(access.ontology === ontology && access.release === activeRelease && access.role === 'admin' &&
      access.canAuthorWorkflows === true && access.canPublishWorkflows === true, 'MAINTENANCE_PUBLISH_PERMISSION_DENIED');
    requireCondition(catalog.protocol === 'mdn-company-catalog-access-v1' && catalog.ontology === ontology &&
      catalog.release === activeRelease && catalog.storageId === approval.backupStorageId && catalog.authorized === true &&
      Object.hasOwn(catalog, 'releasePolicy'),
    'MAINTENANCE_CATALOG_PERMISSION_DENIED');
    const policyDigest = await evaluatePolicyMode(service, approval.evaluationPlanDigest, activeRelease, catalog);
    if (policyDigest) await requireNativeEvaluation(service, activeRelease, expected.runtimeId,
      approval.evaluationActor ?? (!input.identity.organizationId ? input.identity.owner : null));
    if (evaluationBaseline && policyDigest) {
      const readiness = await service.evaluation();
      requireCondition(catalog.releasePolicy === staticPolicy && readiness.protocol === evaluationProtocol &&
        readiness.status === 'ready' && readiness.activeRelease === activeRelease &&
        readiness.runtimeId === expected.runtimeId && readiness.implementationDigest === expected.implementationDigest &&
        readiness.definitionDigest === expected.definitionDigest && readiness.planDigest === approval.evaluationPlanDigest &&
        validEvaluationSuites(readiness.evaluationSuites),
      'MAINTENANCE_EVALUATION_UNAVAILABLE');
      const prepared = {evaluationPlanDigest:readiness.planDigest, evaluationPolicyDigest:policyDigest,
        evaluationSuites:readiness.evaluationSuites};
      requireCondition(!evaluation || isDeepStrictEqual(prepared, evaluation), 'MAINTENANCE_EVALUATION_UNAVAILABLE');
      evaluation = prepared;
    }
    if (checkQueue) assertEmptyRuntimeQueue(catalog);
  }
  return evaluation;
}

async function expectGate(service, target, expected, activeRelease, approval, evaluation) {
  const bundleDigest = target.bundle;
  const gateBefore = await service('evaluate_bundle_gate', { bundleDigest });
  const policyDigest = await evaluatePolicyMode(service, approval?.evaluationPlanDigest, activeRelease);
  if (policyDigest || evaluation) {
    const suites = evaluation?.evaluationSuites;
    requireCondition(validEvaluationSuites(suites) && policyDigest === evaluation.evaluationPolicyDigest,
      'FOUNDRY_POLICY_CONFIGURATION_MISMATCH');
    await requireNativeEvaluation(service, activeRelease, expected.runtimeId,
      approval?.evaluationActor ?? (!input.identity.organizationId ? input.identity.owner : null));
    const result = await service.evaluation(target);
    requireCondition(result.protocol === evaluationProtocol && result.status === 'evaluated' &&
      result.installationId === target.id && result.activeRelease === activeRelease &&
      result.release === target.release && result.bundleDigest === bundleDigest &&
      result.runtimeId === expected.runtimeId && result.implementationDigest === expected.implementationDigest &&
      result.definitionDigest === expected.definitionDigest && hex.test(result.projectionFingerprint) && hex.test(result.planDigest) &&
      result.planDigest === evaluation.evaluationPlanDigest &&
      result.staticChecks.length > 0 && result.staticChecks.every(check => check.passed === true) &&
      Array.isArray(result.evaluations) &&
      isDeepStrictEqual(result.evaluations.map(report => ({id:report.id, revision:report.revision, trialDigest:report.trialDigest,
        set:{id:report.setId, revision:report.setRevision, digest:report.setDigest}})), suites) &&
      new Set(result.evaluations.map(report => report.evidenceId)).size === suites.length &&
      result.evaluations.every(report => uuid.test(report.evidenceId) &&
        hex.test(report.reportDigest) && hex.test(report.experimentDigest) &&
        Array.isArray(report.caseInputDigests) && report.caseInputDigests.length > 0 &&
        report.caseInputDigests.every(digest => hex.test(digest)) &&
        report.checks.length > 0 && report.checks.every(check => check.passed === true)),
    'FOUNDRY_EVALUATION_READBACK_MISMATCH');
    const summary = { activeRelease, release: target.release, projectionFingerprint: result.projectionFingerprint,
      planDigest: result.planDigest, evaluationPolicyDigest: policyDigest, definitionDigest: result.definitionDigest,
      implementationDigest: result.implementationDigest, runtimeId: result.runtimeId };
    const record = async (policy, evaluatorKind, checks, summary, evalSuiteDigest) => {
      const receipt = await service('record_bundle_evaluation', {
        bundleDigest, policy, evaluatorKind, passed: true, checks, summary,
        ...(evalSuiteDigest && { evalSuiteDigest }),
      });
      requireCondition(uuid.test(receipt.evaluation?.id) && receipt.evaluation.bundleDigest === bundleDigest &&
        receipt.evaluation.policy === policy && receipt.evaluation.evaluatorKind === evaluatorKind &&
        receipt.evaluation.passed === true, 'FOUNDRY_ATTESTATION_MISMATCH');
    };
    await record(staticPolicy, 'static_check', result.staticChecks, summary);
    const checks = result.evaluations.flatMap(report => report.checks.map(check => ({
      ...check, name: report.name + '_' + check.name,
    })));
    await record(scenarioPolicy, 'agent_eval', checks,
      { ...summary, evaluations: result.evaluations.map(({ checks, ...report }) => report) },
      createHash('sha256').update(JSON.stringify(result.evaluations)).digest('hex'));
    const gate = await service('evaluate_bundle_gate', { bundleDigest });
    requireCondition(gate.passed === true && gate.bundleDigest === bundleDigest, 'FOUNDRY_GATE_BLOCKED');
    return result.evaluations.map(report => report.evidenceId);
  } else {
    requireCondition(gateBefore.passed === true && gateBefore.bundleDigest === bundleDigest, 'FOUNDRY_GATE_BLOCKED');
    return;
  }
}

function assertBaseline(live) {
  for (const key of ['workshop', 'resident', 'omcp']) {
    requireCondition(isDeepStrictEqual(input.baseline?.[key], live[key]), 'BASELINE_CHANGED_SINCE_APOLLO_READ');
  }
}

async function checkMaintenance(client, baseline, proof, overlay) {
  const { id } = baseline.workshop;
  const [current, workbench, result, resolvedProof] = await Promise.all([
    client.installed(), client.reader('workbench_access'),
    client.reader('get_solution_installation_alignment', { installationId: id }),
    client.previous('resolve_solution_for_customer', { package: proof, overlay }),
  ]);
  requireCondition(receiptContains(current, id, baseline.workshop.release, baseline.workshop.bundleDigest) &&
    workbench.ontology === ontology && workbench.release === baseline.resident.release &&
    workbench.version === baseline.resident.version && result && Object.hasOwn(result, 'alignment'),
  'MAINTENANCE_SCOPE_OR_STORAGE_MISMATCH');
  requireCondition(resolvedProof.overlayDigest === current.overlayDigest &&
    resolvedProof.packageDigest === input.alignmentProof.packageDigest &&
    resolvedProof.resolvedOntologyDigest === baseline.resident.definitionDigest &&
    resolvedProof.solutionVersion === baseline.resident.version, 'RESIDENT_PROOF_RESOLUTION_MISMATCH');
  const actual = result.alignment;
  requireCondition(isDeepStrictEqual(input.baseline.alignment, actual), 'MAINTENANCE_ALIGNMENT_CHANGED');
  const split = baseline.workshop.release !== baseline.resident.release;
  const effective = {
    installationId: id, version: baseline.resident.version, release: baseline.resident.release,
    bundleDigest: actual?.bundleDigest ?? (split ? null : baseline.workshop.bundleDigest),
    definitionDigest: baseline.resident.definitionDigest, runtimeId: baseline.resident.runtimeId,
    packageDigest: actual?.packageDigest ?? (split ? null : baseline.workshop.packageDigest),
    solutionConfigDigest: baseline.workshop.solutionConfigDigest,
  };
  requireCondition(isDeepStrictEqual(input.baseline.effective, effective), 'EFFECTIVE_BASELINE_MISMATCH');
  if (actual) {
    requireCondition(actual.installationId === id && actual.originalRelease === baseline.workshop.release &&
      actual.originalBundleDigest === baseline.workshop.bundleDigest && actual.ontologyRelease === baseline.resident.release &&
      actual.runtimeId === baseline.resident.runtimeId && actual.definitionDigest === baseline.resident.definitionDigest &&
      actual.packageDigest === resolvedProof.packageDigest, 'MAINTENANCE_ALIGNMENT_CHANGED');
  }
  return actual;
}

function checkPriorFiles(config, live) {
  const material = input.alignmentProof;
  requireCondition(material && [material.sha256, material.packageDigest, material.rollbackRuntimeId, material.implementationDigest]
    .every(value => typeof value === 'string' && hex.test(value)), 'ALIGNMENT_PROOF_REQUIRED');
  const slot = realpathSync(absolute(config.previousSlot));
  const manifest = json(join(slot, 'installation/installation.json'));
  requireCondition(manifest.format === 'ontology-installation-v1' &&
    manifest.definition === 'ontology.json' && manifest.definitionDigest === live.resident.definitionDigest &&
    manifest.implementation?.file === 'implementation.mjs' &&
    manifest.implementation.sha256 === material.implementationDigest &&
    sha(join(slot, 'installation/implementation.mjs')) === material.implementationDigest,
  'PREVIOUS_RUNTIME_FILE_MISMATCH');
  const proofPath = absolute(material.path);
  requireCondition(sha(proofPath) === material.sha256, 'RESIDENT_PROOF_SHA_MISMATCH');
  const proof = json(proofPath);
  requireCondition(proof.solutionId === solution && proof.version === live.resident.version &&
    proof.ontologyPackage?.digest === live.resident.definitionDigest && proof.packageDigest === material.packageDigest &&
    ['views', 'pipelineTemplates', 'requiredPolicies'].every(key => Array.isArray(proof[key]) && !proof[key].length),
  'RESIDENT_PROOF_MISMATCH');
  const definitionPath = join(slot, 'installation', manifest.definition);
  let definition;
  try {
    if (realpathSync(definitionPath) === definitionPath) definition = json(definitionPath);
  } catch {
    // A missing or unreadable old definition cannot be used for recovery.
  }
  requireCondition(isDeepStrictEqual(definition, proof.ontologyPackage), 'PREVIOUS_DEFINITION_MISMATCH');
  return { slot, proof };
}

async function verify(client, config, resolved, files) {
  observed = await client.readback();
  const { expected } = input;
  requireCondition(observed.workshop.release === observed.resident.release &&
    observed.workshop.version === observed.resident.version, 'WORKSHOP_RESIDENT_BASELINE_DIVERGENCE');
  requireCondition(observed.resident.version === expected.version && observed.resident.runtimeId === expected.runtimeId &&
    observed.resident.definitionDigest === expected.definitionDigest && observed.workshop.packageDigest === expected.packageDigest &&
    observed.workshop.solutionConfigDigest === resolved.solutionConfigDigest && hex.test(observed.workshop.bundleDigest),
  'CANDIDATE_NOT_ACTIVE');
  const slot = realpathSync(absolute(config.activeSlot));
  requireCondition(slot === join(realpathSync(absolute(config.stateDirectory)), input.digest), 'RUNTIME_POINTER_CHANGED');
  assertSlot(slot, files);
  const installed = await client.installed();
  requireCondition(receiptContains(installed, observed.workshop.id, observed.resident.release, observed.workshop.bundleDigest),
    'FOUNDRY_INSTALLATION_CHANGED');
  const alignment = installed.details?.alignmentBundleDigest
    ? (await client.reader('get_solution_installation_alignment', { installationId: installed.details.baseInstallationId })).alignment
    : null;
  requireCondition((alignment?.bundleDigest ?? null) === (installed.details?.alignmentBundleDigest ?? null),
    'ALIGNMENT_READBACK_MISMATCH');
  return {
    alignment,
    installationId: observed.workshop.id, release: observed.resident.release, bundleDigest: observed.workshop.bundleDigest,
    implementationDigest: sha(join(slot, 'installation/implementation.mjs')),
  };
}

async function apply(client, config, resolved, pkg, overlay, payload, state, persist) {
  if (!state.baseline) {
    observed = await client.readback();
    assertBaseline(observed);
    const { slot, proof } = checkPriorFiles(config, observed);
    requireCondition(realpathSync(absolute(config.activeSlot)) === slot, 'RUNTIME_POINTER_CHANGED');
    await checkMaintenance(client, observed, proof, overlay);
    if (config.mode === 'production') {
      state.evaluation = await checkPublishers(client, observed.resident.release, config.production, observed);
    } else {
      const policyDigest = await evaluatePolicyMode(client.candidate, undefined, observed.resident.release);
      if (policyDigest) {
        const [previous, candidate, previousPolicyDigest] = await Promise.all([client.previous.evaluation(),
          client.candidate.evaluation(), evaluatePolicyMode(client.previous, undefined, observed.resident.release)]);
        requireCondition(previous.protocol === evaluationProtocol && candidate.protocol === evaluationProtocol &&
          previous.status === 'ready' && candidate.status === 'ready' && previous.planDigest === candidate.planDigest &&
          hex.test(candidate.planDigest) && previousPolicyDigest === policyDigest &&
          validEvaluationSuites(candidate.evaluationSuites) &&
          isDeepStrictEqual(previous.evaluationSuites, candidate.evaluationSuites), 'MAINTENANCE_EVALUATION_UNAVAILABLE');
        state.evaluation = {evaluationPlanDigest:candidate.planDigest, evaluationPolicyDigest:policyDigest,
          evaluationSuites:candidate.evaluationSuites};
      }
      await requireEmptyRuntimeQueue(client, observed.resident.release);
    }
    state.baseline = observed;
    state.previousSlot = slot;
    state.previousFiles = previousSlotDigests(config, slot);
    persist();
  } else {
    checkPriorFiles(config, state.baseline);
  }
  const base = state.baseline;
  const staged = candidateSlot(config);
  let installed = await client.installed();
  const activeCandidate = state.candidate && receiptContains(installed, state.candidate.id, state.candidate.release, state.candidate.bundle);
  if (input.recovery) requireCondition(!activeCandidate, 'RECOVERY_ALREADY_ACTIVATED');
  if (activeCandidate) requireCondition(isDeepStrictEqual(installed.details?.evaluationGuard, state.evaluation),
    'INSTALLED_EVALUATION_GUARD_MISMATCH');
  const required = activeCandidate ? state.candidate : base.workshop;
  const activeRelease = activeCandidate ? state.candidate.release : base.resident.release;
  await assertPhaseState(client, config, required, activeRelease, activeCandidate ? [state.previousSlot, staged] : [state.previousSlot]);
  if (config.mode === 'production') await checkPublishers(client, activeRelease, config.production);
  if (config.production?.evaluationPlanDigest) requireCondition(
    state.evaluation?.evaluationPlanDigest === config.production.evaluationPlanDigest, 'JOURNAL_EVALUATION_PLAN_MISMATCH');
  const slot = stageSlot(realpathSync(absolute(config.stateDirectory)), payload.files);
  if (!state.candidate) {
    requireCondition(receiptContains(installed, base.workshop.id, base.workshop.release, base.workshop.bundleDigest),
      'FOUNDRY_INSTALLATION_CHANGED');
    let alignment;
    if (base.workshop.release !== base.resident.release) {
      const { proof } = checkPriorFiles(config, base);
      const argumentsForAlignment = {
        installationId: base.workshop.id, expectedInstallationRelease: base.workshop.release,
        expectedLiveRelease: base.resident.release, expectedLiveRuntimeId: base.resident.runtimeId,
        package: proof, overlay,
      };
      alignment = await client.previous('align_solution_installation', argumentsForAlignment);
      const independent = await client.reader('get_solution_installation_alignment', { installationId: base.workshop.id });
      requireCondition(isDeepStrictEqual(alignment, independent.alignment) &&
        alignment.installationId === base.workshop.id && alignment.originalRelease === base.workshop.release &&
        alignment.ontologyRelease === base.resident.release && alignment.runtimeId === base.resident.runtimeId &&
        alignment.definitionDigest === base.resident.definitionDigest && alignment.packageDigest === input.alignmentProof.packageDigest &&
        hex.test(alignment.bundleDigest), 'ALIGNMENT_READBACK_MISMATCH');
    }
    await assertPhaseState(client, config, base.workshop, base.resident.release, [state.previousSlot]);
    await requireEmptyRuntimeQueue(client, base.resident.release, config.production?.backupStorageId);
    const prepared = await client.candidate('prepare_solution_upgrade', { package: pkg, overlay, ...state.evaluation });
    requireCondition(prepared.installation.details?.baseInstallationId === base.workshop.id &&
      (alignment === undefined || prepared.installation.details.alignmentBundleDigest === alignment.bundleDigest) &&
      isDeepStrictEqual(prepared.installation.details?.evaluationGuard, state.evaluation),
    'PREPARED_INSTALLATION_LINEAGE_MISMATCH');
    state.candidate = { id: prepared.installation.id, release: prepared.preparedRelease, bundle: prepared.bundleDigest };
    state.alignment = alignment ?? null;
    persist();
  }
  const expected = state.candidate;
  if (!receiptContains(installed, expected.id, expected.release, expected.bundle)) {
    requireCondition(receiptContains(installed, base.workshop.id, base.workshop.release, base.workshop.bundleDigest),
      'FOUNDRY_INSTALLATION_CHANGED');
    const evaluationEvidenceIds = await expectGate(client.candidate, expected, input.expected, base.resident.release,
      config.production, state.evaluation);
    await assertPhaseState(client, config, base.workshop, base.resident.release, [state.previousSlot]);
    await requireEmptyRuntimeQueue(client, base.resident.release, config.production?.backupStorageId);
    if (input.recovery) {
      const activated = await client.candidate('activate_prepared_solution_recovery', {
        ...input.recovery, evaluationEvidenceIds,
      });
      requireCondition(activated?.ontologyRelease === expected.release && activated.installation?.state === 'installed' &&
        receiptContains(activated.installation, expected.id, expected.release, expected.bundle),
      'PREPARED_RECOVERY_ACTIVATION_RECEIPT_MISMATCH');
    } else {
      await client.candidate('activate_solution_upgrade', {
        installationId: expected.id,
        ...(evaluationEvidenceIds && { evaluationEvidenceIds }),
        ...(allowLiveApprovalsEnabled() && { online: true, allowLiveApprovals: true }),
      });
    }
    installed = await client.installed();
  }
  requireCondition(receiptContains(installed, expected.id, expected.release, expected.bundle), 'FOUNDRY_INSTALLATION_CHANGED');
  // On retry, the exact committed receipt owns any runtime repair for this digest.
  const currentSlot = realpathSync(absolute(config.activeSlot));
  let found;
  if (currentSlot === slot && state.runtimeVerified === true) {
    found = await verify(client, config, resolved, payload.files).catch(() => undefined);
  }
  if (!found) {
    await assertPhaseState(client, config, expected, expected.release, [state.previousSlot, slot]);
    await switchRuntime(config, state.previousSlot, slot);
    found = await verify(client, config, resolved, payload.files);
  }
  state.runtimeVerified = true;
  persist();
  return { status: 'applied', ...found, alignment: state.alignment };
}

async function checkPreactivationRecovery(client, config, resolved, overlay, files, state) {
  requireCondition(state?.baseline && state.previousSlot && state.previousFiles && state.evaluation &&
    state.recovery === undefined && state.runtimeVerified === undefined && state.rollbackVerified === undefined &&
    state.protectedConflict === undefined,
  'RECOVERY_JOURNAL_NOT_PREACTIVATION');
  observed = await client.readback();
  assertBaseline(observed);
  requireCondition(isDeepStrictEqual(observed, state.baseline), 'RECOVERY_BASELINE_CHANGED');
  const { slot, proof } = checkPriorFiles(config, observed);
  requireCondition(slot === state.previousSlot && realpathSync(config.activeSlot) === slot &&
    isDeepStrictEqual(previousSlotDigests(config, slot), state.previousFiles), 'RECOVERY_PREVIOUS_SLOT_CHANGED');
  assertSlot(candidateSlot(config), files);
  const alignment = await checkMaintenance(client, observed, proof, overlay);
  requireCondition((observed.workshop.release === observed.resident.release || alignment) &&
    (state.alignment === undefined || isDeepStrictEqual(state.alignment, alignment)), 'RECOVERY_ALIGNMENT_MISMATCH');
  const evaluation = await checkPublishers(client, observed.resident.release, config.production, observed);
  requireCondition(isDeepStrictEqual(evaluation, state.evaluation), 'RECOVERY_EVALUATION_GUARD_MISMATCH');
  await requireNativePreparedRecovery(client, observed.resident.release, config.production);

  const { installationId: id, release, bundleDigest: bundle } = input.recovery;
  const target = { id, release, bundle };
  requireCondition((state.candidate === undefined || isDeepStrictEqual(state.candidate, target)) &&
    release !== observed.resident.release && release !== observed.workshop.release, 'RECOVERY_JOURNAL_CANDIDATE_MISMATCH');
  const filter = { solutionId: solution, customerId: input.identity.customerId };
  const listed = await client.reader('list_solution_installations', filter);
  requireCondition(Array.isArray(listed.items) && listed.items.length < 100 && !listed.hasMore && !listed.nextCursor,
    'RECOVERY_INSTALLATION_LIST_INCOMPLETE');
  const prepared = listed.items.filter(row => row.state === 'upgrade_prepared');
  requireCondition(prepared.length === 1 && receiptContains(prepared[0], id, release, bundle),
    'RECOVERY_PREPARED_INSTALLATION_NOT_UNIQUE');
  const [receipt, publisherReceipt, candidateBundle] = await Promise.all([
    client.reader('get_solution_installation', { installationId: id }),
    client.candidate('get_solution_installation', { installationId: id }),
    client.reader('get_candidate_bundle', { bundleDigest: bundle }),
  ]);
  const actor = config.production.evaluationActor ?? input.identity.owner;
  requireCondition(isDeepStrictEqual(receipt, prepared[0]) && isDeepStrictEqual(receipt, publisherReceipt) &&
    receiptContains(receipt, id, release, bundle) && receipt.installedBy === actor &&
    receipt.state === 'upgrade_prepared' && receipt.owner === input.identity.owner && receipt.ontology === ontology &&
    receipt.solutionId === solution && receipt.customerId === input.identity.customerId &&
    receipt.solutionVersion === input.expected.version && receipt.packageDigest === input.expected.packageDigest &&
    receipt.overlayDigest === resolved.overlayDigest && receipt.solutionConfigDigest === resolved.solutionConfigDigest &&
    receipt.details?.baseInstallationId === observed.workshop.id && !receipt.details.rollback &&
    !receipt.details.evaluationActivation &&
    (receipt.details.alignmentBundleDigest ?? null) === (alignment?.bundleDigest ?? null),
  'RECOVERY_PREPARED_INSTALLATION_MISMATCH');
  requireCondition(isDeepStrictEqual(receipt.details.evaluationGuard, evaluation), 'RECOVERY_EVALUATION_GUARD_MISMATCH');
  requireCondition(candidateBundle.bundleDigest === bundle && candidateBundle.ontologyRelease === release &&
    candidateBundle.owner === input.identity.owner && candidateBundle.ontology === ontology &&
    ['draft', 'evaluated', 'approved'].includes(candidateBundle.state) &&
    candidateBundle.baseBundleDigest === (alignment?.bundleDigest ?? observed.workshop.bundleDigest) &&
    candidateBundle.manifest?.owner === candidateBundle.owner && candidateBundle.manifest.ontology === ontology &&
    candidateBundle.manifest.ontologyRelease === release &&
    candidateBundle.manifest.projectionFingerprint === candidateBundle.projectionFingerprint &&
    candidateBundle.manifest.solutionConfigDigest === resolved.solutionConfigDigest,
  'RECOVERY_PREPARED_BUNDLE_MISMATCH');
  await assertPhaseState(client, config, observed.workshop, observed.resident.release, [slot]);
  return { target, alignment };
}

async function supersedePrepared(client, config, resolved, overlay, state) {
  const {
    installationId: id,
    release,
    bundleDigest: bundle,
    expectedEvaluationPlanDigest,
    reason,
    approvedBy,
  } = input.supersedePrepared;
  const target = { id, release, bundle };
  requireCondition(state?.baseline && state.previousSlot && state.previousFiles && state.evaluation &&
    state.recovery === undefined && state.runtimeVerified === undefined && state.rollbackVerified === undefined &&
    state.protectedConflict === undefined &&
    state.evaluation.evaluationPlanDigest === expectedEvaluationPlanDigest &&
    (state.candidate === undefined || isDeepStrictEqual(state.candidate, target)),
  'PREPARED_SUPERSEDE_JOURNAL_NOT_PREACTIVATION');
  observed = await client.readback();
  assertBaseline(observed);
  requireCondition(isDeepStrictEqual(observed, state.baseline), 'PREPARED_SUPERSEDE_BASELINE_CHANGED');
  requireCondition(id !== observed.workshop.id && release !== observed.resident.release && release !== observed.workshop.release,
    'PREPARED_SUPERSEDE_TARGET_ACTIVE');
  const { slot, proof } = checkPriorFiles(config, observed);
  requireCondition(slot === state.previousSlot && realpathSync(config.activeSlot) === slot &&
    isDeepStrictEqual(previousSlotDigests(config, slot), state.previousFiles), 'PREPARED_SUPERSEDE_PREVIOUS_SLOT_CHANGED');
  const alignment = await checkMaintenance(client, observed, proof, overlay);
  requireCondition((observed.workshop.release === observed.resident.release || alignment) &&
    (state.alignment === undefined || isDeepStrictEqual(state.alignment, alignment)), 'PREPARED_SUPERSEDE_ALIGNMENT_MISMATCH');
  await checkPublishers(client, observed.resident.release, config.production, null, { checkQueue: false });
  await requireNativePreparedRecovery(client, observed.resident.release, config.production, { requireSupersede: true });

  const filter = { solutionId: solution, customerId: input.identity.customerId };
  const listed = await client.reader('list_solution_installations', filter);
  requireCondition(Array.isArray(listed.items) && listed.items.length < 100 && !listed.hasMore && !listed.nextCursor,
    'PREPARED_SUPERSEDE_INSTALLATION_LIST_INCOMPLETE');
  const [receipt, publisherReceipt, candidateBundle] = await Promise.all([
    client.reader('get_solution_installation', { installationId: id }),
    client.candidate('get_solution_installation', { installationId: id }),
    client.reader('get_candidate_bundle', { bundleDigest: bundle }),
  ]);
  const actor = config.production.evaluationActor ?? input.identity.owner;
  requireCondition(isDeepStrictEqual(receipt, publisherReceipt) &&
    receiptContains(receipt, id, release, bundle) && receipt.installedBy === actor &&
    receipt.owner === input.identity.owner && receipt.ontology === ontology &&
    receipt.solutionId === solution && receipt.customerId === input.identity.customerId &&
    receipt.solutionVersion === input.expected.version && receipt.packageDigest === input.expected.packageDigest &&
    receipt.overlayDigest === resolved.overlayDigest && receipt.solutionConfigDigest === resolved.solutionConfigDigest &&
    receipt.details?.baseInstallationId === observed.workshop.id && !receipt.details.rollback &&
    !receipt.details.evaluationActivation &&
    (receipt.details.alignmentBundleDigest ?? null) === (alignment?.bundleDigest ?? null) &&
    receipt.details?.evaluationGuard?.evaluationPlanDigest === expectedEvaluationPlanDigest,
  'PREPARED_SUPERSEDE_INSTALLATION_MISMATCH');
  const preparedRows = listed.items.filter(row => row.state === 'upgrade_prepared');
  if (receipt.state === 'upgrade_prepared') {
    requireCondition(preparedRows.length === 1 && receiptContains(preparedRows[0], id, release, bundle),
      'PREPARED_SUPERSEDE_NOT_UNIQUE');
    requireCondition(candidateBundle.bundleDigest === bundle && candidateBundle.ontologyRelease === release &&
      candidateBundle.owner === input.identity.owner && candidateBundle.ontology === ontology &&
      ['draft', 'evaluated', 'approved', 'superseded'].includes(candidateBundle.state) &&
      candidateBundle.baseBundleDigest === (alignment?.bundleDigest ?? observed.workshop.bundleDigest),
    'PREPARED_SUPERSEDE_BUNDLE_MISMATCH');
  } else {
    requireCondition(receipt.state === 'superseded' && preparedRows.length === 0 &&
      candidateBundle.state === 'superseded' &&
      receipt.details?.supersededPrepared && typeof receipt.details.supersededPrepared === 'object',
    'PREPARED_SUPERSEDE_INSTALLATION_MISMATCH');
  }
  await assertPhaseState(client, config, observed.workshop, observed.resident.release, [slot]);

  const superseded = await client.candidate('supersede_prepared_solution_upgrade', {
    installationId: id,
    release,
    bundleDigest: bundle,
    expectedEvaluationPlanDigest,
    reason,
    ...(approvedBy !== undefined && { approvedBy }),
  });
  requireCondition(superseded?.superseded === true && typeof superseded.idempotent === 'boolean' &&
    superseded.installationId === id && superseded.release === release &&
    superseded.bundleDigest === bundle && superseded.expectedEvaluationPlanDigest === expectedEvaluationPlanDigest &&
    superseded.installation?.id === id && superseded.installation.state === 'superseded' &&
    receiptContains(superseded.installation, id, release, bundle) &&
    superseded.installation.details?.evaluationGuard?.evaluationPlanDigest === expectedEvaluationPlanDigest &&
    isDeepStrictEqual(superseded.supersededPrepared, superseded.installation.details?.supersededPrepared) &&
    superseded.supersededPrepared?.previousState === 'upgrade_prepared' &&
    superseded.supersededPrepared?.expectedEvaluationPlanDigest === expectedEvaluationPlanDigest,
  'PREPARED_SUPERSEDE_RECEIPT_MISMATCH');
  const [afterReceipt, afterBundle, afterList] = await Promise.all([
    client.reader('get_solution_installation', { installationId: id }),
    client.reader('get_candidate_bundle', { bundleDigest: bundle }),
    client.reader('list_solution_installations', filter),
  ]);
  requireCondition(isDeepStrictEqual(afterReceipt, superseded.installation) &&
    afterBundle.state === 'superseded' &&
    afterList.items.filter(row => row.state === 'upgrade_prepared').length === 0,
  'PREPARED_SUPERSEDE_READBACK_MISMATCH');
  await assertPhaseState(client, config, observed.workshop, observed.resident.release, [slot]);
  return {
    status: 'superseded',
    supersedePrepared: input.supersedePrepared,
    installationId: afterReceipt.id,
    release: afterReceipt.ontologyRelease,
    bundleDigest: afterReceipt.bundleDigest,
    supersededPrepared: afterReceipt.details.supersededPrepared,
  };
}

async function restore(client, config, state, persist) {
  requireCondition(state.baseline && state.candidate, 'NO_OWNED_ACTIVATION');
  const expected = state.candidate;
  let installed = await client.installed();
  if (state.protectedConflict === true) return protectCandidate(client, expected);
  const slots = [state.previousSlot, candidateSlot(config)];
  const activeRecovery = state.recovery && receiptContains(installed, state.recovery.id, state.recovery.release, state.recovery.bundle);
  const current = activeRecovery ? state.recovery : expected;
  await assertPhaseState(client, config, current, current.release, slots);
  if (config.mode === 'production') await checkPublishers(client, current.release, config.production);
  if (config.production?.evaluationPlanDigest) requireCondition(
    state.evaluation?.evaluationPlanDigest === config.production.evaluationPlanDigest, 'JOURNAL_EVALUATION_PLAN_MISMATCH');
  requireCondition(isDeepStrictEqual(state.previousFiles, previousSlotDigests(config, state.previousSlot)),
    'PREVIOUS_RUNTIME_FILE_MISMATCH');
  if (!state.recovery) {
    requireCondition(receiptContains(installed, expected.id, expected.release, expected.bundle), 'FOUNDRY_INSTALLATION_CHANGED');
    checkPriorFiles(config, state.baseline);
    await requireEmptyRuntimeQueue(client, expected.release, config.production?.backupStorageId);
    let preparation;
    try {
      preparation = await client.previous('prepare_solution_rollback', {
        installationId: expected.id, expectedRelease: expected.release, expectedBundleDigest: expected.bundle,
        targetRelease: state.baseline.resident.release, expectedRuntimeId: input.alignmentProof.rollbackRuntimeId,
        ...state.evaluation,
      });
    } catch (error) {
      if (!isRollbackDataConflict(error, state.evaluation)) throw error;
      await assertOwnedPublication(client, expected);
      state.protectedConflict = true;
      persist();
      return protectCandidate(client, expected);
    }
    requireCondition(isDeepStrictEqual(preparation.installation.details?.evaluationGuard, state.evaluation),
      'PREPARED_INSTALLATION_EVALUATION_GUARD_MISMATCH');
    state.recovery = { id: preparation.installation.id, release: preparation.preparedRelease, bundle: preparation.bundleDigest };
    persist();
  }
  const recovered = state.recovery;
  if (!receiptContains(installed, recovered.id, recovered.release, recovered.bundle)) {
    requireCondition(receiptContains(installed, expected.id, expected.release, expected.bundle), 'FOUNDRY_INSTALLATION_CHANGED');
    const evaluationEvidenceIds = await expectGate(client.previous, recovered, {
      runtimeId: input.alignmentProof.rollbackRuntimeId,
      implementationDigest: input.alignmentProof.implementationDigest,
      definitionDigest: state.baseline.resident.definitionDigest,
    }, expected.release, config.production, state.evaluation);
    await assertPhaseState(client, config, expected, expected.release, slots);
    await requireEmptyRuntimeQueue(client, expected.release, config.production?.backupStorageId);
    try {
      await client.previous('activate_solution_upgrade', {
        installationId: recovered.id,
        ...(evaluationEvidenceIds && { evaluationEvidenceIds }),
        ...(allowLiveApprovalsEnabled() && { online: true, allowLiveApprovals: true }),
      });
    } catch (error) {
      if (!isRollbackDataConflict(error, state.evaluation)) throw error;
      await assertOwnedPublication(client, expected);
      state.protectedConflict = true;
      persist();
      return protectCandidate(client, expected);
    }
    installed = await client.installed();
  }
  requireCondition(receiptContains(installed, recovered.id, recovered.release, recovered.bundle) &&
    isDeepStrictEqual(installed.details?.evaluationGuard, state.evaluation) &&
    installed.details?.baseInstallationId === expected.id &&
    installed.details?.rollback?.request?.targetRelease === state.baseline.resident.release, 'ROLLBACK_LINEAGE_MISMATCH');
  await assertPhaseState(client, config, recovered, recovered.release, slots);
  if (realpathSync(config.activeSlot) !== state.previousSlot || state.rollbackVerified !== true) {
    await switchRuntime(config, candidateSlot(config), state.previousSlot);
  }
  observed = await client.readback();
  requireCondition(observed.workshop.id === recovered.id && observed.resident.release === recovered.release &&
    observed.resident.definitionDigest === state.baseline.resident.definitionDigest &&
    observed.resident.version === state.baseline.resident.version &&
    observed.resident.runtimeId === input.alignmentProof.rollbackRuntimeId, 'ROLLBACK_READBACK_MISMATCH');
  checkPriorFiles(config, state.baseline);
  state.rollbackVerified = true;
  persist();
  return {
    status: 'restored', installationId: recovered.id, release: recovered.release, bundleDigest: recovered.bundle,
    targetRelease: state.baseline.resident.release, implementationDigest: input.alignmentProof.implementationDigest,
    alignment: state.alignment, rollback: installed.details.rollback,
  };
}

async function assertOwnedPublication(client, expected) {
  const [installed, runtime] = await Promise.all([client.installed(), client.reader('workbench_access')]);
  requireCondition(receiptContains(installed, expected.id, expected.release, expected.bundle) &&
    runtime.release === expected.release, 'FOUNDRY_INSTALLATION_CHANGED');
}

async function protectCandidate(client, expected) {
  await assertOwnedPublication(client, expected);
  conflict = { foundryStatus: 409, source: { installationId: expected.id, release: expected.release, bundleDigest: expected.bundle } };
  throw new Error('FOUNDRY_ROLLBACK_CONFLICT');
}

function validateJournal(saved, mode, config, expectedPlanDigest = config.production?.evaluationPlanDigest ?? null) {
  requireCondition(saved?.target === input.target && isDeepStrictEqual(saved.identity, input.identity) &&
    isDeepStrictEqual(saved.expected, input.expected) && saved.alignmentProof &&
    Object.entries(saved.alignmentProof).every(([key, value]) => input.alignmentProof?.[key] === value) &&
    ((!input.recovery && !input.supersedePrepared) || ['sha256', 'packageDigest', 'rollbackRuntimeId', 'implementationDigest'].every(key =>
      saved.alignmentProof[key] === input.alignmentProof?.[key])), 'JOURNAL_IDENTITY_MISMATCH');
  requireCondition((saved.mode ?? 'isolated') === mode, 'JOURNAL_DEPLOYMENT_MODE_MISMATCH');
  requireCondition((saved.evaluationPlanDigest ?? null) === expectedPlanDigest,
    'JOURNAL_EVALUATION_PLAN_MISMATCH');
  if (mode === 'production') checkProductionBaseline(config, saved.baseline ?? input.baseline);
}

async function withSupersedeJournal(config, mode, installationId, expectedPlanDigest, execute) {
  const path = absolute(config.stateDirectory);
  requireCondition(realpathSync(path) === path, 'INVALID_STATE_DIRECTORY');
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(join(path, 'rollout-lock.sqlite'));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); } catch { throw new Error('ROLLOUT_LOCK_BUSY'); }
    const journalPath = join(path, input.digest + '.json');
    const archivedPath = join(path, input.digest + '.superseded-' + installationId + '.json');
    const hasJournal = existsSync(journalPath);
    const hasArchive = existsSync(archivedPath);
    requireCondition(hasJournal || hasArchive, 'PREPARED_SUPERSEDE_JOURNAL_REQUIRED');
    if (hasJournal) requirePrivatePath(journalPath);
    if (hasArchive) requirePrivatePath(archivedPath);
    if (hasJournal && hasArchive) {
      requireCondition(read(journalPath).equals(read(archivedPath)), 'PREPARED_SUPERSEDE_ARCHIVE_CONFLICT');
    }
    const saved = json(hasJournal ? journalPath : archivedPath);
    validateJournal(saved, mode, config, expectedPlanDigest);
    const result = await execute(saved);
    if (hasJournal) durableRename(journalPath, archivedPath);
    return { ...result, archivedJournalPath: archivedPath };
  } finally { lock.close(); }
}

async function withJournal(config, mode, execute) {
  const path = absolute(config.stateDirectory);
  requireCondition(realpathSync(path) === path, 'INVALID_STATE_DIRECTORY');
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(join(path, 'rollout-lock.sqlite'));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); } catch { throw new Error('ROLLOUT_LOCK_BUSY'); }
    const journalPath = join(path, input.digest + '.json');
    const evaluationPlanDigest = config.production?.evaluationPlanDigest ?? null;
    if (input.recovery) requirePrivatePath(journalPath);
    const saved = existsSync(journalPath) ? json(journalPath) : { mode, identity: input.identity,
      target: input.target, expected: input.expected, evaluationPlanDigest, alignmentProof: input.alignmentProof && {
      sha256: input.alignmentProof.sha256, packageDigest: input.alignmentProof.packageDigest,
      rollbackRuntimeId: input.alignmentProof.rollbackRuntimeId, implementationDigest: input.alignmentProof.implementationDigest,
    } };
    validateJournal(saved, mode, config);
    return await execute(saved, () => writeJournal(journalPath, saved));
  } finally { lock.close(); }
}

async function resolveCandidate(client, pkg, overlay) {
  const resolved = await client.resolvePackage(pkg, overlay);
  requireCondition(resolved.solutionId === solution && resolved.customerId === input.identity.customerId &&
    (resolved.organizationId ?? null) === (input.identity.organizationId ?? null) &&
    resolved.resolvedDocument?.id === ontology && resolved.solutionVersion === input.expected.version &&
    resolved.resolvedOntologyDigest === input.expected.definitionDigest && resolved.packageDigest === input.expected.packageDigest,
  'FOUNDRY_SOLUTION_RESOLUTION_MISMATCH');
  return resolved;
}

async function run() {
  input = JSON.parse(readFileSync(0, 'utf8'));
  requireCondition(input.protocol === protocol && hex.test(input.digest) && typeof input.rollback === 'boolean',
    'INVALID_PROTOCOL_ENVELOPE');
  const executable = realpathSync(fileURLToPath(import.meta.url));
  const configPath = resolve(dirname(executable), 'mdn-company-apollo-rollout.config.json');
  const config = json(configPath);
  requireCondition(config.protocol === protocol && config.target === input.target &&
    isDeepStrictEqual(config.identity, input.identity), 'CONFIGURED_ISOLATION_OR_IDENTITY_MISMATCH');
  const mode = await checkDeploymentMode(config, configPath);

  requireCondition(['preflight', 'verify', 'apply', 'restore', 'supersede-prepared'].includes(phase), 'INVALID_ROLLOUT_PHASE');
  requireCondition(phase !== 'apply' || !input.rollback, 'USE_GUARDED_RESTORE');
  if (Object.hasOwn(input, 'recovery')) {
    const recovery = input.recovery;
    requireCondition(mode === 'production' && hex.test(config.production.evaluationPlanDigest) &&
      !input.rollback && ['preflight', 'apply'].includes(phase) && recovery && typeof recovery === 'object' &&
      Object.keys(recovery).sort().join(',') === 'bundleDigest,installationId,release' &&
      Object.values(recovery).every(value => typeof value === 'string') &&
      uuid.test(recovery.installationId) && hex.test(recovery.release) && hex.test(recovery.bundleDigest),
    'INVALID_PREACTIVATION_RECOVERY');
    const coreDigest = config.production.recoveryEngineCoreDigest;
    requireCondition(typeof coreDigest === 'string' && hex.test(coreDigest), 'PREPARED_RECOVERY_ENGINE_NOT_APPROVED');
  }
  if (Object.hasOwn(input, 'supersedePrepared')) {
    const supersede = input.supersedePrepared;
    requireCondition(phase === 'supersede-prepared' && mode === 'production' &&
      hex.test(config.production.evaluationPlanDigest) && !input.rollback && !Object.hasOwn(input, 'recovery') &&
      supersede && typeof supersede === 'object' && !Array.isArray(supersede) &&
      Object.keys(supersede).every(key => [
        'installationId', 'release', 'bundleDigest', 'expectedEvaluationPlanDigest', 'reason', 'approvedBy',
      ].includes(key)) &&
      uuid.test(supersede.installationId) && hex.test(supersede.release) && hex.test(supersede.bundleDigest) &&
      hex.test(supersede.expectedEvaluationPlanDigest) &&
      typeof supersede.reason === 'string' && supersede.reason.trim().length > 0 && supersede.reason.length <= 1000 &&
      !supersede.reason.includes('\0') &&
      (supersede.approvedBy === undefined || (typeof supersede.approvedBy === 'string' &&
        supersede.approvedBy.trim().length > 0 && supersede.approvedBy.length <= 200 &&
        !supersede.approvedBy.includes('\0') && supersede.approvedBy.trim() !== 'default-admin')),
    'INVALID_PREPARED_SUPERSEDE');
    const coreDigest = config.production.recoveryEngineCoreDigest;
    requireCondition(typeof coreDigest === 'string' && hex.test(coreDigest), 'PREPARED_RECOVERY_ENGINE_NOT_APPROVED');
  } else if (phase === 'supersede-prepared') {
    throw new Error('INVALID_PREPARED_SUPERSEDE');
  }
  validateRuntimeConfig(config, mode);
  loadedConfig = config;
  loadedMode = mode;
  const { pkg, overlay } = checkCandidate(input);
  const payload = runtimePayload(config, pkg);
  const journalPath = join(config.stateDirectory, input.digest + '.json');
  const client = api(config, input.identity);
  if (phase === 'supersede-prepared') {
    const { installationId, expectedEvaluationPlanDigest } = input.supersedePrepared;
    return withSupersedeJournal(config, mode, installationId, expectedEvaluationPlanDigest, async state => {
      const resolved = await resolveCandidate(client, pkg, overlay);
      return supersedePrepared(client, config, resolved, overlay, state);
    });
  }
  if (input.recovery) {
    requireCondition(existsSync(journalPath), 'RECOVERY_JOURNAL_REQUIRED');
    requirePrivatePath(journalPath);
    if (phase === 'preflight') {
      const state = json(journalPath);
      validateJournal(state, mode, config);
      const resolved = await resolveCandidate(client, pkg, overlay);
      await checkPreactivationRecovery(client, config, resolved, overlay, payload.files, state);
      return { status: 'ready', recovery: input.recovery, maintenance: { origin: config.maintenanceOrigin, storageMigrationApplied: true } };
    }
    return withJournal(config, mode, async (state, persist) => {
      const resolved = await resolveCandidate(client, pkg, overlay);
      const { target, alignment } = await checkPreactivationRecovery(client, config, resolved, overlay, payload.files, state);
      state.candidate = target;
      state.alignment = alignment;
      persist();
      return { ...await apply(client, config, resolved, pkg, overlay, payload, state, persist), recovery: input.recovery };
    });
  }
  const saved = existsSync(journalPath) ? json(journalPath) : undefined;
  requireCondition(!saved || (saved.mode ?? 'isolated') === mode, 'JOURNAL_DEPLOYMENT_MODE_MISMATCH');
  const savedBaseline = (phase === 'apply' || phase === 'restore') ? saved?.baseline : undefined;
  if (mode === 'production') {
    // Verification after activation may observe the successor, so use the journal's
    // original approval. A first preflight must always match the current request.
    const baseline = phase === 'preflight' ? input.baseline : saved?.baseline ?? input.baseline;
    checkProductionBaseline(config, baseline);
  }
  const prior = phase === 'preflight' || phase === 'apply' || savedBaseline
    ? checkPriorFiles(config, savedBaseline ?? input.baseline)
    : undefined;
  const resolved = await resolveCandidate(client, pkg, overlay);

  if (phase === 'verify') return { status: 'verified', ...await verify(client, config, resolved, payload.files) };
  if (phase === 'preflight') {
    observed = await client.readback();
    assertBaseline(observed);
    const { slot, proof } = prior;
    requireCondition(realpathSync(absolute(config.activeSlot)) === slot, 'RUNTIME_POINTER_CHANGED');
    await checkMaintenance(client, observed, proof, overlay);
    if (mode === 'production') await checkPublishers(client, observed.resident.release, config.production, observed);
    else await requireEmptyRuntimeQueue(client, observed.resident.release);
    return { status: 'ready', maintenance: { origin: config.maintenanceOrigin, storageMigrationApplied: true } };
  }
  if (mode === 'production') {
    const { release } = await client.reader('workbench_access');
    await checkPublishers(client, release, config.production,
      phase === 'apply' && !savedBaseline ? input.baseline : null);
  }
  return withJournal(config, mode, (state, persist) => phase === 'apply'
    ? apply(client, config, resolved, pkg, overlay, payload, state, persist)
    : restore(client, config, state, persist));
}

const envelope = () => ({
  protocol, phase, target: input?.target ?? null, digest: input?.digest ?? null, identity: input?.identity ?? null,
});
run().then(
  result => {
    const record = { ...envelope(), ...result };
    const audit = appendAuditEntry(loadedConfig, loadedMode, record);
    process.stdout.write(JSON.stringify(audit.auditWriteFailed ? { ...record, ...audit } : record) + '\n');
  },
  error => {
    const reason = /^[A-Z_0-9]+$/u.test(error.message) ? error.message : 'INVALID_INPUT_OR_READBACK';
    const record = {
      ...envelope(),
      status: 'blocked',
      reason,
      ...(error.failedStage && { failedStage: error.failedStage }),
      ...(observed && { observed }),
      ...(queueState && { runtimeQueue: queueState }),
      ...(error.status === 409 && [
        'SOLUTION_PREPARED_RECOVERY_CONFLICT',
        'SOLUTION_PREPARED_SUPERSEDE_CONFLICT',
        'SOLUTION_EVALUATION_STALE',
        'STALE_CASE_EVIDENCE',
      ].includes(error.code) && { foundryStatus: 409 }),
      ...conflict,
    };
    const audit = appendAuditEntry(loadedConfig, loadedMode, record);
    process.stdout.write(JSON.stringify(audit.auditWriteFailed ? { ...record, ...audit } : record) + '\n');
    process.exitCode = 2;
  },
);
