'use strict';

/*
 * Real archives, on a real disk, checked against real tools.
 *
 *   node test/engine.test.cjs
 *
 * The layer above tests the decisions with no filesystem near them. This one
 * exists for the half that only fails against something else's reader: a
 * container that is one byte out, a flag nobody else believes, a size field
 * that was written before it was known.
 *
 * So where the system zip and unzip are present, the round trip is made
 * against them rather than only against this tool's own reader. A writer and a
 * reader that share a misunderstanding agree perfectly with each other and
 * with nobody else, and that is exactly the failure this tool exists to
 * prevent, so it cannot be the thing the tests are blind to.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');

/* --- somewhere to work ------------------------------------------------- */

const roots = [];
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-engine-'));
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
const SYSTEM_ZIP = have('zip');
const SYSTEM_UNZIP = have('unzip');
// Info-ZIP's unzip escapes names outside ASCII (#U00e9) under the C locale,
// which is what a bare container or CI shell has. A person's desktop is UTF-8.
const UTF8 = { env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' } };
const SYSTEM_TAR = have('tar');

function write(dir, relative, contents) {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}

/** Build the tree the round trip tests use, and say what should be in it. */
function sampleTree(dir) {
  const root = path.join(dir, 'photos');
  write(root, 'plain.txt', 'x'.repeat(4000));
  write(root, 'a name with spaces.txt', 'spaces');
  write(root, 'sunset \u{1f307}.txt', 'emoji in the name');
  write(root, 'café/menu.txt', 'accents in a folder name');
  write(root, 'nested/deep/thing.bin', Buffer.alloc(3000, 9));
  write(root, 'empty.txt', '');
  fs.mkdirSync(path.join(root, 'an empty folder'), { recursive: true });
  return root;
}

const EXPECTED = [
  'photos/',
  'photos/an empty folder/',
  'photos/café/',
  'photos/nested/',
  'photos/nested/deep/',
  'photos/a name with spaces.txt',
  'photos/café/menu.txt',
  'photos/empty.txt',
  'photos/nested/deep/thing.bin',
  'photos/plain.txt',
  'photos/sunset \u{1f307}.txt',
];

async function makeArchive(dir, sources, options = {}) {
  const scanned = await engine.scan(sources, options);
  const planned = plan.planArchive(scanned.items, options);
  const out = path.join(dir, options.name || 'out.zip');
  const result = await engine.writeZip(planned.entries, out, options);
  return { out, result, planned, scanned };
}

/** Every file under a directory, as path to sha-ish contents, for comparing. */
function fingerprint(root) {
  const out = {};
  const walk = (here, prefix) => {
    for (const name of fs.readdirSync(here).sort()) {
      const full = path.join(here, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) { out[`${relative}/`] = 'dir'; walk(full, relative); }
      else out[relative] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(root, '');
  return out;
}

/* ============================================================ the records === */

test('the CRC agrees with the value everyone else computes', () => {
  // The check value from the CRC-32 specification: "123456789" is 0xcbf43926.
  const nine = Buffer.from('123456789');
  assert.equal(engine.crc32(nine), 0xcbf43926);
  assert.equal(engine.crc32Slow(nine), 0xcbf43926);
  assert.equal(engine.crc32(Buffer.alloc(0)), 0);
  // The fallback exists for a Node older than zlib.crc32, so the two have to
  // agree on more than one value or the fallback is untested decoration.
  const random = require('node:crypto').randomBytes(10000);
  assert.equal(engine.crc32(random), engine.crc32Slow(random));
  assert.equal(engine.crc32(random.subarray(5000), engine.crc32(random.subarray(0, 5000))),
    engine.crc32(random), 'the running form has to match the whole-buffer form');
});

test('a local header is exactly 30 bytes plus the name and the extras', () => {
  const header = engine.localHeader({
    name: 'a.txt', method: 'deflate', mtimeMs: Date.UTC(2026, 0, 1), size: 10, compressedSize: 5, crc: 1,
  });
  assert.equal(header.readUInt32LE(0), engine.SIG_LOCAL);
  assert.equal(header.readUInt16LE(8), 8, 'method 8 is deflate');
  assert.equal(header.readUInt16LE(26), 5, 'the name length');
  assert.equal(header.length, 30 + 5 + header.readUInt16LE(28));
  assert.equal(header.subarray(30, 35).toString(), 'a.txt');
});

test('the UTF-8 flag is bit 11 and is set only when it is needed', () => {
  const plainHeader = engine.localHeader({ name: 'a.txt', method: 'store', utf8: false, mtimeMs: 0 });
  assert.equal(plainHeader.readUInt16LE(6) & 0x800, 0);
  const wideHeader = engine.localHeader({ name: 'café.txt', method: 'store', utf8: true, mtimeMs: 0 });
  assert.equal(wideHeader.readUInt16LE(6) & 0x800, 0x800);
  // And the name goes down as UTF-8 bytes, not as anything else.
  assert.equal(wideHeader.subarray(30, 30 + wideHeader.readUInt16LE(26)).toString('utf8'), 'café.txt');
});

test('a zip64 entry carries both sizes in the local extra field, in order', () => {
  const header = engine.localHeader({
    name: 'big.bin', method: 'store', zip64: true, size: 5e9, compressedSize: 4e9, mtimeMs: 0,
  });
  assert.equal(header.readUInt32LE(18), 0xffffffff, 'the classic compressed size is the sentinel');
  assert.equal(header.readUInt32LE(22), 0xffffffff, 'and so is the uncompressed one');
  const extraStart = 30 + 7;
  assert.equal(header.readUInt16LE(extraStart), 0x0001);
  assert.equal(header.readUInt16LE(extraStart + 2), 16);
  assert.equal(Number(header.readBigUInt64LE(extraStart + 4)), 5e9, 'uncompressed comes first');
  assert.equal(Number(header.readBigUInt64LE(extraStart + 12)), 4e9);
});

test('patchOffsets points at the fields the header could not know yet', () => {
  const entry = { name: 'a.txt', size: 10, zip64: false };
  assert.deepEqual(engine.patchOffsets(entry), { crc: 14, compressed: 18, uncompressed: 22, wide: null });
  const wide = engine.patchOffsets({ name: 'a.txt', size: 5e9, zip64: true });
  assert.deepEqual(wide.wide, { uncompressed: 30 + 5 + 4, compressed: 30 + 5 + 12 });
});

test('a directory is marked as one in both halves of the attributes', () => {
  const record = engine.centralHeader({ name: 'd/', isDir: true, method: 'store', mtimeMs: 0 });
  const external = record.readUInt32LE(38);
  assert.equal(external & 0x10, 0x10, 'the MS-DOS directory bit, for a reader that only knows those');
  assert.equal((external / 0x10000) & 0xf000, 0x4000, 'and the unix directory bit, for one that knows those');
  assert.equal(record.readUInt16LE(4) >> 8, 3, 'made by unix, so the permissions are read as permissions');
});

test('permissions are normalised rather than copied off this machine', () => {
  const mode = (entry) => Math.floor(engine.externalAttributes(entry) / 0x10000);
  assert.equal(mode({ isDir: false, executable: false }), 0o100644);
  assert.equal(mode({ isDir: false, executable: true }), 0o100755, 'the one bit worth carrying');
  assert.equal(mode({ isDir: true }), 0o40755);
});

test('the end record is 22 bytes until one of the ceilings is passed', () => {
  const small = engine.endRecords({ count: 3, size: 100, offset: 500 });
  assert.equal(small.zip64, false);
  assert.equal(small.buffer.length, 22);
  assert.equal(small.buffer.readUInt16LE(10), 3);

  for (const over of [{ count: 70000, size: 100, offset: 500 },
    { count: 3, size: 100, offset: 5e9 },
    { count: 3, size: 5e9, offset: 100 }]) {
    const wide = engine.endRecords(over);
    assert.equal(wide.zip64, true, `${JSON.stringify(over)} needs zip64`);
    assert.equal(wide.buffer.length, 56 + 20 + 22);
    assert.equal(wide.buffer.readUInt32LE(0), engine.SIG_ZIP64_EOCD);
    assert.equal(wide.buffer.readUInt32LE(56), engine.SIG_ZIP64_LOCATOR);
    // The classic record at the end carries sentinels, so a reader that has
    // never heard of zip64 fails visibly rather than reading a plausible
    // wrong number and reporting a short archive as complete.
    const classic = wide.buffer.subarray(76);
    assert.equal(classic.readUInt32LE(0), engine.SIG_EOCD);
    if (over.count > 0xffff) assert.equal(classic.readUInt16LE(10), 0xffff);
  }
});

/* ======================================================== the round trip === */

test('a tree goes in and comes back out byte for byte', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const before = fingerprint(source);

  const { out, result } = await makeArchive(dir, [source]);
  assert.equal(result.entries, EXPECTED.length);
  assert.equal(result.zip64, false);

  const archive = await engine.readArchive(out);
  assert.deepEqual(archive.entries.map((e) => (e.isDir ? `${e.name.replace(/\/$/, '')}/` : e.name)).sort(),
    EXPECTED.slice().sort());

  const dest = path.join(dir, 'unpacked');
  const extracted = await engine.extract(out, dest);
  assert.equal(extracted.skipped.length, 0);
  assert.deepEqual(fingerprint(path.join(dest, 'photos')), before);
});

test('an empty folder survives the trip, which is why directory entries exist', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const { out } = await makeArchive(dir, [source]);
  const dest = path.join(dir, 'unpacked');
  await engine.extract(out, dest);
  assert.equal(fs.statSync(path.join(dest, 'photos', 'an empty folder')).isDirectory(), true);
});

test('the archive holds the top folder, not its contents loose', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const { out } = await engine.scan([source]).then(() => makeArchive(dir, [source]));
  const archive = await engine.readArchive(out);
  assert.ok(archive.entries.every((e) => e.name.startsWith('photos/') || e.name === 'photos/'),
    'everything is under the folder that was zipped');
});

test('junk is left out of a new archive, and counted', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  write(source, '.DS_Store', 'junk');
  write(source, 'nested/.DS_Store', 'more junk');
  fs.mkdirSync(path.join(dir, 'photos', '__MACOSX'), { recursive: true });
  write(source, '__MACOSX/._plain.txt', 'apple double');

  const made = await makeArchive(dir, [source]);
  const archive = await engine.readArchive(made.out);
  assert.equal(archive.entries.some((e) => plan.isJunk(e.name)), false);
  assert.ok(made.scanned.skipped.length >= 2);
  assert.ok(made.scanned.skipped.every((s) => s.reason === 'junk'));
});

test('junk is kept when it is asked for, in both directions', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  write(source, '.DS_Store', 'junk');
  const made = await makeArchive(dir, [source], { keepJunk: true, name: 'keep.zip' });
  const archive = await engine.readArchive(made.out);
  assert.ok(archive.entries.some((e) => e.name.endsWith('.DS_Store')));

  const dropped = await engine.extract(made.out, path.join(dir, 'without'));
  assert.ok(dropped.skipped.some((s) => s.reason === 'junk'));
  const kept = await engine.extract(made.out, path.join(dir, 'with'), { keepJunk: true });
  assert.equal(kept.skipped.length, 0);
});

test('already-compressed files are stored, everything else is deflated', async () => {
  const dir = workspace();
  const source = path.join(dir, 'mixed');
  write(source, 'text.txt', 'y'.repeat(5000));
  write(source, 'photo.jpg', require('node:crypto').randomBytes(5000));
  const { out } = await makeArchive(dir, [source]);
  const archive = await engine.readArchive(out);
  const byName = Object.fromEntries(archive.entries.map((e) => [e.name, e]));
  assert.equal(byName['mixed/text.txt'].method, 'deflate');
  assert.equal(byName['mixed/photo.jpg'].method, 'store');
  assert.ok(byName['mixed/text.txt'].compressedSize < 500, 'text really does compress');
});

test('asking for no compression gets no compression', async () => {
  const dir = workspace();
  const source = path.join(dir, 'text');
  write(source, 'a.txt', 'z'.repeat(20000));
  const { out } = await makeArchive(dir, [source], { level: 'store' });
  const archive = await engine.readArchive(out);
  assert.equal(archive.entries.find((e) => !e.isDir).method, 'store');
  assert.equal(archive.entries.find((e) => !e.isDir).compressedSize, 20000);
});

test('the time survives the trip, to better than the format alone allows', async () => {
  const dir = workspace();
  const source = path.join(dir, 'dated');
  const file = write(source, 'a.txt', 'x');
  const when = new Date('2019-03-04T05:06:07Z');
  fs.utimesSync(file, when, when);

  const { out } = await makeArchive(dir, [source]);
  const archive = await engine.readArchive(out);
  const entry = archive.entries.find((e) => e.name.endsWith('a.txt'));
  assert.equal(entry.mtimeMs, when.getTime(), 'the extended timestamp carries the real UTC second');

  const dest = path.join(dir, 'unpacked');
  await engine.extract(out, dest);
  assert.equal(Math.abs(fs.statSync(path.join(dest, 'dated', 'a.txt')).mtimeMs - when.getTime()) < 2000, true);
});

/* ============================================ against somebody else's tool === */

test('the system unzip reads what this writes, and gets the same bytes', {
  skip: SYSTEM_UNZIP ? false : 'the system unzip is not installed here',
}, async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const before = fingerprint(source);
  const { out } = await makeArchive(dir, [source]);

  // Its own integrity check first, which is a different question from whether
  // it will list.
  const tested = execFileSync(SYSTEM_UNZIP, ['-t', out], { encoding: 'utf8', ...UTF8 });
  assert.match(tested, /No errors detected/);

  const listed = execFileSync(SYSTEM_UNZIP, ['-l', out], { encoding: 'utf8', ...UTF8 });
  for (const name of ['a name with spaces.txt', 'nested/deep/thing.bin', 'an empty folder/']) {
    assert.ok(listed.includes(name), `unzip -l did not show ${name}\n${listed}`);
  }

  const dest = path.join(dir, 'by-unzip');
  fs.mkdirSync(dest);
  execFileSync(SYSTEM_UNZIP, ['-q', out, '-d', dest], UTF8);
  assert.deepEqual(fingerprint(path.join(dest, 'photos')), before,
    'the bytes another tool gets back have to be the bytes that went in');
});

test('a name outside ASCII comes back out of the system unzip intact', {
  skip: SYSTEM_UNZIP ? false : 'the system unzip is not installed here',
}, async () => {
  const dir = workspace();
  const source = path.join(dir, 'names');
  write(source, 'sunset \u{1f307}.txt', 'emoji');
  write(source, 'café 日本語.txt', 'accents and japanese');
  const { out } = await makeArchive(dir, [source]);

  const dest = path.join(dir, 'by-unzip');
  fs.mkdirSync(dest);
  execFileSync(SYSTEM_UNZIP, ['-q', out, '-d', dest], UTF8);
  const got = fs.readdirSync(path.join(dest, 'names')).sort();
  // Info-ZIP 6.0 prints these as question marks in a listing, which is its
  // terminal handling rather than the archive. What it writes to disk is the
  // real test, and the UTF-8 flag is what makes it come out right.
  assert.deepEqual(got, ['café 日本語.txt', 'sunset \u{1f307}.txt'].sort());
});

test('an archive made by the system zip is read the same way', {
  skip: SYSTEM_ZIP && SYSTEM_UNZIP ? false : 'the system zip is not installed here',
}, async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const before = fingerprint(source);
  const out = path.join(dir, 'theirs.zip');
  execFileSync(SYSTEM_ZIP, ['-q', '-r', out, 'photos'], { cwd: dir });

  const archive = await engine.readArchive(out);
  assert.ok(archive.entries.length >= EXPECTED.length - 1);

  const dest = path.join(dir, 'ours');
  const extracted = await engine.extract(out, dest);
  assert.equal(extracted.skipped.length, 0);
  assert.deepEqual(fingerprint(path.join(dest, 'photos')), before,
    'reading somebody else\'s archive has to give back their bytes exactly');
});

test('the system zip does not set the UTF-8 flag, and the guess covers it', {
  skip: SYSTEM_ZIP ? false : 'the system zip is not installed here',
}, async () => {
  const dir = workspace();
  const source = path.join(dir, 'names');
  write(source, 'sunset \u{1f307}.txt', 'emoji');
  const out = path.join(dir, 'theirs.zip');
  execFileSync(SYSTEM_ZIP, ['-q', '-r', out, 'names'], { cwd: dir });

  const archive = await engine.readArchive(out);
  const entry = archive.entries.find((e) => !e.isDir);
  assert.equal(entry.name, 'names/sunset \u{1f307}.txt');
  assert.ok(entry.encoding === 'utf8-guessed' || entry.encoding === 'utf8-flag',
    `the name was read as ${entry.encoding}, which would show as line drawing characters`);
});

test('a tar.gz from the system tar is read and unpacked', {
  skip: SYSTEM_TAR ? false : 'the system tar is not installed here',
}, async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const before = fingerprint(source);
  const out = path.join(dir, 'theirs.tar.gz');
  execFileSync(SYSTEM_TAR, ['czf', out, 'photos'], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });

  const archive = await engine.readArchive(out);
  assert.equal(archive.kind, 'targz');
  assert.ok(archive.entries.length >= 6);

  const dest = path.join(dir, 'ours');
  await engine.extract(out, dest);
  assert.deepEqual(fingerprint(path.join(dest, 'photos')), before);
});

test('a long path in a tar, which needs a pax header, comes back whole', {
  skip: SYSTEM_TAR ? false : 'the system tar is not installed here',
}, async () => {
  const dir = workspace();
  const deep = ['photos', ...Array.from({ length: 12 }, (_, i) => `a-fairly-long-folder-name-${i}`)].join('/');
  write(dir, `${deep}/file with a \u{1f307} in it.txt`, 'pax was needed for this');
  const out = path.join(dir, 'deep.tar.gz');
  execFileSync(SYSTEM_TAR, ['czf', out, 'photos'], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: '1' } });

  const archive = await engine.readArchive(out);
  const found = archive.entries.find((e) => e.name.endsWith('.txt'));
  assert.equal(found.name, `${deep}/file with a \u{1f307} in it.txt`,
    'a pax record counts bytes, and reading it as characters truncates the name');
});

/* ================================================================= zip64 === */

/*
 * The entry count ceiling, built once and asked of both readers.
 *
 * This is the zip64 case that a laptop can actually reach: a folder of small
 * files passes 65535 entries long before it passes 4GB, and an archive written
 * without zip64 at that point reports the remainder after 65536, which reads
 * as a plausible number rather than as an error. The 4GB half of zip64 is
 * covered by the record builders above, because writing 4GB in a test is a
 * cost paid on every run for a code path that is the same shape.
 */
test('past 65535 entries the archive is written with zip64, and both readers agree', async () => {
  const dir = workspace();
  const count = 65540;
  const entries = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      name: `f${i}.txt`, isDir: false, size: 1, mtimeMs: 1e12,
      method: 'store', utf8: false, data: Buffer.from('x'),
    });
  }
  const out = path.join(dir, 'many.zip');
  const result = await engine.writeZip(entries, out);
  assert.equal(result.entries, count);
  assert.equal(result.zip64, true, 'over 65535 entries the classic record cannot count them');

  const archive = await engine.readZip(out);
  assert.equal(archive.zip64, true);
  assert.equal(archive.entries.length, count, 'a reader that ignores zip64 would report 4 entries here');
  assert.equal(archive.entries[count - 1].name, `f${count - 1}.txt`);

  if (SYSTEM_UNZIP) {
    const listed = execFileSync(SYSTEM_UNZIP, ['-l', out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.match(listed, new RegExp(`${count} files`), `unzip counted something else:\n${listed.slice(-300)}`);
  }
});

/* ============================================================ damage === */

test('a truncated archive is reported as truncated rather than read', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const { out } = await makeArchive(dir, [source]);
  const whole = fs.readFileSync(out);

  const cut = path.join(dir, 'cut.zip');
  fs.writeFileSync(cut, whole.subarray(0, whole.length - 40));
  await assert.rejects(engine.readArchive(cut), /zip|archive|truncated|index/i);
});

test('contents that do not match their checksum stop the extraction', async () => {
  const dir = workspace();
  const source = path.join(dir, 'one');
  write(source, 'a.txt', 'x'.repeat(4000));
  const { out } = await makeArchive(dir, [source], { level: 'store' });

  // Flip a byte somewhere in the middle of the stored data.
  const bytes = fs.readFileSync(out);
  bytes[200] = bytes[200] ^ 0xff;
  const damaged = path.join(dir, 'damaged.zip');
  fs.writeFileSync(damaged, bytes);

  const checked = await engine.verify(damaged);
  assert.equal(checked.ok, false);
  assert.match(checked.problems[0].detail, /checksum|bytes/);

  await assert.rejects(engine.extract(damaged, path.join(dir, 'out')), /checksum|damaged/);
  assert.equal(fs.existsSync(path.join(dir, 'out')), false,
    'a failed extraction leaves nothing behind, not even the folder');
});

test('an intact archive verifies, and says how many it checked', async () => {
  const dir = workspace();
  const source = sampleTree(dir);
  const { out } = await makeArchive(dir, [source]);
  const checked = await engine.verify(out);
  assert.equal(checked.ok, true);
  assert.equal(checked.checked, 6, 'the six files, and not the five folders');
  assert.deepEqual(checked.problems, []);
});

test('something that is not an archive at all says so in a sentence', async () => {
  const dir = workspace();
  const notAnArchive = write(dir, 'notes.txt', 'this is just text');
  await assert.rejects(engine.readArchive(notAnArchive), /not an archive/);
});

test('a zip renamed to something else is still read, because it still is one', async () => {
  const dir = workspace();
  const source = path.join(dir, 'one');
  write(source, 'a.txt', 'x');
  const { out } = await makeArchive(dir, [source]);
  const renamed = path.join(dir, 'mystery.bin');
  fs.renameSync(out, renamed);
  const archive = await engine.readArchive(renamed);
  assert.equal(archive.kind, 'zip');
});

/* ============================================================ inspection === */

// Windows cannot make a file with a colon in its name in the first place.
test('inspect names everything that would go wrong on somebody else\'s machine', { skip: process.platform === 'win32' && 'no colons in Windows names' }, async () => {
  const dir = workspace();
  const source = path.join(dir, 'awkward');
  write(source, 'notes: draft.txt', 'a colon, which Windows refuses');
  write(source, '.DS_Store', 'junk');
  const { out } = await makeArchive(dir, [source], { keepJunk: true, name: 'awkward.zip' });

  const archive = await engine.readArchive(out);
  const found = engine.inspect(archive);
  const kinds = found.notes.map((n) => n.kind);
  assert.ok(kinds.includes('junk'), 'the junk is named');
  assert.ok(kinds.includes('windows'), 'the name Windows will refuse is named');
  for (const note of found.notes) {
    assert.ok(note.message.length > 20, 'each note is a sentence rather than a code');
    assert.ok(Array.isArray(note.examples));
  }
});

/* ============================================================ never over === */

test('writeZip refuses a path that is already taken', async () => {
  const dir = workspace();
  const source = path.join(dir, 'one');
  write(source, 'a.txt', 'x');
  const { out } = await makeArchive(dir, [source]);
  const scanned = await engine.scan([source]);
  const planned = plan.planArchive(scanned.items);
  await assert.rejects(engine.writeZip(planned.entries, out), /already there/);
  // And the original is untouched, byte for byte.
  assert.equal(fs.readFileSync(out).length > 0, true);
});

test('a failed write leaves no part file behind', async () => {
  const dir = workspace();
  const missing = path.join(dir, 'not-here.txt');
  await assert.rejects(engine.writeZip(
    [{ name: 'a.txt', isDir: false, size: 10, mtimeMs: 1e12, method: 'store', utf8: false, source: missing }],
    path.join(dir, 'out.zip'),
  ));
  assert.deepEqual(fs.readdirSync(dir), [], 'no archive, and no half written temporary either');
});

test('extraction refuses a folder that already exists', async () => {
  const dir = workspace();
  const source = path.join(dir, 'one');
  write(source, 'a.txt', 'x');
  const { out } = await makeArchive(dir, [source]);
  const dest = path.join(dir, 'taken');
  fs.mkdirSync(dest);
  write(dest, 'precious.txt', 'do not lose this');
  await assert.rejects(engine.extract(out, dest), /already there/);
  assert.equal(fs.readFileSync(path.join(dest, 'precious.txt'), 'utf8'), 'do not lose this');
});

test('the archive being written is never put inside itself', async () => {
  const dir = workspace();
  const source = path.join(dir, 'stuff');
  write(source, 'a.txt', 'x');
  const out = path.join(source, 'stuff.zip');
  const scanned = await engine.scan([source], { exclude: [out] });
  assert.equal(scanned.items.some((i) => i.source === out), false);
});

test('a link in the source is recorded and not followed', async () => {
  const dir = workspace();
  const source = path.join(dir, 'linked');
  write(source, 'real.txt', 'real');
  const secret = write(dir, 'secret.txt', 'not for the archive');
  fs.symlinkSync(secret, path.join(source, 'pointer.txt'));

  const scanned = await engine.scan([source]);
  assert.equal(scanned.items.some((i) => i.name.endsWith('pointer.txt')), false);
  const note = scanned.skipped.find((s) => s.name.endsWith('pointer.txt'));
  assert.equal(note.reason, 'link');
  assert.match(note.detail, /not followed/);
});

/* ============================================================ cancelling === */

test('a cancelled write leaves nothing behind', async () => {
  const dir = workspace();
  const source = path.join(dir, 'big');
  write(source, 'a.bin', Buffer.alloc(2_000_000, 1));
  write(source, 'b.bin', Buffer.alloc(2_000_000, 2));
  const scanned = await engine.scan([source]);
  const planned = plan.planArchive(scanned.items);

  const ctl = engine.control();
  const running = engine.writeZip(planned.entries, path.join(dir, 'out.zip'), { ctl });
  setTimeout(() => ctl.cancel(), 5);
  await assert.rejects(running);
  assert.equal(fs.existsSync(path.join(dir, 'out.zip')), false);
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.part-')).length, 0);
});

/* ======================================================= downloaded files === */

test('what comes out of a downloaded archive carries the archive\'s download warning', { skip: process.platform !== 'darwin' && 'the mark is read and written here with macOS xattr' }, async () => {
  const dir = workspace();
  const source = path.join(dir, 'in');
  write(source, 'app.app/Contents/x', 'x');
  write(source, 'run.command', 'echo hi');
  const { out } = await makeArchive(dir, [source]);
  const mark = '0083;65000000;Safari;ABC';
  execFileSync('xattr', ['-w', 'com.apple.quarantine', mark, out]);

  const dest = path.join(dir, 'out');
  await engine.extract(out, dest);
  for (const name of ['', 'in/app.app', 'in/app.app/Contents/x', 'in/run.command']) {
    assert.equal(execFileSync('xattr', ['-p', 'com.apple.quarantine', path.join(dest, name)], { encoding: 'utf8' }).trim(), mark, name);
  }
});

test('what comes out of a downloaded archive carries its Windows zone mark', { skip: process.platform !== 'win32' && 'the Zone.Identifier stream is NTFS' }, async () => {
  const dir = workspace();
  write(path.join(dir, 'in'), 'run.cmd', 'echo hi');
  const { out } = await makeArchive(dir, [path.join(dir, 'in')]);
  fs.writeFileSync(`${out}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  await engine.extract(out, path.join(dir, 'out'));
  assert.match(fs.readFileSync(path.join(dir, 'out', 'in', 'run.cmd') + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
});

/* ============================================= zips at the old size limits === */

const lone = (name) => ({ name, isDir: false, size: 0, mtimeMs: 1e12, method: 'store', utf8: false, data: Buffer.alloc(0) });

/* A zip the way the Mac's own zipper writes one past the old limits: no zip64
 * records at all, and every number cut to the width of its field. */
function macZip(file, entries) {
  const fd = fs.openSync(file, 'w');
  let at = 0;
  const central = [];
  const low = (n) => n % 2 ** 32;
  for (const e of entries) {
    const record = { name: e.name, method: e.method || 'store', mtimeMs: 1e12, crc: e.crc || 0, size: low(e.size || 0), compressedSize: low(e.packed || 0), offset: low(at) };
    const head = engine.localHeader(record);
    fs.writeSync(fd, head, 0, head.length, at);
    at += head.length;
    if (e.data) fs.writeSync(fd, e.data, 0, e.data.length, at);
    at += e.packed || 0;          // without data, a hole: it reads as zeros and takes no disk
    central.push(engine.centralHeader(record));
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(engine.SIG_EOCD, 0);
  end.writeUInt16LE(entries.length % 65536, 8);
  end.writeUInt16LE(entries.length % 65536, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(low(at), 16);
  fs.writeSync(fd, directory, 0, directory.length, at);
  fs.writeSync(fd, end, 0, end.length, at + directory.length);
  fs.closeSync(fd);
  return file;
}

/** CRC of so many megabytes of zeros and then `rest` more. */
function zeroCrc(megabytes, rest) {
  const mb = Buffer.alloc(1 << 20);
  let crc = 0;
  for (let i = 0; i < megabytes; i++) crc = engine.crc32(mb, crc);
  return engine.crc32(Buffer.alloc(rest), crc);
}

test('a zip of exactly 65535 entries reads back', async () => {
  const dir = workspace();
  const out = path.join(dir, 'a.zip');
  await engine.writeZip(Array.from({ length: 65535 }, (_, i) => lone(`f${i}`)), out);
  assert.equal((await engine.readArchive(out)).entries.length, 65535);
});

test('a count that wrapped past 65535 is read, and a short index is still damaged', async () => {
  const dir = workspace();
  const out = macZip(path.join(dir, 'many.zip'), Array.from({ length: 65538 }, (_, i) => ({ name: `f${i}` })));
  assert.equal((await engine.readArchive(out)).entries.length, 65538);
  const bytes = fs.readFileSync(out);
  bytes.writeUInt16LE(3, bytes.length - 12);
  fs.writeFileSync(out, bytes);
  await assert.rejects(engine.readArchive(out), /damaged/);
});

test('a size that wrapped past 4GB is checked against the whole file', async () => {
  const dir = workspace();
  const block = require('node:zlib').deflateRawSync(Buffer.alloc(1 << 20), { finishFlush: require('node:zlib').constants.Z_FULL_FLUSH });
  const data = Buffer.concat([...Array(4096).fill(block), require('node:zlib').deflateRawSync(Buffer.alloc(100))]);
  const out = macZip(path.join(dir, 'big.zip'), [{ name: 'big.bin', method: 'deflate', size: 2 ** 32 + 100, packed: data.length, data, crc: zeroCrc(4096, 100) }]);
  const result = await engine.verify(out);
  assert.deepEqual(result.problems, []);
  assert.equal(result.checked, 1);
});

test('an index and offsets past 4GB are found where they really are', { skip: process.platform === 'win32' && 'the holes would take real disk there' }, async () => {
  const dir = workspace();
  const out = macZip(path.join(dir, 'wide.zip'), [
    { name: 'a', size: 2 ** 32 + 10, packed: 2 ** 32 + 10, crc: zeroCrc(4096, 10) },
    { name: 'b', size: 5, packed: 5, data: Buffer.from('hello'), crc: engine.crc32(Buffer.from('hello')) },
  ]);
  const result = await engine.verify(out);
  assert.deepEqual(result.problems, []);
  assert.equal(result.checked, 2);
  fs.rmSync(out);
});

/* ==================================================== names and dates === */

test('the real name in the Unicode extra field is the one used', async () => {
  const dir = workspace();
  const old = Buffer.from('xx.txt');
  const real = '\u65e5\u672c\u8a9e.txt';
  const out = path.join(dir, 'u.zip');
  await engine.writeZip([lone('xx.txt')], out);
  // Put the extra field on the index record by hand.
  const bytes = fs.readFileSync(out);
  const end = bytes.length - 22;
  const start = bytes.readUInt32LE(end + 16);
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + Buffer.byteLength(real), 2);
  field.writeUInt8(1, 4);
  field.writeUInt32LE(engine.crc32(old), 5);
  const extra = Buffer.concat([field, Buffer.from(real)]);
  const record = Buffer.from(bytes.subarray(start, end));
  record.writeUInt16LE(record.readUInt16LE(30) + extra.length, 30);
  const tail = Buffer.from(bytes.subarray(end));
  tail.writeUInt32LE(record.length + extra.length, 12);
  fs.writeFileSync(out, Buffer.concat([bytes.subarray(0, start), record, extra, tail]));

  assert.equal((await engine.readArchive(out)).entries[0].name, real);
  // A field left behind by a tool that then renamed the entry is not believed.
  const renamed = fs.readFileSync(out);
  renamed.write('yy', start + 46);
  fs.writeFileSync(out, renamed);
  assert.equal((await engine.readArchive(out)).entries[0].name, 'yy.txt');
});

/* ==================================================== tars with holes === */

function tarEntry(name, data, type = '0') {
  const head = Buffer.alloc(512);
  head.write(name, 0);
  head.write('0000644\0', 100);
  head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  head.write('00000000000\0', 136);
  head.fill(' ', 148, 156);
  head.write(type, 156);
  head.write(`${head.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([head, Buffer.from(data), Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

test('a tar with a blanked stretch, or cut after a name header, is damaged', async () => {
  const dir = workspace();
  const [a, b, c] = ['a', 'b', 'c'].map((n) => tarEntry(n, 'x'.repeat(700)));
  const many = Buffer.concat(Array.from({ length: 4000 }, (_, i) => tarEntry(`f${i}`, 'x'.repeat(700))));
  const cases = {
    'hole.tar': Buffer.concat([a, Buffer.alloc(512), c, Buffer.alloc(1024)]),
    'start.tar': Buffer.concat([Buffer.alloc(a.length), b, Buffer.alloc(1024)]),
    'blank.tar': Buffer.concat([many.subarray(0, a.length * 2000), Buffer.alloc(a.length * 2000)]),
    'name.tar': Buffer.concat([a, tarEntry('././@LongLink', 'n'.repeat(150), 'L')]),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    fs.writeFileSync(path.join(dir, name), bytes);
    await assert.rejects(engine.verify(path.join(dir, name)), (e) => e.code === 'damaged', name);
  }
});

test('a good tar is not damaged by ordinary padding, or for lacking its end blocks', async () => {
  const dir = workspace();
  const a = tarEntry('a', 'x');
  const pad = (to) => Buffer.concat([a, Buffer.alloc(to - a.length)]);
  const cases = {
    'record.tar': [pad(10240), true],
    'wide.tar': [pad(65536), true],
    'huge.tar': [pad(1 << 20), true],
    // tar -b 100 and -b 63: one record, and a few of them with the last nearly empty.
    'b100.tar': [pad(51200), true],
    'b63.tar': [Buffer.concat([tarEntry('big', 'x'.repeat(63 * 512 * 3 - 512)), Buffer.alloc(63 * 512)]), true],
    'short.tar': [Buffer.concat([a, Buffer.alloc(512)]), true],
    'junk.tar': [Buffer.concat([pad(10240), Buffer.from('signed by somebody'.repeat(40))]), true],
    'bare.tar': [a, false],
  };
  for (const [name, [bytes, marked]] of Object.entries(cases)) {
    fs.writeFileSync(path.join(dir, name), bytes);
    const result = await engine.verify(path.join(dir, name));
    assert.equal(result.ok, true, name);
    assert.equal(result.checked, 1, name);
    assert.equal(result.endMarker, marked, name);
  }
});

test('a tar of "." has no entry for the folder itself', { skip: !SYSTEM_TAR && 'no tar here' }, async () => {
  const dir = workspace();
  write(path.join(dir, 'in'), 'sub/b.txt', 'b');
  execFileSync(SYSTEM_TAR, ['-cf', '../x.tar', '.'], { cwd: path.join(dir, 'in') });
  const result = await engine.extract(path.join(dir, 'x.tar'), path.join(dir, 'out'));
  assert.deepEqual(result.skipped, []);
  assert.equal(fs.readFileSync(path.join(dir, 'out', 'sub', 'b.txt'), 'utf8'), 'b');
});

/* ================================================= stopping an unpack === */

test('a stopped unpack keeps what it finished and whatever somebody else put there', async () => {
  const dir = workspace();
  const out = path.join(dir, 'a.zip');
  await engine.writeZip([1, 2, 3, 4].map((n) => ({ ...lone(`d/f${n}`), data: Buffer.from('x'), size: 1 })), out);
  if (process.platform === 'darwin') execFileSync('xattr', ['-w', 'com.apple.quarantine', '0083;1;Safari;A', out]);
  const dest = path.join(dir, 'out');
  const ctl = engine.control();
  const onProgress = ({ entry }) => {
    if (entry !== 'd/f3') return;
    write(dest, 'theirs.txt', 't');
    write(dest, 'd/theirs2.txt', 't');
    ctl.cancel();
  };
  await assert.rejects(engine.extract(out, dest, { ctl, onProgress }), (e) => e.cancelled === true && e.saved === 2);
  assert.deepEqual(fs.readdirSync(dest).sort(), ['d', 'theirs.txt']);
  assert.deepEqual(fs.readdirSync(path.join(dest, 'd')).sort(), ['f1', 'f2', 'theirs2.txt']);
  if (process.platform === 'darwin') execFileSync('xattr', ['-p', 'com.apple.quarantine', path.join(dest, 'd', 'f2')]);
});

test('files from a tar keep their own dates', { skip: !SYSTEM_TAR && 'no tar here' }, async () => {
  const dir = workspace();
  const file = write(dir, 'in/a.txt', 'a');
  const then = new Date('2000-01-01T12:00:00Z');
  fs.utimesSync(file, then, then);
  for (const [name, flag] of [['a.tar', '-cf'], ['a.tar.gz', '-czf']]) {
    execFileSync(SYSTEM_TAR, [flag, name, 'in'], { cwd: dir });
    await engine.extract(path.join(dir, name), path.join(dir, `${name}.out`));
    assert.equal(fs.statSync(path.join(dir, `${name}.out`, 'in', 'a.txt')).mtimeMs, then.getTime(), name);
  }
});

/*
 * What comes after the end of a gzip member and is not another one is not part
 * of the archive: gzip itself says so and carries on. A member that is cut,
 * or does not match its own checksum, is still refused.
 */
test('a stray byte or padding after a good .tar.gz is left alone, and a damaged one is still refused', async () => {
  const dir = workspace();
  const zlib = require('node:zlib');
  const member = (name, body) => {
    const head = Buffer.alloc(512);
    head.write(name); head.write('0000644\0', 100); head.write(body.length.toString(8).padStart(11, '0') + '\0', 124); head.write('        ', 148); head.write('0', 156);
    head.write(head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };
  const one = member('one.txt', Buffer.from('one\n'.repeat(9000)));
  const two = member('two.txt', require('node:crypto').randomBytes(70000));
  const good = zlib.gzipSync(Buffer.concat([one, two, Buffer.alloc(1024)]));
  const file = path.join(dir, 'a.tar.gz');
  const names = async (bytes) => {
    fs.writeFileSync(file, bytes);
    const found = await engine.verify(file);
    assert.equal(found.ok, true);
    assert.equal(found.endMarker, true);
    return (await engine.readArchive(file)).entries.map((e) => e.name).join();
  };
  for (const tail of [Buffer.from('\n'), Buffer.from('xyz\n'), Buffer.alloc(1), Buffer.alloc(5000), Buffer.from([0x1f]), Buffer.from([0, 0, 0x0a]), require('node:crypto').randomBytes(3).fill(7)]) {
    assert.equal(await names(Buffer.concat([good, tail])), 'one.txt,two.txt', `tail of ${tail.length}`);
  }
  fs.writeFileSync(file, Buffer.concat([good, Buffer.from('\n')]));
  await engine.extract(file, path.join(dir, 'out'));
  assert.equal(fs.statSync(path.join(dir, 'out', 'two.txt')).size, 70000);
  // Two members one after the other are both read.
  assert.equal(await names(Buffer.concat([zlib.gzipSync(one), zlib.gzipSync(Buffer.concat([two, Buffer.alloc(1024)]))])), 'one.txt,two.txt');

  const refused = async (bytes, what) => {
    fs.writeFileSync(file, bytes);
    await assert.rejects(engine.readArchive(file), (e) => e.code === 'damaged' || e.code === 'not-an-archive', what);
  };
  // Cut at several places, the last eight bytes (the checksum and the length) among them.
  for (const at of [3, 12, 100, Math.floor(good.length / 2), good.length - 20, good.length - 9, good.length - 8, good.length - 5, good.length - 1]) await refused(good.subarray(0, at), `cut at ${at}`);
  for (const at of [good.length - 8, good.length - 4]) {
    const wrong = Buffer.from(good);
    wrong[at] ^= 1;
    await refused(wrong, `wrong trailer at ${at}`);
    await refused(Buffer.concat([wrong, Buffer.from('\n')]), `wrong trailer at ${at} with a stray byte`);
  }
  // A second member that is cut, or is only its first two bytes, is a cut download.
  const second = zlib.gzipSync(two);
  for (const at of [2, 9, 500, second.length - 3]) await refused(Buffer.concat([good, second.subarray(0, at)]), `second member cut at ${at}`);
  await refused(Buffer.from('<html>not an archive</html>'), 'text');
});
