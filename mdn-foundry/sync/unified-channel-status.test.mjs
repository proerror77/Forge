import test from 'node:test';
import assert from 'node:assert/strict';
import { VALID_CHANNELS, buildUnifiedChannelStatus } from './collect-comm-intake.mjs';

test('buildUnifiedChannelStatus marks unselected channels as skipped (never ok)', () => {
  // Exact production channel-extract invocation: --channels feishu_im,feishu_mail,gmail (omits wechat)
  const status = buildUnifiedChannelStatus(['feishu_im', 'feishu_mail', 'gmail'], {});
  assert.deepEqual(status, {
    wechat: 'skipped',
    feishu_im: 'ok',
    feishu_mail: 'ok',
    gmail: 'ok',
  });
});

test('buildUnifiedChannelStatus marks failed selected channels as error and unselected as skipped', () => {
  const status = buildUnifiedChannelStatus(['wechat', 'gmail'], { wechat: 'wx daemon offline' });
  assert.deepEqual(status, {
    wechat: 'error',
    feishu_im: 'skipped',
    feishu_mail: 'skipped',
    gmail: 'ok',
  });
});

test('buildUnifiedChannelStatus marks all valid channels ok when all selected and healthy', () => {
  const status = buildUnifiedChannelStatus(VALID_CHANNELS, {});
  assert.deepEqual(status, {
    wechat: 'ok',
    feishu_im: 'ok',
    feishu_mail: 'ok',
    gmail: 'ok',
  });
});

test('buildUnifiedChannelStatus marks all channels skipped when selection is empty', () => {
  const status = buildUnifiedChannelStatus([], {});
  assert.deepEqual(status, {
    wechat: 'skipped',
    feishu_im: 'skipped',
    feishu_mail: 'skipped',
    gmail: 'skipped',
  });
});
