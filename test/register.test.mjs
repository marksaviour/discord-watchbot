import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { register } from '../register.mjs';

const app = '111111111111111111';
const guild = '222222222222222222';
const text = '333333333333333333';
const voice = '444444444444444444';
const env = {
  DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: 'offline-token',
  DISCORD_TEXT_CHANNEL_ID: text, DISCORD_VOICE_CHANNEL_ID: voice,
};
const endpoint = `/applications/${app}/guilds/${guild}/commands`;

function fixture(t) {
  const calls = [];
  const puts = [];
  const logs = [];
  t.mock.method(console, 'log', line => logs.push(line));
  t.mock.method(SSMClient.prototype, 'send', async command => { puts.push(command.input); });
  const commands = [
    { name: 'other', type: 1 },
    { name: 'stop', type: 1, options: [] },
    { name: 'watch', type: 1, options: [
      { type: 3, name: 'title', min_length: 1, max_length: 120 },
      { type: 3, name: 'link', min_length: 1, max_length: 1000 },
      { type: 4, name: 'season', required: false, min_value: 1, max_value: 9999 },
      { type: 4, name: 'episode', min_value: 1, max_value: 9999 },
    ] },
  ];
  const routes = {
    '/users/@me': { id: app, bot: true },
    [`/guilds/${guild}`]: { id: guild },
    [`/channels/${text}`]: { id: text, type: 0, guild_id: guild },
    [`/channels/${voice}`]: { id: voice, type: 2, guild_id: guild },
    [endpoint]: commands,
  };
  async function request(url, options) {
    const path = url.replace('https://discord.com/api/v10', '');
    calls.push({ path, ...options });
    const response = routes[path];
    return response instanceof Response ? response : Response.json(response);
  }
  t.after(() => assert.ok(logs.every(line => !line.includes(env.DISCORD_BOT_TOKEN))));
  return { calls, puts, routes, commands, run: (...args) => register(args, env, request) };
}

test('local-only upserts both guild commands without writing to AWS', async t => {
  const { calls, puts, run } = fixture(t);
  await run('--local-only');
  assert.deepEqual(calls.map(c => [c.method, c.path, JSON.parse(c.body).name]), [
    ['POST', endpoint, 'watch'], ['POST', endpoint, 'stop'],
  ]);
  assert.deepEqual(puts, []);
});

test('default registration still stores the bot token as a SecureString', async t => {
  const { puts, run } = fixture(t);
  const previous = process.env.AWS_REGION;
  process.env.AWS_REGION = 'eu-west-2';
  t.after(() => {
    if (previous === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = previous;
  });
  await run();
  assert.deepEqual(puts, [{
    Name: `/discord-watchbot/${app}/bot-token`, Value: env.DISCORD_BOT_TOKEN,
    Type: 'SecureString', Tier: 'Standard', Overwrite: true,
  }]);
});

test('unknown or conflicting options fail before any side effects', async t => {
  const { calls, puts, run } = fixture(t);
  for (const flags of [['--local'], ['--check', '--local-only'], ['--check', 'extra']]) {
    await assert.rejects(run(...flags), /Use npm run register/);
  }
  assert.deepEqual([calls, puts], [[], []]);
});

test('check uses only authenticated Discord reads and accepts unrelated commands', async t => {
  const { calls, puts, routes, run } = fixture(t);
  await run('--check');
  assert.deepEqual(calls.map(c => c.path), Object.keys(routes));
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers.Authorization, 'Bot ' + env.DISCORD_BOT_TOKEN);
    assert.equal(call.body, undefined);
  }
  assert.deepEqual(puts, []);
});

test('check rejects a different bot, server, channel type or guild, and inaccessible channels', async t => {
  const { routes, run } = fixture(t);
  for (const [path, change, error] of [
    ['/users/@me', { id: text }, /token/],
    [`/guilds/${guild}`, { id: text }, /server/],
    [`/channels/${text}`, { guild_id: app }, /text channel/],
    [`/channels/${voice}`, { type: 0 }, /voice channel/],
  ]) {
    const original = routes[path];
    routes[path] = { ...original, ...change };
    await assert.rejects(run('--check'), error);
    routes[path] = original;
  }
  routes[`/channels/${voice}`] = new Response(env.DISCORD_BOT_TOKEN, { status: 403 });
  await assert.rejects(run('--check'), /HTTP 403\)\.$/);
});

test('check detects a missing slash command or changed option definitions', async t => {
  const { commands, run } = fixture(t);
  const options = commands[2].options;
  const title = options[0];
  for (const change of [{ type: 4 }, { name: 'film' }, { required: true }, { max_length: 10 }]) {
    options[0] = { ...title, ...change };
    await assert.rejects(run('--check'), /outdated \/watch/);
  }
  options[0] = title;
  const link = options[1];
  options[1] = { ...link, max_length: 120 };
  await assert.rejects(run('--check'), /outdated \/watch/);
  options[1] = link;
  commands.splice(1, 1);
  await assert.rejects(run('--check'), /outdated \/stop/);
});

test('transport errors do not expose credentials', async () => {
  await assert.rejects(register(['--check'], env, async () => {
    throw new Error('Rejected Authorization header ' + env.DISCORD_BOT_TOKEN);
  }), error => /Could not check/.test(error.message) && !error.message.includes(env.DISCORD_BOT_TOKEN));
  await assert.rejects(register(['--check'], env, async () => new Response(env.DISCORD_BOT_TOKEN)),
    error => /Invalid Discord response/.test(error.message) && !error.message.includes(env.DISCORD_BOT_TOKEN));
});
