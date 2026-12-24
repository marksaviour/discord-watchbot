# Changelog

Notable changes to Discord Watchbot, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.1] - 2026-12-23

### Added

- `/watch` accepts a `link` option with a MovieBoxPro film or series page URL, as an alternative to `title`. A series link can set the season and episode. The `season` and `episode` options take precedence.

### Changed

- Button presses on the control panel now edit the one shared panel for the stream, including the playback position after a seek. Previously every press got a private response. A private notice is now sent only when captions are unavailable or a control fails.

## [1.0] - 2026-12-23

First working release.

### Added

- `/watch` with a private title confirmation (**Confirm**, **Next match**, **Cancel**) and season and episode selection for series.
- `/stop` for the requester and server administrators.
- A shared control panel in the text channel: pause, play, back 15 seconds, skip 15 seconds, 2× speed, English captions and stop.
- Streaming through a dedicated Discord account on an on-demand EC2 desktop, with stream quality and audio set before sharing and verified through Discord's voice state.
- A Lambda receiver that verifies Discord's signatures, queues requests and wakes the host, plus idle shutdown after 10 minutes.
- A `--setup` deployment mode that creates only the private sign-in desktop.
- `npm run register` with `--local-only` and `--check`, and `npm run preview` for testing the Discord side without AWS.

[1.1]: https://github.com/marksaviour/discord-watchbot/compare/v1.0...v1.1
[1.0]: https://github.com/marksaviour/discord-watchbot/releases/tag/v1.0
