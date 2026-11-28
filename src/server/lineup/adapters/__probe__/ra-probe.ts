// TEMPORARY egress probe for ra.co (branch claude/ra-egress-probe). Never merge.
// Owner-only route. Makes at most 10 outbound requests (5 ids x 2 transports),
// 5 s timeout each, and returns telemetry only, never response bodies.
import { Router } from 'express';

const GRAPHQL_QUERY = `query GetEvent($id: ID!) { event(id: $id) { id title date venue { name } lineup artists { id name } } }`;
const TIMEOUT_MS = 5000;
const BLOCK_SIGNATURE = /datadome|captcha|cf-chl|attention required|access denied/i;

export interface ProbeRow {
  eventId: string;
  transport: 'graphql' | 'html';
  httpStatus: number | null;
  'x-datadome': boolean;
  'cf-mitigated': string | null;
  hasJsonLd: boolean;
  hasHydrationJson: boolean;
  artistCount: number | null;
  blockedSignatureDetected: boolean;
  error?: string;
}

async function probeOne(eventId: string, transport: 'graphql' | 'html'): Promise<ProbeRow> {
  const row: ProbeRow = {
    eventId,
    transport,
    httpStatus: null,
    'x-datadome': false,
    'cf-mitigated': null,
    hasJsonLd: false,
    hasHydrationJson: false,
    artistCount: null,
    blockedSignatureDetected: false,
  };
  try {
    const init: RequestInit =
      transport === 'graphql'
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json', referer: `https://ra.co/events/${eventId}` },
            body: JSON.stringify({ query: GRAPHQL_QUERY, variables: { id: eventId } }),
          }
        : { method: 'GET', headers: { accept: 'text/html' } };
    const url = transport === 'graphql' ? 'https://ra.co/graphql' : `https://ra.co/events/${eventId}`;
    const res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    row.httpStatus = res.status;
    row['x-datadome'] = res.headers.has('x-datadome');
    row['cf-mitigated'] = res.headers.get('cf-mitigated');
    const text = await res.text();
    row.blockedSignatureDetected = BLOCK_SIGNATURE.test(text.slice(0, 20000));
    if (transport === 'graphql') {
      try {
        const json = JSON.parse(text) as { data?: { event?: { artists?: unknown[] } } };
        row.artistCount = Array.isArray(json.data?.event?.artists) ? json.data!.event!.artists!.length : null;
      } catch {
        row.artistCount = null;
      }
    } else {
      row.hasJsonLd = /application\/ld\+json/i.test(text);
      row.hasHydrationJson = /__NEXT_DATA__|__APOLLO_STATE__|window\.__/i.test(text);
      row.artistCount = (text.match(/\/dj\//g) ?? []).length;
    }
  } catch (err) {
    row.error = err instanceof Error ? err.name : 'unknown';
  }
  return row;
}

// Runs the probe for up to 5 ids: 10 outbound calls at most.
export async function runProbe(ids: string[]): Promise<ProbeRow[]> {
  const rows: ProbeRow[] = [];
  for (const id of ids.slice(0, 5)) {
    rows.push(await probeOne(id, 'graphql'));
    rows.push(await probeOne(id, 'html'));
  }
  return rows;
}

export function raProbeRouter(): Router {
  const router = Router();
  router.post('/run', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String).slice(0, 5) : [];
    if (ids.length === 0) {
      res.status(400).json({ error: 'send { "ids": [up to 5 RA event ids] }' });
      return;
    }
    const rows: ProbeRow[] = [];
    for (const id of ids) {
      rows.push(await probeOne(id, 'graphql'));
      rows.push(await probeOne(id, 'html'));
    }
    res.json({ rows });
  });
  return router;
}
