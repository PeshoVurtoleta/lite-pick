/**
 * @zakkster/lite-pick -- pins and self-tests of five wired lite-utils 1.4.2 scripts, and import-audit live on the
 * two main files.
 *
 *     node --test test/LiteUtilsTools.test.js
 *
 * Unit LU (.handoff/LU-BRIEF.md) LU-5, ported from LiteArena's test/lite-utils-new-tools.test.js,
 * test/inlining-budget-diff.test.js and test/bytecode-budget.test.js (the suite pattern):
 *   - inlining-budget-diff.sh, bytecode-budget.sh, shape-diff.sh, code-size-diff.sh, import-audit.sh: one sha256 +
 *     line count + self-test CHECKS literal each, every pin with teeth (a flipped byte and an appended newline both
 *     miss it). deopt-diff.sh is pinned in test/LiteUtils.test.js (one pin site per script).
 *   - bytecode-budget.sh real runs on a tiny driver (they test the tool, not Pick.js; Pick.js bytecode gating is
 *     unit BC, not this unit).
 *   - import-audit.sh live on Pick.js AND Pool.js (package.json `sideEffects: false` is the claim it backs):
 *     exit 0 VERDICT CLEAN. MUST-FAIL controls: a side-effect fixture and a one-appended-global mutant of each main
 *     file (a temp copy; Pool.js imports ./Pick.js, so both files are copied) -> exit 1 VERDICT DIRTY.
 *
 * Skips are VISIBLE (LU-6), never a pass:
 *   - win32: every row that spawns bash;
 *   - node < 22 (lite-utils engines): every row that reads node_modules/@zakkster/lite-utils (the pins) and every
 *     row that spawns a real lite-utils script. The Node 18 CI job runs `npm test` with NO install (see the
 *     LognSeam.test.js header); it stays green by skipping these rows, never by passing them vacuously;
 *   - import-audit: importAuditNodeSkip (node 24 / 26 / 27 only).
 * Tier: DETERMINISTIC (no timing; every tree is a temp dir built here). The sha256 / line count / CHECKS literals
 * were MEASURED from the installed 1.4.2 copy (= LiteUtils d8907b0) and typed in; never computed from the file
 * they check. A failed lookup turns a row red with its why, never a skip. Every path derives from this file's own
 * location, so a revert check runs a copy of the tree in a temp root.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript, liteUtilsNodeSkip, importAuditNodeSkip } from './tools/lite-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform === 'win32' ? 'bash / POSIX: POSIX hosts only' : false;
const nodeSkip = liteUtilsNodeSkip();
const spawnSkip = posix || nodeSkip;
const auditSkip = spawnSkip || importAuditNodeSkip();

// name -> [sha256, line count (count of \n), self-test check count, FAIL pattern that must not appear].
// Measured for 1.4.2 (LiteUtils d8907b0). Bump with the exact devDependency only.
const TOOLS = {
    // same bytes as 1.4.1 (LiteArena pin)
    'inlining-budget-diff.sh': ['085e4f6b589f52f9b574083695207a1931989554cd2f2c98310f1a31b004957a', 1887, 113, /^FAIL/m],
    // same bytes as 1.4.1 (LiteArena pin; cmp-identical to 1.0.0's)
    'bytecode-budget.sh': ['deeee04c9bfc46c7a0ec366c4e4ec4e64bbfd2a4baabf34191f58c10c4588288', 1580, 69, /^FAIL/m],
    // same bytes as 1.4.1 (LiteArena pin)
    'shape-diff.sh': ['31d6ac8748e20b4b452535f456b4ae29194908522f58d8e0a39f441ea2628999', 4288, 314, /FAIL/],
    // same bytes as 1.4.1 (LiteArena pin)
    'code-size-diff.sh': ['8539ac0fdf3de2e884a49bfd2015366106d5ab9d37f575fd9fdcd86e504cd5a8', 1982, 104, /FAIL/],
    // 1.4.2 changed it (C-NAMEKILL, +11 lines in run_one_audit; LiteUtils CHANGELOG [1.4.2]); CHECKS measured on
    // the installed 1.4.2 copy, node v26.8.2, 2026-12-06 (unchanged from 1.4.1's 81: the self-test is untouched)
    'import-audit.sh': ['a22f07ce9cc17e2f88a54bc6fb413884031679bdac1eaa3fbd796e20a6788f4b', 1906, 81, /FAIL/],
};

const temps = [];
function tmp(prefix) { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; }
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

// the scripts' spawn env: no GIT_* (refused in ref / file modes) and no NODE_OPTIONS
function cleanEnv() {
    const e = {};
    for (const k of Object.keys(process.env)) if (!k.startsWith('GIT_') && k !== 'NODE_OPTIONS') e[k] = process.env[k];
    return e;
}
function run(cmd, args, { cwd, timeout = 300000 } = {}) {   // hang guard only, not a budget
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
function script(name) {
    const r = liteUtilsScript(ROOT, name);
    assert.equal(r.ok, true, 'lite-utils lookup failed: ' + r.why);
    return r.path;
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const nl = (b) => b.toString('latin1').split('\n').length - 1;
const lastLine = (s) => { const o = s.split('\n').filter((l) => l !== ''); return o[o.length - 1]; };
const hasLine = (s, line) => s.split('\n').includes(line);
const tail = (r) => r.stdout.slice(-600) + r.stderr.slice(-600);

// ---- pins + teeth + --self-test --------------------------------------------------------------
describe('pins and self-tests (LU-5)', { concurrency: true }, () => {
    for (const [name, [SHA, LINES, CHECKS, FAIL_RE]] of Object.entries(TOOLS)) {
        describe(name, () => {
            test('pinned sha256 and line count', { skip: nodeSkip }, () => {
                const b = readFileSync(script(name));
                assert.equal(sha(b), SHA, 'bump the pin with the exact devDependency');
                assert.equal(nl(b), LINES);
            });
            test('pin teeth: a flipped byte and an appended newline both miss the pin', { skip: nodeSkip }, () => {
                const b = Buffer.from(readFileSync(script(name)));
                assert.equal(sha(b), SHA, 'control: the unmodified bytes match');
                const flipped = Buffer.from(b); flipped[b.length >> 1] ^= 1;
                assert.notEqual(sha(flipped), SHA);
                assert.notEqual(sha(Buffer.concat([b, Buffer.from('\n')])), SHA);
            });
            test(`--self-test: exit 0, ${CHECKS} ok, no FAIL`, { skip: spawnSkip }, async () => {
                const r = await run('bash', [script(name), '--self-test'], { cwd: tmp('lu-st-') });
                assert.equal(r.status, 0, tail(r));
                assert.equal(lastLine(r.stdout), `self-test: ${CHECKS} check(s) ok`);
                assert.equal((r.stdout.match(/^ok /gm) || []).length, CHECKS);
                assert.doesNotMatch(r.stdout, FAIL_RE);
            });
        });
    }
});

// ---- bytecode-budget.sh real runs of this node on a tiny driver (tool behaviour, no Pick.js) ---
// bbAdd: one function; bbTwin: two distinct functions of one name (both gated); bbLazy: defined, never called.
const PIN_NODE = 'v26.8.2';
const pinSkip = spawnSkip || (process.version !== PIN_NODE ? `lengths pinned for node ${PIN_NODE} only, this is ${process.version}` : false);
const DRIVER_SRC = [
    'function bbAdd(a, b) { return a + b; }',
    'const bbTwinA = (function () { function bbTwin(x) { return x + 1; } return bbTwin; })();',
    'const bbTwinB = (function () { function bbTwin(x) { let y = x; y = y * 2; y = y + 3; return y - x; } return bbTwin; })();',
    'function bbLazy(x) { return x + 42; }',
    'let acc = 0;',
    'for (let r = 0; r < 3; r++) acc += bbAdd(r, 1) + bbTwinA(r) + bbTwinB(r);',
    'if (acc === -1) console.log(bbLazy(acc));',
    '',
].join('\n');

function driver(src) {
    const dir = tmp('bb-real-');
    const drv = join(dir, 'driver.mjs');
    writeFileSync(drv, src);
    return drv;
}
function lens(out, fn) {
    const m = out.match(new RegExp('^  ' + fn + ': (\\d+) match\\(es\\): ([0-9,]+)$', 'm'));
    assert.ok(m, `no match line for ${fn}\n${out}`);
    return { n: Number(m[1]), lens: m[2].split(',').map(Number) };
}
function bbReport(drv, fns = 'bbAdd,bbTwin') {
    return run('bash', [script('bytecode-budget.sh'), '--node', process.execPath, '--fn', fns, drv]);
}
function bbGate(drv, max, ver = process.version) {
    return run('bash', [script('bytecode-budget.sh'), '--node', process.execPath, '--max', max, '--node-version', ver, drv]);
}

describe('bytecode-budget.sh real runs (tiny driver)', { concurrency: true }, () => {
    test('report: bbAdd 1 match, bbTwin 2 distinct matches, both REPORTED (exit 0)', { skip: spawnSkip }, async () => {
        const r = await bbReport(driver(DRIVER_SRC));
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout, /^VERDICT REPORTED$/m);
        assert.match(r.stdout, /^  bbAdd: REPORTED -- 1 match\(es\), not gated$/m);
        assert.match(r.stdout, /^  bbTwin: REPORTED -- 2 match\(es\), not gated$/m);
        const a = lens(r.stdout, 'bbAdd'), t = lens(r.stdout, 'bbTwin');
        assert.equal(a.n, 1); assert.equal(a.lens.length, 1);
        assert.equal(t.n, 2); assert.equal(t.lens.length, 2);
        assert.ok(t.lens[0] < t.lens[1], `bbTwin lengths in compile order, the short body first: ${t.lens}`);
        assert.ok(a.lens[0] > 0);
    });

    test(`report on node ${PIN_NODE}: exact lengths bbAdd 6, bbTwin 6,19 (LiteUtils fixture census)`, { skip: pinSkip }, async () => {
        const r = await bbReport(driver(DRIVER_SRC));
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.deepEqual(lens(r.stdout, 'bbAdd').lens, [6]);
        assert.deepEqual(lens(r.stdout, 'bbTwin').lens, [6, 19]);
    });

    test('gate: max = the measured length is WITHIN (exit 0), max - 1 is OVER (exit 1)', { skip: spawnSkip }, async () => {
        const drv = driver(DRIVER_SRC);
        const r0 = await bbReport(drv);
        assert.equal(r0.status, 0, r0.stdout + r0.stderr);
        const L = lens(r0.stdout, 'bbAdd').lens[0], T = Math.max(...lens(r0.stdout, 'bbTwin').lens);
        const w = await bbGate(drv, `bbAdd=${L},bbTwin=${T}`);
        assert.equal(w.status, 0, w.stdout + w.stderr);
        assert.match(w.stdout, /^VERDICT WITHIN$/m);
        assert.ok(w.stdout.includes(`  bbAdd: WITHIN -- every length <= max ${L}\n`), w.stdout);
        assert.ok(w.stdout.includes(`  bbTwin: WITHIN -- every length <= max ${T}\n`), w.stdout);
        const o = await bbGate(drv, `bbAdd=${L},bbTwin=${T - 1}`);
        assert.equal(o.status, 1, o.stdout + o.stderr);
        assert.match(o.stdout, /^VERDICT OVER$/m);
        assert.ok(o.stdout.includes(`  bbTwin: OVER -- length(s) ${T} > max ${T - 1}\n`), o.stdout);
    });

    test('gate: a node-version mismatch and a never-compiled fn are NO-VERDICT (exit 2)', { skip: spawnSkip }, async () => {
        const drv = driver(DRIVER_SRC);
        const v = await bbGate(drv, 'bbAdd=999', 'v0.0.0');
        assert.equal(v.status, 2, v.stdout + v.stderr);
        // <bin> is the script's own absolute resolution of --node, so only its shape is pinned
        assert.ok(v.stdout.split('\n').some((l) => /^  bbAdd: NO-VERDICT -- node version mismatch: \/\S+ --version is /.test(l)
            && l.endsWith(` --version is ${process.version}, the maxima are for v0.0.0`)), v.stdout);
        assert.doesNotMatch(v.stdout, /match\(es\)/);   // refused before any probe
        const z = await bbGate(drv, 'bbLazy=999');
        assert.equal(z.status, 2, z.stdout + z.stderr);
        assert.match(z.stdout, /^  bbLazy: NO-VERDICT -- no function named 'bbLazy' in run 1 /m);
    });
});

// ---- import-audit.sh live on the main files (LU-5) ------------------------------------------
const MAINS = [['Pick.js', '__litePickIaMutant'], ['Pool.js', '__litePickPoolIaMutant']];

describe('import-audit.sh live on Pick.js and Pool.js (LU-5)', { skip: auditSkip }, () => {
    test('package.json declares sideEffects: false (the claim this gate backs)', () => {
        const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
        assert.equal(pkg.sideEffects, false);
    });
    for (const [file] of MAINS) {
        test(`${file}: exit 0, VERDICT CLEAN, the CLEAN record line`, async () => {
            const r = await run('bash', [script('import-audit.sh'), join(ROOT, file)], { cwd: tmp('lu-ia-') });
            assert.equal(r.status, 0, tail(r));
            assert.equal(lastLine(r.stdout), 'VERDICT CLEAN');
            assert.ok(hasLine(r.stdout, '  CLEAN -- no G / H / E / L / M / P record (every run equal to run 1)'), r.stdout);
        });
    }
});

describe('import-audit.sh MUST-FAIL controls (LU-5)', { skip: auditSkip }, () => {
    test('side-effect fixture: exit 1, VERDICT DIRTY, G record naming the key', async () => {
        const fx = join(ROOT, 'test', 'fixtures', 'import-audit', 'side-effect.mjs');
        const r = await run('bash', [script('import-audit.sh'), fx], { cwd: tmp('lu-ia-') });
        assert.equal(r.status, 1, tail(r));
        assert.equal(lastLine(r.stdout), 'VERDICT DIRTY');
        assert.ok(hasLine(r.stdout, '  G added __litePickIaFixture x1'), r.stdout);
    });
    for (const [file, key] of MAINS) {
        test(`${file} mutant (one appended global): exit 1, VERDICT DIRTY, G record`, async () => {
            const dir = tmp('lu-ia-mut-');
            for (const [f] of MAINS) copyFileSync(join(ROOT, f), join(dir, f));   // Pool.js imports ./Pick.js
            const copy = join(dir, file);
            writeFileSync(copy, readFileSync(copy, 'utf8') + '\nglobalThis.' + key + ' = 1;\n');
            const r = await run('bash', [script('import-audit.sh'), copy], { cwd: dir });
            assert.equal(r.status, 1, tail(r));
            assert.equal(lastLine(r.stdout), 'VERDICT DIRTY');
            assert.ok(hasLine(r.stdout, '  G added ' + key + ' x1'), r.stdout);
        });
    }
});
