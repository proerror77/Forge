import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MATRIX_PATH = join(scriptDir, 'mcp-permissions-matrix.json');

export class ScopeBoundaryError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ScopeBoundaryError';
    this.code = 'SCOPE_BOUNDARY_VIOLATION';
    Object.assign(this, details);
  }
}

export class ContractPinMismatchError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ContractPinMismatchError';
    this.code = 'CONTRACT_PIN_MISMATCH';
    Object.assign(this, details);
  }
}

export class OntologyHttpError extends Error {
  constructor(status, message, payload = null) {
    super(message);
    this.name = 'OntologyHttpError';
    this.status = status;
    this.payload = payload;
  }
}

function parseSemverTuple(raw) {
  const m = /^v?(\d+)[._](\d+)(?:[._](\d+))?/.exec(String(raw ?? '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function compareSemverTuple(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function resolveVersionedList(value, ontologyVersion) {
  if (Array.isArray(value)) return [...value];
  if (!value || typeof value !== 'object') return [];
  const target = parseSemverTuple(ontologyVersion);
  if (target) {
    const exactKey = `v${target[0]}_${target[1]}_${target[2]}`;
    if (Array.isArray(value[exactKey])) return [...value[exactKey]];
    const minorBaseKey = `v${target[0]}_${target[1]}_0`;
    if (Array.isArray(value[minorBaseKey])) return [...value[minorBaseKey]];

    const candidates = [];
    for (const [k, list] of Object.entries(value)) {
      if (!Array.isArray(list)) continue;
      const parsed = parseSemverTuple(k);
      if (parsed && compareSemverTuple(parsed, target) <= 0) {
        candidates.push({ parsed, list });
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => compareSemverTuple(b.parsed, a.parsed));
      return [...candidates[0].list];
    }
    return [];
  }
  return [...(value.v0_3_0 ?? value.v0_2_0 ?? value.v0_1_0 ?? [])];
}

function normalizeSet(entries) {
  if (!Array.isArray(entries)) return new Set();
  return new Set(entries.filter(item => typeof item === 'string' && item.length > 0));
}

function collectFilterFields(predicate, out = new Set()) {
  if (!predicate || typeof predicate !== 'object') return out;
  if ((predicate.op === 'all' || predicate.op === 'any') && Array.isArray(predicate.predicates)) {
    for (const child of predicate.predicates) collectFilterFields(child, out);
  } else if (predicate.op === 'not' && predicate.predicate) {
    collectFilterFields(predicate.predicate, out);
  } else if (typeof predicate.property === 'string') {
    out.add(predicate.property.split('.')[0]);
  }
  return out;
}

function resolveProfileSpec(matrix, profileName, ontologyVersion) {
  const profile = matrix?.profiles?.[profileName];
  if (!profile) {
    throw new ScopeBoundaryError(
      `Unknown MDNCompany OSDK profile '${profileName}'. Available profiles: ${Object.keys(matrix?.profiles ?? {}).join(', ')}`,
      { profile: profileName },
    );
  }

  const isOperator = profileName === 'operator';
  const objectsList = resolveVersionedList(profile.allowedObjects ?? (isOperator ? ['*'] : []), ontologyVersion);
  const interfacesList = resolveVersionedList(profile.allowedInterfaces ?? (isOperator ? ['*'] : []), ontologyVersion);
  const linksList = resolveVersionedList(profile.allowedLinks ?? (isOperator ? ['*'] : []), ontologyVersion);
  const functionsList = resolveVersionedList(profile.allowedFunctions ?? (isOperator ? ['*'] : []), ontologyVersion);
  const actionsList = resolveVersionedList(profile.allowedActions ?? (isOperator ? ['*'] : []), ontologyVersion);
  const scenarioActionsList = resolveVersionedList(profile.allowedScenarioActions ?? [], ontologyVersion);
  const servicesList = resolveVersionedList(profile.allowedServices ?? (isOperator ? ['*'] : []), ontologyVersion);
  const deniedActions = normalizeSet(profile.deniedActions ?? []);
  const deniedFunctions = normalizeSet(profile.deniedFunctions ?? []);
  const deniedServices = normalizeSet(profile.deniedServices ?? []);
  const deniedTools = normalizeSet(profile.deniedMcpTools ?? []);
  const allowedTools = normalizeSet(profile.allowedMcpTools ?? (isOperator ? ['*'] : []));
  const propertyRedactions = profile.propertyRedactions ?? {};
  const rowPolicies = profile.rowPolicies ?? {};

  const allowAllObjects = objectsList.includes('*');
  const allowAllInterfaces = interfacesList.includes('*') || allowAllObjects;
  const allowAllLinks = linksList.includes('*');
  const allowAllFunctions = functionsList.includes('*');
  const allowAllActions = actionsList.includes('*') && !deniedActions.has('*');
  const allowAllServices = servicesList.includes('*') && !deniedServices.has('*');

  const allowedObjects = normalizeSet(objectsList);
  const allowedInterfaces = normalizeSet(interfacesList);
  const allowedLinks = normalizeSet(linksList);
  const allowedFunctions = normalizeSet(functionsList);
  const allowedActions = normalizeSet(actionsList);
  const allowedScenarioActions = normalizeSet(scenarioActionsList);
  const allowedServices = normalizeSet(servicesList);

  const canUseObject = type => allowAllObjects || allowedObjects.has(type) || allowAllInterfaces || allowedInterfaces.has(type);
  const canUseLink = linkName => allowAllLinks || allowedLinks.has(linkName);
  const canUseFunction = fnName => {
    if (!fnName || deniedFunctions.has('*') || deniedFunctions.has(fnName)) return false;
    return allowAllFunctions || allowedFunctions.has(fnName);
  };
  const canUseAction = (actionName, { scenarioId } = {}) => {
    if (!actionName || deniedActions.has('*') || deniedActions.has(actionName)) return false;
    if (allowAllActions || allowedActions.has(actionName)) return true;
    if (scenarioId && allowedScenarioActions.has(actionName)) return true;
    return false;
  };
  const canUseService = serviceName => {
    if (!serviceName || deniedServices.has('*') || deniedServices.has(serviceName)) return false;
    return allowAllServices || allowedServices.has(serviceName);
  };
  const canUseTool = toolName => {
    if (!toolName || deniedTools.has('*') || deniedTools.has(toolName)) return false;
    if (allowedTools.has('*')) return true;
    return allowedTools.has(toolName);
  };

  return {
    profileName,
    profile,
    allowAllObjects,
    allowAllInterfaces,
    allowAllLinks,
    allowAllFunctions,
    allowAllActions,
    allowAllServices,
    allowedObjects,
    allowedInterfaces,
    allowedLinks,
    allowedFunctions,
    allowedActions,
    allowedScenarioActions,
    allowedServices,
    deniedActions,
    deniedFunctions,
    deniedServices,
    propertyRedactions,
    rowPolicies,
    canUseObject,
    canUseLink,
    canUseFunction,
    canUseAction,
    canUseService,
    canUseTool,
  };
}

class ScopedObjectSet {
  constructor(client, expression, targetType) {
    this._client = client;
    this._expression = expression;
    this._targetType = targetType;
  }

  get expression() {
    return structuredClone(this._expression);
  }

  traverse(link, as) {
    this._client._assertLinkAllowed(link);
    return new ScopedObjectSet(
      this._client,
      {
        op: 'traverse',
        set: this._expression,
        path: [{ link, ...(as ? { as } : {}) }],
      },
      null,
    );
  }

  union(other) {
    if (!(other instanceof ScopedObjectSet)) {
      throw new ScopeBoundaryError('union() expects another ScopedObjectSet');
    }
    return new ScopedObjectSet(
      this._client,
      { op: 'union', sets: [this._expression, other._expression] },
      this._targetType === other._targetType ? this._targetType : null,
    );
  }

  intersect(other) {
    if (!(other instanceof ScopedObjectSet)) {
      throw new ScopeBoundaryError('intersect() expects another ScopedObjectSet');
    }
    return new ScopedObjectSet(
      this._client,
      { op: 'intersection', sets: [this._expression, other._expression] },
      this._targetType === other._targetType ? this._targetType : null,
    );
  }

  subtract(other) {
    if (!(other instanceof ScopedObjectSet)) {
      throw new ScopeBoundaryError('subtract() expects another ScopedObjectSet');
    }
    return new ScopedObjectSet(
      this._client,
      { op: 'difference', left: this._expression, right: other._expression },
      this._targetType,
    );
  }

  async evaluate({ limit = 50, cursor, view, scenarioId } = {}) {
    if (view) this._client._assertObjectAllowed(view);
    return this._client._callService('evaluate_set', {
      set: this._expression,
      ...(view ? { view } : {}),
      limit,
      ...(cursor ? { cursor } : {}),
      ...(scenarioId ? { scenarioId } : {}),
    });
  }

  async aggregate({ groupBy = [], metrics, view, scenarioId } = {}) {
    if (view) this._client._assertObjectAllowed(view);
    if (!metrics || typeof metrics !== 'object' || Object.keys(metrics).length === 0) {
      throw new ScopeBoundaryError('aggregate() requires a non-empty metrics map');
    }
    const candidateTypes = this._targetType
      ? [this._targetType]
      : [...Object.keys(this._client._spec.propertyRedactions)];
    const referencedProps = new Set();
    for (const prop of groupBy) {
      if (typeof prop === 'string') referencedProps.add(prop.split('.')[0]);
    }
    for (const metric of Object.values(metrics)) {
      if (typeof metric?.property === 'string') referencedProps.add(metric.property.split('.')[0]);
    }
    for (const typeName of candidateTypes) {
      const redacted = new Set(this._client._spec.propertyRedactions[typeName] ?? []);
      for (const prop of referencedProps) {
        if (redacted.has(prop)) {
          throw new ScopeBoundaryError(
            `Profile '${this._client.profile}' cannot aggregate or group by redacted property '${typeName}.${prop}'`,
            { profile: this._client.profile, objectType: typeName, property: prop },
          );
        }
      }
    }
    return this._client._callService('aggregate_set', {
      set: this._expression,
      ...(view ? { view } : {}),
      groupBy,
      metrics,
      ...(scenarioId ? { scenarioId } : {}),
    });
  }
}

export async function loadPermissionsMatrix(matrixPath = DEFAULT_MATRIX_PATH) {
  return JSON.parse(await readFile(resolve(matrixPath), 'utf8'));
}

/**
 * Create a version-pinned, role-scoped Ontology SDK client wrapper for MDNCompany.
 *
 * Security model:
 * - Client-side ScopeBoundaryError enforces the profile's minimal Ontology subset as a typed contract.
 * - Server-side Gateway + Foundry Runtime 403 enforcement remains the real security boundary.
 */
export async function createScopedOntologyClient(options) {
  const {
    baseUrl,
    token,
    profile: profileName,
    matrix: providedMatrix,
    matrixPath = DEFAULT_MATRIX_PATH,
    expectedOntology = 'MDNCompany',
    expectedVersion = '0.3.0',
    expectedDefinitionDigest = null,
    timeoutMs = 15_000,
    fetchImpl = globalThis.fetch,
  } = options ?? {};

  if (!baseUrl) throw new ScopeBoundaryError('baseUrl is required');
  if (!token) throw new ScopeBoundaryError('token (string or async function) is required');
  if (!profileName) throw new ScopeBoundaryError('profile is required');

  const matrix = providedMatrix ?? await loadPermissionsMatrix(matrixPath);
  const spec = resolveProfileSpec(matrix, profileName, expectedVersion);
  const normalizedBaseUrl = String(baseUrl).replace(/\/+$/, '');

  const resolveToken = async () => (typeof token === 'function' ? await token() : token);

  async function rawFetch(path, body, { method, headers = {} } = {}) {
    const bearer = await resolveToken();
    const httpMethod = method ?? (body === undefined ? 'GET' : 'POST');
    const response = await fetchImpl(normalizedBaseUrl + path, {
      method: httpMethod,
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  async function requestJson(path, body, opts) {
    const { status, data } = await rawFetch(path, body, opts);
    if (status < 200 || status >= 300) {
      const msg = typeof data === 'object' && data?.error
        ? String(data.error)
        : `HTTP ${status} calling ${path}`;
      throw new OntologyHttpError(status, msg, data);
    }
    return data;
  }

  const client = {
    ontology: expectedOntology,
    version: expectedVersion,
    profile: profileName,
    expectedDefinitionDigest,
    _spec: spec,

    manifest: Object.freeze({
      ontology: expectedOntology,
      version: expectedVersion,
      profile: profileName,
      expectedDefinitionDigest,
      objects: spec.allowAllObjects ? ['*'] : [...spec.allowedObjects].sort(),
      interfaces: spec.allowAllInterfaces ? ['*'] : [...spec.allowedInterfaces].sort(),
      links: spec.allowAllLinks ? ['*'] : [...spec.allowedLinks].sort(),
      functions: spec.allowAllFunctions ? ['*'] : [...spec.allowedFunctions].sort(),
      actions: spec.allowAllActions ? ['*'] : [...spec.allowedActions].sort(),
      scenarioActions: [...spec.allowedScenarioActions].sort(),
      services: spec.allowAllServices ? ['*'] : [...spec.allowedServices].sort(),
      deniedActions: [...spec.deniedActions].sort(),
      rowPolicies: structuredClone(spec.rowPolicies),
      propertyRedactions: structuredClone(spec.propertyRedactions),
    }),

    _assertObjectAllowed(typeName) {
      if (!spec.canUseObject(typeName)) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is outside its Ontology subset for object/interface '${typeName}'`,
          { profile: profileName, resourceKind: 'object', resource: typeName },
        );
      }
    },

    _assertLinkAllowed(linkName) {
      if (!spec.canUseLink(linkName)) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is outside its Ontology subset for link '${linkName}'`,
          { profile: profileName, resourceKind: 'link', resource: linkName },
        );
      }
    },

    _assertNoRedactedFilter(typeName, { where, filter, orderBy } = {}) {
      const redacted = new Set(spec.propertyRedactions[typeName] ?? []);
      if (redacted.size === 0) return;
      const referenced = new Set();
      if (where && typeof where === 'object') {
        for (const key of Object.keys(where)) referenced.add(key.split('.')[0]);
      }
      collectFilterFields(filter, referenced);
      if (Array.isArray(orderBy)) {
        for (const item of orderBy) {
          if (typeof item?.property === 'string') referenced.add(item.property.split('.')[0]);
        }
      }
      for (const prop of referenced) {
        if (redacted.has(prop)) {
          throw new ScopeBoundaryError(
            `Profile '${profileName}' cannot query/filter/sort on redacted property '${typeName}.${prop}'`,
            { profile: profileName, objectType: typeName, property: prop },
          );
        }
      }
    },

    async _callService(operation, input) {
      if (!spec.canUseService(operation) || !spec.canUseTool(`ontology_${operation}`)) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is not permitted to invoke service '${operation}'`,
          { profile: profileName, resourceKind: 'service', resource: operation },
        );
      }
      return requestJson(`/ontology/services/${operation}`, input);
    },

    async verifyContract() {
      const [health, identity, definition] = await Promise.all([
        requestJson('/health'),
        requestJson('/identity'),
        requestJson('/ontology'),
      ]);
      if (definition.id !== expectedOntology) {
        throw new ContractPinMismatchError(
          `Ontology mismatch: expected '${expectedOntology}', got '${definition.id}'`,
          { expectedOntology, actualOntology: definition.id },
        );
      }
      if (expectedVersion && definition.version !== expectedVersion) {
        throw new ContractPinMismatchError(
          `Ontology version mismatch: expected '${expectedVersion}', got '${definition.version}'`,
          { expectedVersion, actualVersion: definition.version },
        );
      }
      if (expectedDefinitionDigest && health.definitionDigest !== expectedDefinitionDigest) {
        throw new ContractPinMismatchError(
          `Definition digest pin mismatch: expected '${expectedDefinitionDigest}', got '${health.definitionDigest}'`,
          { expectedDefinitionDigest, actualDefinitionDigest: health.definitionDigest },
        );
      }
      const allowedClients = new Set((spec.profile.clients ?? []).map(c => c.clientId));
      if (allowedClients.size > 0 && !allowedClients.has(identity.clientId)) {
        throw new ContractPinMismatchError(
          `Token clientId '${identity.clientId}' does not match OSDK profile '${profileName}'`,
          { profile: profileName, clientId: identity.clientId, expectedClients: [...allowedClients] },
        );
      }
      return {
        ontology: definition.id,
        version: definition.version,
        release: health.ontologyRelease,
        definitionDigest: health.definitionDigest,
        identity,
        visibleObjectTypes: (definition.objectTypes ?? []).map(t => t.apiName),
        visibleFunctionTypes: (definition.functionTypes ?? []).map(t => t.apiName),
        visibleActionTypes: (definition.actionTypes ?? []).map(t => t.apiName),
      };
    },

    async describe() {
      return requestJson('/ontology');
    },

    async query(queryInput, { scenarioId } = {}) {
      const typeName = queryInput?.type;
      this._assertObjectAllowed(typeName);
      if (queryInput?.from?.object?.type) this._assertObjectAllowed(queryInput.from.object.type);
      if (queryInput?.from?.link) this._assertLinkAllowed(queryInput.from.link);
      this._assertNoRedactedFilter(typeName, queryInput);
      return requestJson('/ontology/query', {
        query: queryInput,
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    async readObject(typeName, id, { scenarioId } = {}) {
      this._assertObjectAllowed(typeName);
      return this._callService('read_object', {
        object: { type: typeName, id },
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    async followLinks(refObj, link, { scenarioId } = {}) {
      this._assertObjectAllowed(refObj?.type);
      this._assertLinkAllowed(link);
      return this._callService('follow_links', {
        object: refObj,
        link,
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    async invokeFunction(functionName, input = {}, { scenarioId } = {}) {
      if (!spec.canUseFunction(functionName)) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is outside its Ontology subset for function '${functionName}'`,
          { profile: profileName, resourceKind: 'function', resource: functionName },
        );
      }
      return requestJson('/ontology/functions', {
        function: functionName,
        input,
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    async applyAction(actionName, input, { requestId, scenarioId } = {}) {
      if (!spec.canUseAction(actionName, { scenarioId })) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is not permitted to apply action '${actionName}'${scenarioId ? ' (scenario)' : ' (live)'}`,
          { profile: profileName, resourceKind: 'action', resource: actionName, scenarioId: scenarioId ?? null },
        );
      }
      if (!requestId) {
        throw new ScopeBoundaryError(`applyAction('${actionName}') requires a deterministic requestId`);
      }
      return requestJson('/ontology/actions', {
        action: actionName,
        requestId,
        input,
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    async applyInterfaceAction(interfaceTarget, input, { requestId, scenarioId, concreteAction } = {}) {
      if (!interfaceTarget || typeof interfaceTarget !== 'object' || typeof interfaceTarget.type !== 'string' || typeof interfaceTarget.action !== 'string') {
        throw new ScopeBoundaryError('applyInterfaceAction() requires { type, action, object | implementation }');
      }
      this._assertObjectAllowed(interfaceTarget.type);
      if (interfaceTarget.object?.type) this._assertObjectAllowed(interfaceTarget.object.type);
      if (typeof interfaceTarget.implementation === 'string') {
        this._assertObjectAllowed(interfaceTarget.implementation);
      }
      if (concreteAction) {
        if (!spec.canUseAction(concreteAction, { scenarioId })) {
          throw new ScopeBoundaryError(
            `Profile '${profileName}' is not permitted to apply concrete action '${concreteAction}' via '${interfaceTarget.type}.${interfaceTarget.action}'`,
            { profile: profileName, resourceKind: 'action', resource: concreteAction, scenarioId: scenarioId ?? null },
          );
        }
      } else if (spec.deniedActions.has('*') || (!spec.allowAllActions && spec.allowedActions.size === 0 && (!scenarioId || spec.allowedScenarioActions.size === 0))) {
        throw new ScopeBoundaryError(
          `Profile '${profileName}' is not permitted to apply interface action '${interfaceTarget.type}.${interfaceTarget.action}'`,
          { profile: profileName, resourceKind: 'action', resource: `${interfaceTarget.type}.${interfaceTarget.action}`, scenarioId: scenarioId ?? null },
        );
      }
      if (!requestId) {
        throw new ScopeBoundaryError(`applyInterfaceAction('${interfaceTarget.type}.${interfaceTarget.action}') requires a deterministic requestId`);
      }
      return requestJson('/ontology/actions', {
        interface: interfaceTarget,
        requestId,
        input,
        ...(scenarioId ? { scenarioId } : {}),
      });
    },

    objectSet(typeName, { where, filter, orderBy, intervalOverlap, from } = {}) {
      this._assertObjectAllowed(typeName);
      if (from?.object?.type) this._assertObjectAllowed(from.object.type);
      if (from?.link) this._assertLinkAllowed(from.link);
      this._assertNoRedactedFilter(typeName, { where, filter, orderBy });
      const query = {
        type: typeName,
        ...(where ? { where } : {}),
        ...(filter ? { filter } : {}),
        ...(orderBy ? { orderBy } : {}),
        ...(intervalOverlap ? { intervalOverlap } : {}),
        ...(from ? { from } : {}),
      };
      return new ScopedObjectSet(this, { op: 'query', query }, typeName);
    },

    rawFetch,
  };

  // Dynamically bind typed object handles ONLY for allowed ObjectTypes / Interfaces
  const objectHandleFor = typeName => Object.freeze({
    type: typeName,
    list: ({ where, filter, orderBy, select, limit, cursor, from, scenarioId } = {}) =>
      client.query(
        {
          type: typeName,
          ...(where ? { where } : {}),
          ...(filter ? { filter } : {}),
          ...(orderBy ? { orderBy } : {}),
          ...(select ? { select } : {}),
          ...(limit ? { limit } : {}),
          ...(cursor ? { cursor } : {}),
          ...(from ? { from } : {}),
        },
        { scenarioId },
      ),
    get: (id, opts) => client.readObject(typeName, id, opts),
    follow: (id, link, opts) => client.followLinks({ type: typeName, id }, link, opts),
    where: (whereOrOpts = {}) => {
      const isStructured =
        Object.hasOwn(whereOrOpts, 'where') ||
        Object.hasOwn(whereOrOpts, 'filter') ||
        Object.hasOwn(whereOrOpts, 'orderBy') ||
        Object.hasOwn(whereOrOpts, 'from');
      return client.objectSet(typeName, isStructured ? whereOrOpts : { where: whereOrOpts });
    },
  });

  const boundObjectNames = new Set([...spec.allowedObjects, ...spec.allowedInterfaces]);
  const objectsTarget = {};
  for (const name of boundObjectNames) {
    if (name !== '*') objectsTarget[name] = objectHandleFor(name);
  }
  client.objects = new Proxy(objectsTarget, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop in Object.prototype) return target[prop];
      if (Object.hasOwn(target, prop)) return target[prop];
      if (spec.allowAllObjects) return objectHandleFor(prop);
      throw new ScopeBoundaryError(
        `Profile '${profileName}' does not expose object type '${prop}' in its scoped OSDK bindings`,
        { profile: profileName, resourceKind: 'object', resource: prop },
      );
    },
  });

  // Dynamically bind typed read-only function handles ONLY for allowed Functions
  const functionsTarget = {};
  for (const fnName of spec.allowedFunctions) {
    if (fnName !== '*') {
      functionsTarget[fnName] = (input = {}, opts) => client.invokeFunction(fnName, input, opts);
    }
  }
  client.functions = new Proxy(functionsTarget, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop in Object.prototype) return target[prop];
      if (Object.hasOwn(target, prop)) return target[prop];
      if (spec.allowAllFunctions) {
        return (input = {}, opts) => client.invokeFunction(prop, input, opts);
      }
      throw new ScopeBoundaryError(
        `Profile '${profileName}' does not expose function '${prop}' in its scoped OSDK bindings`,
        { profile: profileName, resourceKind: 'function', resource: prop },
      );
    },
  });

  // Dynamically bind typed Action handles ONLY for allowed Actions
  const actionsTarget = {};
  const visibleActionNames = new Set([...spec.allowedActions, ...spec.allowedScenarioActions]);
  for (const actionName of visibleActionNames) {
    if (actionName !== '*' && !spec.deniedActions.has(actionName)) {
      actionsTarget[actionName] = (input, opts) => client.applyAction(actionName, input, opts);
    }
  }
  client.actions = new Proxy(actionsTarget, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop in Object.prototype) return target[prop];
      if (Object.hasOwn(target, prop)) return target[prop];
      if (spec.allowAllActions && !spec.deniedActions.has(prop)) {
        return (input, opts) => client.applyAction(prop, input, opts);
      }
      throw new ScopeBoundaryError(
        `Profile '${profileName}' does not expose action '${prop}' in its scoped OSDK bindings`,
        { profile: profileName, resourceKind: 'action', resource: prop },
      );
    },
  });

  // Scenario & HITL Scenario Review helpers (guarded by profile tool permissions)
  client.scenarios = Object.freeze({
    create: async input => {
      if (!spec.canUseTool('create_scenario')) {
        throw new ScopeBoundaryError(`Profile '${profileName}' cannot create scenarios`, { profile: profileName });
      }
      return requestJson('/ontology/scenarios', input);
    },
    list: async ({ cursor } = {}) => {
      if (!spec.canUseTool('list_scenarios')) {
        throw new ScopeBoundaryError(`Profile '${profileName}' cannot list scenarios`, { profile: profileName });
      }
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      return requestJson(`/ontology/scenarios${qs}`);
    },
    inspect: async id => {
      if (!spec.canUseTool('inspect_scenario')) {
        throw new ScopeBoundaryError(`Profile '${profileName}' cannot inspect scenarios`, { profile: profileName });
      }
      return requestJson(`/ontology/scenarios/${encodeURIComponent(id)}`);
    },
    discard: async (id, revision) => {
      if (!spec.canUseTool('discard_scenario')) {
        throw new ScopeBoundaryError(`Profile '${profileName}' cannot discard scenarios`, { profile: profileName });
      }
      return requestJson(`/ontology/scenarios/${encodeURIComponent(id)}/discard`, { revision });
    },
    inviteReviewers: async ({ id, revision, reviewers }) =>
      client._callService('invite_scenario_reviewers', { id, revision, reviewers }),
    pendingReviews: async ({ page = 1 } = {}) =>
      client._callService('pending_scenario_reviews', { page }),
    inspectReview: async id =>
      client._callService('inspect_scenario_review', { id }),
    approveReview: async ({ id, revision, snapshot, decision }) =>
      client._callService('approve_scenario_review', {
        id,
        revision,
        snapshot,
        ...(decision ? { decision } : {}),
      }),
    rejectReview: async ({ id, revision, snapshot }) =>
      client._callService('reject_scenario_review', { id, revision, snapshot }),
  });

  // Backing datasource indexing helpers (available to crm_sync & operator)
  client.indexing = Object.freeze({
    submit: async input => client._callService('submit_index', input),
    status: async id => client._callService('index_status', { id }),
  });

  return Object.freeze(client);
}

/**
 * Emit a profile-scoped TypeScript Bindings module using Foundry v0.10.0's native
 * `packages/sdk/generate.js` (`generateOntologyTypes(document, selection)`).
 */
export async function generateScopedTypeBindings({
  engineDir,
  document,
  definitionDigest = null,
  profile: profileName,
  matrix: providedMatrix,
  matrixPath = DEFAULT_MATRIX_PATH,
}) {
  const matrix = providedMatrix ?? await loadPermissionsMatrix(matrixPath);
  const spec = resolveProfileSpec(matrix, profileName, document.version ?? '0.3.0');
  const { generateOntologyTypes } = await import(
    pathToFileURL(resolve(engineDir, 'packages/sdk/generate.js')).href
  );

  const availableObjects = new Set((document.objectTypes ?? []).map(o => o.apiName));
  const availableActions = new Set((document.actionTypes ?? []).map(a => a.apiName));
  const availableReadFunctions = new Set(
    (document.functionTypes ?? []).filter(f => !f.edits).map(f => f.apiName),
  );

  const objects = spec.allowAllObjects
    ? [...availableObjects]
    : [...spec.allowedObjects].filter(name => availableObjects.has(name));
  const actions = spec.allowAllActions
    ? [...availableActions].filter(name => !spec.deniedActions.has(name))
    : [...new Set([...spec.allowedActions, ...spec.allowedScenarioActions])].filter(
      name => availableActions.has(name) && !spec.deniedActions.has(name),
    );
  const functions = spec.allowAllFunctions
    ? [...availableReadFunctions]
    : [...spec.allowedFunctions].filter(name => availableReadFunctions.has(name));

  const objectSet = new Set(objects);
  const scopedDoc = {
    ...document,
    interfaceTypes: spec.allowAllInterfaces
      ? (document.interfaceTypes ?? [])
      : (document.interfaceTypes ?? []).filter(i => spec.allowedInterfaces.has(i.apiName)),
  };
  const scopedRowPolicies = Object.fromEntries(
    Object.entries(spec.rowPolicies ?? {}).filter(([typeName]) => objectSet.has(typeName)),
  );
  const scopedPropertyRedactions = Object.fromEntries(
    Object.entries(spec.propertyRedactions ?? {}).filter(([typeName]) => objectSet.has(typeName)),
  );

  const generated = generateOntologyTypes(scopedDoc, { objects, actions, functions });
  const header = [
    `// Scoped MDNCompany OSDK Bindings`,
    `// Profile: ${profileName}`,
    `// Ontology: ${document.id}@${document.version}`,
    ...(definitionDigest ? [`// Pinned definitionDigest: ${definitionDigest}`] : []),
    `export const scopedProfile = ${JSON.stringify({
      profile: profileName,
      definitionDigest,
      objects: objects.sort(),
      actions: actions.sort(),
      functions: functions.sort(),
      rowPolicies: scopedRowPolicies,
      propertyRedactions: scopedPropertyRedactions,
    })} as const;`,
    '',
  ].join('\n');

  return header + generated;
}
