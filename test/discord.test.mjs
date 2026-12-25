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

  async function startupDialogs(t, unknown = false) {
    const { controls, page } = await fixture(t);
    await page.evaluate(unknown => {
      window.actions = [];
      const channel = document.querySelector('[data-list-item-id="channels___42"]');
      channel.hidden = true;
      channel.addEventListener('click', () => window.actions.push('voice'));
      const server = document.createElement('button');
      server.dataset.listItemId = 'guildsnav___123';
      server.textContent = 'Server';
      server.onclick = () => {
        window.actions.push('server');
        channel.hidden = false;
      };
      document.body.append(server);
      document.addEventListener('keydown', event => window.actions.push(event.key));
      function show(title, action, modal = false) {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        if (modal) dialog.setAttribute('aria-modal', 'true');
        dialog.style.cssText = 'position:fixed;inset:0;background:white';
        dialog.innerHTML = `<h2>${title}</h2><button aria-label="Close">×</button><button>${action}</button>`;
        dialog.querySelector('[aria-label="Close"]').onclick = () => {
          window.actions.push('close ' + title);
          dialog.remove();
        };
        dialog.lastElementChild.onclick = () => window.actions.push(action);
        document.body.append(dialog);
      }
      show('CHEERS TO YOUR CREW', 'Gift Nitro', true);
      show('NEW! Bookmarks', 'Got It');
      if (unknown) show('Unrelated notice', 'Got It');
    }, unknown);
    return { controls, page };
  }

  test('closes the Bookmarks and Nitro dialogs in order before selecting the server', async t => {
    const { controls, page } = await startupDialogs(t);
    await controls.join();
    assert.deepEqual(await page.evaluate(() => window.actions), [
      'close NEW! Bookmarks', 'close CHEERS TO YOUR CREW', 'server', 'voice',
    ]);
    assert.equal(await page.getByRole('button', { name: 'Disconnect' }).isVisible(), true);
    await controls.leave();
  });

  test('leaves an unknown dialog above startup notices untouched when it blocks the server', async t => {
    const { controls, page } = await startupDialogs(t, true);
    page.setDefaultTimeout(250);
    const warnings = [];
    t.mock.method(console, 'warn', message => warnings.push(message));
    await assert.rejects(controls.join(), { name: 'TimeoutError' });
    assert.deepEqual(warnings, ['Discord voice connection stopped at server dialog=true.']);
    assert.deepEqual(await page.evaluate(() => window.actions), []);
    assert.equal(await page.getByRole('dialog').count(), 3);
  });

  test('dismisses Push to Talk before Disconnect appears and ignores an unrelated Join Voice button', async t => {
    const { controls, page } = await fixture(t, '<button onclick="window.unsafe=true">Join Voice</button>');
    await page.evaluate(() => {
      const prompt = document.createElement('dialog');
      prompt.innerHTML = `<h2>Push to Talk Required</h2>
        <button onclick="this.closest('dialog').close(); call.hidden=false">Don't switch</button>
        <button onclick="window.unsafe=true">Switch to Push to Talk</button>`;
      document.body.append(prompt);
      document.querySelector('[data-list-item-id="channels___42"]').onclick = () => prompt.showModal();
    });
    await controls.join();
    assert.equal(await page.getByRole('button', { name: 'Disconnect' }).isVisible(), true);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    await controls.leave();
  });

  test('waits for the share control to render after voice connects', async t => {
    const { controls, page } = await fixture(t, `
      <button id="delayedShare" hidden onclick="picker.showModal()">Share Your Screen</button>
      <script>setTimeout(() => { delayedShare.hidden = false; }, 500)</script>`);
    await controls.join();
    await controls.share('Watchbot-test');
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('uses a named share control that appears after the initial wait', async t => {
    const { controls } = await fixture(t, `
      <button id="delayedShare" hidden onclick="picker.showModal()">Share Your Screen</button>
      <script>setTimeout(() => { delayedShare.hidden = false; }, 3200)</script>`);
    await controls.join();
    await controls.share('Watchbot-test');
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('logs only fixed control state when the share button is missing', async t => {
    const { controls, page } = await fixture(t, '');
    await controls.join();
    page.setDefaultTimeout(250);
    const warnings = [];
    t.mock.method(console, 'warn', message => warnings.push(message));
    await assert.rejects(controls.share('Watchbot-test'), { shareStage: 'picker' });
    assert.equal(warnings[0], 'Discord share controls wait=controls named=false panel=true unnamed=false ' +
      'tooltip=false clicked=false dialog=false anyDialog=false dialogKind=none capture=skipped.');
    await controls.leave();
  });

  test('reports a clicked share button when Discord opens no picker', async t => {
    const { controls, page } = await fixture(t, '<button>Share Your Screen</button>');
    await controls.join();
    page.setDefaultTimeout(250);
    const warnings = [];
    t.mock.method(console, 'warn', message => warnings.push(message));
    await assert.rejects(controls.share('Watchbot-test'), { shareStage: 'picker' });
    assert.equal(warnings[0], 'Discord share controls wait=dialog named=true panel=true unnamed=true ' +
      'tooltip=false clicked=true dialog=false anyDialog=false dialogKind=none capture=skipped.');
    await controls.leave();
  });

  test('dismisses a delayed call survey before hovering the share icon', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    await page.evaluate(() => {
      const survey = document.createElement('dialog');
      survey.id = 'lateSurvey';
      survey.innerHTML = '<h2>How did your call go?</h2>' +
        '<div class="emojiContainer_test"><button onclick="window.unsafe=true">Good</button></div>';
      document.body.append(survey);
      setTimeout(() => survey.showModal(), 200);
    });
    await controls.share('Watchbot-test');
    assert.equal(await page.locator('#lateSurvey').evaluate(el => el.open), false);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('dismisses the required Push to Talk prompt after joining without changing input mode', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await page.evaluate(() => {
      const prompt = document.createElement('dialog');
      prompt.id = 'pushToTalk';
      prompt.innerHTML = `<h2>Push to Talk Required</h2>
        <button onclick="window.pttChoice='dont'; pushToTalk.close()">Don't switch</button>
        <button onclick="window.pttChoice='switch'; window.unsafe=true">Switch to Push to Talk</button>`;
      document.body.append(prompt);
      document.querySelector('[data-list-item-id="channels___42"]')
        .addEventListener('click', () => prompt.showModal());
    });
    await controls.join();
    assert.equal(await page.locator('#pushToTalk').evaluate(el => el.open), false);
    assert.equal(await page.evaluate(() => window.pttChoice), 'dont');
    await controls.share('Watchbot-test');
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('dismisses a Push to Talk prompt that appears during share-icon hover', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    await page.evaluate(() => {
      const prompt = document.createElement('dialog');
      prompt.id = 'pushToTalk';
      prompt.innerHTML = `<h2>Push to Talk Required</h2>
        <button onclick="window.pttChoice='dont'; pushToTalk.close()">Don’t switch</button>
        <button onclick="window.pttChoice='switch'; window.unsafe=true">Switch to Push to Talk</button>`;
      document.body.append(prompt);
      camera.addEventListener('mouseenter', () => prompt.showModal(), { once: true });
    });
    await controls.share('Watchbot-test');
    assert.equal(await page.evaluate(() => window.pttChoice), 'dont');
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('uses an already-open Applications picker without touching the call controls', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    await page.evaluate(() => {
      picker.insertAdjacentHTML('afterbegin',
        '<button role="tab" aria-selected="true">Applications</button>');
      picker.showModal();
    });
    await controls.share('Watchbot-test');
    assert.equal(await controls.live(), true);
    assert.equal(await page.evaluate(() => window.hovered?.length ?? 0), 0);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    await controls.leave();
  });

  test('leaves an unrelated dialog alone when it blocks share controls', async t => {
    const { controls, page } = await fixture(t, iconControls);
    await controls.join();
    await page.evaluate(() => {
      const prompt = document.createElement('dialog');
      prompt.id = 'otherPrompt';
      prompt.textContent = 'Unrelated prompt';
      document.body.append(prompt);
      prompt.showModal();
    });
    page.setDefaultTimeout(250);
    const warnings = [];
    t.mock.method(console, 'warn', message => warnings.push(message));
    await assert.rejects(controls.share('Watchbot-test'), { shareStage: 'picker' });
    assert.equal(await page.locator('#otherPrompt').evaluate(el => el.open), true);
    assert.match(warnings[0], /dialogKind=other capture=skipped modal=true iconAttached=true iconVisible=true /);
    assert.match(warnings[0], /hitIcon=false hitDialog=true hoverCause=interception\.$/);
    await controls.leave();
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

  test('keeps the share icon bound when call controls reorder on hover', async t => {
    const { controls, page } = await fixture(t, `
      <button id="camera" onclick="window.unsafe=true"></button>
      <button id="share" onclick="picker.showModal()"></button>
      <div role="tooltip" id="tip" hidden></div>
      <script>
        window.hovered = [];
        camera.onmouseenter = () => {
          window.hovered.push('camera');
          camera.before(share);
          tip.textContent = 'Turn On Camera';
          tip.hidden = false;
          camera.setAttribute('aria-describedby', tip.id);
        };
        camera.onmouseleave = () => {
          tip.hidden = true;
          camera.removeAttribute('aria-describedby');
        };
        share.onmouseenter = () => {
          window.hovered.push('share');
          tip.textContent = 'Share Your Screen';
          tip.hidden = false;
          share.setAttribute('aria-describedby', tip.id);
        };
        share.onmouseleave = () => {
          tip.hidden = true;
          share.removeAttribute('aria-describedby');
        };
      </script>`);
    await controls.join();
    await controls.share('Watchbot-test');
    assert.deepEqual(await page.evaluate(() => window.hovered.slice(0, 2)), ['camera', 'share']);
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
    assert.equal(await controls.live(), true);
    await controls.leave();
  });

  test('skips an obstructed unrelated icon and shares through the reachable icon', async t => {
    const { controls, page } = await fixture(t, `
      <div style="position:relative;display:inline-block">
        <button id="camera" style="width:24px;height:24px" onclick="window.unsafe=true"></button>
        <button id="share" style="width:24px;height:24px" onclick="picker.showModal()"></button>
        <div style="position:absolute;left:0;top:0;width:24px;height:24px;z-index:2"></div>
        <div role="tooltip" id="tip" hidden></div>
      </div>
      <script>
        share.onmouseenter = () => {
          tip.textContent = 'Share Your Screen';
          tip.hidden = false;
          share.setAttribute('aria-describedby', tip.id);
        };
        share.onmouseleave = () => {
          tip.hidden = true;
          share.removeAttribute('aria-describedby');
        };
      </script>`);
    await controls.join();
    await controls.share('Watchbot-test');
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

  for (const [mode, expected] of [
    ['custom', '1080p/60 fps'], ['sticky submenu', '1080p/60 fps'],
    ['60fps disabled', '720p/30 fps'], ['no Custom', '1440p/60 fps'],
  ]) {
    test(`Smoother video picker with ${mode} shares the named window at ${expected}`, async t => {
      const { controls, page } = await fixture(t);
      await page.evaluate(mode => {
        const picker = document.querySelector('#picker');
        const submenu = (name, low, high) => `
          <button role="menuitem" aria-haspopup="menu">${name}</button>
          <div role="menu" hidden style="position:absolute; left:0; bottom:0">
            <button role="menuitemradio" aria-checked="true">${low}</button>
            <button role="menuitemradio" aria-checked="false"
              aria-disabled="${mode === '60fps disabled' && high === '60fps'}">${high}</button>
          </div>`;
        picker.innerHTML = `
          <button role="tab" aria-selected="true">Applications</button>
          <button role="tab" aria-selected="false" onclick="window.unsafe=true">Entire Screen</button>
          <button id="playerWindow">Watchbot-test - Chromium</button>
          <div class="summary_abc"><span>Smoother video</span><span>1440p</span><span>60fps</span></div>
          <button aria-pressed="true">SD</button>
          <button aria-pressed="false" onclick="window.unsafe=true">HD</button>
          <button onclick="window.unsafe=true">Get Nitro</button>
          <button id="options">Options</button>
          <div role="menu" hidden>
            <button role="menuitemradio" aria-checked="true">Gaming Smoother video 1440p, 60fps</button>
            ${mode === 'no Custom' ? '' : '<button id="custom" role="menuitemradio" aria-checked="false">Custom</button>'}
            <div id="choices" hidden>
              ${submenu('Screen Resolution', '720p', '1080p')}
              ${submenu('Frame Rate', '30fps', '60fps')}
            </div>
            <button role="menuitemcheckbox" aria-checked="true">Mute stream audio</button>
          </div>`;
        const [preset, resolution, rate] = picker.querySelectorAll('.summary_abc span');
        const menu = picker.querySelector('[role=menu]');
        const custom = picker.querySelector('#custom');
        const mute = picker.querySelector('[role=menuitemcheckbox]');
        const choices = picker.querySelector('#choices');
        const [size, fps] = choices.querySelectorAll('[role=menuitem]');
        const closeSubmenu = () => { for (const sub of choices.querySelectorAll('[role=menu]')) sub.hidden = true; };
        picker.querySelector('#options').onclick = () => { menu.hidden = false; };
        picker.querySelector('[aria-selected=true]').onclick = () => { menu.hidden = true; };
        mute.onclick = () => { mute.ariaChecked = String(mute.ariaChecked !== 'true'); };
        document.onkeydown = event => {
          if (event.key !== 'Escape' || menu.hidden) return;
          event.preventDefault();
          if (mode === 'sticky submenu') return;
          if (choices.querySelector('[role=menu]:not([hidden])')) closeSubmenu();
          else menu.hidden = true;
        };
        for (const [item, summary] of [[size, resolution], [fps, rate]]) {
          const sub = item.nextElementSibling;
          item.onmouseenter = () => { closeSubmenu(); sub.hidden = false; };
          sub.onclick = ({ target }) => {
            if (target.ariaDisabled === 'true') window.unsafe = true;
            sub.querySelector('[aria-checked=true]').ariaChecked = 'false';
            target.ariaChecked = 'true';
            summary.textContent = target.textContent;
            if (mode !== 'sticky submenu') closeSubmenu();
          };
        }
        if (custom) custom.onclick = () => {
          menu.querySelector('[role=menuitemradio]').ariaChecked = 'false';
          custom.ariaChecked = 'true';
          preset.textContent = 'Custom';
          resolution.textContent = '720p';
          rate.textContent = '30fps';
          choices.hidden = false;
          // Discord can open a submenu under the pointer as soon as Custom is selected.
          size.dispatchEvent(new MouseEvent('mouseenter'));
        };
        picker.querySelector('#playerWindow').onclick = () => {
          window.shared = [resolution.textContent, rate.textContent, mute.ariaChecked, menu.hidden];
          window.live = true;
          picker.close();
        };
      }, mode);
      await controls.join();
      assert.equal(await controls.share('Watchbot-test'), expected);
      assert.deepEqual(await page.evaluate(() => window.shared), [...expected.replace(' ', '').split('/'), 'false', true]);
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

  test('disconnect can dismiss a nested options menu that ignores Escape', async t => {
    const { controls, page } = await fixture(t);
    await controls.join();
    await page.evaluate(() => {
      const dialog = document.querySelector('#picker');
      dialog.innerHTML = `
        <button role="tab" aria-selected="true">Applications</button>
        <button onclick="window.unsafe=true">Entire Screen</button>
        <div role="menu">Options<div role="menu">Frame Rate</div></div>`;
      const menu = dialog.querySelector('[role=menu]');
      dialog.oncancel = event => { if (!menu.hidden) event.preventDefault(); };
      dialog.querySelector('[role=tab]').onclick = () => { menu.hidden = true; };
      dialog.showModal();
    });
    await controls.leave();
    assert.equal(await page.evaluate(() => window.unsafe), undefined);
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
