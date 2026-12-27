import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CHANNEL_EXTRACT_LABEL,
  DEFAULT_CHANNEL_EXTRACT_CHANNELS,
  installChannelExtractLaunchd,
  parseChannelList,
  parseCliArgs,
  readExistingPlistEnv,
  renderChannelExtractPlist,
} from './install-channel-extract-launchd.mjs';

test('renderChannelExtractPlist restores wechat alongside feishu_im, feishu_mail, gmail by default', () => {
  const xml = renderChannelExtractPlist({
    home: '/Users/tester',
    mdnCompanyHome: '/Users/tester/.mdn-company',
    forgeSalesDir: '/Users/tester/Documents/Forge/sales',
    gatewayUrl: 'http://127.0.0.1:4780',
  });

  assert.match(xml, new RegExp(`<string>${CHANNEL_EXTRACT_LABEL}</string>`));
  assert.match(xml, /<string>\/Users\/tester\/\.mdn-company\/runtime\/run-channel-extract\.sh<\/string>/);
  assert.match(xml, /<string>--channels<\/string>\s*<string>wechat,feishu_im,feishu_mail,gmail<\/string>/);
  assert.match(xml, /<key>StartInterval<\/key>\s*<integer>600<\/integer>/);
  assert.match(xml, /<key>MDN_GATEWAY_URL<\/key>\s*<string>http:\/\/127\.0\.0\.1:4780<\/string>/);
  assert.doesNotMatch(xml, /__[A-Z0-9_]+__/);
  assert.deepEqual([...DEFAULT_CHANNEL_EXTRACT_CHANNELS], ['wechat', 'feishu_im', 'feishu_mail', 'gmail']);
});

test('parseChannelList and parseCliArgs validate --channels and reject unknown/empty channels', () => {
  assert.deepEqual(parseChannelList('wechat,feishu_im,feishu_mail,gmail'), [
    'wechat',
    'feishu_im',
    'feishu_mail',
    'gmail',
  ]);
  assert.deepEqual(parseChannelList('wechat, wechat, gmail'), ['wechat', 'gmail']);
  assert.throws(() => parseChannelList(''), /at least one valid channel/i);
  assert.throws(() => parseChannelList('wechat,slack'), /Unknown channel 'slack'/);

  const defaults = parseCliArgs([]);
  assert.equal(defaults.apply, false);
  assert.deepEqual(defaults.channels, ['wechat', 'feishu_im', 'feishu_mail', 'gmail']);

  const custom = parseCliArgs(['--apply', '--skip-bootstrap', '--channels', 'wechat,gmail', '--interval', '900']);
  assert.equal(custom.apply, true);
  assert.equal(custom.skipBootstrap, true);
  assert.deepEqual(custom.channels, ['wechat', 'gmail']);
  assert.equal(custom.startIntervalSec, 900);
});

test('installChannelExtractLaunchd refuses ephemeral worktree paths and defaults to zero-write dry-run', () => {
  assert.throws(
    () =>
      installChannelExtractLaunchd({
        apply: false,
        home: '/Users/tester',
        mdnCompanyHome: '/Users/tester/orca/workspaces/Forge/wave2-wechat-recovery/.mdn-company',
        preserveExistingEnv: false,
      }),
    /ephemeral worktree path/i,
  );

  const tmp = mkdtempSync(join(tmpdir(), 'mdn-channel-extract-dry-'));
  try {
    const fakeHome = join(tmp, 'home');
    const mdnHome = join(fakeHome, '.mdn-company');
    const plistPath = join(fakeHome, 'Library', 'LaunchAgents', `${CHANNEL_EXTRACT_LABEL}.plist`);

    const dry = installChannelExtractLaunchd({
      apply: false,
      home: fakeHome,
      mdnCompanyHome: mdnHome,
      forgeSalesDir: join(fakeHome, 'Documents', 'Forge', 'sales'),
      plistPath,
      preserveExistingEnv: false,
    });
    assert.equal(dry.mode, 'dry-run');
    assert.deepEqual(dry.channels, ['wechat', 'feishu_im', 'feishu_mail', 'gmail']);
    assert.equal(existsSync(plistPath), false, 'dry-run must not write plist');
    assert.equal(existsSync(dry.runnerDst), false, 'dry-run must not copy runner');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('installChannelExtractLaunchd --apply --skip-bootstrap creates 0700 backup dir + 0600 backup, writes 0600 validated plist, preserves extra env & XML chars, and handles binary plists', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-channel-extract-apply-'));
  try {
    const fakeHome = join(tmp, 'home');
    const mdnHome = join(fakeHome, '.mdn-company');
    const plistPath = join(tmp, 'existing.plist');

    // Seed pre-existing plist missing wechat (matching Dec 04 production regression)
    // plus non-whitelisted extra env vars containing XML special characters
    const priorPlistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>EnvironmentVariables</key>
  <dict>
    <key>CUSTOM_Z_NOTE</key>
    <string>alpha &amp; beta &lt;tag&gt; &quot;q&quot; &apos;s&apos;</string>
    <key>CUSTOM_A_FLAG</key>
    <string>enabled</string>
    <key>FORGE_SALES_DIR</key>
    <string>/Users/tester/Documents/Forge/sales</string>
    <key>MDN_FEISHU_HERMES_DM_CHAT_ID</key>
    <string>oc_synthetic_hermes_dm</string>
    <key>MDN_OWN_FEISHU_CALENDAR_ID</key>
    <string>feishu.cn_synthetic_cal@group.calendar.feishu.cn</string>
    <key>MDN_SELF_FEISHU_USER_ID</key>
    <string>ou_synthetic_self_user</string>
  </dict>
  <key>Label</key>
  <string>${CHANNEL_EXTRACT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${mdnHome}/runtime/run-channel-extract.sh</string>
    <string>--channels</string>
    <string>feishu_im,feishu_mail,gmail</string>
  </array>
</dict>
</plist>
`;
    writeFileSync(plistPath, priorPlistXml, 'utf8');

    const applied = installChannelExtractLaunchd({
      apply: true,
      skipBootstrap: true,
      home: fakeHome,
      mdnCompanyHome: mdnHome,
      plistPath,
      feishuHermesDmChatId: '',
      ownFeishuCalendarId: '',
      selfFeishuUserId: '',
      forgeSalesDir: '',
    });

    assert.equal(applied.mode, 'applied');
    assert.equal(applied.bootstrapped, false);
    assert.deepEqual(applied.channels, ['wechat', 'feishu_im', 'feishu_mail', 'gmail']);
    assert.equal(existsSync(applied.runnerDst), true);
    const runtime = join(mdnHome, 'runtime', 'sync');
    assert.equal(typeof (await import(join(runtime, 'collect-comm-intake.mjs'))).collectAndIngest, 'function');
    assert.equal(typeof (await import(join(runtime, 'extract-pipeline-inputs.mjs'))).extractPipelineInputs, 'function');
    assert.equal(existsSync(join(mdnHome, 'runtime', 'sync', 'crm-approval-watch.mjs')), true);
    assert.equal(statSync(join(mdnHome, 'runtime', 'sync', 'crm-approval-watch.mjs')).mode & 0o777, 0o700);
    assert.equal(existsSync(join(mdnHome, 'runtime', 'sync', 'wechat-fts-fallback.mjs')), true);
    assert.equal(existsSync(join(mdnHome, 'runtime', 'sync', 'wechat-backfill.mjs')), true);

    // P1-4: Verify backup dir is 0o700, backup file is 0o600 and matches prior plist verbatim
    assert.ok(applied.backupPath, 'Expected backupPath to be returned when overwriting existing plist');
    assert.equal(existsSync(applied.backupPath), true);
    assert.equal(statSync(dirname(applied.backupPath)).mode & 0o777, 0o700);
    assert.equal(statSync(applied.backupPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(applied.backupPath, 'utf8'), priorPlistXml);

    // P1-4: Verify rendered plist has mode 0o600 (not 0o644)
    assert.equal(statSync(plistPath).mode & 0o777, 0o600);

    const writtenXml = readFileSync(plistPath, 'utf8');
    assert.match(writtenXml, /<string>--channels<\/string>\s*<string>wechat,feishu_im,feishu_mail,gmail<\/string>/);
    assert.match(writtenXml, /<key>MDN_FEISHU_HERMES_DM_CHAT_ID<\/key>\s*<string>oc_synthetic_hermes_dm<\/string>/);
    assert.match(
      writtenXml,
      /<key>MDN_OWN_FEISHU_CALENDAR_ID<\/key>\s*<string>feishu\.cn_synthetic_cal@group\.calendar\.feishu\.cn<\/string>/,
    );
    assert.match(writtenXml, /<key>MDN_SELF_FEISHU_USER_ID<\/key>\s*<string>ou_synthetic_self_user<\/string>/);

    // Verify deterministic sorted order of extra env keys and XML special-character round-trip
    assert.ok(
      writtenXml.indexOf('<key>CUSTOM_A_FLAG</key>') < writtenXml.indexOf('<key>CUSTOM_Z_NOTE</key>'),
      'Extra env keys MUST be deterministically sorted',
    );
    const roundTripped = readExistingPlistEnv(plistPath);
    assert.equal(roundTripped.CUSTOM_A_FLAG, 'enabled');
    assert.equal(roundTripped.CUSTOM_Z_NOTE, `alpha & beta <tag> "q" 's'`);

    // When macOS `plutil` is available, verify plutil -lint passes AND binary plist reading works
    let hasPlutil = false;
    try {
      execFileSync('plutil', ['-lint', plistPath], { stdio: 'pipe' });
      hasPlutil = true;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (hasPlutil) {
      const binPlistPath = join(tmp, 'binary.plist');
      execFileSync('plutil', ['-convert', 'binary1', '-o', binPlistPath, plistPath], { stdio: 'pipe' });
      assert.equal(readFileSync(binPlistPath).subarray(0, 6).toString('ascii'), 'bplist');
      const fromBinary = readExistingPlistEnv(binPlistPath);
      assert.equal(fromBinary.CUSTOM_A_FLAG, 'enabled');
      assert.equal(fromBinary.CUSTOM_Z_NOTE, `alpha & beta <tag> "q" 's'`);
      assert.equal(fromBinary.MDN_SELF_FEISHU_USER_ID, 'ou_synthetic_self_user');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
