# Run Watchbot on EC2

Use Node.js 22.12 or later, `tar`, AWS CLI v2 and the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) on macOS or Linux. Configure the AWS CLI for the account and region you want to bill. Its role needs CloudFormation deployment and IAM role creation permissions, access to the stack's services, EC2 start and describe, SSM Run Command and Session Manager.

## Sign in before choosing a streaming account

Run `node infra/deploy.mjs --setup` to create the EC2 desktop without enabling live commands. The server and channel IDs, app ID and public verification key must be configured. This step requires no bot token or streaming user ID. It starts EC2 billing and skips the queue, Lambda, public endpoint, schedule and worker permissions. An existing live stack cannot be downgraded with this flag.

Use the printed Session Manager command to open the [private desktop](http://127.0.0.1:6080/vnc.html). Only the operator should have access to the tunnel. A fresh Chromium window opens MovieBoxPro. Use the site's account linking option if available, or sign in directly with Google. Avoid saving passwords. Use Alt+Tab to switch to Discord and sign in with the dedicated account when ready. There is no playback or command handling during setup.

The host powers off 45 minutes after successful setup and again 45 minutes after any subsequent startup in setup mode. To reconnect, start the EC2 instance and reconnect through Session Manager. The encrypted disk stays billable. Stop the instance sooner if you finish early.

## Deploy for playback

1. From the repository root, fill in the Discord IDs and public key in `.env` using [the setup guide](../README.md). Keep passwords and browser profiles on the streaming machine.
2. Run `node infra/deploy.mjs --render` to inspect the complete template. The deploy script embeds the interaction handler into the Lambda resource.
3. Run `node infra/deploy.mjs` to create or update the **discord-watchbot** stack and start the host. This starts AWS billing. The default uses an available public subnet in the default VPC. To choose one explicitly, run `SUBNET_ID=subnet-0123456789abcdef0 node infra/deploy.mjs` with your subnet ID and a route to an internet gateway.
4. Copy the printed interactions endpoint to the Discord application. Run the printed Session Manager command and leave that terminal open. Go to [the local desktop](http://127.0.0.1:6080/vnc.html), choose **Connect**, and sign into both sites. Close the tunnel with Ctrl+C when you're done.
5. If you only registered the commands locally, follow [the credential setup instructions](#search-works-but-confirmation-fails) before confirming your first stream.

The host uses Amazon Linux 2023, Docker and a `c6a.xlarge` CPU instance. Measure actual playback with a viewer before reducing the size. To try a smaller machine between streams, run `INSTANCE_TYPE=c6a.large node infra/deploy.mjs`. A resize can restart the host. Performance depends on the media, client, and connection.

After signing in, use `WATCHBOT_CHECK_SEARCH=1 node infra/deploy.mjs` to check the real MovieBoxPro catalog during installation. It runs one **Arrival** search per newly installed container through the same title handler used by `/watch`. The check has no Discord recipient, voice controls or playback capability. Its `Search check` log line reports the outcome without printing private links. Separately test a slash command in Discord to verify message delivery. If a channel has been recreated, update its ID in `.env` and redeploy.

## Updates and cost

Rerun the deploy command between streams. It builds on EC2 before restarting the container. Systems Manager command history contains the compressed build inputs and public configuration. The script selects only the Docker files, package manifests, entry point, worker runtime modules and the listed Discord settings. Keep credentials out of source files. A successful live installation removes the setup timer and switches to the worker's idle shutdown.

The host accepts no inbound traffic. SSM forwards port 6080 to the unauthenticated desktop on loopback. Restrict session access to trusted operators. Browser sessions persist across stops and application updates in the `watchbot-profile` Docker volume. Replacing the host or deleting the stack erases that volume.

The worker stops EC2 after 10 idle minutes or 45 minutes for initial sign-in. The 20 GiB encrypted gp3 disk stays billable while stopped. Running time, public IPv4, data transfer and requests to AWS services can incur charges. If a deployment fails before the worker starts, check EC2 and stop the instance to end compute charges.

For manual recovery, replace `i-EXAMPLE` with the printed instance ID and use the same AWS region.

| Action | Command |
| --- | --- |
| Stop billing for compute | `aws ec2 stop-instances --instance-ids i-EXAMPLE` |
| Start the desktop for sign-in | `aws ec2 start-instances --instance-ids i-EXAMPLE` |
| Reconnect once SSM comes online | `aws ssm start-session --target i-EXAMPLE --document-name AWS-StartPortForwardingSession --parameters 'portNumber=6080,localPortNumber=6080'` |

The account sign-ins persist on the encrypted disk. The desktop container runs as a non-root user with Chromium and Electron's internal sandbox disabled. Restrict the instance to this workload. Keep the SSM tunnel private and close it after login.

### Streaming desktop add-ons

The current EC2 profile has BetterDiscord and a local streaming-only copy of YABDP4Nitro 7.0.14. Fresh installations use stock Discord. The add-ons live in `$XDG_CONFIG_HOME/BetterDiscord` on the persistent volume. The original Discord archive is preserved as `betterdiscord.app.asar` in the installed Discord version's `resources` directory. [Discord restricts client modifications](https://discord.com/terms) and can suspend the account.

Automatic update checks are off for both add-ons. The local copy omits unrelated plugin modules and background requests for profiles and store data. Replacing it with an upstream release discards those changes. After Discord updates, check **User Settings → BetterDiscord → Plugins** on the private desktop. An update can replace the app directory and leave the add-ons inactive. To revert, disable the plugin and use the [BetterDiscord uninstaller](https://github.com/BetterDiscord/cli#usage) for the affected Discord version while the worker is stopped. Keep the profile volume.

### Search works but confirmation fails

If the worker logs `Failed during stream setup (ParameterNotFound)`, check the bot credential in the stack's region. Search uses the signed-in MovieBoxPro profile. Confirmation separately reads the encrypted Watchbot token to check Discord voice state. Registering with `--local-only` leaves the token on the local machine.

With the operator's approval, run `npm run register` using the AWS account and region of this stack. It updates the guild commands and writes the local bot token to Parameter Store. The worker reads the token on each new confirmation, so no restart is needed. Use a fresh `/watch` request because the failed confirmation has already consumed the previous selection.

## Retire the deployment

To retire the deployment and discard the saved sessions, delete the **discord-watchbot** stack in CloudFormation. The bot token created during registration is separate. Remove its SecureString from Parameter Store when retiring the app.
