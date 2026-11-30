'use strict';

/*
 * The refusals, proved on a real disk with real hostile archives.
 *
 *   node test/safety.test.cjs
 *
 * test/plan.test.cjs proves that entryPath() returns ok: false for a name that
 * climbs out of the folder. That is necessary and it is not sufficient: it
 * proves a function returns a value, not that anything downstream of it
 * listens. This file builds archives that genuinely contain "../escape.txt",
 * confirms with another tool that they genuinely contain it, extracts them,
 * and then looks at the filesystem to see whether anything appeared where it
 * should not have.
 *
 * Everything here works in a temporary directory with a canary file sitting
 * one level above the extraction target, which is exactly where a successful
 * traversal would land. The test fails if the canary changes, not if a
 * function returns the wrong thing.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');

const roots = [];
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-safety-'));
  roots.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});

// A tool on this machine, as a path Node can start. These tests read our archives back with the
// Unix tools; on Windows `which` may be Git's, answering with a path like /bin/unzip that only its own
// shell understands, so there they are skipped, and the answer must exist elsewhere.
function have(tool) {
  if (process.platform === 'win32') return null;
  const found = spawnSync('which', [tool], { encoding: 'utf8' });
  if (found.status !== 0) return null;
  const first = found.stdout.trim();
  return first && require('node:fs').existsSync(first) ? first : null;
}
const SYSTEM_UNZIP = have('unzip');
const SYSTEM_ZIP = have('zip');

/**
 * Build an archive containing exactly the names given, however hostile.
 *
 * This goes to engine.writeZip directly rather than through plan.planArchive,
 * because planArchive would refuse these names and there would be nothing to
 * test. Writing a hostile archive is the only way to find out whether reading
 * one is safe, and this tool's own writer is the most convenient way to make
 * one that is byte-correct in every other respect.
 */
async function craft(dir, name, names) {
  const out = path.join(dir, name);
  await engine.writeZip(names.map((entry) => ({
    name: entry,
    isDir: entry.endsWith('/'),
    size: entry.endsWith('/') ? 0 : 20,
    mtimeMs: 1e12,
    method: 'store',
    utf8: plan.needsUtf8(entry),
    data: Buffer.from('OWNED OWNED OWNED   '),
  })), out);
  return out;
}

/* ============================================ the traversal, for real === */

test('an archive containing ../escape.txt writes nothing outside the folder', async () => {
  const dir = workspace();
  const canary = path.join(dir, 'escape.txt');
  fs.writeFileSync(canary, 'this is the file the archive is aiming at');
  const before = fs.readFileSync(canary, 'utf8');

  const archive = await craft(dir, 'hostile.zip', ['harmless.txt', '../escape.txt']);

  // First: prove the archive really is hostile, using something that is not
  // this tool. A test that passes because the writer quietly fixed the name is
  // a test of nothing at all.
  if (SYSTEM_UNZIP) {
    const listed = execFileSync(SYSTEM_UNZIP, ['-l', archive], { encoding: 'utf8' });
    assert.ok(listed.includes('../escape.txt'),
      `the crafted archive does not actually contain the hostile name:\n${listed}`);
  }
  const readBack = await engine.readArchive(archive);
  assert.ok(readBack.entries.some((e) => e.name === '../escape.txt'),
    'the reader has to see the hostile name before it can refuse it');

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);

  assert.deepEqual(result.written.map((w) => w.name), ['harmless.txt'],
    'the harmless entry is extracted and the hostile one is not');
  const refused = result.skipped.find((s) => s.name === '../escape.txt');
  assert.ok(refused, 'the refusal is reported rather than being silent');
  assert.equal(refused.reason, 'unsafe');
  assert.match(refused.detail, /climbs out of the folder/);

  assert.equal(fs.readFileSync(canary, 'utf8'), before,
    'THE FILE ABOVE THE DESTINATION WAS MODIFIED. This is the whole failure.');
  assert.deepEqual(fs.readdirSync(dest), ['harmless.txt']);
});

test('every shape of the traversal is refused, and the folder above stays untouched', async () => {
  const dir = workspace();
  const canary = path.join(dir, 'escape.txt');
  fs.writeFileSync(canary, 'untouched');

  const hostile = [
    '../escape.txt',
    '../../escape.txt',
    'a/../../escape.txt',
    'a/./../../escape.txt',
    '..\\escape.txt',
    'a\\..\\..\\escape.txt',
    '/tmp/justzip-should-never-exist.txt',
    '//tmp/justzip-should-never-exist.txt',
    'C:\\justzip-should-never-exist.txt',
    'C:justzip-should-never-exist.txt',
    '\\\\server\\share\\justzip-should-never-exist.txt',
  ];
  const archive = await craft(dir, 'many.zip', ['keep.txt', ...hostile]);

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);

  assert.deepEqual(result.written.map((w) => w.name), ['keep.txt']);
  assert.equal(result.skipped.length, hostile.length);
  assert.ok(result.skipped.every((s) => s.reason === 'unsafe'));

  assert.equal(fs.readFileSync(canary, 'utf8'), 'untouched');
  assert.equal(fs.existsSync('/tmp/justzip-should-never-exist.txt'), false,
    'an absolute entry name wrote to an absolute path');
  assert.deepEqual(fs.readdirSync(dest), ['keep.txt']);
});

test('a traversal that is the only thing in the archive leaves no folder behind', async () => {
  const dir = workspace();
  const canary = path.join(dir, 'escape.txt');
  fs.writeFileSync(canary, 'untouched');
  const archive = await craft(dir, 'only.zip', ['../escape.txt']);

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);
  assert.equal(result.files, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(fs.readFileSync(canary, 'utf8'), 'untouched');
  assert.equal(result.created, false, 'the result says nothing was unpacked');
  assert.equal(fs.existsSync(dest), false, 'no empty folder is left to look like a result');
});

test('a hostile directory entry cannot make a folder outside either', async () => {
  const dir = workspace();
  const archive = await craft(dir, 'dirs.zip', ['../sneaky/', 'fine/']);
  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);
  assert.equal(fs.existsSync(path.join(dir, 'sneaky')), false);
  assert.deepEqual(fs.readdirSync(dest), ['fine']);
  assert.equal(result.skipped[0].reason, 'unsafe');
});

/**
 * Build a tar by hand, with any name at all in the header.
 *
 * Both GNU tar and BSD tar refuse to write a leading "../" without being
 * argued with, and each of them reaches for a pax extended header at slightly
 * different moments, so editing their output is a test of their behaviour
 * rather than of this one. Writing the 512 bytes here is shorter, exact, and
 * is what a hostile tarball looks like anyway.
 */
function craftTar(dir, name, entries) {
  const blocks = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    const put = (text, at, width) => Buffer.from(String(text), 'utf8').copy(header, at, 0, Math.min(width - 1, Buffer.byteLength(String(text))));
    const octal = (value, at, width) => put(value.toString(8).padStart(width - 1, '0'), at, width);
    const data = Buffer.from(entry.data === undefined ? 'OWNED' : entry.data);

    put(entry.name, 0, 100);
    octal(0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(entry.isDir ? 0 : data.length, 124, 12);
    octal(1700000000, 136, 12);
    header.write(entry.isDir ? '5' : '0', 156, 'latin1');
    header.write('ustar\u000000', 257, 'latin1');

    // The checksum is computed with its own field read as eight spaces.
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, '0')}\u0000 `, 148, 'latin1');

    blocks.push(header);
    if (!entry.isDir && data.length) {
      const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
      data.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024));   // the two empty blocks that end a tar
  const out = path.join(dir, name);
  fs.writeFileSync(out, Buffer.concat(blocks));
  return out;
}

test('the same refusal holds for a tar, which is where it is easiest to forget', async () => {
  const dir = workspace();
  const canary = path.join(dir, 'escape.txt');
  fs.writeFileSync(canary, 'untouched');

  const archive = craftTar(dir, 'hostile.tar', [
    { name: 'keep.txt', data: 'ordinary' },
    { name: '../escape.txt', data: 'OWNED' },
    { name: '/tmp/justzip-should-never-exist.txt', data: 'OWNED' },
    { name: 'a/../../escape.txt', data: 'OWNED' },
  ]);

  const readBack = await engine.readArchive(archive);
  assert.ok(readBack.entries.some((e) => e.name === '../escape.txt'),
    'the crafted tar does not actually contain the hostile name');

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);
  assert.deepEqual(result.written.map((w) => w.name), ['keep.txt']);
  assert.equal(result.skipped.length, 3);
  assert.ok(result.skipped.every((s) => s.reason === 'unsafe'));
  assert.equal(fs.readFileSync(canary, 'utf8'), 'untouched');
  assert.equal(fs.existsSync('/tmp/justzip-should-never-exist.txt'), false);
});

test('a tar that is not a tar is refused on its own checksum', () => {
  const dir = workspace();
  const notATar = path.join(dir, 'nonsense.tar');
  fs.writeFileSync(notATar, Buffer.alloc(2048, 0x41));
  return assert.rejects(engine.readArchive(notATar), /not a tar archive/);
});

/* ================================================================ links === */

test('a symlink in an archive is not created, because it is a second way out', {
  skip: SYSTEM_ZIP && SYSTEM_UNZIP ? false : 'the system zip is not installed here',
}, async () => {
  const dir = workspace();
  const stage = path.join(dir, 'stage');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'real.txt'), 'ordinary');
  fs.symlinkSync('/etc', path.join(stage, 'out'));

  const archive = path.join(dir, 'linked.zip');
  // -y is what stores the link itself rather than what it points at.
  execFileSync(SYSTEM_ZIP, ['-q', '-r', '-y', archive, 'stage'], { cwd: dir });

  const readBack = await engine.readArchive(archive);
  const link = readBack.entries.find((e) => e.name.endsWith('/out'));
  assert.ok(link, 'the archive should contain the link');
  assert.equal(link.isLink, true, 'and it has to be recognised as one');

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest);
  assert.equal(fs.existsSync(path.join(dest, 'stage', 'out')), false, 'no link was created');
  assert.equal(fs.readFileSync(path.join(dest, 'stage', 'real.txt'), 'utf8'), 'ordinary');
  const refused = result.skipped.find((s) => s.name.endsWith('/out'));
  assert.equal(refused.reason, 'link');
});

/* ======================================================= never overwrite === */

test('nothing that already exists is ever written over', async () => {
  const dir = workspace();
  const source = path.join(dir, 'stuff');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'a.txt'), 'original');

  const scanned = await engine.scan([source]);
  const planned = plan.planArchive(scanned.items);
  const out = path.join(dir, 'stuff.zip');
  await engine.writeZip(planned.entries, out);
  const first = fs.readFileSync(out);

  // The same archive again, to the same place.
  await assert.rejects(engine.writeZip(planned.entries, out), /already there/);
  assert.deepEqual(fs.readFileSync(out), first, 'the archive that was there is the archive that is there');

  // And extraction twice.
  const dest = path.join(dir, 'unpacked');
  await engine.extract(out, dest);
  fs.writeFileSync(path.join(dest, 'stuff', 'a.txt'), 'changed since');
  await assert.rejects(engine.extract(out, dest), /already there/);
  assert.equal(fs.readFileSync(path.join(dest, 'stuff', 'a.txt'), 'utf8'), 'changed since');
});

test('the sources are only ever read', async () => {
  const dir = workspace();
  const source = path.join(dir, 'stuff');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'a.txt'), 'original');
  fs.writeFileSync(path.join(source, 'b.bin'), Buffer.alloc(1000, 3));
  const before = fs.readdirSync(source).map((n) => [n, fs.readFileSync(path.join(source, n)).toString('base64')]);

  const scanned = await engine.scan([source]);
  const planned = plan.planArchive(scanned.items);
  const out = path.join(dir, 'stuff.zip');
  await engine.writeZip(planned.entries, out);
  await engine.verify(out);
  await engine.extract(out, path.join(dir, 'unpacked'));

  const after = fs.readdirSync(source).map((n) => [n, fs.readFileSync(path.join(source, n)).toString('base64')]);
  assert.deepEqual(after, before);
});

test('two entries that land on one path: the second never reaches the disk', async () => {
  const dir = workspace();
  const archive = await craft(dir, 'dupes.zip', ['a.txt', 'a.txt']);
  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest, { platform: 'darwin' });
  assert.equal(result.files, 1);
  assert.equal(result.skipped[0].reason, 'duplicate');
});

/* ================================================= what cannot be opened === */

test('a password protected entry is refused with the reason, not with a stack trace', {
  skip: SYSTEM_ZIP ? false : 'the system zip is not installed here',
}, async () => {
  const dir = workspace();
  const stage = path.join(dir, 'stage');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'secret.txt'), 'shh');
  const archive = path.join(dir, 'locked.zip');
  execFileSync(SYSTEM_ZIP, ['-q', '-r', '-P', 'hunter2', archive, 'stage'], { cwd: dir });

  const readBack = await engine.readArchive(archive);
  assert.equal(readBack.entries.find((e) => e.name.endsWith('secret.txt')).encrypted, true);

  const result = await engine.extract(archive, path.join(dir, 'unpacked'));
  const refused = result.skipped.find((s) => s.name.endsWith('secret.txt'));
  assert.equal(refused.reason, 'encrypted');
  assert.match(refused.detail, /password/);
});

test('a compression method this tool does not carry is named rather than guessed at', async () => {
  const dir = workspace();
  const archive = await craft(dir, 'exotic.zip', ['a.txt']);

  // Rewrite the method in both records to bzip2, which is a real method and
  // one this tool deliberately does not carry.
  const bytes = fs.readFileSync(archive);
  bytes.writeUInt16LE(12, 8);
  const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bytes.writeUInt16LE(12, central + 10);
  const changed = path.join(dir, 'bzip.zip');
  fs.writeFileSync(changed, bytes);

  const readBack = await engine.readArchive(changed);
  assert.equal(readBack.entries[0].method, 12);
  const result = await engine.extract(changed, path.join(dir, 'unpacked'));
  assert.equal(result.files, 0);
  assert.equal(result.skipped[0].reason, 'method');
  assert.match(result.skipped[0].detail, /12/);
});

/* ============================================================ Windows === */

test('extracting onto Windows renames what Windows will not take, and says so', async () => {
  const dir = workspace();
  const archive = await craft(dir, 'awkward.zip', ['notes: draft.txt', 'aux.txt', 'ordinary.txt']);

  const dest = path.join(dir, 'unpacked');
  const result = await engine.extract(archive, dest, { platform: 'win32' });
  const written = result.written.map((w) => w.name).sort();
  assert.deepEqual(written, ['_aux.txt', 'notes_ draft.txt', 'ordinary.txt']);
  assert.equal(result.warnings.filter((w) => w.kind === 'renamed').length, 2);
  assert.ok(result.warnings.every((w) => w.detail.length > 20));
});

test('extracting anywhere else keeps the name it was sent', async () => {
  const dir = workspace();
  const archive = await craft(dir, 'awkward.zip', ['notes: draft.txt']);
  const result = await engine.extract(archive, path.join(dir, 'unpacked'), { platform: 'darwin' });
  assert.deepEqual(result.written.map((w) => w.name), ['notes: draft.txt']);
  assert.equal(result.warnings.length, 0);
});

// Windows cannot make a file with a colon in its name in the first place.
test('a name that Windows will refuse is reported when the archive is made', { skip: process.platform === 'win32' && 'no colons in Windows names' }, async () => {
  const dir = workspace();
  const source = path.join(dir, 'stuff');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'notes: draft.txt'), 'x');
  const scanned = await engine.scan([source]);
  const planned = plan.planArchive(scanned.items);
  assert.equal(planned.warnings.length, 1);
  assert.equal(planned.warnings[0].kind, 'windows');
  // Warned, and not renamed. A filename is data.
  assert.ok(planned.entries.some((e) => e.name.endsWith('notes: draft.txt')));
});
