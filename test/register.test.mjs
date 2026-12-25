import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SSMClient } from '@aws-sdk/client-ssm';
import { register } from '../register.mjs';

const app = '111111111111111111';
const guild = '222222222222222222';
const text = '333333333333333333';
const voice = '444444444444444444';
const watch = '555555555555555555';
const role = '666666666666666666';
const env = {
  DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: 'offline-token',
  DISCORD_TEXT_CHANNEL_ID: text, DISCORD_VOICE_CHANNEL_ID: voice,
};
const endpoint = `/applications/${app}/guilds/${guild}/commands`;
const permissions = endpoint + '/permissions';

function fixture(t) {
  const calls = [];
  const puts = [];
  const logs = [];
  const warnings = [];
  t.mock.method(console, 'log', line => logs.push(line));
  t.mock.method(console, 'warn', line => warnings.push(line));
  t.mock.method(SSMClient.prototype, 'send', async command => { puts.push(command.input); });
  const commands = [
    { name: 'other', type: 1 },
    { name: 'stop', type: 1, options: [] },
    { name: 'watch', id: watch, type: 1, default_member_permissions: null, options: [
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
    [permissions]: [],
  };
  async function request(url, options) {
    const path = url.replace('https://discord.com/api/v10', '');
    calls.push({ path, ...options });
    const response = routes[path];
    return response instanceof Response ? response : Response.json(response);
  }
  t.after(() => assert.ok(logs.every(line => !line.includes(env.DISCORD_BOT_TOKEN))));
  t.after(() => assert.ok(warnings.every(line => !/\d{17,20}/.test(line) && !line.includes(env.DISCORD_BOT_TOKEN))));
  return { calls, puts, routes, commands, warnings, run: (...args) => register(args, env, request) };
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
  const { calls, puts, routes, warnings, run } = fixture(t);
  await run('--check');
  assert.deepEqual(warnings, []);
  assert.deepEqual(calls.map(c => c.path), Object.keys(routes));
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers.Authorization, 'Bot ' + env.DISCORD_BOT_TOKEN);
    assert.equal(call.body, undefined);
  }
  assert.deepEqual(puts, []);
});

test('check warns when the integration denies @everyone with a role exception', async t => {
  const { routes, warnings, run } = fixture(t);
  routes[permissions] = [{ id: app, permissions: [
    { type: 1, id: guild, permission: false }, { type: 1, id: role, permission: true },
  ] }];
  await run('--check');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\/watch.*@everyone.*allowed role.*Integrations/);
});

test('check respects command and channel exceptions, including a thread parent', async t => {
  const { routes, warnings, run } = fixture(t);
  const parent = '777777777777777777';
  Object.assign(routes[`/channels/${text}`], { type: 11, parent_id: parent });
  const rules = [
    { type: 3, id: String(BigInt(guild) - 1n), permission: false },
    { type: 3, id: parent, permission: true },
  ];
  routes[permissions] = [
    { id: app, permissions: [{ type: 1, id: guild, permission: false }] },
    { id: watch, permissions: rules },
  ];
  await run('--check');
  assert.deepEqual(warnings, []);
  rules.pop();
  rules.push({ type: 2, id: role, permission: false });
  await run('--check');
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /roles or members/);
  assert.match(warnings[1], /watch channel/);
});

test('check still warns about restricted command defaults when integration rules are unavailable', async t => {
  const { routes, warnings, commands, run } = fixture(t);
  commands[2].default_member_permissions = '0';
  routes[permissions] = new Response(env.DISCORD_BOT_TOKEN, { status: 403 });
  await run('--check');
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /default member permission/);
  assert.match(warnings[1], /Could not read.*Integrations/);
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
