# Discord Watchbot

Use `/watch title:Arrival`, `/watch title:The Wire season:2 episode:3`, or `/watch link:<MovieBoxPro film or series URL>` in the configured text channel. Supply either a title or a link. The bot sends a private title confirmation. Choose **Next match**, **Cancel** or **Confirm**. The selection expires in five minutes. Series default to season 1, episode 1; a series link can set the season and episode, and explicit slash options take precedence.

Once playback starts, Watchbot posts the confirmed title and one shared control panel in that text channel. Anyone who can use the buttons there can change playback for everyone, even if they haven't joined voice. Running `/watch` during playback links back to the panel.

| Button | Effect |
| --- | --- |
| Pause | Holds the current position until Play. The active stream keeps EC2 running. |
| Play | Resumes from the current position at the selected speed. |
| Back 15s | Rewinds 15 seconds or to the start, even while paused. |
| Skip 15s | Advances up to 15 seconds, even while paused. |
| 2× / 1× | Switches between double and normal speed. The button shows the available action. |
| Show captions / Hide captions | Turns English captions on or off for everyone. Each stream starts with captions off. |
| Stop | Ends the stream for everyone, leaves voice and removes the controls. |

Watchbot uses English subtitles or closed captions supplied by the player. If no English track loads, the person who clicked gets a private notice and can retry. The video keeps its current playback speed and pause state.

Button clicks update the same shared panel for the film, including the playback position after a seek. Only an unavailable caption track or failed control sends a private notice. The separate `/stop` command remains available to the requester and administrators. A deliberate pause is exempt from the 90-second stall timeout. The six-hour session limit still applies.

**This is an experimental integration.** A Discord application handles slash commands. A separate, signed-in Nitro user runs the desktop client for screen sharing. Discord prohibits automating user accounts and can terminate that account, including in a private server. [Discord account automation policy](https://support.discord.com/hc/en-us/articles/115002192352-Automated-User-Accounts-Self-Bots)

## Setup

1. Install Node.js 22.12 or newer and the [AWS prerequisites](infra/README.md). Use one AWS account and region for registration and deployment.
2. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications). Enable **Guild Install**, select `applications.commands` and `bot`, and install it in the server. Give the bot **View Channel** and **Send Messages** in the text channel, plus **View Channel** and **Connect** for the voice channel so it can check the streamer's [voice state](https://docs.discord.com/developers/resources/voice). Grant the streamer **View Channel**, **Connect**, **Speak** and **Video**. Limit access to the text channel to members allowed to start the instance and control playback.
3. Run `npm ci`. Copy `.env.example` to `.env` if needed and fill in the fields below. Keep the file private. The deployment script sends only the public key and IDs to the host.
4. Run `npm run register` locally. This upserts the two guild commands and stores the bot token in AWS Systems Manager Parameter Store as an encrypted SecureString at `/discord-watchbot/<application-id>/bot-token`. The operator needs `ssm:PutParameter`. After registration you can remove the local token value. Repeat registration after token rotation.
5. Follow the [EC2 deployment guide](infra/README.md). Paste the printed **InteractionsUrl** into the app's **Interactions Endpoint URL** and save. Sign in to the dedicated Discord account and MovieBoxPro directly on the private desktop. Use Alt+Tab to switch windows. Set Discord to English and keep the server's voice channel visible. Close any extra Chromium tabs after sign-in.

| Local setting | Where to find it |
| --- | --- |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY` | Application's General Information page |
| `DISCORD_BOT_TOKEN` | Application's Bot page, used for registration and voice checks |
| `DISCORD_GUILD_ID` | Server ID |
| `DISCORD_TEXT_CHANNEL_ID` | Channel where members issue commands |
| `DISCORD_VOICE_CHANNEL_ID` | Voice channel where the stream appears |
| `DISCORD_STREAMER_ID` | User ID of the dedicated Nitro account |

To copy Discord IDs, enable Developer Mode in **User Settings → Advanced**, then right-click the server, channel or user.

### Test a Discord installation before deployment

After installing the app, set the application ID, server ID, both channel IDs and bot token in `.env`. Run these commands in order.

```sh
npm run register -- --local-only
npm run register -- --check
```

The first command registers `/watch` and `/stop` in the selected server and skips AWS. The second reads the bot identity, server, channels and command definitions from Discord. It makes no changes. Both commands keep the token out of terminal output.

To test the buttons in Discord, leave **Interactions Endpoint URL** empty and run `npm run preview`. For ten minutes the local bot answers privately using two sample titles, **Arrival** and **The Wire**. Try `/watch title:Arrival` and choose **Confirm**. The preview acknowledges the click without opening MovieBoxPro, joining voice or starting EC2. Ctrl+C ends it early.

For playback, complete steps 4 and 5 above, including the endpoint and streaming account sign-ins. Discord sends interactions to [either the Gateway or the endpoint](https://docs.discord.com/developers/interactions/receiving-and-responding#receiving-an-interaction). Once the endpoint is configured, the preview no longer receives commands.

## Playback and cost

Lambda verifies Discord's signature and checks the server and channel. It puts the request on an encrypted FIFO queue and starts the EC2 instance if needed. Allow time for a cold start. MovieBoxPro search uses the signed-in browser.

On confirmation, Watchbot pauses the first frame and gives the player window a unique name. In Discord's single-step picker it checks quality and stream audio before selecting that window, since selection starts sharing immediately. It prefers 1080p at 60 fps and tries 720p at 30 fps when the higher setting is unavailable. If Discord offers only a different preset, Watchbot keeps that preset and reports the selection shown in the picker. An unreadable summary is marked unverified. Watchbot checks Discord's `self_stream` flag before resuming the video. Its reply shows the source dimensions and the selected Discord quality separately. Actual viewer quality and audio need verification on a receiving device.

One session runs at a time. The worker ends playback on disconnect, completion, a 90-second stall or the six-hour limit. The EC2 host stops after ten idle minutes. The first startup allows 45 minutes for sign-in. Requests can also wake the host while it is stopping.

The EC2 player sends audio to a dedicated PulseAudio output. Chromium runs the audio service in the process that owns the shared window so Discord can identify it. The call uses a separate output with its monitor muted. During streaming, the worker logs changes between playing, paused, muted and buffering states. It attempts to resume unexpected pauses up to three times per minute, at least five seconds apart. A pause following keyboard or pointer input stays paused. Use `/stop` to end the stream.

The default `c6a.xlarge` uses software encoding. In London, 20 running hours cost about **$5.59/month** for compute, public IPv4 and a 20 GiB gp3 disk. The same estimate in Northern Virginia is **$4.76**. These estimates exclude data transfer, ancillary requests, subscriptions and tax. Measure with a viewer to confirm actual audio, resolution and frame rate. [EC2 rates](https://aws.amazon.com/ec2/pricing/on-demand/) · [Public IPv4 rates](https://aws.amazon.com/vpc/pricing/) · [EBS rates](https://aws.amazon.com/ebs/pricing/)

## Verification

Run `CHROME_PATH="/path/to/chrome" npm test` to include browser tests. Without that variable the browser suites skip. The tests use local HTML fixtures, synthetic media, signed test interactions and simulated AWS responses. MovieBoxPro's UI selectors are based on a [community integration](https://github.com/AHcoder23/moviebox-pro-tv/blob/main/tv.js). Changes in either client can require selector updates.

For the first live test, join voice with a second device, confirm a title and check the picture and sound. Use `/stop` and verify that the streamer leaves voice and EC2 stops after the idle interval. The voice-state check confirms Go Live status. Only a receiving device can confirm the delivered stream. [Discord screen sharing](https://support.discord.com/hc/en-us/articles/360040816151-Go-Live-and-Screen-Share)
