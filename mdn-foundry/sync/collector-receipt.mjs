// 仅供单域采集进程使用。绑定来自经核验的安装清单，不从 CSV、日志或任务输入推断。
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import timers from 'node:timers/promises';

const sources = {
  comm: ['comm-intake-pipeline', 'comm-intake-csv', 'comm_intake.csv'],
  comm_wechat: ['comm-intake-wechat-pipeline', 'comm-intake-wechat-csv', 'comm_intake_wechat.csv'],
  organizations: ['crm-organizations-pipeline', 'crm-org-csv', 'crm_organizations.csv'],
  persons: ['crm-persons-pipeline', 'crm-person-csv', 'crm_persons.csv'],
  tasks: ['feishu-bound-task-completion-pipeline', 'feishu-bound-task-signals-csv', 'feishu_task_completion_signals.csv'],
  minutes: ['meeting-minutes-pipeline', 'meeting-minutes-csv', 'meeting_minutes.csv'],
  schedules: ['schedule-events-pipeline', 'schedule-events-csv', 'schedule_events.csv'],
  assets: ['sales-assets-pipeline', 'sales-assets-csv', 'sales_assets.csv'],
  crawl: ['pipe-mdn-site-crawl', 'mdn-site-crawl-csv', 'mdn_site_crawl.csv'],
  funnel: ['pipe-mdn-crm-funnel-link', 'mdn-crm-funnel-link-csv', 'mdn_crm_funnel_link.csv'],
  billing: ['personal-subs-billing-evidence-pipeline', 'personal-subs-billing-evidence-csv', 'subs_billing_evidence.csv'],
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
export const VERIFIED_PRIOR_BILLING_SYMBOL = Symbol.for('mdn.collectorReceipt.verifiedPriorBilling');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (ok, message) => { if (!ok) throw new Error(message); };

// 与 formatCsv 对齐，双引号内的换行不是行边界，成对的双引号不改变引用状态。
export function rowCount(bytes) {
  let quoted = false, rows = -1;
  for (const byte of bytes) {
    if (byte === 34) quoted = !quoted;
    if (!quoted && byte === 10) rows++;
  }
  return !quoted && bytes.at(-1) === 10 ? rows : -1;
}

function checked(path, directory = false, secret = false) {
  const st = lstatSync(path);
  check(realpathSync(path) === path && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1) &&
    st.uid === process.getuid() && !(st.mode & (secret ? 0o077 : 0o022)), '无法核实采集目录或文件');
  return path;
}

// 固定字段集只含字符串、布尔值、非负安全整数和数组。按 UTF-16 排序，与 Foundry JCS 一致。
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  return value;
}

// 除内容外还核对文件身份，避免同内容被另一轮替换后误判前像未变。
export function crawlInputState(path) {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!st) return null;
  return { identity: [st.dev, st.ino, st.mtimeNs, st.ctimeNs].join('/'), sha256: hash(readFileSync(checked(path))) };
}

function unchanged(path, prior) {
  const current = crawlInputState(path);
  return current?.identity === prior?.identity && current?.sha256 === prior?.sha256;
}

export async function collectVerifiedInput(home, source, collect, { publish = false, stagedCrawl } = {}) {
  check(Object.hasOwn(sources, source), '未知采集类型');
  const [pipeline, connection, file] = sources[source];
  const ontology = source === 'billing' ? 'PersonalLife' : 'MDNCompany';
  const dir = resolve(home, 'pipeline-receipts');
  checked(dir, true);
  const signer = checked(join(dir, 'signer'), true, true);
  const output = checked(join(dir, 'verified'), true, true);
  const manifest = checked(join(signer, 'bindings.json'), false, true);
  const raw = readFileSync(manifest, 'utf8');
  const { owner, actor, release, bindings, ontology: domain } = JSON.parse(raw);
  check(domain === ontology && [owner, actor].every(v => typeof v === 'string' && v.trim()) &&
    digest.test(release) && Array.isArray(bindings), '采集域或发布不符');
  const matches = bindings.filter(b => b.pipeline === pipeline);
  check(matches.length === 1, '采集绑定缺失或重复');
  const { pipelineId, scheduleId, connectionId, definitionDigest, inputPath, connection: name } = matches[0];
  check(name === connection && [pipelineId, scheduleId, connectionId].every(v => uuid.test(v)) &&
    digest.test(definitionDigest) && inputPath === resolve(home, 'pipeline-inputs', file) &&
    bindings.filter(b => b.scheduleId === scheduleId || b.pipelineId === pipelineId ||
      b.connectionId === connectionId || b.inputPath === inputPath).length === 1, '采集输入绑定不符');
  const collectedAt = new Date().toISOString(); // 最保守地使用真实读取开始时间
  const path = join(output, scheduleId + '.json');
  const scope = { version: 1, owner, ontology, release, pipelineId, definitionDigest, scheduleId, actor };
  if (stagedCrawl) {
    check(source === 'crawl' && publish && stagedCrawl.inputPath === inputPath &&
      dirname(checked(dirname(stagedCrawl.path), true, true)) === checked(dirname(inputPath), true) &&
      digest.test(stagedCrawl.sha256), '巡检暂存路径或绑定不符');
  }
  const priorReceipt = stagedCrawl && crawlInputState(path);
  let priorBilling = null;
  let priorBillingInput = null;
  if (source === 'billing' && existsSync(path)) {
    // 不能拿文件时间、健康检查或人工输入的时间当作连续采集锚点。
    // 这里独立验签前一份回执的真实性、绑定与完成态；新快照与当前磁盘 CSV 的一致性在 collect 之后由 compare() 校验，
    // 从而在 CSV 合法新增账单行时仍能推进并签发新回执。
    try {
      const { payload, signature } = JSON.parse(readFileSync(checked(path), 'utf8'));
      const [prior] = payload.inputs;
      const publicKey = createPublicKey(readFileSync(checked(join(dir, 'collector-public.pem'))));
      check(publicKey.asymmetricKeyType === 'ed25519' && Object.entries(scope).every(([k, v]) => payload[k] === v) && payload.inputs.length === 1 &&
        prior.connectionId === connectionId && prior.complete === true &&
        Number.isSafeInteger(prior.rows) && prior.rows >= 0 &&
        digest.test(prior.contentSha256) &&
        new Date(prior.collectedAt).toISOString() === prior.collectedAt && prior.collectedAt < collectedAt &&
        verify(null, Buffer.from(JSON.stringify(canonical(payload))), publicKey, Buffer.from(signature, 'base64')),
        '账单连续采集锚点无效');
      priorBilling = prior.collectedAt;
      priorBillingInput = Object.freeze({
        connectionId: prior.connectionId,
        contentSha256: prior.contentSha256,
        rows: prior.rows,
        collectedAt: prior.collectedAt,
        complete: true,
        [VERIFIED_PRIOR_BILLING_SYMBOL]: true,
      });
    } catch {
      throw new Error('账单连续采集锚点无效');
    }
  }
  const snapshot = await collect({ inputPath, release, collectedAt, priorBilling, priorBillingInput,
    ...(source === 'crawl' ? { binding: { ...scope, connectionId } } : {}) });
  check(snapshot?.complete === true && typeof snapshot.csv === 'string' && snapshot.csv.length > 0 &&
    Number.isSafeInteger(snapshot.rows) && snapshot.rows >= 0 &&
    (snapshot.rows > 0 || snapshot.confirmedEmpty === true), '缺少完整上游采集证据');
  const contentSha256 = hash(snapshot.csv);
  function compare(file = inputPath) {
    check(readFileSync(checked(manifest, false, true), 'utf8') === raw &&
      hash(readFileSync(checked(file, false, file !== inputPath))) === contentSha256, '实际文件与采集结果或绑定不一致');
  }
  if (stagedCrawl) check(snapshot.rows === stagedCrawl.rows && stagedCrawl.sha256 === contentSha256,
    '巡检重抓结果与首轮不一致');
  compare(stagedCrawl?.path);
  const payload = { ...scope,
    inputs: [{ connectionId, contentSha256, rows: snapshot.rows, collectedAt, complete: true }] };
  const summary = { source, pipeline, collectedAt, rows: snapshot.rows, contentSha256, publish };
  if (snapshot.coverage) summary.coverage = snapshot.coverage;
  if (!publish) return summary;
  const pem = readFileSync(checked(join(dir, 'collector-public.pem')));
  const key = createPrivateKey(readFileSync(checked(join(signer, 'collector.pem'), false, true)));
  check(key.asymmetricKeyType === 'ed25519', '采集密钥类型不符');
  const bytes = Buffer.from(JSON.stringify(canonical(payload)));
  const signature = sign(null, bytes, key);
  check(verify(null, bytes, pem, signature), '签名与部署公钥不符');
  const receipt = JSON.stringify({ payload, signature: signature.toString('base64') });
  const temp = path + '.' + randomUUID();
  const lock = join(signer, '.crawl-publish.lock');
  let locked = false;
  try {
    writeFileSync(temp, receipt, { flag: 'wx', mode: 0o600, flush: true });
    if (source === 'crawl') {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      locked = true;
    }
    compare(stagedCrawl?.path);
    const previous = priorReceipt && readFileSync(checked(path));
    if (stagedCrawl) {
      check(unchanged(path, priorReceipt) && unchanged(inputPath, stagedCrawl.prior),
        '巡检正式文件或回执已被其他任务修改');
    }
    // 先使已核实的签名可见，再用同一文件系统内的原子改名切换 CSV。两个操作之间不等待网络。
    renameSync(temp, path);
    if (stagedCrawl) {
      try {
        check(unchanged(inputPath, stagedCrawl.prior), '巡检正式文件已被其他任务修改');
        if (stagedCrawl.prior?.sha256 !== contentSha256) renameSync(stagedCrawl.path, inputPath);
      } catch (err) {
        // CSV 尚未切换时若发生磁盘异常，只恢复本次刚替换的回执。
        if (readFileSync(checked(path), 'utf8') === receipt) {
          if (previous) {
            writeFileSync(temp, previous, { flag: 'wx', mode: 0o600, flush: true });
            renameSync(temp, path);
          } else rmSync(path);
        }
        throw err;
      }
      summary.assertPublished = () => {
        compare();
        check(readFileSync(checked(path, false, true), 'utf8') === receipt, '巡检回执已变更');
      };
      summary.assertPublished();
    }
  } finally {
    if (locked) rmSync(lock, { force: true });
    rmSync(temp, { force: true });
  }
  return summary;
}

export async function checkPinnedRelease(gateway, release, fetcher = fetch) {
  const localCompany = gateway === 'http://127.0.0.1:4780';
  const timeoutMs = localCompany ? 35_000 : 10_000;
  const backoff = localCompany ? [400, 3_600, 8_000, 14_000] : [];
  const deadline = performance.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  let data, timedOut = false;
  try {
    // 仅重读本机公司网关的 502，所有尝试与退避共用本次核验的时限。
    for (let attempt = 0; !signal.aborted && performance.now() < deadline; attempt++) {
      const res = await fetcher(gateway + '/health?strict=1', { redirect: 'error', signal });
      if (res.ok) {
        data = await res.json();
        break;
      }
      res.body?.cancel().catch(() => {});
      if (res.status !== 502 || attempt >= backoff.length || performance.now() >= deadline) break;
      await timers.setTimeout(backoff[attempt], undefined, { signal });
    }
  } catch (err) {
    timedOut = err?.name === 'TimeoutError';
  }
  // 事件循环繁忙时超时信号可能延迟，在正文解析后再核对本次读取的时限。
  check(!timedOut && !signal.aborted && performance.now() < deadline, '采集期间发布版本读取超时');
  check(data?.status === 'ok' && typeof data.ontologyRelease === 'string' && data.ontologyRelease.trim(),
    '采集期间发布版本读取不可用');
  check(data.ontologyRelease === release, '采集期间发布版本未通过核验');
}

export async function withPinnedRelease(gateway, release, collect, fetcher = fetch) {
  await checkPinnedRelease(gateway, release, fetcher);
  const snapshot = await collect();
  await checkPinnedRelease(gateway, release, fetcher);
  return snapshot;
}
