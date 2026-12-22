import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { createHost } from '../host.mjs';
import { watchErrorReply } from '../watch.mjs';

test('a missing voice credential stops confirmation before touching the player or call', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const missing = Object.assign(new Error('sensitive backend details'), { name: 'ParameterNotFound' });
  const send = t.mock.method(SSMClient.prototype, 'send', async () => { throw missing; });
  const bringToFront = t.mock.fn();
  const desktop = { url: () => 'https://discord.com/channels/1/2', bringToFront };
  const host = createHost({ bringToFront }, () => desktop, { application: '123' });

  await assert.rejects(host.start({}, {}), error => {
    assert.equal(error, missing);
    const reply = watchErrorReply({ custom_id: 'watch:confirm:1' }, error.name);
    assert.match(reply.content, /streaming credential is missing/);
    return true;
  });
  assert.deepEqual(send.mock.calls[0].arguments[0].input, {
    Name: '/discord-watchbot/123/bot-token', WithDecryption: true,
  });
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [['Stream setup stopped at voice credential lookup.']]);
  assert.equal(bringToFront.mock.callCount(), 0);
  assert.equal(await host.isPlaying(), false);
});
