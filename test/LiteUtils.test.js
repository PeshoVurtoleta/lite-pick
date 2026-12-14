/**
 * @zakkster/lite-pick -- the exact-pinned devDependency @zakkster/lite-utils 1.4.2 and its fail-closed tooling.
 *
 *     node --test test/LiteUtils.test.js
 *
 * Unit LU (.handoff/LU-BRIEF.md), ported from LiteArena's test/lite-utils.test.js (the suite pattern):
 *   LU-1 exact pin "1.4.2", dependencies stays empty (zero-deps law), installed copy exactly 1.4.2;
 *   LU-2 resolver test/tools/lite-utils.mjs (stub-tree rows; the previous suite pin 1.4.1 is refused);
 *   LU-3 wrapper test/tools/lite-utils-run.mjs (ic-diff.sh / allocation-diff.sh / alloc-per-op.mjs exit 2 with a
 *        named reason; signals, exit-code mapping, verbatim args);
 *   LU-4 the six npm scripts, and none for alloc-per-op;
 *   LU-5 deopt-diff.sh sha256 + line count pin, its teeth and its --self-test (the other five wired scripts are
 *        pinned in test/LiteUtilsTools.test.js); no vendored copy of a lite-utils script under test/ or benchmark/;
 *   LU-6 the node skip helpers liteUtilsNodeSkip / importAuditNodeSkip and their control.
 *
 * Skips are VISIBLE (LU-6), never a pass:
 *   - win32: every row that spawns bash or the wrapper (POSIX process groups);
 *   - node < 22 (lite-utils engines): every row that spawns a real lite-utils script AND every row that reads
 *     node_modules/@zakkster/lite-utils. The Node 18 CI job runs `npm test` with NO install (see the
 *     LognSeam.test.js header); it stays green by skipping these rows, never by passing them vacuously.
 * Stub-tree rows (resolver / wrapper on temp dirs) run on every POSIX node.
 * Tier: DETERMINISTIC (no V8 trace, no timing; every stub tree is a temp dir built here). Expected values are
 * the brief's literals and the wrapper contract, never this code's output; the sha256 / line count / CHECKS
 * literals were measured from the installed 1.4.2 copy (= LiteUtils d8907b0). Every path derives from this
 * file's own location, so a revert check runs a copy of the tree in a temp root.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, readdirSync, realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript, liteUtilsNodeSkip, importAuditNodeSkip } from './tools/lite-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = join(ROOT, 'test', 'tools');
const posix = process.platform === 'win32' ? 'bash / POSIX process groups: POSIX hosts only' : false;
const nodeSkip = liteUtilsNodeSkip();            // rows that read node_modules/@zakkster/lite-utils
const spawnSkip = posix || nodeSkip;             // rows that spawn a real lite-utils script
const WANT_NAME = '@zakkster/lite-utils';
const WANT_VERSION = '1.4.2';   // LU-1; the previous suite pin '1.4.1' must be refused
const DEOPT_SHA = 'fc66f071d1ce2ad5ba9a4e49d63b14392366fafdc60de9fecba6f908debf9772';
const DEOPT_LINES = 1864;
const DEOPT_CHECKS = 107;       // same bytes as 1.4.1 (LiteArena pin)

const temps = [];
function tmp(prefix) { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; }
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function cleanEnv() {
    const e = {};
    for (const k of Object.keys(process.env)) if (!k.startsWith('GIT_') && k !== 'NODE_OPTIONS') e[k] = process.env[k];
    return e;
}
function run(cmd, args, { cwd, timeout = 60000 } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
    });
}

// A stub root: <root>/node_modules/@zakkster/lite-utils/{package.json, scripts} + the real tools copies.
// pj: object (JSON-encoded), string (raw bytes) or null (no package at all). scripts: { name: bash body }.
const WIRED = ['inlining-budget-diff.sh', 'bytecode-budget.sh', 'deopt-diff.sh', 'shape-diff.sh', 'code-size-diff.sh',
    'import-audit.sh'];
// [file, the exact named reason after "(LU-3: "] -- the brief's LU-3 reasons
const NOT_WIRED = [
    ['alloc-per-op.mjs', 'lite-pick\'s PerfGate / PoolCost / torture gates already gate allocation)'],
    ['ic-diff.sh', 'deferred to its own unit; it is lite-pick\'s check for the mixed tie-mode warning)'],
    ['allocation-diff.sh', 'lite-pick\'s PerfGate / PoolCost / torture gates already gate allocation)'],
];
const ALL_SCRIPTS = [...WIRED, ...NOT_WIRED.map(([n]) => n)];
function stubRoot({ pj = { name: WANT_NAME, version: WANT_VERSION }, scripts = null } = {}) {
    const root = tmp('lu-stub-');
    mkdirSync(join(root, 'test', 'tools'), { recursive: true });
    for (const f of ['lite-utils.mjs', 'lite-utils-run.mjs']) {
        copyFileSync(join(TOOLS, f), join(root, 'test', 'tools', f));
    }
    if (pj !== null) {
        const dir = join(root, 'node_modules', '@zakkster', 'lite-utils');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), typeof pj === 'string' ? pj : JSON.stringify(pj));
        const s = scripts || Object.fromEntries(ALL_SCRIPTS.map((n) => [n, 'echo "stub ' + n + ' ran"\nexit 0\n']));
        for (const [n, body] of Object.entries(s)) writeFileSync(join(dir, n), '#!/usr/bin/env bash\n' + body);
    }
    return root;
}
function wrapper(root, args, opts) {
    return run(process.execPath, [join(root, 'test', 'tools', 'lite-utils-run.mjs'), ...args], opts);
}
// Every file under <root>/test and <root>/benchmark named like a lite-utils script (any depth; a directory named
// node_modules is skipped), as sorted root-relative paths.
function vendoredHits(root) {
    const names = new Set(ALL_SCRIPTS);
    const hits = [];
    const walk = (dir, rel) => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
            if (ent.isDirectory()) { if (ent.name !== 'node_modules') walk(join(dir, ent.name), rel + ent.name + '/'); continue; }
            if (names.has(ent.name)) hits.push(rel + ent.name);
        }
    };
    walk(join(root, 'test'), 'test/');
    walk(join(root, 'benchmark'), 'benchmark/');
    return hits.sort();
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

describe('package.json pin (LU-1, LU-4)', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    test('devDependency is the exact string 1.4.2', () => {
        assert.equal(pkg.devDependencies[WANT_NAME], '1.4.2');
    });
    test('no runtime dependencies (zero-deps law)', () => {
        assert.ok(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0);
    });
    for (const n of ['inline-budget-diff', 'bytecode-budget', 'deopt-diff', 'shape-diff', 'code-size-diff', 'import-audit']) {
        test(`script ${n} runs the wrapper`, () => {
            const file = n === 'inline-budget-diff' ? 'inlining-budget-diff.sh' : n + '.sh';
            assert.equal(pkg.scripts[n], 'node test/tools/lite-utils-run.mjs ' + file);
        });
    }
    test('installed copy names @zakkster/lite-utils at exactly 1.4.2', { skip: nodeSkip }, () => {
        const pj = join(ROOT, 'node_modules', '@zakkster', 'lite-utils', 'package.json');
        const m = JSON.parse(readFileSync(pj, 'utf8'));
        assert.equal(m.name, WANT_NAME);
        assert.equal(m.version, '1.4.2');
    });
    test('alloc-per-op has no npm script (LU-3)', () => {
        assert.equal(Object.keys(pkg.scripts).some((k) => /alloc-per-op/.test(k + ' ' + pkg.scripts[k])), false);
    });
    test('no vendored copy: no lite-utils script file anywhere under test/ or benchmark/', () => {
        assert.deepEqual(vendoredHits(ROOT), []);
    });
    test('control: the vendored-copy walk finds planted copies at any depth (node_modules dirs are skipped)', () => {
        const r = tmp('lu-vend-');
        for (const rel of ['test/a/deopt-diff.sh', 'benchmark/b/c/import-audit.sh', 'test/node_modules/x/ic-diff.sh']) {
            mkdirSync(dirname(join(r, rel)), { recursive: true });
            writeFileSync(join(r, rel), '');
        }
        assert.deepEqual(vendoredHits(r), ['benchmark/b/c/import-audit.sh', 'test/a/deopt-diff.sh']);
    });
});

describe('resolver liteUtilsScript (LU-2)', () => {
    test('control: a 1.4.2 stub resolves', () => {
        const root = stubRoot();
        const r = liteUtilsScript(root, 'deopt-diff.sh');
        assert.equal(r.ok, true);
        assert.equal(r.path, join(root, 'node_modules', '@zakkster', 'lite-utils', 'deopt-diff.sh'));
    });
    const bad = [
        ['no package', () => stubRoot({ pj: null }), 'deopt-diff.sh', /^lite-utils missing: /],
        ['version 1.0.1', () => stubRoot({ pj: { name: WANT_NAME, version: '1.0.1' } }),
            'deopt-diff.sh',
            /^lite-utils version 1\.0\.1 at .*, want exactly 1\.4\.2$/],
        ['the previous suite pin 1.4.1', () => stubRoot({ pj: { name: WANT_NAME, version: '1.4.1' } }),
            'deopt-diff.sh',
            /^lite-utils version 1\.4\.1 at .*, want exactly 1\.4\.2$/],
        ['a range-shaped version ^1.4.2', () => stubRoot({ pj: { name: WANT_NAME, version: '^1.4.2' } }),
            'deopt-diff.sh',
            /^lite-utils version \^1\.4\.2 at .*, want exactly 1\.4\.2$/],
        ['wrong name', () => stubRoot({ pj: { name: '@zakkster/lite-utilz', version: '1.4.2' } }),
            'deopt-diff.sh', /^lite-utils package.json names @zakkster\/lite-utilz, want @zakkster\/lite-utils$/],
        ['missing script', () => stubRoot(), 'nope.sh', /^lite-utils script missing: /],
        ['unreadable package.json', () => stubRoot({ pj: '{not json' }), 'deopt-diff.sh',
            /^lite-utils package.json unreadable: /],
        ['relative root', () => 'rel/dir', 'deopt-diff.sh', /^lite-utils missing: /],
        ['non-string file', () => stubRoot(), 5, /^lite-utils script missing: /],
        ['../ file name', () => stubRoot(), '../../../test/tools/lite-utils.mjs', /^lite-utils script missing: /],
    ];
    for (const [name, mk, file, re] of bad) {
        test(`refuses: ${name}`, () => {
            const r = liteUtilsScript(mk(), file);
            assert.equal(r.ok, false);
            assert.match(r.why, re);
        });
    }
    test('refuses a non-string root without throwing', () => {
        assert.equal(liteUtilsScript(undefined, 'deopt-diff.sh').ok, false);
    });
});

describe('wrapper lite-utils-run.mjs (LU-3)', { skip: posix }, () => {
    test('control: --path on a good stub prints the path, exit 0', async () => {
        const root = stubRoot();
        const r = await wrapper(root, ['--path', 'deopt-diff.sh']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout.trim(), join(root, 'node_modules', '@zakkster', 'lite-utils', 'deopt-diff.sh'));
    });
    for (const [f, reason] of NOT_WIRED) {
        test(`${f} is refused: exit 2, its named LU-3 reason, VERDICT NO-VERDICT`, async () => {
            const r = await wrapper(stubRoot(), [f]);
            assert.equal(r.status, 2, r.stderr);
            assert.match(r.stderr, new RegExp('^lite-utils-run: ' + esc(f) + ' .*\\(LU-3: ' + esc(reason) + '$', 'm'));
            assert.match(r.stderr, /VERDICT NO-VERDICT/);
            assert.doesNotMatch(r.stdout, /stub .* ran/);   // refused before the (present) stub script runs
        });
    }
    test('nope.sh is unknown: exit 2 with VERDICT NO-VERDICT', async () => {
        const r = await wrapper(stubRoot(), ['nope.sh']);
        assert.equal(r.status, 2);
        assert.match(r.stderr, /^lite-utils-run: unknown FILE "nope\.sh"/m);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
    });
    test('an unknown option is refused with a did-you-mean hint: exit 2', async () => {
        const r = await wrapper(stubRoot(), ['--pth', 'deopt-diff.sh']);
        assert.equal(r.status, 2);
        assert.match(r.stderr, /^lite-utils-run: unknown option "--pth" \(did you mean --path\?\)/m);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
    });
    for (const f of WIRED) {
        test(`${f} is wired (LU-3): the wrapper runs the stub script, exit 0`, async () => {
            const r = await wrapper(stubRoot(), [f]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(r.stdout, `stub ${f} ran\n`);
            assert.doesNotMatch(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    const lookups = [
        ['no package', { pj: null }, /lite-utils-run: lite-utils missing: /],
        ['version 1.0.1', { pj: { name: WANT_NAME, version: '1.0.1' } },
            /lite-utils-run: lite-utils version 1\.0\.1 at /],
        ['the previous suite pin 1.4.1', { pj: { name: WANT_NAME, version: '1.4.1' } },
            /lite-utils-run: lite-utils version 1\.4\.1 at .*, want exactly 1\.4\.2$/m],
        ['wrong name', { pj: { name: '@zakkster/lite-utilz', version: '1.4.2' } },
            /lite-utils-run: lite-utils package.json names /],
        ['missing script', { scripts: { 'bytecode-budget.sh': 'exit 0\n' } },
            /lite-utils-run: lite-utils script missing: /],
        ['unreadable package.json', { pj: '{x' }, /lite-utils-run: lite-utils package.json unreadable: /],
    ];
    for (const [name, o, re] of lookups) {
        test(`lookup failure (${name}): exit 2, why + VERDICT NO-VERDICT`, async () => {
            const r = await wrapper(stubRoot(o), ['deopt-diff.sh']);
            assert.equal(r.status, 2, r.stderr);
            assert.match(r.stderr, re);
            assert.match(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    for (const [code, want] of [[0, 0], [1, 1], [2, 2], [7, 2], [255, 2]]) {
        test(`script exit ${code} -> wrapper exit ${want}`, async () => {
            const root = stubRoot({ scripts: { 'deopt-diff.sh': `exit ${code}\n` } });
            const r = await wrapper(root, ['deopt-diff.sh']);
            assert.equal(r.status, want, r.stderr);
            if (want === 2 && code !== 2) assert.match(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    test('script killed by SIGTERM -> exit 2', async () => {
        const root = stubRoot({ scripts: { 'deopt-diff.sh': 'kill -TERM $$\nsleep 5\n' } });
        const r = await wrapper(root, ['deopt-diff.sh']);
        assert.equal(r.status, 2, r.stderr);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
    });
    test('args are forwarded verbatim (space, empty, quote)', async () => {
        const root = stubRoot({ scripts: { 'bytecode-budget.sh': 'for a in "$@"; do printf "[%s]\\n" "$a"; done\n' } });
        const r = await wrapper(root, ['bytecode-budget.sh', 'a b', '', 'say "hi"', "it's"]);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout, '[a b]\n[]\n[say "hi"]\n[it\'s]\n');
    });
    // SIGTERM the wrapper once its script runs: exit 2, and no process of the script's group is left. nodeArgs go
    // before the wrapper path. Returns the wrapper's stderr. The pid (in a subshell $$ is still the script's = the
    // group id) is printed AFTER the trap is set, so a process that ignores SIGTERM is in the group at the signal.
    async function stopRow(nodeArgs) {
        const root = stubRoot({ scripts: { 'deopt-diff.sh': '( trap "" TERM; echo $$; sleep 60 ) &\nwait\n' } });
        const child = spawn(process.execPath, [...nodeArgs, join(root, 'test', 'tools', 'lite-utils-run.mjs'), 'deopt-diff.sh'],
            { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '', pgid = 0;
        child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
        try {
            const started = Date.now();
            while (!/\n/.test(out) && Date.now() - started < 15000) await new Promise((r) => setTimeout(r, 20));
            pgid = Number(out.trim());
            assert.ok(pgid > 1, 'fake script did not print its pid: ' + JSON.stringify(out));
            const closed = new Promise((res) => child.on('exit', (s, sig) => res({ s, sig })));
            child.kill('SIGTERM');
            const c = await closed;
            assert.equal(c.s, 2, err);
            assert.match(err, /lite-utils-run: deopt-diff\.sh stopped: this wrapper got SIGTERM/);
            assert.throws(() => process.kill(-pgid, 0), (e) => e.code === 'ESRCH');
            return err;
        } finally {
            clearTimeout(timer);
            child.kill('SIGKILL');
            if (pgid > 1) { try { process.kill(-pgid, 'SIGKILL'); } catch { /* gone */ } }
        }
    }
    test('SIGTERM to the wrapper: exit 2 and the child process group is gone', async () => { await stopRow([]); });
    // A process forked while the group SIGKILL is being delivered can miss it (CI run 49199320812, node 24 / macOS).
    // Made certain here: a preload drops the wrapper's FIRST group SIGKILL and throws EPERM for it (macOS answers EPERM for
    // a group of zombies only; it does not mean the group is gone), so only a repeated one empties the group
    // (the runner's 3 s grace-timer SIGKILL comes too late: it waits at most 2 s for the group).
    test('SIGTERM to the wrapper, first group SIGKILL missed: it is sent again and the group is gone', async () => {
        const pre = join(tmp('lu-pre-'), 'drop-first-kill.cjs');
        writeFileSync(pre, `const kill = process.kill.bind(process);
let dropped = false;
process.kill = (pid, sig) => {
    if (!dropped && pid < 0 && sig === 'SIGKILL') {
        dropped = true;
        process.stderr.write('DROPPED\\n');
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    }
    return kill(pid, sig);
};
`);
        assert.match(await stopRow(['--require', pre]), /^DROPPED$/m);
    });
});

describe('deopt-diff.sh (LU-5)', { skip: nodeSkip }, () => {
    const sha = (b) => createHash('sha256').update(b).digest('hex');
    const lines = (b) => b.toString('latin1').split('\n').length - 1;
    test('pinned sha256 and line count', () => {
        const r = liteUtilsScript(ROOT, 'deopt-diff.sh'); assert.equal(r.ok, true, r.why);
        const b = readFileSync(r.path);
        assert.equal(sha(b), DEOPT_SHA);
        assert.equal(lines(b), DEOPT_LINES);
    });
    test('pin teeth: a flipped byte and an appended newline both break the pin', () => {
        const r = liteUtilsScript(ROOT, 'deopt-diff.sh'); assert.equal(r.ok, true, r.why);
        const b = Buffer.from(readFileSync(r.path));
        assert.equal(sha(b), DEOPT_SHA, 'control: the unmodified bytes match');
        const flipped = Buffer.from(b); flipped[100] ^= 1;
        assert.notEqual(sha(flipped), DEOPT_SHA);
        assert.notEqual(sha(Buffer.concat([b, Buffer.from('\n')])), DEOPT_SHA);
    });
    test(`--self-test: exit 0, ${DEOPT_CHECKS} ok, zero FAIL`, { skip: spawnSkip }, async () => {
        const lu = liteUtilsScript(ROOT, 'deopt-diff.sh'); assert.equal(lu.ok, true, lu.why);
        const cwd = tmp('lu-deopt-');
        const r = await run('bash', [lu.path, '--self-test'], { cwd, timeout: 170000 });
        assert.equal(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
        const out = r.stdout.split('\n').filter((l) => l !== '');
        assert.equal(out[out.length - 1], `self-test: ${DEOPT_CHECKS} check(s) ok`);
        assert.equal((r.stdout.match(/^ok /gm) || []).length, DEOPT_CHECKS);
        assert.equal((r.stdout.match(/^FAIL/gm) || []).length, 0);
    });
});

describe('node skip helpers (LU-6)', () => {
    for (const v of ['v18.20.0', 'v20.11.1']) {
        test(`liteUtilsNodeSkip('${v}') is a skip string naming ${v}`, () => {
            const r = liteUtilsNodeSkip(v);
            assert.equal(typeof r, 'string');
            assert.equal(r, `lite-utils 1.4.2 needs node >= 22 (engines), running ${v}`);
        });
    }
    for (const v of ['v22.0.0', 'v26.8.2']) {
        test(`liteUtilsNodeSkip('${v}') === false (runs)`, () => {
            assert.equal(liteUtilsNodeSkip(v), false);
        });
    }
    for (const v of ['v22.12.0', 'v25.0.0']) {
        test(`importAuditNodeSkip('${v}') is a skip string naming ${v}`, () => {
            const r = importAuditNodeSkip(v);
            assert.equal(typeof r, 'string');
            assert.equal(r, `import-audit runs on node 24 / 26 / 27 only, running ${v}`);
        });
    }
    for (const v of ['v24.0.0', 'v26.8.2', 'v27.0.0']) {
        test(`importAuditNodeSkip('${v}') === false (runs)`, () => {
            assert.equal(importAuditNodeSkip(v), false);
        });
    }
    test('fail closed: a malformed version is a skip string for both, never false', () => {
        for (const v of ['garbage', '', '26.8.2', 'v26', 'v26.8', 'vX.1.2', ' v26.8.2']) {
            const a = liteUtilsNodeSkip(v);
            const b = importAuditNodeSkip(v);
            assert.equal(typeof a, 'string', 'liteUtilsNodeSkip(' + JSON.stringify(v) + ')');
            assert.match(a, /^lite-utils 1\.4\.2 needs node >= 22 \(engines\), running /);
            assert.equal(typeof b, 'string', 'importAuditNodeSkip(' + JSON.stringify(v) + ')');
            assert.match(b, /^import-audit runs on node 24 \/ 26 \/ 27 only, running /);
        }
    });
    test('pure: same input, same output; the default argument is process.version', () => {
        assert.equal(liteUtilsNodeSkip(), liteUtilsNodeSkip(process.version));
        assert.equal(importAuditNodeSkip(), importAuditNodeSkip(process.version));
    });
    test(`control: on the running node (${process.version}) a supported major is never skipped`, () => {
        // the real lite-utils rows must not be silently skipped on a supported host. The expectation comes from
        // this row's own parse, not from the helper.
        const m = /^v(\d+)\./.exec(process.version);
        assert.ok(m, 'unparsable process.version ' + process.version);
        const major = Number(m[1]);
        if (major >= 22) assert.equal(liteUtilsNodeSkip(), false, 'liteUtilsNodeSkip() fired on ' + process.version);
        else assert.equal(typeof liteUtilsNodeSkip(), 'string', 'liteUtilsNodeSkip() ran on ' + process.version);
        if (major === 24 || major === 26 || major === 27) {
            assert.equal(importAuditNodeSkip(), false, 'importAuditNodeSkip() fired on ' + process.version);
        } else {
            assert.equal(typeof importAuditNodeSkip(), 'string', 'importAuditNodeSkip() ran on ' + process.version);
        }
    });
});
