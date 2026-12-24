# Contributing to Discord Watchbot

Thanks for your interest in improving Watchbot. Bug reports, fixes for selectors that stopped working, documentation improvements and focused features are all welcome. This project follows a [code of conduct](CODE_OF_CONDUCT.md).

## Report a bug

Check the [troubleshooting guide](docs/troubleshooting.md) first. If the problem remains, open an issue with:

- the version: a release tag or commit
- what you did and what you expected
- the exact reply Watchbot sent in Discord
- the matching lines from the [worker log](docs/troubleshooting.md#read-the-worker-log), such as `Stream setup stopped at …`, `Discord sharing stopped at …` or the `Discord share controls …` line
- the AWS region and instance type, and whether the streaming account has Nitro

Leave out anything private. **Never post a bot token, the contents of `.env`, page addresses from the player, or screenshots of the private desktop.** The worker's log lines are written to be safe to share.

For security problems, don't open an issue. Follow [SECURITY.md](SECURITY.md).

## Suggest a change

Open an issue before starting on a larger change, so the approach can be agreed first. Watchbot is deliberately small: one server, one stream, a short list of dependencies and no build step. Changes that keep it that way are the easiest to accept.

## Set up for development

You need Node.js 22.12 or newer. Tests need no Discord or AWS account.

```sh
git clone https://github.com/marksaviour/discord-watchbot.git
cd discord-watchbot
npm ci
```

## Run the tests

```sh
npm test
```

The suite uses Node's built-in test runner. It runs on local HTML fixtures, synthetic media, signed test interactions and simulated Discord and AWS responses, and contacts no service.

Three suites drive a real browser against those fixtures. They are skipped unless `CHROME_PATH` points to a Chrome or Chromium executable:

```sh
# macOS
CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm test
# Linux
CHROME_PATH="$(command -v chromium || command -v google-chrome)" npm test
```

Run the browser suites for any change to `discord.mjs`, `moviebox.mjs` or `host.mjs`. They take about a minute.

| Tests | Cover |
| --- | --- |
| `test/interaction.test.mjs` | The Lambda receiver: signatures, filtering, queueing and waking the host |
| `test/watch.test.mjs`, `test/controls.test.mjs` | Title prompts, the stream session, the control panel and member-facing replies |
| `test/interaction-response.test.mjs`, `test/panel.test.mjs` | Delivery of private replies and of the shared panel |
| `test/register.test.mjs`, `test/preview.test.mjs` | Command registration and the local preview |
| `test/discord.test.mjs` (browser) | The Discord client automation |
| `test/moviebox.test.mjs` (browser) | The player automation |
| `test/host.test.mjs` (partly browser) | Starting, supervising and stopping a stream |

## Project layout

| Path | Contents |
| --- | --- |
| `worker.mjs` | Entry point on the host: reads the queue and stops the host when idle |
| `watch.mjs` | Session logic and every member-facing reply |
| `host.mjs` | Starts, supervises and stops a stream |
| `moviebox.mjs` | Player automation |
| `discord.mjs` | Discord client automation, and the bot's HTTP calls |
| `interaction-response.mjs` | Delivery of private replies |
| `register.mjs` | Command registration and its checks |
| `tools/preview.mjs` | Local preview |
| `infra/interaction.cjs` | The Lambda receiver |
| `infra/stack.yaml`, `infra/deploy.mjs`, `infra/install.sh` | CloudFormation template, deployment script and host installer |
| `Dockerfile`, `entrypoint.sh` | The desktop container |
| `test/` | Tests |
| `docs/` | Documentation |

The [architecture document](docs/architecture.md) explains how these fit together.

## Conventions

- **Plain ES modules, no build step.** Source files are `.mjs` and run as they are. The Lambda receiver is the one CommonJS file.
- **Few, pinned dependencies.** Versions in `package.json` are exact. Prefer Node's built-ins to a new dependency.
- **Pass collaborators in.** Functions take the things they talk to, such as `fetch`, AWS clients and browser pages, as arguments, so tests can substitute them. Follow that pattern in new code.
- **Never log or send error text from a browser or a network request.** It can contain private page addresses or credentials. Log a fixed phrase with a stage name, and reply with a fixed string. Tests check this.
- **Match what a person sees.** Selectors use roles and visible labels where possible. When you change one, add or update the fixture that reproduces the interface.
- **Keep replies and documentation in step.** Member-facing strings live in `watch.mjs` and `infra/interaction.cjs`. If you change one, update the tests, [using Watchbot](docs/usage.md) and the [troubleshooting guide](docs/troubleshooting.md).
- **Commit messages** are one imperative sentence that describes the change in behaviour, as in `git log`.

## Deployment constraints

Three limits are easy to trip over:

- **New runtime modules must be listed.** `infra/deploy.mjs` sends an explicit list of files to the host. A module the worker imports must be added to that list in `sourceArchive()`, or the container fails to start.
- **The source bundle must fit one Systems Manager command.** The script refuses a bundle whose encoded size exceeds 54,000 characters and reports `Source bundle too large for one SSM command.` The existing modules use most of that, so keep additions small.
- **The receiver is embedded in the template.** `infra/interaction.cjs` is inlined into the Lambda resource, so it must stay a single file that uses only Node's built-ins and the AWS SDK clients the Lambda runtime provides. The rendered template must stay under 51,200 bytes. Check with `node infra/deploy.mjs --render | wc -c`.

## Test against the real services

The fixtures can't prove that the real Discord client or MovieBoxPro still behave the same way. If your change touches either, try it on your own deployment and say in the pull request what you observed and when. `npm run preview` exercises the Discord commands without AWS. The [setup guide](docs/setup.md) covers a full deployment.

Never point tests or scripts at someone else's server or account.

## Open a pull request

- Keep it to one change.
- Make sure `npm test` passes, with `CHROME_PATH` set if you touched browser code.
- Add or update tests for the behaviour you changed.
- Update the documentation that describes it.
- Describe how you verified the change: fixtures only, or a real stream.
- Check that the diff contains no tokens, IDs you'd rather keep private, or page addresses.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
