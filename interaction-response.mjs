import { setTimeout as sleep } from 'node:timers/promises';
import { isPlaybackControl } from './watch.mjs';

export function createInteractionResponder(application, request = fetch) {
  return async function reply({ token, data }, response, signal) {
    const control = isPlaybackControl(data);
    // A successful control click has already been acknowledged by Discord. Its
    // update is the edit to the shared panel, so it needs no private response.
    if (control && !response?.content) return;
    const webhook = `https://discord.com/api/v10/webhooks/${application}/${encodeURIComponent(token)}`;
    const url = control ? webhook : `${webhook}/messages/@original`;
    const body = control
      ? { ...response, flags: 64, allowed_mentions: { parse: [] } }
      : { components: [], ...response, allowed_mentions: { parse: [] } };
    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await request(url, {
        method: control ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(8000),
      }).catch(() => null);
      if (result?.ok) {
        if (response.components?.length) console.log('Delivered a private title selection.');
        else if (response.content?.startsWith('No matches on MovieBoxPro.')) console.log('Delivered an empty search result.');
        return;
      }
      // The queue may deliver before Discord has processed the initial defer.
      if (result && result.status < 500 && ![404, 429].includes(result.status)) break;
      const retry = Number(result?.headers.get('retry-after'));
      await sleep(retry ? Math.min(10_000, retry * 1000) : 350 * 2 ** attempt, undefined, { signal });
    }
    console.warn('Could not deliver the private Discord response.');
  };
}
