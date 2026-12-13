import { chromium } from 'playwright-core';
import { setTimeout as sleep } from 'node:timers/promises';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

// Read Discord's public voice state using the bot, independently of the desktop UI.
export async function voiceReader({ application, guild, streamer }) {
  const client = new SSMClient({});
  const { Parameter } = await client.send(new GetParameterCommand({
    Name: `/discord-watchbot/${application}/bot-token`, WithDecryption: true,
  }));
  const url = `https://discord.com/api/v10/guilds/${guild}/voice-states/${streamer}`;
  return async () => {
    const result = await fetch(url, {
      headers: { Authorization: `Bot ${Parameter.Value}` },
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

  async function share(title) {
    await page.getByRole('button', { name: /^(?:Share Your Screen|Screen Share|Share Screen)$/i })
      .first().click();
    await dialog.waitFor();
    const apps = dialog.getByText(/^Applications$/i);
    if (await apps.isVisible()) await apps.click();
    const match = dialog.getByText(title, { exact: false });
    await match.click();
    const next = dialog.getByRole('button', { name: /^Next$/i });
    if (await next.isVisible()) await next.click();

    const quality = dialog.getByText(/^1080p?$/i);
    const rate = dialog.getByText(/^60(?:\s*FPS)?$/i);
    for (const option of [quality, rate]) {
      await option.click();
      const unavailable = await option.evaluate(el =>
        Boolean(el.closest('[aria-disabled=true], [disabled], [aria-checked=false], [aria-pressed=false]')));
      if (unavailable) throw new Error('Nitro quality setting unavailable.');
    }
    const audio = dialog.getByRole('switch', { name: /audio|sound/i })
      .or(dialog.getByRole('checkbox', { name: /audio|sound/i })).first();
    if (await audio.isVisible() && !(await audio.isChecked())) await audio.click();
    await dialog.getByRole('button', { name: /^Go Live$/i }).click();
    await dialog.waitFor({ state: 'hidden' });
    await waitForState(isLive);
  }

  async function leave() {
    if (!joined) return;
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    if (await disconnect.isVisible()) await disconnect.click();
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
