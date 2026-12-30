#!/usr/bin/env node
/**
 * Lightweight Loopback-Only HTTP `ml_model` Inference Service for MDNCompany.
 *
 * Security & Determinism Guarantees:
 * - Binds STRICTLY to loopback (127.0.0.1 / ::1 / localhost); refuses non-loopback hosts.
 * - Zero outbound network calls.
 * - Verifies SHA-256 `artifactDigest` on load (fail-closed if artifact is tampered).
 * - Compatible with Foundry `ctx.compute.invoke()` JSON envelope AND direct scoring payloads.
 * - Fails closed with HTTP 409 if Foundry's pinned `modelArtifactDigest` header/body mismatches
 *   the loaded immutable artifact digest.
 */
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ML_SERVER_HOST,
  DEFAULT_ML_SERVER_PORT,
  INTAKE_MODEL_NAME,
  OPPORTUNITY_MODEL_NAME,
  readJsonFile,
  resolveMlArtifactsDir,
  SHA256_RE,
} from './common.mjs';
import { verifyModelArtifact } from './linear-model.mjs';
import { scoreIntakeWithArtifact, scoreOpportunityWithArtifact } from './train-scorers.mjs';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MAX_REQUEST_BYTES = 256 * 1024;

function assertLoopbackHost(host) {
  const normalized = String(host || DEFAULT_ML_SERVER_HOST).trim().toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(`ML scoring server is loopback-only; refused non-loopback host "${host}"`);
  }
  return normalized;
}

function formatUrlHost(host) {
  const s = String(host || DEFAULT_ML_SERVER_HOST).trim();
  return s.includes(':') && !s.startsWith('[') ? `[${s}]` : s;
}

function constantTimeTokenMatch(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = MAX_REQUEST_BYTES) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    let exceeded = false;
    req.on('data', chunk => {
      if (exceeded) return; // drain remaining bytes cleanly without buffering so 413 flushes
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        if (!settled) {
          settled = true;
          const err = new Error(`Request body exceeded ${maxBytes} bytes`);
          err.statusCode = 413;
          rejectPromise(err);
        }
        return;
      }
      if (!settled) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON request body must be an object');
          err.statusCode = 400;
          rejectPromise(err);
          return;
        }
        resolvePromise(parsed);
      } catch (parseErr) {
        const err = new Error(`Invalid JSON body: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`);
        err.statusCode = 400;
        rejectPromise(err);
      }
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      rejectPromise(err);
    });
  });
}

function sendJson(res, statusCode, payload, { closeConnection = false, extraHeaders = {} } = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body, 'utf8'),
    'cache-control': 'no-store',
    ...extraHeaders,
    ...(closeConnection ? { connection: 'close' } : {}),
  });
  res.end(body);
}

/**
 * Unwrap Foundry `ctx.compute.invoke()` request envelope:
 *   { invocationId, ontology, ontologyRelease, endpointRid, functionName,
 *     executionMode, modelArtifactDigest?, modelName?, modelVersion?, input: {...} }
 * Also accepts direct feature payloads for local diagnostics.
 */
function unwrapFoundryPayload(req, body) {
  const isEnvelope =
    body &&
    typeof body.input === 'object' &&
    body.input !== null &&
    !Array.isArray(body.input);

  const features = isEnvelope ? body.input : body;
  const headerDigest = req.headers['x-mdn-model-artifact-digest'];
  const requestedDigest =
    (typeof headerDigest === 'string' && headerDigest.trim()) ||
    (typeof body.modelArtifactDigest === 'string' && body.modelArtifactDigest.trim()) ||
    null;

  return {
    features,
    requestedDigest: requestedDigest ? requestedDigest.toLowerCase() : null,
    requestedModelName:
      (typeof req.headers['x-mdn-model-name'] === 'string' && req.headers['x-mdn-model-name'].trim()) ||
      (typeof body.modelName === 'string' && body.modelName.trim()) ||
      null,
    invocationId:
      (typeof req.headers['x-mdn-compute-invocation-id'] === 'string' && req.headers['x-mdn-compute-invocation-id'].trim()) ||
      (typeof body.invocationId === 'string' && body.invocationId.trim()) ||
      null,
  };
}

function validateIntakeInput(features) {
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    return 'Intake scoring input must be a JSON object';
  }
  if (typeof features.channel !== 'string' || !features.channel.trim()) {
    return 'Missing required string field: channel';
  }
  if (typeof features.relationshipClass !== 'string' || !features.relationshipClass.trim()) {
    return 'Missing required string field: relationshipClass';
  }
  if (typeof features.sellerSide !== 'boolean') {
    return 'Missing required boolean field: sellerSide';
  }
  for (const numField of [
    'priorPeerMessageCount',
    'priorPeerSellerSideRate',
    'priorPeerInboundRate',
    'hoursSincePriorPeerMessage',
    'inboundLagHours',
    'outboundLagHours',
    'unansweredInboundHours',
  ]) {
    const v = features[numField];
    if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      return `Invalid non-negative numeric field: ${numField}`;
    }
  }
  return null;
}

function validateOpportunityInput(features) {
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    return 'Opportunity scoring input must be a JSON object';
  }
  if (typeof features.stage !== 'string' || !features.stage.trim()) {
    return 'Missing required string field: stage';
  }
  for (const forbiddenConfidential of ['amount', 'hasAmount', 'amountUsdApprox', 'currency']) {
    if (Object.hasOwn(features, forbiddenConfidential)) {
      return `Forbidden CONFIDENTIAL/derived field in INTERNAL scoring payload: ${forbiddenConfidential}`;
    }
  }
  for (const numField of ['outreachThreadCount', 'ageDays']) {
    const v = features[numField];
    if (v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      return `Invalid non-negative numeric field: ${numField}`;
    }
  }
  return null;
}

export function loadVerifiedArtifacts({
  intakeArtifact,
  opportunityArtifact,
  intakeArtifactPath,
  opportunityArtifactPath,
  manifestPath,
  artifactsDir,
} = {}) {
  let intake = intakeArtifact || null;
  let opportunity = opportunityArtifact || null;

  if (!intake || !opportunity) {
    let manifest = null;
    const resolvedManifest =
      manifestPath ||
      (!intakeArtifactPath || !opportunityArtifactPath
        ? join(resolveMlArtifactsDir(artifactsDir), 'latest-bundle.json')
        : null);
    if (resolvedManifest) {
      manifest = readJsonFile(resolvedManifest);
    }
    if (!intake) {
      const p = intakeArtifactPath || manifest?.intake?.artifactPath;
      if (!p) throw new Error('Missing intake artifact path (pass --intake-artifact or --manifest)');
      intake = readJsonFile(p);
    }
    if (!opportunity) {
      const p = opportunityArtifactPath || manifest?.opportunity?.artifactPath;
      if (!p) throw new Error('Missing opportunity artifact path (pass --opportunity-artifact or --manifest)');
      opportunity = readJsonFile(p);
    }
  }

  verifyModelArtifact(intake);
  verifyModelArtifact(opportunity);
  return { intakeArtifact: intake, opportunityArtifact: opportunity };
}

export function createMlScoringServer(options = {}) {
  const host = assertLoopbackHost(options.host ?? process.env.MDN_ML_SERVER_HOST ?? DEFAULT_ML_SERVER_HOST);
  const port = Number(options.port ?? process.env.MDN_ML_SERVER_PORT ?? DEFAULT_ML_SERVER_PORT);
  const authToken = options.authToken ?? process.env.MDN_ML_SERVER_TOKEN ?? null;
  const { intakeArtifact, opportunityArtifact } = loadVerifiedArtifacts(options);

  const startedAtMs = Date.now();
  let totalRequests = 0;
  let intakeScores = 0;
  let opportunityScores = 0;

  const server = http.createServer(async (req, res) => {
    try {
      totalRequests += 1;
      const urlHost = formatUrlHost(host);
      const urlPort = server.address()?.port ?? port;
      const url = new URL(req.url || '/', `http://${urlHost}:${urlPort || 80}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          loopbackOnly: true,
          host,
          port: server.address()?.port ?? port,
          uptimeSec: Number(((Date.now() - startedAtMs) / 1000).toFixed(2)),
          stats: { totalRequests, intakeScores, opportunityScores },
          models: {
            intake: {
              modelName: intakeArtifact.modelName,
              modelVersion: intakeArtifact.modelVersion,
              artifactDigest: intakeArtifact.artifactDigest,
              datasetSnapshotDigest: intakeArtifact.datasetSnapshotDigest,
            },
            opportunity: {
              modelName: opportunityArtifact.modelName,
              modelVersion: opportunityArtifact.modelVersion,
              artifactDigest: opportunityArtifact.artifactDigest,
              datasetSnapshotDigest: opportunityArtifact.datasetSnapshotDigest,
            },
          },
        });
        return;
      }

      if (req.method === 'GET' && (url.pathname === '/health/intake' || url.pathname === '/health/opportunity')) {
        const track = url.pathname === '/health/intake' ? 'intake' : 'opportunity';
        const activeArtifact = track === 'intake' ? intakeArtifact : opportunityArtifact;
        sendJson(
          res,
          200,
          {
            status: 'ok',
            healthy: true,
            loopbackOnly: true,
            host,
            port: server.address()?.port ?? port,
            track,
            modelName: activeArtifact.modelName,
            modelVersion: activeArtifact.modelVersion,
            activeArtifactDigest: activeArtifact.artifactDigest,
            artifactDigest: activeArtifact.artifactDigest,
            datasetSnapshotDigest: activeArtifact.datasetSnapshotDigest,
            uptimeSec: Number(((Date.now() - startedAtMs) / 1000).toFixed(2)),
          },
          {
            extraHeaders: {
              'x-mdn-active-model-digest': activeArtifact.artifactDigest,
            },
          },
        );
        return;
      }

      if (authToken) {
        const authHeader = String(req.headers.authorization || '');
        const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!constantTimeTokenMatch(provided, authToken)) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }
      }

      if (req.method !== 'POST') {
        sendJson(res, 405, { error: `Method ${req.method} not allowed` });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const statusCode = err?.statusCode || 400;
        const isPayloadTooLarge = statusCode === 413;
        sendJson(res, statusCode, { error: err?.message || 'Invalid request body' }, { closeConnection: isPayloadTooLarge });
        if (isPayloadTooLarge) {
          res.once('finish', () => {
            if (!req.destroyed) req.resume();
          });
        }
        return;
      }

      const { features, requestedDigest, requestedModelName } = unwrapFoundryPayload(req, body);

      let target = null;
      if (url.pathname === '/score/intake') {
        target = 'intake';
      } else if (url.pathname === '/score/opportunity') {
        target = 'opportunity';
      } else if (url.pathname === '/score') {
        const explicitTarget = String(body.target || features.target || '').toLowerCase();
        if (explicitTarget === 'intake' || requestedModelName === INTAKE_MODEL_NAME) target = 'intake';
        else if (explicitTarget === 'opportunity' || requestedModelName === OPPORTUNITY_MODEL_NAME) target = 'opportunity';
        else if (Object.hasOwn(features, 'relationshipClass') && Object.hasOwn(features, 'sellerSide')) target = 'intake';
        else if (Object.hasOwn(features, 'stage')) target = 'opportunity';
      } else {
        sendJson(res, 404, { error: `Unknown path: ${url.pathname}` });
        return;
      }

      if (!target) {
        sendJson(res, 400, { error: 'Unable to determine scoring target (use /score/intake or /score/opportunity)' });
        return;
      }

      const activeArtifact = target === 'intake' ? intakeArtifact : opportunityArtifact;

      // Strict immutable artifact pinning verification when Foundry sends bound digest!
      if (requestedDigest) {
        if (!SHA256_RE.test(requestedDigest)) {
          sendJson(res, 400, { error: 'Invalid modelArtifactDigest format' });
          return;
        }
        if (requestedDigest !== activeArtifact.artifactDigest.toLowerCase()) {
          sendJson(res, 409, {
            error: `Artifact digest mismatch: requested ${requestedDigest}, loaded ${activeArtifact.artifactDigest}`,
          });
          return;
        }
      }

      if (target === 'intake') {
        const validationErr = validateIntakeInput(features);
        if (validationErr) {
          sendJson(res, 400, { error: validationErr });
          return;
        }
        intakeScores += 1;
        const result = scoreIntakeWithArtifact(intakeArtifact, features);
        sendJson(res, 200, result);
        return;
      }

      const validationErr = validateOpportunityInput(features);
      if (validationErr) {
        sendJson(res, 400, { error: validationErr });
        return;
      }
      opportunityScores += 1;
      const result = scoreOpportunityWithArtifact(opportunityArtifact, features);
      sendJson(res, 200, result);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return {
    server,
    host,
    requestedPort: port,
    intakeArtifact,
    opportunityArtifact,
    async listen() {
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(port, host, () => {
          server.removeListener('error', rejectListen);
          resolveListen();
        });
      });
      const addr = server.address();
      return {
        host,
        port: addr.port,
        baseUrl: `http://${formatUrlHost(host)}:${addr.port}`,
      };
    },
    async close() {
      await new Promise(resolveClose => server.close(() => resolveClose()));
    },
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--host') args.host = argv[++i];
    else if (tok === '--port') args.port = Number(argv[++i]);
    else if (tok === '--manifest') args.manifestPath = argv[++i];
    else if (tok === '--artifacts-dir') args.artifactsDir = argv[++i];
    else if (tok === '--intake-artifact') args.intakeArtifactPath = argv[++i];
    else if (tok === '--opportunity-artifact') args.opportunityArtifactPath = argv[++i];
    else if (tok === '--auth-token') args.authToken = argv[++i];
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const instance = createMlScoringServer(args);
  const bound = await instance.listen();
  console.log(JSON.stringify({
    ok: true,
    service: 'mdn-ml-scoring-server',
    baseUrl: bound.baseUrl,
    intakeModel: `${instance.intakeArtifact.modelName}@${instance.intakeArtifact.modelVersion}`,
    intakeArtifactDigest: instance.intakeArtifact.artifactDigest,
    opportunityModel: `${instance.opportunityArtifact.modelName}@${instance.opportunityArtifact.modelVersion}`,
    opportunityArtifactDigest: instance.opportunityArtifact.artifactDigest,
  }, null, 2));

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
