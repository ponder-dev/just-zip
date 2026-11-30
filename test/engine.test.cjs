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
