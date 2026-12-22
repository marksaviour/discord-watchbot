import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { chromium } from 'playwright-core';
import { beginPlayback, controlPlayback, playbackStatus, prepare, recoverPlayback, search } from '../moviebox.mjs';

const origin = 'https://www.movieboxpro.app';
const movie = { title: 'Arrival', kind: 'movie', url: origin + '/movie/11' };
const series = { title: 'The Wire', kind: 'series', url: origin + '/tvshow/22' };

// Record a short fixture in Chromium so the test exercises real decoding and seeking.
const player = `
  <video muted></video>
  <script>
    const canvas = document.createElement('canvas');
    const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    let frame = 0;
    const draw = setInterval(() => {
      const context = canvas.getContext('2d');
      context.fillStyle = frame++ % 2 ? 'blue' : 'green';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }, 50);
    // Wait for encoded data so a slow browser cannot hand the player an empty file.
    recorder.ondataavailable = event => {
      if (event.data.size) chunks.push(event.data);
      if (chunks.length >= 2 && recorder.state === 'recording') recorder.stop();
    };
    recorder.onstop = () => {
      clearInterval(draw);
      const clip = new Blob(chunks, { type: 'video/webm' });
      document.querySelector('video').src = URL.createObjectURL(clip);
    };
    recorder.start(200);
  </script>`;

describe('MovieBoxPro browser UI', { skip: !process.env.CHROME_PATH }, () => {
  let browser, page;
  before(async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  });
  after(async () => browser?.close());
  beforeEach(async () => {
    page = await browser.newPage();
    await page.route('**/*', route => route.abort());
  });
  afterEach(async () => page?.close());

  function mock(path, body) {
    return page.route(origin + path, route => route.fulfill({ contentType: 'text/html', body }));
  }

  test('encodes the query, keeps unique same-site titles and limits choices', async () => {
    await mock('/index/search?word=A%26B+%231', `
      <div class="search_info">
        <a href="https://other.test/movie/1">Offsite</a>
        <a href="/movie/11?play=1"><b class="name">Arrival</b> (2016)</a>
        <a href="/movie/11">Duplicate</a>
        <a href="/tvshow/22" title="The Wire">Series</a>
        <a href="/movie/12">Title 3</a>
        <a href="/movie/13">Title 4</a>
        <a href="/movie/14">Title 5</a>
        <a href="/movie/15">Title 6</a>
      </div>`);
    const results = await search(page, 'A&B #1');
    assert.equal(results.length, 5);
    assert.deepEqual(results[0], { ...movie, year: '2016' });
    assert.deepEqual(results[1], series);
  });

  test('distinguishes empty results from a login gate', async () => {
    await mock('/index/search?word=empty', '<div class="search_info">No results</div>');
    assert.deepEqual(await search(page, 'empty'), []);
    await mock('/index/search?word=login', '<button class="login_btn">Sign In</button>');
    await assert.rejects(search(page, 'login'), /Sign in/);
  });

  test('rejects unexpected links and invalid episode input before navigating', async () => {
    await assert.rejects(prepare(page, { ...movie, url: origin + '.other.test/movie/1' }), /Invalid/);
    await assert.rejects(prepare(page, series, { episode: 0 }), /positive/);
    assert.equal(page.url(), 'about:blank');
  });

  test('rejects an unexpected title before interacting with the player', async () => {
    await mock('/movie/11', `
      <script>history.replaceState(null, '', '/movie/12')</script>
      <button class="start_app">Play</button>`);
    await assert.rejects(prepare(page, movie), /Unexpected MovieBoxPro/);
  });

  async function livePlayer() {
    await mock('/movie/11', '<video muted></video>');
    await page.goto(movie.url);
    const video = page.locator('video');
    await video.evaluate(v => {
      const canvas = document.createElement('canvas');
      const c = canvas.getContext('2d');
      setInterval(() => c.fillRect(0, 0, canvas.width, canvas.height), 50);
      v.srcObject = canvas.captureStream(20);
      Object.defineProperty(document, 'fullscreenElement', { value: v, configurable: true });
    });
    await beginPlayback(video);
    return video;
  }

  test('recovers a paused fullscreen player without seeking or overriding a manual pause', async () => {
    const video = await livePlayer();
    assert.equal((await playbackStatus(video)).muted, false);
    await video.evaluate(v => v.pause());
    assert.equal((await playbackStatus(video)).paused, true);
    assert.equal(await recoverPlayback(page, video, movie), true);
    assert.equal((await playbackStatus(video)).paused, false);
    await video.evaluate(v => document.addEventListener('keydown', () => v.pause(), { once: true }));
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('video').watchbotPlayback.manual);
    assert.equal((await playbackStatus(video)).manual, true);
    assert.equal(await recoverPlayback(page, video, movie), false);
    assert.equal((await playbackStatus(video)).paused, true);
  });

  test('a Discord pause holds through recovery and site playback until explicitly resumed', async () => {
    const video = await livePlayer();
    const control = action => controlPlayback(page, video, movie, action);
    await assert.rejects(control('skip'), /Cannot seek/);
    await assert.rejects(control('back'), /Cannot seek/);
    assert.equal((await control('pause')).paused, true);
    assert.equal(await recoverPlayback(page, video, movie), false);
    await video.evaluate(v => v.play().catch(() => {}));
    await page.waitForFunction(() => document.querySelector('video').paused);
    assert.equal((await playbackStatus(video)).manual, true);
    assert.equal((await control('play')).paused, false);
    await video.evaluate(v => v.pause());
    assert.equal(await recoverPlayback(page, video, movie), true);
    await video.evaluate(() => { delete document.fullscreenElement; });
    await assert.rejects(control('double'), /unavailable/);
  });

  test('never resumes after an access prompt, an ended title or loss of fullscreen', async () => {
    const video = await livePlayer();
    await video.evaluate(v => {
      v.pause();
      document.body.insertAdjacentHTML('beforeend', '<button class="login_btn">Sign in</button>');
    });
    await assert.rejects(recoverPlayback(page, video, movie), /Sign in/);
    await video.evaluate(v => {
      document.querySelector('.login_btn').remove();
      Object.defineProperty(v, 'ended', { value: true, configurable: true });
    });
    assert.equal(await playbackStatus(video), null);
    assert.equal(await recoverPlayback(page, video, movie), false);
    await video.evaluate(v => { delete v.ended; delete document.fullscreenElement; });
    assert.equal(await playbackStatus(video), null);
    assert.equal(await recoverPlayback(page, video, movie), false);
  });

  test('prefers 1080p and leaves a decoded video paused at the start', async () => {
    await mock('/movie/11', `
      <button class="start_app" onclick="picker.hidden=false">Play</button>
      <ul class="sidebarbg2" id="picker" hidden>
        <li class="play" onclick="document.querySelector('iframe').src='/sd'">480p</li>
        <li class="play" onclick="document.querySelector('iframe').src='/player'">1080p</li>
      </ul>
      <iframe></iframe>`);
    await mock('/player', player);
    const video = await prepare(page, movie);
    assert.deepEqual(await video.evaluate(v => [v.paused, v.muted, v.currentTime, v.videoWidth]),
      [true, true, 0, 300]);
  });

  test('selects the requested episode, defaulting to the first', async () => {
    for (const [season, episode] of [[1, 1], [2, 3]]) {
      await mock('/tvshow/22?season=' + season, `
        <button class="start_app">Resume another episode</button>
        <button class="start_app_episode" season="${season}" episode="${episode}"
          onclick="document.querySelector('video').hidden=false">Watch</button>
        ${player.replace('<video muted>', '<video hidden muted>')}`);
      const selection = season === 1 ? undefined : { season, episode };
      const video = await prepare(page, series, selection);
      assert.equal(await video.evaluate(v => v.paused), true);
    }
  });
});
