#!/usr/bin/env node
// 被动只读回环代理。仅由 Foundry 或持有凭证的操作员发起采集。
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  classifyFailClosedWireCode, collectXhsLeads, detectXhsFailClosed, normalizeSingleEmail,
  resolveXhsSourceAgentQueries, xhsShanghaiDate,
} from './social-job-leads-xhs.mjs';

const digest = value => createHash('sha256').update(value).digest();
const MAX_MS = 270_000;
const messages = {
  captcha_required: '小红书要求人工验证',
  not_authenticated: '小红书登录失效',
  rate_limited_risk: '小红书限流或风控',
};

function loadToken(file) {
  if (!file) return process.env.MDN_XHS_SOURCE_AGENT_TOKEN?.trim();
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw new Error('凭证文件须为 0600');
    return readFileSync(fd, 'utf8').trim();
  } finally {
    closeSync(fd);
  }
}

function failureCode(result) {
  const errorCode = result.errorCode ?? result.code ?? result.status;
  const errorMessage = result.stoppedReason ?? result.reason ?? result.errorMessage ?? result.message;
  const guard = detectXhsFailClosed({
    ok: false, errorCode, errorMessage, stdout: result.stdout, stderr: result.stderr,
  });
  if (result.failClosed || guard.failClosed) {
    return classifyFailClosedWireCode([errorCode, errorMessage, guard.reason].join(' '));
  }
}

function normalizeLead(lead, capturedAt, rotationBucket, queries) {
  const noteId = String(lead.noteId ?? '').trim();
  if (!/^[\w-]+$/.test(noteId)) throw new Error('笔记标识无效');
  const isAiNativeOrStartup = lead.isAiNativeOrStartup === true;
  const b2b = lead.leadType === 'company_b2b';
  const leadTrack = b2b ? 'b2b_opportunity' : isAiNativeOrStartup ? 'ai_startup_hiring' : 'general_ai_lead';
  const highIntent = b2b || ['xhs_ai_hiring', 'warm_pricing_or_b2b', 'warm_resume_or_email', 'warm_engaged']
    .includes(lead.intentSignal);
  const contactEmail = normalizeSingleEmail(lead.contactEmail) || '';
  const hasContactEmail = Boolean(contactEmail);
  const emailFromVisionImage = hasContactEmail && lead.emailFromVisionImage === true;
  const queryTerm = queries.includes(lead.query) ? lead.query : '';
  const sourceChannel = 'xiaohongshu';
  const followUpChannel = hasContactEmail ? 'email' : 'xhs_manual_dm';
  // 摘要与证据仅取受控字段，不回传原帖、模型自由文本、签名链接或评论。
  return {
    leadKey: digest(`xiaohongshu:${noteId}`).toString('hex'), noteId, sourceChannel, capturedAt,
    publishedAt: lead.sourceTimestamp ?? null, queryTerm, rotationBucket,
    companyName: lead.companyName ?? '', companyCategory: lead.companyCategory ?? 'unknown',
    companyStage: lead.companyStage ?? 'unknown', isAiNativeOrStartup, isInternOrCampusOnly: false,
    roleTitle: lead.positionTitle ?? '', location: lead.location ?? '', leadTrack,
    intentSignal: lead.intentSignal ?? '', contactEmail, emailFromVisionImage,
    contactWechat: lead.contactWechat ?? '', hasContactEmail,
    needsManualDmFollowUp: !hasContactEmail && isAiNativeOrStartup && highIntent,
    sourceUrl: `https://www.xiaohongshu.com/explore/${noteId}`, authorName: lead.author ?? '',
    summary: `${b2b ? '企业合作' : isAiNativeOrStartup ? 'AI 初创招聘' : 'AI 线索'} · ${hasContactEmail ? '有邮箱' : '需人工联系'}`,
    evidenceNote: JSON.stringify({ sourceChannel, queryTerm, rotationBucket, capturedAt, emailFromVisionImage }),
    followUpChannel,
  };
}

function bounded(params, name, max, fallback = max) {
  const value = Number(params.get(name) ?? fallback);
  return Number.isInteger(value) ? Math.max(1, Math.min(max, value)) : fallback;
}

export function createXhsSourceAgentServer({
  host = '127.0.0.1', port = 4792, hardDeadlineMs = MAX_MS,
  tokenFile = process.env.MDN_XHS_SOURCE_AGENT_TOKEN_FILE,
  authToken = loadToken(tokenFile), collector = collectXhsLeads,
} = {}) {
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('loopback only');
  if (host === 'localhost') host = '127.0.0.1';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
  if (!Number.isInteger(hardDeadlineMs) || hardDeadlineMs < 1) throw new Error('截止时间无效');
  hardDeadlineMs = Math.min(MAX_MS, hardDeadlineMs);
  if (typeof authToken !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(authToken)) throw new Error('凭证缺失或无效');
  const expected = digest(authToken);
  const started = Date.now();
  let inFlight = false;
  let lastRun = null;

  const server = createServer(async (req, res) => {
    function send(status, body) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    }
    if (req.method !== 'GET') return send(405, { error: 'method_not_allowed' });
    const [path, query] = req.url.split('?');
    if (path === '/health') return send(200, {
      status: 'ok', service: 'mdn-xhs-source-agent', loopbackOnly: true, host, port: server.address().port,
      bossPaused: true, readOnly: true, uptimeSec: Math.floor((Date.now() - started) / 1000), inFlight, lastRun,
    });
    if (path !== '/v1/xhs/leads') return send(404, { error: 'not_found' });
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization)?.[1];
    if (!token || req.headersDistinct.authorization.length !== 1 || !timingSafeEqual(digest(token), expected)) {
      return send(401, { error: 'unauthorized' });
    }
    if (inFlight) return send(409, { error: 'scrape_in_progress' });

    const params = new URLSearchParams(query);
    const now = new Date();
    const date = params.get('date') ?? xhsShanghaiDate(now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) return send(400, { error: 'invalid_date' });
    const queries = resolveXhsSourceAgentQueries({ dateInput: date });
    const rotationBucket = Number(date.slice(-2)) % 2 ? 'odd' : 'even';
    const queriedAt = now.toISOString();
    const controller = new AbortController();
    const { signal } = controller;
    const deadlineAtMs = now.getTime() + hardDeadlineMs;
    const timer = setTimeout(() => controller.abort(), hardDeadlineMs);
    const run = { at: queriedAt, rotationBucket, queryCount: 0, totalRows: 0, failClosedCode: null };
    inFlight = true;
    try {
      // 超时立即响应。即使采集器迟迟不退出，也保留互斥锁直至它真正结束。
      const work = Promise.resolve().then(() => collector({
        queries, signal, deadlineAtMs, requireComplete: true,
        referenceDate: params.has('date') ? new Date(date + 'T23:59:59+08:00') : now,
        windowDays: bounded(params, 'windowDays', 30, 14),
        maxNotesPerQuery: bounded(params, 'maxNotesPerQuery', 6), skipVision: params.get('skipVision') === '1',
      })).finally(() => { inFlight = false; });
      const result = await Promise.race([work, once(signal, 'abort').then(() => signal.throwIfAborted())]);
      const count = result.counts?.queriesExecuted ?? queries.length;
      if (!Number.isInteger(count) || count < 0 || count > queries.length) throw result;
      run.queryCount = count;
      if (failureCode(result) || result.complete === false || run.queryCount !== queries.length) throw result;
      const capturedAt = new Date().toISOString();
      const items = result.leads.filter(lead =>
        (!lead.sourceChannel || lead.sourceChannel === 'xiaohongshu') && !lead.isInternOrCampusOnly &&
        !['big_tech', 'research_lab', 'traditional_enterprise'].includes(lead.companyCategory)
      ).map(lead => normalizeLead(lead, capturedAt, rotationBucket, queries));
      if (Date.now() >= deadlineAtMs) throw new Error('采集超时');
      lastRun = { ...run, status: 'ok', totalRows: items.length };
      send(200, {
        complete: true, totalRows: items.length, sourceChannel: 'xiaohongshu', bossPaused: true,
        rotationBucket, rotationDateShanghai: date, queriesExecuted: queries, capturedAt, items,
      });
    } catch (err) {
      const code = failureCode(typeof err === 'string' ? { message: err } : err ?? {});
      if (code) {
        lastRun = { ...run, status: 'fail_closed', failClosedCode: code };
        res.setHeader('X-Foundry-Fail-Closed', 'true');
        return send(423, { failClosed: true, code, message: messages[code], rotationBucket, queriedAt });
      }
      if (signal.aborted || Date.now() >= deadlineAtMs || err?.name === 'TimeoutError') {
        controller.abort();
        lastRun = { ...run, status: 'timeout' };
        return send(504, { complete: false, error: 'source_agent_deadline_exceeded', message: '采集超时' });
      }
      lastRun = { ...run, status: 'error' };
      send(502, { complete: false, error: 'collection_failed' });
    } finally {
      clearTimeout(timer);
    }
  });
  return {
    host, requestedPort: port,
    async listen() {
      server.listen(port, host);
      await once(server, 'listening');
      const bound = server.address().port;
      return { host, port: bound, baseUrl: `http://${host === '::1' ? '[::1]' : host}:${bound}` };
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { values } = parseArgs({ options: {
      host: { type: 'string' }, port: { type: 'string' }, 'token-file': { type: 'string' },
    } });
    await createXhsSourceAgentServer({
      host: values.host, port: Number(values.port ?? 4792), tokenFile: values['token-file'],
    }).listen();
  } catch {
    console.error('小红书只读代理启动失败，请检查回环地址、端口和凭证配置');
    process.exitCode = 1;
  }
}
