import { PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const { DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: token } = process.env;
if (!/^\d{17,20}$/.test(app) || !/^\d{17,20}$/.test(guild) || !token) {
  throw new Error('Set the application ID, server ID and local DISCORD_BOT_TOKEN for registration.');
}

const commands = [
  {
    name: 'watch',
    description: 'Find a film or series and confirm it before streaming',
    options: [
      { type: 3, name: 'title', description: 'Film or series name', required: true, min_length: 1, max_length: 120 },
      { type: 4, name: 'season', description: 'Season number (default 1)', min_value: 1, max_value: 9999 },
      { type: 4, name: 'episode', description: 'Episode number (default 1)', min_value: 1, max_value: 9999 },
    ],
  },
  { name: 'stop', description: 'End your stream and leave voice' },
];

// POST upserts each command without deleting unrelated guild commands.
for (const command of commands) {
  const response = await fetch(`https://discord.com/api/v10/applications/${app}/guilds/${guild}/commands`, {
    method: 'POST',
    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Could not register /${command.name} (HTTP ${response.status}).`);
  console.log(`Registered /${command.name} in server ${guild}.`);
}

const ssm = new SSMClient({});
await ssm.send(new PutParameterCommand({
  Name: `/discord-watchbot/${app}/bot-token`, Value: token,
  Type: 'SecureString', Tier: 'Standard', Overwrite: true,
}));
console.log(`Stored the bot token in Parameter Store in ${await ssm.config.region()}.`);
