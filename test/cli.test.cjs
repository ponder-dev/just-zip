'use strict';

/*
 * The command line, run as a command line.
 *
 *   node test/cli.test.cjs
 *
 * Spawned rather than required, because half of what a command line has to get
 * right is what goes to stdout, what goes to stderr, and what it exits with.
 * A test that calls main() directly proves none of those.
 *
 * The rule this file exists to hold: with --json, stdout is JSON lines and
 * nothing else, ending in a "done" line. Everything conversational goes to stderr, so piping the
 * output into a parser cannot pick up a progress line by accident.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');

const roots = [];
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-cli-'));
  roots.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

function run(cwd, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** The JSON lines on stdout, every one of which must parse. */
function lines(out) {
  return out.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function sample(dir) {
  const root = path.join(dir, 'photos');
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a file with spaces.txt'), 'x'.repeat(2000));
  fs.writeFileSync(path.join(root, 'sunset \u{1f307}.txt'), 'emoji');
  fs.writeFileSync(path.join(root, 'nested', 'deep.txt'), 'deep');
  fs.writeFileSync(path.join(root, '.DS_Store'), 'junk');
  return root;
}

/* ------------------------------------------------------------------ help */

test('--help says what the tool is for and exits 0', () => {
  const { code, out } = run(workspace(), ['--help']);
  assert.equal(code, 0);
  assert.match(out, /^Just Zip \d+\.\d+\.\d+/);
  for (const verb of ['make', 'extract', 'list', 'check']) {
    assert.ok(out.includes(`justzip ${verb}`), `${verb} is not in the help`);
  }
  assert.match(out, /--json/);
  assert.match(out, /no network\s+connection of any kind/);
});

test('the help carries no em dash, because nothing here does', () => {
  const { out } = run(workspace(), ['--help']);
  assert.equal(out.includes('\u2014'), false);
});

test('--version prints a version and nothing else', () => {
  const { code, out } = run(workspace(), ['--version']);
  assert.equal(code, 0);
  assert.match(out.trim(), /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
});

test('no arguments prints the help and exits 2', () => {
  const { code, out, err } = run(workspace(), []);
  assert.equal(code, 2);
  assert.equal(out, '', 'usage goes to stderr, because it is not a result');
  assert.match(err, /justzip make/);
});

test('an unknown option is named rather than ignored', () => {
  const { code, err } = run(workspace(), ['make', '--jpeg']);
  assert.equal(code, 2);
  assert.match(err, /--jpeg/);
});

test('a bare path is not guessed at, but the guess is offered', () => {
  const dir = workspace();
  sample(dir);
  const { code, err } = run(dir, ['photos']);
  assert.equal(code, 2);
  assert.match(err, /justzip make photos/);

  run(dir, ['make', 'photos']);
  const guessed = run(dir, ['photos.zip']);
  assert.equal(guessed.code, 2);
  assert.match(guessed.err, /justzip extract photos\.zip/);
});

/* ------------------------------------------------------------------ make */

test('make writes an archive and puts its path on stdout', () => {
  const dir = workspace();
  sample(dir);
  const { code, out, err } = run(dir, ['make', 'photos']);
  assert.equal(code, 0);
  assert.equal(out.trim(), path.join(fs.realpathSync(dir), 'photos.zip'));
  assert.equal(fs.existsSync(path.join(dir, 'photos.zip')), true);
  assert.match(err, /junk/, 'the .DS_Store that was left out is named');
});

test('a second make picks the next free name rather than the taken one', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '--quiet']);
  const before = fs.readFileSync(path.join(dir, 'photos.zip'));
  const { code, out } = run(dir, ['make', 'photos', '--quiet']);
  assert.equal(code, 0);
  assert.ok(out.trim().endsWith('photos 2.zip'), `it wrote ${out.trim()}`);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'photos.zip')), before,
    'the archive that was there is the archive that is there');
});

test('make refuses a name given with -o that is already taken', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '-o', 'sent.zip', '--quiet']);
  const before = fs.readFileSync(path.join(dir, 'sent.zip'));
  const { code, err } = run(dir, ['make', 'photos', '-o', 'sent.zip']);
  assert.equal(code, 2, 'a taken name is a usage error: nothing was started');
  assert.match(err, /already there/);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'sent.zip')), before);
});

test('a Windows device name given with -o is refused on every platform', () => {
  const dir = workspace();
  sample(dir);
  for (const name of ['con', 'nul', 'con.zip', 'NUL.zip', 'lpt1.zip', path.join('out', 'aux.zip')]) {
    const { code, out, err } = run(dir, ['make', 'photos', '-o', name]);
    assert.equal(code, 2, `make -o ${name}`);
    assert.match(err, /a name Windows keeps for a device/);
    assert.equal(out, '', 'no path is printed for an archive that was not written');
  }
  run(dir, ['make', 'photos', '-o', 'sent.zip', '--quiet']);
  const { code, err } = run(dir, ['extract', 'sent.zip', '-o', 'con']);
  assert.equal(code, 2);
  assert.match(err, /^con is a name Windows keeps for a device, so nothing would be saved/);
  assert.ok(!fs.existsSync(path.join(dir, 'con')) && !fs.existsSync(path.join(dir, 'out')), 'nothing was made');
  const json = run(dir, ['make', 'photos', '-o', 'nul.zip', '--json']);
  assert.equal(json.code, 2);
  const [error, done] = lines(json.out);
  assert.equal(error.type, 'error');
  assert.equal(error.ok, false);
  assert.equal(done.type, 'done');
  assert.equal(done.exit, 2);
});

test('make --json puts JSON lines on stdout and nothing else', () => {
  const dir = workspace();
  sample(dir);
  const { code, out, err } = run(dir, ['make', 'photos', '--json']);
  assert.equal(code, 0);
  const [parsed, done] = lines(out);
  assert.equal(parsed.type, 'result');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.action, 'make');
  assert.equal(parsed.output, path.join(fs.realpathSync(dir), 'photos.zip'));
  assert.equal(parsed.bytes, fs.statSync(path.join(dir, 'photos.zip')).size);
  assert.deepEqual(done, { type: 'done', ok: true, results: 1, skipped: parsed.skipped.length, failed: 0, exit: 0 });
  assert.ok(done.skipped > 0, 'the done line counts what the result names');
  assert.equal(parsed.entries, 5);
  assert.ok(parsed.skipped.some((s) => s.reason === 'junk'));
  assert.equal(err, '', 'with --json, stderr is empty so a pipe cannot pick anything up');
});

test('make --keep-junk keeps it, and says nothing was left out', () => {
  const dir = workspace();
  sample(dir);
  const { out } = run(dir, ['make', 'photos', '--keep-junk', '--json']);
  const parsed = lines(out)[0];
  assert.equal(parsed.skipped.length, 0);
  assert.equal(parsed.entries, 6);
});

test('make --store stores, and the archive is bigger than the compressed one', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '-o', 'small.zip', '--smallest', '--quiet']);
  run(dir, ['make', 'photos', '-o', 'flat.zip', '--store', '--quiet']);
  assert.ok(fs.statSync(path.join(dir, 'flat.zip')).size > fs.statSync(path.join(dir, 'small.zip')).size);
});

test('an unknown level is refused with the list of the real ones', () => {
  const { code, err } = run(workspace(), ['make', 'x', '--level', 'maximum']);
  assert.equal(code, 2);
  assert.match(err, /store, fast, normal, small/);
});

// Windows cannot make a file with a colon in its name in the first place.
test('make names a file Windows will refuse, and does not rename it', { skip: process.platform === 'win32' && 'no colons in Windows names' }, () => {
  const dir = workspace();
  const root = sample(dir);
  fs.writeFileSync(path.join(root, 'notes: draft.txt'), 'x');
  const { out } = run(dir, ['make', 'photos', '--json']);
  const parsed = lines(out)[0];
  const warning = parsed.warnings.find((w) => w.name.endsWith('notes: draft.txt'));
  assert.equal(warning.kind, 'windows');
  assert.match(warning.detail, /Windows/);
});

// Windows cannot make a file with a colon in its name in the first place.
test('make --portable-names renames, and reports each one', { skip: process.platform === 'win32' && 'no colons in Windows names' }, () => {
  const dir = workspace();
  const root = sample(dir);
  fs.writeFileSync(path.join(root, 'notes: draft.txt'), 'x');
  const { out } = run(dir, ['make', 'photos', '--portable-names', '--json']);
  const parsed = lines(out)[0];
  assert.ok(parsed.warnings.some((w) => w.kind === 'renamed' && w.detail.includes('notes_ draft.txt')));
});

test('make refuses a source that is not there, by name', () => {
  const { code, err } = run(workspace(), ['make', 'nowhere']);
  assert.equal(code, 2);
  assert.match(err, /nothing at nowhere/);
});

/* --------------------------------------------------------------- extract */

test('extract unpacks beside the archive and gives back the same files', () => {
  const dir = workspace();
  const root = sample(dir);
  const before = fs.readdirSync(root).filter((n) => n !== '.DS_Store').sort();
  run(dir, ['make', 'photos', '-o', 'sent.zip', '--quiet']);

  const { code, out } = run(dir, ['extract', 'sent.zip']);
  assert.equal(code, 0);
  assert.equal(out.trim(), path.join(fs.realpathSync(dir), 'sent'));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sent', 'photos')).sort(), before);
});

test('a second extract goes beside the first rather than into it', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '-o', 'sent.zip', '--quiet']);
  run(dir, ['extract', 'sent.zip', '--quiet']);
  fs.writeFileSync(path.join(dir, 'sent', 'changed-since.txt'), 'keep me');
  const { code, out } = run(dir, ['extract', 'sent.zip', '--quiet']);
  assert.equal(code, 0);
  assert.ok(out.trim().endsWith('sent 2'), `it unpacked into ${out.trim()}`);
  assert.equal(fs.readFileSync(path.join(dir, 'sent', 'changed-since.txt'), 'utf8'), 'keep me');
});

test('extract refuses a folder given with -o that already exists', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '-o', 'sent.zip', '--quiet']);
  fs.mkdirSync(path.join(dir, 'here'));
  fs.writeFileSync(path.join(dir, 'here', 'precious.txt'), 'keep me');
  const { code, err } = run(dir, ['extract', 'sent.zip', '-o', 'here']);
  assert.equal(code, 2);
  assert.match(err, /already there/);
  assert.equal(fs.readFileSync(path.join(dir, 'here', 'precious.txt'), 'utf8'), 'keep me');
});

test('extracting an archive that climbs out exits 3 and says which entry', () => {
  const dir = workspace();
  fs.writeFileSync(path.join(dir, 'escape.txt'), 'untouched');

  // Built through the module, because the command line will not make one.
  const engine = require('../src/engine.cjs');
  const build = engine.writeZip([
    { name: 'ok.txt', isDir: false, size: 2, mtimeMs: 1e12, method: 'store', utf8: false, data: Buffer.from('ok') },
    { name: '../escape.txt', isDir: false, size: 5, mtimeMs: 1e12, method: 'store', utf8: false, data: Buffer.from('OWNED') },
  ], path.join(dir, 'hostile.zip'));

  return build.then(() => {
    const { code, out, err } = run(dir, ['extract', 'hostile.zip', '--json']);
    assert.equal(code, 3, 'a refusal is not a clean success, and a script has to be able to tell');
    const all = lines(out);
    const parsed = all.find((l) => l.type === 'result');
    assert.equal(parsed.files, 1, 'the safe entry was written: partly done, not failed');
    const refused = parsed.skipped.find((s) => s.name === '../escape.txt');
    assert.equal(refused.reason, 'unsafe');
    const error = all.find((l) => l.type === 'error');
    assert.equal(error.code, 'unsafe');
    assert.equal(error.entry, '../escape.txt');
    assert.deepEqual(all.at(-1), { type: 'done', ok: false, results: 1, skipped: parsed.skipped.length, failed: 1, exit: 3 });
    assert.ok(all.at(-1).skipped >= 1);
    assert.match(err, /^\.\.\/escape\.txt: /m, 'every error under --json is also a sentence on stderr');
    assert.equal(fs.readFileSync(path.join(dir, 'escape.txt'), 'utf8'), 'untouched');
  });
});

/* ------------------------------------------------------------------ list */

test('list shows every entry, with the awkward ones marked', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '--quiet']);
  const { code, out } = run(dir, ['list', 'photos.zip']);
  assert.equal(code, 0);
  assert.match(out, /a file with spaces\.txt/);
  assert.match(out, /sunset \u{1f307}\.txt/u);
  assert.match(out, /photos\/nested\//);
});

test('list --json is parseable and says whether each entry is safe', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '--quiet']);
  const { out, err } = run(dir, ['list', 'photos.zip', '--json']);
  const [parsed, done] = lines(out);
  assert.equal(parsed.type, 'result');
  assert.equal(done.type, 'done');
  assert.equal(parsed.kind, 'zip');
  assert.ok(parsed.entries.every((e) => e.safe === true));
  assert.ok(parsed.entries.every((e) => typeof e.mtime === 'string'));
  assert.equal(err, '');
});

/* ----------------------------------------------------------------- check */

test('check passes an intact archive and exits 0', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '--quiet']);
  const { code, out } = run(dir, ['check', 'photos.zip']);
  assert.equal(code, 0);
  assert.match(out, /^ok: 3 entries/);
});

test('check fails a damaged archive and exits 1', () => {
  const dir = workspace();
  sample(dir);
  run(dir, ['make', 'photos', '--quiet', '--store']);
  const bytes = fs.readFileSync(path.join(dir, 'photos.zip'));
  bytes[bytes.indexOf(Buffer.from('xxxxxxxxxx'))] = 0x41;
  fs.writeFileSync(path.join(dir, 'photos.zip'), bytes);

  const { code, out } = run(dir, ['check', 'photos.zip']);
  assert.equal(code, 1);
  assert.match(out, /damaged/);
});

test('check on something that is not an archive says so plainly', () => {
  const dir = workspace();
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'just some text');
  const { code, err } = run(dir, ['check', 'notes.txt']);
  assert.equal(code, 1);
  assert.match(err, /not an archive this tool reads/);
});

/* --------------------------------------------------------------- quietly */

test('--quiet says nothing on stderr and still gives the path on stdout', () => {
  const dir = workspace();
  sample(dir);
  const { code, out, err } = run(dir, ['make', 'photos', '--quiet']);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.ok(out.trim().endsWith('photos.zip'));
});

test('the whole round trip composes through a pipe', () => {
  const dir = workspace();
  sample(dir);
  const made = run(dir, ['make', 'photos', '--quiet']);
  const checked = run(dir, ['check', made.out.trim(), '--quiet']);
  assert.equal(checked.code, 0);
  const extracted = run(dir, ['extract', made.out.trim(), '--quiet']);
  assert.equal(extracted.code, 0);
  assert.equal(fs.existsSync(path.join(extracted.out.trim(), 'photos', 'nested', 'deep.txt')), true);
});

/* ------------------------------------------------- round 1 of the red team */

const zlib = require('node:zlib');
const engine = require('../src/engine.cjs');

function lone(name, text = 'ok') {
  return { name, isDir: false, size: text.length, mtimeMs: 1e12, method: 'store', utf8: false, data: Buffer.from(text) };
}

/** A zip with its password-protected flag set on every entry, which is all the tool reads. */
async function lockedZip(dir, file, entries) {
  const target = path.join(dir, file);
  await engine.writeZip(entries, target);
  const bytes = fs.readFileSync(target);
  for (let at = 0; at + 4 < bytes.length; at++) {
    if (bytes.readUInt32LE(at) === 0x02014b50) bytes.writeUInt16LE(bytes.readUInt16LE(at + 8) | 1, at + 8);
  }
  fs.writeFileSync(target, bytes);
  return target;
}

const tarOnPath = spawnSync('tar', ['--version']).status === 0;

test('make exits 3 when a duplicate name leaves a file out, the same as extract', () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'a'));
  fs.mkdirSync(path.join(dir, 'b'));
  fs.writeFileSync(path.join(dir, 'a', 'same.txt'), 'one');
  fs.writeFileSync(path.join(dir, 'b', 'same.txt'), 'two');
  const { code, out } = run(dir, ['make', 'a/same.txt', 'b/same.txt', '-o', 'x.zip', '--json']);
  assert.equal(code, 3);
  assert.equal(lines(out).find((l) => l.type === 'error').code, 'duplicate');
});

test('make exits 3 when a link is left out', { skip: process.platform === 'win32' && 'no links' }, () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'f'));
  fs.writeFileSync(path.join(dir, 'f', 'a.txt'), 'a');
  fs.symlinkSync('a.txt', path.join(dir, 'f', 'l'));
  const { code, err } = run(dir, ['make', 'f']);
  assert.equal(code, 3);
  assert.match(err, /left out \(link\)/);
});

test('check on a password protected zip does not say ok and does not exit 0', async () => {
  const dir = workspace();
  await lockedZip(dir, 'locked.zip', [lone('a.txt'), lone('b.txt')]);
  const plain = run(dir, ['check', 'locked.zip']);
  assert.equal(plain.code, 3);
  assert.doesNotMatch(plain.out, /^ok|every one matching/);
  assert.match(plain.out, /could not be checked/);
  assert.match(plain.out, /a\.txt: .*password/);
  const json = run(dir, ['check', 'locked.zip', '--json']);
  const all = lines(json.out);
  assert.equal(all.find((l) => l.type === 'result').unchecked.length, 2);
  assert.equal(all.at(-1).exit, 3);
});

test('check says what it did not read when only some entries were', async () => {
  const dir = workspace();
  await lockedZip(dir, 'mixed.zip', [lone('a.txt')]);
  const engineZip = path.join(dir, 'whole.zip');
  await engine.writeZip([lone('z.txt')], engineZip);
  const { code, out } = run(dir, ['check', 'whole.zip']);
  assert.equal(code, 0);
  assert.match(out, /^ok: 1 entry/);
  assert.equal(run(dir, ['check', 'mixed.zip']).code, 3);
});

test('a text file named .tar.gz or .tar is not-an-archive, the same from list, check and extract', () => {
  const dir = workspace();
  fs.writeFileSync(path.join(dir, 'fake.tar.gz'), 'this is only text, '.repeat(100));
  fs.writeFileSync(path.join(dir, 'fake.tar'), 'this is only text, '.repeat(100));
  for (const name of ['fake.tar.gz', 'fake.tar']) {
    for (const verb of ['list', 'check', 'extract']) {
      const { code, out, err } = run(dir, [verb, name, '--json']);
      assert.equal(code, 1, `${verb} ${name}`);
      const error = lines(out).find((l) => l.type === 'error');
      assert.equal(error.code, 'not-an-archive', `${verb} ${name}`);
      assert.doesNotMatch(error.message + err, /header check|zlib|Z_DATA/i);
    }
  }
});

test('a cut-short .tar.gz is damaged, the same from list, check and extract, in plain words', { skip: !tarOnPath && 'no tar here' }, () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'big.txt'), 'some text that compresses badly '.repeat(5000).split('').sort(() => 0.5 - Math.random()).join(''));
  spawnSync('tar', ['-czf', 'full.tar.gz', 'src'], { cwd: dir });
  const full = fs.readFileSync(path.join(dir, 'full.tar.gz'));
  fs.writeFileSync(path.join(dir, 'cut.tar.gz'), full.subarray(0, Math.floor(full.length / 2)));
  for (const verb of ['list', 'check', 'extract']) {
    const { code, out, err } = run(dir, [verb, 'cut.tar.gz', '--json']);
    assert.equal(code, 1, verb);
    const error = lines(out).find((l) => l.type === 'error');
    assert.equal(error.code, 'damaged', verb);
    assert.match(error.message, /did not finish|ends early/);
    assert.doesNotMatch(error.message + err, /unexpected end of file/);
  }
});

test('an empty file named .zip says it is empty', () => {
  const dir = workspace();
  fs.writeFileSync(path.join(dir, 'empty.zip'), '');
  const { code, err } = run(dir, ['list', 'empty.zip']);
  assert.equal(code, 1);
  assert.match(err, /empty: it has 0 bytes/);
});

test('an unreadable file is named with a plain reason, and when it is all there is, says so', { skip: (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) && 'permissions are not enforced here' }, () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'f'));
  fs.writeFileSync(path.join(dir, 'f', 'locked.txt'), 'x');
  fs.chmodSync(path.join(dir, 'f', 'locked.txt'), 0);
  fs.mkdirSync(path.join(dir, 'f', 'sealed'));
  fs.chmodSync(path.join(dir, 'f', 'sealed'), 0);
  try {
    const alone = run(dir, ['make', 'f/locked.txt']);
    assert.equal(alone.code, 1);
    assert.doesNotMatch(alone.err, /nothing to put in an archive/);
    assert.match(alone.err, /locked\.txt/);
    assert.match(alone.err, /you do not have permission to read it/);
    const { code, err } = run(dir, ['make', 'f']);
    assert.equal(code, 3);
    assert.doesNotMatch(err, /EACCES|scandir|\/f\/sealed/);
    assert.match(err, /sealed/);
    assert.match(err, /you do not have permission to read it/);
  } finally {
    fs.chmodSync(path.join(dir, 'f', 'sealed'), 0o755);
    fs.chmodSync(path.join(dir, 'f', 'locked.txt'), 0o644);
  }
});

test('extracting an archive where every entry is left out makes no folder and says so', async () => {
  const dir = workspace();
  await lockedZip(dir, 'locked.zip', [lone('a.txt')]);
  const { code, out, err } = run(dir, ['extract', 'locked.zip', '-o', 'out']);
  assert.equal(code, 3);
  assert.equal(fs.existsSync(path.join(dir, 'out')), false);
  assert.match(err, /Nothing was unpacked/);
  assert.equal(out, '', 'no path is printed for a folder that does not exist');
  const json = lines(run(dir, ['extract', 'locked.zip', '-o', 'out', '--json']).out).find((l) => l.type === 'result');
  assert.equal(json.unpacked, false);
  assert.equal(json.folder, null);
});

test('--json=value is --json', () => {
  const dir = workspace();
  sample(dir);
  const { code, out } = run(dir, ['make', 'photos', '--json=true']);
  assert.equal(code, 0);
  assert.equal(lines(out).at(-1).type, 'done');
  const bad = run(dir, ['make', '--json=1', '--nope']);
  assert.equal(bad.code, 2);
  assert.equal(lines(bad.out).at(-1).exit, 2);
});

test('--quiet keeps the refusals on stderr', () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'a'));
  fs.mkdirSync(path.join(dir, 'b'));
  fs.writeFileSync(path.join(dir, 'a', 's.txt'), '1');
  fs.writeFileSync(path.join(dir, 'b', 's.txt'), '2');
  const { code, err } = run(dir, ['make', 'a/s.txt', 'b/s.txt', '--quiet']);
  assert.equal(code, 3);
  assert.match(err, /^s\.txt: /m);
});

test('an option that belongs to another verb is refused with exit 2', async () => {
  const dir = workspace();
  const target = path.join(dir, 'a.zip');
  await engine.writeZip([lone('a.txt')], target);
  for (const args of [['list', 'a.zip', '-o', 'x'], ['extract', 'a.zip', '--level', 'small'], ['check', 'a.zip', '--portable-names']]) {
    const { code, err } = run(dir, args);
    assert.equal(code, 2, args.join(' '));
    assert.match(err, /is not an option of/);
  }
  assert.equal(run(dir, ['list', 'a.zip', '--json', '--quiet']).code, 0);
});

test('the help and describe agree that .tgz is read, and the window of exits is the same', () => {
  const dir = workspace();
  assert.match(run(dir, ['--help']).out, /\.tar\.gz, \.tgz and \.tar/);
  const described = JSON.parse(run(dir, ['--describe']).out);
  assert.ok(described.accepts.byVerb.check.extensions.includes('.tgz'));
  assert.match(described.exitCodes.find((e) => e.code === 3).meaning, /make, extract and check/);
});

// A colon in a file name is how the files get refused here; Windows cannot hold one in a name at all
// (it writes a hidden stream instead), so there the case cannot arise.
test('the text output names every skipped file, not the first few', { skip: process.platform === 'win32' && 'Windows cannot hold a colon in a file name' }, () => {
  const dir = workspace();
  fs.mkdirSync(path.join(dir, 'f'));
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(dir, 'f', `bad${i}:x.txt`), 'x');
  const { err } = run(dir, ['make', 'f']);
  for (let i = 0; i < 9; i++) assert.match(err, new RegExp(`bad${i}:x\\.txt`));
  assert.doesNotMatch(err, /and \d+ more/);
});

test('a stop that comes after the last entry still stops the run, and nothing is kept', async () => {
  const dir = workspace();
  // true from the second look on: the first is the loop's, the second is the one after it.
  const late = () => ({ calls: 0, stream: null, get cancelled() { return ++this.calls >= 2; }, cancel() {} });
  await assert.rejects(engine.writeZip([lone('a.txt')], path.join(dir, 'w.zip'), { ctl: late() }), (e) => e.cancelled === true);
  assert.deepEqual(fs.readdirSync(dir), [], 'no archive and no part file');

  const zip = path.join(dir, 'z.zip');
  await engine.writeZip([lone('a.txt')], zip);
  await assert.rejects(engine.extract(zip, path.join(dir, 'zo'), { ctl: late() }), (e) => e.cancelled === true);
  assert.equal(fs.existsSync(path.join(dir, 'zo')), false);

  if (tarOnPath) {
    fs.writeFileSync(path.join(dir, 'one.txt'), 'hi');
    spawnSync('tar', ['-cf', 't.tar', 'one.txt'], { cwd: dir });
    await assert.rejects(engine.extract(path.join(dir, 't.tar'), path.join(dir, 'to'), { ctl: late() }), (e) => e.cancelled === true);
    assert.equal(fs.existsSync(path.join(dir, 'to')), false);
  }
});

test('the saving line counts the bytes that were read, and says an empty input is empty', async () => {
  const dir = workspace();
  const grew = { ...lone('log.txt', 'x'.repeat(10)), size: 4 };
  const made = await engine.writeZip([grew], path.join(dir, 'g.zip'));
  assert.equal(made.originalBytes, 10);
  fs.writeFileSync(path.join(dir, 'e.mp4'), '');
  const { err } = run(dir, ['make', 'e.mp4']);
  assert.match(err, /empty \(0 bytes\)/);
});

test('--help says an existing -o is a usage error, exit 2, as the command does', () => {
  const dir = workspace();
  sample(dir);
  fs.writeFileSync(path.join(dir, 'there.zip'), 'x');
  const { code } = run(dir, ['make', 'photos', '-o', 'there.zip']);
  assert.equal(code, 2);
  const help = run(dir, ['--help']).out;
  assert.match(help, /usage error \(exit 2\)/);
  assert.doesNotMatch(help, /it refuses rather than overwriting/);
});
