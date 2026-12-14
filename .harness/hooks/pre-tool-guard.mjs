#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ACTIVE_TASK, modeOf, readCheckpoints, ensureBaseline, diffSince } from './lib/vibe.mjs';
import {
  agentsBlock, isEngineLocked, isEnginePath, isHubOrigin, nextContent,
} from './lib/guard-rules.mjs';
import { appendBatchEvent } from '../scripts/status-batch.mjs';
import { normalizePayload } from './adapter.mjs';
import { appendEvent, readEvents, eventFile } from '../scripts/lib/event-log.mjs';

// Model-visible warnings. Claude Code shows the model a PreToolUse hook's stdout JSON only, so soft
// warnings also go here as additionalContext. At most one JSON object is written per invocation.
const pendingContext = [];
const PLAN_LOCK_CONTEXT = 'No task is marked [IN_PROGRESS] in .spec/PROGRESS.md (PLAN LOCK). Fix: run node .harness/scripts/start-slice.mjs --adhoc --title "<t>" --tag core|ui --targets "<a,b>" --verify "<cmd>" --reason "<why>" (the gate opens the issue when the PR opens). Or anchor a pending slice with node .harness/scripts/start-slice.mjs "<id>".';

function addContext(text) {
  pendingContext.push(text);
}

function flushContext() {
  if (pendingContext.length === 0) return;
  const additionalContext = pendingContext.map((text) => `HARNESS WARNING: ${text}`).join('\n\n');
  pendingContext.length = 0;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } }) + '\n');
}

// True when this session already logged an event of this kind (missing or unreadable file means not seen).
function warnSeenBefore(root, session, kind) {
  try {
    return readEvents(eventFile(root, session)).some((entry) => entry.kind === kind);
  } catch {
    return false;
  }
}

const gitIn = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...env } }).trim();
const gitRoot = () => { try { return gitIn(process.cwd(), ['rev-parse', '--show-toplevel']); } catch { return ''; } };

const CHECKPOINT_REF = 'refs/harness/slice-checkpoint';

export const activeTargets = (line) => {
  const match = line?.match(/Target files:\s*([^|\n]+)/i);
  if (!match) return [];
  return match[1]
    .replace(/\[NEW\]/gi, '')
    .replace(/\[DELETE\]/gi, '')
    .replace(/[`*]/g, '')
    .split(',')
    .map((s) => s.trim().replace(/^\.\//, ''))
    .filter(Boolean);
};

export function resolveRole(event = {}) {
  const agentField = String(
    event.agent_type ||
    event.agent ||
    event.subagent ||
    event.agent_name ||
    event.tool_input?.subagent_type ||
    event.tool_input?.name ||
    process.env.HARNESS_ROLE ||
    process.env.CLAUDE_AGENT ||
    process.env.AGENT_ROLE ||
    ''
  ).toLowerCase();

  if (agentField.includes('goldfish') || agentField.includes('gf-')) return 'goldfish';
  if (agentField.includes('elephant') || agentField.includes('architect') || agentField.includes('el-')) return 'elephant';
  if (agentField.includes('librarian') || agentField.includes('navigator')) return 'librarian';
  if (agentField.includes('git-clerk') || agentField.includes('gitclerk') || agentField.includes('gf-clerk')) return 'git-clerk';
  // Claude Code sends agent_id on hook events fired inside a subagent: never the coordinator.
  if (typeof event.agent_id === 'string' && event.agent_id.trim()) return 'goldfish';
  return 'coordinator';
}

export function isSourceFile(rel) {
  const clean = String(rel || '').replace(/^\.\//, '');
  if (!clean) return false;
  if (clean.startsWith('.spec/') || clean.startsWith('.harness/') || clean.startsWith('.claude/')) {
    return false;
  }
  const specOrCatalogDocs = ['AGENTS.md', 'CLAUDE.md', 'README.md', '.gitignore', '.geminiignore'];
  if (specOrCatalogDocs.includes(clean)) {
    return false;
  }
  return true;
}

export function checkTargetFileScope({ relTarget, allowedTargets = [], role = 'goldfish' }) {
  const clean = relTarget.replace(/^\.\//, '');
  // Owner approved 2026-11-06: gf-coder state-file denial (PROGRESS.md, ATLAS.md, HISTORY.md) disabled.
  if (relTarget === '.spec/PROGRESS.md') return { allowed: true };
  if (!allowedTargets || allowedTargets.length === 0) return { allowed: true };

  const isAllowed = allowedTargets.some((target) => {
    const cleanTarget = target.replace(/^\.\//, '');
    return clean === cleanTarget || clean.startsWith(cleanTarget.endsWith('/') ? cleanTarget : `${cleanTarget}/`);
  });

  if (!isAllowed) {
    return {
      allowed: false,
      reason: `SCOPE LOCK: "${clean}" is not listed in the active slice's Target files (${allowedTargets.join(', ')}). The edit goes ahead; the file will be recorded as Scope-Widened at finish.`
    };
  }

  return { allowed: true };
}

// Execution Entry Point
const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  let root = process.env.CLAUDE_PROJECT_DIR || gitRoot() || process.cwd();
  let progressPath = path.join(root, '.spec', 'PROGRESS.md');
  let checkpointFile = path.join(root, '.spec', '.slice-checkpoint');

  function repoRootOf(absFile) {
    let dir = path.dirname(absFile);
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    try { return gitIn(dir, ['rev-parse', '--show-toplevel']); } catch { return ''; }
  }
  function useRepo(dir) {
    root = dir;
    progressPath = path.join(dir, '.spec', 'PROGRESS.md');
    checkpointFile = path.join(dir, '.spec', '.slice-checkpoint');
  }
  const git = (args, env) => gitIn(root, args, env);

  function captureCheckpoint() {
    const tmpIndex = path.join(os.tmpdir(), `harness-index-${process.pid}`);
    const env = { GIT_INDEX_FILE: tmpIndex };
    try {
      let head = '';
      try { head = git(['rev-parse', '--verify', 'HEAD']); } catch {}
      if (head) git(['read-tree', head], env);
      git(['add', '-A', '--', '.'], env);
      const tree = git(['write-tree'], env);
      const identity = { GIT_AUTHOR_NAME: 'claude-harness', GIT_AUTHOR_EMAIL: 'harness@localhost', GIT_COMMITTER_NAME: 'claude-harness', GIT_COMMITTER_EMAIL: 'harness@localhost' };
      const commit = git(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'harness: slice-start checkpoint'], identity);
      git(['update-ref', CHECKPOINT_REF, commit]);
      fs.mkdirSync(path.dirname(checkpointFile), { recursive: true });
      fs.writeFileSync(checkpointFile, commit, 'utf8');
    } catch {
    } finally {
      fs.rmSync(tmpIndex, { force: true });
    }
  }

  function restoreVibe() {
    const all = readCheckpoints(root);
    const sid = process.env.CLAUDE_SESSION_ID;
    const entry = all[sid] || Object.values(all).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    if (!entry?.sha) {
      console.log('✗ Nothing restored: no Vibe checkpoint exists for this project yet.');
      process.exit(1);
    }
    const { restore, remove } = diffSince(root, entry.sha);
    if (!entry.green) {
      const all2 = [...restore, ...remove];
      console.log(`⚠ Nothing has passed yet this session, so nothing was restored. ${all2.length} file(s) changed since the session baseline${all2.length ? `: ${all2.join(', ')}` : ''}. Offer the user a restore in the "Needed from you:" block.`);
      process.exit(0);
    }
    if (restore.length) git(['restore', `--source=${entry.sha}`, '--worktree', '--', ...restore]);
    for (const file of remove) fs.rmSync(path.join(root, file), { force: true });
    console.log(`✓ Restored ${restore.length} file(s) to the last green checkpoint${remove.length ? `; removed ${remove.length} file(s) created since (${remove.join(', ')})` : ''}.`);
    process.exit(0);
  }

  // `node .harness/hooks/pre-tool-guard.mjs --restore`
  if (process.argv[2] === '--restore') {
    const lines = fs.existsSync(progressPath) ? fs.readFileSync(progressPath, 'utf8').split('\n') : [];
    if (!lines.some((line) => ACTIVE_TASK.test(line))) restoreVibe();
    const targets = activeTargets(lines.find((line) => ACTIVE_TASK.test(line)));
    if (!targets.length) {
      console.log('✗ Nothing restored: no [IN_PROGRESS] task with "Target files:" in .spec/PROGRESS.md.');
      process.exit(1);
    }
    let source = fs.existsSync(checkpointFile) ? fs.readFileSync(checkpointFile, 'utf8').trim() : '';
    try { if (source) git(['cat-file', '-e', `${source}^{commit}`]); } catch { source = ''; }
    const hasCheckpoint = Boolean(source);
    const label = hasCheckpoint ? 'slice-start checkpoint' : 'last commit (no checkpoint found; new files left in place)';
    source ||= 'HEAD';

    const listAt = (rel) => {
      let inSource = [];
      try { inSource = git(['ls-tree', '-r', '--name-only', source, '--', rel]).split('\n').filter(Boolean); } catch {}
      let onDisk = [];
      try { onDisk = git(['ls-files', '--cached', '--others', '--exclude-standard', '--', rel]).split('\n').filter(Boolean); } catch {}
      return { inSource, onDisk };
    };
    const restored = [];
    const removed = [];
    for (const rel of targets) {
      const { inSource, onDisk } = listAt(rel);
      if (inSource.length) {
        git(['restore', `--source=${source}`, '--worktree', '--', ...inSource]);
        restored.push(...inSource);
      }
      if (!hasCheckpoint) continue;
      for (const file of onDisk.filter((f) => !inSource.includes(f))) {
        fs.rmSync(path.join(root, file), { force: true });
        removed.push(file);
      }
    }
    const msg = `✓ Restored ${restored.length} file(s) to the ${label}${removed.length ? `; removed ${removed.length} file(s) the slice created (${removed.join(', ')})` : ''}.`;
    appendBatchEvent(root, { event: 'slice_restore', summary: msg });
    console.log(msg);
    process.exit(0);
  }

  let event = {};
  if (!process.stdin.isTTY) {
    try {
      event = normalizePayload(JSON.parse(fs.readFileSync(0, 'utf8')));
    } catch {
      process.exit(0);
    }
  }

  const role = resolveRole(event);

  if (event.tool_name === 'Agent' || event.tool_name === 'Task') process.exit(0);

  // Searches are never budgeted (Harness Lite, slice 21.260).
  if (['Grep', 'Glob', 'WebSearch'].includes(event.tool_name)) process.exit(0);

  const targetFile = event.tool_input?.file_path || event.tool_input?.notebook_path || '';
  if (!targetFile) process.exit(0);

  function canonicalPath(p) {
    const abs = path.resolve(p);
    let cur = abs;
    const tail = [];
    while (!fs.existsSync(cur) && path.dirname(cur) !== cur) {
      tail.unshift(path.basename(cur));
      cur = path.dirname(cur);
    }
    try { cur = fs.realpathSync(cur); } catch {}
    return path.join(cur, ...tail);
  }

  const fileRepo = repoRootOf(path.resolve(root, targetFile));
  if (fileRepo) useRepo(canonicalPath(fileRepo));
  else useRepo(canonicalPath(root));

  const absTarget = canonicalPath(path.resolve(root, targetFile));
  const relTarget = path.relative(root, absTarget).replace(/\\/g, '/');

  if (relTarget.startsWith('../') || path.isAbsolute(relTarget)) process.exit(0);

  if (modeOf(root) === 'vibe') ensureBaseline(root, event.session_id || 'default');

  if (['Read', 'View'].includes(event.tool_name)) {
    process.exit(0);
  }

  // Hard State-File Lockout for goldfish workers: disabled, owner approved 2026-11-06.

  // 1. If editing .spec/PROGRESS.md itself
  if (relTarget === '.spec/PROGRESS.md') {
    const currentContent = fs.existsSync(progressPath) ? fs.readFileSync(progressPath, 'utf8') : '';
    const incoming = nextContent(currentContent, event.tool_name, event.tool_input || {});
    const activeTaskLines = incoming.split('\n').filter((line) => ACTIVE_TASK.test(line));

    if (activeTaskLines.length > 1) {
      // A warning since Harness Lite (slice 21.260): two active slices confuse the scope note, nothing worse.
      console.error('WARN: WORK LOCK: more than 1 task line is marked [IN_PROGRESS] in .spec/PROGRESS.md. Keep one active slice.');
      appendEvent(root, { session: event.session_id, kind: 'work_lock_warn', source: 'pre-tool-guard', detail: { file: relTarget } });
    }
    const sliceId = (line) => line?.match(/\*\*Slice\s+([^*]+)\*\*/)?.[1].trim() ?? line?.trim();
    const previousActive = currentContent.split('\n').find((line) => ACTIVE_TASK.test(line));
    const prevId = sliceId(previousActive);
    const nextId = sliceId(activeTaskLines[0]);
    if (previousActive && prevId !== nextId) {
      const completedNow = incoming.split('\n').some((l) => /^\s*-\s*\[x\]/i.test(l) && sliceId(l) === prevId);
      if (completedNow) {
        appendBatchEvent(root, {
          event: 'slice_complete',
          slice: `Slice ${prevId}`,
          summary: `Completed Slice ${prevId}`
        });
      }
    }
    if (activeTaskLines.length === 1 && nextId !== prevId) {
      captureCheckpoint();
      appendBatchEvent(root, {
        event: 'slice_start',
        slice: `Slice ${nextId}`,
        summary: `Locked and started Slice ${nextId} (checkpoint saved)`
      });
    }
    process.exit(0);
  }

  // 2. Engine lock
  let origin = '';
  try { origin = git(['remote', 'get-url', 'origin']); } catch {}
  const isHubRepo = isHubOrigin(origin);
  if (!isHubRepo && isEngineLocked(relTarget)) {
    console.error(`ENGINE LOCK: ${relTarget} is owned by the harness hub. Change it in claude-harness-hub, then run node .harness/scripts/hub-sync.mjs pull.`);
    process.exit(2);
  }
  if (!isHubRepo && relTarget === 'AGENTS.md') {
    const current = fs.existsSync(absTarget) ? fs.readFileSync(absTarget, 'utf8') : '';
    const next = nextContent(current, event.tool_name, event.tool_input || {});
    if (agentsBlock(current) !== agentsBlock(next)) {
      console.error('ENGINE LOCK: The harness block in AGENTS.md is hub-owned. Edit the text outside the markers, or change the block in claude-harness-hub.');
      process.exit(2);
    }
  }

  if (role !== 'goldfish' && (relTarget.startsWith('.spec/') || relTarget === 'CLAUDE.md' || relTarget === '.claude/project-rules.md')) {
    process.exit(0);
  }

  if (modeOf(root) === 'locked') {
    // Plan lock is a soft warn: log it on stderr and to the event log, then let the edit proceed.
    console.error('WARN: PLAN LOCK: No task is marked [IN_PROGRESS] in .spec/PROGRESS.md. Run /spec, or open an on-the-fly slice: node .harness/scripts/start-slice.mjs --adhoc (see CLAUDE.md, Work modes).');
    if (!warnSeenBefore(root, event.session_id, 'plan_lock_warn')) addContext(PLAN_LOCK_CONTEXT);
    appendEvent(root, {
      session: event.session_id,
      kind: 'plan_lock_warn',
      source: 'pre-tool-guard',
      slice: null,
      detail: { tool: event.tool_name, target: relTarget },
    });
  }

  // 3. Active slice target lock & goldfish-coder boundaries
  if (fs.existsSync(progressPath)) {
    const lines = fs.readFileSync(progressPath, 'utf8').split('\n');
    const activeLines = lines.filter((line) => ACTIVE_TASK.test(line));

    if (activeLines.length > 1) {
      console.error('WARN: WORK LOCK: Multiple tasks are marked [IN_PROGRESS] in .spec/PROGRESS.md. Keep only 1 active slice (or clear them all for Vibe Mode).');
      appendEvent(root, { session: event.session_id, kind: 'work_lock_warn', source: 'pre-tool-guard', detail: { file: relTarget } });
    } else if (activeLines.length === 1) {
      const allowedList = activeTargets(activeLines[0]);
      const scopeCheck = checkTargetFileScope({ relTarget, allowedTargets: allowedList, role });
      if (!scopeCheck.allowed) {
        console.error(`WARN: ${scopeCheck.reason}`);
        if (!warnSeenBefore(root, event.session_id, 'scope_lock_warn')) addContext(scopeCheck.reason);
        appendEvent(root, {
          session: event.session_id,
          kind: 'scope_lock_warn',
          source: 'pre-tool-guard',
          detail: { file: relTarget, targets: allowedList },
        });
      }
    }
  }

  if (isHubRepo && isEnginePath(relTarget) && ['vibe', 'slice'].includes(modeOf(root))) {
    flushContext();
    process.exit(0);
  }

  flushContext();
  process.exit(0);
}
