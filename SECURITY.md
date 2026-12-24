# Security policy

## Supported versions

Security fixes are made on the latest release and the `main` branch.

## Report a vulnerability

Please don't report security problems in public issues, pull requests or discussions.

Report them privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**, or go to <https://github.com/marksaviour/discord-watchbot/security/advisories/new>.

Include:

- the version or commit you tested
- what the problem is and what an attacker could do with it
- the steps to reproduce it

Don't include real bot tokens, the contents of `.env`, or screenshots of a signed-in desktop. Describe them instead.

This project is maintained by volunteers, so there is no guaranteed response time. Reports are handled privately until a fix is available, and reporters are credited unless they prefer otherwise.

## What counts

Examples of problems that should be reported privately:

- a way to make the receiver accept a request that Discord didn't sign, or one from another application, server or channel
- a way for someone who can't use the watch channel to start the host or control playback
- the bot token, sign-in sessions or private page addresses reaching a log, a Discord message or Systems Manager's command history
- a title or link supplied by a member causing the player to open a page outside MovieBoxPro
- IAM permissions in the template that are broader than the feature needs

These are documented design trade-offs, not vulnerabilities. Suggestions to improve them are welcome as ordinary issues:

- The streaming account is an automated Discord user account, which Discord's terms prohibit.
- Anyone who can use buttons in the watch channel controls playback for everyone.
- The private desktop has no password and relies on AWS Systems Manager to control who can reach it.
- Chromium and the Discord client run without their internal sandboxes inside the container.
- The Lambda function URL is public and relies on Discord's request signature.

## If you operate Watchbot

- Limit the watch channel to members you trust. Any `/watch` there can start the host, which costs money.
- Limit who can start Session Manager sessions on the instance. The desktop behind the tunnel is already signed in.
- Keep `.env` out of version control and backups you share. Git ignores it by default.
- If the bot token may have leaked, reset it in the Discord Developer Portal, update `.env` and run `npm run register` again.
- If the host may have been accessed by someone else, change the passwords of the streaming account and the MovieBoxPro account, and [retire the deployment](infra/README.md#retire-the-deployment) to destroy the disk.
- Treat screenshots of the desktop, including those from `WATCHBOT_CAPTURE_DISCORD_FAILURE`, as private.
