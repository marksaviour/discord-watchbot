import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInteractionResponder } from '../interaction-response.mjs';

const application = '111111111111111111';
const control = {
  token: 'control-token',
  data: { custom_id: 'watch:skip:222222222222222222' },
};

test('successful playback clicks leave only the shared panel update', async () => {
  const calls = [];
  const reply = createInteractionResponder(application, async (...args) => {
    calls.push(args);
    return Response.json({});
  });
  await reply(control);
  await reply({ ...control, data: { custom_id: 'watch:stop:222222222222222222' } });
  assert.deepEqual(calls, []);
});

test('control failures send a private followup without editing the shared panel', async () => {
  const calls = [];
  const reply = createInteractionResponder(application, async (...args) => {
    calls.push(args);
    return Response.json({});
  });
  await reply(control, { content: 'English captions are unavailable for this title right now. You can try again.' });
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, `https://discord.com/api/v10/webhooks/${application}/control-token`);
  assert.equal(options.method, 'POST');
  assert.deepEqual(JSON.parse(options.body), {
    content: 'English captions are unavailable for this title right now. You can try again.',
    flags: 64,
    allowed_mentions: { parse: [] },
  });
});

test('slash commands still edit their private deferred response', async () => {
  const calls = [];
  const reply = createInteractionResponder(application, async (...args) => {
    calls.push(args);
    return Response.json({});
  });
  await reply({ token: 'command-token', data: { name: 'watch' } }, { content: 'Selection ready' });
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, `https://discord.com/api/v10/webhooks/${application}/command-token/messages/@original`);
  assert.equal(options.method, 'PATCH');
  assert.deepEqual(JSON.parse(options.body), {
    content: 'Selection ready', components: [], allowed_mentions: { parse: [] },
  });
});
