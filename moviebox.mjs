const origin = 'https://www.movieboxpro.app';
const login = '.login_btn:visible, :text-is("PRIVATE GARDEN"):visible';
const blocked = '.vip_pay_tips:visible, .no_resource_bg:visible, .not_support_bg:visible';

function titleLink(href) {
  const url = URL.parse(href);
  if (!url || url.origin !== origin || url.username || url.password) return null;
  const match = /^\/(movie|tvshow)\/([1-9]\d*)(?:[-_][^/]*)?\/?$/.exec(url.pathname);
  if (!match) return null;
  return {
    kind: match[1] === 'movie' ? 'movie' : 'series',
    url: `${origin}/${match[1]}/${match[2]}`,
  };
}

async function checkPage(page, expected) {
  const current = new URL(page.url());
  const valid = expected.pathname === '/index/search'
    ? current.origin === origin && current.pathname === expected.pathname
    : titleLink(current.href)?.url === origin + expected.pathname;
  if (!valid || current.username || current.password) {
    throw new Error('Unexpected MovieBoxPro page. Check the browser session.');
  }
  if (await page.locator(login).first().isVisible()) {
    throw new Error('Sign in to MovieBoxPro in the playback browser.');
  }
  if (await page.locator(blocked).first().isVisible()) {
    throw new Error('MovieBoxPro cannot play this selection with the current account and browser.');
  }
}

async function open(page, url) {
  const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await checkPage(page, url);
  if (!response?.ok()) throw new Error('MovieBoxPro could not load the page.');
}

export async function lookup(page, href) {
  if (typeof href !== 'string') return null;
  const supplied = URL.parse(href.trim());
  const link = titleLink(href.trim());
  if (!supplied || !link) return null;

  const selection = {};
  if (link.kind === 'series') {
    for (const name of ['season', 'episode']) {
      const values = supplied.searchParams.getAll(name);
      if (values.length > 1 || (values.length && !/^[1-9]\d{0,3}$/.test(values[0]))) return null;
      if (values.length) selection[name] = Number(values[0]);
    }
  }

  // Never send a pasted query string, fragment, or URL credentials to the browser.
  const url = new URL(link.url);
  await open(page, url);
  const heading = page.locator('.movie_title:visible').first();
  const found = await heading.waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true, () => false);
  await checkPage(page, url);
  if (!found) throw new Error('MovieBoxPro did not show the title.');
  const title = (await heading.textContent().catch(() => '') ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('MovieBoxPro did not show the title.');
  return { ...link, title, ...selection };
}

export async function search(page, query) {
  const url = new URL('/index/search', origin);
  url.searchParams.set('word', query.trim());
  await open(page, url);
  await page.locator(`.search_info, .result, ${login}`).first()
    .waitFor({ state: 'attached', timeout: 10_000 });
  await checkPage(page, url);

  const cards = await page.locator('.search_info a[href]:visible, .result a[href]:visible')
    .evaluateAll(links => links.map(link => {
      const title = link.title || link.querySelector('[title]')?.title
        || link.querySelector('.name')?.innerText || link.querySelector('img[alt]')?.alt
        || link.innerText.split('\n')[0];
      const year = link.innerText.replace(title, '').match(/\b(?:19|20)\d{2}\b/)?.[0];
      return { href: link.href, title: title.trim(), year };
    }));
  const results = new Map();
  for (const { href, title, year } of cards) {
    const link = titleLink(href);
    if (!link || !title || results.has(link.url)) continue;
    results.set(link.url, { ...link, title, ...(year && { year }) });
    if (results.size === 5) break;
  }
  return [...results.values()];
}

async function findVideo(page, url) {
  const deadline = Date.now() + 20_000;
  const sources = page.locator('.sidebarbg2 li.play:visible');
  const fullHD = sources.filter({ hasText: /1080p|full\s*hd|\bfhd\b/i })
    .or(sources.filter({ has: page.locator('img[src*="ic_choose_fullhd"], img[src*="ic_choose_fhd"]') }))
    .first();
  let chosen = false;
  while (Date.now() < deadline) {
    await checkPage(page, url);
    if (!chosen && await sources.first().isVisible()) {
      const source = await fullHD.isVisible() ? fullHD : sources.first();
      await source.click({ timeout: 5000 });
      chosen = true;
      continue;
    }
    for (const frame of page.frames()) {
      if (URL.parse(frame.url())?.origin !== origin) continue;
      const video = frame.locator('video:visible').first();
      if (await video.isVisible()) return video;
    }
    await page.waitForTimeout(200);
  }
  throw new Error('MovieBoxPro did not show a video player.');
}

export async function prepare(page, result, { season = 1, episode = 1 } = {}) {
  const link = titleLink(result.url);
  if (!link || link.kind !== result.kind) throw new Error('Invalid MovieBoxPro title.');
  const url = new URL(link.url);
  let selector = '.start_app';
  if (link.kind === 'series') {
    if (![season, episode].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error('Choose positive season and episode numbers.');
    }
    url.searchParams.set('season', season);
    selector = `.start_app_episode[season="${season}"][episode="${episode}"]`;
  }
  await open(page, url);
  const button = page.locator(`${selector}:visible`).first();
  await button.waitFor({ timeout: 10_000 });
  await checkPage(page, url);
  await button.click({ timeout: 5000 });
  const video = await findVideo(page, url);
  await video.evaluate(async player => {
    player.muted = true;
    player.preload = 'auto';
    async function playFirstFrame() {
      await player.play();
      await new Promise(done => player.requestVideoFrameCallback(done));
    }
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('MovieBoxPro playback timed out.')), 20_000);
    });
    try {
      await Promise.race([playFirstFrame(), timeout]);
    } finally {
      clearTimeout(timer);
      player.pause();
    }
    if (player.currentTime > 0) player.currentTime = 0;
    // Prime the range at the start of the title. Some sites don't buffer
    // while paused, so don't hold up a stream indefinitely for more data.
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (player.error) throw new Error('MovieBoxPro media unavailable.');
      const { buffered, currentTime, duration } = player;
      const wanted = Number.isFinite(duration) ? Math.min(duration, currentTime + 4) : currentTime + 4;
      if (!player.seeking) {
        for (let i = 0; i < buffered.length; i++) {
          if (buffered.start(i) <= currentTime && buffered.end(i) >= wanted - 0.1) return;
        }
      }
      await new Promise(done => setTimeout(done, 150));
    }
  });
  await checkPage(page, url);
  return video;
}

// Use the original player only. Don't restart playback after a channel change,
// a manual pause, an ended title or a page asking the user to sign in.
export async function beginPlayback(player) {
  return player.evaluate(async video => {
    if (document.fullscreenElement !== video) throw new Error('Lost fullscreen.');
    const state = { lastInput: -Infinity, manual: false, hold: false, captionTrack: null };
    video.watchbotPlayback = state;
    // MovieBoxPro can remember the previous selection or add a default
    // track late. Only an explicit selection is shown in this stream.
    state.syncCaptions = () => {
      if (video.watchbotPlayback !== state) return;
      for (const track of video.textTracks) {
        if (track.kind !== 'captions' && track.kind !== 'subtitles') continue;
        if (track === state.captionTrack) {
          if (track.mode !== 'showing') track.mode = 'showing';
        } else if (track.mode === 'showing') track.mode = 'hidden';
      }
    };
    video.textTracks.addEventListener('change', state.syncCaptions);
    state.syncCaptions();
    const input = event => {
      if (event.isTrusted) state.lastInput = performance.now();
    };
    for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, input, true);
    video.addEventListener('pause', () => { state.manual = performance.now() - state.lastInput < 1500; });
    video.addEventListener('play', () => { if (state.hold) video.pause(); });
    video.addEventListener('playing', () => { state.manual = false; });
    state.play = async timeout => {
      let timer;
      try {
        await Promise.race([video.play(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out starting playback.')), timeout);
        })]);
      } finally { clearTimeout(timer); }
    };
    video.muted = false;
    video.volume = 1;
    video.playbackRate = 1;
    await state.play(12_000);
    return { width: video.videoWidth, height: video.videoHeight };
  });
}

// Runs in the video frame. MovieBoxPro loads a native track in hidden mode
// and draws its own subtitles outside the video. Only the native renderer
// is visible when the video itself is fullscreen.
async function setCaptions(video, enabled) {
  const state = video.watchbotPlayback;
  function checkPlayer() {
    if (!state || video.watchbotPlayback !== state || !video.isConnected ||
        video.ended || video.error || document.fullscreenElement !== video) {
      throw new Error('The active player is unavailable.');
    }
  }
  checkPlayer();
  const english = code => /^(?:en|eng|english)(?:[-_][a-z0-9]+)*$/i.test(code?.trim());
  const englishTracks = () => [...video.textTracks].filter(track => {
    if (!['subtitles', 'captions'].includes(track.kind)) return false;
    if (track.language.trim()) return english(track.language);
    return /^(?:english|eng|en)(?:$|\s|[-_(\[])/i.test(track.label.trim());
  });
  const loaded = () => englishTracks().find(track => track.cues?.length);
  async function waitFor(find, timeout) {
    const deadline = performance.now() + timeout;
    do {
      checkPlayer();
      const match = find();
      if (match) return match;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (performance.now() < deadline);
    return null;
  }

  async function loadEnglish() {
    const existing = loaded();
    if (existing) return existing;
    // Subtitles supplied as <track> elements may not start loading until
    // enabled. Keep them hidden until there are actual cues to show.
    const native = englishTracks()[0];
    if (native) {
      native.mode = 'hidden';
      const ready = await waitFor(loaded, 1500);
      if (ready) return ready;
    }

    const root = video.closest('.video-js');
    const button = root?.querySelector('button.vjs-cc-button');
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return null;
    const open = () => root.querySelector('.subtitle_con')?.getClientRects().length;
    if (!open()) button.click();
    try {
      const language = await waitFor(() => [...root.querySelectorAll('.subtitle_con .list_scroll p')]
        .find(el => english(el.dataset.val || el.textContent)), 1800);
      if (!language) return loaded();
      if (!language.classList.contains('active3')) language.click();
      const entry = await waitFor(() => [...root.querySelectorAll('.subtitle_con .right2 li[data-lang]')]
        .find(el => english(el.dataset.lang) && el.getClientRects().length), 1000);
      const current = loaded();
      if (!entry || current) return current;
      entry.click();
      return await waitFor(loaded, 4000);
    } finally {
      if (video.watchbotPlayback === state && open()) button.click();
    }
  }

  const track = enabled ? await loadEnglish() : null;
  checkPlayer();
  state.captionTrack = track;
  state.syncCaptions();
  return {
    paused: video.paused, rate: video.playbackRate, time: video.currentTime,
    captions: track?.mode === 'showing',
  };
}

export async function playbackStatus(player) {
  return player.evaluate(video => {
    const state = video.watchbotPlayback;
    if (!state || video.ended || video.error || document.fullscreenElement !== video) return null;
    return {
      time: video.currentTime, paused: video.paused, manual: state.hold || state.manual,
      ready: !video.seeking && video.readyState >= 3, muted: video.muted || !video.volume,
    };
  }, undefined, { timeout: 2000 });
}

export async function controlPlayback(page, player, result, action) {
  await checkPage(page, new URL(result.url));
  if (action === 'captions' || action === 'nocaptions') {
    return player.evaluate(setCaptions, action === 'captions', { timeout: 10_000 });
  }
  return player.evaluate(async (video, action) => {
    const state = video.watchbotPlayback;
    if (!state || video.ended || video.error || document.fullscreenElement !== video) {
      throw new Error('The active player is unavailable.');
    }
    switch (action) {
      case 'pause':
        // A Discord command has no trusted input event in the playback browser.
        state.hold = true;
        video.pause();
        break;
      case 'play': {
        const held = state.hold;
        state.hold = false;
        try {
          await state.play(5000);
        } catch (error) {
          state.hold = held;
          if (held) video.pause();
          throw error;
        }
        break;
      }
      case 'back':
      case 'skip': {
        const { duration, currentTime } = video;
        if (!Number.isFinite(duration) || duration <= 0) throw new Error('Cannot seek this title.');
        if (action === 'back') {
          video.currentTime = Math.max(0, currentTime - 15);
          break;
        }
        // Stay just before the end so skipping a paused title does not end the stream.
        const last = Math.max(currentTime, duration - 0.1);
        video.currentTime = Math.min(currentTime + 15, last);
        break;
      }
      case 'double':
      case 'normal':
        video.playbackRate = action === 'double' ? 2 : 1;
        break;
      default:
        throw new Error('Unknown playback control.');
    }
    return { paused: video.paused, rate: video.playbackRate, time: video.currentTime };
  }, action, { timeout: 2000 });
}

export async function recoverPlayback(page, player, result) {
  await checkPage(page, new URL(result.url));
  return player.evaluate(async video => {
    const state = video.watchbotPlayback;
    if (!state || state.hold || state.manual || !video.paused || video.ended || video.error || video.seeking ||
        video.readyState < 3 || document.fullscreenElement !== video || document.hidden ||
        performance.now() - state.lastInput < 1500) return false;
    return state.play(1500).then(() => !video.paused, () => false);
  }, undefined, { timeout: 2000 });
}
