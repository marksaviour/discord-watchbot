import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWatch } from '../watch.mjs';

const owner = { user: { id: '111111111111111111' } };
const viewer = { user: { id: '222222222222222222' } };
const film = { kind: 'movie', title: 'Arrival', year: '2016' };

function buttonId(panel, action) {
  const customId = `watch:${action}:${panel.sessionId}`;
  assert.ok(panel.body.components.some(row => row.components.some(button => button.custom_id === customId)), customId);
  return customId;
}

function fixture() {
  let sequence = 444444444444444444n;
  const nextId = () => String(++sequence);
  const panels = [];
  const actions = [];
  const playback = { paused: false, rate: 1, time: 0 };
  const host = {
    async search() { return [film]; },
    async start() {
      actions.push('start');
      return { width: 1920, height: 1080, setting: '720p/30 fps' };
    },
    async control(action) {
      actions.push(action);
      if (action === 'pause') playback.paused = true;
      if (action === 'play') playback.paused = false;
      if (action === 'double') playback.rate = 2;
      if (action === 'normal') playback.rate = 1;
      if (action === 'back') playback.time = Math.max(0, playback.time - 15);
      if (action === 'skip') playback.time += 15;
      if (action === 'captions' || action === 'nocaptions') return { ...playback, captions: action === 'captions' };
      return { ...playback };
    },
    async isPlaying() { return true; },
    async stop() { actions.push('stop'); },
  };
  const bot = createWatch(host, '333333333333333333', async panel => {
    const id = panel.messageId ?? nextId();
    panels.push({ ...structuredClone(panel), id });
    return id;
  });

  async function request() {
    const id = nextId();
    const prompt = await bot.handle({
      id, member: owner, type: 2,
      data: { type: 1, name: 'watch', options: [{ name: 'title', value: film.title }] },
    });
    const confirm = {
      id: nextId(), member: owner, type: 3,
      data: { component_type: 2, custom_id: `watch:confirm:${id}` },
    };
    return { prompt, confirm };
  }

  async function start() {
    const { confirm } = await request();
    await bot.handle(confirm);
    return panels.at(-1);
  }

  function click(action, panel = panels.at(-1)) {
    return {
      id: nextId(), member: viewer, type: 3, message: { id: panel.id },
      data: { component_type: 2, custom_id: buttonId(panel, action) },
    };
  }
  return { bot, host, actions, panels, request, start, click };
}

test('only a successful private confirmation publishes the shared controls', async () => {
  const { bot, panels, actions, request } = fixture();
  const { prompt, confirm } = await request();
  assert.match(prompt.content, /Arrival/);
  assert.ok(prompt.components[0].components.some(b => b.custom_id === confirm.data.custom_id));
  await bot.handle({ ...confirm, id: '555555555555555555', member: viewer });
  assert.deepEqual(panels, []);
  assert.deepEqual(actions, []);
  await bot.handle(confirm);
  assert.deepEqual(actions, ['start']);
  assert.equal(panels.length, 1);
  assert.equal(panels[0].messageId, undefined);
  assert.equal(panels[0].sessionId, confirm.id);
  assert.match(panels[0].body.content, /Arrival/);
  for (const action of ['pause', 'play', 'back', 'skip', 'double', 'captions', 'stop']) buttonId(panels[0], action);
});

test('a failed stream start leaves the shared channel clear', async () => {
  const { host, bot, panels, start } = fixture();
  host.start = async () => { throw new Error('Playback failed'); };
  await assert.rejects(start(), /Playback failed/);
  assert.deepEqual(panels, []);
  assert.equal(bot.active, false);
});

test('a later /watch links a second member to the current shared panel', async () => {
  const { bot, panels, start } = fixture();
  const first = await start();
  const result = await bot.handle({
    guild_id: '888888888888888888', channel_id: '777777777777777777',
    member: viewer, type: 2, data: { name: 'watch' },
  });
  assert.ok(result.content.includes(`https://discord.com/channels/888888888888888888/777777777777777777/${first.id}`));
  assert.equal(panels.length, 1);
  assert.deepEqual(first.body.components.map(row => row.components.map(b => b.label)), [
    ['Pause', 'Play', 'Back 15s', 'Skip 15s'], ['2×', 'Show captions', 'Stop'],
  ]);
});

test('another member can toggle playback and speed on the same panel', async () => {
  const { bot, panels, actions, start, click } = fixture();
  const first = await start();
  for (const [action, nextAction] of [['pause', 'play'], ['play', 'pause'], ['double', 'normal'], ['normal', 'double']]) {
    const previous = panels.at(-1);
    await bot.handle(click(action));
    const update = panels.at(-1);
    assert.equal(update.messageId, first.id);
    assert.equal(update.sessionId, first.sessionId);
    assert.match(update.body.content, /Arrival/);
    assert.notEqual(update.body.content, previous.body.content);
    buttonId(update, nextAction);
  }
  assert.deepEqual(actions, ['start', 'pause', 'play', 'double', 'normal']);
});

test('a viewer can show and hide English captions for everyone without changing playback', async () => {
  const { bot, actions, panels, start, click } = fixture();
  const first = await start();
  assert.match(first.body.content, /English captions off/);
  for (const action of ['pause', 'double', 'skip']) await bot.handle(click(action));
  const show = click('captions');
  assert.equal(await bot.handle(show), undefined);
  const enabled = panels.at(-1);
  assert.equal(enabled.messageId, first.id);
  assert.match(enabled.body.content, /Paused at 00:15 .*2×.*English captions on/);
  assert.equal(enabled.body.components[1].components[1].label, 'Hide captions');
  await bot.handle(structuredClone(show));
  assert.equal(panels.at(-1), enabled);
  await bot.handle(click('skip'));
  assert.match(panels.at(-1).body.content, /Paused at 00:30 .*English captions on/);
  assert.equal(await bot.handle(click('nocaptions')), undefined);
  assert.match(panels.at(-1).body.content, /Paused at 00:30 .*2×.*English captions off/);
  buttonId(panels.at(-1), 'captions');
  assert.deepEqual(actions, ['start', 'pause', 'double', 'skip', 'captions', 'skip', 'nocaptions']);
});

test('unavailable English captions leave the stream active and the panel ready for a retry', async () => {
  const { bot, host, panels, start, click } = fixture();
  const first = await start();
  const control = host.control;
  host.control = async () => ({ paused: false, rate: 1, time: 12, captions: false });
  const reply = await bot.handle(click('captions'));
  assert.match(reply.content, /English captions are unavailable/);
  assert.equal(bot.active, true);
  assert.equal(panels.at(-1).messageId, first.id);
  assert.match(panels.at(-1).body.content, /Playing at 00:12 .*English captions off/);
  buttonId(panels.at(-1), 'captions');
  host.control = control;
  await bot.handle(click('captions'));
  assert.match(panels.at(-1).body.content, /English captions on/);
});

test('the first panel reflects the caption state reported by the host for each stream', async () => {
  const { bot, host, start, click } = fixture();
  const original = host.start;
  host.start = async () => ({ ...await original(), captions: true });
  const enabled = await start();
  assert.match(enabled.body.content, /English captions on/);
  buttonId(enabled, 'nocaptions');
  await bot.handle(click('stop'));
  host.start = original;
  const current = await start();
  assert.match(current.body.content, /English captions off/);
  assert.match((await bot.handle(click('nocaptions', enabled))).content, /stream has ended/);
});

test('redelivery of a skip advances once while a new click advances again', async () => {
  const { bot, actions, panels, start, click } = fixture();
  await start();
  await bot.handle(click('pause'));
  const skip = click('skip');
  await bot.handle(skip);
  const firstSeek = panels.at(-1);
  assert.match(firstSeek.body.content, /00:15/);
  await bot.handle(structuredClone(skip));
  assert.equal(panels.at(-1), firstSeek);
  await bot.handle(click('skip'));
  assert.match(panels.at(-1).body.content, /00:30/);
  assert.deepEqual(actions, ['start', 'pause', 'skip', 'skip']);
});

test('two skips while playing edit one panel to the cumulative position', async () => {
  const { bot, panels, actions, start, click } = fixture();
  const first = await start();
  assert.match(first.body.content, /Playing at 00:00/);
  assert.equal(await bot.handle(click('skip')), undefined);
  assert.equal(await bot.handle(click('skip')), undefined);
  assert.equal(panels.length, 3);
  assert.deepEqual(panels.slice(1).map(update => update.messageId), [first.id, first.id]);
  assert.match(panels[1].body.content, /Playing at 00:15/);
  assert.match(panels[2].body.content, /Playing at 00:30/);
  assert.deepEqual(actions, ['start', 'skip', 'skip']);
});

test('another member can rewind a paused stream once per click at double speed', async () => {
  const { bot, actions, panels, start, click } = fixture();
  const first = await start();
  for (const action of ['pause', 'double', 'skip', 'skip']) await bot.handle(click(action));
  const back = click('back');
  const reply = await bot.handle(back);
  assert.equal(reply, undefined);
  await bot.handle(structuredClone(back));
  assert.equal(panels.at(-1).messageId, first.id);
  assert.match(panels.at(-1).body.content, /Paused at 00:15/);
  await bot.handle(click('back'));
  assert.match(panels.at(-1).body.content, /Paused at 00:00/);
  assert.deepEqual(actions, ['start', 'pause', 'double', 'skip', 'skip', 'back', 'back']);
});

test('both the confirmation ID and panel message ID must match the running stream', async () => {
  const { bot, panels, actions, start, click } = fixture();
  const old = await start();
  await bot.handle(click('stop'));
  const current = await start();
  const stale = click('stop', old);
  await bot.handle(stale);
  await bot.handle({ ...click('stop', old), message: { id: current.id } });
  await bot.handle({ ...click('stop', current), message: { id: old.id } });
  assert.deepEqual(actions, ['start', 'stop', 'start']);
  assert.equal(bot.active, true);
  assert.equal(panels.at(-1).id, current.id);
});

test('a viewer can use the shared Stop button while /stop remains restricted', async () => {
  const { bot, panels, actions, start, click } = fixture();
  const first = await start();
  await bot.handle({ member: viewer, type: 2, data: { type: 1, name: 'stop' } });
  assert.equal(bot.active, true);
  await bot.handle(click('stop'));
  assert.equal(bot.active, false);
  assert.deepEqual(actions, ['start', 'stop']);
  assert.equal(panels.at(-1).messageId, first.id);
  assert.deepEqual(panels.at(-1).body.components, []);
});

test('natural playback completion removes the buttons from the original message once', async () => {
  const { bot, panels, host, actions, start } = fixture();
  const first = await start();
  host.isPlaying = async () => false;
  await bot.check();
  await bot.check();
  assert.equal(bot.active, false);
  assert.deepEqual(actions, ['start', 'stop']);
  assert.equal(panels.length, 2);
  assert.equal(panels.at(-1).messageId, first.id);
  assert.deepEqual(panels.at(-1).body.components, []);
});
