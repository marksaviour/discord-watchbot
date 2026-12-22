import { chromium } from 'playwright-core';
import { setTimeout as sleep } from 'node:timers/promises';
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
  const disconnect = page.getByRole('button', { name: /^Disconnect(?: from Voice)?$/i }).first();
  const server = page.locator(`[data-list-item-id="guildsnav___${guild}"]`);
  const voice = page.locator(`[data-list-item-id="channels___${channel}"]`);
  const dialog = page.getByRole('dialog').last();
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

  async function join() {
    if (await disconnect.isVisible()) throw new Error('The streamer is already in a call.');
    // Discord sometimes asks for feedback after a previous call. Leave the
    // rating and "don't show again" preference untouched.
    const survey = page.getByRole('dialog').filter({
      hasText: /\bcall\b/i, has: page.locator('[class*="emojiContainer"]'),
    });
    if (await survey.isVisible()) {
      await page.keyboard.press('Escape');
      await survey.waitFor({ state: 'hidden' });
    }
    if (!(await voice.isVisible())) await server.click();
    await voice.waitFor();
    // The configured channel ID must be visible in this server.
    await voice.click();
    joined = true;
    const joinButton = page.getByRole('button', { name: /^Join Voice(?: Channel)?$/i }).first();
    await disconnect.or(joinButton).first().waitFor({ timeout: 15_000 });
    if (await joinButton.isVisible()) await joinButton.click();
    await disconnect.waitFor();
    await waitForState(state => state?.channel_id === channel && !state.self_stream);
  }

  async function openPicker() {
    const shareLabel = /^(?:Share Your Screen|Screen Share|Share Screen)$/i;
    const named = page.getByRole('button', { name: shareLabel }).first();
    if (await named.isVisible()) {
      await named.click();
    } else {
      // Some Discord builds give the icon a description only on hover. Bind
      // the tooltip to its own button so a stale tooltip can't select a neighbor.
      const panel = page.locator('section').filter({ has: disconnect }).last();
      const icons = panel.locator('button:not([aria-label]):visible');
      await icons.first().waitFor();
      let found = false;
      for (const icon of await icons.all()) {
        await icon.hover();
        const tooltip = page.getByRole('tooltip').filter({ hasText: shareLabel }).first();
        if (!await tooltip.waitFor({ timeout: 750 }).then(() => true, () => false)) continue;
        const id = await tooltip.getAttribute('id');
        if (!id) continue;
        const linked = icon.and(panel.locator(`button[aria-describedby=${JSON.stringify(id)}]`));
        if (await linked.isVisible()) {
          await linked.click();
          found = true;
          break;
        }
      }
      if (!found) throw new Error('Discord screen sharing control unavailable.');
    }
    await dialog.waitFor();
    if (await dialog.getByText(/^Screen Sharing Unavailable$/i).isVisible()) {
      throw new Error('Discord desktop screen capture unavailable.');
    }
  }

  // In the single-step picker clicking a source starts a broadcast immediately.
  // Check the settings summary first. The HD control can advertise Nitro even
  // when its aria-disabled flag is false.
  async function pickerQuality() {
    const hd = dialog.getByRole('button', { name: /^HD$/i });
    const sd = dialog.getByRole('button', { name: /^SD$/i });
    const upgrade = dialog.getByRole('button', { name: /^Get Nitro$/i });
    const high = dialog.getByText(/^1080p$/i);
    const fast = dialog.getByText(/^60\s*fps$/i);
    if (await high.isVisible() && await fast.isVisible()) return '1080p/60 fps';
    if (await hd.isVisible() && await hd.isEnabled() && !await upgrade.isVisible() &&
        await hd.getAttribute('aria-pressed') !== 'true') {
      await hd.click();
      await high.waitFor({ timeout: 1800 }).catch(() => {});
      if (await high.isVisible() && await fast.isVisible()) return '1080p/60 fps';
    }
    if (await sd.isVisible() && await sd.getAttribute('aria-pressed') !== 'true') await sd.click();
    await dialog.getByText(/^720p$/i).waitFor();
    await dialog.getByText(/^30\s*fps$/i).waitFor();
    return '720p/30 fps';
  }

  async function pickerAudio(options) {
    await options.click();
    const menu = page.getByRole('menu').last();
    await menu.waitFor();
    const mute = menu.getByRole('menuitemcheckbox', { name: /^Mute stream audio$/i });
    if (await mute.isVisible() && await mute.isChecked()) {
      await mute.click();
      if (await mute.isVisible() && await mute.isChecked()) throw new Error('Stream audio muted.');
    }
    if (await menu.isVisible()) await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
  }

  async function share(title) {
    let stage = 'picker';
    try {
      await openPicker();
      stage = 'window';
      const tab = dialog.getByRole('tab', { name: /^Applications$/i });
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
        stage = 'quality';
        const setting = await pickerQuality();
        stage = 'audio';
        await pickerAudio(options);
        stage = 'window';
        if (await tab.getAttribute('aria-selected') !== 'true') throw new Error('Applications tab lost.');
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
