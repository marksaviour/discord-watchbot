import { pathToFileURL } from 'node:url';
import { PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const commands = [
  {
    name: 'watch',
    description: 'Choose a film or series by title or MovieBoxPro link before streaming',
    options: [
      { type: 3, name: 'title', description: 'Film or series name', min_length: 1, max_length: 120 },
      { type: 3, name: 'link', description: 'MovieBoxPro film or series page URL', min_length: 1, max_length: 1000 },
      { type: 4, name: 'season', description: 'Season number (default 1)', min_value: 1, max_value: 9999 },
      { type: 4, name: 'episode', description: 'Episode number (default 1)', min_value: 1, max_value: 9999 },
    ],
  },
  { name: 'stop', description: 'End your stream and leave voice' },
];

function matchesOptions(actual = [], expected = []) {
  const fields = ['name', 'type', 'min_length', 'max_length', 'min_value', 'max_value'];
  return actual.length === expected.length && expected.every((option, index) => {
    const current = actual[index];
    return fields.every(key => current[key] === option[key])
      && (current.required ?? false) === (option.required ?? false)
      && !current.autocomplete && !current.choices?.length;
  });
}

function warnWatchAccess(watch, overrides, app, guild, channel) {
  const settings = 'Check Server Settings → Integrations → Watchbot → Manage.';
  if (watch.default_member_permissions != null || watch.default_permission === false) {
    console.warn(`/watch has a default member permission restriction. ${settings}`);
  }
  if (!Array.isArray(overrides) || overrides.some(entry => !Array.isArray(entry?.permissions))) {
    console.warn(`Could not read Discord integration permissions for /watch. ${settings}`);
    return;
  }

  // Discord uses the app's rules unless the command has its own overrides.
  const rulesFor = id => overrides.find(entry => entry.id === id)?.permissions;
  const custom = rulesFor(watch.id);
  const rules = custom?.length ? custom : rulesFor(app) ?? [];
  if (rules.some(rule => rule?.type === 1 && rule.id === guild && rule.permission === false)) {
    console.warn(`Discord denies /watch for @everyone by default. Check that trusted members have an allowed role or individual access. ${settings}`);
  } else if (rules.some(rule => [1, 2].includes(rule?.type) && rule.permission === false)) {
    console.warn(`Discord restricts /watch for specific roles or members. ${settings}`);
  }
  // A specific channel rule takes precedence over Discord's All Channels rule.
  const channelRule = id => rules.find(rule => rule?.type === 3 && rule.id === id);
  const access = channelRule(channel) ?? channelRule(String(BigInt(guild) - 1n));
  if (access?.permission === false) console.warn(`Discord restricts /watch in the watch channel. ${settings}`);
}

export async function register(args, env, request = fetch) {
  const [mode] = args;
  if (args.length > 1 || (args.length && !['--local-only', '--check'].includes(mode))) {
    throw new Error('Use npm run register, optionally followed by -- --local-only or -- --check.');
  }
  const {
    DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: token,
    DISCORD_TEXT_CHANNEL_ID: text, DISCORD_VOICE_CHANNEL_ID: voice,
  } = env;
  const id = /^\d{17,20}$/;
  if (!id.test(app) || !id.test(guild) || !token) {
    throw new Error('Set the application ID, server ID and local DISCORD_BOT_TOKEN.');
  }
  const endpoint = `/applications/${app}/guilds/${guild}/commands`;

  async function discord(path, command) {
    const action = command ? `register /${command.name}` : `check ${path}`;
    let response;
    try {
      response = await request('https://discord.com/api/v10' + path, {
        method: command ? 'POST' : 'GET',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Transport errors can contain request headers.
      throw new Error(`Could not ${action}. Check connectivity and bot configuration.`);
    }
    if (!response.ok) throw new Error(`Could not ${action} (HTTP ${response.status}).`);
    if (!command) {
      try {
        return await response.json();
      } catch {
        throw new Error(`Invalid Discord response while checking ${path}.`);
      }
    }
  }

  if (mode === '--check') {
    if (!id.test(text) || !id.test(voice)) throw new Error('Set both Discord channel IDs.');
    const bot = await discord('/users/@me');
    if (!bot.bot || bot.id !== app) throw new Error('The bot token does not match the application ID.');
    const server = await discord(`/guilds/${guild}`);
    if (server.id !== guild) throw new Error('Unexpected server ID.');
    // Text commands can also be used in announcement channels and threads.
    let commandChannel = text;
    const channels = [['text', text, [0, 5, 10, 11, 12]], ['voice', voice, [2]]];
    for (const [label, channelId, types] of channels) {
      const channel = await discord(`/channels/${channelId}`);
      if (channel.id !== channelId || channel.guild_id !== guild || !types.includes(channel.type)) {
        throw new Error(`Check the ${label} channel type and server.`);
      }
      if ([10, 11, 12].includes(channel.type)) commandChannel = channel.parent_id;
    }
    const registered = await discord(endpoint);
    for (const command of commands) {
      const current = registered.find(c => c.type === 1 && c.name === command.name);
      if (!current || !matchesOptions(current.options, command.options)) {
        throw new Error(`Missing or outdated /${command.name}. Run registration again.`);
      }
    }
    const watch = registered.find(c => c.type === 1 && c.name === 'watch');
    const overrides = await discord(endpoint + '/permissions').catch(() => null);
    warnWatchAccess(watch, overrides, app, guild, commandChannel);
    console.log(`Verified bot ${app}, server ${guild}, both channels, /watch and /stop.`);
    return;
  }

  // POST upserts each command without deleting unrelated guild commands.
  for (const command of commands) {
    await discord(endpoint, command);
    console.log(`Registered /${command.name} in server ${guild}.`);
  }
  if (mode === '--local-only') return;

  const ssm = new SSMClient({});
  await ssm.send(new PutParameterCommand({
    Name: `/discord-watchbot/${app}/bot-token`, Value: token,
    Type: 'SecureString', Tier: 'Standard', Overwrite: true,
  }));
  console.log(`Stored the bot token in Parameter Store in ${await ssm.config.region()}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await register(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
