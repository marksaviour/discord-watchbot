# Architecture

Watchbot has two halves. A small, always-available half in AWS Lambda answers Discord within its three-second deadline. A larger half, the streaming desktop on EC2, runs only while someone is watching.

```mermaid
flowchart TB
    M["Members in the watch channel"] -->|"/watch, /stop, buttons"| D["Discord"]
    D -->|"signed interaction"| L["Lambda receiver"]
    T["EventBridge rule, every minute"] -.->|"recheck the queue"| L
    L -->|"queue the request"| Q["SQS FIFO queue"]
    L -.->|"start if stopped"| H
    Q -->|"long poll"| W
    S["Parameter Store: bot token"] -.-> W
    subgraph H["EC2 host, on demand"]
        W["Worker"] --> P["Chromium player"]
        W --> C["Discord desktop client, streaming account"]
    end
    W -->|"replies and control panel"| D
    C -->|"screen share"| V["Voice channel"]
```

## Components

| Component | Runs on | Source | Role |
| --- | --- | --- | --- |
| Receiver | Lambda function behind a function URL | `infra/interaction.cjs` | Verifies Discord's signature, filters requests, queues them and starts the host |
| Command queue | SQS FIFO queue | `infra/stack.yaml` | Holds requests for up to 10 minutes until the worker reads them |
| Wake retry | EventBridge rule | `infra/stack.yaml` | Invokes the receiver every minute to start the host if requests are waiting |
| Host | EC2 instance with Docker | `infra/stack.yaml`, `infra/install.sh` | Runs the desktop container. Stopped when idle. |
| Desktop | Container | `Dockerfile`, `entrypoint.sh` | Virtual display, window manager, audio, private VNC access, Chromium and the Discord client |
| Worker | Node.js in the container | `worker.mjs` | Reads the queue, runs the session logic, stops the host when idle |
| Session logic | Worker | `watch.mjs` | Title prompts, the single stream session, the control panel and every member-facing reply |
| Stream control | Worker | `host.mjs` | Starts, supervises and stops a stream |
| Player automation | Worker | `moviebox.mjs` | Search, link lookup, playback, seeking, speed and captions in the Chromium player |
| Discord automation | Worker | `discord.mjs` | Joins voice and shares the player through the desktop client. Reads voice state and posts the panel as the bot. |
| Reply delivery | Worker | `interaction-response.mjs` | Edits the private reply to a command or sends a private follow-up |
| Operator tools | Your computer | `register.mjs`, `tools/preview.mjs`, `infra/deploy.mjs` | Command registration, local preview and deployment |

Watchbot uses two Discord identities. The **application** (bot) receives commands, replies, posts the control panel and reads voice state through Discord's HTTP API. The **streaming account** is a regular user signed in to the desktop client on the host. It is the only one that joins voice and shares a screen, because Discord's bot API offers no screen sharing.

## Life of a request

```mermaid
sequenceDiagram
    actor M as Member
    participant D as Discord
    participant L as Lambda receiver
    participant Q as SQS queue
    participant W as Worker on EC2
    M->>D: Runs /watch
    D->>L: Signed interaction
    L->>Q: Enqueue request
    L->>W: Start the instance if it is stopped
    L-->>D: Deferred private reply
    Q-->>W: Request, by long poll
    W->>D: Edit the reply into a title prompt
    M->>D: Presses Confirm
    D->>L: Signed interaction
    L->>Q: Enqueue request
    Q-->>W: Request
    W->>D: Join voice and share the player, as the streaming account
    W->>D: Post the control panel, as the bot
    W->>D: Edit the reply into a stream summary
```

### What the receiver checks

The receiver does as little as possible, and never touches the bot token.

1. The request carries a valid Ed25519 signature from Discord for the configured public key, with a timestamp no more than 60 seconds old. Anything else gets HTTP 401.
2. Discord's `PING` is answered with `PONG`. Discord uses this to validate the endpoint.
3. The interaction comes from the configured application, server and watch channel.
4. It is one of the known shapes: the `/watch` or `/stop` command, a title prompt button, or a control panel button on a message that the application itself posted.
5. For anything except a new `/watch`, the host must already be running. Prompts and streams live only in the running worker's memory, so there is nothing to act on otherwise, and the receiver answers directly.

Accepted requests go on the queue with the interaction ID as the deduplication ID. A new `/watch` also starts the host if it is stopped. Commands get a deferred private reply, which Discord shows as a "thinking" message; buttons get a deferred update. The receiver budgets 2.3 seconds from the moment the request arrived, so it can always answer Discord in time.

A request can arrive while the host is shutting down, when it can't be started yet. The EventBridge rule covers this: every minute it invokes the receiver, which starts the host if the queue is not empty.

### What the worker does

The worker long-polls the queue and handles one request at a time. It rechecks the application, server and channel, then passes the interaction to the session logic and delivers the result by editing the deferred reply. Requests are deleted from the queue after they are handled.

State is deliberately small and kept in memory: one pending title prompt per member and at most one stream. A restart forgets both.

## Starting a stream

When a member confirms a title, the worker runs these stages in order. The names are the ones that appear in the worker's log and determine the message the member sees if a stage fails.

| Stage | What happens |
| --- | --- |
| `Discord sign-in` | Checks that the Discord client is signed in and showing a channel. |
| `voice credential lookup` | Reads the bot token from Parameter Store, to read voice state later. |
| `MovieBoxPro player preparation` | Opens the title, selects the season and episode for a series, chooses a 1080p source when one is listed, plays the first frame muted, then pauses at the start and buffers a few seconds. Requires exactly one browser tab. |
| `fullscreen setup` | Gives the browser window a unique title, puts the video in fullscreen and checks that it fills the 1920×1080 display. From here until the stream ends, the tab can't navigate away and pop-ups are closed. |
| `voice connection` | Joins the voice channel in the Discord client and confirms through the bot that the streaming account is there. |
| `screen sharing` | Opens Discord's sharing dialog, finds the player by its unique window title on the **Applications** tab, sets quality and audio, selects the window and confirms through the bot that the account is live. |
| `playback` | Unmutes the video and plays from the start. |

The video starts only after Discord confirms the stream, so viewers don't miss the opening.

**Quality.** Watchbot prefers 1080p at 60 fps. It uses Discord's HD preset when that is available, and otherwise the custom setting, where it tries 1080p at 60 fps and then 720p at 30 fps. If Discord offers only a different preset, Watchbot keeps it. The setting it reports is the one shown in the sharing dialog, or `current preset (quality unverified)` if the dialog can't be read. In Discord's current dialog, selecting a window starts sharing immediately, so quality and audio are set first.

**Audio.** The container has two PulseAudio outputs. The player writes to one, and Discord captures that application's audio along with the window. The Discord client's own call audio goes to the other output, whose monitor is the muted default microphone, so the streaming account sends no microphone audio and call audio never feeds back into the stream.

**Only the player is shared.** Watchbot selects one application window by a title it generated for that stream. It never shares a whole screen.

If a stage fails, the worker stops the player, leaves voice and reports a fixed message for that stage.

## During a stream

Between queue polls the worker checks the stream:

- The bot still reports the streaming account as live in the voice channel.
- The player still exists, is fullscreen, has not ended and reports no media error.
- The stream is younger than six hours.
- The position has advanced within the last 90 seconds, unless the stream is paused on purpose.

If the video is paused and nobody asked for it, the worker tries to resume it, at most three times a minute and at least five seconds apart. A pause that follows keyboard or mouse input on the desktop is treated as deliberate, like the **Pause** button. The worker logs each change between playing, paused, buffering and muted.

Control panel buttons act on the same video element. Each press is applied once, even if the queue delivers it twice, and the panel is then edited to show the new state.

## Starting and stopping the host

| Event | What happens |
| --- | --- |
| `/watch` arrives while the host is stopped | The receiver starts the instance. Docker restarts the container, and the worker picks up the request. |
| A request arrives while the host is stopping | The request waits in the queue. The wake retry starts the instance within about a minute of it stopping. |
| No request for 10 minutes and no stream | The worker stops its own instance. |
| The worker's first start on a new host | The idle limit is 45 minutes instead of 10, to leave time for signing in. |
| The worker fails to start or loses the browser | It stops the instance rather than leave it running. |
| `--setup` deployment | A systemd timer powers the host off 45 minutes after each start. |

A stopped instance keeps its disk, so sign-ins survive. See [cost](../infra/README.md#cost) for what is billed in each state.

## AWS resources

The CloudFormation stack is named `discord-watchbot`. A `--setup` deployment creates only the first four rows.

| Resource | Type | Notes |
| --- | --- | --- |
| `Network` | Security group | All outbound traffic, no inbound rules |
| `HostRole`, `HostProfile` | IAM role and instance profile | Systems Manager access for Run Command and Session Manager |
| `HostLaunch` | Launch template | Latest Amazon Linux 2023 (x86_64), IMDSv2 required, public IPv4 address, 20 GiB encrypted gp3 disk |
| `Host` | EC2 instance | Default `c6a.xlarge`. Stops, rather than terminates, when it shuts itself down. |
| `Commands` | SQS FIFO queue | Encrypted at rest, 10-minute retention |
| `WorkerAccess` | IAM policy on the host role | Receive and delete on the queue, read the bot token parameter, stop its own instance |
| `Receiver` | Lambda function | Node.js 24 on arm64. Its code is `infra/interaction.cjs`, embedded in the template. |
| `ReceiverRole` | IAM role | Send to the queue and read its length, start the host instance, describe instances |
| `Endpoint`, `UrlAccess`, `UrlInvoke` | Lambda function URL and permissions | The public interactions endpoint |
| `WakeRetry`, `RetryPermission` | EventBridge rule and permission | Invokes the receiver every minute |

The bot token parameter is not part of the stack. `npm run register` creates it.

## Security and privacy

**Requests.** Only correctly signed, recent requests from the configured application, server and channel are queued. The function URL is public, as Discord requires, and the signature check is what protects it.

**Network.** The host has no inbound rules. Operators reach the desktop by forwarding port 6080 through Session Manager. The desktop has no password and listens only on loopback, so access to it is controlled by who may start a session on the instance.

**Secrets.** The bot token is stored once, encrypted, in Parameter Store. The host role may read that one parameter. The receiver's role may not. The deployment sends only IDs and the public key to the host. Sign-in sessions for Discord and MovieBoxPro live in a Docker volume on the encrypted disk.

**Least privilege.** The host role can receive from its queue, read its token and stop itself. The receiver's role can queue requests and start that one instance. Instance metadata requires IMDSv2.

**Logs and replies.** Browser errors can contain private page addresses, so Watchbot never forwards them. Replies and log lines are fixed strings that name a stage, not the error text. The receiver's role has no permission to write CloudWatch logs.

**The browser.** During a stream the player tab can't navigate away and pop-up windows are closed. Links supplied by members are reduced to a film or series page on the MovieBoxPro site before the browser opens them. Query strings, fragments and credentials are never passed on.

**Known trade-offs.** Chromium and the Discord client run without their own sandboxes inside the container, as a non-root user. Dedicate the instance to Watchbot. The streaming account is an automated user account, which Discord's terms prohibit.

## Design limits

- One server, one watch channel, one voice channel and one stream per deployment.
- Prompts and the current stream are held in memory, so a worker restart ends the stream and expires open prompts.
- Watchbot drives the Discord client and the MovieBoxPro site through their user interfaces. A change to either can break a stage until the selectors in `discord.mjs` or `moviebox.mjs` are updated. The Discord client must be set to English.
- The host encodes video in software on a general-purpose CPU instance. Whether viewers get the selected resolution and frame rate depends on the instance size and the title, so check with a receiving device.
