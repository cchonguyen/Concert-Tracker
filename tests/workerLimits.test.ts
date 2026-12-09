import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The Worker runs on Workers Free: 50 subrequests per request. The app's budget guard
// (src/server/lineup/budget.ts) must stop below that, or Cloudflare kills the request first
// ("Too many subrequests"), as it did to the festivals import on 2026-12-09 with the guard at 200.
const FREE_PLAN_SUBREQUESTS = 50;

function subrequestLimits(): number[] {
  const text = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  return [...text.matchAll(/"SUBREQUEST_LIMIT"\s*:\s*"(\d+)"/g)].map((m) => Number(m[1]));
}

test('every SUBREQUEST_LIMIT in wrangler.jsonc stays under the Workers Free limit', () => {
  const limits = subrequestLimits();
  assert.ok(limits.length >= 1, 'SUBREQUEST_LIMIT is set in wrangler.jsonc');
  for (const limit of limits) {
    assert.ok(limit < FREE_PLAN_SUBREQUESTS, `SUBREQUEST_LIMIT ${limit} must be under ${FREE_PLAN_SUBREQUESTS}`);
  }
});
