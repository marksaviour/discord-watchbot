'use strict';

const { createPublicKey, verify } = require('node:crypto');
const { SQSClient, SendMessageCommand, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { EC2Client, DescribeInstancesCommand, StartInstancesCommand } = require('@aws-sdk/client-ec2');

function signedBody(event, publicKey) {
  const timestamp = event.headers?.['x-signature-timestamp'];
  const signature = event.headers?.['x-signature-ed25519'];
  if (typeof event.body !== 'string' || !/^\d{10}$/.test(timestamp)
    || Math.abs(Date.now() / 1000 - Number(timestamp)) > 60
    || !/^[a-f0-9]{128}$/i.test(signature) || !/^[a-f0-9]{64}$/i.test(publicKey)) return null;

  const key = createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'hex').toString('base64url') },
  });
  const body = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
  const message = Buffer.concat([Buffer.from(timestamp), body]);
  return verify(null, message, key, Buffer.from(signature, 'hex')) ? body.toString() : null;
}

function respond(payload) {
  return {
    statusCode: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

function explain(content) {
  return respond({ type: 4, data: { flags: 64, content } });
}

function isSnowflake(value) {
  return typeof value === 'string' && /^\d{17,20}$/.test(value);
}

function createHandler(env, sqs, ec2) {
  const instance = { InstanceIds: [env.INSTANCE_ID] };

  async function workerState(options) {
    const result = await ec2.send(new DescribeInstancesCommand(instance), options);
    return result.Reservations?.[0]?.Instances?.[0]?.State?.Name;
  }

  async function wakeWorker(options) {
    if (await workerState(options) === 'stopped') {
      await ec2.send(new StartInstancesCommand(instance), options);
    }
  }

  return async event => {
    // A command can arrive while EC2 is shutting down. Retry until the queue drains.
    if (event.source === 'aws.events' && event['detail-type'] === 'Scheduled Event') {
      const { Attributes } = await sqs.send(new GetQueueAttributesCommand({
        QueueUrl: env.QUEUE_URL,
        AttributeNames: ['ApproximateNumberOfMessages'],
      }));
      if (Number(Attributes.ApproximateNumberOfMessages) > 0) await wakeWorker();
      return;
    }

    const body = signedBody(event, env.PUBLIC_KEY);
    if (body === null) return { statusCode: 401, body: 'Invalid signature' };
    let interaction;
    try {
      interaction = JSON.parse(body);
    } catch {
      return { statusCode: 400, body: 'Invalid JSON' };
    }
    if (interaction?.type === 1) return respond({ type: 1 });
    if (!env.APPLICATION_ID || interaction?.application_id !== env.APPLICATION_ID
      || !env.GUILD_ID || interaction.guild_id !== env.GUILD_ID
      || !env.TEXT_CHANNEL_ID || interaction.channel_id !== env.TEXT_CHANNEL_ID) {
      return explain('Use the configured watch channel in your server.');
    }

    const { id, type, data, member, message } = interaction;
    const command = type === 2 && data?.type === 1 && ['watch', 'stop'].includes(data.name);
    const button = type === 3 && data?.component_type === 2 && typeof data.custom_id === 'string';
    const selection = button && /^watch:(confirm|cancel|next):\d{17,20}$/.test(data.custom_id);
    const control = button && /^watch:(pause|play|back|skip|double|normal|captions|nocaptions|stop):\d{17,20}$/.test(data.custom_id)
      && isSnowflake(member?.user?.id) && isSnowflake(message?.id)
      && message.author?.id === env.APPLICATION_ID;
    if ((!command && !selection && !control) || !isSnowflake(id) || !interaction.token) {
      return explain('Unknown interaction. Try /watch again.');
    }

    // Include cold start in the budget and reserve time for the response to Discord.
    const received = Number(event.requestContext?.timeEpoch ?? Date.now());
    const remaining = 2300 - Math.max(0, Date.now() - received);
    if (remaining <= 0) return explain('Watchbot is warming up. Try again.');
    const options = { abortSignal: AbortSignal.timeout(remaining) };
    const newSearch = command && data.name === 'watch';
    try {
      // Streams and unconfirmed selections live only in the running worker.
      if (!newSearch && await workerState(options) !== 'running') {
        if (control) return explain('This stream has ended. Start another with /watch.');
        return explain(selection ? 'That selection has expired. Start again with /watch.' : 'There is no active stream.');
      }
      await sqs.send(new SendMessageCommand({
        QueueUrl: env.QUEUE_URL,
        MessageGroupId: 'watchbot',
        MessageDeduplicationId: id,
        MessageBody: body,
      }), options);
    } catch {
      return explain('Could not queue your request. Please try again.');
    }
    if (newSearch) {
      try {
        await wakeWorker(options);
      } catch {
        // The request is durable. The scheduled check will retry the wake-up.
        console.warn('EC2 wake-up deferred to the scheduled queue check.');
      }
    }
    // Buttons acknowledge an update to their existing message. Playback controls
    // are edited through the bot's shared panel; only errors get private followups.
    return respond(selection || control ? { type: 6 } : { type: 5, data: { flags: 64 } });
  };
}

const config = { region: process.env.AWS_REGION, maxAttempts: 1 };
exports.createHandler = createHandler;
exports.handler = createHandler(process.env, new SQSClient(config), new EC2Client(config));
