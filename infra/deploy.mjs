import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

process.chdir(join(import.meta.dirname, '..'));
const stack = 'discord-watchbot';
const read = file => readFileSync(file, 'utf8');

function renderTemplate() {
  const yaml = read('infra/stack.yaml');
  const marker = /^( +)__INLINE_INTERACTION_HANDLER__$/m;
  if (!marker.test(yaml)) throw new Error('Missing Lambda source marker in stack.yaml');
  const code = read('infra/interaction.cjs').trimEnd();
  const template = yaml.replace(marker, (_, indent) => code.replace(/^/gm, indent));
  if (Buffer.byteLength(template) > 51200) throw new Error('Inline CloudFormation template exceeds 50 KiB');
  return template;
}

function aws(...args) {
  const result = spawnSync('aws', [...args, '--no-cli-pager', '--output', 'json'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim());
  return result.stdout.trim() && JSON.parse(result.stdout);
}

function describeStack() {
  try {
    return aws('cloudformation', 'describe-stacks', '--stack-name', stack).Stacks[0];
  } catch (error) {
    if (/ValidationError.*does not exist/.test(error.message)) return null;
    throw error;
  }
}

function hostParameters(previous = []) {
  const existing = name => previous.find(p => p.ParameterKey === name)?.ParameterValue;
  const type = process.env.INSTANCE_TYPE || existing('InstanceType') || 'c6a.xlarge';
  const subnetId = process.env.SUBNET_ID || existing('SubnetId');
  if (existing('SubnetId') && subnetId !== existing('SubnetId')) {
    throw new Error('Changing the subnet would replace the EC2 host and discard saved sign-ins.');
  }
  const filters = subnetId ? ['--subnet-ids', subnetId] :
    ['--filters', 'Name=default-for-az,Values=true', 'Name=map-public-ip-on-launch,Values=true'];
  const subnets = aws('ec2', 'describe-subnets', ...filters).Subnets;
  const offers = aws('ec2', 'describe-instance-type-offerings', '--location-type', 'availability-zone',
    '--filters', `Name=instance-type,Values=${type}`).InstanceTypeOfferings;
  const subnet = subnets.find(s => offers.some(o => o.Location === s.AvailabilityZone));
  if (!subnet) throw new Error(`Choose a public SUBNET_ID in a zone offering ${type}.`);
  return { InstanceType: type, VpcId: subnet.VpcId, SubnetId: subnet.SubnetId };
}

function discordConfig(setupOnly) {
  // The .env file may also contain a bot token for local command registration.
  const env = parseEnv(read('.env'));
  const config = {};
  for (const key of ['GUILD_ID', 'TEXT_CHANNEL_ID', 'VOICE_CHANNEL_ID', 'APPLICATION_ID', 'PUBLIC_KEY', 'STREAMER_ID']) {
    if (setupOnly && key === 'STREAMER_ID') continue;
    const name = `DISCORD_${key}`;
    const value = env[name];
    const valid = key === 'PUBLIC_KEY' ? /^[0-9a-f]{64}$/i : /^\d{17,20}$/;
    if (!valid.test(value)) throw new Error(`Check ${name} in .env`);
    config[name] = value;
  }
  return config;
}

function sourceArchive() {
  const files = ['Dockerfile', '.dockerignore', 'entrypoint.sh', 'package.json', 'package-lock.json',
    'worker.mjs', 'watch.mjs', 'host.mjs', 'discord.mjs', 'moviebox.mjs', 'interaction-response.mjs'];
  for (const file of files) {
    if (!lstatSync(file).isFile()) throw new Error(`Expected a regular file: ${file}`);
  }
  // Docker's Linux builder cannot restore macOS provenance attributes.
  const portable = process.platform === 'darwin'
    ? ['--no-mac-metadata', '--no-xattrs', '--no-acls', '--no-fflags'] : [];
  const archive = execFileSync('tar', ['--format=ustar', ...portable, '-czf', '-', '--', ...files], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  }).toString('base64');
  if (archive.length > 54000) throw new Error('Source bundle too large for one SSM command.');
  return archive;
}

function deployStack(template, discord, setupOnly, previous) {
  const parameters = {
    ...hostParameters(previous?.Parameters),
    SetupOnly: String(setupOnly),
    DiscordApplicationId: discord.DISCORD_APPLICATION_ID,
    DiscordPublicKey: discord.DISCORD_PUBLIC_KEY,
    DiscordGuildId: discord.DISCORD_GUILD_ID,
    DiscordTextChannelId: discord.DISCORD_TEXT_CHANNEL_ID,
  };
  const temp = mkdtempSync(join(tmpdir(), 'watchbot-'));
  try {
    const file = join(temp, 'stack.yaml');
    writeFileSync(file, template);
    execFileSync('aws', ['cloudformation', 'deploy', '--stack-name', stack, '--template-file', file,
      '--capabilities', 'CAPABILITY_IAM', '--no-fail-on-empty-changeset', '--parameter-overrides',
      ...Object.entries(parameters).map(([key, value]) => `${key}=${value}`)], { stdio: 'inherit' });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return Object.fromEntries(describeStack().Outputs.map(o => [o.OutputKey, o.OutputValue]));
}

async function startHost(id) {
  const ids = ['--instance-ids', id];
  const state = aws('ec2', 'describe-instances', ...ids).Reservations[0].Instances[0].State.Name;
  if (state === 'stopping') aws('ec2', 'wait', 'instance-stopped', ...ids);
  if (state === 'stopping' || state === 'stopped') aws('ec2', 'start-instances', ...ids);
  aws('ec2', 'wait', 'instance-running', ...ids);
  for (let attempt = 0; attempt < 60; attempt++) {
    const nodes = aws('ssm', 'describe-instance-information', '--filters', `Key=InstanceIds,Values=${id}`);
    if (nodes.InstanceInformationList[0]?.PingStatus === 'Online') return;
    await sleep(5000);
  }
  throw new Error(`SSM on ${id} is offline. Check its IAM profile and outbound internet route.`);
}

async function install(id, archive, config) {
  const env = Object.entries(config).map(([key, value]) => `${key}=${value}\n`).join('');
  const commands = [`archive='${archive}'`, `config='${Buffer.from(env).toString('base64')}'`, read('infra/install.sh')];
  const { Command } = aws('ssm', 'send-command', '--instance-ids', id,
    '--document-name', 'AWS-RunShellScript', '--parameters', JSON.stringify({ commands, executionTimeout: ['1200'] }));
  console.log(`Building on ${id} using SSM command ${Command.CommandId}`);
  for (let attempt = 0; attempt < 260; attempt++) {
    await sleep(5000);
    const result = aws('ssm', 'list-command-invocations', '--command-id', Command.CommandId, '--details');
    const invocation = result.CommandInvocations[0];
    if (!invocation || ['Pending', 'InProgress', 'Delayed'].includes(invocation.Status)) continue;
    if (invocation.Status === 'Success') return;
    throw new Error(`Installation ${invocation.Status}. Check SSM command ${Command.CommandId}.`);
  }
  throw new Error('Check the SSM command status before retrying.');
}

function stopFailedHost(id) {
  try {
    aws('ec2', 'stop-instances', '--instance-ids', id);
    console.error(`Requested shutdown of ${id} after deployment failed.`);
  } catch {
    console.error(`Automatic shutdown failed. Check EC2 and stop ${id} to end compute charges.`);
  }
}

async function deploy(template, setupOnly) {
  const discord = discordConfig(setupOnly);
  const archive = sourceArchive();
  const previous = describeStack();
  const wasSetup = previous?.Parameters?.some(p => p.ParameterKey === 'SetupOnly' && p.ParameterValue === 'true');
  if (setupOnly && previous && !wasSetup) {
    throw new Error('This stack already serves live commands. Use the existing desktop for sign-in.');
  }
  const { InstanceId, Region, QueueUrl, InteractionsUrl } = deployStack(template, discord, setupOnly, previous);
  console.log(`Host ${InstanceId} in ${Region}.`);
  const previousId = previous?.Outputs?.find(o => o.OutputKey === 'InstanceId')?.OutputValue;
  const newHost = !previous || (previousId && previousId !== InstanceId);
  try {
    if (!InstanceId || !Region || (!setupOnly && !QueueUrl)) throw new Error('Missing worker outputs in stack.yaml');
    const config = { ...discord, AWS_REGION: Region, INSTANCE_ID: InstanceId };
    if (setupOnly) config.WATCHBOT_SETUP_ONLY = '1';
    else {
      config.QUEUE_URL = QueueUrl;
      if (process.env.WATCHBOT_CHECK_SEARCH === '1') config.WATCHBOT_CHECK_SEARCH = '1';
      if (process.env.WATCHBOT_CAPTURE_DISCORD_FAILURE === '1') {
        config.WATCHBOT_CAPTURE_DISCORD_FAILURE = '1';
      }
    }
    await startHost(InstanceId);
    await install(InstanceId, archive, config);
  } catch (error) {
    if (InstanceId && (newHost || setupOnly)) stopFailedHost(InstanceId);
    throw error;
  }
  if (!setupOnly) console.log(`Discord interactions endpoint ${InteractionsUrl}`);
  console.log('Run the following command to access the desktop.');
  console.log(`aws ssm start-session --region ${Region} --target ${InstanceId} --document-name AWS-StartPortForwardingSession --parameters 'portNumber=6080,localPortNumber=6080'`);
}

try {
  const template = renderTemplate();
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || ![undefined, '--setup', '--render'].includes(mode)) {
    throw new Error('Usage: node infra/deploy.mjs [--setup | --render]');
  }
  if (mode === '--render') process.stdout.write(template);
  else await deploy(template, mode === '--setup');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
