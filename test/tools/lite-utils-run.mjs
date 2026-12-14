// lite-utils-run.mjs -- run one script of the exact-pinned devDependency @zakkster/lite-utils 1.4.2
// (LU-1), fail closed. Behind `npm run inline-budget-diff / bytecode-budget / deopt-diff / shape-diff /
// code-size-diff / import-audit` (LU-4). This is the suite runner: LiteArena's test/tools/lite-utils-run.mjs
// with this header and the NOT_WIRED reasons adapted for lite-pick (LU-3).
// Test tooling only: not shipped.
//
//   node test/tools/lite-utils-run.mjs FILE [ARGS...]    run `bash <script> ARGS...`
//   node test/tools/lite-utils-run.mjs --path FILE       print the script's absolute path, exit 0
//
// FILE is one of inlining-budget-diff.sh, bytecode-budget.sh, deopt-diff.sh, shape-diff.sh,
// code-size-diff.sh, import-audit.sh. ic-diff.sh is not wired (LU-3: deferred to its own unit, lite-pick's
// check for the mixed tie-mode warning), allocation-diff.sh and alloc-per-op.mjs are declined (LU-3:
// lite-pick's PerfGate / PoolCost / torture gates already gate allocation): all three exit 2.
// The script is located by test/tools/lite-utils.mjs: <root>/node_modules/@zakkster/lite-utils only
// (no resolution, no walk-up), package name and EXACT version checked. Its bytes are pinned by
// sha256 in the tool tests, not here.
//
// Exit: the script's own 0 / 1 / 2 (each tool: 0 SAME / WITHIN / REPORTED, 1 DIFF / OVER, 2 NO-VERDICT).
// Exit 2 (stderr `lite-utils-run: <why>` + `VERDICT NO-VERDICT`): a bad argument, FILE not in the list,
// a lite-utils that is missing, unreadable, misnamed, not exactly 1.4.2 or lacks FILE, a spawn error,
// any other exit code, a child killed by a signal, an uncaught error in this wrapper, and a SIGINT /
// SIGTERM / SIGHUP to this wrapper. The script runs as its own process group (detached; stdin ignored,
// stdout / stderr inherited); on one of those signals the wrapper sends it to the whole group, SIGKILLs
// the group 3 s later if the script is still running, and exits 2 only once the group is gone (or after
// a further 2 s).
//
// MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript } from './lite-utils.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIRED = ['inlining-budget-diff.sh', 'bytecode-budget.sh', 'deopt-diff.sh', 'shape-diff.sh', 'code-size-diff.sh', 'import-audit.sh'];
const NOT_WIRED = {
    'ic-diff.sh': 'ic-diff.sh is not wired in lite-pick (LU-3: deferred to its own unit; it is lite-pick\'s check for the mixed tie-mode warning)',
    'allocation-diff.sh': 'allocation-diff.sh is declined in lite-pick (LU-3: lite-pick\'s PerfGate / PoolCost / torture gates already gate allocation)',
    'alloc-per-op.mjs': 'alloc-per-op.mjs is declined in lite-pick (LU-3: lite-pick\'s PerfGate / PoolCost / torture gates already gate allocation)',
};
const USAGE = 'usage: node test/tools/lite-utils-run.mjs FILE [ARGS...] | --path FILE  (FILE: ' + WIRED.join(', ') + ')';
const GRACE_MS = 3000;    // signal -> SIGKILL of the whole group
const REAP_MS = 2000;     // after the script is gone: wait at most this long for the rest of its group

let child = null;
let stopping = '';
let finished = false;

function say(msg) { process.stderr.write('lite-utils-run: ' + msg + '\n'); }
// true = the group still exists. Only ESRCH means it is gone: macOS answers EPERM while only zombies are left.
function killGroup(sig) {
    if (child === null || !(child.pid > 0)) return false;
    try { process.kill(-child.pid, sig); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
// Exit 2 at once (nothing is running, or the uncaught-error path).
function die(msg) {
    finished = true;
    say(msg);
    process.stderr.write('VERDICT NO-VERDICT\n');
    process.exit(2);
}
function lev(a, b) {
    const d = [];
    for (let i = 0; i <= a.length; i++) d.push([i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
    }
    return d[a.length][b.length];
}
function nearest(a, list) {
    let best = list[0];
    for (const o of list) if (lev(a, o) < lev(a, best)) best = o;
    return best;
}

process.on('uncaughtException', (e) => {
    killGroup('SIGKILL');
    die('uncaught error: ' + (e && e.message ? e.message : String(e)));
});

// ---- arguments ------------------------------------------------------------------------------
const argv = process.argv.slice(2);
let pathOnly = false;
if (argv.length === 0) die('no FILE given; ' + USAGE);
if (argv[0] === '--path') {
    if (argv.length !== 2) die('--path takes exactly one FILE; ' + USAGE);
    pathOnly = true;
    argv.shift();
} else if (argv[0].startsWith('-')) {
    die('unknown option ' + JSON.stringify(argv[0]) + ' (did you mean --path?); ' + USAGE);
}
const FILE = argv[0];
const ARGS = argv.slice(1);
if (Object.prototype.hasOwnProperty.call(NOT_WIRED, FILE)) die(NOT_WIRED[FILE]);
if (!WIRED.includes(FILE)) die('unknown FILE ' + JSON.stringify(FILE) + ' (did you mean ' + nearest(FILE, WIRED) + '?); ' + USAGE);

// ---- lookup ---------------------------------------------------------------------------------
const LU = liteUtilsScript(ROOT, FILE);
if (!LU.ok) die(LU.why);
if (pathOnly) {
    process.stdout.write(LU.path + '\n');
    process.exitCode = 0;
} else {
    run();
}

// ---- run ------------------------------------------------------------------------------------
function finish(status, signal, err) {
    if (finished) return;
    finished = true;
    let code;
    if (stopping !== '') {
        say(FILE + ' stopped: this wrapper got ' + stopping);
        code = 2;
    } else if (err) {
        say('cannot run ' + FILE + ': ' + err);
        code = 2;
    } else if (signal !== null) {
        say(FILE + ' was killed by ' + signal + ' (not a verdict)');
        code = 2;
    } else if (status === 0 || status === 1 || status === 2) {
        process.exitCode = status;
        return;
    } else {
        say(FILE + ' exited ' + status + ' (not a verdict)');
        code = 2;
    }
    process.stderr.write('VERDICT NO-VERDICT\n');
    process.exitCode = code;
}

// After a stop signal: the script is gone; SIGKILL what is left of its group until the group no longer
// exists (bounded), then exit 2. Every poll sends SIGKILL again: a process forked while the first one was
// being delivered can miss it, and probing with signal 0 would only watch that process live on.
function reap(status, signal) {
    const t0 = Date.now();
    const poll = () => {
        if (killGroup('SIGKILL') && Date.now() - t0 < REAP_MS) { setTimeout(poll, 20); return; }
        finish(status, signal, '');
    };
    poll();
}

function onStop(sig) {
    if (finished) return;
    if (stopping !== '') { killGroup('SIGKILL'); return; }   // a second signal: no grace
    stopping = sig;
    if (child === null) { finish(null, null, ''); return; }
    killGroup(sig);
    setTimeout(() => { killGroup('SIGKILL'); }, GRACE_MS).unref();
}

function run() {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => onStop(sig));
    let spawnErr = '';
    try {
        child = spawn('bash', [LU.path, ...ARGS], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    } catch (e) {
        child = null;
        finish(null, null, e && e.message ? e.message : String(e));
        return;
    }
    child.on('error', (e) => {
        spawnErr = e && e.message ? e.message : String(e);
        if (!(child.pid > 0)) finish(null, null, spawnErr);   // never started: no 'close' is guaranteed
    });
    child.on('close', (status, signal) => {
        if (stopping !== '') { reap(status, signal); return; }
        finish(status, signal, spawnErr);
    });
}
