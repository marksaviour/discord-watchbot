import { chromium } from 'playwright-core';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

async function botToken(application) {
  const client = new SSMClient({});
  const { Parameter } = await client.send(new GetParameterCommand({
    Name: `/discord-watchbot/${application}/bot-token`, WithDecryption: true,
  }));
  if (!Parameter?.Value) throw new Error('Empty bot credential.');
  return Parameter.Value;
}

// A stream can outlive an interaction token. Use the bot to create and edit
// one regular message in the configured channel for the entire session.
export function createPanelSender({ application, textChannel }, request = fetch) {
  const snowflake = /^\d{17,20}$/;
  if (![application, textChannel].every(id => snowflake.test(id))) {
    throw new Error('Missing playback panel configuration.');
  }
  const endpoint = `https://discord.com/api/v10/channels/${textChannel}/messages`;
  let token;
  return async ({ sessionId, messageId, body }) => {
    if (!snowflake.test(sessionId) || (messageId !== undefined && !snowflake.test(messageId))) {
      throw new Error('Invalid playback panel ID.');
    }
    const url = messageId ? `${endpoint}/${messageId}` : endpoint;
    const payload = JSON.stringify({
      content: body.content, components: body.components, allowed_mentions: { parse: [] },
      // Suppress notifications. Reusing the confirmation ID prevents duplicate
      // panels on retry if the first response was lost.
      ...(!messageId && { nonce: sessionId, enforce_nonce: true, flags: 4096 }),
    });
    const signal = AbortSignal.timeout(6000);
    for (let attempt = 0; attempt < 3; attempt++) {
      token ??= await botToken(application);
      const response = await request(url, {
        method: messageId ? 'PATCH' : 'POST',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
        body: payload, signal, redirect: 'error',
      }).catch(() => null);
      if (response?.ok) {
        const message = await response.json();
        if (!snowflake.test(message?.id) || message.channel_id !== textChannel ||
            message.author?.id !== application || (messageId && message.id !== messageId)) {
          throw new Error('Unexpected playback panel response.');
        }
        if (!body.components.length) token = undefined;
        return message.id;
      }
      if (response?.status === 401) token = undefined;
      else if (response && response.status < 500 && response.status !== 429) break;
      if (attempt === 2 || signal.aborted) break;
      const retry = Number(response?.headers?.get('retry-after'));
      await sleep(retry > 0 ? Math.min(6000, retry * 1000) : 300 * 2 ** attempt, undefined, { signal });
    }
    throw new Error('Could not deliver the shared playback panel.');
  };
}

// Read Discord's public voice state using the bot, independently of the desktop UI.
export async function voiceReader({ application, guild, streamer }) {
  const token = await botToken(application);
  const url = `https://discord.com/api/v10/guilds/${guild}/voice-states/${streamer}`;
  return async () => {
    const result = await fetch(url, {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (result.status === 404) return null;
    if (!result.ok) throw new Error(`Discord voice state unavailable (HTTP ${result.status}).`);
    return result.json();
  };
}

export async function findDesktop() {
  const desktop = await chromium.connectOverCDP('http://127.0.0.1:9222', { timeout: 5000 });
  return () => desktop.contexts().flatMap(context => context.pages()).find(page =>
    URL.parse(page.url())?.origin === 'https://discord.com');
}

// Use the English desktop client's visible controls. Never select a whole screen.
export function voiceControls(page, { guild, channel }, readState) {
  page.setDefaultTimeout(8000);
  const disconnect = page.getByRole('button', { name: /^Disconnect(?: from Voice)?$/i })
    .filter({ visible: true }).first();
  const joinButton = page.getByRole('button', { name: /^Join Voice(?: Channel)?$/i })
    .filter({ visible: true }).first();
  const server = page.locator(`[data-list-item-id="guildsnav___${guild}"]`);
  const voice = page.locator(`[data-list-item-id="channels___${channel}"]`);
  const dialog = page.getByRole('dialog').last();
  const visibleDialog = page.getByRole('dialog').filter({ visible: true }).last();
  const survey = page.getByRole('dialog').filter({
    hasText: /\bcall\b/i, has: page.locator('[class*="emojiContainer"]'),
  });
  const pushToTalk = page.getByRole('dialog').filter({
    has: page.getByText(/^Push to Talk Required$/i),
  }).filter({
    has: page.getByRole('button', { name: /^Don['’]t switch$/i }),
  });
  // Discord can stack a feature announcement above a promotion at startup.
  // Identify each by both labels and only use its own Close button.
  const notices = [
    [/^NEW! Bookmarks$/i, /^Got It$/i],
    [/^Cheers to your crew$/i, /^Gift Nitro$/i],
  ].map(([heading, action]) => page.getByRole('dialog').filter({
    has: page.getByRole('heading', { name: heading }),
  }).filter({ has: page.getByRole('button', { name: action }) }));
  const tab = dialog.getByRole('tab', { name: /^Applications$/i });
  const openPickerTab = visibleDialog.getByRole('tab', { name: /^Applications$/i });
  const menu = page.getByRole('menu').first();
  let joined = false;

  async function waitForState(check) {
    const deadline = Date.now() + 15_000;
    do {
      if (check(await readState())) return;
      await sleep(1000);
    } while (Date.now() < deadline);
    throw new Error('Discord did not confirm the expected voice state.');
  }

  function isLive(state) {
    return state?.channel_id === channel && state.self_stream === true;
  }

  async function dismissCallSurvey() {
    // Escape acts on the top dialog. Never close an unrelated prompt over it.
    if (!await visibleDialog.and(survey).isVisible()) return false;
    await page.keyboard.press('Escape');
    await survey.waitFor({ state: 'hidden' });
    return true;
  }

  async function dismissPushToTalkPrompt() {
    // Blackberry requires Push to Talk for microphone speech. The streaming
    // account is muted; keep its input mode unchanged and close only this
    // exact prompt so the screen-share controls become reachable.
    const top = visibleDialog.and(pushToTalk);
    if (!await top.isVisible()) return false;
    await top.getByRole('button', { name: /^Don['’]t switch$/i }).click();
    await pushToTalk.waitFor({ state: 'hidden' });
    return true;
  }

  async function dismissNotice() {
    for (const notice of notices) {
      const top = visibleDialog.and(notice);
      if (!await top.isVisible()) continue;
      await top.getByRole('button', { name: /^Close$/i }).click();
      await notice.waitFor({ state: 'hidden' });
      return true;
    }
    return false;
  }

  async function dismissKnownPrompts() {
    let dismissed = false;
    for (let i = 0; i < 2 + notices.length; i++) {
      if (await dismissNotice() || await dismissCallSurvey() || await dismissPushToTalkPrompt()) dismissed = true;
      else break;
    }
    return dismissed;
  }

  async function retryAfterKnownPrompt(action) {
    try {
      return await action();
    } catch (error) {
      if (error?.name !== 'TimeoutError' || !await dismissKnownPrompts()) throw error;
      return action();
    }
  }

  async function join() {
    let stage = 'desktop';
    try {
      await dismissKnownPrompts();
      if (await disconnect.isVisible()) throw new Error('The streamer is already in a call.');
      stage = 'server';
      if (!await voice.isVisible()) await retryAfterKnownPrompt(() => server.click());
      stage = 'channel';
      await retryAfterKnownPrompt(() => voice.click());
      joined = true;

      // Some clients show a prompt before rendering the call controls. Once
      // connected, never click another Join Voice button elsewhere on the page.
      stage = 'join';
      const deadline = Date.now() + 15_000;
      let requested = false;
      while (true) {
        await dismissKnownPrompts();
        if (await disconnect.isVisible()) break;
        if (Date.now() >= deadline) throw new Error('Discord call controls unavailable.');
        if (!requested && await joinButton.isVisible()) {
          await joinButton.click();
          requested = true;
        }
        await sleep(200);
      }
      stage = 'verification';
      await waitForState(state => state?.channel_id === channel && !state.self_stream);
      await dismissKnownPrompts();
    } catch (error) {
      const dialogVisible = await visibleDialog.isVisible().catch(() => false);
      console.warn(`Discord voice connection stopped at ${stage} dialog=${dialogVisible}.`);
      throw error;
    }
  }

  async function openPicker() {
    const shareLabel = /^(?:Share Your Screen|Screen Share|Share Screen)$/i;
    const named = page.getByRole('button', { name: shareLabel }).filter({ visible: true }).first();
    const panel = page.locator('section').filter({ has: disconnect }).last();
    const icons = panel.locator('button:not([aria-label]):visible');
    let clicked = false;
    let tooltipMatched = false;
    let wait = 'none';
    let attemptedIcon;
    try {
      await dismissKnownPrompts();
      // An earlier attempt may have left Discord's application picker open.
      // Only resume when the visible dialog identifies itself as that picker.
      if (await openPickerTab.isVisible()) return;
      // Discord can confirm voice state before its call controls finish rendering.
      if (!await named.isVisible()) {
        wait = 'named';
        await named.waitFor({ timeout: 3000 }).catch(error => {
          if (error.name !== 'TimeoutError') throw error;
        });
      }
      wait = 'none';
      await dismissKnownPrompts();
      if (await openPickerTab.isVisible()) return;
      if (!await named.isVisible()) {
        // A named control may appear while the icon fallback is still loading.
        wait = 'controls';
        await named.or(icons.first()).first().waitFor();
        wait = 'none';
      }
      if (await named.isVisible()) {
        wait = 'named-click';
        await retryAfterKnownPrompt(() => named.click());
        clicked = true;
        wait = 'none';
      } else {
        // Some Discord builds give the icon a description only on hover. Bind
        // the tooltip to its own button so a stale tooltip can't select a neighbor.
        // Keep each candidate bound to one DOM node. nth() locators can switch
        // to a different button if Discord reorders its call controls on hover.
        let lastHoverError;
        let blockedIcon;
        for (let scan = 0; scan < 2 && !clicked; scan++) {
          let detached = false;
          for (const icon of await icons.elementHandles()) {
            attemptedIcon = icon;
            if (await openPickerTab.isVisible()) return;
            wait = 'icon-hover';
            try {
              await retryAfterKnownPrompt(() => icon.hover({ timeout: 1500 }));
            } catch (error) {
              if (error?.name === 'TimeoutError' && await openPickerTab.isVisible()) return;
              if (/not attached|detached/i.test(String(error?.message))) {
                detached = true;
                break;
              }
              if (error?.name === 'TimeoutError') {
                lastHoverError = error;
                blockedIcon = icon;
                continue;
              }
              throw error;
            }
            wait = 'none';
            const tooltip = page.getByRole('tooltip').filter({ hasText: shareLabel }).first();
            if (!await tooltip.waitFor({ timeout: 750 }).then(() => true, () => false)) continue;
            tooltipMatched = true;
            const id = await tooltip.getAttribute('id');
            if (!id) continue;
            const linked = await icon.evaluate((el, tooltipId) => el.isConnected &&
              (el.getAttribute('aria-describedby') ?? '').split(/\s+/).includes(tooltipId), id)
              .catch(() => false);
            if (linked) {
              wait = 'icon-click';
              try {
                await retryAfterKnownPrompt(() => icon.click());
              } catch (error) {
                if (/not attached|detached/i.test(String(error?.message))) {
                  detached = true;
                  break;
                }
                throw error;
              }
              clicked = true;
              wait = 'none';
              break;
            }
          }
          if (!detached) break;
        }
        if (!clicked) {
          if (lastHoverError) {
            attemptedIcon = blockedIcon;
            wait = 'icon-hover';
            throw lastHoverError;
          }
          throw new Error('Discord screen sharing control unavailable.');
        }
      }
      wait = 'dialog';
      await dialog.waitFor();
      wait = 'none';
      if (await dialog.getByText(/^Screen Sharing Unavailable$/i).isVisible()) {
        throw new Error('Discord desktop screen capture unavailable.');
      }
    } catch (error) {
      // An operator may opt in for one private screenshot to identify a new
      // Discord dialog. Do this before the caller disconnects and cleans up.
      let capture = 'skipped';
      const capturePath = '/tmp/watchbot-discord-failure.png';
      if (process.env.WATCHBOT_CAPTURE_DISCORD_FAILURE === '1' && !existsSync(capturePath)) {
        try {
          await page.screenshot({ path: capturePath, timeout: 2000 });
          capture = 'ok';
        } catch {
          capture = 'failed';
        }
      }
      // Browser exceptions can contain private session URLs. Log only fixed
      // control-state booleans to distinguish a missing button from a picker.
      const visible = locator => locator.isVisible().catch(() => false);
      const hasAny = locator => locator.count().then(count => count > 0, () => false);
      const [namedVisible, panelVisible, unnamedVisible, dialogVisible, anyDialogVisible] =
        await Promise.all([
          visible(named), visible(panel), hasAny(icons), visible(dialog),
          hasAny(page.getByRole('dialog').filter({ visible: true })),
        ]);
      let dialogKind = 'none';
      if (await visibleDialog.isVisible()) {
        if (await visibleDialog.and(survey).isVisible()) dialogKind = 'survey';
        else if (await visibleDialog.and(pushToTalk).isVisible()) dialogKind = 'push-to-talk';
        else if (await openPickerTab.isVisible() ||
                 await visibleDialog.getByText(/^Applications$/i).isVisible() ||
                 await visibleDialog.getByRole('button', { name: /^Go Live$/i }).isVisible()) {
          dialogKind = 'picker';
        } else dialogKind = 'other';
      }
      let hoverDetail = '';
      if (error?.name === 'TimeoutError' && wait === 'icon-hover') {
        // Inspect only geometry and fixed states. Playwright's error may
        // include private page text or URLs, so never print it verbatim.
        const modal = await visibleDialog.evaluate(el => {
          if (el.getAttribute('aria-modal') === 'true') return true;
          try { return el.matches(':modal'); } catch { return false; }
        }, undefined, { timeout: 750 }).catch(() => false);
        const iconAttached = attemptedIcon
          ? await attemptedIcon.evaluate(el => el.isConnected).catch(() => false) : false;
        const iconVisible = attemptedIcon
          ? await attemptedIcon.isVisible().catch(() => false) : false;
        const hit = attemptedIcon ? await attemptedIcon.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          const target = document.elementFromPoint(bounds.left + bounds.width / 2,
            bounds.top + bounds.height / 2);
          const dialogs = [...document.querySelectorAll('[role="dialog"], dialog')]
            .filter(candidate => candidate.getClientRects().length > 0 &&
              getComputedStyle(candidate).visibility !== 'hidden');
          const top = dialogs.at(-1);
          return {
            icon: !!target && (target === el || el.contains(target)),
            dialog: !!target && !!top && (target === top || top.contains(target)),
          };
        }, undefined, { timeout: 750 }).catch(() => null) : null;
        const causes = [...String(error.message).matchAll(
          /intercepts pointer events|does not receive pointer events|(?:not attached|detached)|(?:not stable|unstable)|(?:element is not visible|element is hidden)/gi)];
        const lastCause = causes.at(-1)?.[0] ?? '';
        const hoverCause = /pointer events/i.test(lastCause) ? 'interception'
          : /attached|detached/i.test(lastCause) ? 'detached'
            : /stable/i.test(lastCause) ? 'not-stable'
              : /visible|hidden/i.test(lastCause) ? 'not-visible' : 'other';
        hoverDetail = ` modal=${modal} iconAttached=${iconAttached} iconVisible=${iconVisible} ` +
          `hitIcon=${hit?.icon ?? false} hitDialog=${hit?.dialog ?? false} hoverCause=${hoverCause}`;
      }
      console.warn(`Discord share controls wait=${wait} named=${namedVisible} panel=${panelVisible} ` +
        `unnamed=${unnamedVisible} tooltip=${tooltipMatched} clicked=${clicked} ` +
        `dialog=${dialogVisible} anyDialog=${anyDialogVisible} dialogKind=${dialogKind} ` +
        `capture=${capture}${hoverDetail}.`);
      throw error;
    }
  }

  // Read only the current summary. The Options menu can contain several
  // unselected presets, and even a pressed SD button can accompany 1440p/60.
  async function pickerSummary() {
    return dialog.evaluate(root => {
      const summary = root.querySelector('[class^="summary_"], [class*=" summary_"]');
      // Discord can render the values in adjacent spans with no space.
      const labels = [...(summary ?? root).querySelectorAll('span, div, p')]
        .filter(el => !el.children.length && el.getClientRects().length &&
          !el.closest('[role="menu"], [role="menuitemradio"], [role="option"], [role="tab"]'))
        .map(el => el.innerText.trim())
        .filter(text => /^(?:\d{3,4}p|source|\d{1,3}\s*fps)(?:[\s·,/@]+\d{1,3}\s*fps)?$/i.test(text));
      const text = labels.length ? labels.join(' ') : summary?.innerText ?? '';
      const sizes = [...text.matchAll(/\b(\d{3,4}p|source)\b/gi)];
      const rates = [...text.matchAll(/\b(\d{1,3})\s*fps\b/gi)];
      if (sizes.length !== 1 || rates.length !== 1) return null;
      return `${sizes[0][1]}/${rates[0][1]} fps`;
    }, undefined, { timeout: 1300 });
  }

  async function tryHDPreset() {
    const hd = dialog.getByRole('button', { name: /^HD$/i });
    const sd = dialog.getByRole('button', { name: /^SD$/i });
    const upgrade = dialog.getByRole('button', { name: /^Get Nitro$/i });
    if (await pickerSummary() === '1080p/60 fps') return true;
    if (await hd.isVisible() && await hd.isEnabled() && !await upgrade.isVisible() &&
        await hd.getAttribute('aria-pressed') !== 'true') {
      await hd.click({ timeout: 1500 });
      await dialog.getByText(/^1080p$/i).first().waitFor({ timeout: 1200 }).catch(() => {});
      if (await pickerSummary() === '1080p/60 fps') return true;
    }
    if (await sd.isVisible() && await sd.isEnabled() && await sd.getAttribute('aria-pressed') !== 'true') {
      await sd.click({ timeout: 1500 });
    }
    return false;
  }

  async function customChoice(label, value) {
    const field = menu.getByRole('menuitem', { name: label });
    await field.hover({ timeout: 1000 });
    const choice = page.getByRole('menuitemradio', { name: value });
    await choice.waitFor({ timeout: 900 });
    if (!await choice.isEnabled()) return false;
    if (await choice.isChecked()) return true;
    await choice.click({ timeout: 1000 });
    return true;
  }

  async function customQuality() {
    const custom = menu.getByRole('menuitemradio', { name: /^Custom$/i });
    if (!await custom.isVisible() || !await custom.isEnabled()) return;
    if (!await custom.isChecked()) await custom.click({ timeout: 1200 });
    // Custom exposes two independent submenus. A missing or disabled tier
    // must not strand the picker while we wait for a particular summary.
    const select = (label, value) => customChoice(label, value).catch(error => {
      if (error.name !== 'TimeoutError') throw error;
      return false;
    });
    const resolution = /^Screen Resolution\b/i;
    const frameRate = /^Frame Rate\b/i;
    if (await select(resolution, /^1080p$/i) && await select(frameRate, /^60\s*fps$/i)) return;
    await select(resolution, /^720p$/i);
    await select(frameRate, /^30\s*fps$/i);
  }

  async function openOptions(options) {
    await options.click();
    await menu.waitFor();
  }

  async function closeOptions() {
    if (!await menu.isVisible()) return;
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden', timeout: 350 }).catch(() => {});
    if (!await menu.isVisible()) return;
    // Hovered resolution and frame-rate submenus can reopen on Escape. Click
    // outside them only over the already-selected Applications tab. A menu
    // backdrop can intercept the click, which also dismisses the menu.
    if (await tab.isVisible() && await tab.getAttribute('aria-selected') === 'true') {
      const point = await tab.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest('[role="menu"]')) return null;
        if (!el.contains(hit) && hit.closest('button, a, input, [role="tab"], [role="button"], [role="option"]')) return null;
        return { x, y };
      });
      if (point) {
        await page.mouse.click(point.x, point.y);
        await menu.waitFor({ state: 'hidden', timeout: 500 }).catch(() => {});
      }
    }
    if (await menu.isVisible()) await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden', timeout: 1200 });
  }

  async function pickerAudio() {
    const mute = menu.getByRole('menuitemcheckbox', { name: /^Mute stream audio$/i });
    if (await mute.isVisible() && await mute.isChecked()) {
      await mute.click();
      if (await mute.isVisible() && await mute.isChecked()) throw new Error('Stream audio muted.');
    }
    await closeOptions();
  }

  async function share(title) {
    let stage = 'picker';
    try {
      await openPicker();
      stage = 'window';
      if (await tab.isVisible()) {
        if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
      } else {
        const apps = dialog.getByText(/^Applications$/i);
        if (await apps.isVisible()) await apps.click();
      }
      const match = dialog.getByText(title, { exact: false });
      await match.waitFor();
      const options = dialog.getByRole('button', { name: /^Options$/i });
      if (await options.isVisible()) {
        // Selecting a source starts broadcasting immediately on this client.
        stage = 'quality';
        const hdSelected = await tryHDPreset();
        await openOptions(options);
        if (!hdSelected) await customQuality();
        stage = 'audio';
        if (!await menu.isVisible()) await openOptions(options);
        await pickerAudio();
        stage = 'quality';
        const setting = await pickerSummary() ?? 'current preset (quality unverified)';
        stage = 'window';
        if (!await options.isVisible() || !await tab.isVisible() || await tab.getAttribute('aria-selected') !== 'true') {
          throw new Error('Applications tab lost.');
        }
        await match.click();
        stage = 'go-live';
        await dialog.waitFor({ state: 'hidden' });
        stage = 'verification';
        await waitForState(isLive);
        return setting;
      }

      // Older clients show the quality controls and Go Live after selection.
      await match.click();
      const next = dialog.getByRole('button', { name: /^Next$/i });
      if (await next.isVisible()) await next.click();

      stage = 'quality';
      const quality = dialog.getByText(/^1080p?$/i);
      const rate = dialog.getByText(/^60(?:\s*FPS)?$/i);
      for (const option of [quality, rate]) {
        await option.click();
        const unavailable = await option.evaluate(el =>
          Boolean(el.closest('[aria-disabled=true], [disabled], [aria-checked=false], [aria-pressed=false]')));
        if (unavailable) throw new Error('Nitro quality setting unavailable.');
      }
      stage = 'audio';
      const audio = dialog.getByRole('switch', { name: /audio|sound/i })
        .or(dialog.getByRole('checkbox', { name: /audio|sound/i })).first();
      if (await audio.isVisible() && !(await audio.isChecked())) await audio.click();
      stage = 'go-live';
      await dialog.getByRole('button', { name: /^Go Live$/i }).click();
      await dialog.waitFor({ state: 'hidden' });
      stage = 'verification';
      await waitForState(isLive);
      return '1080p/60 fps';
    } catch (error) {
      console.warn(`Discord sharing stopped at ${stage}.`);
      if (Object.isExtensible(error)) error.shareStage = stage;
      throw error;
    }
  }

  async function leave() {
    if (!joined) return;
    await closeOptions().catch(() => {});
    // Options and its submenus sit above the picker. Escape closes one layer
    // at a time, and the disconnect button stays visible behind all of them.
    const overlay = page.locator('[role="menu"]:visible, [role="dialog"]:visible, dialog[open]:visible');
    for (let i = 0; i < 4 && await overlay.count(); i++) {
      await page.keyboard.press('Escape');
      await sleep(250);
    }
    if (await disconnect.isVisible()) await disconnect.click({ timeout: 5000 });
    await disconnect.waitFor({ state: 'hidden' });
    await waitForState(state => !state?.channel_id);
    joined = false;
  }
  return { join, share, leave, live: async () => isLive(await readState()) };
}

export async function waitForDesktop() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await findDesktop();
    } catch {
      await sleep(1500);
    }
  }
  throw new Error('Discord desktop did not start.');
}
