# Setup guide

This guide takes you from a fresh clone to a first stream. It is written for the person who will operate Watchbot: you need to manage a Discord server and an AWS account.

1. [Check the prerequisites](#1-check-the-prerequisites)
2. [Create the Discord application](#2-create-the-discord-application)
3. [Prepare your server](#3-prepare-your-server)
4. [Configure the project](#4-configure-the-project)
5. [Register the commands and test them locally](#5-register-the-commands-and-test-them-locally)
6. [Store the bot token in AWS](#6-store-the-bot-token-in-aws)
7. [Deploy to AWS](#7-deploy-to-aws)
8. [Sign in on the private desktop](#8-sign-in-on-the-private-desktop)
9. [Point Discord at the endpoint](#9-point-discord-at-the-endpoint)
10. [Run a first stream](#10-run-a-first-stream)

Steps 1 to 5 cost nothing and need no AWS account. AWS billing starts at step 7.

## Before you start

> [!WARNING]
> Watchbot streams from a regular Discord **user account** whose desktop client is driven by automation. Discord prohibits automating user accounts and can terminate that account, including in a private server. Use a dedicated account you can afford to lose, never your own. See [Discord's policy on automated user accounts](https://support.discord.com/hc/en-us/articles/115002192352-Automated-User-Accounts-Self-Bots) and the [disclaimer](../README.md#disclaimer).

Watchbot serves one Discord server, one text channel and one voice channel per deployment, and plays one stream at a time.

## 1. Check the prerequisites

**On your computer**

| Tool | Why |
| --- | --- |
| macOS or Linux | The deployment script runs `aws` and `tar` from a POSIX shell. Windows is untested. |
| [Node.js](https://nodejs.org/) 22.12 or newer | Runs the registration, preview and deployment scripts |
| [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html), signed in with a default region | Deploys the stack. Only needed from step 6. |
| [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) | Opens the tunnel to the private desktop. Only needed from step 8. |
| `tar` and `git` | Package the source for the host and clone the repository |

**Accounts**

| Account | Notes |
| --- | --- |
| A Discord server you manage | You install the app and set channel permissions. |
| A dedicated Discord user account | The **streaming account**. It joins the voice channel and shares the player. Watchbot asks Discord for 1080p at 60 fps, which needs Nitro on this account. Without it, Watchbot falls back to a lower setting. |
| A MovieBoxPro account | Signed in on the streaming desktop. Watchbot searches and plays with this account. |
| An AWS account | Hosts the stack. See the [AWS permissions](../infra/README.md#aws-permissions) the deploying identity needs. |
| A second Discord account or device | To check picture and sound as a viewer in step 10 |

## 2. Create the Discord application

The application provides the `/watch` and `/stop` commands and posts the control panel. It is separate from the streaming account.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create a new application. Its name is what members see as the bot's name.
2. On **General Information**, note the **Application ID** and the **Public Key**.
3. On **Bot**, reset the token and copy it. Discord shows a token only once. Treat it like a password. Watchbot needs no privileged gateway intents.
4. On **Installation**, enable **Guild Install** and select the `applications.commands` and `bot` scopes. Open the install link and add the application to your server.
5. Leave **Interactions Endpoint URL** empty for now. You fill it in at step 9.

## 3. Prepare your server

1. Choose the text channel where members will run commands (the **watch channel**) and the voice channel where the stream will appear.
2. Give the application's bot these channel permissions:

   | Channel | Permissions | Used for |
   | --- | --- | --- |
   | Watch channel | **View Channel**, **Send Messages** | Posting and editing the control panel |
   | Voice channel | **View Channel**, **Connect** | Checking the streaming account's [voice state](https://docs.discord.com/developers/resources/voice) |

3. Add the streaming account to the server and give it **View Channel**, **Connect**, **Speak** and **Video** in the voice channel.
4. Give trusted members **View Channel** and **Use Application Commands** in the watch channel. In **Server Settings → Integrations → Watchbot → Manage**, allow their role and the watch channel. If `/watch` has its own [command permissions](https://docs.discord.com/developers/interactions/application-commands#permissions), check those too. Keep access limited to trusted members because they can start the EC2 instance, which costs money, and control playback for everyone.
5. Enable Developer Mode in **User Settings → Advanced**. Then right-click the server, each channel and the streaming account to copy their IDs.

## 4. Configure the project

```sh
git clone https://github.com/marksaviour/discord-watchbot.git
cd discord-watchbot
npm ci
cp .env.example .env
```

Fill in `.env`. Every ID is a number of 17 to 20 digits.

| Variable | Value |
| --- | --- |
| `DISCORD_APPLICATION_ID` | Application ID from **General Information** |
| `DISCORD_PUBLIC_KEY` | Public Key from **General Information** (64 hexadecimal characters) |
| `DISCORD_GUILD_ID` | Server ID |
| `DISCORD_TEXT_CHANNEL_ID` | Watch channel ID |
| `DISCORD_VOICE_CHANNEL_ID` | Voice channel ID |
| `DISCORD_STREAMER_ID` | User ID of the streaming account |
| `DISCORD_BOT_TOKEN` | Bot token from the **Bot** page |

Keep `.env` private. Git ignores it. The deployment script reads the IDs and the public key from it and never sends the token to the host. See the [configuration reference](configuration.md) for which tool reads which value.

## 5. Register the commands and test them locally

These checks use only Discord. Run them in order.

```sh
npm run register -- --local-only
npm run register -- --check
```

The first command creates or updates `/watch` and `/stop` in your server and skips AWS:

```text
Registered /watch in server 123456789012345678.
Registered /stop in server 123456789012345678.
```

The second command only reads. It confirms that the token belongs to the application, that the bot can see the server and both channels, that the channels have the right types, and that both commands are current:

```text
Verified bot 123456789012345678, server 123456789012345678, both channels, /watch and /stop.
```

The check also warns about restrictive `/watch` defaults and Discord integration rules, or if Discord won't return the rules. It leaves settings unchanged and cannot verify an individual member's access. During the preview or after deployment, try `/watch` with a trusted member who isn't an administrator.

Neither command prints the token. If one fails, see [troubleshooting](troubleshooting.md#registration-and-preview).

### Optional: try the commands in Discord

```sh
npm run preview
```

While **Interactions Endpoint URL** is empty, this connects to Discord for ten minutes and answers `/watch` and `/stop` privately from a two-title sample catalog, **Arrival** and **The Wire**. Every reply starts with "Test only · No playback". Try `/watch title:Arrival` and choose **Confirm**. The preview acknowledges the click without opening MovieBoxPro, joining voice or starting anything in AWS. Press Ctrl+C to end it early.

## 6. Store the bot token in AWS

Use the AWS account and region you will deploy to.

```sh
npm run register
```

This registers the commands again and stores the bot token in AWS Systems Manager Parameter Store as an encrypted SecureString named `/discord-watchbot/<application-id>/bot-token`. Your AWS identity needs `ssm:PutParameter`. The command prints the region it used:

```text
Stored the bot token in Parameter Store in eu-west-2.
```

The worker reads the token from there when it starts a stream. Run this command again whenever you rotate the token.

## 7. Deploy to AWS

> [!IMPORTANT]
> This step creates billable resources. See [cost](../infra/README.md#cost) for an estimate and [retire the deployment](../infra/README.md#retire-the-deployment) for how to remove them.

There are two ways to deploy. Both end with the same stack.

**Deploy everything now.** Commands go live as soon as you complete step 9. The host stays up for 45 minutes after its first start so you can sign in.

```sh
node infra/deploy.mjs
```

**Sign in first, go live later.** Choose this if you'd like to finish the sign-ins before the command handling exists, or if you don't have the streaming account's user ID yet. This mode needs neither `DISCORD_STREAMER_ID` nor the bot token.

```sh
node infra/deploy.mjs --setup   # desktop only, no commands
# complete step 8, then:
node infra/deploy.mjs           # add command handling
```

The script creates or updates a CloudFormation stack named `discord-watchbot`, starts the host, builds the container on it and waits for it to come up. Building the image downloads the desktop packages and the Discord client, so the first deployment takes the longest. Along with CloudFormation's progress messages, it prints what you need for the next two steps:

```text
Host i-0123456789abcdef0 in eu-west-2.
Building on i-0123456789abcdef0 using SSM command 01234567-89ab-cdef-0123-456789abcdef
Discord interactions endpoint https://example.lambda-url.eu-west-2.on.aws/
Run the following command to access the desktop.
aws ssm start-session --region eu-west-2 --target i-0123456789abcdef0 --document-name AWS-StartPortForwardingSession --parameters 'portNumber=6080,localPortNumber=6080'
```

Check that the region matches the one printed in step 6. With `--setup`, the endpoint line is absent.

To see the template without deploying anything, run `node infra/deploy.mjs --render`. The [deployment guide](../infra/README.md) covers what the stack contains, subnet and instance choices, and updates.

## 8. Sign in on the private desktop

The host accepts no inbound connections. You reach its desktop through a Session Manager tunnel that only you can open.

1. Run the `aws ssm start-session` command printed by the deployment and leave that terminal open.
2. Open <http://127.0.0.1:6080/vnc.html> and choose **Connect**. You see a 1920×1080 desktop with a Chromium window and the Discord client. Use Alt+Tab to switch between them.
3. In Chromium, sign in to MovieBoxPro. Use the site's account linking option if it offers one, or sign in directly. Avoid saving passwords in the browser.
4. In Discord, sign in with the streaming account. Then:
   - set the language to English, because Watchbot finds Discord's controls by their English labels
   - make sure your server is in the server list and the voice channel is visible in its channel list
   - leave the streaming account out of any call
5. Close any extra Chromium tabs. Watchbot refuses to stream unless exactly one tab is open.
6. Press Ctrl+C in the terminal to close the tunnel.

Sign-ins are stored on the host's encrypted disk and survive stops and updates.

> [!NOTE]
> The desktop has no password. Anyone who can open a Session Manager session to the instance can use the signed-in accounts, so restrict that access in AWS and close the tunnel when you finish.

The host shuts down by itself: 45 minutes after its first start, or after each start with `--setup`, and after 10 idle minutes from then on. If it stops before you finish, see [reconnect to the desktop](../infra/README.md#reconnect-to-the-desktop).

## 9. Point Discord at the endpoint

1. In the Developer Portal, open the application's **General Information** page.
2. Paste the `Discord interactions endpoint` URL from step 7 into **Interactions Endpoint URL** and save.

Discord tests the endpoint when you save. From now on Discord sends commands to AWS, and `npm run preview` no longer receives them.

## 10. Run a first stream

1. Join the voice channel with your second account or device.
2. In the watch channel, run `/watch title:Arrival` and choose **Confirm**. If the host is stopped, the request starts it and the reply arrives once the worker is ready.
3. Check the picture and the sound as a viewer. Watchbot verifies that Discord reports the streaming account as live, but only a receiving device can confirm what viewers get.
4. Try the buttons on the control panel, then press **Stop**. The streaming account leaves the voice channel.
5. Ten minutes later, confirm that the instance has stopped:

   ```sh
   aws ec2 describe-instances --instance-ids i-0123456789abcdef0 \
     --query 'Reservations[0].Instances[0].State.Name' --output text
   ```

If a step fails, the private reply names the stage that failed. Look it up in [troubleshooting](troubleshooting.md).

## Next steps

- [Using Watchbot](usage.md): share this with your members.
- [Deployment guide](../infra/README.md): updates, instance sizes, cost and removal.
- [Configuration reference](configuration.md): every setting and command.
- [Architecture](architecture.md): how the pieces fit together.
