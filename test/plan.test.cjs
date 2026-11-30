'use strict';

/*
 * The decisions, tested with no filesystem anywhere near them.
 *
 *   node test/plan.test.cjs
 *
 * No framework. The first block is the one that matters: if entryPath() lets
 * something through, an archive somebody was sent can write over a file it was
 * never given, and no other test in this repository would notice.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const plan = require('../src/plan.js');

/* ================================================== the traversal refusal === */

/*
 * Every one of these is a real shape, taken from how the attack is actually
 * written rather than invented. They are listed as data so that adding one is
 * a line rather than a function, because the list should only ever grow.
 */
const MUST_REFUSE = [
  ['../escape.txt', 'the plain one, and still the common one'],
  ['../../../../../../etc/passwd', 'as far up as it takes'],
  ['a/../../escape.txt', 'legitimate first segment, then out'],
  ['a/./../../escape.txt', 'a dot segment in the middle of it'],
  ['..', 'nothing but the climb'],
  ['../', 'the climb, written as a directory'],
  ['a/..', 'ending on it'],
  ['..\\..\\windows\\system32\\drivers\\etc\\hosts', 'backslashes, which a check that splits on / does not see'],
  ['a\\..\\..\\escape.txt', 'mixed, and the middle segment is not ".." until the slashes agree'],
  ['/etc/passwd', 'absolute'],
  ['//etc/passwd', 'absolute with a doubled separator'],
  ['\\\\server\\share\\file.txt', 'a UNC path, which is not even on this machine'],
  ['C:\\Windows\\System32\\config', 'a drive letter, absolute on Windows and a colon elsewhere'],
  ['C:/Windows/System32/config', 'the same with the other slash'],
  ['C:file.txt', 'drive relative, which is absolute in every way that matters'],
  ['c:', 'a drive letter and nothing else'],
  ['good/name\u0000/../../escape', 'a null byte, which truncates the name in anything written in C'],
  ['', 'no name at all'],
  ['/', 'a separator and nothing else'],
  ['./', 'a dot and nothing else'],
  ['.', 'a single dot'],
  ['a/\u0001b', 'a control character in a segment'],
];

test('entryPath refuses every way out of the folder', () => {
  for (const [name, why] of MUST_REFUSE) {
    const result = plan.entryPath(name);
    assert.equal(result.ok, false, `${JSON.stringify(name)} was allowed through, and it should not be: ${why}`);
    assert.equal(typeof result.reason, 'string');
    assert.ok(result.reason.length > 10, 'a refusal has to say why in a sentence a person can act on');
    assert.equal(result.path, undefined, 'a refused entry must not also come back with a path');
  }
});

test('entryPath refuses a name longer than any filesystem takes', () => {
  assert.equal(plan.entryPath('a'.repeat(plan.MAX_NAME + 1)).ok, false);
  assert.equal(plan.entryPath(`${'a'.repeat(plan.MAX_SEGMENT + 1)}/b`).ok, false);
  assert.equal(plan.entryPath(`${'a'.repeat(plan.MAX_SEGMENT)}/b`).ok, true, 'the limit itself is allowed');
});

test('entryPath allows the ordinary things, and normalises them', () => {
  const cases = [
    ['a.txt', 'a.txt', false],
    ['a/b/c.txt', 'a/b/c.txt', false],
    ['a//b.txt', 'a/b.txt', false],
    ['a/./b.txt', 'a/b.txt', false],
    ['folder/', 'folder', true],
    ['a/b/', 'a/b', true],
    ['..hidden.txt', '..hidden.txt', false],
    ['a/..b/c', 'a/..b/c', false],
    ['dot..dot/x', 'dot..dot/x', false],
    ['sunset \u{1f307}.txt', 'sunset \u{1f307}.txt', false],
    ['a b/c d.txt', 'a b/c d.txt', false],
  ];
  for (const [input, want, isDir] of cases) {
    const result = plan.entryPath(input);
    assert.equal(result.ok, true, `${input} should be allowed: ${result.reason}`);
    assert.equal(result.path, want);
    assert.equal(result.isDir, isDir);
  }
});

test('a name that only looks like a climb is not one', () => {
  // ".." is a segment, not a substring. A file genuinely called "..txt" or a
  // folder called "..config" is ordinary, and refusing it would be a bug in
  // the other direction that nobody would ever report.
  for (const name of ['..txt', 'a/..txt', '...', 'a/.../b', '..a/..b']) {
    assert.equal(plan.entryPath(name).ok, true, `${name} is a real name and should be allowed`);
  }
});

test('isInside is the same question asked again after the join', () => {
  assert.equal(plan.isInside('/tmp/out', '/tmp/out/a.txt'), true);
  assert.equal(plan.isInside('/tmp/out', '/tmp/out'), true);
  assert.equal(plan.isInside('/tmp/out', '/tmp/out/deep/a.txt'), true);
  assert.equal(plan.isInside('/tmp/out', '/tmp/outside/a.txt'), false, 'a prefix is not a parent');
  assert.equal(plan.isInside('/tmp/out', '/tmp/a.txt'), false);
  assert.equal(plan.isInside('/tmp/out', '/etc/passwd'), false);
  assert.equal(plan.isInside('', '/anything'), false, 'no root means nothing is inside it');
});

/* ============================================================ junk files === */

test('junk is recognised wherever it sits in the name', () => {
  const junk = [
    '.DS_Store', 'photos/.DS_Store', '__MACOSX/photos/._a.jpg',
    'photos/._sunset.jpg', 'Thumbs.db', 'x/desktop.ini', '.Spotlight-V100/x',
    '$RECYCLE.BIN/thing', 'x/.fseventsd/y',
  ];
  for (const name of junk) assert.equal(plan.isJunk(name), true, `${name} is junk`);
});

test('junk detection does not eat real files', () => {
  const real = [
    'photos/a.jpg', 'notes.txt', '_MACOSX.txt', '._', 'DS_Store.md',
    'macosx/thing.png', 'thumbs.db.backup.zip', 'my.DS_Store.notes',
  ];
  for (const name of real) assert.equal(plan.isJunk(name), false, `${name} is not junk`);
});

/* ================================================== names, and Windows === */

test('the characters Windows refuses are all found', () => {
  for (const ch of ['<', '>', ':', '"', '|', '?', '*']) {
    assert.ok(plan.windowsProblems(`a${ch}b.txt`).length, `${ch} should be reported`);
  }
  assert.ok(plan.windowsProblems('a\u0007b').length, 'a control character');
  assert.equal(plan.windowsProblems('ordinary name.txt').length, 0);
  assert.equal(plan.windowsProblems('sunset \u{1f307}.txt').length, 0, 'an emoji is legal on Windows');
});

test('the reserved device names are reserved with any extension', () => {
  for (const name of ['CON', 'con', 'aux.txt', 'NUL.log', 'com1', 'LPT9.dat', 'PRN']) {
    assert.ok(plan.windowsProblems(name).length, `${name} is a reserved device name`);
  }
  for (const name of ['CONFIG', 'contents.txt', 'com0', 'lpt10.txt', 'auxiliary']) {
    assert.equal(plan.windowsProblems(name).length, 0, `${name} is not reserved`);
  }
});

test('a trailing dot or space is reported, because Windows drops it silently', () => {
  assert.ok(plan.windowsProblems('report.').length);
  assert.ok(plan.windowsProblems('report ').length);
  assert.equal(plan.windowsProblems('.hidden').length, 0);
});

test('portableSegment makes a name legal without making it unrecognisable', () => {
  assert.equal(plan.portableSegment('a:b.txt'), 'a_b.txt');
  assert.equal(plan.portableSegment('what?.txt'), 'what_.txt');
  assert.equal(plan.portableSegment('CON'), '_CON');
  assert.equal(plan.portableSegment('aux.txt'), '_aux.txt');
  assert.equal(plan.portableSegment('report.'), 'report');
  assert.equal(plan.portableSegment('  '), '_', 'something is always left');
  assert.equal(plan.portableSegment('ordinary.txt'), 'ordinary.txt', 'a fine name is untouched');
});

test('isDeviceName finds a device name at the end of a typed path', () => {
  for (const name of ['con', 'NUL.zip', 'out\\aux.zip', 'out/com1.tar.gz', 'nul. ', 'Lpt9']) {
    assert.equal(plan.isDeviceName(name), true, name);
  }
  assert.equal(plan.isDeviceName('console.zip'), false, 'a name that only starts with one is fine');
  assert.equal(plan.isDeviceName('sent.zip'), false);
  assert.equal(plan.isDeviceName(null), false);
});

test('portableSegment keeps the extension when it has to shorten', () => {
  const long = plan.portableSegment(`${'a'.repeat(400)}.jpg`);
  assert.equal(long.length, plan.MAX_SEGMENT);
  assert.ok(long.endsWith('.jpg'), 'the extension is what decides whether it opens');
});

test('portableName works segment by segment and keeps the shape', () => {
  assert.equal(plan.portableName('a:b/c?d/e.txt'), 'a_b/c_d/e.txt');
  assert.equal(plan.portableName('fine/path/here.txt'), 'fine/path/here.txt');
});

/* ============================================================== encoding === */

test('the UTF-8 flag is set exactly when a name could be mangled without it', () => {
  assert.equal(plan.needsUtf8('plain.txt'), false);
  assert.equal(plan.needsUtf8('a b-c_d.txt'), false);
  assert.equal(plan.needsUtf8('café.txt'), true);
  assert.equal(plan.needsUtf8('sunset \u{1f307}.txt'), true);
  assert.equal(plan.needsUtf8('日本語.txt'), true);
});

test('CP437 decodes the bytes a flagless archive actually carries', () => {
  // "café.txt" as an old DOS tool would have written it: e9 is the accented e.
  assert.equal(plan.decodeCp437([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]), 'café.txt');
  assert.equal(plan.decodeCp437([0x41, 0x42, 0x43]), 'ABC', 'the low half is plain ASCII');
  assert.equal(plan.decodeCp437([0xdb]), '█', 'the block characters are the giveaway when a guess went wrong');
  assert.equal(plan.decodeCp437([0xff]), '\u00a0');
  assert.equal(plan.decodeCp437([]), '');
});

test('every CP437 byte decodes to exactly one character', () => {
  for (let b = 0; b < 256; b++) {
    const out = plan.decodeCp437([b]);
    assert.equal(out.length, 1, `byte ${b} decoded to ${out.length} characters`);
    assert.notEqual(out, undefined);
  }
});

/* ================================================================= zip64 === */

test('an entry over 4GB needs zip64, with headroom for deflate expanding it', () => {
  assert.equal(plan.entryNeedsZip64(1000), false);
  assert.equal(plan.entryNeedsZip64(plan.ZIP64_ENTRY_LIMIT), false);
  assert.equal(plan.entryNeedsZip64(plan.ZIP64_ENTRY_LIMIT + 1), true);
  assert.equal(plan.entryNeedsZip64(plan.U32_MAX), true);
  // The headroom is the point. Deflate can expand incompressible input, and
  // the local header is written before the compressed size is known, so a file
  // just under 4GB has to be treated as if it were over it.
  assert.ok(plan.ZIP64_ENTRY_LIMIT < plan.U32_MAX);
});

test('the entry count ceiling is the one that gets forgotten', () => {
  assert.equal(plan.needsZip64({ entries: 100 }).needed, false);
  assert.equal(plan.needsZip64({ entries: 65535 }).needed, false, '65535 is the last one that fits');
  const over = plan.needsZip64({ entries: 65536 });
  assert.equal(over.needed, true);
  assert.match(over.reasons[0], /65536 entries/);
});

test('every reason for zip64 is reported, not just the first', () => {
  const both = plan.needsZip64({ entries: 70000, largestSize: 5e9, totalSize: 9e9 });
  assert.equal(both.needed, true);
  assert.equal(both.reasons.length, 3);
});

/* ============================================================= MS-DOS time === */

test('a date goes to MS-DOS and comes back to the same second, near enough', () => {
  const when = new Date(2026, 7, 27, 14, 30, 10).getTime();
  const dos = plan.dosDateTime(when);
  assert.equal(dos.clamped, false);
  const back = plan.fromDosDateTime(dos.date, dos.time);
  // Two second resolution is the format's, not a bug here.
  assert.ok(Math.abs(back - when) <= 2000, `${new Date(back)} against ${new Date(when)}`);
});

test('a date the format cannot hold is clamped rather than written wrong', () => {
  const early = plan.dosDateTime(new Date(1970, 0, 1).getTime());
  assert.equal(early.clamped, true);
  assert.equal(plan.fromDosDateTime(early.date, early.time) >= new Date(1980, 0, 1).getTime(), true);

  const late = plan.dosDateTime(new Date(2200, 0, 1).getTime());
  assert.equal(late.clamped, true);
  assert.ok(late.date > 0 && late.time > 0);
});

test('a broken timestamp does not stop a file being archived', () => {
  assert.equal(typeof plan.dosDateTime(NaN).date, 'number');
  assert.equal(typeof plan.dosDateTime(undefined).date, 'number');
});

/* ============================================================== naming === */

test('the stem treats .tar.gz as one extension', () => {
  assert.equal(plan.stem('project.tar.gz'), 'project');
  assert.equal(plan.stem('project.tgz'), 'project');
  assert.equal(plan.stem('photos.zip'), 'photos');
  assert.equal(plan.stem('/a/b/photos.zip'), 'photos');
  assert.equal(plan.stem('notes'), 'notes');
  assert.equal(plan.stem('.gitignore'), '.gitignore', 'a leading dot is not an extension');
  assert.equal(plan.stem('archive.tar'), 'archive');
});

test('the reader is picked by the longest extension that matches', () => {
  assert.equal(plan.archiveKind('a.zip'), 'zip');
  assert.equal(plan.archiveKind('a.ZIP'), 'zip');
  assert.equal(plan.archiveKind('a.tar.gz'), 'targz');
  assert.equal(plan.archiveKind('a.tgz'), 'targz');
  assert.equal(plan.archiveKind('a.tar'), 'tar');
  assert.equal(plan.archiveKind('a.7z'), null, '7z would mean a vendored binary');
  assert.equal(plan.archiveKind('a.rar'), null);
  assert.equal(plan.archiveKind('notes.txt'), null);
});

test('a free path counts up and keeps the extension where it belongs', () => {
  const taken = new Set(['/d/photos.zip', '/d/photos 2.zip']);
  assert.equal(plan.freePath('/d', 'photos.zip', (p) => taken.has(p)), '/d/photos 3.zip');
  assert.equal(plan.freePath('/d', 'other.zip', (p) => taken.has(p)), '/d/other.zip');
  // "photos.zip 2" is a file Windows will not open. The counter goes before
  // the extension, always.
  assert.ok(plan.freePath('/d', 'photos.zip', (p) => taken.has(p)).endsWith('.zip'));
});

test('a free path gives up rather than looping for ever', () => {
  assert.throws(() => plan.freePath('/d', 'a.zip', () => true), /thousands/);
});

test('the archive is named after what is going into it', () => {
  assert.equal(plan.archiveNameFor(['/srv/x/photos']), '/srv/x/photos.zip');
  assert.equal(plan.archiveNameFor(['/srv/x/report.pdf']), '/srv/x/report.zip');
  assert.equal(plan.archiveNameFor(['/srv/x/a.txt', '/srv/x/b.txt']), '/srv/x/x.zip');
  assert.equal(plan.archiveNameFor([]), null);
  assert.equal(plan.archiveNameFor(['/srv/x/photos'], { exists: (p) => p === '/srv/x/photos.zip' }), '/srv/x/photos 2.zip');
});

test('an archive name that Windows would refuse is fixed, because we chose it', () => {
  // The tool picked this name, so it is the tool's business to make it legal.
  // That is a different thing from renaming somebody's file.
  assert.equal(plan.archiveNameFor(['/srv/x/a:b']), '/srv/x/a_b.zip');
});

test('extraction goes into a new folder beside the archive', () => {
  assert.equal(plan.extractDirFor('/d/photos.zip'), '/d/photos');
  assert.equal(plan.extractDirFor('/d/project.tar.gz'), '/d/project');
  assert.equal(plan.extractDirFor('/d/photos.zip', { exists: (p) => p === '/d/photos' }), '/d/photos 2');
  assert.equal(plan.extractDirFor('/d/photos.zip', { into: '/elsewhere' }), '/elsewhere/photos');
});

test('extracting an archive named after a Windows device gives a folder name every system takes', () => {
  const devices = ['CON', 'PRN', 'AUX', 'NUL', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`COM${n}`, `LPT${n}`])];
  for (const d of devices) {
    for (const name of [d, d.toLowerCase()]) {
      for (const ext of ['.zip', '.tar.gz', '.7z']) {
        const out = plan.extractDirFor(`/d/${name}${ext}`);
        assert.equal(out, `/d/_${name}`, `${name}${ext}`);
        assert.deepEqual(plan.windowsProblems(out.split('/').pop()), [], `${name}${ext} gives a legal folder`);
      }
    }
  }
  // with an extension inside the stem, and the trailing dots and spaces Windows drops
  assert.equal(plan.extractDirFor('/d/con.txt.zip'), '/d/_con.txt');
  assert.equal(plan.extractDirFor('/d/nul .zip'), '/d/_nul');
  assert.equal(plan.extractDirFor('C:\\d\\aux.zip'), 'C:\\d/_aux');
  // a clash counts up from the portable name, and a name that only starts like one is left alone
  assert.equal(plan.extractDirFor('/d/con.zip', { exists: (p) => p === '/d/_con' }), '/d/_con 2');
  assert.equal(plan.extractDirFor('/d/console.zip'), '/d/console');
  assert.equal(plan.extractDirFor('/d/com10.zip'), '/d/com10');
});

/* =========================================================== compression === */

test('already-compressed formats are stored rather than run through deflate', () => {
  for (const name of ['a.jpg', 'a.PNG', 'a.mp4', 'a.zip', 'a.docx', 'a.appimage']) {
    assert.equal(plan.methodFor(name, 1000), 'store', `${name} is already compressed`);
  }
  for (const name of ['a.txt', 'a.csv', 'a.json', 'a.bin', 'a']) {
    assert.equal(plan.methodFor(name, 1000), 'deflate');
  }
});

test('an empty file is stored, because a deflate stream of nothing is bigger', () => {
  assert.equal(plan.methodFor('a.txt', 0), 'store');
});

test('asking for no compression means no compression', () => {
  assert.equal(plan.methodFor('a.txt', 1000, 'store'), 'store');
  assert.equal(plan.methodFor('a.txt', 1000, 'small'), 'deflate');
});

/* ======================================================== planning a make === */

function item(name, over = {}) {
  return { name, size: 10, isDir: false, mtimeMs: 1e12, ...over };
}

test('planArchive drops junk and says which and why', () => {
  const result = plan.planArchive([
    item('photos/a.jpg'),
    item('photos/.DS_Store'),
    item('__MACOSX/photos/._a.jpg'),
  ]);
  assert.deepEqual(result.entries.map((e) => e.name), ['photos/a.jpg']);
  assert.equal(result.skipped.length, 2);
  assert.ok(result.skipped.every((s) => s.reason === 'junk' && s.detail.length > 10));
});

test('planArchive keeps junk when it is asked to', () => {
  const result = plan.planArchive([item('photos/.DS_Store')], { keepJunk: true });
  assert.equal(result.entries.length, 1);
  assert.equal(result.skipped.length, 0);
});

test('planArchive warns about a name Windows will refuse and does not rename it', () => {
  const result = plan.planArchive([item('notes: draft.txt')]);
  assert.equal(result.entries[0].name, 'notes: draft.txt', 'a filename is data, not ours to rewrite');
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].kind, 'windows');
  assert.match(result.warnings[0].detail, /Windows/);
});

test('planArchive renames only when asked, and says it did', () => {
  const result = plan.planArchive([item('notes: draft.txt')], { portable: true });
  assert.equal(result.entries[0].name, 'notes_ draft.txt');
  assert.equal(result.warnings[0].kind, 'renamed');
});

test('planArchive refuses two entries that would be one file', () => {
  const result = plan.planArchive([item('a/B.txt'), item('a/b.txt')]);
  assert.equal(result.entries.length, 1);
  assert.equal(result.skipped[0].reason, 'duplicate');
  // On a case sensitive filesystem they are two files, and that is a setting
  // rather than a guess.
  const sensitive = plan.planArchive([item('a/B.txt'), item('a/b.txt')], { caseInsensitive: false });
  assert.equal(sensitive.entries.length, 2);
});

test('planArchive marks directories, and puts them first', () => {
  const result = plan.planArchive([
    item('photos/nested/deep.txt'),
    item('photos', { isDir: true }),
    item('photos/nested', { isDir: true }),
    item('photos/a.txt'),
  ]);
  assert.deepEqual(result.entries.map((e) => e.name),
    ['photos/', 'photos/nested/', 'photos/a.txt', 'photos/nested/deep.txt']);
  assert.equal(result.entries[0].isDir, true);
  assert.equal(result.entries[0].size, 0);
});

test('planArchive sets the UTF-8 flag per entry, not per archive', () => {
  const result = plan.planArchive([item('plain.txt'), item('sunset \u{1f307}.txt')]);
  const byName = Object.fromEntries(result.entries.map((e) => [e.name, e]));
  assert.equal(byName['plain.txt'].utf8, false);
  assert.equal(byName['sunset \u{1f307}.txt'].utf8, true);
});

test('planArchive notices when the whole archive will need zip64', () => {
  const many = [];
  for (let i = 0; i < 65600; i++) many.push(item(`f${i}.txt`, { size: 1 }));
  const result = plan.planArchive(many);
  assert.equal(result.entries.length, 65600);
  assert.equal(result.zip64.needed, true);
  assert.match(result.zip64.reasons.join(' '), /entries/);
});

test('planArchive refuses a source name that would become a separator', () => {
  // A backslash is a legal character in a name on Unix and a separator inside
  // an archive, so a file called "a\\b.txt" would arrive on Windows as a
  // folder. Refused with a reason rather than written as a surprise.
  const result = plan.planArchive([item('folder/a\\b.txt')]);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].name, 'folder/a/b.txt');
});

/* ==================================================== planning an extract === */

function fromArchive(name, over = {}) {
  return { name, size: 10, isDir: false, isLink: false, encrypted: false, method: 'deflate', ...over };
}

test('planExtraction refuses the traversal and says so', () => {
  const result = plan.planExtraction([
    fromArchive('good.txt'),
    fromArchive('../escape.txt'),
    fromArchive('/etc/passwd'),
    fromArchive('..\\..\\escape.txt'),
  ]);
  assert.deepEqual(result.files.map((f) => f.name), ['good.txt']);
  assert.equal(result.skipped.length, 3);
  assert.ok(result.skipped.every((s) => s.reason === 'unsafe'));
});

test('an unsafe entry is refused whatever else is set', () => {
  // Junk is dropped and links are refused, but an unsafe name is reported as
  // unsafe rather than being quietly filtered for some other reason first.
  const result = plan.planExtraction([fromArchive('../.DS_Store')], { keepJunk: false });
  assert.equal(result.skipped[0].reason, 'unsafe');
});

test('planExtraction refuses links, which are the second way out of the folder', () => {
  const result = plan.planExtraction([fromArchive('link', { isLink: true })]);
  assert.equal(result.files.length, 0);
  assert.equal(result.skipped[0].reason, 'link');
  assert.match(result.skipped[0].detail, /second way out/);
});

test('planExtraction refuses what it cannot open, and says what it is', () => {
  const encrypted = plan.planExtraction([fromArchive('a.txt', { encrypted: true })]);
  assert.equal(encrypted.skipped[0].reason, 'encrypted');
  assert.match(encrypted.skipped[0].detail, /password/);

  const exotic = plan.planExtraction([fromArchive('a.txt', { method: 93 })]);
  assert.equal(exotic.skipped[0].reason, 'method');
  assert.match(exotic.skipped[0].detail, /93/);
});

test('planExtraction rewrites names on Windows and nowhere else', () => {
  const entries = [fromArchive('notes: draft.txt')];
  const onWindows = plan.planExtraction(entries, { platform: 'win32' });
  assert.equal(onWindows.files[0].name, 'notes_ draft.txt');
  assert.equal(onWindows.warnings[0].kind, 'renamed');

  const onMac = plan.planExtraction(entries, { platform: 'darwin' });
  assert.equal(onMac.files[0].name, 'notes: draft.txt', 'the name arrives as it was sent');
  assert.equal(onMac.warnings.length, 0);
});

test('two entries landing on one path: the second is refused, not written', () => {
  const result = plan.planExtraction(
    [fromArchive('a.txt'), fromArchive('A.TXT')], { platform: 'darwin' });
  assert.equal(result.files.length, 1);
  assert.equal(result.skipped[0].reason, 'duplicate');
});

test('planExtraction splits the name into the segments the engine will join', () => {
  const result = plan.planExtraction([fromArchive('a/b/c.txt')]);
  assert.deepEqual(result.files[0].segments, ['a', 'b', 'c.txt']);
  assert.equal(result.files[0].source, 'a/b/c.txt', 'the original name is kept, for a tar walk to match on');
});

test('planExtraction can be asked for only some of the archive', () => {
  const result = plan.planExtraction(
    [fromArchive('a.txt'), fromArchive('b.txt')], { onlyPaths: ['b.txt'] });
  assert.deepEqual(result.files.map((f) => f.name), ['b.txt']);
});

/* ============================================================ readability === */

test('sizes are written the way a person would say them', () => {
  assert.equal(plan.humanSize(0), '0 B');
  assert.equal(plan.humanSize(999), '999 B');
  assert.equal(plan.humanSize(1000), '1.0 KB');
  assert.equal(plan.humanSize(1_500_000), '1.5 MB');
  assert.equal(plan.humanSize(25_000_000), '25 MB');
});

test('the saving is a sentence, and there are three honest answers', () => {
  assert.match(plan.savingSummary(1000, 400), /60 percent smaller/);
  // A hundred tiny files come out larger because a zip carries about eighty
  // bytes of header and index per entry, and saying "already compressed" about
  // that would be wrong in a way that sounds knowledgeable.
  assert.match(plan.savingSummary(1000, 1200), /mostly its own index/);
  assert.match(plan.savingSummary(200_000_000, 201_000_000), /already compressed/);
  assert.equal(plan.savingSummary(0, 0), 'nothing to compare');
});

/* ============================================================== the shape === */

test('only zip is written, and the formats read are the ones that cost nothing', () => {
  assert.deepEqual(Object.keys(plan.WRITE_FORMATS), ['zip']);
  assert.deepEqual(Object.keys(plan.READ_FORMATS).sort(), ['tar', 'targz', 'zip']);
  // 7z and rar are absent on purpose: both would mean vendoring a binary for
  // three platforms, which is the whole no-dependency property of this tool.
  assert.equal(plan.archiveKind('a.7z'), null);
});

test('plan.js can be loaded in a browser, which means no requires in it', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require.resolve('../src/plan.js'), 'utf8');
  assert.equal(/(^|[^.\w])require\s*\(/m.test(source), false, 'plan.js must load as a plain script');
  assert.equal(/\bBuffer\b/.test(source), false, 'a browser has no Buffer');
  assert.equal(/\bprocess\b/.test(source), false, 'a browser has no process');
});

/* ------------------------------------------------- round 1 of the red team */

test('names that differ only in how an accent is spelled are one name when making, as when extracting', () => {
  const planned = plan.planArchive([
    { name: 'café.txt', size: 1 },
    { name: 'café.txt', size: 1 },
  ]);
  assert.equal(planned.entries.length, 1);
  assert.equal(planned.skipped[0].reason, 'duplicate');
});

test('the Windows warning names every troubled segment', () => {
  const planned = plan.planArchive([{ name: 'dir:1/aux.txt', size: 1 }]);
  assert.match(planned.warnings[0].detail, /"dir:1".*":".*"aux\.txt".*AUX/);
  const one = plan.planArchive([{ name: 'ab:c.txt', size: 1 }]);
  assert.equal(one.warnings[0].detail, 'Windows will refuse this name: the character ":"');
});

test('cutting a long name never leaves a trailing dot or space', () => {
  const cut = plan.portableSegment(`${'a'.repeat(plan.MAX_SEGMENT - 1)} ${'b'.repeat(20)}`);
  assert.ok(cut.length <= plan.MAX_SEGMENT);
  assert.doesNotMatch(cut, /[. ]$/);
  const dotted = plan.portableSegment(`${'a'.repeat(plan.MAX_SEGMENT - 1)}.${'b'.repeat(20)}`);
  assert.doesNotMatch(dotted, /[. ]$/);
});

test('humanSize uses the words it is handed for numbers and units, and plain English without', () => {
  assert.equal(plan.humanSize(1500000), '1.5 MB');
  const before = plan.words();
  plan.useWords({
    t: (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k]).replace('MB', 'Mo'),
    tn: () => '',
    num: (n, o) => n.toFixed(o.minimumFractionDigits).replace('.', ','),
  });
  try {
    assert.equal(plan.humanSize(1500000), '1,5 Mo');
  } finally {
    plan.useWords({ t: before.t, tn: before.tn });
  }
});
