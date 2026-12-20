import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { createHandler } from '../infra/interaction.cjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const env = {
  PUBLIC_KEY: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex'),
  APPLICATION_ID: '111111111111111111',
  GUILD_ID: '222222222222222222',
  TEXT_CHANNEL_ID: '333333333333333333',
  QUEUE_URL: 'https://sqs.example/watchbot.fifo',
  INSTANCE_ID: 'i-abc',
};
const watch = {
  application_id: env.APPLICATION_ID,
  guild_id: env.GUILD_ID,
  channel_id: env.TEXT_CHANNEL_ID,
  id: '444444444444444444',
  token: 'test-token',
  type: 2,
  data: { type: 1, name: 'watch', options: [{ name: 'title', value: 'Amélie' }] },
};
const schedule = { source: 'aws.events', 'detail-type': 'Scheduled Event' };

function signed(interaction, age = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const body = JSON.stringify(interaction, null, 2);
  return {
    body,
    headers: {
      'x-signature-timestamp': timestamp,
      'x-signature-ed25519': sign(null, Buffer.from(timestamp + body), privateKey).toString('hex'),
    },
  };
}

function fixture({ state = 'stopped', depth = 0, failQueue = false } = {}) {
  const calls = [];
  const sqs = {
    async send(command) {
      calls.push(command);
      if (failQueue) throw new Error('Queue unavailable');
      return { Attributes: { ApproximateNumberOfMessages: String(depth) } };
    },
  };
  const ec2 = {
    async send(command) {
      calls.push(command);
      return { Reservations: [{ Instances: [{ State: { Name: state } }] }] };
    },
  };
  return { handle: createHandler(env, sqs, ec2), calls };
}

test('responds only to a fresh Discord signature over the original bytes', async () => {
  const { handle, calls } = fixture();
  const ping = signed({ type: 1 });
  assert.deepEqual(JSON.parse((await handle(ping)).body), { type: 1 });
  for (const invalid of [{}, { ...ping, body: ping.body + ' ' }, signed(watch, 80),
    signed(watch, -80), { body: JSON.stringify(schedule) }]) {
    assert.equal((await handle(invalid)).statusCode, 401);
  }
  assert.deepEqual(calls, []);
});

test('queues /watch with FIFO deduplication, then starts a stopped worker', async () => {
  const { handle, calls } = fixture();
  const event = signed(watch);
  const response = await handle({
    ...event, isBase64Encoded: true, body: Buffer.from(event.body).toString('base64'),
  });
  assert.deepEqual(JSON.parse(response.body), { type: 5, data: { flags: 64 } });
  assert.deepEqual(calls.map(c => c.constructor.name),
    ['SendMessageCommand', 'DescribeInstancesCommand', 'StartInstancesCommand']);
  assert.deepEqual(calls[0].input, {
    QueueUrl: env.QUEUE_URL, MessageBody: event.body, MessageGroupId: 'watchbot',
    MessageDeduplicationId: watch.id,
  });
  assert.deepEqual(calls[2].input, { InstanceIds: [env.INSTANCE_ID] });
});

test('only a running host receives /stop or a selection from an existing session', async () => {
  const stop = signed({ ...watch, data: { type: 1, name: 'stop' } });
  const button = signed({ ...watch, type: 3, data: { component_type: 2, custom_id: `watch:confirm:${watch.id}` } });
  for (const event of [stop, button]) {
    for (const state of ['stopped', 'stopping']) {
      const { handle, calls } = fixture({ state });
      assert.equal(JSON.parse((await handle(event)).body).type, 4);
      assert.deepEqual(calls.map(c => c.constructor.name), ['DescribeInstancesCommand']);
    }
    const running = fixture({ state: 'running' });
    const response = await running.handle(event);
    assert.equal(JSON.parse(response.body).type, event === stop ? 5 : 6);
    assert.deepEqual(running.calls.map(c => c.constructor.name), ['DescribeInstancesCommand', 'SendMessageCommand']);
  }
});

test('only supported components defer an update to the existing prompt', async () => {
  for (const action of ['confirm', 'cancel', 'next']) {
    const { handle, calls } = fixture({ state: 'running' });
    const data = { component_type: 2, custom_id: `watch:${action}:${watch.id}` };
    const response = await handle(signed({ ...watch, type: 3, data }));
    assert.deepEqual(JSON.parse(response.body), { type: 6 });
    assert.equal(calls.length, 2);
  }
});

test('rejects other apps, servers, channels, commands and button IDs without AWS calls', async () => {
  const { handle, calls } = fixture();
  for (const change of [
    { application_id: 'other' }, { guild_id: 'other' }, { channel_id: 'other' },
    { data: { type: 1, name: 'other' } },
    { type: 3, data: { component_type: 2, custom_id: 'watch:confirm:123' } },
  ]) {
    const response = JSON.parse((await handle(signed({ ...watch, ...change }))).body);
    assert.equal(response.type, 4);
    assert.equal(response.data.flags, 64);
  }
  assert.deepEqual(calls, []);
});

test('does not acknowledge queued work on SQS failure or after the response budget', async () => {
  const { handle, calls } = fixture({ failQueue: true });
  const late = { ...signed(watch), requestContext: { timeEpoch: Date.now() - 2400 } };
  assert.equal(JSON.parse((await handle(late)).body).type, 4);
  assert.equal(calls.length, 0);
  assert.equal(JSON.parse((await handle(signed(watch))).body).type, 4);
  assert.deepEqual(calls.map(c => c.constructor.name), ['SendMessageCommand']);
});

test('a command during shutdown waits for a scheduled retry, empty queues stay idle', async () => {
  const stopping = fixture({ state: 'stopping' });
  assert.equal(JSON.parse((await stopping.handle(signed(watch))).body).type, 5);
  assert.equal(stopping.calls.length, 2);
  const retry = fixture({ depth: 1 });
  await retry.handle(schedule);
  assert.deepEqual(retry.calls.map(c => c.constructor.name),
    ['GetQueueAttributesCommand', 'DescribeInstancesCommand', 'StartInstancesCommand']);
  const idle = fixture();
  await idle.handle(schedule);
  assert.deepEqual(idle.calls.map(c => c.constructor.name), ['GetQueueAttributesCommand']);
});
