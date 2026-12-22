import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { chromium } from 'playwright-core';
import { createHost, focusVideo } from '../host.mjs';
import { watchErrorReply } from '../watch.mjs';

test('a missing voice credential stops confirmation before touching the player or call', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const missing = Object.assign(new Error('sensitive backend details'), { name: 'ParameterNotFound' });
  const send = t.mock.method(SSMClient.prototype, 'send', async () => { throw missing; });
  const bringToFront = t.mock.fn();
  const desktop = { url: () => 'https://discord.com/channels/1/2', bringToFront };
  const host = createHost({ bringToFront }, () => desktop, { application: '123' });

  await assert.rejects(host.start({}, {}), error => {
    assert.equal(error, missing);
    assert.equal(error.streamStage, 'voice credential lookup');
    const reply = watchErrorReply({ custom_id: 'watch:confirm:1' }, error);
    assert.match(reply.content, /streaming credential is missing/);
    return true;
  });
  assert.deepEqual(send.mock.calls[0].arguments[0].input, {
    Name: '/discord-watchbot/123/bot-token', WithDecryption: true,
  });
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [['Stream setup stopped at voice credential lookup.']]);
  assert.equal(bringToFront.mock.callCount(), 0);
  assert.equal(await host.isPlaying(), false);
});

test('host tags failures with the current setup step and keeps private details out of the reply', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const failure = new Error('https://private.example/123456789');
  const host = createHost({}, () => { throw failure; }, {});
  await assert.rejects(host.start({}, {}), error => {
    assert.equal(error, failure);
    assert.equal(error.streamStage, 'Discord sign-in');
    const reply = watchErrorReply({ custom_id: 'watch:confirm:1' }, error);
    assert.match(reply.content, /Discord desktop sign-in/);
    assert.doesNotMatch(reply.content, /private|123456789/);
    return true;
  });
  assert.deepEqual(warn.mock.calls[0].arguments, ['Stream setup stopped at Discord sign-in.']);
});

describe('Player window on the 1080p host', { skip: !process.env.CHROME_PATH }, () => {
  let browser;
  before(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  });
  after(async () => browser?.close());

  // Headless Chrome on macOS denies native fullscreen. Model the fullscreen
  // elements only, leaving viewport sizes and pixel ratios to the browser.
  async function setUpVideo(page, embedded = false) {
    await page.setContent(embedded
      ? '<iframe allowfullscreen srcdoc="<video muted></video>"></iframe>'
      : '<video muted></video>');
    const video = (embedded ? page.frameLocator('iframe') : page).locator('video');
    await video.evaluate(v => {
      v.requestFullscreen = async () => {
        Object.defineProperty(document, 'fullscreenElement', { value: v });
        if (window.frameElement) {
          Object.defineProperty(parent.document, 'fullscreenElement', { value: window.frameElement });
        }
      };
    });
    return video;
  }

  for (const [width, height, scale, embedded] of [
    [2133, 1200, 0.9, false], // Saved MovieBoxPro zoom on EC2
    [1920, 1080, 1, true],
    [1536, 864, 1.25, false],
  ]) {
    test(`accepts a fullscreen ${embedded ? 'embedded' : 'direct'} player at ${scale * 100}% zoom`, async t => {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
      t.after(() => page.close());
      const video = await setUpVideo(page, embedded);
      const title = await focusVideo(page, video);
      assert.match(title, /^Watchbot-/);
      assert.equal(await page.title(), title);
      assert.equal(await video.evaluate(v => document.fullscreenElement === v && v.paused), true);
    });
  }

  test('rejects a smaller fullscreen window even when a video is present', async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    t.after(() => page.close());
    const video = await setUpVideo(page);
    await assert.rejects(focusVideo(page, video), { name: 'TimeoutError' });
  });
});
