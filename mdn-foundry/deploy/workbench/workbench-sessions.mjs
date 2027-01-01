import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const collection = '/api/sessions';
function requireMatch(ok) {
  if (!ok) throw new Error('Workbench session identity or scope mismatch');
}

// 指向临时安装目录的启动和部署均不得借用本站主体。
export function assertResident(domain, paths) {
  requireMatch(['MDNCompany', 'PersonalLife'].includes(domain));
  const expected = join(homedir(), domain === 'MDNCompany' ? '.mdn-company' : '.mdn-personal');
  requireMatch(
    paths?.homeDir === expected &&
      paths.tokensFile === join(expected, 'tokens.json') &&
      (paths.envFile === undefined || paths.envFile === join(expected, 'env')),
  );
}

export function loadBinding(domain, { site = join(homedir(), '.local/share/mdn-agents-local') } = {}) {
  requireMatch(['MDNCompany', 'PersonalLife'].includes(domain));
  const file = join(site, 'secrets', 'workbench-' + domain + '.json');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let b;
  try {
    const info = fstatSync(fd);
    requireMatch(info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077) && info.size <= 4096);
    b = JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
  requireMatch(
    b.domain === domain &&
      typeof b.key === 'string' &&
      typeof b.agent === 'string' &&
      typeof b.mcp === 'string' &&
      /^[a-f0-9]{64}$/.test(b.key) &&
      uuid.test(b.agent) &&
      uuid.test(b.mcp) &&
      typeof b.owner === 'string' &&
      b.owner &&
      typeof b.clientId === 'string' &&
      b.clientId &&
      b.subject === 'workbench-' + domain.toLowerCase() + '-operator',
  );
  return b;
}

// 只有会话请求能使用该域的会话凭证。登录只绑定主体，普通请求、审批与演进保留原凭证。
export function sessionHost(b, operator, env = process.env) {
  requireMatch(
    typeof operator?.token === 'string' &&
      operator.token.length >= 16 &&
      operator.owner === b.owner &&
      operator.clientId === b.clientId &&
      env.FOUNDRY_AIFDE_URL?.replace(/\/$/, '') === 'http://127.0.0.1:8787' &&
      env.FOUNDRY_AIFDE_DEFAULT_AGENT_ID === b.agent &&
      env.FOUNDRY_AIFDE_DEFAULT_MCP_SERVER_ID === b.mcp,
  );
  const scope = new AsyncLocalStorage();
  return {
    env: Object.create(env, {
      FOUNDRY_AIFDE_TOKEN: {
        get() {
          return scope.getStore() === 'session' ? b.key : env.FOUNDRY_AIFDE_TOKEN;
        },
      },
    }),
    install(app) {
      app.use('/workbench/aifde/sessions', (_req, _res, next) => scope.run('session', next));
      app.use('/workbench/auth/token', (_req, _res, next) => scope.run('login', next));
    },
    verify: (verify) => async (token) => {
      const principal = await verify(token);
      if (
        !scope.getStore() ||
        token !== operator.token ||
        principal.owner !== b.owner ||
        principal.clientId !== b.clientId
      )
        return principal;
      return { ...principal, subject: b.subject };
    },
  };
}

export function bindSessionIngress(bindings, same, reserved) {
  const [a, b] = bindings;
  requireMatch(
    a.key !== b.key &&
      a.subject !== b.subject &&
      a.domain !== b.domain &&
      a.mcp !== b.mcp &&
      bindings.every((entry) => !reserved(entry.key)),
  );
  return (authorization) => bindings.find((entry) => same(authorization, 'Bearer ' + entry.key));
}

async function jsonBody(req) {
  requireMatch(
    req.headers['content-type']?.split(';')[0] === 'application/json' && !req.headers['content-encoding'],
  );
  const chunks = [];
  let size = 0;
  for await (const bytes of req) {
    size += bytes.length;
    requireMatch(size <= 2 * 1024 * 1024);
    chunks.push(bytes);
  }
  const item = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  requireMatch(item && typeof item === 'object' && !Array.isArray(item));
  return item;
}

export async function routeSession(req, b, send) {
  const h = req.headers;
  requireMatch(
    ['authorization', 'x-foundry-actor', 'x-mdn-agents-subject'].every(
      (name) => req.headersDistinct?.[name]?.length === 1 && req.headersDistinct[name][0] === h[name],
    ),
  );
  requireMatch(
    h['x-foundry-actor'] === b.owner &&
      h['x-mdn-agents-subject'] === b.subject &&
      h['x-mdn-agents-roles'] === undefined &&
      h['x-mdn-agents-tenant-id'] === undefined,
  );
  const own = (s) =>
    s?.created_by === b.subject &&
    s.agent_id === b.agent &&
    s.mcp_server_id === b.mcp &&
    s.target_ontology === b.domain;
  const [path, search] = req.url.split('?');
  if (path === collection && req.method === 'GET') {
    const query = new URLSearchParams(search);
    for (const [k, v] of Object.entries({
      agent_id: b.agent,
      mcp_server_id: b.mcp,
      target_ontology: b.domain,
      created_by: b.subject,
    })) {
      requireMatch(query.getAll(k).every((value) => value === v));
      query.set(k, v);
    }
    requireMatch(
      [...query.keys()].every((k) =>
        ['agent_id', 'mcp_server_id', 'target_ontology', 'created_by', 'status'].includes(k),
      ),
    );
    const result = await send(collection + '?' + query);
    if (result.ok) requireMatch(Array.isArray(result.data) && result.data.every(own));
    return result;
  }
  requireMatch(req.url === path);
  if (path === collection && req.method === 'POST') {
    const item = await jsonBody(req);
    requireMatch(
      item.agent_id === b.agent &&
        item.mcp_server_id === b.mcp &&
        item.target_ontology === b.domain &&
        (item.ontology === undefined || item.ontology === b.domain),
    );
    // 兼容旧版 Foundry 发送的重复别名。
    delete item.ontology;
    delete item.created_by;
    const result = await send(path, item);
    if (result.ok) requireMatch(own(result.data));
    return result;
  }
  const match = /^\/api\/sessions\/([^/]+)(?:\/(events|messages))?$/.exec(path);
  requireMatch(match && uuid.test(match[1]) && req.method === (match[2] === 'messages' ? 'POST' : 'GET'));
  const read = await send(collection + '/' + match[1]);
  if (!read.ok) return read;
  requireMatch(read.data?.id === match[1] && own(read.data));
  if (!match[2]) return read;
  return send(path, match[2] === 'messages' ? await jsonBody(req) : undefined);
}
