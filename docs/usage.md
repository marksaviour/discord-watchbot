# Using Watchbot

This guide is for members of a server where Watchbot is already running. To install it, see the [setup guide](setup.md).

Commands and buttons work only in the text channel your operator configured, called the **watch channel** in this guide. Anywhere else, Watchbot answers privately with "Use the configured watch channel in your server."

## Start a stream

Run `/watch` in the watch channel with either a title or a link.

| Example | Result |
| --- | --- |
| `/watch title:Arrival` | Searches MovieBoxPro for a film or series called Arrival |
| `/watch title:The Wire season:2 episode:3` | Searches for the series and selects season 2, episode 3 |
| `/watch link:https://www.movieboxpro.app/movie/<id>` | Uses that MovieBoxPro film page without searching |
| `/watch link:https://www.movieboxpro.app/tvshow/<id>?season=2&episode=3` | Uses that series page and selects season 2, episode 3 |

| Option | Accepts | Notes |
| --- | --- | --- |
| `title` | 1 to 120 characters | Film or series name. Use `title` or `link`, not both. |
| `link` | Up to 1,000 characters | A MovieBoxPro film (`/movie/<id>`) or series (`/tvshow/<id>`) page on `https://www.movieboxpro.app`. |
| `season` | 1 to 9999 | Series only. Defaults to 1. |
| `episode` | 1 to 9999 | Series only. Defaults to 1. |

For a series link, `season` and `episode` in the link's query string choose the episode. The `season:` and `episode:` command options take precedence when you supply both. Watchbot ignores everything else in the query string.

### What happens next

1. **Discord shows a private "thinking" message.** If the streaming machine is asleep, your request wakes it. The reply arrives when the machine is ready, so the first request after a quiet period takes longer.
2. **Watchbot asks you to confirm the title.** Only you can see this message:

   > **Arrival** (2016) · Film\
   > Stream in #cinema? Confirm within 5 minutes.

   | Button | Effect |
   | --- | --- |
   | **Confirm** | Starts the stream with the title shown |
   | **Next match** | Shows the next search result. Watchbot offers up to five and returns to the first after the last. The button appears only when there is more than one match. Each click restarts the five-minute window. |
   | **Cancel** | Discards the selection |

3. **Watchbot prepares the stream.** The message changes to "Preparing your stream in #cinema…" while the player opens and the streaming account joins the voice channel.
4. **The stream starts.** You get a private summary, and the shared control panel appears in the watch channel:

   > Streaming **Arrival** (2016) · Film in #cinema.\
   > Source 1920×1080 · Discord setting 1080p/60 fps. Open playback controls

   **Source** is the size of the video the player loaded. **Discord setting** is the quality selected in Discord's screen-sharing dialog. If Watchbot can't read that dialog, it reports `current preset (quality unverified)`.

Each member has one pending selection at a time. Running `/watch` again replaces your earlier prompt. All pending prompts are discarded when a stream starts.

## Watch the stream

Join the voice channel and open the stream that the streaming account is sharing. Discord's guide to [Go Live and screen share](https://support.discord.com/hc/en-us/articles/360040816151-Go-Live-and-Screen-Share) explains how to watch a stream. You can run commands and press buttons whether or not you are in the voice channel.

## Control playback

While a stream is running, Watchbot keeps one control panel in the watch channel and edits it in place:

> **Arrival** (2016) · Film\
> Playing at 12:34 in #cinema · 1× · 1080p/60 fps · English captions off

| Button | Effect |
| --- | --- |
| **Pause** | Holds the current position until someone presses **Play**. A paused stream is still active, so the streaming machine keeps running. |
| **Play** | Resumes from the current position at the selected speed |
| **Back 15s** | Rewinds 15 seconds, or to the start. Works while paused. |
| **Skip 15s** | Advances 15 seconds and stops just short of the end. Works while paused. |
| **2×** / **1×** | Switches between double and normal speed. The button shows the speed it will switch to. |
| **Show captions** / **Hide captions** | Turns English captions on or off for everyone. Every stream starts with captions off. |
| **Stop** | Ends the stream for everyone. The streaming account leaves voice and the buttons disappear. |

The panel is shared. **Anyone who can press buttons in the watch channel controls playback for everyone**, including members who aren't in the voice channel.

The status line updates when someone presses a button. It shows the position at that moment and is not a running clock.

Captions use the English subtitles or closed captions that the player supplies. If no English track loads, the member who pressed the button gets a private notice and can try again. Playback speed and pause state are unaffected.

A successful button press only edits the panel. You get a private message only when something fails.

## Stop a stream

| Method | Who can use it |
| --- | --- |
| **Stop** button on the panel | Anyone who can press buttons in the watch channel |
| `/stop` command | The member who started the stream, or a server administrator |

Other members who run `/stop` are pointed to the **Stop** button instead.

A stream also ends on its own when:

- the title finishes
- playback makes no progress for 90 seconds, unless the stream was paused on purpose
- the streaming account leaves the voice channel, is disconnected, or stops sharing
- the stream has been running for six hours, even if it is paused
- the player reports a media error or leaves fullscreen
- the operator restarts or redeploys Watchbot

When a stream ends, the panel changes to "Stream ended." and loses its buttons.

If the player pauses by itself, Watchbot tries to resume it, up to three times a minute. A pause made with the **Pause** button stays paused.

## Limits

| Limit | Value |
| --- | --- |
| Streams at a time | One. During a stream, `/watch` replies with a link to the control panel. |
| Search results offered | Up to 5 |
| Time to confirm a title | 5 minutes, restarted by **Next match** |
| Longest stream | 6 hours |
| Stall timeout | 90 seconds without progress |
| Idle shutdown | The streaming machine stops after 10 quiet minutes. The next `/watch` wakes it. |

## Messages you might see

All of these are private to the member who triggered them.

| Message | Meaning |
| --- | --- |
| Use the configured watch channel in your server. | The command or button was used outside the watch channel. |
| Enter a film or series name or MovieBoxPro link. | `/watch` needs a `title` or a `link`. |
| Use either a title or a MovieBoxPro link. | Both `title` and `link` were supplied. |
| Use a valid MovieBoxPro film or series page link. | The link isn't a film or series page on `https://www.movieboxpro.app`, or its season or episode isn't a number from 1 to 9999. |
| No matches on MovieBoxPro. Try a different title. | The search returned nothing. |
| Could not read that MovieBoxPro link. Check the playback browser sign-in and try again. | The link has the right form, but Watchbot couldn't open the page or read its title. Check the link. If it is correct, your operator needs to check the player's sign-in. |
| That selection has expired. Start again with /watch. | The prompt is older than five minutes, was replaced by a newer one, was already used, or was discarded when a stream started or the streaming machine went to sleep. |
| Selection cancelled. | You pressed **Cancel**. |
| A stream is already running in #channel. | One stream runs at a time. Follow the link to the control panel. |
| There is no active stream. | `/stop` was used when nothing is playing. |
| Use the shared **Stop** button. | `/stop` is limited to the requester and administrators. |
| Stream stopped. | `/stop` ended the stream. |
| That stream has ended. Use the controls on the current stream. | The button belongs to an earlier stream's panel. |
| This stream has ended. Start another with /watch. | The button belongs to an earlier stream and the streaming machine is asleep. |
| English captions are unavailable for this title right now. You can try again. | No English caption track loaded. |
| Couldn’t apply that playback control. Try again on the current stream. | The player rejected the action, for example a seek on a title with no known length. |
| Watchbot is warming up. Try again. | The request arrived too late to answer in time. Run it again. |
| Could not queue your request. Please try again. | A temporary AWS error. Run it again. |
| Unknown interaction. Try /watch again. | Discord sent something Watchbot doesn't recognise, such as a button from an older version. |

Other messages mean that the search or the stream setup failed on the operator's side: those that say "Watchbot couldn’t…" or "Discord couldn’t…", mention a streaming credential, or start with "Could not complete…". Ask your operator to check the [troubleshooting guide](troubleshooting.md).
