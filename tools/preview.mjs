// Short-lived Discord smoke test before configuring a production interactions URL.
import { pathToFileURL } from 'node:url';
import { createWatch } from '../watch.mjs';

const samples = [
  { title: 'Arrival', kind: 'movie', year: '2016' },
  { title: 'The Wire', kind: 'series', year: '2002' },
];

export function preview({ app, guild, text, voice }) {
  const watch = createWatch({
    async search(query) {
      return samples.filter(item => item.title.toLowerCase().includes(query.toLowerCase()));
    },
    async lookup() { return null; },
    async start() { return {}; },
    async stop() {},
  }, voice);

  return async interaction => {
    const { type, data } = interaction;
    if (interaction.application_id !== app || interaction.guild_id !== guild ||
        !interaction.member?.user?.id) return;
    const update = type === 3 && data?.component_type === 2 &&
      /^watch:(confirm|next|cancel):\d{17,20}$/.test(data.custom_id);
    if (!update && !(type === 2 && data?.type === 1 && ['watch', 'stop'].includes(data.name))) return;
    const reply = { components: [], allowed_mentions: { parse: [] } };
    if (interaction.channel_id !== text) {
      reply.content = `Use <#${text}> to test Watchbot.`;
    } else {
      const result = await watch.handle(interaction);
      if (watch.active) {
        await watch.stop();
        reply.content = 'Confirmation received. No stream was started.';
      } else if (data.name === 'watch' && data.options?.some(option => option.name === 'link')) {
        reply.content = 'Link lookup requires the live bot. Try Arrival or The Wire from the sample catalog.';
      } else if (data.name === 'watch' && !result.components) {
        reply.content = 'Try Arrival or The Wire from the sample catalog.';
      } else {
        Object.assign(reply, result);
      }
    }
    reply.content = '**Test only · No playback**\n' + reply.content;
    return update ? { type: 7, data: reply } : { type: 4, data: { flags: 64, ...reply } };
  };
}

function run() {
  const { DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_TEXT_CHANNEL_ID: text,
    DISCORD_VOICE_CHANNEL_ID: voice, DISCORD_BOT_TOKEN: token } = process.env;
  if (!token || ![app, guild, text, voice].every(id => /^\d{17,20}$/.test(id))) {
    throw new Error('Fill in the bot token, app ID, server ID and both channel IDs in .env.');
  }
  const handle = preview({ app, guild, text, voice });
  const socket = new WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
  const send = (op, d) => socket.send(JSON.stringify({ op, d }));
  let sequence = null;
  let timer;
  let acknowledged = true;
  function heartbeat() {
    if (!acknowledged) return socket.close();
    acknowledged = false;
    send(1, sequence);
  }
  const limit = setTimeout(() => socket.close(), 10 * 60_000);
  socket.addEventListener('close', event => {
    clearTimeout(limit);
    clearTimeout(timer);
    console.log(`Preview disconnected (${event.code}).`);
  });
  socket.addEventListener('error', () => console.error('Discord Gateway connection failed.'));
  socket.addEventListener('message', async event => {
    try {
      const { op, d, s, t } = JSON.parse(event.data);
      if (s != null) sequence = s;
      if (op === 10) {
        timer = setTimeout(() => {
          heartbeat();
          timer = setInterval(heartbeat, d.heartbeat_interval);
        }, Math.random() * d.heartbeat_interval);
        send(2, { token, intents: 0, properties: {
          os: process.platform, browser: 'watchbot', device: 'watchbot',
        } });
      } else if (op === 11) acknowledged = true;
      else if (op === 1) heartbeat();
      else if (op === 7 || op === 9) socket.close();
      else if (t === 'READY') {
        if (d.user.id !== app) return socket.close();
        console.log('Discord preview ready for ten minutes. Try /watch title:Arrival.');
      } else if (t === 'INTERACTION_CREATE') {
        const reply = await handle(d);
        if (!reply) return;
        const result = await fetch(`https://discord.com/api/v10/interactions/${d.id}/${encodeURIComponent(d.token)}/callback`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reply), signal: AbortSignal.timeout(3000),
        });
        console.log(`Discord preview response (HTTP ${result.status}).`);
      }
    } catch {
      console.error('Preview failed to process a Gateway event.');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run();
