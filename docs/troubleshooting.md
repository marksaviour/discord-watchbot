# Troubleshooting

Start with the message Watchbot sent. Replies name the stage that failed without revealing private details. Then check the worker's log, which uses the same stage names.

- [Read the worker log](#read-the-worker-log)
- [Registration and preview](#registration-and-preview)
- [Deployment](#deployment)
- [The private desktop](#the-private-desktop)
- [Commands get no answer](#commands-get-no-answer)
- [Search and links](#search-and-links)
- [The stream doesn't start](#the-stream-doesnt-start)
- [Problems during a stream](#problems-during-a-stream)
- [The instance and your bill](#the-instance-and-your-bill)
- [Log reference](#log-reference)

In the commands below, replace `i-EXAMPLE` with your instance ID. The deployment prints it, and it is the `InstanceId` output of the `discord-watchbot` stack. Use the AWS account and region of that stack.

## Read the worker log

The worker writes to the container's log on the host. Open a shell on the host with Session Manager, then read it with Docker:

```sh
aws ssm start-session --target i-EXAMPLE
sudo docker logs --tail 100 watchbot
```

The instance must be running. Start it first if needed: `aws ec2 start-instances --instance-ids i-EXAMPLE`. Docker keeps up to three 10 MB log files for the container.

The worker logs fixed phrases only. Browser errors can contain private page addresses, so they are never written out. The [log reference](#log-reference) lists every line.

## Registration and preview

| Message | Cause | Fix |
| --- | --- | --- |
| `node: .env: not found` | `.env` doesn't exist. | `cp .env.example .env` and fill it in. |
| `Set the application ID, server ID and local DISCORD_BOT_TOKEN.` | One of the three is missing, or an ID isn't 17 to 20 digits. | Correct `.env`. |
| `Could not register /watch (HTTP 401).` | Discord rejected the bot token. | Reset the token on the **Bot** page and update `.env`. |
| `Could not register /watch (HTTP 403).` | The application isn't installed in that server with the `applications.commands` scope, or the server ID is wrong. | Install the application with both scopes. Check `DISCORD_GUILD_ID`. |
| `Could not register /watch. Check connectivity and bot configuration.` | The request never reached Discord. | Check your network connection. |
| `Set both Discord channel IDs.` | `--check` needs both channel IDs. | Fill in `DISCORD_TEXT_CHANNEL_ID` and `DISCORD_VOICE_CHANNEL_ID`. |
| `The bot token does not match the application ID.` | The token belongs to a different application. | Use the token and the ID from the same application. |
| `Could not check /guilds/… (HTTP 403)` or `(HTTP 404)` | The bot isn't a member of that server. | Install the application in the server. Check `DISCORD_GUILD_ID`. |
| `Could not check /channels/… (HTTP 403)` or `(HTTP 404)` | The bot can't see that channel, or the ID is wrong. | Give the bot **View Channel** there. Check the ID. |
| `Check the text channel type and server.` | The watch channel isn't a text channel, announcement channel or thread in that server. | Use the ID of a channel in the configured server. |
| `Check the voice channel type and server.` | The voice channel ID belongs to another kind of channel, such as a stage, or another server. | Use the ID of a regular voice channel. |
| `Missing or outdated /watch. Run registration again.` | The commands aren't registered, or were registered by an older version. | `npm run register -- --local-only` |
| The commands register, then an AWS error appears, such as `Region is missing` | No AWS credentials or region, or no `ssm:PutParameter` permission. `npm run register` reads the region from `AWS_REGION` or your AWS config file, and ignores `AWS_DEFAULT_REGION`. | Sign in with the AWS CLI and set a region. The commands are already registered. Run `npm run register` again when AWS access works. |

**The preview starts but Discord says "The application did not respond".** Discord sends interactions either to a connected bot or to the **Interactions Endpoint URL**, never both. Clear that field while you use the preview.

**`Preview disconnected (4004).`** Discord rejected the bot token. Other codes are listed in [Discord's gateway close codes](https://docs.discord.com/developers/topics/opcodes-and-status-codes#gateway-gateway-close-event-codes).

**The preview only knows two titles.** That is intended. It answers for **Arrival** and **The Wire**, rejects links, and never starts a stream.

## Deployment

| Message | Cause | Fix |
| --- | --- | --- |
| `Check DISCORD_… in .env` | That value is missing or has the wrong format. | IDs are 17 to 20 digits. The public key is 64 hexadecimal characters. |
| `ENOENT: no such file or directory, open '.env'` | `.env` doesn't exist. | Create it from `.env.example`. |
| `Choose a public SUBNET_ID in a zone offering c6a.xlarge.` | The region has no default VPC subnet in a zone that offers the instance type, or the subnet you named isn't in such a zone. | Pass `SUBNET_ID` for a public subnet in a suitable zone, or choose another `INSTANCE_TYPE`. |
| `Changing the subnet would replace the EC2 host and discard saved sign-ins.` | `SUBNET_ID` differs from the stack's subnet. | Deploy without `SUBNET_ID`. To move subnets, [retire the deployment](../infra/README.md#retire-the-deployment) and create it again. |
| `This stack already serves live commands. Use the existing desktop for sign-in.` | `--setup` was used on a stack that is already live. | Sign in on the existing desktop. See [reconnect to the desktop](../infra/README.md#reconnect-to-the-desktop). |
| `SSM on i-… is offline. Check its IAM profile and outbound internet route.` | The instance didn't register with Systems Manager within five minutes. | Make sure the subnet has a route to an internet gateway and assigns public addresses. |
| `Installation Failed. Check SSM command …` | The build or the container start failed on the host. | Read the command output, shown below. |
| `Another deployment is running.` in the command output | A previous installation is still running on the host. | Wait for it to finish, then deploy again. |
| `Worker failed at startup.` in the command output | The new container didn't stay up or its desktop didn't respond. The previous container, if any, was restored. | Read the [worker log](#read-the-worker-log) and the command output. |
| `Source bundle too large for one SSM command.` | The packaged source exceeds what one Run Command request can carry. | Reduce the size of the runtime modules. See [contributing](../CONTRIBUTING.md#deployment-constraints). |
| `Inline CloudFormation template exceeds 50 KiB` | `infra/interaction.cjs` grew too large to embed. | Shrink the handler. |

To read the output of the installation command:

```sh
aws ssm get-command-invocation --command-id COMMAND_ID --instance-id i-EXAMPLE \
  --query '[StandardOutputContent, StandardErrorContent]' --output text
```

If the first deployment of a host fails, or a `--setup` deployment fails, the script asks EC2 to stop the instance so it doesn't keep billing. If it reports `Automatic shutdown failed`, stop the instance yourself:

```sh
aws ec2 stop-instances --instance-ids i-EXAMPLE
```

A CloudFormation failure leaves details in the stack's events. View them in the CloudFormation console or with `aws cloudformation describe-stack-events --stack-name discord-watchbot`.

If the very first deployment fails inside CloudFormation, the stack is left in the `ROLLBACK_COMPLETE` state and can't be updated. Delete it with `aws cloudformation delete-stack --stack-name discord-watchbot`, fix the cause and deploy again.

## The private desktop

**The tunnel command fails with `SessionManagerPlugin is not found`.** Install the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).

**The tunnel command fails with `TargetNotConnected`.** The instance is stopped or still starting. Start it, wait a minute and try again.

**The page at `127.0.0.1:6080` doesn't load.** Keep the terminal with the tunnel open. If the tunnel is up and the page still fails, the container isn't running: read the [worker log](#read-the-worker-log).

**The host shuts down while you are signing in.** The worker stops the instance after 10 idle minutes, or 45 minutes on its first start. Start the instance again and reconnect. Every request the worker handles restarts the timer, including `/stop` when nothing is playing, so you can run `/stop` in the watch channel to buy another 10 minutes.

**The Chromium window is gone.** If the player window is closed while the worker is running, the worker treats it as a fault and stops the instance. Start the instance again and the window returns.

## Commands get no answer

**Members see “Missing Permissions” or can't find `/watch`, but administrators can use it.** Discord can block a command before it reaches Watchbot. Run `npm run register -- --check` to look for restricted command defaults or integration rules. The check only reads settings. If Discord won't return the rules, inspect them directly.

1. In the watch channel's **Edit Channel → Permissions**, check that the trusted role has **View Channel** and **Use Application Commands**. For a thread, check its parent channel.
2. In **Server Settings → Integrations → Watchbot → Manage**, check **Roles & Members** and **Channels**. If `@everyone` is denied, allow the trusted role and make sure affected members have it. Check that the watch channel is allowed even if **All Channels** is denied.
3. Check `/watch` for [separate command permissions](https://docs.discord.com/developers/interactions/application-commands#permissions), especially if Discord labels it **Not Synced**. Test again with a trusted member who isn't an administrator.

**Discord won't save the Interactions Endpoint URL.** Discord tests the endpoint with signed requests when you save.

- Check that `DISCORD_PUBLIC_KEY` in `.env` matches the application's public key. If you correct it, deploy again.
- Check that you pasted the whole URL printed by the deployment.
- A stack created with `--setup` has no endpoint. Run `node infra/deploy.mjs`.

**"The application did not respond".** Discord got no reply from the endpoint within three seconds. Check the URL in the Developer Portal against the stack's `InteractionsUrl` output.

**"Use the configured watch channel in your server."** The command was used outside the watch channel. If you recreated the channel, update `DISCORD_TEXT_CHANNEL_ID` in `.env` and deploy again.

**The private "thinking" message never resolves.** The request was queued but the worker didn't answer it.

1. Check the instance state: `aws ec2 describe-instances --instance-ids i-EXAMPLE --query 'Reservations[0].Instances[0].State.Name' --output text`.
2. If it is `running`, read the [worker log](#read-the-worker-log). `Waiting for watch commands.` means the worker is ready. `Worker startup or playback failure` means it could not start.
3. If it is `stopped` and stays that way, start it by hand and read the log.

Requests wait in the queue for 10 minutes. After that they are dropped and the member has to run the command again.

**"Watchbot is warming up. Try again." or "Could not queue your request. Please try again."** Temporary. Run the command again.

## Search and links

**"Could not complete title search. Please try again or ask a server administrator for help."** The search page didn't load as expected. The worker log shows `Failed during title search`. The usual cause is that MovieBoxPro is signed out in the player. Open the [private desktop](../infra/README.md#reconnect-to-the-desktop) and sign in again. To test the search without Discord, see [check the catalog search](../infra/README.md#check-the-catalog-search).

**"Could not read that MovieBoxPro link. Check the playback browser sign-in and try again."** The link has the right form, but the page didn't load or showed no title. Check the link in a browser, then check the sign-in as above.

**"No matches on MovieBoxPro. Try a different title."** The search worked and returned nothing. If this happens for every title, MovieBoxPro may have changed its search page. See [when Discord or MovieBoxPro changes](#when-discord-or-movieboxpro-changes).

## The stream doesn't start

After **Confirm**, a failed stream produces one of these private replies. The worker log shows `Stream setup stopped at <stage>.` with the same stage.

| Reply | Stage | Check |
| --- | --- | --- |
| Watchbot couldn’t verify the Discord desktop sign-in. | `Discord sign-in` | The Discord client on the desktop is signed in with the streaming account and showing a channel. |
| The bot’s streaming credential is missing. A server administrator must configure it before you can stream. | `voice credential lookup` | The bot token isn't in Parameter Store in the stack's account and region. See [the token is missing](#the-token-is-missing). |
| Watchbot couldn’t load the bot’s streaming credential. | `voice credential lookup` | Reading the token failed for a reason other than a missing parameter, such as a temporary AWS error. Try again. If it persists, check that the stack's `WorkerAccess` policy is still attached to the host role. |
| Watchbot couldn’t prepare the MovieBoxPro player. | `MovieBoxPro player preparation` | MovieBoxPro is signed in. The account can play this title. The season and episode exist. Only one Chromium tab is open. |
| Watchbot couldn’t put the MovieBoxPro player in fullscreen. | `fullscreen setup` | The video didn't fill the 1920×1080 desktop within four seconds. Try again. If it persists, look at the player on the private desktop. |
| Watchbot couldn’t confirm the Discord voice connection. | `voice connection` | The streaming account isn't already in a call. The server and the voice channel are visible in the Discord client. The account has **View Channel** and **Connect**. The bot has **View Channel** and **Connect** on the voice channel. Discord is set to English. |
| MovieBoxPro prepared the video. Discord couldn’t open the screen sharing controls. | `screen sharing` | A dialog may be covering Discord's call controls. See [capture a screen-sharing failure](#capture-a-screen-sharing-failure). |
| MovieBoxPro prepared the video. Discord couldn’t select the player window to share. | `screen sharing` | The player window is missing from the **Applications** tab of Discord's sharing dialog. |
| MovieBoxPro prepared the video. Discord couldn’t set the stream quality. | `screen sharing` | Discord's quality options didn't respond as expected. |
| MovieBoxPro prepared the video. Discord couldn’t finish setting up shared audio. | `screen sharing` | **Mute stream audio** couldn't be turned off in the sharing options. |
| MovieBoxPro prepared the video. Discord couldn’t complete the Go Live step. | `screen sharing` | The sharing dialog didn't close after the window was selected. |
| MovieBoxPro prepared the video. Watchbot couldn’t verify the Discord stream. | `screen sharing` | Discord didn't report the account as live within 15 seconds. Check that the streaming account has the **Video** permission in the voice channel. |
| Watchbot couldn’t resume playback in MovieBoxPro. | `playback` | The player left fullscreen or didn't start within 12 seconds. Try again. |
| Could not complete stream setup. Please try again or ask a server administrator for help. | Any | Read the worker log for the stage. |

For a voice connection failure, look for `Discord voice connection stopped at <step> dialog=<true|false>.` The step identifies the desktop, server selection, channel selection, join controls or voice state verification. If `dialog=true`, check the [private desktop](../infra/README.md#reconnect-to-the-desktop) for a prompt covering Discord. Watchbot closes the **NEW! Bookmarks** and **Cheers to your crew** notices and handles the call survey and Push to Talk prompt. Other prompts may need your attention.

For the `screen sharing` rows, the log also has `Discord sharing stopped at <step>.` where the step is `picker`, `window`, `quality`, `audio`, `go-live` or `verification`.

A failed confirmation uses up the selection. Run `/watch` again after fixing the cause.

### The token is missing

The worker log shows `Failed during stream setup (ParameterNotFound).` Search works, because it only needs the signed-in player, but confirming a title also needs the bot token to read Discord's voice state.

This happens when the commands were registered with `--local-only`, or when `npm run register` used a different AWS account or region from the stack. Run `npm run register` with the stack's account and region, and compare the region it prints with the one printed by the deployment. The worker reads the token on each confirmation, so no restart is needed.

### Capture a screen-sharing failure

When Discord's sharing controls can't be opened, the worker logs one line of fixed diagnostic flags that starts with `Discord share controls`. It says whether the share button, the call panel or a dialog was visible, and what kind of dialog it was.

If that isn't enough, deploy with a one-time screenshot enabled:

```sh
WATCHBOT_CAPTURE_DISCORD_FAILURE=1 node infra/deploy.mjs
```

At the next failure to open the sharing controls, the worker saves a screenshot of the Discord window to `/tmp/watchbot-discord-failure.png` inside the container. It takes only one, and keeps it until the container is replaced. From a shell on the host, copy it out of the container:

```sh
sudo docker cp watchbot:/tmp/watchbot-discord-failure.png .
```

Session Manager doesn't transfer files, so moving the screenshot off the host is up to you. The screenshot shows the streaming account's Discord window, including server and channel names and any visible messages. Treat it as private. Deploy again without the variable when you are done.

Often the quicker way is to keep the [private desktop](../infra/README.md#reconnect-to-the-desktop) open during a test stream and watch what Discord shows, without touching the keyboard or mouse.

### When Discord or MovieBoxPro changes

Watchbot finds buttons and menus by their labels and by page structure. An update to the Discord client or the MovieBoxPro site can break a stage that worked before. The selectors are in `discord.mjs` and `moviebox.mjs`, and the tests in `test/` reproduce both interfaces with local fixtures. See [contributing](../CONTRIBUTING.md).

The Discord client loads its interface from Discord's servers, so it can change without a deployment.

## Problems during a stream

**No sound for viewers.** Check with a receiving device, not on the private desktop. The worker log shows `Player state: muted.` if the player itself is muted. Stream audio is enabled in Discord's sharing options before each stream; a failure there is reported as "Discord couldn’t finish setting up shared audio."

**Low resolution or frame rate.** The reply to **Confirm** shows the quality selected in Discord. 1080p at 60 fps needs Nitro on the streaming account. If the setting is right and playback still stutters, the instance may be too small for software encoding: try a larger `INSTANCE_TYPE`. The source's own size is shown as `Source` in the same reply.

**The stream stops by itself.** The last `Player state` line in the log shows what the player was doing. A stream ends after 90 seconds without progress (`Player state: buffering.`), after six hours, when the title finishes, or when the streaming account leaves voice. See [using Watchbot](usage.md#stop-a-stream).

**"English captions are unavailable for this title right now."** The player offered no English subtitle track, or it didn't load in time. Press **Show captions** again.

**"Couldn’t apply that playback control."** The player rejected the action. The log shows `Failed during playback control`. If every button fails, stop the stream and start it again.

**The control panel didn't appear or stopped updating.** The log shows `Could not update the shared playback controls.` The bot needs **View Channel** and **Send Messages** in the watch channel. The stream keeps running, and the requester or an administrator can end it with `/stop`.

## The instance and your bill

**The instance is running and nobody is watching.**

- A paused stream is still a stream. It keeps the instance up until someone presses **Stop** or six hours pass.
- In `--setup` mode the host powers off 45 minutes after each start.
- After a failed deployment the worker may never have started, so nothing stops the instance. Stop it yourself.

**The instance keeps starting.** Any `/watch` in the watch channel starts it. Limit who can use commands there.

**What a stopped instance costs.** Compute stops. The 20 GiB disk is still billed. See [cost](../infra/README.md#cost).

To stop everything for good, see [retire the deployment](../infra/README.md#retire-the-deployment).

## Log reference

Lines the worker can write, in the order you usually see them.

| Line | Meaning |
| --- | --- |
| `Waiting for watch commands.` | The worker started and is reading the queue. |
| `Search check: Arrival film confirmation ready.` | The optional startup search found the expected title. |
| `Search check: sign-in required.` | The optional search found MovieBoxPro signed out. Other outcomes: `no titles returned`, `a different title was returned first`, `unexpected page`, `timed out`, `failed`. |
| `Delivered a private title selection.` | A member received a title prompt. |
| `Delivered an empty search result.` | A member was told there were no matches. |
| `Failed during title search (Error).` | A search or link lookup failed. The name in brackets is `TimeoutError`, `ParameterNotFound` or `Error`. |
| `Stream setup stopped at <stage>.` | A stream failed to start at that stage. |
| `Discord voice connection stopped at <step> dialog=…` | Which voice step failed and whether a dialog was visible. |
| `Discord sharing stopped at <step>.` | The step of the `screen sharing` stage that failed. |
| `Discord share controls wait=… dialogKind=… capture=…` | Diagnostic flags for a failure to open Discord's sharing dialog. |
| `Failed during stream setup (Error).` | Follows a failed confirmation. |
| `Player state: playing.` | The player changed state. Others: `paused`, `manual pause`, `buffering`, `muted`. |
| `Resumed unexpected player pause.` | The worker restarted a video that paused by itself. |
| `Failed during playback control (Error).` | A control panel button could not be applied. |
| `Could not update the shared playback controls.` | Posting or editing the control panel failed. The worker retries after 15 seconds and stops retrying after three failures in a row, until the next button press. |
| `Could not deliver the private stream progress update.` | The "Preparing your stream" edit failed. The stream continues. |
| `Could not deliver the private Discord response.` | A private reply could not be delivered after several attempts. |
| `Queue request failed (…). Retrying.` | Reading the queue failed. The worker retries after three seconds. |
| `Worker startup or playback failure (…).` | The worker could not start, or stopped unexpectedly. It then stops the instance. |
| `Stopping the streaming instance.` | The worker is stopping the instance: idle timeout, a fault, or a failed start. |
