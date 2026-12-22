import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { EC2Client, StopInstancesCommand } from '@aws-sdk/client-ec2';
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { createWatch, isPlaybackControl, watchErrorReply } from './watch.mjs';
import { launchHost } from './host.mjs';
import { createPanelSender } from './discord.mjs';

const {
  DISCORD_APPLICATION_ID: application, DISCORD_GUILD_ID: guild,
  DISCORD_VOICE_CHANNEL_ID: channel, DISCORD_TEXT_CHANNEL_ID: textChannel,
  DISCORD_STREAMER_ID: streamer, INSTANCE_ID: instance, QUEUE_URL: queue,
} = process.env;

const sqs = new SQSClient({});
const ec2 = new EC2Client({});
const setup = '/home/node/profile/initialized';
const minute = 60_000;
const idle = 10 * minute;
let deadline = Date.now() + (existsSync(setup) ? idle : 45 * minute);
let quitting = false;
let host;
let watch;

async function reply({ token }, response, signal) {
  const url = `https://discord.com/api/v10/webhooks/${application}/${encodeURIComponent(token)}/messages/@original`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ components: [], ...response, allowed_mentions: { parse: [] } }),
      signal: signal ?? AbortSignal.timeout(8000),
    }).catch(() => null);
    if (result?.ok) {
      if (response.components?.length) console.log('Delivered a private title selection.');
      else if (response.content?.startsWith('No matches on MovieBoxPro.')) console.log('Delivered an empty search result.');
      return;
    }
    // The queue may deliver before Discord has processed the initial defer.
    if (result && result.status < 500 && ![404, 429].includes(result.status)) break;
    const retry = Number(result?.headers.get('retry-after'));
    await sleep(retry ? Math.min(10_000, retry * 1000) : 350 * 2 ** attempt, undefined, { signal });
  }
  console.warn('Could not deliver the private Discord response.');
}

async function processMessage(message) {
  const interaction = JSON.parse(message.Body);
  if (interaction.application_id !== application || interaction.guild_id !== guild ||
      interaction.channel_id !== textChannel || !interaction.member?.user?.id) return;
  let response;
  try {
    // The progress edit has one shared deadline for requests and retry delays.
    response = await watch.handle(interaction, update =>
      reply(interaction, update, AbortSignal.timeout(2000)));
  } catch (error) {
    // Browser errors can include private session URLs. Keep them out of chat and logs.
    const activity = interaction.data.name === 'watch' ? 'title search'
      : isPlaybackControl(interaction.data) ? 'playback control' : 'stream setup';
    const name = ['TimeoutError', 'ParameterNotFound'].includes(error?.name) ? error.name : 'Error';
    console.warn(`Failed during ${activity} (${name}).`);
    response = watchErrorReply(interaction.data, error);
  }
  await reply(interaction, response);
}

async function poll() {
  const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({
    QueueUrl: queue, MaxNumberOfMessages: 1, WaitTimeSeconds: watch.active ? 3 : 10,
  }), { abortSignal: AbortSignal.timeout(20_000) });
  for (const message of Messages) {
    await processMessage(message);
    deadline = Date.now() + idle;
    await sqs.send(new DeleteMessageCommand({ QueueUrl: queue, ReceiptHandle: message.ReceiptHandle }));
  }
}

async function shutdown() {
  quitting = true;
  if (watch?.active) await watch.stop().catch(() => {});
  await host?.close().catch(() => {});
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await shutdown();
    process.exit(0);
  });
}

async function run() {
  if (![application, guild, channel, textChannel, streamer].every(id => /^\d{17,20}$/.test(id)) ||
      !queue || !instance) throw new Error('Missing worker configuration.');
  host = await launchHost({ application, guild, channel, streamer });
  writeFileSync(setup, '');
  // One opt-in search per container. Separate state prevents any diagnostic
  // selection from being confirmed by a Discord user, even on a retry.
  const checked = '/tmp/watchbot-search-checked';
  if (process.env.WATCHBOT_CHECK_SEARCH === '1' && !existsSync(checked)) {
    writeFileSync(checked, '', { flag: 'wx' });
    try {
      const probe = createWatch({ search: host.search }, channel);
      const result = await probe.handle({
        id: 'check', member: { user: { id: 'check' } },
        data: { name: 'watch', options: [{ name: 'title', value: 'Arrival' }] },
      });
      if (!result.components?.length) console.warn('Search check: no titles returned.');
      else if (/\*\*Arrival\*\*(?: \(2016\))? · Film/i.test(result.content)) {
        console.log('Search check: Arrival film confirmation ready.');
      } else console.warn('Search check: a different title was returned first.');
    } catch (error) {
      const reason = error.message.startsWith('Sign in to MovieBoxPro') ? 'sign-in required'
        : error.message.startsWith('Unexpected MovieBoxPro') ? 'unexpected page'
        : error.name === 'TimeoutError' ? 'timed out' : 'failed';
      console.warn('Search check: ' + reason + '.');
    }
  }
  watch = createWatch(host, channel, createPanelSender({ application, textChannel }));
  console.log('Waiting for watch commands.');
  while (!quitting && !host.faulted && (watch.active || Date.now() < deadline)) {
    try {
      await poll();
    } catch (error) {
      console.warn(`Queue request failed (${error.name}). Retrying.`);
      await sleep(3000);
    }
    if (watch.active) {
      await watch.check();
      deadline = Date.now() + idle;
    }
  }
}

try {
  await run();
} catch (error) {
  console.error(`Worker startup or playback failure (${error.name}).`);
}
if (!quitting) {
  await shutdown();
  if (instance) {
    console.log('Stopping the streaming instance.');
    await ec2.send(new StopInstancesCommand({ InstanceIds: [instance] }));
    // Allow the host to shut down without triggering a Docker restart.
    await sleep(120_000);
  }
  process.exit(1);
}
