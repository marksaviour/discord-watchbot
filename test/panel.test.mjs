import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { createPanelSender } from '../discord.mjs';
import { createWatch } from '../watch.mjs';

const application = '111111111111111111';
const textChannel = '222222222222222222';
const sessionId = '333333333333333333';
const messageId = '444444444444444444';
const message = { id: messageId, channel_id: textChannel, author: { id: application } };
const body = { content: 'Test playback', components: [{ type: 1 }] };

function fixture(t, request) {
  const credentials = t.mock.method(SSMClient.prototype, 'send', async () => ({
    Parameter: { Value: 'fixture-only' },
  }));
  const send = createPanelSender({ application, textChannel }, request);
  return { send, credentials };
}

test('one bot message remains editable beyond the original private interaction', async t => {
  const calls = [];
  const { send, credentials } = fixture(t, async (url, options) => {
    calls.push({ url, options });
    return Response.json(message);
  });
  const id = await send({ sessionId, body });
  assert.equal(id, messageId);
  await send({ sessionId, messageId: id, body: { content: 'Ended', components: [] } });
  const endpoint = `https://discord.com/api/v10/channels/${textChannel}/messages`;
  assert.deepEqual(calls.map(c => [c.url, c.options.method]), [
    [endpoint, 'POST'], [endpoint + '/' + messageId, 'PATCH'],
  ]);
  assert.equal(credentials.mock.callCount(), 1);
  for (const { options } of calls) {
    assert.equal(options.headers.Authorization, 'Bot fixture-only');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body).allowed_mentions, { parse: [] });
    assert.doesNotMatch(options.body, /fixture-only/);
  }
  const created = JSON.parse(calls[0].options.body);
  assert.equal(created.nonce, sessionId);
  assert.equal(created.enforce_nonce, true);
  assert.equal(created.flags & 64, 0);
  const edited = JSON.parse(calls[1].options.body);
  assert.equal(edited.nonce, undefined);
  assert.deepEqual(edited.components, []);
});

test('ambiguous delivery retries use one nonce and reject a foreign message', async t => {
  const payloads = [];
  const { send } = fixture(t, async (_, { body }) => {
    payloads.push(JSON.parse(body));
    if (payloads.length === 1) throw new Error('dropped response');
    return Response.json({ ...message, channel_id: 'other' });
  });
  await assert.rejects(send({ sessionId, body }), /Unexpected playback panel/);
  assert.deepEqual(payloads.map(p => p.nonce), [sessionId, sessionId]);
  await assert.rejects(send({ sessionId, messageId: 'other/channel', body }), /Invalid/);
  assert.equal(payloads.length, 2);
});

test('a failed panel post retries without replaying the film or leaking the error', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const warning = t.mock.method(console, 'warn', () => {});
  const { send } = fixture(t, async () => Response.json(message));
  const start = t.mock.fn(async () => ({ width: 1920, height: 1080, setting: '720p/30 fps' }));
  const post = t.mock.fn(send);
  post.mock.mockImplementationOnce(async () => { throw new Error('sensitive URL'); });
  const bot = createWatch({
    search: async () => [{ title: 'Test', kind: 'movie' }],
    start, stop: async () => {}, isPlaying: async () => true,
  }, 'voice', post);
  const member = { user: { id: 'viewer' } };
  await bot.handle({ id: '1', member, data: { name: 'watch', options: [{ name: 'title', value: 'Test' }] } });
  const reply = await bot.handle({ id: sessionId, member, data: { custom_id: 'watch:confirm:1' } });
  assert.equal(bot.active, true);
  assert.match(reply.content, /controls are unavailable/);
  assert.doesNotMatch(reply.content + warning.mock.calls[0].arguments.join(), /sensitive URL/);
  t.mock.timers.tick(15_000);
  await bot.check();
  await bot.check();
  assert.equal(start.mock.callCount(), 1);
  assert.equal(post.mock.callCount(), 2);
  assert.equal(post.mock.calls[1].arguments[0].sessionId, sessionId);
});
