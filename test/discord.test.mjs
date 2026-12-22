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

  const iconControls = `
    <button id="camera" onclick="window.unsafe=true"><svg width="20" height="20"></svg></button>
    <button id="share" onclick="picker.showModal()"><svg width="20" height="20"></svg></button>
    <div role="tooltip" id="stale" hidden>Share Your Screen</div>
    <div role="tooltip" id="tip" hidden></div>
    <script>
      window.hovered = [];
      for (const button of [camera, share]) {
        button.onmouseenter = () => {
          window.hovered.push(button.id);
          // A previous control's matching tooltip can outlive the hover.
          stale.hidden = button !== camera;
          tip.textContent = button === camera ? 'Turn On Camera' : 'Share Your Screen';
          tip.hidden = false;
          button.setAttribute('aria-describedby', tip.id);
        };
        button.onmouseleave = () => {
          tip.hidden = stale.hidden = true;
          button.removeAttribute('aria-describedby');
        };
      }
    </script>`;

  async function fixture(t, shareControls = '<button onclick="picker.showModal()">Share Your Screen</button>') {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.setContent(`
      <button data-list-item-id="channels___42" onclick="call.hidden=false">Cinema</button>
      <section id="call" hidden>
        <button aria-label="Disconnect" onclick="call.hidden=true">Disconnect</button>
        ${shareControls}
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
      </section>`);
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

  test('only clicks an unlabeled share icon when its own tooltip identifies it', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    await controls.share('Watchbot-test');
    assert.deepEqual(await page.evaluate(() => window.hovered.slice(0, 2)), ['camera', 'share']);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  for (const locked of [true, false]) {
    const expected = locked ? '720p/30 fps' : '1080p/60 fps';
    test(`instant sharing sets ${expected} before clicking the player window`, async t => {
      const { controls, page } = await fixture(t);
      await page.evaluate(locked => {
        const picker = document.querySelector('#picker');
        picker.innerHTML = `
          <button role="tab" aria-selected="true">Applications</button>
          <button role="tab" aria-selected="false" onclick="window.unsafe=true">Entire Screen</button>
          <button id="playerWindow">Watchbot-test - Chromium</button>
          <span id="resolution">720p</span><span id="rate">30fps</span>
          <button id="sd" aria-pressed="true">SD</button>
          <button id="hd" aria-pressed="false" aria-disabled="false">HD</button>
          ${locked ? '<button onclick="window.unsafe=true">Get Nitro</button>' : ''}
          <button id="options">Options</button>
          <div role="menu" hidden>
            <button role="menuitemcheckbox" aria-checked="true" onclick="window.unsafe=true">Mute microphone</button>
            <button role="menuitemcheckbox" aria-checked="false" onclick="window.unsafe=true">Mute stream audio</button>
          </div>`;
        const menu = picker.querySelector('[role="menu"]');
        const resolution = picker.querySelector('#resolution');
        const rate = picker.querySelector('#rate');
        window.actions = [];
        picker.querySelector('#hd').onclick = () => {
          window.actions.push('HD');
          if (locked) return;
          picker.querySelector('#hd').setAttribute('aria-pressed', 'true');
          picker.querySelector('#sd').setAttribute('aria-pressed', 'false');
          resolution.textContent = '1080p';
          rate.textContent = '60fps';
        };
        picker.querySelector('#options').onclick = () => {
          window.actions.push('Options');
          menu.hidden = false;
        };
        picker.onkeydown = event => {
          if (event.key === 'Escape' && !menu.hidden) {
            event.preventDefault();
            menu.hidden = true;
            window.actions.push('Close menu');
          }
        };
        picker.querySelector('#playerWindow').onclick = () => {
          window.actions.push(`${resolution.textContent}/${rate.textContent}`);
          window.live = true;
          picker.close();
        };
      }, locked);
      await controls.join();
      assert.equal(await controls.share('Watchbot-test'), expected);
      assert.equal(await controls.live(), true);
      assert.deepEqual(await page.evaluate(() => window.actions), [
        ...(locked ? [] : ['HD']), 'Options', 'Close menu', expected.replace(' ', ''),
      ]);
      assert.equal(await page.evaluate(() => window.unsafe), undefined);
      await controls.leave();
    });
  }

  test('joining dismisses the previous call survey without rating or changing preferences', async t => {
    const { controls, page } = await fixture(t);
    await page.evaluate(() => {
      const survey = document.createElement('dialog');
      survey.innerHTML = `
        <h2>How did your call go?</h2>
        <form method="dialog">
          <div class="emojiContainer_abc"><button>Good</button><button>Bad</button></div>
          <label><input type="checkbox">Don't show again</label>
        </form>`;
      window.actions = [];
      survey.oncancel = () => window.actions.push('dismiss');
      survey.onsubmit = () => window.actions.push('submit');
      survey.onchange = () => window.actions.push('preference');
      document.querySelector('[data-list-item-id="channels___42"]')
        .addEventListener('click', () => window.actions.push('join'));
      document.body.append(survey);
      survey.showModal();
    });
    await controls.join();
    assert.deepEqual(await page.evaluate(() => window.actions), ['dismiss', 'join']);
    await controls.leave();
  });

  test('disconnect closes Options and the picker even if stream setup stops early', async t => {
    const { controls, page } = await fixture(t);
    await controls.join();
    await page.evaluate(() => {
      const dialog = document.querySelector('#picker');
      dialog.innerHTML = '<div role="menu">Options</div>';
      dialog.onkeydown = event => {
        const menu = dialog.querySelector('[role=menu]');
        if (event.key === 'Escape' && menu) {
          event.preventDefault();
          menu.remove();
        }
      };
      dialog.showModal();
    });
    await controls.leave();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 0);
  });

  test('never falls back to the full desktop when the named window disappears', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    page.setDefaultTimeout(500);
    await assert.rejects(controls.share('Watchbot-missing'), { shareStage: 'window' });
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    await controls.leave();
    assert.equal(await controls.live(), false);
  });
});
