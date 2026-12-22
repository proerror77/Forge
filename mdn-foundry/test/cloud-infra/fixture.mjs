#!/usr/bin/env node
// 只响应预设的五个只读云命令，其他命令一律失败。
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const directory = process.env.HOME;
const [cli, ...args] = process.argv.slice(1);
const scenario = JSON.parse(readFileSync(join(directory, 'probe.json')));
const { provider, kind, account, location, resourceId, uid } = scenario.spec;
const vm = kind === 'vm';
const changed = scenario.drift;
let reply;
if (provider === 'aliyun') {
  assert.equal(basename(cli), 'aliyun');
  if (args[0] === 'sts') {
    assert.deepEqual(args, ['sts', 'GetCallerIdentity']);
    reply = { AccountId: account };
  } else if (vm) {
    assert.deepEqual(args, ['ecs', 'DescribeInstances', '--RegionId', location, '--InstanceIds', JSON.stringify([resourceId])]);
    reply = { TotalCount: 1, Instances: { Instance: [
      { InstanceId: changed ? 'i-replaced' : resourceId, RegionId: location, Status: 'Running' },
    ] } };
  } else {
    assert.deepEqual(args, ['cs', 'GET', '/clusters/' + resourceId, '--region', location]);
    reply = { cluster_id: changed ? 'creplaced' : resourceId, region_id: location, state: 'running' };
  }
} else {
  assert.equal(basename(cli), 'gcloud');
  const command = vm ? ['compute', 'instances'] : ['container', 'clusters'];
  assert.deepEqual(args, [...command, 'describe', resourceId, '--project=' + account,
    (vm ? '--zone=' : '--location=') + location, '--format=json', '--quiet']);
  const zone = 'https://www.googleapis.com/compute/v1/projects/' + account + '/zones/' + location;
  const selfLink = vm ? zone + '/instances/' + resourceId
    : 'https://container.googleapis.com/v1/projects/' + account + '/locations/' + location + '/clusters/' + resourceId;
  reply = { name: resourceId, id: changed ? '999999' : uid, ...(vm ? { zone } : { location }), selfLink, status: 'RUNNING' };
}
appendFileSync(join(directory, 'probes.jsonl'), JSON.stringify({ cli: basename(cli), args, changed }) + '\n');
console.log(JSON.stringify(reply));
