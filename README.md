# Discord Watchbot

Start a watch party in your Discord server with a slash command. A member runs `/watch`, confirms the title privately, and Watchbot streams it into a voice channel with playback controls that the whole channel shares. The streaming machine runs in your own AWS account. It starts when someone asks for a stream and stops itself when idle.

> [!WARNING]
> **Experimental.** Slash commands go through a normal Discord application, but the stream comes from a separate Discord **user account** whose desktop client is driven by automation. Discord prohibits automating user accounts and can terminate that account, including in a private server. Read the [disclaimer](#disclaimer) before you deploy.

## Features

- **Slash commands.** `/watch title:Arrival`, `/watch title:The Wire season:2 episode:3` or `/watch link:<MovieBoxPro URL>` starts a stream. `/stop` ends it.
- **Private title confirmation.** The requester steps through up to five matches and confirms one before anything is streamed.
- **Shared playback controls.** One panel in the text channel lets members pause, play, go back or skip 15 seconds, switch to 2× speed, show English captions and stop.
- **Runs on demand.** A small Lambda function answers Discord and wakes an EC2 instance. The instance stops itself after 10 idle minutes.
- **Private by default.** The host accepts no inbound connections. You reach its desktop through an AWS Systems Manager tunnel, and the bot token stays encrypted in Parameter Store.
- **Testable before you deploy.** A registration check and a local preview exercise the Discord side without AWS. The test suite runs on local fixtures.

## How it works

```mermaid
flowchart LR
    D["Discord text channel<br/>members run /watch"]
    L["Lambda receiver<br/>verifies and queues"]
    Q["SQS queue"]
    H["EC2 host, on demand<br/>worker, Chromium player,<br/>Discord desktop client"]
    V["Discord voice channel"]
    D -->|"signed request"| L
    L --> Q
    Q --> H
    L -.->|"starts"| H
    H -->|"screen share"| V
    H -->|"replies and control panel"| D
```

1. A member runs `/watch` in the configured text channel. Discord sends the signed request to a Lambda function.
2. The function verifies the signature, checks the server and channel, queues the request and starts the EC2 host if it is stopped.
3. On the host, a container runs a virtual desktop with a Chromium window signed in to MovieBoxPro and the Discord desktop client signed in to a dedicated streaming account. The worker searches MovieBoxPro and replies privately with a title to confirm.
4. On **Confirm**, the worker opens the title in fullscreen, joins the voice channel as the streaming account, shares only the player window with its sound, and posts the control panel.
5. When the stream ends and no request arrives for 10 minutes, the worker stops the host.

Read more in the [architecture document](docs/architecture.md).

## Requirements

| You need | Notes |
| --- | --- |
| A Discord server you manage | To install the application and set channel permissions |
| A Discord application | Provides the commands and the control panel. Created in the Developer Portal. |
| A dedicated Discord user account | Joins voice and shares the player. Nitro on this account is needed for 1080p at 60 fps. |
| A MovieBoxPro account | Watchbot searches and plays titles with it. |
| An AWS account | Hosts the stack and pays for it. See [cost](#cost). |
| macOS or Linux with Node.js 22.12+, AWS CLI v2, the Session Manager plugin and `tar` | To register commands and deploy |

One deployment serves one server, one text channel and one voice channel, and plays one stream at a time.

## Quick start

The [setup guide](docs/setup.md) explains every step. In short:

1. **Create the Discord application** and install it in your server with the `applications.commands` and `bot` scopes. Add the streaming account to the server.

2. **Clone and configure.**

   ```sh
   git clone https://github.com/marksaviour/discord-watchbot.git
   cd discord-watchbot
   npm ci
   cp .env.example .env    # then fill in the Discord IDs, public key and bot token
   ```

3. **Register the commands and check the Discord side.** This needs no AWS account.

   ```sh
   npm run register -- --local-only    # create /watch and /stop in your server
   npm run register -- --check         # verify the bot, server, channels and commands
   npm run preview                     # optional: try the commands with sample titles
   ```

4. **Deploy to AWS.** This starts billing.

   ```sh
   npm run register         # store the bot token in Parameter Store
   node infra/deploy.mjs    # create the stack and install the worker
   ```

5. **Sign in on the private desktop.** Run the `aws ssm start-session` command that the deployment prints, open <http://127.0.0.1:6080/vnc.html>, and sign in to MovieBoxPro and to Discord with the streaming account.

6. **Connect Discord.** Paste the printed endpoint into the application's **Interactions Endpoint URL**.

7. **Watch something.** Run `/watch title:Arrival` in your text channel and choose **Confirm**.

## Usage

| Command | Effect |
| --- | --- |
| `/watch title:<name>` | Search for a film or series and confirm a match |
| `/watch title:<name> season:<n> episode:<n>` | Choose an episode. Both default to 1. |
| `/watch link:<MovieBoxPro URL>` | Use a film or series page instead of searching |
| `/stop` | End the stream. For the requester and server administrators. |

While a stream is running, anyone in the text channel can use the shared control panel:

| Button | Effect |
| --- | --- |
| **Pause** / **Play** | Hold and resume playback |
| **Back 15s** / **Skip 15s** | Seek, also while paused |
| **2×** / **1×** | Switch between double and normal speed |
| **Show captions** / **Hide captions** | Turn English captions on or off for everyone |
| **Stop** | End the stream for everyone |

A stream also ends when the title finishes, after 90 seconds without progress, or after six hours. See [using Watchbot](docs/usage.md) for the details, limits and messages.

## Configuration

Local settings live in `.env`, which Git ignores:

| Variable | Value |
| --- | --- |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY` | From the application's **General Information** page |
| `DISCORD_BOT_TOKEN` | From the application's **Bot** page. Stored in AWS by `npm run register`, never sent to the host by the deployment. |
| `DISCORD_GUILD_ID` | Your server's ID |
| `DISCORD_TEXT_CHANNEL_ID` | The channel where members run commands |
| `DISCORD_VOICE_CHANNEL_ID` | The voice channel where the stream appears |
| `DISCORD_STREAMER_ID` | The user ID of the streaming account |

Deployment options such as `INSTANCE_TYPE` and `SUBNET_ID`, every command and the built-in limits are in the [configuration reference](docs/configuration.md).

## Cost

You pay AWS for the host while it runs and for its 20 GiB disk all the time. With the default `c6a.xlarge` instance, 20 running hours a month cost about **$5.59** in London or **$4.76** in Northern Virginia for compute, the public IPv4 address and the disk. These December 2026 estimates exclude data transfer, requests, subscriptions and tax. See [cost](infra/README.md#cost).

## Documentation

| Document | Read it to |
| --- | --- |
| [Setup guide](docs/setup.md) | Go from a fresh clone to a first stream |
| [Using Watchbot](docs/usage.md) | Learn the commands, the controls and the limits |
| [Deployment guide](infra/README.md) | Deploy, update, resize, estimate cost and remove the AWS stack |
| [Configuration reference](docs/configuration.md) | Look up a setting, command or limit |
| [Architecture](docs/architecture.md) | Understand the components, the request flow and the security model |
| [Troubleshooting](docs/troubleshooting.md) | Find the cause of an error message or log line |
| [Changelog](CHANGELOG.md) | See what changed between releases |

## Development

```sh
npm ci
npm test
```

The tests use local fixtures, synthetic media and simulated Discord and AWS responses. They contact no service. The browser suites are skipped unless `CHROME_PATH` points to a Chrome or Chromium executable:

```sh
CHROME_PATH="/path/to/chrome" npm test
```

## Contributing

Bug reports and pull requests are welcome. Watchbot depends on the user interfaces of the Discord client and MovieBoxPro, so reports about selectors that stopped working are especially useful. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## Security

Never post tokens, `.env` contents or desktop screenshots in an issue. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## Disclaimer

Watchbot is an independent project. It is not affiliated with, endorsed by or supported by Discord, MovieBoxPro or Amazon Web Services.

- **Discord.** Watchbot automates a regular Discord user account. [Discord prohibits this](https://support.discord.com/hc/en-us/articles/115002192352-Automated-User-Accounts-Self-Bots) and can terminate the account. Use a dedicated account and accept that risk before you deploy.
- **Content.** Watchbot operates a browser that is signed in with your own MovieBoxPro account. You are responsible for following the terms of every service you connect and the copyright law that applies to you. Stream only what you have the right to share with your audience.
- **Cost.** The deployment creates billable AWS resources in your account.
- **No warranty.** The software is provided as is. A change to the Discord client or to MovieBoxPro can break it without notice.

## License

[MIT](LICENSE)

## Acknowledgements

The MovieBoxPro selectors are based on the community project [moviebox-pro-tv](https://github.com/AHcoder23/moviebox-pro-tv/blob/main/tv.js).
