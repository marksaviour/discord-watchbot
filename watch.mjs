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

export function watchErrorReply(data, errorName) {
  if (data.custom_id?.startsWith('watch:confirm:') && errorName === 'ParameterNotFound') {
    return { content: 'The bot’s streaming credential is missing. A server administrator must configure it before you can stream.' };
  }
  const activity = data.name === 'watch' ? 'title search' : 'stream setup';
  return { content: `Could not complete ${activity}. Please try again or ask a server administrator for help.` };
}

export function createWatch(host, voiceId) {
  const pending = new Map();
  let owner;

  async function handle(interaction, onPreparing) {
    const { data, member, id } = interaction;
    const user = member.user.id;
    for (const [key, request] of pending) {
      if (Date.now() >= request.expires) pending.delete(key);
    }
    if (data.name === 'stop') {
      if (!owner) return { content: 'There is no active stream.' };
      if (owner !== user && !(BigInt(member.permissions ?? 0) & 8n)) {
        return { content: 'Only the requester or a server administrator can stop this stream.' };
      }
      await stop();
      return { content: 'Stream stopped.' };
    }
    if (owner) return { content: `A stream is already running in <#${voiceId}>.` };

    if (data.name === 'watch') {
      const options = Object.fromEntries((data.options ?? []).map(o => [o.name, o.value]));
      const title = options.title?.trim();
      if (!title) return { content: 'Enter a film or series name.' };
      const results = await host.search(title);
      if (!results.length) return { content: 'No matches on MovieBoxPro. Try a different title.' };
      const request = {
        id, results, index: 0, season: options.season ?? 1, episode: options.episode ?? 1,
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
    owner = user;
    pending.clear();
    return {
      content: `Streaming ${describe(request)} in <#${voiceId}>.\nSource ${result.width}×${result.height} · Discord setting 1080p/60 fps. Use /stop to finish.`,
    };
  }

  async function stop() {
    await host.stop();
    owner = undefined;
  }

  return {
    handle,
    get active() { return Boolean(owner); },
    async check() {
      if (owner && !(await host.isPlaying())) await stop();
    },
    stop,
  };
}
