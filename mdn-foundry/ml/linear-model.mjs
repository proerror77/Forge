import { digestObject, SHA256_RE } from './common.mjs';

export function sigmoid(z) {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

export function logit(p) {
  const clamped = Math.max(1e-7, Math.min(1 - 1e-7, p));
  return Math.log(clamped / (1 - clamped));
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

function vecAddScaled(a, b, scale) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] + b[i] * scale;
  return out;
}

function vecSub(a, b) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] - b[i];
  return out;
}

function infNorm(v) {
  let m = 0;
  for (let i = 0; i < v.length; i += 1) {
    const a = Math.abs(v[i]);
    if (a > m) m = a;
  }
  return m;
}

/**
 * Invert a symmetric positive-definite matrix via Cholesky decomposition (for Laplace covariance).
 * Returns null if matrix is ill-conditioned.
 */
function invertSpdMatrix(matrix) {
  const n = matrix.length;
  const L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = matrix[i][j];
      for (let k = 0; k < j; k += 1) sum -= L[i][k] * L[j][k];
      if (i === j) {
        if (sum <= 1e-12) return null;
        L[i][j] = Math.sqrt(sum);
      } else {
        L[i][j] = sum / L[j][j];
      }
    }
  }
  // Invert L (lower triangular)
  const Linv = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i += 1) {
    Linv[i][i] = 1 / L[i][i];
    for (let j = 0; j < i; j += 1) {
      let sum = 0;
      for (let k = j; k < i; k += 1) sum += L[i][k] * Linv[k][j];
      Linv[i][j] = -sum / L[i][i];
    }
  }
  // inv = Linv^T * Linv
  const inv = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = i; j < n; j += 1) {
      let sum = 0;
      for (let k = j; k < n; k += 1) sum += Linv[k][i] * Linv[k][j];
      inv[i][j] = sum;
      inv[j][i] = sum;
    }
  }
  return inv;
}

/**
 * Build sparse row representation from feature maps and a fixed sorted feature vocabulary.
 */
export function vectorizeFeatureMaps(featureMaps, featureNames) {
  const idxByName = new Map(featureNames.map((n, i) => [n, i]));
  return featureMaps.map(fm => {
    const indices = [];
    const values = [];
    for (const [k, rawVal] of Object.entries(fm || {})) {
      const idx = idxByName.get(k);
      if (idx === undefined) continue;
      const v = Number(rawVal);
      if (!Number.isFinite(v) || v === 0) continue;
      indices.push(idx);
      values.push(v);
    }
    return { indices, values };
  });
}

/**
 * Fit an L2-regularized Logistic Regression model via L-BFGS with Armijo backtracking line search.
 * Objective:
 *   (1 / sumW) * sum_i w_i * log(1 + exp(-y_signed_i * (beta . x_i + b))) + (l2 / 2) * ||beta||^2
 *
 * Notice the bias term `b` is NOT L2-penalized.
 */
export function fitLogisticRegressionL2(featureMaps, labels, {
  featureNames,
  l2 = 1.0,
  classWeight = null, // null | 'balanced'
  sampleWeights = null,
  maxIter = 250,
  tol = 1e-8,
  lbfgsMemory = 10,
  computeFullCovariance = false,
} = {}) {
  const n = featureMaps.length;
  if (n === 0) throw new Error('Cannot fit logistic regression on 0 samples');
  if (labels.length !== n) throw new Error('Feature count does not match label count');

  const resolvedNames = featureNames
    ? [...featureNames]
    : [...new Set(featureMaps.flatMap(fm => Object.keys(fm || {})))].sort();
  const d = resolvedNames.length;
  const dim = d + 1; // index d is bias
  const rows = vectorizeFeatureMaps(featureMaps, resolvedNames);

  let nPos = 0;
  let nNeg = 0;
  for (let i = 0; i < n; i += 1) {
    if (labels[i] === 1) nPos += 1;
    else nNeg += 1;
  }

  const posWeight = classWeight === 'balanced' && nPos > 0 ? n / (2 * nPos) : 1.0;
  const negWeight = classWeight === 'balanced' && nNeg > 0 ? n / (2 * nNeg) : 1.0;

  const weights = new Float64Array(n);
  let totalWeight = 0;
  for (let i = 0; i < n; i += 1) {
    const base = labels[i] === 1 ? posWeight : negWeight;
    const sw = sampleWeights ? Number(sampleWeights[i] ?? 1) : 1;
    weights[i] = Math.max(1e-6, base * sw);
    totalWeight += weights[i];
  }

  const invTotalW = 1 / totalWeight;

  function lossAndGrad(params) {
    const grad = new Float64Array(dim);
    let loss = 0;
    const bias = params[d];

    for (let i = 0; i < n; i += 1) {
      const row = rows[i];
      let z = bias;
      for (let k = 0; k < row.indices.length; k += 1) {
        z += params[row.indices[k]] * row.values[k];
      }
      const y = labels[i];
      const wi = weights[i] * invTotalW;
      // Numerically stable binary cross-entropy: log(1 + exp(z)) - y * z
      const softplus = z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z));
      loss += wi * (softplus - y * z);

      const err = wi * (sigmoid(z) - y);
      grad[d] += err;
      for (let k = 0; k < row.indices.length; k += 1) {
        grad[row.indices[k]] += err * row.values[k];
      }
    }

    for (let j = 0; j < d; j += 1) {
      const wj = params[j];
      loss += 0.5 * l2 * wj * wj;
      grad[j] += l2 * wj;
    }

    return { loss, grad };
  }

  let theta = new Float64Array(dim);
  // Initialize bias to log-odds of weighted positive prevalence
  let posW = 0;
  for (let i = 0; i < n; i += 1) if (labels[i] === 1) posW += weights[i];
  theta[d] = logit(Math.max(1e-4, Math.min(1 - 1e-4, posW / totalWeight)));

  let { loss, grad } = lossAndGrad(theta);
  const sHistory = [];
  const yHistory = [];
  const rhoHistory = [];

  let converged = false;
  let iterations = 0;

  for (let iter = 0; iter < maxIter; iter += 1) {
    iterations = iter + 1;
    const gNorm = infNorm(grad);
    if (gNorm <= tol) {
      converged = true;
      break;
    }

    // L-BFGS two-loop recursion to compute search direction p = -H * grad
    const q = new Float64Array(grad);
    const m = sHistory.length;
    const alpha = new Float64Array(m);
    for (let i = m - 1; i >= 0; i -= 1) {
      alpha[i] = rhoHistory[i] * dot(sHistory[i], q);
      for (let j = 0; j < dim; j += 1) {
        q[j] -= alpha[i] * yHistory[i][j];
      }
    }

    let gamma = 1.0;
    if (m > 0) {
      const sy = dot(sHistory[m - 1], yHistory[m - 1]);
      const yy = dot(yHistory[m - 1], yHistory[m - 1]);
      if (yy > 1e-16 && sy > 0) gamma = sy / yy;
    }
    const r = new Float64Array(dim);
    for (let j = 0; j < dim; j += 1) r[j] = gamma * q[j];

    for (let i = 0; i < m; i += 1) {
      const beta = rhoHistory[i] * dot(yHistory[i], r);
      const scale = alpha[i] - beta;
      for (let j = 0; j < dim; j += 1) {
        r[j] += sHistory[i][j] * scale;
      }
    }

    let dir = new Float64Array(dim);
    for (let j = 0; j < dim; j += 1) dir[j] = -r[j];

    let dirDeriv = dot(grad, dir);
    if (dirDeriv >= 0) {
      // Fall back to steepest descent if L-BFGS direction isn't descent
      for (let j = 0; j < dim; j += 1) dir[j] = -grad[j];
      dirDeriv = dot(grad, dir);
      sHistory.length = 0;
      yHistory.length = 0;
      rhoHistory.length = 0;
    }

    // Armijo backtracking line search
    let step = 1.0;
    const c1 = 1e-4;
    let nextTheta = theta;
    let nextEval = { loss, grad };
    let accepted = false;
    for (let ls = 0; ls < 30; ls += 1) {
      nextTheta = vecAddScaled(theta, dir, step);
      nextEval = lossAndGrad(nextTheta);
      if (Number.isFinite(nextEval.loss) && nextEval.loss <= loss + c1 * step * dirDeriv) {
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) break;

    const s = vecSub(nextTheta, theta);
    const y = vecSub(nextEval.grad, grad);
    const sy = dot(s, y);
    if (sy > 1e-14) {
      if (sHistory.length >= lbfgsMemory) {
        sHistory.shift();
        yHistory.shift();
        rhoHistory.shift();
      }
      sHistory.push(s);
      yHistory.push(y);
      rhoHistory.push(1 / sy);
    }

    theta = nextTheta;
    loss = nextEval.loss;
    grad = nextEval.grad;
  }

  // Compute Fisher Information / Hessian consistent with weighted objective:
  // H = sum_i weights[i] * p_i * (1 - p_i) * x_i x_i^T + (totalWeight * l2) * I_features
  const hessDiag = new Float64Array(dim);
  for (let j = 0; j < d; j += 1) hessDiag[j] = totalWeight * l2;
  hessDiag[d] = 1e-3;

  const fullHess = computeFullCovariance && dim <= 96
    ? Array.from({ length: dim }, (_, i) => {
        const row = new Float64Array(dim);
        row[i] = i < d ? totalWeight * l2 : 1e-3;
        return row;
      })
    : null;

  for (let i = 0; i < n; i += 1) {
    const row = rows[i];
    let z = theta[d];
    for (let k = 0; k < row.indices.length; k += 1) {
      z += theta[row.indices[k]] * row.values[k];
    }
    const p = sigmoid(z);
    const fisherW = Math.max(1e-6, weights[i] * p * (1 - p));
    hessDiag[d] += fisherW;
    for (let k = 0; k < row.indices.length; k += 1) {
      const idx = row.indices[k];
      const val = row.values[k];
      hessDiag[idx] += fisherW * val * val;
    }
    if (fullHess) {
      fullHess[d][d] += fisherW;
      for (let a = 0; a < row.indices.length; a += 1) {
        const ia = row.indices[a];
        const va = row.values[a];
        fullHess[ia][d] += fisherW * va;
        fullHess[d][ia] += fisherW * va;
        for (let b = a; b < row.indices.length; b += 1) {
          const ib = row.indices[b];
          const vb = row.values[b];
          const contrib = fisherW * va * vb;
          fullHess[ia][ib] += contrib;
          if (ia !== ib) fullHess[ib][ia] += contrib;
        }
      }
    }
  }

  const weightsMap = {};
  const diagVarMap = {};
  for (let j = 0; j < d; j += 1) {
    const w = theta[j];
    if (Math.abs(w) > 1e-12) {
      weightsMap[resolvedNames[j]] = Number(w.toFixed(10));
    }
    diagVarMap[resolvedNames[j]] = Number((1 / Math.max(1e-9, hessDiag[j])).toFixed(10));
  }

  const covarianceMatrix = fullHess ? invertSpdMatrix(fullHess) : null;

  return {
    featureNames: resolvedNames,
    weights: weightsMap,
    bias: Number(theta[d].toFixed(10)),
    biasVariance: Number((1 / Math.max(1e-9, hessDiag[d])).toFixed(10)),
    diagVariance: diagVarMap,
    covarianceMatrix: covarianceMatrix
      ? covarianceMatrix.map(r => r.map(v => Number(v.toFixed(10))))
      : null,
    fitStats: {
      nSamples: n,
      nPos,
      nNeg,
      l2,
      classWeight: classWeight ?? 'none',
      iterations,
      converged,
      finalLoss: Number(loss.toFixed(8)),
      gradInfNorm: Number(infNorm(grad).toFixed(10)),
    },
  };
}

export function predictRawLogit(model, featureMap) {
  let z = Number(model.bias || 0);
  const w = model.weights || {};
  for (const [k, rawVal] of Object.entries(featureMap || {})) {
    const weight = w[k];
    if (weight === undefined) continue;
    const v = Number(rawVal);
    if (Number.isFinite(v) && v !== 0) {
      z += weight * v;
    }
  }
  return z;
}

/**
 * Fit regularized Platt scaling `p_cal = sigmoid(a * rawLogit + c)` on a disjoint
 * calibration-validation set. Guarantees `a >= 0.05` (order-preserving calibration).
 */
export function fitPlattCalibrator(rawLogits, labels, { priorShrinkage = 0.05 } = {}) {
  const n = rawLogits.length;
  if (n < 4) {
    return { method: 'identity_fallback', a: 1.0, c: 0.0, nCalibration: n };
  }
  let nPos = 0;
  for (const y of labels) if (y === 1) nPos += 1;
  if (nPos === 0 || nPos === n) {
    return { method: 'identity_fallback', a: 1.0, c: 0.0, nCalibration: n };
  }

  // Platt target smoothing (Platt 1999) avoids infinite weights on small calibration sets
  const tPos = (nPos + 1) / (nPos + 2);
  const tNeg = 1 / (n - nPos + 2);
  const targets = labels.map(y => (y === 1 ? tPos : tNeg));

  // Optimize a > 0 via u = log(a), c unconstrained using damped Newton / gradient descent
  let u = 0.0; // a = exp(0) = 1.0
  let c = 0.0;
  const regA = priorShrinkage;
  const regC = priorShrinkage * 0.25;

  function evalPlatt(uVal, cVal) {
    const a = Math.max(0.05, Math.min(10.0, Math.exp(uVal)));
    let loss = 0.5 * regA * uVal * uVal + 0.5 * regC * cVal * cVal;
    let gu = regA * uVal;
    let gc = regC * cVal;
    for (let i = 0; i < n; i += 1) {
      const z = a * rawLogits[i] + cVal;
      const p = sigmoid(z);
      const softplus = z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z));
      loss += (softplus - targets[i] * z) / n;
      const diff = (p - targets[i]) / n;
      gu += diff * rawLogits[i] * a;
      gc += diff;
    }
    return { loss, gu, gc, a };
  }

  let cur = evalPlatt(u, c);
  for (let iter = 0; iter < 200; iter += 1) {
    if (Math.max(Math.abs(cur.gu), Math.abs(cur.gc)) < 1e-8) break;
    let step = 1.0;
    let improved = false;
    const gSq = cur.gu * cur.gu + cur.gc * cur.gc;
    for (let ls = 0; ls < 30; ls += 1) {
      const nu = Math.max(-3.0, Math.min(2.3, u - step * cur.gu));
      const nc = Math.max(-10.0, Math.min(10.0, c - step * cur.gc));
      const next = evalPlatt(nu, nc);
      if (next.loss <= cur.loss - 1e-4 * step * gSq) {
        u = nu;
        c = nc;
        cur = next;
        improved = true;
        break;
      }
      step *= 0.5;
    }
    if (!improved) break;
  }

  return {
    method: 'platt_sigmoid_l2',
    a: Number(cur.a.toFixed(8)),
    c: Number(c.toFixed(8)),
    nCalibration: n,
    nPosCalibration: nPos,
  };
}

export function applyCalibration(rawLogit, calibrator) {
  if (!calibrator) return sigmoid(rawLogit);
  const a = Number(calibrator.a ?? 1);
  const c = Number(calibrator.c ?? 0);
  return sigmoid(a * rawLogit + c);
}

/**
 * Score a single feature map with a trained linear model + calibrator, returning
 * calibrated probability, priorityScore [0, 100], optional Laplace uncertainty
 * interval, and top feature attributions.
 */
export function scoreLinearModel(artifact, featureMap, { topK = 6, confidenceZ = 1.64485 } = {}) {
  const model = artifact.model;
  const calibrator = artifact.calibrator;
  const rawLogit = predictRawLogit(model, featureMap);
  const rawProbability = sigmoid(rawLogit);
  const calibratedProbability = applyCalibration(rawLogit, calibrator);

  // Feature attributions (exact linear contribution w_j * x_j)
  const contributions = [];
  const weights = model.weights || {};
  for (const [feature, rawVal] of Object.entries(featureMap || {})) {
    const w = weights[feature];
    if (w === undefined) continue;
    const v = Number(rawVal);
    if (!Number.isFinite(v) || v === 0) continue;
    const contribution = w * v;
    if (Math.abs(contribution) < 1e-9) continue;
    contributions.push({
      feature,
      value: Number(v.toFixed(6)),
      weight: Number(w.toFixed(6)),
      contribution: Number(contribution.toFixed(6)),
      direction: contribution >= 0 ? 'positive' : 'negative',
    });
  }
  contributions.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const topAttributions = contributions.slice(0, topK);

  // Laplace uncertainty interval on calibrated probability
  const calScale = Number(calibrator?.a ?? 1);
  let logitVar = Number(model.biasVariance ?? 0.25);
  if (Array.isArray(model.covarianceMatrix) && Array.isArray(model.featureNames)) {
    const d = model.featureNames.length;
    const xVec = new Float64Array(d + 1);
    for (let i = 0; i < d; i += 1) {
      const v = Number(featureMap?.[model.featureNames[i]] ?? 0);
      xVec[i] = Number.isFinite(v) ? v : 0;
    }
    xVec[d] = 1.0;
    let quad = 0;
    const cov = model.covarianceMatrix;
    for (let i = 0; i <= d; i += 1) {
      if (xVec[i] === 0) continue;
      const row = cov[i];
      for (let j = 0; j <= d; j += 1) {
        if (xVec[j] === 0) continue;
        quad += xVec[i] * row[j] * xVec[j];
      }
    }
    logitVar = Math.max(1e-4, quad);
  } else if (model.diagVariance) {
    let diagSum = Number(model.biasVariance ?? 0.1);
    for (const [feature, rawVal] of Object.entries(featureMap || {})) {
      const v = Number(rawVal);
      if (!Number.isFinite(v) || v === 0) continue;
      const dv = model.diagVariance[feature];
      if (dv !== undefined) diagSum += dv * v * v;
    }
    logitVar = Math.max(1e-4, diagSum);
  }

  // Add extra small-sample epistemic variance floor when nPos is tiny
  const epistemicFloor = Number(artifact.uncertaintyConfig?.epistemicLogitVarFloor ?? 0);
  const totalStd = Math.sqrt(calScale * calScale * logitVar + epistemicFloor);
  const calLogit = calScale * rawLogit + Number(calibrator?.c ?? 0);
  const lower = sigmoid(calLogit - confidenceZ * totalStd);
  const upper = sigmoid(calLogit + confidenceZ * totalStd);

  return {
    rawLogit: Number(rawLogit.toFixed(6)),
    rawProbability: Number(rawProbability.toFixed(6)),
    calibratedProbability: Number(calibratedProbability.toFixed(6)),
    priorityScore: Number((calibratedProbability * 100).toFixed(2)),
    uncertaintyInterval: {
      lower: Number(lower.toFixed(4)),
      upper: Number(upper.toFixed(4)),
      confidenceLevel: 0.9,
      method: Array.isArray(model.covarianceMatrix) ? 'laplace_full_hessian_90pct' : 'laplace_diagonal_hessian_90pct',
    },
    topAttributions,
  };
}

// ---------------------------------------------------------------------------
// Honest Evaluation Metrics Suite
// ---------------------------------------------------------------------------

export function computeRocAuc(probs, labels) {
  const n = probs.length;
  let nPos = 0;
  let nNeg = 0;
  for (const y of labels) {
    if (y === 1) nPos += 1;
    else nNeg += 1;
  }
  if (nPos === 0 || nNeg === 0) return null;

  const pairs = probs.map((p, i) => ({ p, y: labels[i] })).sort((a, b) => a.p - b.p);
  let rankSumPos = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && pairs[j + 1].p === pairs[i].p) j += 1;
    const avgRank = (i + j + 2) / 2; // 1-indexed average rank for ties
    for (let k = i; k <= j; k += 1) {
      if (pairs[k].y === 1) rankSumPos += avgRank;
    }
    i = j + 1;
  }
  const u = rankSumPos - (nPos * (nPos + 1)) / 2;
  return u / (nPos * nNeg);
}

export function computePrAuc(probs, labels) {
  const n = probs.length;
  let nPos = 0;
  for (const y of labels) if (y === 1) nPos += 1;
  if (nPos === 0) return null;

  const pairs = probs.map((p, i) => ({ p, y: labels[i] })).sort((a, b) => b.p - a.p);
  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let ap = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && pairs[j + 1].p === pairs[i].p) j += 1;
    for (let k = i; k <= j; k += 1) {
      if (pairs[k].y === 1) tp += 1;
      else fp += 1;
    }
    const recall = tp / nPos;
    const precision = tp / (tp + fp);
    ap += (recall - prevRecall) * precision;
    prevRecall = recall;
    i = j + 1;
  }
  return ap;
}

export function computeRecallAtK(probs, labels, k) {
  let nPos = 0;
  for (const y of labels) if (y === 1) nPos += 1;
  if (nPos === 0 || probs.length === 0) return null;
  const effK = Math.min(k, probs.length);
  const sorted = probs.map((p, i) => ({ p, y: labels[i] })).sort((a, b) => b.p - a.p);
  let hits = 0;
  for (let i = 0; i < effK; i += 1) {
    if (sorted[i].y === 1) hits += 1;
  }
  return hits / nPos;
}

export function computeEce(probs, labels, numBins = 10) {
  const n = probs.length;
  if (n === 0) return null;
  const bins = Array.from({ length: numBins }, () => ({ count: 0, sumP: 0, sumY: 0 }));
  for (let i = 0; i < n; i += 1) {
    const p = Math.max(0, Math.min(1, probs[i]));
    const idx = Math.min(numBins - 1, Math.floor(p * numBins));
    bins[idx].count += 1;
    bins[idx].sumP += p;
    bins[idx].sumY += labels[i];
  }
  let ece = 0;
  for (const b of bins) {
    if (b.count === 0) continue;
    ece += (b.count / n) * Math.abs(b.sumP / b.count - b.sumY / b.count);
  }
  return ece;
}

export function selectOptimalThreshold(probs, labels, { beta = 1.0, minThreshold = 0.03, maxThreshold = 0.95 } = {}) {
  if (probs.length === 0) return 0.5;
  const uniqueThresholds = [...new Set([
    0.03, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7,
    ...probs.filter(p => p >= minThreshold && p <= maxThreshold),
  ])].filter(t => t >= minThreshold && t <= maxThreshold).sort((a, b) => a - b);

  let bestThreshold = 0.5;
  let bestScore = -1;
  const beta2 = beta * beta;

  for (const th of uniqueThresholds) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < probs.length; i += 1) {
      const pred = probs[i] >= th ? 1 : 0;
      if (pred === 1 && labels[i] === 1) tp += 1;
      else if (pred === 1 && labels[i] === 0) fp += 1;
      else if (pred === 0 && labels[i] === 1) fn += 1;
    }
    const denom = (1 + beta2) * tp + beta2 * fn + fp;
    const fBeta = denom > 0 ? ((1 + beta2) * tp) / denom : 0;
    if (fBeta > bestScore) {
      bestScore = fBeta;
      bestThreshold = th;
    }
  }
  return Number(bestThreshold.toFixed(4));
}

export function evaluateBinaryClassifier(probs, labels, { threshold = 0.5, topKs = [5, 10, 20, 50] } = {}) {
  const n = probs.length;
  let nPos = 0;
  let nNeg = 0;
  let brierSum = 0;
  let logLossSum = 0;
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  for (let i = 0; i < n; i += 1) {
    const p = Math.max(0, Math.min(1, Number(probs[i])));
    const y = labels[i] === 1 ? 1 : 0;
    if (y === 1) nPos += 1;
    else nNeg += 1;
    const err = p - y;
    brierSum += err * err;
    const pc = Math.max(1e-12, Math.min(1 - 1e-12, p));
    logLossSum += -(y * Math.log(pc) + (1 - y) * Math.log(1 - pc));

    const pred = p >= threshold ? 1 : 0;
    if (pred === 1 && y === 1) tp += 1;
    else if (pred === 1 && y === 0) fp += 1;
    else if (pred === 0 && y === 0) tn += 1;
    else fn += 1;
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const rocAuc = computeRocAuc(probs, labels);
  const prAuc = computePrAuc(probs, labels);
  const ece = computeEce(probs, labels);

  const recallAtTopK = {};
  for (const k of topKs) {
    const val = computeRecallAtK(probs, labels, k);
    recallAtTopK[`top${k}`] = val === null ? null : Number(val.toFixed(4));
  }

  return {
    n,
    nPos,
    nNeg,
    prevalence: n > 0 ? Number((nPos / n).toFixed(4)) : 0,
    threshold: Number(threshold.toFixed(4)),
    rocAuc: rocAuc === null ? null : Number(rocAuc.toFixed(4)),
    prAuc: prAuc === null ? null : Number(prAuc.toFixed(4)),
    brierScore: n > 0 ? Number((brierSum / n).toFixed(4)) : null,
    logLoss: n > 0 ? Number((logLossSum / n).toFixed(4)) : null,
    ece: ece === null ? null : Number(ece.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    recallAtTopK,
    confusion: { tp, fp, tn, fn },
  };
}

// ---------------------------------------------------------------------------
// Immutable Artifact Sealing & Fail-Closed Integrity Verification
// ---------------------------------------------------------------------------

export function sealModelArtifact(unsignedArtifact) {
  const { artifactDigest: _ignored, ...payload } = unsignedArtifact;
  const artifactDigest = digestObject(payload);
  return {
    ...payload,
    artifactDigest,
  };
}

export function verifyModelArtifact(artifact) {
  if (!artifact || typeof artifact !== 'object') {
    throw new Error('Invalid ML model artifact: expected JSON object');
  }
  const declared = String(artifact.artifactDigest || '').toLowerCase();
  if (!SHA256_RE.test(declared)) {
    throw new Error(`Invalid ML model artifactDigest format: ${declared}`);
  }
  const { artifactDigest: _ignored, ...payload } = artifact;
  const recomputed = digestObject(payload);
  if (recomputed !== declared) {
    throw new Error(`ML model artifact SHA-256 tamper/mismatch: expected ${declared}, computed ${recomputed}`);
  }
  return { ok: true, artifactDigest: declared };
}
