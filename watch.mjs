const promptLifetime = 5 * 60_000;

function describe({ results, index, season, episode }) {
  const { title, year, kind } = results[index];
  const name = title.slice(0, 180).replace(/[\\*_`~|<>\[\]]/g, '\\$&');
  const detail = kind === 'series' ? `Series · S${season} E${episode}` : 'Film';
  return `**${name}**${year ? ' (' + year + ')' : ''} · ${detail}`;
}

function prompt(request, voiceId) {
  const actions = [['confirm', 'Confirm', 3]];
  if (request.results.length > 1) actions.push(['next', 'Next match', 2]);
  actions.push(['cancel', 'Cancel', 2]);
  return {
    content: `${describe(request)}\nStream in <#${voiceId}>? Confirm within 5 minutes.`,
    components: [{
      type: 1,
      components: actions.map(([action, label, style]) => ({
        type: 2, label, style, custom_id: `watch:${action}:${request.id}`,
      })),
    }],
  };
}

const controlId = /^watch:(pause|play|back|skip|double|normal|captions|nocaptions|stop):(\d{17,20})$/;

export function isPlaybackControl(data) {
  return controlId.test(data?.custom_id);
}

function timestamp(seconds) {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const parts = [minutes % 60, total % 60];
  if (minutes >= 60) parts.unshift(Math.floor(minutes / 60));
  return parts.map(n => String(n).padStart(2, '0')).join(':');
}

function controlsLink(stream, { guild_id, channel_id }) {
  if (!stream.messageId) return 'Shared controls are unavailable. Use /stop to finish.';
  if (!guild_id || !channel_id) return 'Shared controls are in this channel.';
  return `[Open playback controls](https://discord.com/channels/${guild_id}/${channel_id}/${stream.messageId})`;
}

function panel(stream, voiceId, ended) {
  const { title, paused, rate, time, sessionId, captions } = stream;
  if (ended) return { content: `${title}\nStream ended.`, components: [] };
  const rows = [
    [['pause', 'Pause', 2], ['play', 'Play', 3], ['back', 'Back 15s', 2], ['skip', 'Skip 15s', 2]],
    [
      rate === 2 ? ['normal', '1×', 1] : ['double', '2×', 1],
      captions ? ['nocaptions', 'Hide captions', 2] : ['captions', 'Show captions', 2],
      ['stop', 'Stop', 4],
    ],
  ];
  const state = `${paused ? 'Paused' : 'Playing'} at ${timestamp(time)}`;
  return {
    content: `${title}\n${state} in <#${voiceId}> · ${rate}× · ${stream.setting} · English captions ${captions ? 'on' : 'off'}`,
    components: rows.map(actions => ({
      type: 1,
      components: actions.map(([action, label, style]) => ({
        type: 2, label, style, custom_id: `watch:${action}:${sessionId}`,
      })),
    })),
  };
}

// Only fixed descriptions are safe to send. Browser errors may include session URLs.
const setupFailures = new Map([
  ['Discord sign-in', 'Watchbot couldn’t verify the Discord desktop sign-in.'],
  ['voice credential lookup', 'Watchbot couldn’t load the bot’s streaming credential.'],
  ['MovieBoxPro player preparation', 'Watchbot couldn’t prepare the MovieBoxPro player.'],
  ['fullscreen setup', 'Watchbot couldn’t put the MovieBoxPro player in fullscreen.'],
  ['voice connection', 'Watchbot couldn’t confirm the Discord voice connection.'],
  ['playback', 'Watchbot couldn’t resume playback in MovieBoxPro.'],
]);

const shareFailures = new Map([
  ['picker', 'Discord couldn’t open the screen sharing controls.'],
  ['window', 'Discord couldn’t select the player window to share.'],
  ['quality', 'Discord couldn’t set the stream quality.'],
  ['audio', 'Discord couldn’t finish setting up shared audio.'],
  ['go-live', 'Discord couldn’t complete the Go Live step.'],
  ['verification', 'Watchbot couldn’t verify the Discord stream.'],
]);

export function watchErrorReply(data, error) {
  if (isPlaybackControl(data)) {
    return { content: 'Couldn’t apply that playback control. Try again on the current stream.' };
  }
  if (data.custom_id?.startsWith('watch:confirm:')) {
    const name = typeof error === 'string' ? error : error?.name;
    if (name === 'ParameterNotFound') {
      return { content: 'The bot’s streaming credential is missing. A server administrator must configure it before you can stream.' };
    }
    if (error?.streamStage === 'screen sharing') {
      const detail = shareFailures.get(error.shareStage) ?? 'Discord couldn’t share the player window.';
      return { content: `MovieBoxPro prepared the video. ${detail}` };
    }
    const content = setupFailures.get(error?.streamStage);
    if (content) return { content };
  }
  if (data.name === 'watch' && data.options?.some(option => option.name === 'link')) {
    return { content: 'Could not read that MovieBoxPro link. Check the playback browser sign-in and try again.' };
  }
  const activity = data.name === 'watch' ? 'title search' : 'stream setup';
  return { content: `Could not complete ${activity}. Please try again or ask a server administrator for help.` };
}

export function createWatch(host, voiceId, sendPanel) {
  const pending = new Map();
  let session;

  async function publish(stream, ended = false) {
    if (!sendPanel || (ended && !stream.messageId)) return;
    try {
      stream.messageId = await sendPanel({
        sessionId: stream.sessionId, messageId: stream.messageId, body: panel(stream, voiceId, ended),
      });
      stream.retryAt = undefined;
      stream.failures = 0;
    } catch {
      // A failed status edit must not cause the command itself to run again.
      console.warn('Could not update the shared playback controls.');
      stream.failures++;
      stream.retryAt = stream.failures < 3 ? Date.now() + 15_000 : undefined;
    }
  }

  async function control(interaction, [, action, sessionId]) {
    const stream = session;
    if (!stream?.messageId || sessionId !== stream.sessionId || interaction.message?.id !== stream.messageId) {
      return { content: 'That stream has ended. Use the controls on the current stream.' };
    }
    // The FIFO queue can redeliver a click if the acknowledgement failed.
    // Never seek twice for the same interaction.
    if (stream.handled.has(interaction.id)) return;
    if (action === 'stop') {
      await stop();
      return;
    }
    const { paused, rate, time, captions = stream.captions } = await host.control(action);
    stream.handled.add(interaction.id);
    const changed = stream.paused !== paused || stream.rate !== rate || stream.captions !== captions ||
      stream.time !== time;
    Object.assign(stream, { paused, rate, time, captions });
    if (changed || stream.failures) await publish(stream);
    if (action === 'captions' && !captions) {
      return { content: 'English captions are unavailable for this title right now. You can try again.' };
    }
    // The shared panel is the only routine playback update.
  }

  async function handle(interaction, onPreparing) {
    const { data, member, id } = interaction;
    const user = member.user.id;
    for (const [key, request] of pending) {
      if (Date.now() >= request.expires) pending.delete(key);
    }
    const match = controlId.exec(data.custom_id);
    if (match) return control(interaction, match);
    if (data.name === 'stop') {
      if (!session) return { content: 'There is no active stream.' };
      if (session.owner !== user && !(BigInt(member.permissions ?? 0) & 8n)) {
        return { content: session.messageId ? `Use the shared **Stop** button. ${controlsLink(session, interaction)}`
          : 'Only the requester or a server administrator can use /stop.' };
      }
      await stop();
      return { content: 'Stream stopped.' };
    }
    if (session) return { content: `A stream is already running in <#${voiceId}>. ${controlsLink(session, interaction)}` };

    if (data.name === 'watch') {
      const options = Object.fromEntries((data.options ?? []).map(o => [o.name, o.value]));
      const title = typeof options.title === 'string' ? options.title.trim() : '';
      const link = typeof options.link === 'string' ? options.link.trim() : '';
      if (!title && !link) return { content: 'Enter a film or series name or MovieBoxPro link.' };
      if (title && link) return { content: 'Use either a title or a MovieBoxPro link.' };
      const linked = link ? await host.lookup(link) : null;
      if (link && !linked) return { content: 'Use a valid MovieBoxPro film or series page link.' };
      const results = link ? [linked] : await host.search(title);
      if (!results.length) return { content: 'No matches on MovieBoxPro. Try a different title.' };
      const request = {
        id, results, index: 0,
        season: options.season ?? linked?.season ?? 1,
        episode: options.episode ?? linked?.episode ?? 1,
        expires: Date.now() + promptLifetime, previousIds: new Set(),
      };
      pending.set(user, request);
      return prompt(request, voiceId);
    }

    const [, action, requestId] = data.custom_id.split(':');
    const request = pending.get(user);
    // A second click can be queued before Discord displays the updated buttons.
    if (request?.previousIds.has(requestId)) return prompt(request, voiceId);
    if (!request || request.id !== requestId) {
      return { content: 'That selection has expired. Start again with /watch.' };
    }
    if (action === 'next') {
      request.index = (request.index + 1) % request.results.length;
      // Rotate the ID so a delayed click cannot confirm a different title.
      request.previousIds.add(request.id);
      request.id = id;
      request.expires = Date.now() + promptLifetime;
      return prompt(request, voiceId);
    }
    pending.delete(user);
    if (action !== 'confirm') return { content: 'Selection cancelled.' };
    // Finish this edit before starting playback so it cannot overwrite the final reply.
    if (onPreparing) {
      try {
        await onPreparing({
          content: `Preparing your stream in <#${voiceId}>…\n${describe(request)}`,
          components: [],
        });
      } catch {
        console.warn('Could not deliver the private stream progress update.');
      }
    }
    const result = await host.start(request.results[request.index], {
      season: request.season, episode: request.episode,
    });
    session = {
      owner: user, sessionId: id, title: describe(request), setting: result.setting,
      paused: false, rate: 1, time: 0, captions: result.captions === true, handled: new Set(), failures: 0,
    };
    pending.clear();
    await publish(session);
    const controls = sendPanel ? controlsLink(session, interaction) : 'Use /stop to finish.';
    return {
      content: `Streaming ${session.title} in <#${voiceId}>.\nSource ${result.width}×${result.height} · Discord setting ${result.setting}. ${controls}`,
    };
  }

  async function stop() {
    const stream = session;
    if (!stream) return;
    session = undefined;
    try { await host.stop(); }
    finally { await publish(stream, true); }
  }

  return {
    handle,
    get active() { return Boolean(session); },
    async check() {
      if (!session) return;
      if (!(await host.isPlaying())) await stop();
      else if (session?.retryAt && Date.now() >= session.retryAt) await publish(session);
    },
    stop,
  };
}
