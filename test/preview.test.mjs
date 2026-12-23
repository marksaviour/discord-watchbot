import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from '../tools/preview.mjs';

const config = { app: 'app', guild: 'server', text: 'general', voice: 'voice' };
const watch = {
  id: '123456789012345678', type: 2, member: { user: { id: 'viewer' } },
  application_id: config.app, guild_id: config.guild, channel_id: config.text,
  data: { type: 1, name: 'watch', options: [{ name: 'title', value: 'Arrival' }] },
};

test('Discord preview privately confirms a sample and never claims to be streaming', async () => {
  const handle = preview(config);
  const prompt = await handle(watch);
  assert.equal(prompt.type, 4);
  assert.equal(prompt.data.flags, 64);
  assert.match(prompt.data.content, /Test only.*\n.*Arrival.*2016/);
  const button = prompt.data.components[0].components.find(c => c.label === 'Confirm');
  const response = await handle({
    ...watch, type: 3, data: { component_type: 2, custom_id: button.custom_id },
  });
  assert.equal(response.type, 7);
  assert.match(response.data.content, /No stream was started/);
  assert.deepEqual(response.data.components, []);
  const stop = await handle({ ...watch, data: { type: 1, name: 'stop' } });
  assert.match(stop.data.content, /no active stream/);
});

test('Discord preview restricts the server, app and channel and labels the sample catalog', async () => {
  const handle = preview(config);
  for (const key of ['application_id', 'guild_id']) {
    assert.equal(await handle({ ...watch, [key]: 'other' }), undefined);
  }
  const wrongChannel = await handle({ ...watch, channel_id: 'other' });
  assert.equal(wrongChannel.data.flags, 64);
  assert.deepEqual(wrongChannel.data.components, []);
  const result = await handle({ ...watch, data: {
    ...watch.data, options: [{ name: 'title', value: 'Outside catalog' }],
  } });
  assert.match(result.data.content, /sample catalog/);
  const link = await handle({ ...watch, data: {
    ...watch.data, options: [{ name: 'link', value: 'https://www.movieboxpro.app/movie/11' }],
  } });
  assert.match(link.data.content, /Link lookup requires the live bot/);
  assert.deepEqual(link.data.components, []);
});
