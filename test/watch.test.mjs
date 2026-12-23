import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWatch, watchErrorReply } from '../watch.mjs';

const film = { kind: 'movie', title: 'Arrival', year: '2016' };
const series = { kind: 'series', title: 'The Wire' };
const member = { user: { id: 'viewer' } };
const other = { user: { id: 'other' } };
const watch = {
  id: '1', member,
  data: { name: 'watch', options: [
    { name: 'title', value: '  Arrival ' }, { name: 'episode', value: 3 },
  ] },
};
const click = (action, id = '1') => ({
  id: '2', member, data: { custom_id: `watch:${action}:${id}` },
});

function setup() {
  const events = [];
  const host = {
    async search(query) {
      events.push(query);
      return [film, series];
    },
    async start(result, selection) {
      events.push({ result, selection });
      return { width: 1920, height: 1080, setting: '720p/30 fps' };
    },
    async isPlaying() { return false; },
    async stop() { events.push('stop'); },
  };
  return { bot: createWatch(host, 'voice'), events, host };
}

test('a MovieBoxPro link resolves one film and waits for title confirmation', async () => {
  const { bot, host, events } = setup();
  const url = 'https://www.movieboxpro.app/movie/11';
  const result = { ...film, url };
  host.lookup = async value => {
    events.push({ lookup: value });
    return result;
  };
  const command = { ...watch, data: { name: 'watch', options: [
    { name: 'link', value: `  ${url}  ` },
  ] } };
  const confirmation = await bot.handle(command);
  assert.match(confirmation.content, /Arrival.*2016.*Film/);
  assert.deepEqual(events, [{ lookup: url }]);
  assert.ok(confirmation.components[0].components.some(button => button.label === 'Confirm'));
  assert.ok(!confirmation.components[0].components.some(button => button.label === 'Next match'));
  assert.match((await bot.handle(click('confirm'))).content, /Streaming.*Arrival/);
  assert.deepEqual(events[1], { result, selection: { season: 1, episode: 1 } });
});

test('series links use linked episode unless slash options override it', async () => {
  const url = 'https://www.movieboxpro.app/tvshow/22?season=2&episode=3';
  for (const [options, expected] of [
    [[], { season: 2, episode: 3 }],
    [[{ name: 'season', value: 4 }, { name: 'episode', value: 5 }], { season: 4, episode: 5 }],
  ]) {
    const { bot, host, events } = setup();
    const result = { ...series, url: 'https://www.movieboxpro.app/tvshow/22', season: 2, episode: 3 };
    host.lookup = async () => result;
    const command = { ...watch, data: { name: 'watch', options: [
      { name: 'link', value: url }, ...options,
    ] } };
    assert.match((await bot.handle(command)).content, new RegExp(`The Wire.*S${expected.season} E${expected.episode}`));
    await bot.handle(click('confirm'));
    assert.deepEqual(events, [{ result, selection: expected }]);
  }
});

test('link input rejects missing, conflicting and invalid values before confirmation', async () => {
  const { bot, host, events } = setup();
  host.lookup = async value => {
    events.push({ lookup: value });
    return null;
  };
  const command = options => ({ ...watch, data: { name: 'watch', options } });
  assert.match((await bot.handle(command([]))).content, /name or MovieBoxPro link/);
  assert.match((await bot.handle(command([
    { name: 'title', value: 'Arrival' }, { name: 'link', value: 'https://example.test/secret' },
  ]))).content, /either a title or a MovieBoxPro link/);
  const invalid = await bot.handle(command([{ name: 'link', value: 'https://example.test/secret' }]));
  assert.match(invalid.content, /valid MovieBoxPro film or series page link/);
  assert.doesNotMatch(invalid.content, /example|secret/);
  assert.deepEqual(events, [{ lookup: 'https://example.test/secret' }]);
});

test('a missing streaming credential on confirmation directs the user to a server administrator', () => {
  const data = click('confirm', '123456789012345678').data;
  const { content } = watchErrorReply(data, 'ParameterNotFound');
  assert.match(content, /streaming credential is missing/);
  assert.match(content, /server administrator must configure it/);
  assert.doesNotMatch(content, /\d|ParameterNotFound|token|password|sign.in/i);
});

test('unrelated errors and search failures keep generic replies', () => {
  const stream = watchErrorReply(click('confirm').data, 'AccessDeniedException');
  const search = watchErrorReply(watch.data, 'ParameterNotFound');
  assert.match(stream.content, /Could not complete stream setup/);
  assert.match(search.content, /Could not complete title search/);
  for (const { content } of [stream, search]) {
    assert.doesNotMatch(content, /credential|AccessDenied|ParameterNotFound|token|password|sign.in/i);
  }
});

test('link lookup failures use a fixed reply without exposing the URL', () => {
  const data = { name: 'watch', options: [
    { name: 'link', value: 'https://www.movieboxpro.app/movie/11?private=secret' },
  ] };
  const { content } = watchErrorReply(data, new Error('Failed to load private URL secret'));
  assert.equal(content, 'Could not read that MovieBoxPro link. Check the playback browser sign-in and try again.');
  assert.doesNotMatch(content, /private|secret|movie\/11/i);
});

test('confirmations identify the failed setup step without disclosing exception details', () => {
  const data = click('confirm').data;
  for (const [streamStage, expected] of [
    ['Discord sign-in', /Discord desktop sign-in/],
    ['voice credential lookup', /load the bot’s streaming credential/],
    ['MovieBoxPro player preparation', /prepare the MovieBoxPro player/],
    ['fullscreen setup', /fullscreen/],
    ['voice connection', /voice connection/],
    ['playback', /resume playback/],
  ]) {
    const error = { streamStage, name: 'TimeoutError', message: 'private URL 123456789' };
    const { content } = watchErrorReply(data, error);
    assert.match(content, expected);
    assert.doesNotMatch(content, /private|123456789|TimeoutError/);
  }
});

test('screen sharing details come only from known steps and distinguish verification', () => {
  const data = click('confirm').data;
  for (const [shareStage, expected] of [
    ['picker', /screen sharing controls/],
    ['window', /select the player window/],
    ['quality', /stream quality/],
    ['audio', /shared audio/],
    ['go-live', /Go Live/],
    ['verification', /verify the Discord stream/],
    ['private URL 123456789', /Discord couldn’t share the player window/],
    ['constructor', /Discord couldn’t share the player window/],
  ]) {
    const error = { streamStage: 'screen sharing', shareStage, name: 'TimeoutError' };
    const { content } = watchErrorReply(data, error);
    assert.match(content, /MovieBoxPro prepared the video/);
    assert.match(content, expected);
    assert.doesNotMatch(content, /private|123456789|TimeoutError|disconnected|no stream/i);
  }
});

test('unknown stages and search errors stay generic even with sharing metadata', () => {
  const error = { streamStage: 'private URL 123456789', shareStage: 'quality' };
  assert.deepEqual(watchErrorReply(click('confirm').data, error),
    watchErrorReply(click('confirm').data, 'Error'));
  error.streamStage = 'screen sharing';
  assert.deepEqual(watchErrorReply(watch.data, error), watchErrorReply(watch.data, 'Error'));
});

test('only a valid confirmation clears the buttons and delivers progress before playback', async () => {
  const { bot, events } = setup();
  const updates = [];
  const delivery = Promise.withResolvers();
  const progress = update => {
    updates.push(update);
    return delivery.promise;
  };
  await bot.handle(watch, progress);
  await bot.handle(click('next'), progress);
  await bot.handle(click('confirm'), progress);
  await bot.handle({ ...click('confirm', '2'), member: other }, progress);
  assert.deepEqual(updates, []);

  const result = bot.handle(click('confirm', '2'), progress);
  assert.equal(updates.length, 1);
  assert.match(updates[0].content, /Preparing your stream in <#voice>.*\n.*The Wire.*S1 E3/);
  assert.deepEqual(updates[0].components, []);
  assert.deepEqual(events, ['Arrival']);
  delivery.resolve();
  assert.match((await result).content, /Streaming.*The Wire/);
  await bot.handle(click('confirm', '2'), progress);
  assert.equal(updates.length, 1);
});

test('a failed progress edit neither interrupts setup nor hides the final error', async t => {
  const { bot, host } = setup();
  const warnings = [];
  t.mock.method(console, 'warn', line => warnings.push(line));
  const progress = async () => { throw new Error('private webhook URL'); };
  await bot.handle(watch);
  assert.match((await bot.handle(click('confirm'), progress)).content, /Streaming.*Arrival/);
  await bot.stop();
  host.start = async () => { throw new Error('Playback unavailable'); };
  await bot.handle(watch);
  await assert.rejects(bot.handle(click('confirm'), progress), /Playback unavailable/);
  assert.equal(bot.active, false);
  assert.equal(warnings.length, 2);
  assert.doesNotMatch(warnings.join(' '), /private webhook URL/);
});

test('confirmation reports the selected Discord setting separately from the source', async () => {
  const { bot } = setup();
  await bot.handle(watch);
  const result = await bot.handle(click('confirm'));
  assert.match(result.content, /Source 1920×1080 · Discord setting 720p\/30 fps/);
  assert.doesNotMatch(result.content, /1080p\/60/);
});

test('only the requester can confirm the displayed title and episode once', async () => {
  const { bot, events } = setup();
  assert.match((await bot.handle(watch)).content, /Arrival.*2016/);
  assert.match((await bot.handle(click('next'))).content, /The Wire.*S1 E3/);
  await bot.handle({ ...click('confirm', '2'), member: other });
  await bot.handle(click('confirm'));
  assert.deepEqual(events, ['Arrival']);
  assert.match((await bot.handle(click('confirm', '2'))).content, /Streaming.*The Wire/);
  await bot.handle(click('confirm', '2'));
  await bot.handle({ ...watch, member: other });
  assert.deepEqual(events, ['Arrival', { result: series, selection: { season: 1, episode: 3 } }]);
  assert.equal(bot.active, true);
  await bot.check();
  assert.equal(events.at(-1), 'stop');
  assert.equal(bot.active, false);
});

test('rapid clicks on a previous match preserve the displayed confirmation buttons', async () => {
  const { bot, events } = setup();
  await bot.handle(watch);
  const current = await bot.handle(click('next'));
  for (const action of ['next', 'confirm', 'cancel']) {
    assert.deepEqual(await bot.handle({ ...click(action), id: '3' }), current);
  }
  assert.deepEqual(events, ['Arrival']);
  assert.match((await bot.handle(click('confirm', '2'))).content, /Streaming.*The Wire/);
});

test('a cancelled or expired selection never starts a stream', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { bot, events } = setup();
  await bot.handle(watch);
  await bot.handle(click('cancel'));
  await bot.handle(click('confirm'));
  await bot.handle(watch);
  t.mock.timers.tick(300_000);
  await bot.handle(click('confirm'));
  assert.deepEqual(events, ['Arrival', 'Arrival']);
});

test('failed setup releases the host and only the requester or admin can stop playback', async () => {
  const { bot, host, events } = setup();
  await bot.handle(watch);
  const start = host.start;
  host.start = async () => { throw new Error('Playback unavailable'); };
  await assert.rejects(bot.handle(click('confirm')), /unavailable/);
  assert.equal(bot.active, false);
  host.start = start;
  await bot.handle(watch);
  await bot.handle(click('confirm'));
  await bot.handle({ member: other, data: { name: 'stop' } });
  assert.equal(bot.active, true);
  await bot.handle({ member, data: { name: 'stop' } });
  assert.equal(events.at(-1), 'stop');
  await bot.handle(watch);
  await bot.handle(click('confirm'));
  await bot.handle({ member: { ...other, permissions: '8' }, data: { name: 'stop' } });
  assert.equal(bot.active, false);
});
