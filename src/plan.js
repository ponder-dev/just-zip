'use strict';

/*
 * Every decision Just Zip makes, and nothing else.
 *
 * What an entry inside an archive is allowed to be called, where it is allowed
 * to land on disk, which entries are junk somebody else's operating system put
 * there, whether a name will survive the trip to Windows, whether the archive
 * needs zip64, and which file it is safe to write to. Pure functions over
 * plain objects and arrays: no zlib, no filesystem, no Electron, no DOM.
 *
 * The one thing this tool has to get right is not compression. It is whether
 * the archive opens cleanly on a machine that is not the one that made it, and
 * whether an archive from somewhere else can be opened here without it writing
 * where it was not invited. Both of those are decisions rather than work, so
 * both of them are in this file and are tested directly.
 *
 * The most important function here is entryPath(). An archive entry named
 * "../../etc/something" is an old, real and still effective attack, and the
 * only defence is a reader that refuses it out loud. Nothing in the engine may
 * turn an entry name into a path except through that function.
 *
 * It is deliberately loadable two ways, as a CommonJS module in node and as a
 * plain <script> in the renderer, which is why there are no requires anywhere
 * in it and why the export at the bottom is guarded. There are also no Buffers
 * in it, because a browser has none: byte work here takes and returns arrays
 * of numbers.
 */

/* ------------------------------------------------------------------- words */

/*
 * The sentences this file and the engine say to a person go through
 * planWords.t and planWords.tn, so the window can have them in its language.
 * Until someone hands over other words they are the English, filled in
 * exactly as a template string would be, which is what the command line
 * prints: it stays English on purpose (its output is read by scripts and
 * assistants), so it never calls useWords and its output does not change by a
 * byte.
 *
 * The main side calls plan.useWords(words) with its kit language, so what it
 * sends the window is translated; the window, where this file is a separate
 * script, calls plan.useWords(Kit). Named planWords rather than words because
 * in the window this file shares one top level scope with the page's scripts.
 */
const englishFill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
let planWords = {
  t: (source, vars) => englishFill(source, vars),   // strings: passes on
  tn: (n, one, other, vars = {}) => englishFill(n === 1 ? one : other, Object.assign({ n: String(n) }, vars)),
};

/** Hand over the words to say things in: { t, tn }, as Kit and kit/lang.cjs give them. */
function useWords(w) {
  if (w && typeof w.t === 'function' && typeof w.tn === 'function') planWords = { t: w.t, tn: w.tn, num: typeof w.num === 'function' ? w.num : null };
  return planWords;
}

/** The words in use now, for the engine, which says things through the same hook. */
function wordsInUse() {
  return planWords;
}

/* ------------------------------------------------------------------ limits */

/*
 * The three ceilings in the ZIP container, all of them from a format designed
 * when a floppy disk was the unit of storage.
 *
 * A writer that quietly ignores them does not fail. It produces a file that
 * looks finished, opens, lists its contents, and is truncated or wrong. That
 * silence is the reason these are constants with names rather than literals
 * buried in the writer.
 */
const U32_MAX = 0xffffffff;   // any size or offset field in the classic record
const U16_MAX = 0xffff;       // the entry count in the end of central directory

/*
 * The margin below 4GB at which an entry is written as zip64 anyway.
 *
 * Deflate can expand incompressible input by roughly five bytes per 32KB
 * block, so a file just under the limit can compress to just over it. The
 * local header is written before the compressed size is known, so the choice
 * has to be made from the uncompressed size alone. 64KB of headroom is far
 * more than the worst case and costs 20 bytes on an entry that is already 4GB.
 */
const ZIP64_MARGIN = 0x10000;
const ZIP64_ENTRY_LIMIT = U32_MAX - ZIP64_MARGIN;

/*
 * How long a name is allowed to be. The ZIP field is 16 bit, so 65535 is the
 * format's own answer, but nothing on any real filesystem accepts a path that
 * long and an entry claiming one is either broken or hostile.
 */
const MAX_NAME = 4096;
const MAX_SEGMENT = 255;

/* -------------------------------------------------------------- formats */

/*
 * Written: zip, and only zip.
 *
 * Everything opens a zip with no extra software: Finder, Windows Explorer, and
 * every Linux desktop. A tar.gz needs a third party tool on Windows, which
 * makes it exactly the wrong answer for a tool whose one job is the archive
 * opening on somebody else's machine.
 */
const WRITE_FORMATS = { zip: { ext: '.zip', label: 'Zip archive' } };

/*
 * Read: zip and tar.gz, because both cost nothing beyond node's own zlib, and
 * because a tar.gz is what arrives every time somebody downloads a release
 * from GitHub.
 *
 * Not 7z and not rar. Both are common, and both would mean vendoring a binary
 * for each of three platforms, which is the whole no-dependency property of
 * this tool spent on two formats the sender chose rather than the recipient.
 */
const READ_FORMATS = {
  zip: { label: 'Zip archive', extensions: ['.zip'] },
  targz: { label: 'Gzipped tar archive', extensions: ['.tar.gz', '.tgz'] },
  tar: { label: 'Tar archive', extensions: ['.tar'] },
};

/* -------------------------------------------------------------- compression */

/*
 * The four settings, and the honest description of each.
 *
 * "store" exists because it is genuinely the right answer sometimes: a folder
 * of video, or an archive of archives, spends minutes of processor time to get
 * a fraction of a percent, and that time is not free on a laptop.
 */
const LEVELS = {
  store: { label: 'No compression, fastest', level: 0 },
  fast: { label: 'Light, quick', level: 1 },
  normal: { label: 'Normal', level: 6 },
  small: { label: 'Smallest, slowest', level: 9 },
};
const DEFAULT_LEVEL = 'normal';

/*
 * Extensions whose contents are already compressed. Deflate is run over them
 * anyway by most tools, achieves nothing measurable, and costs the whole file
 * being read through a compressor.
 *
 * This is a heuristic on the name, which is the only thing available before
 * the file is opened. Being wrong costs a few percent on one file, so the list
 * is deliberately conservative: formats that are definitely already packed.
 */
const PRECOMPRESSED = [
  '.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.avif',
  '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wma',
  '.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv',
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.lz4',
  '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.epub', '.jar',
  '.dmg', '.appimage', '.woff', '.woff2',
];

/* ------------------------------------------------------------------- junk */

/*
 * What one operating system leaves behind and every other one has to look at.
 *
 * This is the single most visible half of the job. A zip made in the Finder
 * carries a parallel __MACOSX tree of AppleDouble files, one per real file,
 * plus a .DS_Store per folder. On the other end that is either clutter or, in
 * a folder view that hides nothing, a set of mysterious duplicates beginning
 * with "._". Windows returns the favour with Thumbs.db and desktop.ini.
 *
 * None of it is the sender's data, none of it means anything on the machine it
 * arrives at, and all of it is dropped by default in both directions. The
 * option to keep it exists because "why is this archive missing a file" is a
 * worse failure than clutter, and the answer has to be findable.
 */
const JUNK_NAMES = [
  '.DS_Store', '.localized', 'Thumbs.db', 'ehthumbs.db', 'desktop.ini',
];
const JUNK_DIRS = [
  '__MACOSX', '.Spotlight-V100', '.Trashes', '.TemporaryItems',
  '.fseventsd', '.DocumentRevisions-V100', '$RECYCLE.BIN',
  'System Volume Information',
];

/** True for a path segment that is somebody's operating system talking. */
function isJunkSegment(segment) {
  if (!segment) return false;
  for (const name of JUNK_NAMES) if (segment.toLowerCase() === name.toLowerCase()) return true;
  for (const dir of JUNK_DIRS) if (segment.toLowerCase() === dir.toLowerCase()) return true;
  // AppleDouble sidecars. "._" then a real filename, one per file, and they
  // are the ones that show up as duplicates on a machine that does not hide
  // them. Guarded against a file genuinely called "._", which is not one.
  if (segment.startsWith('._') && segment.length > 2) return true;
  return false;
}

/** True if any part of this entry name is junk, so the whole entry goes. */
function isJunk(name) {
  return String(name || '').split(/[/\\]/).some(isJunkSegment);
}

/* ------------------------------------------------------- names on Windows */

/*
 * Characters and names that are legal on a Mac or on Linux and are refused
 * outright by Windows. An archive made here carrying any of them is not
 * awkward on the other end, it is unextractable, and the person receiving it
 * gets an error naming a file rather than an explanation.
 *
 * The reserved device names are the surprising half. CON, PRN, AUX, NUL, the
 * COM and LPT series: reserved with any extension, so "aux.txt" is refused as
 * firmly as "aux", and they are still reserved on Windows 11.
 */
const WINDOWS_ILLEGAL = ['<', '>', ':', '"', '|', '?', '*'];
const WINDOWS_RESERVED = [
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
  // COM0 and LPT0 are in Microsoft's list but Windows' own path parser lets
  // them through. The superscript digits and the console names it does not.
  'COM\u00b9', 'COM\u00b2', 'COM\u00b3', 'LPT\u00b9', 'LPT\u00b2', 'LPT\u00b3',
  'CONIN$', 'CONOUT$',
];

/*
 * The device name is what is left once Windows has dropped trailing dots and
 * spaces and anything after the first dot, so "nul " and "CON .txt" are as
 * reserved as "nul" and "con.txt". Testing the stem before that strip misses
 * them.
 */
function reservedStem(segment) {
  const stem = String(segment).replace(/[. ]+$/, '').split('.')[0].replace(/ +$/, '').toUpperCase();
  return WINDOWS_RESERVED.includes(stem) ? stem : null;
}

/**
 * Is the name a path ends in a Windows device name? Used on -o, where an
 * entry name's rename is no help: the bytes of an archive written to "con" go
 * to the console and Node reports success, so the tool would print a path to
 * a file that does not exist. Both separators are split on, on every
 * platform, because a script written on a Mac may be run on Windows. Named
 * and shaped like Just Caption's, so the tools stay alike.
 */
function isDeviceName(outPath) {
  if (typeof outPath !== 'string') return false;
  return reservedStem(outPath.split(/[\\/]/).pop()) !== null;
}

/**
 * What is wrong with one path segment, from Windows' point of view.
 * Returns an array of short reasons, empty when the segment is fine.
 */
function windowsProblems(segment) {
  const found = [];
  const seg = String(segment == null ? '' : segment);
  const bad = WINDOWS_ILLEGAL.filter((ch) => seg.includes(ch));
  if (bad.length) found.push(planWords.t('the character {chars}', { chars: bad.map((c) => `"${c}"`).reduce((first, second) => planWords.t('{first} and {second}', { first, second })) }));
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(seg)) found.push(planWords.t('a control character'));
  const stem = reservedStem(seg);
  if (stem) found.push(planWords.t('the reserved device name {name}', { name: stem }));
  if (/[. ]$/.test(seg)) found.push(planWords.t('a trailing dot or space, which Windows silently drops'));
  return found;
}

/** Every segment of an entry name that Windows would refuse, with the reason. */
function windowsTrouble(name) {
  const out = [];
  for (const segment of String(name || '').split('/')) {
    if (!segment) continue;
    const problems = windowsProblems(segment);
    if (problems.length) out.push({ segment, problems });
  }
  return out;
}

/**
 * The same segment, made legal everywhere.
 *
 * Only ever used where the alternative is a file that cannot be written at
 * all: extracting onto Windows, or when the person making the archive asks for
 * it. A name is data, and rewriting somebody's filename without being asked is
 * its own kind of damage, so this is never the quiet default.
 */
function portableSegment(segment) {
  let out = String(segment == null ? '' : segment);
  for (const ch of WINDOWS_ILLEGAL) out = out.split(ch).join('_');
  // eslint-disable-next-line no-control-regex
  out = out.replace(/[\u0000-\u001f]/g, '_');
  out = out.replace(/[. ]+$/, '');
  if (reservedStem(out)) out = `_${out}`;
  if (!out) out = '_';
  if (out.length > MAX_SEGMENT) {
    // Keep the extension, because it is what decides whether the file opens.
    const dot = out.lastIndexOf('.');
    const ext = dot > 0 && out.length - dot <= 12 ? out.slice(dot) : '';
    out = out.slice(0, MAX_SEGMENT - ext.length) + ext;
    // The cut can land just after a dot or a space, which Windows would drop,
    // leaving a name that differs from the one planned.
    out = out.replace(/[. ]+$/, '');
    if (!out) out = '_';
  }
  return out;
}

/** The whole entry name, made legal everywhere, segment by segment. */
function portableName(name) {
  return String(name || '').split('/').filter(Boolean).map(portableSegment).join('/');
}

/* ------------------------------------------------------- text and encoding */

function isAscii(text) {
  return !/[^\x20-\x7e]/.test(String(text == null ? '' : text));
}

/**
 * Does this name need the UTF-8 flag set on its entry?
 *
 * Bit 11 of the general purpose flags says "this name is UTF-8". Without it a
 * reader is entitled to decode the bytes as CP437, and most do, so an accented
 * letter or an emoji comes out as two or three pieces of line-drawing. Setting
 * the flag costs nothing and is understood by everything current, so the only
 * question is whether the name has anything in it that could be mangled.
 */
function needsUtf8(name) {
  return !isAscii(name);
}

/*
 * The upper half of code page 437, for reading archives that did not set the
 * flag above. The lower half is ASCII and is not worth 128 entries of table.
 *
 * This is here rather than in the engine because a browser has no CP437
 * decoder either, and because it is a lookup table with no side effects, which
 * is exactly what this file is for.
 */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒ' +
  'áíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
  '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

/** Bytes to text, the way a reader that has no UTF-8 flag to go on must. */
function decodeCp437(bytes) {
  let out = '';
  for (const b of bytes) {
    const n = b & 0xff;
    out += n < 0x80 ? String.fromCharCode(n) : CP437_HIGH[n - 0x80];
  }
  return out;
}

/* --------------------------------------------------- the traversal refusal */

/*
 * Turning an entry name into a relative path, or refusing to.
 *
 * This is the security boundary of the whole tool, and it is a pure function
 * on purpose: it can be tested exhaustively with no filesystem anywhere near
 * it, and it is the only door between an archive's idea of a name and a path
 * on disk. The engine calls it for every entry and has no second route.
 *
 * What it refuses, and why each one is here rather than assumed impossible:
 *
 *   ../..            the original zip slip. Still works against tools written
 *                    this year, still lands in a config directory.
 *   /etc/passwd      an absolute path. The ZIP specification says entry names
 *                    are relative, so a leading slash is never legitimate.
 *   C:\Windows\...   a drive letter, absolute on Windows and merely a colon
 *                    everywhere else, which is how it gets past a check
 *                    written on a Mac.
 *   C:file           drive relative, which resolves against that drive's
 *                    current directory and is absolute in every way that
 *                    matters.
 *   \\server\share   a UNC path, which is not even on this machine.
 *   a\..\..\b        a backslash separator. The specification says forward
 *                    slash only, so a backslash in an entry name is either a
 *                    broken Windows writer or somebody hoping a check that
 *                    splits on "/" will look at "..\.." and see one segment.
 *   a/./../b         a dot segment mixed in to move the ".." past a check that
 *                    only looks at the first component.
 *   NUL bytes        truncate the name in anything that eventually hands it to
 *                    a C library, so what is checked is not what is opened.
 *
 * Returns { ok: true, path, segments, isDir } or { ok: false, reason },
 * where reason is a sentence that can be shown to a person as it is.
 */
function entryPath(rawName) {
  const raw = String(rawName == null ? '' : rawName);

  if (!raw) return { ok: false, reason: planWords.t('the entry has no name at all') };
  if (raw.length > MAX_NAME) {
    return { ok: false, reason: planWords.t('the name is {length} characters long, which no filesystem will take', { length: raw.length }) };
  }
  if (raw.includes('\u0000')) {
    return { ok: false, reason: planWords.t('the name contains a null byte, so it is not the name it appears to be') };
  }

  // Backslash is treated as a separator rather than as an ordinary character.
  // That is stricter than a Unix filesystem, which would allow it, and it is
  // the right way round: the cost is a rare legitimate name being split, and
  // the alternative is "..\.." arriving as one segment that is not "..".
  const unified = raw.replace(/\\/g, '/');

  if (unified.startsWith('/')) {
    return { ok: false, reason: planWords.t('the name is an absolute path, and an entry may only be relative') };
  }
  if (/^[A-Za-z]:/.test(unified)) {
    return { ok: false, reason: planWords.t('the name starts with a drive letter, which points outside the folder entirely') };
  }

  const isDir = /\/$/.test(unified);
  const segments = [];
  for (const part of unified.split('/')) {
    if (part === '' || part === '.') continue;   // "a//b" and "a/./b" are just "a/b"
    if (part === '..') {
      return { ok: false, reason: planWords.t('the name climbs out of the folder with "..", which is how an archive writes over files it was never given') };
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(part)) {
      return { ok: false, reason: planWords.t('the name contains a control character') };
    }
    if (part.length > MAX_SEGMENT) {
      return { ok: false, reason: planWords.t('one part of the name is {length} characters long, and the limit is {limit}', { length: part.length, limit: MAX_SEGMENT }) };
    }
    segments.push(part);
  }

  if (!segments.length) {
    return { ok: false, reason: planWords.t('the name is empty once the separators are taken out') };
  }
  return { ok: true, path: segments.join('/'), segments, isDir };
}

/* ------------------------------------------------------------------ zip64 */

/** An entry this size cannot be described by the classic 32 bit fields. */
function entryNeedsZip64(size) {
  return Number(size) > ZIP64_ENTRY_LIMIT;
}

/**
 * Does the archive as a whole need the zip64 end of central directory?
 *
 * Any one of three things forces it, and the third is the one that gets
 * forgotten: a directory of small files can pass 65535 entries long before it
 * passes 4GB, and an archive written without zip64 at that point reports
 * however many entries are left over after 65536, which reads as a plausible
 * number rather than as an error.
 */
function needsZip64({ entries = 0, largestSize = 0, totalSize = 0, directoryOffset = 0 } = {}) {
  const reasons = [];
  if (entries > U16_MAX) reasons.push(planWords.t('{entries} entries, and the classic record counts to {limit}', { entries, limit: U16_MAX }));
  if (entryNeedsZip64(largestSize)) reasons.push(planWords.t('one entry is over 4GB'));
  if (Number(totalSize) > ZIP64_ENTRY_LIMIT) reasons.push(planWords.t('the archive is over 4GB'));
  if (Number(directoryOffset) > ZIP64_ENTRY_LIMIT) reasons.push(planWords.t('the central directory starts past 4GB'));
  return { needed: reasons.length > 0, reasons };
}

/* --------------------------------------------------------------- MS-DOS time */

/*
 * The ZIP timestamp: local time, two seconds of resolution, and a year that
 * starts at 1980 because the format is older than most of the files put in it.
 *
 * Clamped rather than thrown, because a file with a broken mtime is a thing
 * that happens, and refusing to archive it would be a worse answer than
 * writing the earliest date the format can hold. The engine writes the real
 * time as well, in an extended timestamp extra field, so nothing is lost.
 */
function dosDateTime(msEpoch) {
  const when = new Date(Number.isFinite(Number(msEpoch)) ? Number(msEpoch) : Date.now());
  let year = when.getFullYear();
  if (!Number.isFinite(year)) year = 1980;
  if (year < 1980) return { date: (1 << 5) | 1, time: 0, clamped: true };   // 1980-01-01 00:00
  if (year > 2107) return { date: (127 << 9) | (12 << 5) | 31, time: (23 << 11) | (59 << 5) | 29, clamped: true };
  return {
    date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
    time: (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1),
    clamped: false,
  };
}

/** The other direction, for reading. Returns milliseconds since the epoch. */
function fromDosDateTime(date, time) {
  const d = Number(date) & 0xffff;
  const t = Number(time) & 0xffff;
  return new Date(
    1980 + ((d >> 9) & 0x7f), ((d >> 5) & 0x0f) - 1, (d & 0x1f) || 1,
    (t >> 11) & 0x1f, (t >> 5) & 0x3f, (t & 0x1f) * 2,
  ).getTime();
}

/* ----------------------------------------------------------- naming files */

function baseName(p) {
  const parts = String(p || '').split(/[/\\]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function dirName(p) {
  const text = String(p || '');
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  if (cut < 0) return '.';
  return cut === 0 ? text.slice(0, 1) : text.slice(0, cut);
}

/**
 * The name without its extension, where ".tar.gz" counts as one extension.
 *
 * Getting this wrong is how an archive called "project.tar.gz" extracts into a
 * folder called "project.tar", which is not wrong enough to be noticed and not
 * right enough to be useful.
 */
function stem(name) {
  const text = baseName(name);
  const lower = text.toLowerCase();
  for (const format of Object.values(READ_FORMATS)) {
    for (const ext of format.extensions) {
      if (lower.endsWith(ext) && lower.length > ext.length) return text.slice(0, -ext.length);
    }
  }
  const dot = text.lastIndexOf('.');
  return dot > 0 ? text.slice(0, dot) : text;
}

/** Which reader, from the name. Null when it is not something we read. */
function archiveKind(name) {
  const lower = baseName(name).toLowerCase();
  // Longest extension first, so ".tar.gz" is not read as ".gz".
  const candidates = [];
  for (const [kind, format] of Object.entries(READ_FORMATS)) {
    for (const ext of format.extensions) candidates.push({ kind, ext });
  }
  candidates.sort((a, b) => b.ext.length - a.ext.length);
  for (const c of candidates) if (lower.endsWith(c.ext)) return c.kind;
  return null;
}

/**
 * A path that is not already taken, by adding " 2" and counting up, the one
 * clash style every tool in the family uses (CONTRACT.md section 6).
 *
 * `exists` is passed in rather than looked up, so this stays pure and the
 * tests can describe any filesystem they like. The extension is kept on the
 * end, because "photos.zip 2" is a file Windows will not open and
 * "photos 2.zip" is one it will.
 *
 * Nothing in this tool ever writes to a path this did not hand back. An
 * original is the one thing that cannot be recreated.
 */
function freePath(dir, name, exists, { extension = null } = {}) {
  const join = (n) => (dir === '.' || dir === '' ? n : `${dir}/${n}`);
  const ext = extension !== null ? extension : (() => {
    const lower = name.toLowerCase();
    for (const format of Object.values(READ_FORMATS)) {
      for (const e of format.extensions) if (lower.endsWith(e)) return name.slice(-e.length);
    }
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot) : '';
  })();
  const base = ext ? name.slice(0, name.length - ext.length) : name;

  if (!exists(join(name))) return join(name);
  for (let n = 2; n < 10000; n++) {
    const candidate = join(`${base} ${n}${ext}`);
    if (!exists(candidate)) return candidate;
  }
  throw new Error(planWords.t('there are already thousands of files called {name} here', { name: base }));
}

/**
 * What to call the archive, given what is going into it.
 *
 * One folder gives the archive the folder's name, which is what everybody
 * expects and what the Finder does. One file does the same with its stem. More
 * than one thing has no obvious name, so it gets the name of the folder they
 * are sitting in, and "Archive" only when even that is not available.
 */
function archiveNameFor(inputs, { exists = () => false, dir = null } = {}) {
  const list = (Array.isArray(inputs) ? inputs : [inputs]).filter(Boolean);
  if (!list.length) return null;

  const first = list[0];
  const where = dir !== null ? dir : dirName(first);
  let name;
  if (list.length === 1) name = stem(baseName(first)) || 'Archive';
  else name = baseName(where) || 'Archive';
  if (name === '.' || name === '..' || name === '/') name = 'Archive';

  return freePath(where, `${portableSegment(name)}.zip`, exists, { extension: '.zip' });
}

/**
 * Where to extract to: a new folder beside the archive, named after it.
 *
 * Beside, never over, and never into the folder the archive is sitting in
 * either. An archive that turns out to hold forty loose files should not spray
 * them across a Downloads folder, and the only way to know whether it does is
 * to have already extracted it.
 */
function extractDirFor(archivePath, { exists = () => false, into = null } = {}) {
  const where = into !== null ? into : dirName(archivePath);
  // The tool picks this name, so it makes it legal everywhere, as it does an
  // archive's: con.zip would otherwise extract into a folder called "con",
  // which Windows refuses (and which a Mac or Linux disk carries to Windows).
  const name = portableSegment(stem(baseName(archivePath)) || 'Archive');
  return freePath(where, name, exists, { extension: '' });
}

/* ---------------------------------------------------- planning an archive */

/**
 * Which compression method one entry gets.
 *
 * Empty files and directories are stored because there is nothing to compress
 * and a deflate stream of nothing is larger than nothing. Already-compressed
 * formats are stored because the alternative is reading the whole file to save
 * a fraction of a percent.
 */
function methodFor(name, size, level = DEFAULT_LEVEL) {
  if (LEVELS[level] && LEVELS[level].level === 0) return 'store';
  if (!Number(size)) return 'store';
  const lower = baseName(name).toLowerCase();
  for (const ext of PRECOMPRESSED) if (lower.endsWith(ext)) return 'store';
  return 'deflate';
}

/**
 * Turn a list of things found on disk into the list of entries to write.
 *
 * Takes items of { name, size, isDir, mtimeMs, executable, source }, where
 * `name` is already relative to the root of the archive and uses forward
 * slashes, and `source` is whatever the engine wants to hand back to itself.
 * Nothing here touches a disk.
 *
 * Returns { entries, skipped, warnings, zip64 }. The skipped and the warnings
 * are as much the product as the entries are: an archive that quietly dropped
 * something is the failure this tool exists to prevent, so every decision it
 * makes about somebody's files comes back with it.
 */
function planArchive(items, options = {}) {
  const {
    keepJunk = false,
    portable = false,
    level = DEFAULT_LEVEL,
    caseInsensitive = true,
  } = options;

  const entries = [];
  const skipped = [];
  const warnings = [];
  const seen = new Map();
  let totalSize = 0;
  let largestSize = 0;

  for (const item of Array.isArray(items) ? items : []) {
    const raw = String(item.name || '').replace(/^[/\\]+/, '');

    if (!keepJunk && isJunk(raw)) {
      skipped.push({ name: raw, reason: 'junk', detail: planWords.t('left behind by an operating system rather than put there on purpose') });
      continue;
    }

    const resolved = entryPath(raw);
    if (!resolved.ok) {
      skipped.push({ name: raw, reason: 'unsafe', detail: resolved.reason });
      continue;
    }

    let name = resolved.path;
    const trouble = windowsTrouble(name);
    if (portable) {
      const fixed = portableName(name);
      if (fixed !== name) {
        warnings.push({ kind: 'renamed', name, detail: planWords.t('renamed to {name} so it can be extracted on Windows', { name: fixed }) });
        name = fixed;
      }
    } else if (trouble.length) {
      // Warn, do not rename. A filename is data, and rewriting somebody's
      // without being asked is its own kind of damage. The warning names the
      // file and the flag that would fix it, so the choice stays theirs.
      warnings.push({
        kind: 'windows',
        name,
        // Every troubled segment is said, so fixing the first one does not
        // leave a name that is still refused for a reason nobody was told.
        detail: planWords.t('Windows will refuse this name: {problems}', {
          problems: trouble.length === 1
            ? trouble[0].problems.join(', ')
            : trouble.map((t) => `"${t.segment}": ${t.problems.join(', ')}`).join('; '),
        }),
      });
    }

    const isDir = Boolean(item.isDir);
    // NFC as well as case, as extraction does on a Mac or Windows: an archive
    // holding both spellings of a name would otherwise lose one of them there.
    const key = caseInsensitive ? name.normalize('NFC').toLowerCase() : name;
    if (seen.has(key)) {
      skipped.push({ name, reason: 'duplicate', detail: planWords.t('there is already an entry called {name}', { name: seen.get(key) }) });
      continue;
    }
    seen.set(key, name);

    const size = isDir ? 0 : Math.max(0, Number(item.size) || 0);
    totalSize += size;
    largestSize = Math.max(largestSize, size);

    entries.push({
      name: isDir ? `${name}/` : name,
      path: name,
      isDir,
      size,
      mtimeMs: Number(item.mtimeMs) || Date.now(),
      executable: Boolean(item.executable),
      utf8: needsUtf8(name),
      method: isDir ? 'store' : methodFor(name, size, level),
      source: item.source === undefined ? item.name : item.source,
    });
  }

  // Directories first, then files, each in name order. A reader that creates
  // things in the order it finds them then never has to make a folder it was
  // not told about, and a listing reads the way the folder does.
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  const zip64 = needsZip64({ entries: entries.length, largestSize, totalSize });
  return { entries, skipped, warnings, totalSize, largestSize, zip64 };
}

/* -------------------------------------------------- planning an extraction */

/**
 * Turn what was read out of an archive into what may be written to disk.
 *
 * Takes entries of { name, size, isDir, isLink, encrypted, method }, and
 * decides for each one whether it is written, and under what name. Every
 * refusal comes back with a sentence saying why, because "42 files extracted"
 * when the archive held 43 is exactly the silence this tool exists to break.
 *
 * `platform` decides whether names are rewritten. On Windows they have to be,
 * because the alternative is a file that cannot be created at all. Anywhere
 * else the name arrives as it was sent.
 */
function planExtraction(entries, options = {}) {
  const {
    keepJunk = false,
    platform = 'linux',
    caseInsensitive = platform === 'darwin' || platform === 'win32',
    onlyPaths = null,
  } = options;

  const files = [];
  const skipped = [];
  const warnings = [];
  const seen = new Map();
  const wanted = onlyPaths ? new Set(onlyPaths) : null;

  for (const entry of Array.isArray(entries) ? entries : []) {
    const raw = String(entry.name == null ? '' : entry.name);

    // Refused first, before anything else has a chance to be clever about the
    // name. An unsafe entry is not junk and is not a duplicate, it is an
    // attempt, and it is reported as one however the other flags are set.
    const resolved = entryPath(raw);
    if (!resolved.ok) {
      skipped.push({ name: raw, reason: 'unsafe', detail: resolved.reason });
      continue;
    }

    if (entry.encrypted) {
      skipped.push({ name: resolved.path, reason: 'encrypted', detail: planWords.t('this entry is password protected, and this tool does not handle passwords') });
      continue;
    }
    if (entry.isLink) {
      // A symlink inside an archive is a second way to write outside the
      // folder: extract "link -> /etc", then extract "link/passwd". Refused
      // rather than resolved, because there is no version of following it that
      // is safe and no ordinary archive that needs it.
      skipped.push({ name: resolved.path, reason: 'link', detail: planWords.t('this entry is a link rather than a file, and a link is a second way out of the folder') });
      continue;
    }
    if (entry.special) {
      skipped.push({ name: resolved.path, reason: 'special', detail: planWords.t('this entry is a device, pipe or other special tar member (type {type}), not a file this tool can write', { type: entry.tarType || '?' }) });
      continue;
    }
    if (entry.method && entry.method !== 'store' && entry.method !== 'deflate') {
      skipped.push({ name: resolved.path, reason: 'method', detail: planWords.t('this entry uses compression method {method}, which needs software this tool does not carry', { method: entry.method }) });
      continue;
    }
    if (!keepJunk && isJunk(resolved.path)) {
      skipped.push({ name: resolved.path, reason: 'junk', detail: planWords.t('left behind by an operating system rather than put there on purpose') });
      continue;
    }
    if (wanted && !wanted.has(resolved.path)) continue;

    let name = resolved.path;
    if (platform === 'win32') {
      const fixed = portableName(name);
      if (fixed !== name) {
        warnings.push({ kind: 'renamed', name, detail: planWords.t('written as {name}, because Windows will not take the name it was given', { name: fixed }) });
        name = fixed;
      }
    }

    // NFC as well as case: macOS stores a name as given but treats the NFC and
    // NFD spellings of it as one file, so without this the second open fails
    // and the whole extraction is rolled back.
    const key = caseInsensitive ? name.normalize('NFC').toLowerCase() : name;
    if (seen.has(key)) {
      // Two entries landing on one path is either a broken writer or somebody
      // hoping the second write lands on the first file. Neither is extracted.
      skipped.push({ name, reason: 'duplicate', detail: planWords.t('another entry already writes to {name}', { name: seen.get(key) }) });
      continue;
    }
    seen.set(key, name);

    files.push({
      name,
      source: raw,
      isDir: Boolean(entry.isDir) || resolved.isDir,
      size: Math.max(0, Number(entry.size) || 0),
      segments: name.split('/'),
      entry,
    });
  }

  return { files, skipped, warnings };
}

/**
 * The entries of an archive for the listing (the window's and `list`), each
 * marked with what Unpack will do to it when it will not write it as it is:
 * `planned` is planExtraction of the same entries. Every entry it does not
 * write is in `skipped`, in the same order, so the two are walked together
 * rather than matched by name, which two spellings of one name would defeat.
 */
function markEntries(entries, planned) {
  const written = new Set(planned.files.map((file) => file.entry));
  let next = 0;
  return entries.map((entry) => {
    const skip = written.has(entry) ? null : planned.skipped[next++];
    return {
      name: entry.name, size: entry.size, isDir: entry.isDir,
      safe: entryPath(entry.name).ok,
      refusal: skip && skip.reason !== 'junk' ? { reason: skip.reason, detail: skip.detail } : null,
    };
  });
}

/**
 * A last check, in terms of real paths rather than entry names.
 *
 * entryPath() has already refused everything it can see. This is the same
 * question asked again after the join, in the engine's own vocabulary, because
 * the two checks fail differently: a bug in one is not a bug in the other, and
 * the cost of asking twice is a string comparison per file.
 */
function isInside(root, candidate) {
  const clean = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const base = clean(root);
  const target = clean(candidate);
  if (!base) return false;
  if (target === base) return true;
  return target.startsWith(`${base}/`);
}

/* ------------------------------------------------------------ readability */

/** A size a person can read, in the units they would say out loud. */
function humanSize(bytes) {
  const n = Number(bytes) || 0;
  // With a words object that formats numbers (the window), the number and the
  // unit go through it; without one (the command line) the output is the
  // plain English it always was.
  const num = (v, digits) => (planWords.num
    ? planWords.num(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : (digits ? v.toFixed(digits) : String(v)));
  if (n < 1000) return planWords.t('{n} B', { n: num(n, 0) });
  let value = n / 1000;
  let unit = 0;
  while (value >= 1000 && unit < 3) { value /= 1000; unit++; }
  const shown = value < 10 ? num(Number(value.toFixed(1)), 1) : num(Math.round(value), 0);
  if (unit === 0) return planWords.t('{n} KB', { n: shown });
  if (unit === 1) return planWords.t('{n} MB', { n: shown });
  if (unit === 2) return planWords.t('{n} GB', { n: shown });
  return planWords.t('{n} TB', { n: shown });
}

/**
 * How much smaller the archive came out, as a sentence rather than a ratio.
 *
 * There are three honest answers and only one of them is "smaller". An archive
 * of photos or video is not smaller because the content is already packed, and
 * an archive of a handful of tiny files is not smaller because a zip carries
 * about eighty bytes of header and index per entry. Reporting either of those
 * as a failure to compress would be wrong, and reporting the second as "already
 * compressed" would be wrong in a way that sounds knowledgeable.
 */
const INDEX_OVERHEAD_MATTERS = 64 * 1024;

function savingSummary(originalBytes, archiveBytes) {
  const before = Number(originalBytes) || 0;
  const after = Number(archiveBytes) || 0;
  if (!before) return planWords.t('nothing to compare');
  const percent = Math.round((1 - after / before) * 100);
  if (percent > 0) return planWords.t('{after}, down from {before}, {percent} percent smaller', { after: humanSize(after), before: humanSize(before), percent });
  if (before < INDEX_OVERHEAD_MATTERS) {
    return planWords.t('{after}, more than the {before} of the files themselves: an archive of small files is mostly its own index', { after: humanSize(after), before: humanSize(before) });
  }
  return planWords.t('{after}, which is no smaller: this content is already compressed', { after: humanSize(after) });
}

/* --------------------------------------------------------------- exports */

/*
 * Named rather than called "api", because in the renderer this file is a plain
 * <script> sharing one top level scope with app.js. Two scripts declaring
 * const api is a SyntaxError, and the only symptom is a page that comes up
 * blank with one line in a console nobody is looking at.
 */
const justzipPlan = {
  // limits and tables
  U32_MAX, U16_MAX, ZIP64_ENTRY_LIMIT, MAX_NAME, MAX_SEGMENT,
  WRITE_FORMATS, READ_FORMATS, LEVELS, DEFAULT_LEVEL, PRECOMPRESSED,
  JUNK_NAMES, JUNK_DIRS, WINDOWS_ILLEGAL, WINDOWS_RESERVED,

  // the decisions
  entryPath, isInside,
  isJunk, isJunkSegment,
  windowsProblems, windowsTrouble, portableSegment, portableName, isDeviceName,
  isAscii, needsUtf8, decodeCp437,
  entryNeedsZip64, needsZip64,
  dosDateTime, fromDosDateTime,
  baseName, dirName, stem, archiveKind, freePath,
  archiveNameFor, extractDirFor,
  methodFor, planArchive, planExtraction, markEntries,
  humanSize, savingSummary,

  // the words it says things in (see the top)
  useWords, words: wordsInUse,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = justzipPlan;
} else if (typeof window !== 'undefined') {
  window.justzipPlan = justzipPlan;
}
