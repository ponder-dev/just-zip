'use strict';

/*
 * The command-line contract (CONTRACT.md in the PonderDev tools workshop):
 * what every Just tool promises so a script, an assistant or the tool belt can
 * drive it without guessing.
 *
 *   node test/contract.test.cjs
 *
 * Fast: small folders, except one large enough to stop halfway with a signal.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-contract-')));
process.on('exit', () => {
  // A folder made unreadable on purpose has to be readable again to be removed.
  try { fs.chmodSync(path.join(dir, 'locked', 'shut'), 0o755); } catch (e) { /* not made */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 60000, ...opts });
  // Only under --json is every line JSON; elsewhere stdout is a path or text.
  const json = args.includes('--json');
  const lines = json ? (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, lines };
}

function folder(name) {
  const root = path.join(dir, name);
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'a'.repeat(5000));
  fs.writeFileSync(path.join(root, 'nested', 'b.txt'), 'b');
  return root;
}

const photos = folder('photos');

test('--help, --version and --describe answer first and do no work', () => {
  const placements = [
    (flag) => ['--no-such-option', 'missing.zip', flag],
    // After a verb too, which is where the belt puts things.
    (flag) => ['make', 'missing', '--bogus', flag],
    (flag) => ['extract', flag, '-o', '-'],
  ];
  for (const flag of ['--help', '-h', '--version', '-V', '--describe']) {
    for (const args of placements.map((p) => p(flag))) {
      const before = fs.readdirSync(dir).sort();
      // An open stdin pipe that never closes must not be waited on.
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] });
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
      assert.equal(r.stderr, '', `${args.join(' ')} said nothing on stderr`);
      assert.deepEqual(fs.readdirSync(dir).sort(), before, `${args.join(' ')} wrote nothing`);
    }
  }
});

test('--describe is the shared schema and matches --help', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  assert.equal(d.schema, 'ponderdev.cli-describe/1');
  assert.equal(d.name, 'justzip');
  assert.equal(d.command, 'justzip');
  assert.equal(d.product, 'Just Zip');
  assert.equal(d.version, require('../package.json').version);
  assert.equal(d.network, false);
  // The kit it is built with, the one kit.lock names.
  assert.equal(d.kit, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kit.lock'), 'utf8')).kit);
  assert.deepEqual(d.needs, [], 'nothing is vendored and nothing is fetched');
  assert.ok(d.accepts && d.emits && d.result && d.result.fields && d.guarantees.length);
  const help = run(['--help']).stdout;
  for (const o of d.options) for (const f of o.flags) assert.ok(help.includes(f), `--help lists ${f}`);
  assert.deepEqual(d.exitCodes.map((e) => e.code), [0, 1, 2, 3, 129, 130, 143]);
  // -q stays unused across the family's new tools; --quiet is the spelling.
  assert.ok(!d.options.some((o) => o.flags.includes('-q')));
  assert.ok(!/(^|\s)-q[,\s]/.test(help));
});

test('usage errors exit 2, as JSON under --json, with a done line', () => {
  const cases = [
    ['--bogus'], [], ['make'], ['make', 'missing'], ['extract', 'a.zip', 'b.zip'], ['list', 'missing.zip'],
    ['make', 'photos', '--level'], ['make', 'photos', '--level', 'huge'], ['make', 'photos', '-o', ''],
    ['photos'], ['make', 'photos', '-q'], ['make', 'photos', '-o', '-'], ['extract', 'x.zip', '-o', '-'],
  ];
  for (const args of cases) {
    const r = run([...args, '--json']);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.lines[0].type, 'error', args.join(' '));
    assert.equal(r.lines[0].ok, false);
    assert.equal(r.lines[0].code, 'usage');
    assert.ok(r.stderr.includes(r.lines[0].message.split('\n')[0]), 'the sentence is on stderr too');
    assert.equal(r.lines.at(-1).type, 'done');
    assert.equal(r.lines.at(-1).exit, 2);
  }
});

test('-o - is refused for both verbs that write, before anything is read', () => {
  for (const verb of ['make', 'extract']) {
    const r = run([verb, 'photos', '-o', '-']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /stdout/);
  }
});

test('a result line carries input, output and bytes, and the done line counts', () => {
  const r = run(['make', 'photos', '-o', 'shape.zip', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const [result, done] = r.lines;
  assert.equal(result.type, 'result');
  assert.equal(result.ok, true);
  assert.equal(result.input, photos);
  assert.equal(result.output, path.join(dir, 'shape.zip'));
  assert.equal(result.bytes, fs.statSync(path.join(dir, 'shape.zip')).size);
  assert.deepEqual(done, { type: 'done', ok: true, results: 1, skipped: 0, failed: 0, exit: 0 });
  assert.equal(r.stderr, '');
});

test('--dry-run writes nothing and names the output', () => {
  run(['make', 'photos', '-o', 'dry.zip', '--quiet']);
  const before = fs.readdirSync(dir).sort();
  const made = run(['make', 'photos', '--dry-run', '--json']);
  assert.equal(made.status, 0, made.stderr);
  assert.equal(made.lines[0].dryRun, true);
  assert.equal(made.lines[0].output, path.join(dir, 'photos.zip'));
  const unpacked = run(['extract', 'dry.zip', '--dry-run', '--json']);
  assert.equal(unpacked.status, 0, unpacked.stderr);
  assert.equal(unpacked.lines[0].dryRun, true);
  assert.equal(unpacked.lines[0].output, path.join(dir, 'dry'));
  assert.equal(unpacked.lines[0].files, 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
});

test('a clash counts up as "name 2", never over what is there', () => {
  const first = run(['make', 'photos', '--quiet']).stdout.trim();
  const second = run(['make', 'photos', '--quiet']).stdout.trim();
  assert.equal(first, path.join(dir, 'photos.zip'));
  assert.equal(second, path.join(dir, 'photos 2.zip'));
  const out = run(['extract', 'photos.zip', '--quiet']).stdout.trim();
  const again = run(['extract', 'photos.zip', '--quiet']).stdout.trim();
  // The folder that went in is still there under the plain name.
  assert.equal(out, path.join(dir, 'photos 2'));
  assert.equal(again, path.join(dir, 'photos 3'));
});

test('--progress puts JSON progress lines on stderr and leaves stdout alone', () => {
  const r = run(['check', 'shape.zip', '--json', '--progress']);
  assert.equal(r.status, 0, r.stderr);
  const progress = r.stderr.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(progress.length > 0);
  for (const p of progress) {
    assert.equal(p.type, 'progress');
    assert.equal(p.stage, 'check');
    assert.ok(p.percent >= 0 && p.percent <= 100);
  }
  assert.deepEqual(r.lines.map((l) => l.type), ['result', 'done']);
});

test('a damaged archive is an error line with the problems, and exit 1', () => {
  run(['make', 'photos', '-o', 'broken.zip', '--store', '--quiet']);
  const file = path.join(dir, 'broken.zip');
  const bytes = fs.readFileSync(file);
  bytes[bytes.indexOf(Buffer.from('aaaaaaaaaa'))] = 0x41;
  fs.writeFileSync(file, bytes);
  const r = run(['check', 'broken.zip', '--json']);
  assert.equal(r.status, 1);
  const [error, done] = r.lines;
  assert.equal(error.type, 'error');
  assert.equal(error.code, 'damaged');
  assert.equal(error.input, file);
  assert.equal(error.problems.length, 1);
  assert.deepEqual(done, { type: 'done', ok: false, results: 0, skipped: 0, failed: 1, exit: 1 });
  assert.match(r.stderr, /^damaged: /m, 'and the sentence goes to stderr for a person');
});

test('something that is not an archive says so with its own word', () => {
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'just text');
  const r = run(['list', 'notes.txt', '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.lines[0].code, 'not-an-archive');
  assert.equal(r.lines.at(-1).exit, 1);
});

test('an unreadable folder inside what was asked for is partly done, exit 3', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  const root = folder('locked');
  fs.mkdirSync(path.join(root, 'shut'));
  fs.writeFileSync(path.join(root, 'shut', 'c.txt'), 'c');
  fs.chmodSync(path.join(root, 'shut'), 0o000);
  const r = run(['make', 'locked', '--json']);
  fs.chmodSync(path.join(root, 'shut'), 0o755);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.lines[0].type, 'result');
  assert.ok(fs.existsSync(r.lines[0].output));
  const error = r.lines.find((l) => l.type === 'error');
  assert.equal(error.code, 'unreadable');
  assert.deepEqual(r.lines.at(-1), { type: 'done', ok: false, results: 1, skipped: 1, failed: 1, exit: 3 });
});

// A file that can be seen but not opened (no permission here; on Windows, one
// another program holds) is left out and named, like an unreadable folder. It
// used to fail the whole make with exit 1 (found preparing the walk, 11-24).
test('an unreadable file inside what was asked for is partly done, exit 3', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  const root = folder('lockedfile');
  fs.writeFileSync(path.join(root, 'shut.txt'), 'c');
  fs.chmodSync(path.join(root, 'shut.txt'), 0o000);
  const r = run(['make', 'lockedfile', '--json']);
  fs.chmodSync(path.join(root, 'shut.txt'), 0o644);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.lines[0].type, 'result');
  assert.ok(fs.existsSync(r.lines[0].output));
  const error = r.lines.find((l) => l.type === 'error');
  assert.equal(error.code, 'unreadable');
  assert.match(error.message, /shut\.txt/);
  assert.match(error.message, /permission/);
  assert.doesNotMatch(error.message, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the reason does not repeat the whole path');
  assert.deepEqual(r.lines.at(-1), { type: 'done', ok: false, results: 1, skipped: 1, failed: 1, exit: 3 });
});

test('the same folder makes the same bytes, and a new modification time does not', () => {
  const root = folder('same');
  run(['make', 'same', '-o', 'same-1.zip', '--quiet']);
  run(['make', 'same', '-o', 'same-2.zip', '--quiet']);
  const hash = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
  assert.equal(hash('same-1.zip'), hash('same-2.zip'));
  const later = new Date(Date.now() + 10000);
  fs.utimesSync(path.join(root, 'a.txt'), later, later);
  run(['make', 'same', '-o', 'same-3.zip', '--quiet']);
  assert.notEqual(hash('same-1.zip'), hash('same-3.zip'), 'modification times are part of what is archived');
});

/*
 * Stopped halfway, a run removes its part file and exits with the signal's
 * code. Random data at the slowest level, so the encode is still going when
 * the signal lands.
 */
for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`${signal} stops a make, leaves no part file, and exits ${code}`, { skip: process.platform === 'win32', timeout: 60000 }, async () => {
    const root = path.join(dir, `big-${code}`);
    fs.mkdirSync(root);
    for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(root, `noise-${i}.bin`), crypto.randomBytes(16 * 1024 * 1024));
    const out = path.join(dir, `big-${code}.zip`);

    const child = spawn(process.execPath, [CLI, 'make', root, '-o', out, '--smallest', '--json', '--progress'], { cwd: dir });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // The first progress line means the part file exists and is being written.
    await new Promise((resolve) => {
      child.stderr.on('data', function first() { child.stderr.off('data', first); resolve(); });
    });
    child.kill(signal);
    const status = await new Promise((resolve) => child.on('exit', (c) => resolve(c)));

    assert.equal(status, code);
    assert.equal(fs.existsSync(out), false, 'no archive');
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.part-')), [], 'no part file');
    const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines[0].code, 'cancelled');
    assert.ok(stderr.includes('Stopped. Nothing half made was left behind.'), stderr);
    assert.equal(lines.at(-1).exit, code);
    fs.rmSync(root, { recursive: true, force: true });
  });
}

test('a stop during an unpack keeps the finished files and says how many', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const root = path.join(dir, 'stopme');
  fs.mkdirSync(path.join(root, 'd'), { recursive: true });
  for (let i = 0; i < 4000; i++) fs.writeFileSync(path.join(root, 'd', `f${String(i).padStart(4, '0')}`), 'x');
  const zip = path.join(dir, 'stopme.zip');
  assert.equal(spawnSync(process.execPath, [CLI, 'make', root, '-o', zip, '--quiet']).status, 0);
  const dest = path.join(dir, 'stopped');

  const child = spawn(process.execPath, [CLI, 'extract', zip, '-o', dest, '--json'], { cwd: dir });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const ended = new Promise((resolve) => child.on('exit', (c) => resolve(c)));
  while (!fs.existsSync(path.join(dest, 'stopme', 'd', 'f0100'))) await new Promise((r) => setTimeout(r, 2));
  fs.writeFileSync(path.join(dest, 'theirs.txt'), 't');
  child.kill('SIGINT');

  assert.equal(await ended, 130);
  assert.equal(fs.readFileSync(path.join(dest, 'theirs.txt'), 'utf8'), 't');
  const kept = fs.readdirSync(path.join(dest, 'stopme', 'd'));
  assert.ok(kept.length >= 100 && kept.length < 4000, `${kept.length} kept`);
  assert.ok(kept.every((n) => fs.statSync(path.join(dest, 'stopme', 'd', n)).size === 1), 'no half file');
  assert.equal(JSON.parse(stdout.trim().split('\n').at(-1)).saved, kept.length);
  assert.ok(stderr.includes(`Stopped. ${kept.length} files were saved in ${dest}.`), stderr);
});

test('a stop before anything is written removes no folder somebody else made there', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const zip = path.join(dir, 'slow.zip');
  fs.writeFileSync(zip, 'never read');
  const dest = path.join(dir, 'slow');
  // The first read of a very large tar is the slow part: stood in for by an unpack that never gets going.
  const stall = path.join(dir, 'stall.cjs');
  fs.writeFileSync(stall, `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'engine.cjs'))}).extract = () => new Promise(() => { setInterval(() => {}, 1000); process.stdout.write('ready\\n'); });`);
  const child = spawn(process.execPath, ['-r', stall, CLI, 'extract', zip, '-o', dest], { cwd: dir });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const ended = new Promise((resolve) => child.on('exit', (c) => resolve(c)));
  await new Promise((resolve) => child.stdout.once('data', resolve));
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, 'mine.txt'), 'mine');
  child.kill('SIGINT');

  assert.equal(await ended, 130);
  assert.equal(fs.readFileSync(path.join(dest, 'mine.txt'), 'utf8'), 'mine');
  assert.match(stderr, /Stopped\. Nothing was written\./);
});
