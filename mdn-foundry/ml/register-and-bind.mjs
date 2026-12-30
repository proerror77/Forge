#!/usr/bin/env node
/**
 * Foundry PR #78 Immutable ML Lifecycle Registration & Binding CLI.
 *
 * Executes the exact Foundry immutable ML lifecycle sequence for both
 * `crm_intake_priority_scorer` and `crm_opportunity_priority_scorer`:
 *   1. register_compute_endpoint
 *   2. register_training_run
 *   3. complete_training_run
 *   4. register_model_artifact (SHA-256 pinned, immutable)
 *   5. bind_endpoint_model (atomic immutable binding / promotion)
 *
 * Ready for one-command execution on live :4780 once approved, and used directly
 * by the isolated Gate 1 E2E verification harness.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BOUND_INTAKE_FUNCTIONS,
  BOUND_OPPORTUNITY_FUNCTIONS,
  DEFAULT_GATEWAY_URL,
  DEFAULT_ML_SERVER_HOST,
  DEFAULT_ML_SERVER_PORT,
  INTAKE_ENDPOINT_NAME,
  INTAKE_INPUT_SCHEMA,
  INTAKE_OUTPUT_SCHEMA,
  OPPORTUNITY_ENDPOINT_NAME,
  OPPORTUNITY_INPUT_SCHEMA,
  OPPORTUNITY_OUTPUT_SCHEMA,
  postGatewayJson,
  readJsonFile,
  resolveGatewayToken,
  resolveMlArtifactsDir,
} from './common.mjs';
import { verifyModelArtifact } from './linear-model.mjs';

const INTERNAL_CLASSIFICATION = Object.freeze({ sensitivity: 'INTERNAL', compartments: [] });

async function registerSingleTrack({
  gatewayUrl,
  token,
  fetcher,
  endpointName,
  endpointVersion,
  endpointUrl,
  healthUrl,
  inputSchema,
  outputSchema,
  boundFunctions,
  artifact,
  artifactUri,
  secretRef,
  bundleDigest,
  transition = 'bind',
  reason,
}) {
  verifyModelArtifact(artifact);
  const gwOpts = { token, fetcher };

  // 1. register_compute_endpoint
  const endpointPayload = {
    name: endpointName,
    version: endpointVersion,
    kind: 'ml_model',
    executionMode: 'sync',
    endpointUrl,
    ...(healthUrl ? { healthUrl } : {}),
    timeoutMs: 5000,
    maxResponseBytes: 262_144,
    classification: INTERNAL_CLASSIFICATION,
    inputSchema,
    outputSchema,
    boundFunctions: [...boundFunctions],
    ...(secretRef ? { secretRef } : {}),
  };
  const endpoint = await postGatewayJson(
    gatewayUrl,
    '/ontology/services/register_compute_endpoint',
    endpointPayload,
    gwOpts,
  );

  // Check if an identical immutable ModelArtifact is already registered for (modelName, modelVersion)
  const existingArtifactsRes = await postGatewayJson(
    gatewayUrl,
    '/ontology/services/list_model_artifacts',
    { modelName: artifact.modelName, modelVersion: artifact.modelVersion, limit: 10 },
    gwOpts,
  );
  const existingExact = (existingArtifactsRes.items || []).find(
    a => a.modelName === artifact.modelName &&
      a.modelVersion === artifact.modelVersion &&
      String(a.artifactDigest || '').toLowerCase() === artifact.artifactDigest.toLowerCase(),
  );

  let trainingRun = null;
  let modelArtifact = null;
  let reusedExistingArtifact = false;

  if (existingExact) {
    modelArtifact = existingExact;
    reusedExistingArtifact = true;
    if (existingExact.trainingRunId) {
      trainingRun = await postGatewayJson(
        gatewayUrl,
        '/ontology/services/get_training_run',
        { trainingRunId: existingExact.trainingRunId },
        gwOpts,
      ).catch(() => ({ id: existingExact.trainingRunId }));
    }
  } else {
    // 2. register_training_run
    const startedAt = new Date().toISOString();
    const registeredRun = await postGatewayJson(
      gatewayUrl,
      '/ontology/services/register_training_run',
      {
        modelName: artifact.modelName,
        targetVersion: artifact.modelVersion,
        datasetSnapshotDigest: artifact.datasetSnapshotDigest,
        featureSpecDigest: artifact.featureSpecDigest,
        hyperparameters: artifact.hyperparameters || {},
        metrics: {},
        computeEndpointName: endpointName,
        status: 'running',
        startedAt,
        classification: INTERNAL_CLASSIFICATION,
        metadata: {
          track: artifact.track,
          trainedOnRealDataOnly: Boolean(artifact.trainedOnRealDataOnly),
          splitAudit: artifact.splitAudit || {},
          ...(artifact.segmentAudit ? { segmentAudit: artifact.segmentAudit } : {}),
        },
      },
      gwOpts,
    );

    // 3. complete_training_run
    const completedAt = new Date().toISOString();
    trainingRun = await postGatewayJson(
      gatewayUrl,
      '/ontology/services/complete_training_run',
      {
        trainingRunId: registeredRun.id,
        status: 'succeeded',
        metrics: {
          holdout: artifact.evaluation?.holdout || {},
          calibrationVal: artifact.evaluation?.calibrationVal || {},
          ...(artifact.evaluation?.grouped5FoldCvAllPeers
            ? { grouped5FoldCvAllPeers: artifact.evaluation.grouped5FoldCvAllPeers }
            : {}),
          ...(artifact.evaluation?.grouped5FoldCvCommercial
            ? { grouped5FoldCvCommercial: artifact.evaluation.grouped5FoldCvCommercial }
            : {}),
        },
        computeEndpointName: endpointName,
        completedAt,
        metadata: {
          artifactDigest: artifact.artifactDigest,
          datasetSnapshotDigest: artifact.datasetSnapshotDigest,
          featureSpecDigest: artifact.featureSpecDigest,
        },
      },
      gwOpts,
    );

    // 4. register_model_artifact (immutable SHA-256 pinned weights_bundle)
    modelArtifact = await postGatewayJson(
      gatewayUrl,
      '/ontology/services/register_model_artifact',
      {
        artifactDigest: artifact.artifactDigest,
        modelName: artifact.modelName,
        modelVersion: artifact.modelVersion,
        artifactKind: 'weights_bundle',
        artifactUri,
        trainingRunId: trainingRun.id,
        evalSummary: {
          holdout: artifact.evaluation?.holdout || {},
          calibrationVal: artifact.evaluation?.calibrationVal || {},
          splitAudit: artifact.splitAudit || {},
          ...(artifact.coldStartNotice ? { coldStartNotice: artifact.coldStartNotice } : {}),
        },
        metadata: {
          artifactFormat: artifact.artifactFormat,
          track: artifact.track,
          datasetSnapshotDigest: artifact.datasetSnapshotDigest,
          featureSpecDigest: artifact.featureSpecDigest,
        },
        classification: INTERNAL_CLASSIFICATION,
      },
      gwOpts,
    );
  }

  // 5. bind_endpoint_model (atomic immutable binding / promotion)
  const bindingResult = await postGatewayJson(
    gatewayUrl,
    '/ontology/services/bind_endpoint_model',
    {
      endpointId: endpoint.id,
      artifactId: modelArtifact.id,
      artifactDigest: artifact.artifactDigest,
      ...(bundleDigest ? { bundleDigest } : {}),
      transition,
      reason:
        reason ||
        `Bind immutable real-data ${artifact.modelName}@${artifact.modelVersion} (${artifact.artifactDigest.slice(0, 12)})`,
    },
    gwOpts,
  );

  return {
    endpoint,
    trainingRun,
    modelArtifact,
    reusedExistingArtifact,
    binding: bindingResult.binding,
    previousBinding: bindingResult.previousBinding ?? null,
    unchanged: Boolean(bindingResult.unchanged),
  };
}

export async function registerAndBindDualTrackModels({
  gatewayUrl = process.env.MDN_COMPANY_URL || DEFAULT_GATEWAY_URL,
  token,
  tokenAlias = 'operator',
  mlServerBaseUrl = `http://${DEFAULT_ML_SERVER_HOST}:${DEFAULT_ML_SERVER_PORT}`,
  endpointVersion = '1.0.0',
  manifestPath,
  artifactsDir,
  intakeArtifact,
  intakeArtifactPath,
  intakeArtifactUri,
  opportunityArtifact,
  opportunityArtifactPath,
  opportunityArtifactUri,
  secretRef,
  bundleDigest,
  transition = 'bind',
  reason,
  fetcher = fetch,
} = {}) {
  const authToken = resolveGatewayToken({ token, tokenAlias });
  if (!authToken) {
    throw new Error('Missing Foundry gateway token (pass --token or configure ~/.mdn-company/tokens.json)');
  }

  let manifest = null;
  if (!intakeArtifact || !opportunityArtifact) {
    const resolvedManifestPath =
      manifestPath ||
      (!intakeArtifactPath || !opportunityArtifactPath
        ? join(resolveMlArtifactsDir(artifactsDir), 'latest-bundle.json')
        : null);
    if (resolvedManifestPath) {
      manifest = readJsonFile(resolvedManifestPath);
    }
  }

  const resolvedIntakePath = intakeArtifactPath || manifest?.intake?.artifactPath || null;
  const resolvedOppPath = opportunityArtifactPath || manifest?.opportunity?.artifactPath || null;
  const loadedIntake = intakeArtifact || readJsonFile(resolvedIntakePath);
  const loadedOpp = opportunityArtifact || readJsonFile(resolvedOppPath);

  const finalIntakeUri =
    intakeArtifactUri ||
    manifest?.intake?.artifactUri ||
    (resolvedIntakePath ? pathToFileURL(resolve(resolvedIntakePath)).href : `file:///mdn-ml/${loadedIntake.modelName}-${loadedIntake.modelVersion}.json`);
  const finalOppUri =
    opportunityArtifactUri ||
    manifest?.opportunity?.artifactUri ||
    (resolvedOppPath ? pathToFileURL(resolve(resolvedOppPath)).href : `file:///mdn-ml/${loadedOpp.modelName}-${loadedOpp.modelVersion}.json`);

  const mlBase = String(mlServerBaseUrl).replace(/\/+$/, '');

  const intakeRegistration = await registerSingleTrack({
    gatewayUrl,
    token: authToken,
    fetcher,
    endpointName: INTAKE_ENDPOINT_NAME,
    endpointVersion,
    endpointUrl: `${mlBase}/score/intake`,
    healthUrl: `${mlBase}/health/intake`,
    inputSchema: INTAKE_INPUT_SCHEMA,
    outputSchema: INTAKE_OUTPUT_SCHEMA,
    boundFunctions: BOUND_INTAKE_FUNCTIONS,
    artifact: loadedIntake,
    artifactUri: finalIntakeUri,
    secretRef,
    bundleDigest,
    transition,
    reason,
  });

  const opportunityRegistration = await registerSingleTrack({
    gatewayUrl,
    token: authToken,
    fetcher,
    endpointName: OPPORTUNITY_ENDPOINT_NAME,
    endpointVersion,
    endpointUrl: `${mlBase}/score/opportunity`,
    healthUrl: `${mlBase}/health/opportunity`,
    inputSchema: OPPORTUNITY_INPUT_SCHEMA,
    outputSchema: OPPORTUNITY_OUTPUT_SCHEMA,
    boundFunctions: BOUND_OPPORTUNITY_FUNCTIONS,
    artifact: loadedOpp,
    artifactUri: finalOppUri,
    secretRef,
    bundleDigest,
    transition,
    reason,
  });

  return {
    ok: true,
    gatewayUrl,
    mlServerBaseUrl: mlBase,
    intake: intakeRegistration,
    opportunity: opportunityRegistration,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--gateway-url') args.gatewayUrl = argv[++i];
    else if (tok === '--ml-url') args.mlServerBaseUrl = argv[++i];
    else if (tok === '--token') args.token = argv[++i];
    else if (tok === '--token-alias') args.tokenAlias = argv[++i];
    else if (tok === '--manifest') args.manifestPath = argv[++i];
    else if (tok === '--artifacts-dir') args.artifactsDir = argv[++i];
    else if (tok === '--intake-artifact') args.intakeArtifactPath = argv[++i];
    else if (tok === '--opportunity-artifact') args.opportunityArtifactPath = argv[++i];
    else if (tok === '--endpoint-version') args.endpointVersion = argv[++i];
    else if (tok === '--secret-ref') args.secretRef = argv[++i];
    else if (tok === '--bundle-digest') args.bundleDigest = argv[++i];
    else if (tok === '--transition') args.transition = argv[++i];
    else if (tok === '--reason') args.reason = argv[++i];
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const res = await registerAndBindDualTrackModels(args);
  console.log(JSON.stringify({
    ok: res.ok,
    gatewayUrl: res.gatewayUrl,
    mlServerBaseUrl: res.mlServerBaseUrl,
    intake: {
      endpointId: res.intake.endpoint.id,
      endpointRid: res.intake.endpoint.rid,
      trainingRunId: res.intake.trainingRun?.id ?? null,
      modelArtifactId: res.intake.modelArtifact.id,
      artifactDigest: res.intake.modelArtifact.artifactDigest,
      bindingId: res.intake.binding.id,
      bindingStatus: res.intake.binding.bindingStatus,
      unchanged: res.intake.unchanged,
    },
    opportunity: {
      endpointId: res.opportunity.endpoint.id,
      endpointRid: res.opportunity.endpoint.rid,
      trainingRunId: res.opportunity.trainingRun?.id ?? null,
      modelArtifactId: res.opportunity.modelArtifact.id,
      artifactDigest: res.opportunity.modelArtifact.artifactDigest,
      bindingId: res.opportunity.binding.id,
      bindingStatus: res.opportunity.binding.bindingStatus,
      unchanged: res.opportunity.unchanged,
    },
  }, null, 2));
}
