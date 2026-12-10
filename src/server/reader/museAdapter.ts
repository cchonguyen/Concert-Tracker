import { museAllowed } from './config';
import { createOpenAICompatReader, toJsonSchema, type CompatFetch } from './openaiCompatAdapter';
import type { ReaderClient } from './types';

// Meta's Muse Ember on the Model API (OpenAI-style Chat Completions), used only during its
// free week (docs/specs/muse-free-week.md). A preset of the OpenAI-compatible reader.

export const MUSE_ENDPOINT = 'https://api.meta.ai/v1/chat/completions';
export { toJsonSchema };

export function createMuseReader(
  apiKey: string,
  model: string,
  opts: { fetch?: CompatFetch; now?: () => Date; windowChars?: number; allowed?: (now: Date) => boolean } = {},
): ReaderClient {
  return createOpenAICompatReader({
    provider: 'muse',
    label: 'Muse',
    endpoint: MUSE_ENDPOINT,
    apiKey,
    model,
    reasoningEffort: 'low',
    temperature: 0,
    allowed: opts.allowed ?? museAllowed,
    stoppedMessage: 'The Muse free week is over; the app is back on Gemini.',
    fetch: opts.fetch,
    now: opts.now,
    windowChars: opts.windowChars,
  });
}
