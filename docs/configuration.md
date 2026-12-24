# Configuration reference

Watchbot has three kinds of settings: the values in your local `.env` file, optional variables you set in the shell when you deploy, and constants in the source. This page lists all three, plus every command.

## Local settings in `.env`

Copy `.env.example` to `.env` and fill it in. The [setup guide](setup.md#4-configure-the-project) explains where each value comes from.

| Variable | Format | Value |
| --- | --- | --- |
| `DISCORD_APPLICATION_ID` | 17 to 20 digits | The application's ID |
| `DISCORD_PUBLIC_KEY` | 64 hexadecimal characters | The application's public key, used to verify Discord's signatures |
| `DISCORD_GUILD_ID` | 17 to 20 digits | The server |
| `DISCORD_TEXT_CHANNEL_ID` | 17 to 20 digits | The watch channel, where members run commands |
| `DISCORD_VOICE_CHANNEL_ID` | 17 to 20 digits | The voice channel where the stream appears |
| `DISCORD_STREAMER_ID` | 17 to 20 digits | The user ID of the streaming account |
| `DISCORD_BOT_TOKEN` | Secret | The application's bot token |

Not every tool needs every value:

| Variable | `register` | `register -- --check` | `preview` | `deploy.mjs --setup` | `deploy.mjs` |
| --- | :---: | :---: | :---: | :---: | :---: |
| `DISCORD_APPLICATION_ID` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `DISCORD_PUBLIC_KEY` | | | | ✓ | ✓ |
| `DISCORD_GUILD_ID` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `DISCORD_TEXT_CHANNEL_ID` | | ✓ | ✓ | ✓ | ✓ |
| `DISCORD_VOICE_CHANNEL_ID` | | ✓ | ✓ | ✓ | ✓ |
| `DISCORD_STREAMER_ID` | | | | | ✓ |
| `DISCORD_BOT_TOKEN` | ✓ | ✓ | ✓ | | |

The `register` column also applies to `register -- --local-only`.

**Where the token goes.** `npm run register` copies the token to AWS Systems Manager Parameter Store as a SecureString named `/discord-watchbot/<application-id>/bot-token`. The deployment script never reads it and never sends it to the host. After registration you can remove the value from `.env`. Put it back, and register again, when you rotate the token.

**How the file is loaded.** `npm run register` and `npm run preview` load `.env` with Node's `--env-file` option, so both fail if the file is missing. `infra/deploy.mjs` parses `.env` itself and takes the Discord values only from that file.

## Deployment options

Set these in the shell when you run `node infra/deploy.mjs`. All are optional.

| Variable | Default | Effect |
| --- | --- | --- |
| `INSTANCE_TYPE` | The stack's current type, or `c6a.xlarge` for a new stack | EC2 instance type. Allowed: `c6a.large`, `c6a.xlarge`, `c6a.2xlarge`, `c7a.xlarge`, `c7i.xlarge`. |
| `SUBNET_ID` | The stack's current subnet, or a public subnet of the default VPC in a zone that offers the instance type | Subnet for the host. It needs a route to an internet gateway. It can't be changed once the stack exists, because that would replace the host and discard the saved sign-ins. |
| `WATCHBOT_CHECK_SEARCH=1` | Off | After the worker starts, it runs one search for "Arrival" and writes the outcome to its log. See [check the catalog search](../infra/README.md#check-the-catalog-search). |
| `WATCHBOT_CAPTURE_DISCORD_FAILURE=1` | Off | If Discord's screen-sharing controls can't be opened, the worker saves one screenshot of the Discord window. See [capture a screen-sharing failure](troubleshooting.md#capture-a-screen-sharing-failure). |

The two `WATCHBOT_` options apply to the container installed by that deployment. Deploy again without them to turn them off. Neither has any effect with `--setup`.

The script calls the AWS CLI, so the usual AWS settings select the account and region, for example `AWS_PROFILE` and `AWS_REGION`. `npm run register` uses the AWS SDK for JavaScript instead. It reads `AWS_PROFILE`, `AWS_REGION` and the region in your AWS config file, but not `AWS_DEFAULT_REGION`. Use one account and one region for both: each command prints the region it used.

```sh
INSTANCE_TYPE=c6a.large node infra/deploy.mjs
SUBNET_ID=subnet-0123456789abcdef0 node infra/deploy.mjs
WATCHBOT_CHECK_SEARCH=1 node infra/deploy.mjs
```

## Commands

| Command | What it does | Contacts |
| --- | --- | --- |
| `npm ci` | Installs the dependencies from the lockfile | npm registry |
| `npm run register -- --local-only` | Creates or updates `/watch` and `/stop` in your server | Discord |
| `npm run register -- --check` | Verifies the bot, server, channels and commands without changing anything | Discord, read-only |
| `npm run register` | Creates or updates the commands, then stores the bot token in Parameter Store | Discord, AWS |
| `npm run preview` | Answers commands from a sample catalog for ten minutes, with no playback | Discord |
| `npm test` | Runs the test suite on local fixtures | Nothing |
| `node infra/deploy.mjs --render` | Prints the complete CloudFormation template | Nothing |
| `node infra/deploy.mjs --setup` | Creates only the private sign-in desktop | AWS |
| `node infra/deploy.mjs` | Creates or updates the full stack and installs the current source on the host | AWS |
| `npm start` | Starts the worker. The container runs this; it is not meant for your computer. | |

`npm run register` accepts at most one option. Anything else stops with a usage message before contacting Discord. `infra/deploy.mjs` behaves the same way.

## Settings the deployment manages

You don't set these. They are listed so you can recognise them in the template, on the host and in the source.

**Worker container.** The deployment script writes an environment file for the container:

| Variable | Value |
| --- | --- |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_GUILD_ID`, `DISCORD_TEXT_CHANNEL_ID`, `DISCORD_VOICE_CHANNEL_ID` | Copied from `.env` |
| `DISCORD_STREAMER_ID` | Copied from `.env`, except with `--setup` |
| `AWS_REGION`, `INSTANCE_ID` | Stack outputs |
| `QUEUE_URL` | Stack output, except with `--setup` |
| `WATCHBOT_SETUP_ONLY=1` | Only with `--setup`. The container starts the desktop without the worker. |
| `WATCHBOT_CHECK_SEARCH`, `WATCHBOT_CAPTURE_DISCORD_FAILURE` | Only when set to `1` for that deployment |

The image itself sets `DISPLAY=:99`, `CHROME_PATH=/usr/bin/chromium`, `XDG_CONFIG_HOME=/home/node/profile/config` and `PULSE_RUNTIME_PATH=/dev/shm/watchbot-pulse`.

**Lambda function.** CloudFormation sets `APPLICATION_ID`, `GUILD_ID`, `TEXT_CHANNEL_ID`, `PUBLIC_KEY`, `QUEUE_URL` and `INSTANCE_ID`.

**Tests.** `CHROME_PATH` points the browser tests at a Chrome or Chromium executable. See [contributing](../CONTRIBUTING.md#run-the-tests).

## Fixed names

| Item | Name |
| --- | --- |
| CloudFormation stack | `discord-watchbot` |
| Bot token parameter | `/discord-watchbot/<application-id>/bot-token` |
| Container | `watchbot` |
| Image | `watchbot:current` |
| Profile volume | `watchbot-profile`, mounted at `/home/node/profile` |
| Desktop port | `6080` on the host's loopback interface (noVNC) |
| Ports inside the container | `5900` for VNC and `9222` for Discord's debugging interface, both on loopback |

## Built-in limits

These are constants in the source. To change one, edit the file and deploy again.

| Behaviour | Value | Defined in |
| --- | --- | --- |
| Idle shutdown | 10 minutes without a request or an active stream | `worker.mjs` |
| Sign-in window on the worker's first start | 45 minutes | `worker.mjs` |
| Shutdown in `--setup` mode | 45 minutes after each start | `infra/install.sh` |
| Longest stream | 6 hours | `host.mjs` |
| Stall timeout | 90 seconds without playback progress | `host.mjs` |
| Automatic resume after an unexpected pause | Up to 3 attempts a minute, at least 5 seconds apart | `host.mjs` |
| Title confirmation window | 5 minutes | `watch.mjs` |
| Search results offered | 5 | `moviebox.mjs` |
| Back and skip step | 15 seconds | `moviebox.mjs` |
| Requests kept in the queue | 10 minutes | `infra/stack.yaml` |
| Signature timestamp tolerance | 60 seconds | `infra/interaction.cjs` |
| Preview duration | 10 minutes | `tools/preview.mjs` |
| Desktop size | 1920×1080 | `entrypoint.sh` |
| Host disk | 20 GiB encrypted gp3 | `infra/stack.yaml` |
