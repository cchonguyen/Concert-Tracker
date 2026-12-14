// End-to-end checks: run the real guard hooks against throwaway git repos, the way Claude Code runs them.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hooksDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(hooksDir, 'pre-tool-guard.mjs');
const BASH = path.join(hooksDir, 'bash-guard.mjs');
const dirs = [];

function makeRepo({ origin = 'https://github.com/example/my-spoke.git', files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  dirs.push(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('remote', 'add', 'origin', origin);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'base', '--allow-empty');
  return dir;
}

// Fixture repos run the live doctor gate too. Give each one a DOCTOR_PASS for its own HEAD so the
// existing guard rules are what each test exercises, not the doctor.
function doctorEnv(dir) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const file = path.join(os.tmpdir(), `doctor-pass-${path.basename(dir)}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ status: 'DOCTOR_PASS', head, failing: [] }));
  dirs.push(file);
  return { HARNESS_DOCTOR_STATE: file };
}

const SLICE = (targets, tag = 'YELLOW', type = 'CORE / DATA') =>
  `- [ ] **Slice 3.3** [IN_PROGRESS] \`[${tag}][${type}]\`: guard — Target files: ${targets}\n`;

function runHook(script, dir, event) {
  const res = spawnSync(process.execPath, [script], {
    cwd: dir,
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr };
}

const edit = (dir, rel, extra = {}) => ({
  session_id: 's1', tool_name: 'Edit', tool_input: { file_path: path.join(dir, rel), old_string: 'a', new_string: 'b', ...extra },
});

test('manager mode with no active slice warns but allows source edits (PLAN LOCK WARN)', () => {
  const dir = makeRepo({ files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': '# Progress\n', 'src/app.js': 'a\n' } });
  const r = runHook(GUARD, dir, { ...edit(dir, 'src/app.js'), agent_type: 'gf-coder' });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /WARN: PLAN LOCK/);
  assert.match(r.stderr, /start-slice\.mjs --adhoc/);
  assert.doesNotMatch(r.stdout || '', /"decision":\s*"block"/);
  const events = fs.readFileSync(path.join(dir, '.spec', '.events', 's1.jsonl'), 'utf8');
  assert.match(events, /"kind":"plan_lock_warn"/);
});

test('plan lock puts one model-visible context JSON on the first warning, then stays silent for the session', () => {
  const dir = makeRepo({ files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': '# Progress\n', 'src/app.js': 'a\n' } });
  const input = { ...edit(dir, 'src/app.js'), agent_type: 'gf-coder' };
  const first = runHook(GUARD, dir, input);
  assert.equal(first.status, 0);
  const firstLines = first.stdout.trim().split('\n');
  assert.equal(firstLines.length, 1);
  const out = JSON.parse(firstLines[0]);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /^HARNESS WARNING: .*PLAN LOCK/);
  assert.match(out.hookSpecificOutput.additionalContext, /start-slice\.mjs --adhoc/);
  assert.match(first.stderr, /WARN: PLAN LOCK/);

  const second = runHook(GUARD, dir, input);
  assert.equal(second.status, 0);
  assert.equal(second.stdout, '');
  assert.match(second.stderr, /WARN: PLAN LOCK/);
});

test('manager mode with the file in an active slice is allowed', () => {
  const dir = makeRepo({
    files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': SLICE('src/app.js'), 'src/app.js': 'a\n' },
  });
  // Coordinator counters (coordinator_edits) are only written for the coordinator role. gf-coder resolves to goldfish.
  assert.equal(runHook(GUARD, dir, { ...edit(dir, 'src/app.js'), agent_type: 'coordinator' }).status, 0);
});

test('vibe mode (no harness.json) keeps the v2.2 behavior: no plan lock', () => {
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': '# Progress\n', 'src/app.js': 'a\n' } });
  assert.equal(runHook(GUARD, dir, { ...edit(dir, 'src/app.js'), agent_type: 'gf-coder' }).status, 0);
});

test('spoke engine files are locked even in an active slice', () => {
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': SLICE('.harness/hooks/'), '.harness/hooks/x.mjs': 'x\n' } });
  const r = runHook(GUARD, dir, { ...edit(dir, '.harness/hooks/x.mjs'), agent_type: 'gf-coder' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ENGINE LOCK/);
});

test('harness.json cannot be edited by the agent, which would switch the plan lock off', () => {
  const dir = makeRepo({ files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': SLICE('src/') } });
  assert.equal(runHook(GUARD, dir, edit(dir, '.spec/harness.json')).status, 2);
});

test('spoke rules file stays editable', () => {
  const dir = makeRepo({ files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': '# Progress\n', '.claude/project-rules.md': '# rules\n' } });
  assert.equal(runHook(GUARD, dir, { ...edit(dir, '.claude/project-rules.md'), agent_type: 'coordinator' }).status, 0);
});

test('AGENTS.md: text outside the harness block is editable, the block is locked', () => {
  const agents = 'My notes\n<!-- >>> harness >>> -->\nrule\n<!-- <<< harness <<< -->\n';
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': SLICE('AGENTS.md'), 'AGENTS.md': agents } });
  const outside = runHook(GUARD, dir, { ...edit(dir, 'AGENTS.md', { old_string: 'My notes', new_string: 'My own notes' }), agent_type: 'gf-coder' });
  assert.equal(outside.status, 0);
  const inside = runHook(GUARD, dir, { ...edit(dir, 'AGENTS.md', { old_string: 'rule', new_string: 'changed rule' }), agent_type: 'gf-coder' });
  assert.equal(inside.status, 2);
  assert.match(inside.stderr, /AGENTS\.md is hub-owned/);
});

test('the colour tag of an active slice may change (colour lock removed)', () => {
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': SLICE('src/', 'GREEN', 'UI / VISUAL') } });
  assert.equal(runHook(GUARD, dir, edit(dir, '.spec/PROGRESS.md', { old_string: '[GREEN]', new_string: '[RED]' })).status, 0);
});

test('an edit outside the active slice Target files warns and is allowed (scope lock warn)', () => {
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': SLICE('src/app.js'), 'src/other.js': 'a\n' } });
  const r = runHook(GUARD, dir, { ...edit(dir, 'src/other.js'), agent_type: 'gf-coder' });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /WARN: SCOPE LOCK/);
  const events = fs.readFileSync(path.join(dir, '.spec', '.events', 's1.jsonl'), 'utf8');
  assert.match(events, /"kind":"scope_lock_warn"/);
});

test('a file in another attached repo is judged by that repo, not the session repo', () => {
  const spoke = makeRepo({ files: { '.spec/harness.json': '{"workMode":"manager"}\n', '.spec/PROGRESS.md': '# Progress\n' } });
  const other = makeRepo({ origin: 'https://github.com/example/other.git', files: { '.spec/PROGRESS.md': '# Progress\n', 'lib/x.js': 'x\n' } });
  // The session's first repo is in manager mode with no task, but the edited file lives in a vibe-mode repo
  assert.equal(runHook(GUARD, spoke, { ...edit(spoke, path.relative(spoke, path.join(other, 'lib/x.js'))), agent_type: 'gf-coder' }).status, 0);
});

test('bash guard blocks a redirect into an engine path in a spoke', () => {
  const dir = makeRepo({ files: { '.claude/settings.json': '{}\n' } });
  const r = spawnSync(process.execPath, [BASH], {
    cwd: dir, input: JSON.stringify({ agent_type: 'gf-coder', tool_input: { command: 'echo {} > .claude/settings.json' } }),
    encoding: 'utf8', env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ENGINE LOCK/);
});

test('bash guard lets reads and the restore command through, and ignores the hub', () => {
  const dir = makeRepo({ files: { '.claude/settings.json': '{}\n' } });
  const run = (repoDir, command, agent_type) => spawnSync(process.execPath, [BASH], {
    cwd: repoDir, input: JSON.stringify({ agent_type, tool_input: { command } }), encoding: 'utf8',
    env: { ...process.env, ...doctorEnv(repoDir), CLAUDE_PROJECT_DIR: repoDir },
  }).status;
  assert.equal(run(dir, 'cat .claude/settings.json'), 0);
  assert.equal(run(dir, 'node .harness/hooks/pre-tool-guard.mjs --restore'), 0);
  const hub = makeRepo({ origin: 'https://github.com/cchonguyen/claude-harness-hub.git', files: { '.harness/x.mjs': 'x\n' } });
  assert.equal(run(hub, 'echo x > .harness/x.mjs', 'gf-coder'), 0);
});

test('SCOUT level routing maps facts deterministically to levels and agents', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, '.spec'), { recursive: true });
  const scoutPath = path.join(dir, '.spec', 'SCOUT.md');
  const EVAL = path.join(hooksDir, '..', 'scripts', 'evaluate-upshift.mjs');

  // Level 1: <3 files, no contract change
  fs.writeFileSync(scoutPath, 'Scout-Level: 1\nFiles-Touched: 2\nContract-Change: no\nCross-Module: no\n');
  const r1 = spawnSync(process.execPath, [EVAL, 'spec'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r1.status, 0);
  assert.match(r1.stdout, /Level 1/);

  // Level 3: cross module -> el-architect
  fs.writeFileSync(scoutPath, 'Files-Touched: 8\nContract-Change: yes\nCross-Module: yes\n');
  const r3 = spawnSync(process.execPath, [EVAL, 'spec'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(r3.status, 0);
  assert.match(r3.stdout, /Level 3/);
  assert.match(r3.stdout, /harness:el-architect/);
});

test('session-start resets session telemetry and post-tool-scrub tracks mutating calls', () => {
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': SLICE('src/app.js') } });
  const START = path.join(hooksDir, 'session-start.mjs');
  const SCRUB = path.join(hooksDir, 'post-tool-scrub.mjs');
  
  // 1. Session start initializes telemetry
  const rStart = spawnSync(process.execPath, [START], {
    cwd: dir, input: JSON.stringify({ session_id: 'test-sess' }), encoding: 'utf8',
    env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(rStart.status, 0);
  const telemPath = path.join(dir, '.spec', '.session-telemetry.json');
  assert.equal(fs.existsSync(telemPath), true);
  const telem = JSON.parse(fs.readFileSync(telemPath, 'utf8'));
  assert.equal(telem.sessionId, 'test-sess');
  assert.equal(telem.totalToolCalls, 0);

  // 2. Post tool scrub increments telemetry and mutating calls
  const rScrub = spawnSync(process.execPath, [SCRUB], {
    cwd: dir,
    input: JSON.stringify({
      session_id: 'test-sess',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(dir, 'src/app.js') },
      tool_response: { stdout: 'ok' }
    }),
    encoding: 'utf8',
    env: { ...process.env, ...doctorEnv(dir), CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(rScrub.status, 0);
  const updated = JSON.parse(fs.readFileSync(telemPath, 'utf8'));
  assert.equal(updated.totalToolCalls, 1);
  assert.equal(updated.mutatingCallsOnSlice, 1);
  assert.equal(updated.currentSlice, '3.3');
});

test('pre-tool-guard no longer locks architect-opus dispatch (upshift lock removed)', () => {
  const dir = makeRepo();
  assert.equal(runHook(GUARD, dir, { tool_name: 'Agent', tool_input: { subagent_type: 'architect-opus' } }).status, 0);
});

test('main-thread Bash runs with no main-thread or doctor warning (Harness Lite)', () => {
  const dir = makeRepo({ files: { 'src/app.js': 'a\n' } });
  const main = spawnSync(process.execPath, [BASH], {
    cwd: dir, input: JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }), encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, HARNESS_DOCTOR_STATE: path.join(dir, 'missing.json') },
  });
  assert.equal(main.status, 0, main.stderr);
  assert.equal(main.stderr, '');
  assert.equal(fs.existsSync(path.join(dir, '.spec', '.events')), false);
});

test('main-thread edits get no main-thread or fast-path warning, however many there are', () => {
  const dir = makeRepo({
    files: {
      '.spec/PROGRESS.md': SLICE('src/app.js'),
      'src/app.js': 'a\n',
      '.spec/.session-telemetry.json': JSON.stringify({ sessionId: 's1', currentSlice: '3.3', coordinator_edits: 9, coordinator_reads: 9 }),
    },
  });
  const r = runHook(GUARD, dir, { ...edit(dir, 'src/app.js'), agent_type: 'coordinator' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /FAST-PATH|Main thread|WARN/);
  const read = runHook(GUARD, dir, { session_id: 's1', tool_name: 'Read', tool_input: { file_path: path.join(dir, 'src/app.js') } });
  assert.equal(read.status, 0);
  assert.equal(read.stderr, '');
});

after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });

test('a stale doctor state no longer warns on each edit (banner only)', () => {
  const dir = makeRepo({ files: { 'src/app.js': 'a\n' } });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const file = path.join(os.tmpdir(), `doctor-fail-${path.basename(dir)}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ status: 'DOCTOR_FAIL', head, failing: ['gf-coder-registered'] }));
  const res = spawnSync(process.execPath, [GUARD], {
    cwd: dir,
    input: JSON.stringify({ ...edit(dir, 'src/app.js'), agent_type: 'gf-coder' }),
    encoding: 'utf8',
    env: { ...process.env, HARNESS_DOCTOR_STATE: file, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /doctor/);
  fs.rmSync(file, { force: true });
});

test('two active slices warn (WORK LOCK) and the edit still goes ahead', () => {
  const two = SLICE('src/app.js') + '- [ ] **Slice 3.4** [IN_PROGRESS] `[YELLOW][CORE / DATA]`: other — Target files: src/app.js\n';
  const dir = makeRepo({ files: { '.spec/PROGRESS.md': two, 'src/app.js': 'a\n' } });
  const r = runHook(GUARD, dir, edit(dir, 'src/app.js'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /WARN: WORK LOCK/);
  const p = runHook(GUARD, dir, { session_id: 's1', tool_name: 'Write', tool_input: { file_path: path.join(dir, '.spec/PROGRESS.md'), content: two } });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stderr, /WARN: WORK LOCK/);
  const events = fs.readFileSync(path.join(dir, '.spec', '.events', 's1.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(events.some((e) => e.kind === 'work_lock_warn'));
});

