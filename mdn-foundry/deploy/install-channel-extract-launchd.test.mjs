import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHANNEL_EXTRACT_LABEL,
  DEFAULT_CHANNEL_EXTRACT_CHANNELS,
  installChannelExtractLaunchd,
  parseChannelList,
  parseCliArgs,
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

test('installChannelExtractLaunchd --apply --skip-bootstrap preserves existing Feishu env vars and restores wechat channel', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-channel-extract-apply-'));
  try {
    const fakeHome = join(tmp, 'home');
    const mdnHome = join(fakeHome, '.mdn-company');
    const plistPath = join(tmp, 'existing.plist');

    // Seed pre-existing plist missing wechat (matching Dec 04 production regression)
    writeFileSync(
      plistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>EnvironmentVariables</key>
  <dict>
    <key>FORGE_SALES_DIR</key>
    <string>/Users/tester/Documents/Forge/sales</string>
    <key>MDN_FEISHU_HERMES_DM_CHAT_ID</key>
    <string>oc_synthetic_hermes_dm</string>
    <key>MDN_OWN_FEISHU_CALENDAR_ID</key>
    <string>feishu.cn_synthetic_cal@group.calendar.feishu.cn</string>
    <key>MDN_SELF_FEISHU_USER_ID</key>
    <string>ou_synthetic_self_user</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${mdnHome}/runtime/run-channel-extract.sh</string>
    <string>--channels</string>
    <string>feishu_im,feishu_mail,gmail</string>
  </array>
</dict>
</plist>
`,
      'utf8',
    );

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
    assert.equal(existsSync(join(mdnHome, 'runtime', 'sync', 'collect-comm-intake.mjs')), true);
    assert.equal(existsSync(join(mdnHome, 'runtime', 'sync', 'wechat-fts-fallback.mjs')), true);

    const writtenXml = readFileSync(plistPath, 'utf8');
    assert.match(writtenXml, /<string>--channels<\/string>\s*<string>wechat,feishu_im,feishu_mail,gmail<\/string>/);
    assert.match(writtenXml, /<key>MDN_FEISHU_HERMES_DM_CHAT_ID<\/key>\s*<string>oc_synthetic_hermes_dm<\/string>/);
    assert.match(
      writtenXml,
      /<key>MDN_OWN_FEISHU_CALENDAR_ID<\/key>\s*<string>feishu\.cn_synthetic_cal@group\.calendar\.feishu\.cn<\/string>/,
    );
    assert.match(writtenXml, /<key>MDN_SELF_FEISHU_USER_ID<\/key>\s*<string>ou_synthetic_self_user<\/string>/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
