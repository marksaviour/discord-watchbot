import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { voiceControls } from '../discord.mjs';

describe('Discord desktop controls', { skip: !process.env.CHROME_PATH }, () => {
  let browser;
  before(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  });
  after(async () => browser?.close());

  async function fixture(t) {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.setContent(`
      <button data-list-item-id="channels___42" onclick="call.hidden=false">Cinema</button>
      <div id="call" hidden>
        <button onclick="call.hidden=true">Disconnect</button>
        <button onclick="picker.showModal()">Share Your Screen</button>
        <dialog id="picker">
          <button onclick="window.unsafe=true">Entire Screen</button>
          <button onclick="settings.hidden=false">Watchbot-test - Chromium</button>
          <div id="settings" hidden>
            <button onclick="window.quality=true">1080p</button>
            <button onclick="window.rate=true">60</button>
            <label>Sound<input type="checkbox" id="sound"></label>
            <button onclick="window.live=window.quality && window.rate && sound.checked; picker.close()">Go Live</button>
          </div>
        </dialog>
      </div>`);
    const state = () => page.evaluate(() => document.getElementById('call').hidden
      ? null : { channel_id: '42', self_stream: Boolean(window.live) });
    const controls = voiceControls(page, { guild: '123', channel: '42' }, state);
    return { controls, page };
  }

  test('uses the named window and checks voice state before reporting success', async t => {
    const { controls, page } = await fixture(t);
    await controls.join();
    assert.equal(await controls.live(), false);
    await controls.share('Watchbot-test');
    assert.equal(await controls.live(), true);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    await controls.leave();
    assert.equal(await controls.live(), false);
  });

  test('never falls back to the full desktop when the named window disappears', async t => {
    const { controls, page } = await fixture(t);
    await controls.join();
    page.setDefaultTimeout(500);
    await assert.rejects(controls.share('Watchbot-missing'), /Timeout/);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    await controls.leave();
    assert.equal(await controls.live(), false);
  });
});
