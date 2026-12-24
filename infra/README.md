# Deploy Watchbot on AWS

This guide covers the AWS side of Watchbot: what the deployment creates, how to deploy and update it, how to reach the private desktop, what it costs and how to remove it. For the complete path from a fresh clone, including the Discord application, follow the [setup guide](../docs/setup.md) and come back here from its step 7.

- [What gets deployed](#what-gets-deployed)
- [Prerequisites](#prerequisites)
- [AWS permissions](#aws-permissions)
- [Deploy](#deploy)
- [Reconnect to the desktop](#reconnect-to-the-desktop)
- [Check the catalog search](#check-the-catalog-search)
- [Update Watchbot](#update-watchbot)
- [Change the instance size](#change-the-instance-size)
- [Cost](#cost)
- [Security notes](#security-notes)
- [Retire the deployment](#retire-the-deployment)

## What gets deployed

`infra/deploy.mjs` creates one CloudFormation stack named `discord-watchbot` in the account and region your AWS CLI is configured for.

| Part | Details |
| --- | --- |
| Streaming host | One EC2 instance (`c6a.xlarge` by default) running Amazon Linux 2023 and Docker, with a 20 GiB encrypted gp3 disk and a public IPv4 address. No inbound access. Managed through Systems Manager. |
| Interactions endpoint | A Lambda function with a public function URL. It verifies Discord's signature, queues the request and starts the host. |
| Command queue | An encrypted SQS FIFO queue between the function and the host |
| Wake retry | An EventBridge rule that invokes the function every minute, to start the host for requests that arrived while it was shutting down |
| IAM roles | One for the host and one for the function, each limited to this stack's resources |

The [architecture document](../docs/architecture.md#aws-resources) lists every resource. To read the exact template, run `node infra/deploy.mjs --render`. It prints the template with the function's source embedded and contacts nothing.

## Prerequisites

- macOS or Linux, with `tar`
- Node.js 22.12 or newer, and `npm ci` run in the repository
- [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), configured for the account and region you want to use and be billed in
- The [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) for the AWS CLI
- A `.env` file with the Discord IDs and the public key, as described in the [setup guide](../docs/setup.md#4-configure-the-project)

By default the host goes into a public subnet of the region's default VPC. If the region has no default VPC, pass your own subnet with `SUBNET_ID`. It must have a route to an internet gateway.

## AWS permissions

The script runs with your AWS CLI credentials. CloudFormation also uses them to create the stack's resources, so they need the following.

| To | Your identity needs |
| --- | --- |
| Deploy the stack | CloudFormation change sets and stack reads. Creating, updating and deleting the stack's resources: an EC2 security group, launch template and instance; IAM roles, policies and an instance profile, including passing the roles; and for a live deployment, an SQS queue, a Lambda function with its URL and permissions, and an EventBridge rule. |
| Choose a subnet | `ec2:DescribeSubnets`, `ec2:DescribeInstanceTypeOfferings` |
| Start and stop the host | `ec2:DescribeInstances`, `ec2:StartInstances`, `ec2:StopInstances` |
| Install on the host | `ssm:DescribeInstanceInformation`, `ssm:SendCommand`, `ssm:ListCommandInvocations` |
| Open the desktop tunnel | `ssm:StartSession` on the instance |
| Store the bot token with `npm run register` | `ssm:PutParameter` |

An administrator role in an account you use for this purpose is the simplest choice. The stack creates IAM roles, so the script passes `CAPABILITY_IAM` to CloudFormation.

## Deploy

Run every command from the repository, with the same AWS account and region each time.

| Command | Creates | Use it to |
| --- | --- | --- |
| `node infra/deploy.mjs --render` | Nothing | Read the template |
| `node infra/deploy.mjs --setup` | The host only | Sign in before commands go live |
| `node infra/deploy.mjs` | Everything | Go live, and later update |

### Sign in before going live

This step is optional. It creates the host and its private desktop without the endpoint, queue, function, schedule or worker permissions, so no Discord command can reach it.

```sh
node infra/deploy.mjs --setup
```

- `.env` needs the application ID, the public key, the server ID and both channel IDs. It doesn't need the bot token or `DISCORD_STREAMER_ID`.
- EC2 billing starts.
- The desktop shows a Chromium window on MovieBoxPro and the Discord client. Nothing is automated in this mode.
- The host powers off 45 minutes after a successful `--setup` deployment, and 45 minutes after every later start while it is in this mode. Stop the instance sooner if you finish early.
- A stack that already serves live commands can't be put back into this mode.

Sign in as described in the [setup guide](../docs/setup.md#8-sign-in-on-the-private-desktop), then deploy for playback. The sign-ins carry over.

### Deploy for playback

```sh
node infra/deploy.mjs
```

The script:

1. Checks the Discord values in `.env` and packages the source for the host.
2. Chooses the subnet and creates or updates the stack. On the first run this starts AWS billing.
3. Starts the host if it is stopped and waits for Systems Manager to reach it.
4. Builds the container image on the host and replaces the running container. If the new container doesn't come up, the previous one is restored and the script fails.
5. Prints the instance ID and region, the interactions endpoint, and the command that opens the desktop tunnel.

Then:

1. Run the printed `aws ssm start-session` command and leave it open. Open <http://127.0.0.1:6080/vnc.html>, choose **Connect** and sign in to both sites, as described in the [setup guide](../docs/setup.md#8-sign-in-on-the-private-desktop). Close the tunnel with Ctrl+C when you finish.
2. Paste the printed endpoint into the Discord application's **Interactions Endpoint URL**.
3. If you registered the commands with `--local-only`, run `npm run register` in this account and region before the first stream. Otherwise confirming a title fails with [a missing credential](../docs/troubleshooting.md#the-token-is-missing).

On its first start the worker keeps the host up for 45 minutes so you can sign in. After that it stops the host after 10 idle minutes.

If the deployment fails, see [troubleshooting](../docs/troubleshooting.md#deployment). When a new host fails to install, the script asks EC2 to stop it. Check that the instance isn't left running after any failed deployment.

## Reconnect to the desktop

To sign in again later, start the host and open the tunnel. Replace `i-EXAMPLE` with the instance ID that the deployment printed, and use the stack's region.

| Action | Command |
| --- | --- |
| Start the host | `aws ec2 start-instances --instance-ids i-EXAMPLE` |
| Open the tunnel once the host is online | `aws ssm start-session --target i-EXAMPLE --document-name AWS-StartPortForwardingSession --parameters 'portNumber=6080,localPortNumber=6080'` |
| Stop the host | `aws ec2 stop-instances --instance-ids i-EXAMPLE` |

Then open <http://127.0.0.1:6080/vnc.html> and choose **Connect**. Use Alt+Tab to switch between Chromium and Discord.

A live host stops itself after 10 idle minutes. Every request the worker handles restarts that timer, so running `/stop` in the watch channel while nothing is playing gives you another 10 minutes.

## Check the catalog search

After signing in, you can test the real MovieBoxPro search during a deployment:

```sh
WATCHBOT_CHECK_SEARCH=1 node infra/deploy.mjs
```

The new container runs one search for **Arrival** through the same code that `/watch` uses, once, when the worker starts. The check has no Discord recipient, no voice controls and can't start playback. It writes one line to the [worker log](../docs/troubleshooting.md#read-the-worker-log):

| Log line | Meaning |
| --- | --- |
| `Search check: Arrival film confirmation ready.` | Search works. |
| `Search check: sign-in required.` | MovieBoxPro is signed out in the player. |
| `Search check: no titles returned.` or `a different title was returned first.` | The search ran but didn't return the expected result. |
| `Search check: unexpected page.`, `timed out.` or `failed.` | The search page didn't load as expected. |

The line never includes links. This check doesn't cover Discord: test a slash command in the watch channel as well.

## Update Watchbot

Deploy again between streams. Replacing the container ends a stream that is running.

```sh
git pull
npm ci
node infra/deploy.mjs
npm run register -- --check
```

The image is built on the host before the running container is stopped. The last command needs the bot token in `.env`. If it reports an outdated command, run `npm run register -- --local-only`.

The script sends the host only what the container needs: the Docker files, the package manifests, the entry point, the worker's modules, and the Discord IDs and public key. The bot token is never sent. These build inputs appear in Systems Manager's command history for the account, so keep credentials out of source files.

Sign-ins persist across updates and stops in the `watchbot-profile` Docker volume on the host's disk. Replacing the host or deleting the stack erases them.

If you recreate a channel, update its ID in `.env` and deploy again.

## Change the instance size

The default `c6a.xlarge` encodes video in software. Check playback with a viewer before choosing something smaller.

```sh
INSTANCE_TYPE=c6a.large node infra/deploy.mjs
```

Allowed types are `c6a.large`, `c6a.xlarge`, `c6a.2xlarge`, `c7a.xlarge` and `c7i.xlarge`. Later deployments keep the type you chose. A resize can restart the host, so do it between streams. Results depend on the title, the Discord client and the connection.

The subnet can't be changed after the stack is created. The script refuses, because a different subnet would replace the host and discard the saved sign-ins.

## Cost

You pay for the host only while it runs. The worker stops it after 10 idle minutes, and after 45 minutes on its first start.

| Item | Billed |
| --- | --- |
| EC2 compute | While the instance is running |
| Public IPv4 address | While the instance is running |
| 20 GiB gp3 disk | All the time, including while the instance is stopped |
| Data transfer out | Per gigabyte sent, mostly the video stream |
| Lambda, SQS, EventBridge, Parameter Store | Per request. The schedule invokes the function once a minute. |

With the default `c6a.xlarge`, 20 running hours a month cost about **$5.59** in London (`eu-west-2`) and about **$4.76** in Northern Virginia (`us-east-1`) for compute, the public IPv4 address and the disk. These estimates were made in December 2026 and exclude data transfer, requests, subscriptions and tax. Check the current [EC2](https://aws.amazon.com/ec2/pricing/on-demand/), [public IPv4](https://aws.amazon.com/vpc/pricing/) and [EBS](https://aws.amazon.com/ebs/pricing/) prices for your region.

A paused stream keeps the host running for up to six hours. If a deployment fails before the worker starts, nothing stops the host: check EC2 and stop it yourself.

## Security notes

- **No inbound access.** The security group has no inbound rules. Session Manager forwards port 6080 to the desktop, which listens only on the host's loopback interface.
- **The desktop has no password.** Anyone who can start a Session Manager session on the instance can use the signed-in accounts. Restrict that permission to trusted operators, keep the tunnel private and close it after signing in.
- **Sign-ins are stored on the host.** They live in the `watchbot-profile` volume on the encrypted disk.
- **The bot token stays in Parameter Store.** The host role can read that one parameter. The function can't.
- **Dedicate the instance to Watchbot.** The container runs as a non-root user, with the internal sandboxes of Chromium and the Discord client disabled.
- **Client modifications are unsupported.** A fresh installation uses the stock Discord client, and Watchbot is written for it. Anything you add to the client on the desktop is stored in the profile volume, can stop working when Discord updates, and is restricted by [Discord's terms](https://discord.com/terms), which can cost you the account.

See [SECURITY.md](../SECURITY.md) for how to report a vulnerability.

## Retire the deployment

1. Delete the stack. This removes the host, its disk and the saved sign-ins.

   ```sh
   aws cloudformation delete-stack --stack-name discord-watchbot
   ```

2. Delete the bot token. `npm run register` created it outside the stack.

   ```sh
   aws ssm delete-parameter --name /discord-watchbot/APPLICATION_ID/bot-token
   ```

3. In the Discord Developer Portal, clear **Interactions Endpoint URL**, or delete the application. Remove the application and the streaming account from your server if you no longer need them.
