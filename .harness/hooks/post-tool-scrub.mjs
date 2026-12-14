#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { isTestOrBuild as matchRunner, advancesGreen } from './lib/runner-matcher.mjs';
import { modeOf, saveCheckpoint, resolveRoot } from './lib/vibe.mjs';
import { appendBatchEvent } from '../scripts/status-batch.mjs';

const root = resolveRoot();
const stateFile = path.join(root, '.spec', '.strike-counter.json');

let event = {};
try { event = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }

const sessionId = event.session_id || 'default';
const cmd = event.tool_input?.command || '';
// Only real test/build runners, so `cat test/x` or `git commit -m "build"` are never touched
const isTestOrBuild = matchRunner(cmd);

// 1. Reset strike counter for this session and log a verify_pass event when a test/build command succeeds
if (isTestOrBuild) {
  appendBatchEvent(root, {
    event: 'verify_pass',
    summary: `Verification passed: ${cmd.slice(0, 80)}`
  });
  if (fs.existsSync(stateFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (state[sessionId]?.strikes > 0) {
        state[sessionId] = { strikes: 0, lastSig: '' };
        fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
      }
    } catch {}
  }
}

// 1b. Vibe Mode: a passing test or build advances the "last known green" checkpoint (PostToolUse only fires on success); lint/typecheck passes do not
if (advancesGreen(cmd) && modeOf(root) === 'vibe') saveCheckpoint(root, sessionId, true);

// 2. Output modifications
const response = event.tool_response;
let stdout = typeof response?.stdout === 'string' ? response.stdout : '';
const lines = stdout.split('\n');
let modified = false;

if (isTestOrBuild && lines.length > 40) {
  const scrubbed = [
    `[HARNESS LOG SCRUBBER: Truncated ${lines.length - 20} passing log lines to save tokens]`,
    ...lines.slice(-20)
  ].join('\n');
  stdout = scrubbed;
  modified = true;
}

if (modified && response && typeof response === 'object') {
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: { ...response, stdout }
    }
  }));
}

process.exit(0);
