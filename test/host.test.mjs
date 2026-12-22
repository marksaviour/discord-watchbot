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

  test('controls preserve pause, position and speed while enforcing live session limits', async t => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const desktop = await browser.newPage();
    t.after(() => Promise.all([page.close(), desktop.close()]));
    const url = 'https://www.movieboxpro.app/movie/42';
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
      <button class="start_app">Play</button>
      <video></video>
      <script>
        const video = document.querySelector('video');
        Object.defineProperties(video, {
          duration: { value: 60 },
          buffered: { value: { length: 1, start: () => 0, end: () => 60 } },
          currentTime: { value: 0, writable: true },
          paused: { value: true, writable: true },
          readyState: { value: 4 }
        });
        video.play = async () => { video.paused = false; };
        video.pause = () => { video.paused = true; };
        video.requestVideoFrameCallback = done => done();
        video.requestFullscreen = async () => Object.defineProperty(document, 'fullscreenElement', { value: video });
      </script>` }));
    await desktop.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
      <button data-list-item-id="channels___42" onclick="call.hidden=false">Voice</button>
      <section id="call" hidden>
        <button onclick="call.hidden=true">Disconnect</button>
        <button onclick="picker.showModal()">Share Your Screen</button>
        <dialog id="picker">
          <button id="playerWindow"></button>
          <button>1080p</button><button>60</button>
          <button onclick="window.live=true; picker.close()">Go Live</button>
        </dialog>
      </section>` }));
    await desktop.goto('https://discord.com/channels/1/42');
    t.mock.method(SSMClient.prototype, 'send', async () => ({ Parameter: { Value: 'fixture' } }));
    t.mock.method(globalThis, 'fetch', async () => {
      const state = await desktop.evaluate(title => {
        document.querySelector('#playerWindow').textContent = title;
        return document.querySelector('#call').hidden ? null : { channel_id: '42', self_stream: !!window.live };
      }, await page.title());
      return Response.json(state);
    });
    const host = createHost(page, () => desktop, { guild: '1', channel: '42' });
    await assert.rejects(host.control('play'), /No active stream/);
    await host.start({ url, kind: 'movie' });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    assert.deepEqual(await host.control('pause'), { paused: true, rate: 1, time: 0 });
    t.mock.timers.tick(100_000);
    assert.equal(await host.isPlaying(), true);
    assert.deepEqual(await host.control('double'), { paused: true, rate: 2, time: 0 });
    await page.locator('video').evaluate(video => { video.currentTime = 7; });
    assert.deepEqual(await host.control('back'), { paused: true, rate: 2, time: 0 });
    assert.deepEqual(await host.control('skip'), { paused: true, rate: 2, time: 15 });
    assert.deepEqual(await host.control('play'), { paused: false, rate: 2, time: 15 });
    await host.control('skip');
    // Rewinding during a stall gives the new position time to buffer.
    t.mock.timers.tick(89_000);
    assert.deepEqual(await host.control('back'), { paused: false, rate: 2, time: 15 });
    t.mock.timers.tick(2_000);
    assert.equal(await host.isPlaying(), true);
    assert.deepEqual(await host.control('normal'), { paused: false, rate: 1, time: 15 });
    assert.deepEqual(await host.control('skip'), { paused: false, rate: 1, time: 30 });
    await host.control('pause');
    await host.control('skip');
    assert.deepEqual(await host.control('skip'), { paused: true, rate: 1, time: 59.9 });
    await desktop.evaluate(() => { window.live = false; });
    await assert.rejects(host.control('play'), /No active stream/);
    await desktop.evaluate(() => { window.live = true; });
    t.mock.timers.tick(6 * 60 * 60_000);
    assert.equal(await host.isPlaying(), false);
    await assert.rejects(host.control('play'), /No active stream/);
    await host.stop();
    await assert.rejects(host.control('play'), /No active stream/);
  });
});
