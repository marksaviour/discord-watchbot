import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { beginPlayback, controlPlayback, lookup, playbackStatus, prepare, recoverPlayback, search } from './moviebox.mjs';
import { voiceControls, voiceReader, waitForDesktop } from './discord.mjs';

const site = 'https://www.movieboxpro.app';

export async function openPlayer(directory, executablePath) {
  const context = await chromium.launchPersistentContext(directory, {
    executablePath,
    headless: false,
    env: { ...process.env, PULSE_SINK: 'player' },
    viewport: null,
    // Discord's Linux app picker matches PulseAudio streams by the process
    // owning the selected window. Keep this dedicated browser's audio there.
    args: ['--kiosk', '--autoplay-policy=no-user-gesture-required', '--disable-features=AudioServiceOutOfProcess',
      '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'],
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(site, { waitUntil: 'domcontentloaded' }).catch(() => {});
  return page;
}

export async function focusVideo(page, video) {
  const title = 'Watchbot-' + randomUUID().slice(0, 12);
  await page.evaluate(name => { document.title = name; }, title);
  await video.evaluate(async player => {
    await player.requestFullscreen();
    if (document.fullscreenElement !== player) throw new Error('Fullscreen failed.');
  });
  // Chromium reports the viewport in CSS pixels. At 90% site zoom a 1920×1080
  // window is 2133×1200. Round the expected size to whole CSS pixels.
  await page.waitForFunction(() => {
    return !!document.fullscreenElement &&
      innerWidth === Math.round(1920 / devicePixelRatio) &&
      innerHeight === Math.round(1080 / devicePixelRatio);
  }, null, { timeout: 4000 });
  // In an embedded player the top document's fullscreen element is the iframe.
  const ready = await video.evaluate(player => document.fullscreenElement === player && player.paused);
  if (!ready) throw new Error('The paused player left fullscreen.');
  return title;
}

export function createHost(page, getDesktop, config) {
  let call;
  let player;
  let lastProgress;
  let position;
  let started;
  let title;
  let retries;
  let lastCondition;
  let faulted = false;

  const allowMediaOnly = route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) return route.abort();
    return route.continue();
  };
  const closePopup = popup => popup.close().catch(() => {});

  async function stop() {
    if (!call) return;
    title = undefined;
    try {
      await player?.evaluate(video => {
        delete video.watchbotPlayback;
        video.pause();
      }, undefined, { timeout: 1500 }).catch(() => {});
      await call.leave();
      await page.unroute('**/*', allowMediaOnly);
      page.context().off('page', closePopup);
      await page.goto('about:blank');
    } catch {
      // A broken Discord UI must not leave a shared window open for the next search.
      faulted = true;
      await page.context().close().catch(() => {});
    } finally {
      call = undefined;
      player = undefined;
    }
  }

  async function start(result, selection) {
    // Log only fixed stage names. Browser exceptions can contain private URLs.
    let stage = 'Discord sign-in';
    try {
      const desktop = getDesktop();
      if (!desktop || !desktop.url().startsWith('https://discord.com/channels/')) {
        throw new Error('Sign in to the Discord desktop client.');
      }
      stage = 'voice credential lookup';
      call = voiceControls(desktop, config, await voiceReader(config));
      stage = 'MovieBoxPro player preparation';
      await page.bringToFront();
      player = await prepare(page, result, selection);
      if (page.context().pages().length !== 1) throw new Error('Close extra browser tabs.');
      stage = 'fullscreen setup';
      page.context().on('page', closePopup);
      await page.route('**/*', allowMediaOnly);
      const windowTitle = await focusVideo(page, player);
      stage = 'voice connection';
      await desktop.bringToFront();
      await call.join();
      stage = 'screen sharing';
      const setting = await call.share(windowTitle);
      stage = 'playback';
      await page.bringToFront();
      const size = await beginPlayback(player);
      title = result;
      retries = [];
      lastCondition = undefined;
      position = 0;
      started = lastProgress = Date.now();
      return { ...size, setting };
    } catch (error) {
      console.warn(`Stream setup stopped at ${stage}.`);
      await stop();
      if (Object.isExtensible(error)) error.streamStage = stage;
      throw error;
    }
  }

  async function liveSession() {
    const active = call;
    if (!active || !player || !title || Date.now() - started >= 6 * 60 * 60_000) return false;
    return await active.live() && call === active && !!title && new URL(page.url()).origin === site;
  }

  async function control(action) {
    if (!await liveSession()) throw new Error('No active stream.');
    const status = await controlPlayback(page, player, title, action);
    if (action === 'play' || status.time !== position) lastProgress = Date.now();
    position = status.time;
    return status;
  }

  async function isPlaying() {
    try {
      if (!await liveSession()) return false;
      const status = await playbackStatus(player);
      if (!status) return false;
      const now = Date.now();
      if (status.manual || status.time > position) lastProgress = now;
      position = status.time;
      if (now - lastProgress >= 90_000) return false;
      const condition = status.manual ? 'manual pause' : !status.ready ? 'buffering'
        : status.paused ? 'paused' : status.muted ? 'muted' : 'playing';
      if (condition !== lastCondition) console.log(`Player state: ${condition}.`);
      lastCondition = condition;
      if (condition === 'paused') {
        retries = retries.filter(t => now - t < 60_000);
        if (retries.length < 3 && now - (retries.at(-1) ?? -Infinity) >= 5000) {
          retries.push(now);
          await page.bringToFront();
          if (await recoverPlayback(page, player, title)) console.log('Resumed unexpected player pause.');
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    search: title => search(page, title),
    lookup: link => lookup(page, link),
    start, stop, control, isPlaying,
    get faulted() { return faulted || page.isClosed(); },
    async close() {
      await stop();
      await page.context().close();
    },
  };
}

export async function launchHost(config) {
  const page = await openPlayer('/home/node/profile/player', process.env.CHROME_PATH);
  const getDesktop = await waitForDesktop();
  return createHost(page, getDesktop, config);
}
