'use strict';

/*
 * Reading and writing archives, with nothing underneath but node itself.
 *
 * There is no vendored binary here and no runtime dependency of any kind. The
 * ZIP container is a few short records, node carries zlib and a CRC, and tar
 * is 512 byte headers, so the whole of this tool is standard library. That is
 * unusual in this family, where every other tool ships an encoder or a decoder
 * of somebody else's, and it is worth saying plainly: Just Zip has no
 * THIRD-PARTY component beyond Electron itself, which the app links and the
 * command line does not.
 *
 * Knows nothing about Electron, so everything below can be driven from a plain
 * node script and the command line is a wrapper rather than a second
 * implementation.
 *
 * The file is split along the line that matters for testing:
 *
 *   the record builders   pure. localHeader(), centralHeader(), endRecords().
 *                         Given an entry description they return the exact
 *                         bytes, with no file open anywhere. Every byte this
 *                         tool writes into a container comes out of these
 *                         three, which is why they can be pinned down with
 *                         golden tests rather than by opening the result and
 *                         hoping.
 *
 *   scan()                impure. Walks a directory.
 *   writeZip()            impure. Streams, patches, renames into place.
 *   readArchive()         impure. Opens and parses.
 *   extract()             impure. Creates files, and refuses to create most of
 *                         the interesting ones.
 *
 * Two rules hold throughout, and neither is negotiable.
 *
 * Sources are only ever read. The archive is written to a temporary name
 * beside itself and renamed into place at the end, so an interrupted run
 * cannot leave a half archive where a good one was, and never lands on a path
 * that already holds something.
 *
 * Nothing is extracted anywhere except under the folder that was asked for.
 * Every entry name goes through plan.entryPath(), which refuses "..", absolute
 * paths, drive letters and the rest, and then the joined path is checked again
 * against the destination in the engine's own terms. Two checks, because a bug
 * in one is not a bug in the other and the second one costs a string compare.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');
const { Transform, Writable, PassThrough, Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const plan = require('./plan.js');
// What the engine says to a person goes through plan's words, so the window
// gets it in its language and the command line keeps its English (src/plan.js).
const words = () => plan.words();

const U32 = 0xffffffff;
const U16 = 0xffff;
const WRAP = 2 ** 32;          // what a 4 byte field starts again at

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

// The end of central directory record is 22 bytes plus a comment of up to
// 65535, so it can begin no earlier than this far from the end of the file.
const EOCD_SEARCH = 22 + U16;

// A central directory larger than this is not an archive anyone made on
// purpose. Refused rather than read into memory, because the alternative is
// the process being killed by the operating system with no explanation.
const MAX_DIRECTORY_BYTES = 512 * 1024 * 1024;

const CHUNK = 1 << 18;   // 256KB, big enough that the syscalls stop mattering

/* ------------------------------------------------------------------- CRC */

/*
 * Node has had zlib.crc32 since 22.2, which is the one in the .nvmrc, and it
 * is the C implementation rather than a loop in JavaScript. The table below is
 * the fallback for anything older, so the module still loads and still gives
 * the right answer on a Node that predates it. Both are tested against the
 * same known values.
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32Slow(buf, seed = 0) {
  let c = ~seed;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (~c) >>> 0;
}

const crc32 = typeof zlib.crc32 === 'function'
  ? (buf, seed = 0) => zlib.crc32(buf, seed) >>> 0
  : crc32Slow;

/* ------------------------------------------------------ the record builders */

/*
 * Everything from here to the next banner is pure. No file is opened, nothing
 * is awaited, and the same entry description always produces the same bytes.
 */

/**
 * The extra fields for one entry.
 *
 * Two of them, and each earns its place.
 *
 * 0x0001 is zip64, which carries the sizes and the offset as 64 bit numbers
 * when the classic 32 bit fields are set to their all-ones sentinel. In a
 * local header the specification requires both sizes together, which is why
 * the decision has to be taken from the uncompressed size before the entry is
 * written and cannot wait until the compressed size is known.
 *
 * 0x5455 is the extended timestamp, which carries the real modification time
 * in UTC seconds. The MS-DOS date in the header proper has two second
 * resolution, no timezone, and no year before 1980, so without this an archive
 * loses the time of every file in it. Omitted where the time does not fit in
 * the signed 32 bit seconds the field holds, rather than written wrong.
 */
function entryExtra(entry, where) {
  const parts = [];

  if (where === 'local' && entry.zip64) {
    const b = Buffer.alloc(20);
    b.writeUInt16LE(0x0001, 0);
    b.writeUInt16LE(16, 2);
    b.writeBigUInt64LE(BigInt(entry.size || 0), 4);           // uncompressed
    b.writeBigUInt64LE(BigInt(entry.compressedSize || 0), 12); // compressed
    parts.push(b);
  }

  if (where === 'central') {
    const fields = [];
    if (Number(entry.size) > U32) fields.push(BigInt(entry.size));
    if (Number(entry.compressedSize) > U32) fields.push(BigInt(entry.compressedSize));
    if (Number(entry.offset) > U32) fields.push(BigInt(entry.offset));
    if (fields.length) {
      const b = Buffer.alloc(4 + fields.length * 8);
      b.writeUInt16LE(0x0001, 0);
      b.writeUInt16LE(fields.length * 8, 2);
      fields.forEach((value, i) => b.writeBigUInt64LE(value, 4 + i * 8));
      parts.push(b);
    }
  }

  const seconds = Math.floor(Number(entry.mtimeMs || 0) / 1000);
  if (Number.isSafeInteger(seconds) && seconds > -2147483648 && seconds < 2147483647) {
    const b = Buffer.alloc(9);
    b.writeUInt16LE(0x5455, 0);
    b.writeUInt16LE(5, 2);
    b.writeUInt8(0x01, 4);          // only the modification time is present
    b.writeInt32LE(seconds, 5);
    parts.push(b);
  }

  return Buffer.concat(parts);
}

/*
 * Unix permissions, written into the high half of the external attributes, and
 * the DOS directory bit written into the low half.
 *
 * The mode is normalised rather than copied. Whatever a file happens to be on
 * this machine, what travels is readable by its owner and its group, writable
 * by its owner, and executable only if it already was. Carrying real modes
 * across means carrying somebody's group-writable home directory into an
 * archive they send to a stranger, which is not information anyone meant to
 * publish.
 */
function externalAttributes(entry) {
  const mode = entry.isDir ? 0o40755 : (entry.executable ? 0o100755 : 0o100644);
  return mode * 0x10000 + (entry.isDir ? 0x10 : 0);
}

function generalFlags(entry) {
  return entry.utf8 ? 0x800 : 0;
}

function methodCode(method) {
  return method === 'deflate' ? 8 : 0;
}

/** The local file header, exactly as it goes on the front of the data. */
function localHeader(entry) {
  const name = Buffer.from(entry.name, 'utf8');
  const extra = entryExtra(entry, 'local');
  const dos = plan.dosDateTime(entry.mtimeMs);
  const out = Buffer.alloc(30 + name.length + extra.length);

  out.writeUInt32LE(SIG_LOCAL, 0);
  out.writeUInt16LE(entry.zip64 ? 45 : 20, 4);
  out.writeUInt16LE(generalFlags(entry), 6);
  out.writeUInt16LE(methodCode(entry.method), 8);
  out.writeUInt16LE(dos.time, 10);
  out.writeUInt16LE(dos.date, 12);
  out.writeUInt32LE((entry.crc || 0) >>> 0, 14);
  out.writeUInt32LE(entry.zip64 ? U32 : Math.min(U32, entry.compressedSize || 0), 18);
  out.writeUInt32LE(entry.zip64 ? U32 : Math.min(U32, entry.size || 0), 22);
  out.writeUInt16LE(name.length, 26);
  out.writeUInt16LE(extra.length, 28);
  name.copy(out, 30);
  extra.copy(out, 30 + name.length);
  return out;
}

/**
 * Where the three fields that are not known until the data has been written
 * live, relative to the start of the local header.
 *
 * The header goes down before the file is read, because streaming it twice to
 * learn the sizes first would double the work on every archive to serve the
 * one in a thousand written to a pipe. So the header is patched afterwards,
 * and this is the one place that knows where the holes are.
 */
function patchOffsets(entry) {
  const nameLength = Buffer.byteLength(entry.name, 'utf8');
  const spots = { crc: 14, compressed: 18, uncompressed: 22, wide: null };
  if (entry.zip64) {
    // The zip64 extra field is written first, so it starts immediately after
    // the name, and its two 64 bit values sit at a known place inside it.
    const extraStart = 30 + nameLength;
    spots.wide = { uncompressed: extraStart + 4, compressed: extraStart + 12 };
  }
  return spots;
}

/** The central directory record for one entry, written after all the data. */
function centralHeader(entry) {
  const name = Buffer.from(entry.name, 'utf8');
  const extra = entryExtra(entry, 'central');
  const dos = plan.dosDateTime(entry.mtimeMs);
  const out = Buffer.alloc(46 + name.length + extra.length);

  out.writeUInt32LE(SIG_CENTRAL, 0);
  // Made by unix, so the permissions in the external attributes are read as
  // permissions rather than as MS-DOS file attributes.
  out.writeUInt16LE((3 << 8) | 45, 4);
  out.writeUInt16LE(entry.zip64 || Number(entry.size) > U32 ? 45 : 20, 6);
  out.writeUInt16LE(generalFlags(entry), 8);
  out.writeUInt16LE(methodCode(entry.method), 10);
  out.writeUInt16LE(dos.time, 12);
  out.writeUInt16LE(dos.date, 14);
  out.writeUInt32LE((entry.crc || 0) >>> 0, 16);
  out.writeUInt32LE(Math.min(U32, entry.compressedSize || 0), 20);
  out.writeUInt32LE(Math.min(U32, entry.size || 0), 24);
  out.writeUInt16LE(name.length, 28);
  out.writeUInt16LE(extra.length, 30);
  out.writeUInt16LE(0, 32);                       // no comment
  out.writeUInt16LE(0, 34);                       // one disk, and it is this one
  out.writeUInt16LE(0, 36);                       // nothing is marked as text
  out.writeUInt32LE(externalAttributes(entry), 38);
  out.writeUInt32LE(Math.min(U32, entry.offset || 0), 42);
  name.copy(out, 46);
  extra.copy(out, 46 + name.length);
  return out;
}

/**
 * Everything after the last central directory record.
 *
 * When any of the three ceilings is passed this is a zip64 end of central
 * directory, a locator pointing back at it, and then a classic record holding
 * all-ones sentinels so that a reader which has never heard of zip64 fails
 * visibly rather than reading a plausible wrong number. When none of them is
 * passed it is the classic record alone, because a zip64 record on a small
 * archive is understood by everything current and by not quite everything.
 */
function endRecords({ count, size, offset }) {
  const wide = count > U16 || size > U32 || offset > U32;
  const parts = [];

  if (wide) {
    const z = Buffer.alloc(56);
    z.writeUInt32LE(SIG_ZIP64_EOCD, 0);
    z.writeBigUInt64LE(BigInt(56 - 12), 4);       // the size of what follows
    z.writeUInt16LE((3 << 8) | 45, 12);
    z.writeUInt16LE(45, 14);
    z.writeUInt32LE(0, 16);
    z.writeUInt32LE(0, 20);
    z.writeBigUInt64LE(BigInt(count), 24);
    z.writeBigUInt64LE(BigInt(count), 32);
    z.writeBigUInt64LE(BigInt(size), 40);
    z.writeBigUInt64LE(BigInt(offset), 48);
    parts.push(z);

    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
    locator.writeUInt32LE(0, 4);
    locator.writeBigUInt64LE(BigInt(offset + size), 8);   // where the record above starts
    locator.writeUInt32LE(1, 16);
    parts.push(locator);
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Math.min(U16, count), 8);
  eocd.writeUInt16LE(Math.min(U16, count), 10);
  eocd.writeUInt32LE(Math.min(U32, size), 12);
  eocd.writeUInt32LE(Math.min(U32, offset), 16);
  eocd.writeUInt16LE(0, 20);
  parts.push(eocd);

  return { buffer: Buffer.concat(parts), zip64: wide };
}

/* ------------------------------------------------------------- the doing */

/** A handle the caller can cancel through. */
function control() {
  return {
    stream: null,
    cancelled: false,
    cancel() {
      this.cancelled = true;
      if (this.stream) this.stream.destroy(new Error('cancelled'));
    },
  };
}

class Cancelled extends Error {
  constructor() { super('cancelled'); this.cancelled = true; }
}

async function writeAllAt(fd, buffer, position) {
  let written = 0;
  while (written < buffer.length) {
    const { bytesWritten } = await fd.write(buffer, written, buffer.length - written, position + written);
    if (!bytesWritten) throw new Error(words().t('the disk accepted no bytes, so it is probably full'));
    written += bytesWritten;
  }
  return written;
}

async function readAllAt(fd, length, position) {
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fd.read(buffer, got, length - got, position + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  if (got < length) throw new Error(words().t('the file ended earlier than its own records say it should, so it is truncated'));
  return buffer;
}

/* --------------------------------------------------------------- scanning */

/*
 * What is actually on disk, as the flat list of entries the archive will hold.
 *
 * The top level name is kept, so zipping a folder called "photos" produces
 * "photos/a.jpg" rather than "a.jpg". Anything else surprises the person on
 * the other end, who opens the archive expecting a folder and gets forty loose
 * files in whatever they were looking at.
 *
 * Symbolic links are recorded and not followed. Following them would let an
 * archive of a folder quietly contain files from anywhere else on the machine,
 * and a loop of two links pointing at each other would never finish.
 */
/** Why a file could not be opened, in words, without repeating its whole path. */
function whyUnreadable(err) {
  if (err.code === 'EACCES' || err.code === 'EPERM') return words().t('you do not have permission to read it');
  if (err.code === 'EBUSY') return words().t('another program has it open');
  if (err.code === 'ENOENT') return words().t('it went away while the folder was being read');
  if (err.code === 'ENOTDIR') return words().t('something that is not a folder is in the way');
  return err.code ? words().t('it could not be opened ({code})', { code: err.code }) : words().t('it could not be opened');
}

/** Why something could not be written, in words, without its whole path. */
function whyUnwritable(err) {
  if (err.code === 'EACCES' || err.code === 'EPERM') return words().t('you do not have permission to write there');
  if (err.code === 'ENOSPC') return words().t('the disk is full');
  if (err.code === 'EROFS') return words().t('that place is read only');
  if (err.code === 'ENOTDIR') return words().t('something that is not a folder is in the way');
  if (err.code === 'ENAMETOOLONG') return words().t('the name is too long for this disk');
  return err.code ? words().t('it could not be written ({code})', { code: err.code }) : words().t('it could not be written');
}

async function scan(paths, { keepJunk = false, exclude = [] } = {}) {
  const items = [];
  const skipped = [];
  const excluded = new Set(exclude.map((p) => path.resolve(p)));

  async function walk(absolute, relative) {
    if (excluded.has(absolute)) {
      skipped.push({ name: relative, reason: 'self', detail: words().t('this is the archive being written') });
      return;
    }
    let stat;
    try {
      stat = await fsp.lstat(absolute);
    } catch (err) {
      skipped.push({ name: relative, reason: 'unreadable', detail: err.code === 'ENOENT' ? words().t('there is nothing here by that name') : whyUnreadable(err) });
      return;
    }

    if (stat.isSymbolicLink()) {
      skipped.push({ name: relative, reason: 'link', detail: words().t('links are not followed, so what they point at is not silently pulled in') });
      return;
    }
    if (stat.isDirectory()) {
      // Read before it is recorded, so a folder that cannot be listed is left
      // out and named, not written as an empty folder that looks like the real one.
      let children;
      try {
        children = await fsp.readdir(absolute);
      } catch (err) {
        skipped.push({ name: relative, reason: 'unreadable', detail: whyUnreadable(err) });
        return;
      }
      items.push({ name: relative, isDir: true, size: 0, mtimeMs: stat.mtimeMs, source: absolute });
      children.sort();
      for (const child of children) {
        if (!keepJunk && plan.isJunkSegment(child)) {
          skipped.push({ name: `${relative}/${child}`, reason: 'junk', detail: words().t('left behind by an operating system rather than put there on purpose') });
          continue;
        }
        await walk(path.join(absolute, child), `${relative}/${child}`);
      }
      return;
    }
    if (!stat.isFile()) {
      skipped.push({ name: relative, reason: 'special', detail: words().t('this is a device, a socket or a pipe rather than a file') });
      return;
    }
    // Seen is not the same as readable: a file without read permission, or one
    // another program holds open on Windows, is left out and named here, so one
    // such file makes the run partly done (exit 3) instead of failing all of it.
    try {
      const handle = await fsp.open(absolute, 'r');
      await handle.close();
    } catch (err) {
      skipped.push({ name: relative, reason: 'unreadable', detail: whyUnreadable(err) });
      return;
    }
    items.push({
      name: relative,
      isDir: false,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      executable: Boolean(stat.mode & 0o111),
      source: absolute,
    });
  }

  for (const p of Array.isArray(paths) ? paths : [paths]) {
    const absolute = path.resolve(p);
    await walk(absolute, path.basename(absolute));
  }

  return { items, skipped };
}

/* ---------------------------------------------------------------- writing */

/*
 * Where one entry's bytes come from.
 *
 * Usually a file on disk. A Buffer is accepted as well, which is what lets an
 * archive of sixty six thousand entries be built in a test without making
 * sixty six thousand files, and is the only way the entry-count ceiling gets
 * exercised at all.
 */
function sourceStream(entry) {
  const from = entry.data !== undefined ? entry.data : entry.source;
  if (typeof from !== 'string') {
    const through = new PassThrough();
    through.end(Buffer.isBuffer(from) ? from : Buffer.from(from || ''));
    return through;
  }
  return fs.createReadStream(from, { highWaterMark: CHUNK });
}

/** Counts the bytes going in and keeps the running CRC of them. */
function tally(state, onBytes) {
  return new Transform({
    transform(chunk, _enc, done) {
      state.crc = crc32(chunk, state.crc);
      state.size += chunk.length;
      if (onBytes) onBytes(chunk.length);
      done(null, chunk);
    },
  });
}

/** Writes whatever it is given at a running position in an open file. */
function fileSink(fd, start, state) {
  let position = start;
  return new Writable({
    highWaterMark: CHUNK,
    write(chunk, _enc, done) {
      writeAllAt(fd, chunk, position).then(() => {
        position += chunk.length;
        state.compressedSize += chunk.length;
        done();
      }, done);
    },
  });
}

/**
 * Write one entry's data at `offset`, returning what the header did not know.
 *
 * The file is read once. It goes through a counter, which is where the CRC and
 * the real size come from, then through deflate if the entry is being
 * compressed, and then straight into the output at the right place.
 */
async function writeEntryData(fd, offset, entry, level, ctl, onBytes) {
  const state = { crc: 0, size: 0, compressedSize: 0 };
  const stages = [sourceStream(entry), tally(state, onBytes)];
  if (entry.method === 'deflate') stages.push(zlib.createDeflateRaw({ level }));
  stages.push(fileSink(fd, offset, state));

  if (ctl) ctl.stream = stages[0];
  try {
    await pipeline(stages);
  } finally {
    if (ctl) ctl.stream = null;
  }
  if (ctl && ctl.cancelled) throw new Cancelled();

  /*
   * Deflate is allowed to make a file bigger, and on already random data it
   * reliably does. Storing it instead would mean writing the entry twice, so
   * the honest thing is to notice and say so rather than to pretend: this is
   * counted and reported, and plan.methodFor already keeps the common causes
   * out of the compressor in the first place.
   */
  return state;
}

/** A write that failed, said in words with the folder it was for, not the raw error. */
function writeFailure(err, target) {
  return Object.assign(
    new Error(words().t('{name} cannot be written: {reason}', { name: path.basename(target), reason: whyUnwritable(err) })),
    { code: 'failed' },
  );
}

/**
 * Make an archive.
 *
 * `entries` is what plan.planArchive() handed back. `out` is where the archive
 * should end up, and it must not already exist: the temporary file is created
 * with the exclusive flag and the rename at the end is checked, so there is no
 * window in which this overwrites anything.
 */
async function writeZip(entries, out, options = {}) {
  const {
    level = plan.DEFAULT_LEVEL,
    onProgress = () => {},
    ctl = null,
  } = options;

  const target = path.resolve(out);
  const deflateLevel = (plan.LEVELS[level] || plan.LEVELS[plan.DEFAULT_LEVEL]).level;

  if (fs.existsSync(target)) {
    throw new Error(words().t('{name} is already there, and nothing here writes over a file that exists', { name: path.basename(target) }));
  }
  try {
    await fsp.mkdir(path.dirname(target), { recursive: true });
  } catch (err) {
    throw writeFailure(err, target);
  }

  // Written beside itself under a name nothing else will pick, so an
  // interrupted run leaves a part file rather than a corrupt archive where a
  // good one was, and so a reader watching the folder never sees a half one.
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.part-${process.pid.toString(36)}${Date.now().toString(36)}`,
  );

  const totalBytes = entries.reduce((n, e) => n + (e.size || 0), 0);
  let doneBytes = 0;
  let sizeRead = 0;
  let offset = 0;
  const written = [];
  let fd = null;

  try {
    // 0o666 so the umask decides, as it would for zip or cp. The part file is
    // renamed into place and keeps this mode, and an archive made for someone
    // else is no use in a shared folder or on a server if only its owner can
    // read it.
    try {
      fd = await fsp.open(temporary, 'wx', 0o666);
    } catch (err) {
      throw writeFailure(err, target);
    }

    for (const entry of entries) {
      if (ctl && ctl.cancelled) throw new Cancelled();

      const record = {
        ...entry,
        offset,
        crc: 0,
        compressedSize: 0,
        zip64: plan.entryNeedsZip64(entry.size),
      };

      const header = localHeader(record);
      await writeAllAt(fd, header, offset);
      const dataAt = offset + header.length;

      if (entry.isDir) {
        record.crc = 0;
        record.size = 0;
        record.compressedSize = 0;
        offset = dataAt;
      } else {
        const state = await writeEntryData(fd, dataAt, entry, deflateLevel, ctl, (n) => {
          doneBytes += n;
          onProgress({
            entry: entry.name,
            bytes: doneBytes,
            totalBytes,
            fraction: totalBytes ? Math.min(1, doneBytes / totalBytes) : 1,
          });
        });
        record.crc = state.crc;
        record.size = state.size;
        record.compressedSize = state.compressedSize;
        offset = dataAt + state.compressedSize;
        sizeRead += state.size;

        // zip64 was decided from the size scanned earlier. A file that grew
        // past the old limits since then has a header that cannot describe it,
        // and writing the clamped number would make an archive that reads
        // wrong, so the run stops instead.
        if (!record.zip64 && (state.size >= U32 || state.compressedSize >= U32)) {
          throw new Error(words().t('{name} grew while it was being read, and is now too big for the entry made for it, so nothing was kept', { name: entry.name }));
        }

        // The header went down before any of this was known, so the three
        // fields it left blank are filled in now, in place.
        const spots = patchOffsets(record);
        const patch = Buffer.alloc(12);
        patch.writeUInt32LE(record.crc >>> 0, 0);
        patch.writeUInt32LE(record.zip64 ? U32 : Math.min(U32, record.compressedSize), 4);
        patch.writeUInt32LE(record.zip64 ? U32 : Math.min(U32, record.size), 8);
        await writeAllAt(fd, patch, record.offset + spots.crc);
        if (spots.wide) {
          const wide = Buffer.alloc(16);
          wide.writeBigUInt64LE(BigInt(record.size), 0);
          wide.writeBigUInt64LE(BigInt(record.compressedSize), 8);
          await writeAllAt(fd, wide, record.offset + spots.wide.uncompressed);
        }
      }
      written.push(record);
    }

    if (ctl && ctl.cancelled) throw new Cancelled();
    const directoryOffset = offset;
    const directory = Buffer.concat(written.map(centralHeader));
    await writeAllAt(fd, directory, directoryOffset);

    const end = endRecords({
      count: written.length,
      size: directory.length,
      offset: directoryOffset,
    });
    await writeAllAt(fd, end.buffer, directoryOffset + directory.length);

    // The bytes are on the disk before the name is, so a power cut cannot
    // leave a correctly named archive with nothing in it.
    await fd.sync();
    await fd.close();
    fd = null;

    // 'wx' on the rename target is not a thing, so the check is made again as
    // close to the rename as it can be. The window is small rather than
    // absent, and the alternative is link-then-unlink, which does not work the
    // same way on every filesystem this runs on.
    // The last point where a stop still means no archive: after the rename
    // there is a finished file in place, and it is not this run's to take back.
    if (ctl && ctl.cancelled) throw new Cancelled();
    if (fs.existsSync(target)) {
      throw new Error(words().t('{name} appeared while the archive was being written, and nothing here writes over a file that exists', { name: path.basename(target) }));
    }
    await fsp.rename(temporary, target);

    const stat = await fsp.stat(target);
    return {
      path: target,
      entries: written.length,
      bytes: stat.size,
      // What was actually read, which differs from the scanned total for a
      // file that was written to while it was being zipped.
      originalBytes: sizeRead,
      zip64: end.zip64 || written.some((e) => e.zip64),
      directoryOffset,
    };
  } catch (err) {
    if (fd) await fd.close().catch(() => {});
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw err;
  }
}

/* ---------------------------------------------------------- reading a zip */

/**
 * Names, and the one guess this tool makes.
 *
 * Bit 11 of the general purpose flags means the name is UTF-8. When it is set
 * there is nothing to decide. When it is not, the specification says CP437,
 * and a great many writers ignore that and put UTF-8 there anyway, so a strict
 * CP437 reading turns every archive made by those into line-drawing
 * characters.
 *
 * So: flagged, believe it. Not flagged and pure ASCII, it makes no difference.
 * Not flagged and valid UTF-8, believe that too, because a byte sequence that
 * happens to be valid UTF-8 by accident is vanishingly rare and the failure
 * when the guess is wrong is a wrong character in a name rather than anything
 * unsafe. Otherwise CP437, as written down.
 */
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function decodeName(bytes, flags) {
  if (flags & 0x800) return { name: bytes.toString('utf8'), encoding: 'utf8-flag' };
  let ascii = true;
  for (const b of bytes) if (b > 0x7e || b < 0x20) { ascii = false; break; }
  if (ascii) return { name: bytes.toString('latin1'), encoding: 'ascii' };
  try {
    return { name: strictUtf8.decode(bytes), encoding: 'utf8-guessed' };
  } catch (err) {
    return { name: plan.decodeCp437(Array.from(bytes)), encoding: 'cp437' };
  }
}

/** Pull one extra field out of an extra block, by its id. */
function findExtra(extra, id) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const thisId = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (at + 4 + size > extra.length) break;
    if (thisId === id) return extra.subarray(at + 4, at + 4 + size);
    at += 4 + size;
  }
  return null;
}

async function findEndOfCentralDirectory(fd, fileSize) {
  const length = Math.min(fileSize, EOCD_SEARCH);
  const tail = await readAllAt(fd, length, fileSize - length);
  for (let at = tail.length - 22; at >= 0; at--) {
    if (tail.readUInt32LE(at) !== SIG_EOCD) continue;
    const commentLength = tail.readUInt16LE(at + 20);
    // The comment has to account for exactly the rest of the file, or this is
    // four bytes that happen to look like a signature inside somebody's data.
    if (at + 22 + commentLength !== tail.length) continue;
    return { buffer: tail.subarray(at), offset: fileSize - length + at };
  }
  return null;
}

async function readZipDirectory(fd, fileSize) {
  const found = await findEndOfCentralDirectory(fd, fileSize);
  if (!found) {
    // A cut download loses the end record first, so a file that starts like a
    // zip and has none is almost always one that did not finish. Saying "not a
    // zip" there sends the person looking for the wrong problem.
    const head = fileSize >= 4 ? await readAllAt(fd, 4, 0) : null;
    if (head && head.readUInt32LE(0) === SIG_LOCAL) {
      throw Object.assign(new Error(words().t('this zip ends early: it starts like one, but the record at the end that says what is in it is missing, which usually means the download did not finish')), { code: 'damaged' });
    }
    throw Object.assign(new Error(words().t('this does not look like a zip archive: the record at the end that says what is in it is not there')), { code: 'not-an-archive' });
  }

  let count = found.buffer.readUInt16LE(10);
  let size = found.buffer.readUInt32LE(12);
  let offset = found.buffer.readUInt32LE(16);
  let zip64 = false;

  // Any of the three sentinels means the real numbers are in the zip64 record,
  // which sits behind a 20 byte locator immediately before this one.
  if (count === U16 || size === U32 || offset === U32) {
    const locator = found.offset < 20 ? null : await readAllAt(fd, 20, found.offset - 20);
    if (locator && locator.readUInt32LE(0) === SIG_ZIP64_LOCATOR) {
      const at = Number(locator.readBigUInt64LE(8));
      const record = await readAllAt(fd, 56, at);
      if (record.readUInt32LE(0) !== SIG_ZIP64_EOCD) throw new Error(words().t('the zip64 record is not where the archive says it is'));
      count = Number(record.readBigUInt64LE(32));
      size = Number(record.readBigUInt64LE(40));
      offset = Number(record.readBigUInt64LE(48));
      zip64 = true;
    } else if (size === U32 || offset === U32) {
      // A count of exactly 65535 is allowed to stand with no record behind it.
      if (!locator) throw new Error(words().t('this archive says it is zip64 and the record that would say where is missing'));
      throw new Error(words().t('this archive is over one of the old 4GB limits and was written without the zip64 records that describe it, so part of it cannot be found'));
    }
  }

  // The Mac's own zipper writes no zip64 records: past the old limits each
  // number is cut to its field. The index still ends where the end record starts.
  if (!zip64 && found.offset - size > offset && (found.offset - size - offset) % WRAP === 0) offset = found.offset - size;

  if (size > MAX_DIRECTORY_BYTES) {
    throw new Error(words().t('this archive says its index alone is {size}, which no archive anyone made on purpose has', { size: plan.humanSize(size) }));
  }
  if (offset + size > fileSize) {
    throw new Error(words().t('this archive is truncated: its index starts past the end of the file'));
  }
  return { count, size, offset, zip64 };
}

function parseCentralRecord(buffer, at) {
  if (buffer.readUInt32LE(at) !== SIG_CENTRAL) return null;
  const flags = buffer.readUInt16LE(at + 8);
  const nameLength = buffer.readUInt16LE(at + 28);
  const extraLength = buffer.readUInt16LE(at + 30);
  const commentLength = buffer.readUInt16LE(at + 32);
  const total = 46 + nameLength + extraLength + commentLength;
  if (at + total > buffer.length) return null;

  const nameBytes = buffer.subarray(at + 46, at + 46 + nameLength);
  const extra = buffer.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
  // Writers that leave the UTF-8 flag off keep the real name in a field of its
  // own, good for as long as its checksum still matches the plain one.
  const real = flags & 0x800 ? null : findExtra(extra, 0x7075);
  const decoded = real && real.length > 5 && real[0] === 1 && real.readUInt32LE(1) === crc32(nameBytes)
    ? { name: real.subarray(5).toString('utf8'), encoding: 'utf8-field' }
    : decodeName(nameBytes, flags);

  let size = buffer.readUInt32LE(at + 24);
  let compressedSize = buffer.readUInt32LE(at + 20);
  let offset = buffer.readUInt32LE(at + 42);

  const wide = findExtra(extra, 0x0001);
  if (wide) {
    let cursor = 0;
    if (size === U32 && cursor + 8 <= wide.length) { size = Number(wide.readBigUInt64LE(cursor)); cursor += 8; }
    if (compressedSize === U32 && cursor + 8 <= wide.length) { compressedSize = Number(wide.readBigUInt64LE(cursor)); cursor += 8; }
    if (offset === U32 && cursor + 8 <= wide.length) { offset = Number(wide.readBigUInt64LE(cursor)); cursor += 8; }
  }

  const madeBy = buffer.readUInt16LE(at + 4) >> 8;
  const external = buffer.readUInt32LE(at + 38);
  const unixMode = madeBy === 3 ? (external >>> 16) & 0xffff : 0;
  const method = buffer.readUInt16LE(at + 10);

  let mtimeMs = plan.fromDosDateTime(buffer.readUInt16LE(at + 14), buffer.readUInt16LE(at + 12));
  const stamp = findExtra(extra, 0x5455);
  if (stamp && stamp.length >= 5 && (stamp.readUInt8(0) & 0x01)) {
    mtimeMs = stamp.readInt32LE(1) * 1000;
  }

  return {
    entry: {
      name: decoded.name,
      rawName: nameBytes.toString('latin1'),
      encoding: decoded.encoding,
      size,
      compressedSize,
      offset,
      crc: buffer.readUInt32LE(at + 16),
      method: method === 0 ? 'store' : method === 8 ? 'deflate' : method,
      methodCode: method,
      flags,
      encrypted: Boolean(flags & 0x1),
      utf8: Boolean(flags & 0x800),
      isDir: /[/\\]$/.test(decoded.name) || (unixMode & 0xf000) === 0x4000 || (madeBy !== 3 && (external & 0x10) !== 0),
      isLink: (unixMode & 0xf000) === 0xa000,
      executable: Boolean(unixMode & 0o111),
      mtimeMs,
      zip64: Boolean(wide),
    },
    length: total,
  };
}

/** Everything the central directory says about the archive, and nothing more. */
async function readZip(file) {
  const fd = await fsp.open(file, 'r');
  try {
    const stat = await fd.stat();
    const directory = await readZipDirectory(fd, stat.size);
    const buffer = await readAllAt(fd, directory.size, directory.offset);

    const entries = [];
    let at = 0;
    while (at < buffer.length) {
      const record = parseCentralRecord(buffer, at);
      if (!record) break;
      entries.push(record.entry);
      at += record.length;
    }
    // Without zip64 the count is only what is left over after each 65536.
    const extra = entries.length - directory.count;
    if (directory.zip64 ? extra !== 0 : extra < 0 || extra % (U16 + 1) !== 0) {
      throw new Error(words().t('this archive says it holds {count} entries and its index describes {found}, so it is damaged', { count: directory.count, found: entries.length }));
    }
    if (!directory.zip64) {
      if (stat.size > U32) await findWrappedOffsets(fd, entries, directory.offset);
      // Deflate shrinks by 1032 to 1 at most, so only an entry this large can
      // hold 4GB more than the size written for it.
      for (const entry of entries) {
        if (entry.method === 'deflate' && !entry.zip64 && entry.compressedSize * 1032 >= entry.size + WRAP) entry.wraps = true;
      }
    }
    return {
      kind: 'zip',
      path: path.resolve(file),
      archiveBytes: stat.size,
      zip64: directory.zip64,
      entries,
    };
  } finally {
    await fd.close();
  }
}

/*
 * An archive over 4GB with no zip64 records: each offset and packed size has
 * lost whole multiples of 4GB. The entries lie in the order of the index, so
 * each is the next place from there that holds its header.
 */
async function findWrappedOffsets(fd, entries, end) {
  let from = 0;
  let last = null;
  const widen = (upTo) => {
    if (!last) return;
    while (last.entry.compressedSize + WRAP <= upTo - last.start) last.entry.compressedSize += WRAP;
    if (last.entry.method === 'store') last.entry.size = last.entry.compressedSize;
  };
  for (const entry of entries) {
    const name = Buffer.from(entry.rawName, 'latin1');
    let header = null;
    for (; !header; entry.offset += header ? 0 : WRAP) {
      if (entry.offset + 30 + name.length > end) throw new Error(words().t('the index points at {name} but there is no entry there, so the archive is damaged', { name: entry.name }));
      if (entry.offset < from) continue;
      const found = await readAllAt(fd, 30 + name.length, entry.offset);
      if (found.readUInt32LE(0) === SIG_LOCAL && found.subarray(30).equals(name)) header = found;
    }
    widen(entry.offset);
    last = { entry, start: entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28) };
    from = last.start + entry.compressedSize;
  }
  widen(end);
}

/* The most an entry may hold, and whether that many bytes are all of it. */
const mostBytes = (entry) => (entry.wraps ? entry.size + Math.floor((entry.compressedSize * 1032 - entry.size) / WRAP) * WRAP : entry.size);
const wholeSize = (entry, held) => (entry.wraps ? held % WRAP === entry.size && held <= mostBytes(entry) : held === entry.size);

/**
 * Where one entry's bytes actually begin.
 *
 * The offset in the central directory points at the local header, whose name
 * and extra field can be a different length from the ones in the directory, so
 * the header has to be read rather than assumed. Writers that pad the local
 * extra field exist, and an archive written by one of them extracts as garbage
 * if this is skipped.
 */
async function entryDataOffset(fd, entry) {
  const header = await readAllAt(fd, 30, entry.offset);
  if (header.readUInt32LE(0) !== SIG_LOCAL) {
    throw new Error(words().t('the index points at {name} but there is no entry there, so the archive is damaged', { name: entry.name }));
  }
  return entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
}

/**
 * A readable stream of one entry's contents, already decompressed.
 *
 * The header is read through the open handle, positionally, and the data comes
 * through a read stream on the path rather than on that handle. One handle
 * shared by many streams has a position, and two entries read from it in the
 * wrong order is the kind of bug that only shows up on the archive somebody
 * actually cared about.
 */
async function openZipEntry(fd, file, entry) {
  const start = await entryDataOffset(fd, entry);

  // An empty file has no bytes, and a read stream given an inclusive end of
  // start - 1 does not mean that: it means one byte. An empty file then comes
  // out one byte long, fails its own checksum, and the whole extraction stops
  // on an archive that is perfectly good. Empty files are ordinary, so this is
  // the first thing the case-by-case reader has to get right.
  if (entry.compressedSize === 0) {
    const nothing = new PassThrough();
    nothing.end();
    return nothing;
  }

  const raw = fs.createReadStream(file, {
    start,
    end: start + entry.compressedSize - 1,
    highWaterMark: CHUNK,
  });
  if (entry.method === 'store') return raw;
  if (entry.method === 'deflate') {
    const inflate = zlib.createInflateRaw();
    raw.on('error', (err) => inflate.destroy(err));
    raw.pipe(inflate);
    return inflate;
  }
  throw new Error(words().t('{name} uses compression method {method}, which needs software this tool does not carry', { name: entry.name, method: entry.methodCode }));
}

/* ---------------------------------------------------------- reading a tar */

/*
 * Tar, because a gzipped one is what arrives from GitHub every time and node
 * already has the gzip half. Reading only: a tar is written by nothing here,
 * because a tar.gz is the wrong thing to send to somebody on Windows and
 * sending it is the failure this tool exists to prevent.
 *
 * The parser handles plain ustar, GNU long names, and pax extended headers,
 * which between them cover everything a release tarball is made with. It reads
 * forward once and never seeks, because a tar has no index: there is nothing
 * at the end saying what is inside, which is the other reason a zip is the
 * better thing to send.
 */
const TAR_BLOCK = 512;

function tarNumber(field) {
  // Base 256 for anything that will not fit in the octal field, which is how
  // a file over 8GB is written. The top bit of the first byte is the marker.
  if (field.length && (field[0] & 0x80)) {
    let value = BigInt(field[0] & 0x7f);
    for (let i = 1; i < field.length; i++) value = (value << 8n) | BigInt(field[i]);
    return Number(value);
  }
  const text = field.toString('latin1').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

function tarString(field) {
  return field.toString('utf8').replace(/\0.*$/, '');
}

function parseTarHeader(block) {
  // A block of nothing is the end of the archive. Two of them, strictly, but
  // one is enough to stop on and some writers only produce one.
  let empty = true;
  for (const b of block) if (b !== 0) { empty = false; break; }
  if (empty) return null;

  const checksumField = tarNumber(block.subarray(148, 156));
  let signed = 0;
  let unsigned = 0;
  for (let i = 0; i < TAR_BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  if (checksumField !== unsigned && checksumField !== signed) {
    throw new Error(words().t('this does not look like a tar archive: the header checksum does not add up'));
  }

  const prefix = tarString(block.subarray(345, 500));
  const name = tarString(block.subarray(0, 100));
  // A zero byte here is the oldest way of saying "an ordinary file", from
  // before the field had names for anything else.
  let type = String.fromCharCode(block[156]);
  if (type === '\u0000' || type === '') type = '0';

  return {
    name: prefix ? `${prefix}/${name}` : name,
    mode: tarNumber(block.subarray(100, 108)),
    size: tarNumber(block.subarray(124, 136)),
    mtimeMs: tarNumber(block.subarray(136, 148)) * 1000,
    type,
    linkname: tarString(block.subarray(157, 257)),
  };
}

/*
 * A pax extended header, which is how a tar carries a name that will not fit
 * in the 100 byte field, or one that is not ASCII.
 *
 * Each record is "<length> <key>=<value>\n", and the length counts BYTES.
 * Parsing this as a string is wrong the moment a name contains anything
 * outside ASCII, because an emoji is one byte per length unit and two
 * characters in JavaScript, so the slice lands mid-record and the next
 * record's length prefix ends up on the end of the filename. That is not
 * hypothetical: it is what the first version of this function did to a folder
 * archived with the system tar, and it is why this one walks the buffer.
 */
function parsePax(block) {
  const bytes = Buffer.isBuffer(block) ? block : Buffer.from(String(block == null ? '' : block), 'utf8');
  const out = {};
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    if (space < 0) break;
    const length = parseInt(bytes.subarray(at, space).toString('latin1'), 10);
    if (!Number.isFinite(length) || length <= 0 || at + length > bytes.length) break;
    const record = bytes.subarray(space + 1, at + length).toString('utf8').replace(/\n$/, '');
    const equals = record.indexOf('=');
    if (equals > 0) out[record.slice(0, equals)] = record.slice(equals + 1);
    at += length;
  }
  return out;
}

/**
 * Walk a tar stream, handing each entry to a visitor.
 *
 * The visitor is given the header and returns either null, meaning skip this
 * one, or an object with write() and end(), which is how extraction sends the
 * bytes straight to a file rather than through memory. A tarball of a virtual
 * machine image is a normal thing to be sent and must not be read into a
 * Buffer to be listed.
 */
async function walkTar(readable, visit) {
  let held = Buffer.alloc(0);
  let sink = null;
  let remaining = 0;
  let padding = 0;
  let longName = null;
  let paxNext = null;
  let collect = null;
  let current = null;
  let headers = 0;
  let total = 0;
  let blank = null;       // where the first block of nothing begins
  let junk = false;       // something after it that is neither nothing nor an entry
  let named = false;      // a header has named an entry that has not come yet

  const finish = async () => {
    if (collect) {
      const held2 = Buffer.concat(collect.chunks);
      if (collect.kind === 'longname') longName = held2.toString('utf8').replace(/\0.*$/, '');
      else if (collect.kind === 'pax') paxNext = parsePax(held2);
      collect = null;
    }
    if (sink) { await sink.end(); sink = null; }
  };

  const broken = () => Object.assign(new Error(words().t('this tar is damaged: an entry header partway through does not read, so the file is cut short or corrupt')), { code: 'damaged' });
  const cutShort = () => Object.assign(new Error(words().t('the archive ends partway through an entry: the file ended earlier than its own records say, which usually means the download did not finish')), { code: 'damaged' });

  for await (const chunk of readable) {
    total += chunk.length;
    held = held.length ? Buffer.concat([held, chunk]) : chunk;

    for (;;) {
      if (remaining > 0) {
        if (!held.length) break;
        const take = Math.min(remaining, held.length);
        const piece = held.subarray(0, take);
        if (collect) collect.chunks.push(Buffer.from(piece));
        else if (sink) await sink.write(piece);
        held = held.subarray(take);
        remaining -= take;
        if (remaining === 0) await finish();
        continue;
      }
      if (padding > 0) {
        const take = Math.min(padding, held.length);
        held = held.subarray(take);
        padding -= take;
        if (padding > 0) break;
        continue;
      }
      if (held.length < TAR_BLOCK) break;

      const block = held.subarray(0, TAR_BLOCK);
      held = held.subarray(TAR_BLOCK);
      let header;
      try {
        header = parseTarHeader(block);
      } catch (err) {
        // The first header failing means this was never a tar. A later one
        // failing means it was, and something broke it.
        if (blank !== null) { junk = true; continue; }
        throw headers === 0
          ? Object.assign(new Error(words().t('this is not a tar archive: it does not start the way a tar does, so it may be text or a web page saved under the wrong name')), { code: 'not-an-archive' })
          : broken();
      }
      // A block of nothing ends the archive, so the rest is read to see that it
      // does: an entry after it means a stretch in the middle was blanked.
      if (blank !== null && header) throw broken();
      if (!header) {
        if (named) throw cutShort();
        if (blank === null) blank = total - held.length - TAR_BLOCK;
        continue;
      }
      headers++;

      remaining = header.size;
      padding = header.size % TAR_BLOCK ? TAR_BLOCK - (header.size % TAR_BLOCK) : 0;

      if (header.type === 'L' || header.type === 'K') {
        collect = { kind: header.type === 'L' ? 'longname' : 'longlink', chunks: [] };
        named = true;
        if (remaining === 0) await finish();
        continue;
      }
      if (header.type === 'x' || header.type === 'g') {
        collect = { kind: 'pax', chunks: [] };
        if (header.type === 'x') named = true;
        if (remaining === 0) await finish();
        continue;
      }

      // GNU tar's -S, old kind (type S) or pax: the data is only the parts that
      // are not empty, so writing it as it stands gives a wrong file.
      if (header.type === 'S' || (paxNext && Object.keys(paxNext).some((key) => key.startsWith('GNU.sparse.')))) {
        const name = (paxNext && (paxNext['GNU.sparse.name'] || paxNext.path)) || longName || header.name;
        throw Object.assign(new Error(words().t('this archive stores {name} with its empty stretches left out, which this does not unpack. Use tar itself', { name })), { code: 'sparse' });
      }

      named = false;
      if (longName) { header.name = longName; longName = null; }
      if (paxNext) {
        if (paxNext.path) header.name = paxNext.path;
        if (paxNext.mtime) header.mtimeMs = Number(paxNext.mtime) * 1000;
        if (paxNext.size) { header.size = Number(paxNext.size); remaining = header.size; padding = header.size % TAR_BLOCK ? TAR_BLOCK - (header.size % TAR_BLOCK) : 0; }
        paxNext = null;
      }

      header.isDir = header.type === '5' || /\/$/.test(header.name);
      header.isLink = header.type === '1' || header.type === '2';
      header.isFile = header.type === '0' || header.type === '\u0000' || header.type === '7';
      current = header.name;

      sink = (await visit(header)) || null;
      if (remaining === 0) await finish();
    }
  }
  // A plain tar has no length of its own to check against, so the only sign of
  // a cut download is a stream that stops inside an entry or inside a header.
  // Without this, a truncated file is extracted short and checked as whole.
  if (remaining > 0 || padding > 0 || (blank === null && held.length)) {
    if (sink) { await sink.end(); sink = null; }
    if (headers === 0) {
      throw Object.assign(new Error(words().t('this is not a tar archive: it is too short to hold even one entry, so it may be text saved under the wrong name')), { code: 'not-an-archive' });
    }
    throw Object.assign(new Error(current && remaining > 0
      ? words().t('the archive ends partway through {name}: the file ended earlier than its own records say, which usually means the download did not finish', { name: current })
      : words().t('the archive ends partway through an entry: the file ended earlier than its own records say, which usually means the download did not finish')),
    { code: 'damaged' });
  }
  if (named) throw cutShort();
  await finish();
  // Nothing but zeros to the end is what a writer leaves: two blocks and the
  // rest of its last record. That is 20 blocks unless it was told another size
  // (tar -b, taken up to 1 MB here), which the length then divides by. More
  // than that is entries that were blanked.
  const blocks = total / TAR_BLOCK;
  const tail = blank === null || junk ? 0 : blocks - blank / TAR_BLOCK;
  let record = Math.max(20, Math.ceil(tail) - 2);
  while (record > 20 && record <= 2048 && blocks % record) record++;
  if (record > 2048) throw broken();
  // False when there is no end marker, so a cut between two entries would not show.
  return { ended: blank !== null };
}

/** How long a gzip header is, or 0 when these bytes do not hold a whole one. */
function gzipHeaderLength(head) {
  if (head.length < 10 || head[0] !== 0x1f || head[1] !== 0x8b || head[2] !== 8 || head[3] & 0xe0) return 0;
  let at = 10;
  if (head[3] & 4) {
    if (at + 2 > head.length) return 0;
    at += 2 + head.readUInt16LE(at);
  }
  for (const flag of [8, 16]) {   // the file's old name, and a comment
    if (!(head[3] & flag)) continue;
    const end = head.indexOf(0, at);
    if (end < 0) return 0;
    at = end + 1;
  }
  if (head[3] & 2) at += 2;
  return at <= head.length ? at : 0;
}

/*
 * What is inside a .gz, member by member, each checked against the checksum and
 * length that end it. Not node's own gunzip: it gives one error both for a cut
 * file and for a whole one with a stray byte after it. Here the end of a member
 * is known, so what follows and does not start another one is left alone, as
 * gzip itself does. The errors carry zlib's codes, which walkTarFile words.
 */
async function* gunzipped(file) {
  const bad = (code) => Object.assign(new Error(code === 'Z_BUF_ERROR' ? 'unexpected end of file' : 'incorrect data check'), { code });
  const fd = await fsp.open(file, 'r');
  let raw = null;
  let inflate = null;
  const read = async (at, length) => { const b = Buffer.alloc(length); return b.subarray(0, (await fd.read(b, 0, length, at)).bytesRead); };
  try {
    const size = (await fd.stat()).size;
    let at = 0;
    do {
      const head = await read(at, Math.min(size - at, CHUNK));
      // Two bytes that start a member, and no whole member after them: it was cut.
      const another = head[0] === 0x1f && head[1] === 0x8b;
      if (at && !another) return;
      const skip = gzipHeaderLength(head);
      if (!skip) throw another ? bad('Z_BUF_ERROR') : Object.assign(new Error('incorrect header check'), { code: 'Z_DATA_ERROR' });
      raw = fs.createReadStream(file, { start: at + skip, highWaterMark: CHUNK });
      const into = zlib.createInflateRaw({ chunkSize: CHUNK });
      inflate = into;
      raw.on('error', (err) => into.destroy(err));
      into.on('error', () => {});   // the loop below hears it; a late write after the end is nobody's
      raw.pipe(into);
      let crc = 0;
      let length = 0;
      for await (const chunk of into) {
        crc = crc32(chunk, crc);
        length += chunk.length;
        yield chunk;
      }
      raw.destroy();
      at += skip + into.bytesWritten;
      const trailer = await read(at, 8);
      if (trailer.length < 8) throw bad('Z_BUF_ERROR');
      if (trailer.readUInt32LE(0) !== crc || trailer.readUInt32LE(4) !== length % 0x100000000) throw bad('Z_DATA_ERROR');
      at += 8;
    } while (at < size);
  } finally {
    // An open archive cannot be moved or deleted on Windows.
    if (inflate) inflate.destroy();
    if (raw) raw.destroy();
    await fd.close();
  }
}

function tarSource(file) {
  if (plan.archiveKind(file) === 'tar') return fs.createReadStream(file, { highWaterMark: CHUNK });
  return Readable.from(gunzipped(file));
}

/**
 * Walk a tar or tar.gz file, with the gzip layer's own words turned into ours.
 *
 * zlib's messages ("incorrect header check", "unexpected end of file") are
 * about its own state, not about the person's file. The first means this is
 * not gzip at all, which is the usual look of a web page or text saved as
 * .tar.gz; the rest mean it was gzip and was cut or corrupted.
 */
async function walkTarFile(file, visit, ctl = null) {
  const source = tarSource(file);
  if (ctl) ctl.stream = source;
  try {
    return await walkTar(source, visit);
  } catch (err) {
    if (typeof err.code === 'string' && err.code.startsWith('Z_')) {
      if (/incorrect header check|unknown compression method/.test(err.message)) {
        throw Object.assign(new Error(words().t('{name} is not a gzip file, so it is not a .tar.gz: it may be text or a web page saved under the wrong name', { name: path.basename(file) })), { code: 'not-an-archive' });
      }
      throw Object.assign(new Error(err.code === 'Z_BUF_ERROR'
        ? words().t('this .tar.gz ends early: the file ended before its compressed data did, which usually means the download did not finish')
        : words().t('the compressed data in this .tar.gz is damaged, so it cannot be read to the end')), { code: 'damaged' });
    }
    throw err;
  } finally {
    if (ctl) ctl.stream = null;
  }
}

/** Everything in a tar, which means reading all of it, because it has no index. */
async function readTar(file) {
  const entries = [];
  const stat = await fsp.stat(file);
  const walked = await walkTarFile(file, (header) => {
    // "tar -cf x.tar ." lists the folder itself, which is the one being unpacked into.
    if (header.isDir && /^\.(\/\.)*\/*$/.test(header.name)) return null;
    entries.push({
      name: header.name.replace(/\/+$/, ''),
      rawName: header.name,
      encoding: 'utf8',
      size: header.isDir ? 0 : header.size,
      compressedSize: null,
      method: 'store',
      methodCode: 0,
      flags: 0,
      encrypted: false,
      utf8: true,
      isDir: header.isDir,
      isLink: header.isLink,
      // Devices, FIFOs, sparse and multi-volume members are not files this can
      // write faithfully, so they are marked and refused by the plan rather
      // than written as empty or garbled ordinary files.
      special: !header.isDir && !header.isLink && !header.isFile,
      tarType: header.type,
      executable: Boolean(header.mode & 0o111),
      mtimeMs: header.mtimeMs,
      zip64: false,
      linkname: header.linkname,
    });
    return null;
  });
  return {
    kind: plan.archiveKind(file) === 'tar' ? 'tar' : 'targz',
    path: path.resolve(file),
    archiveBytes: stat.size,
    zip64: false,
    entries,
    endMarker: walked.ended,
  };
}

/* -------------------------------------------------------------- the front */

/** Read whatever this is, or say why it cannot be read. */
async function readArchive(file) {
  let size;
  try {
    size = (await fsp.stat(file)).size;
  } catch (err) {
    throw unreadableArchive(err, file);
  }
  if (size === 0) {
    throw Object.assign(new Error(words().t('{name} is empty: it has 0 bytes, which usually means the download failed', { name: path.basename(file) })), { code: 'damaged' });
  }
  try {
    return await readArchiveKnownSize(file);
  } catch (err) {
    if (['EACCES', 'EPERM', 'EBUSY', 'ENOENT', 'EISDIR', 'EMFILE', 'ENOTDIR'].includes(err.code)) throw unreadableArchive(err, file);
    throw err;
  }
}

function unreadableArchive(err, file) {
  return Object.assign(new Error(words().t('{name} cannot be read: {reason}', { name: path.basename(file), reason: whyUnreadable(err) })), { code: 'unreadable' });
}

async function readArchiveKnownSize(file) {
  const kind = plan.archiveKind(file);
  if (kind === 'zip') return readZip(file);
  if (kind === 'targz' || kind === 'tar') return readTar(file);

  // Not a name this tool knows. Look at the first bytes rather than refusing
  // on an extension, because a zip renamed to .bin is still a zip and the
  // person holding it has no idea why the tool will not take it.
  const fd = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await fd.read(head, 0, 4, 0);
    if (bytesRead >= 4 && head.readUInt32LE(0) === SIG_LOCAL) return readZip(file);
    if (bytesRead >= 2 && head[0] === 0x1f && head[1] === 0x8b) return readTar(file);
  } finally {
    await fd.close();
  }
  throw Object.assign(new Error(words().t('{name} is not an archive this tool reads. It reads .zip, .tar.gz, .tgz and .tar.', { name: path.basename(file) })), { code: 'not-an-archive' });
}

/* ----------------------------------------------------------- what is wrong */

/**
 * Everything about this archive that would go wrong on somebody else's
 * machine, without extracting it.
 *
 * This is the tool's whole thesis in one function, so it is worth being
 * explicit about what counts: junk that is not the sender's data, names that
 * Windows will refuse outright, names carried without the UTF-8 flag that a
 * strict reader will mangle, entries that climb out of the folder, entries
 * nothing here can decompress, and an entry count or a size that needed zip64.
 */
function inspect(archive, { platform = process.platform } = {}) {
  const notes = [];
  // "1 names cannot exist on Windows" is the sort of line that tells a person
  // the tool was written in a hurry, so counting and grammar go together:
  // every count is said through tn, which picks the form for the number.
  const junk = archive.entries.filter((e) => plan.isJunk(e.name));
  if (junk.length) {
    notes.push({
      kind: 'junk',
      count: junk.length,
      message: words().tn(junk.length,
        '{n} of these is a file an operating system left behind rather than anything that was sent, and it is left out unless you ask for it.',
        '{n} of these are files an operating system left behind rather than anything that was sent, and they are left out unless you ask for them.'),
      examples: junk.slice(0, 5).map((e) => e.name),
    });
  }

  const unsafe = archive.entries.filter((e) => !plan.entryPath(e.name).ok);
  if (unsafe.length) {
    notes.push({
      kind: 'unsafe',
      count: unsafe.length,
      message: words().tn(unsafe.length,
        '{n} entry has a name that points outside the folder it would be extracted into. It is refused.',
        '{n} entries have names that point outside the folder they would be extracted into. They are refused.'),
      examples: unsafe.slice(0, 5).map((e) => `${e.name}: ${plan.entryPath(e.name).reason}`),
    });
  }

  const hostile = archive.entries.filter((e) => plan.windowsTrouble(e.name).length);
  if (hostile.length) {
    notes.push({
      kind: 'windows',
      count: hostile.length,
      message: words().tn(hostile.length,
        '{n} name cannot exist on Windows, and is written under a changed name when extracted there.',
        '{n} names cannot exist on Windows, and are written under changed names when extracted there.'),
      examples: hostile.slice(0, 5).map((e) => e.name),
    });
  }

  const mangled = archive.entries.filter((e) => e.encoding === 'cp437' || (e.encoding === 'utf8-guessed'));
  if (mangled.length) {
    notes.push({
      kind: 'encoding',
      count: mangled.length,
      message: words().tn(mangled.length,
        '{n} name was stored without the flag that says it is UTF-8, so a strict reader shows it as nonsense. Read here as sensibly as it can be.',
        '{n} names were stored without the flag that says it is UTF-8, so a strict reader shows it as nonsense. Read here as sensibly as it can be.'),
      examples: mangled.slice(0, 5).map((e) => e.name),
    });
  }

  const links = archive.entries.filter((e) => e.isLink);
  if (links.length) {
    notes.push({
      kind: 'link',
      count: links.length,
      message: words().tn(links.length,
        '{n} entry is a link rather than a file. A link is a second way out of the folder, so it is not created.',
        '{n} entries are links rather than a file. A link is a second way out of the folder, so it is not created.'),
      examples: links.slice(0, 5).map((e) => e.name),
    });
  }

  const locked = archive.entries.filter((e) => e.encrypted);
  if (locked.length) {
    notes.push({
      kind: 'encrypted',
      count: locked.length,
      message: words().tn(locked.length,
        '{n} entry is password protected, and this tool does not handle passwords.',
        '{n} entries are password protected, and this tool does not handle passwords.'),
      examples: locked.slice(0, 5).map((e) => e.name),
    });
  }

  const foreign = archive.entries.filter((e) => e.method !== 'store' && e.method !== 'deflate');
  if (foreign.length) {
    notes.push({
      kind: 'method',
      count: foreign.length,
      message: words().tn(foreign.length,
        '{n} entry uses a compression method this tool does not carry.',
        '{n} entries use a compression method this tool does not carry.'),
      examples: foreign.slice(0, 5).map((e) => words().t('{name}: method {method}', { name: e.name, method: e.methodCode })),
    });
  }

  if (archive.zip64) notes.push({ kind: 'zip64', count: 1, message: words().t('This archive uses zip64, so it is over one of the old 4GB or 65535 entry limits. Anything current reads it.'), examples: [] });

  return { notes, platform };
}

/**
 * Read every byte of every entry and check it against its own checksum.
 *
 * Nothing is written. This is the answer to "is this archive actually intact",
 * which is a different question from "does it list", and the two come apart
 * exactly when somebody's download was truncated.
 */
async function verify(file, { onProgress = () => {}, ctl = null } = {}) {
  const archive = await readArchive(file);
  const problems = [];
  // Entries this run did not read, with the reason, so "ok" never covers them.
  const unchecked = [];
  let checked = 0;
  let bytes = 0;
  let endMarker;          // a tar only
  const total = archive.entries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0);

  if (archive.kind === 'zip') {
    const fd = await fsp.open(file, 'r');
    try {
      for (const entry of archive.entries) {
        if (ctl && ctl.cancelled) throw new Cancelled();
        if (entry.isDir) continue;
        if (entry.isLink) {
          unchecked.push({ name: entry.name, reason: 'link', detail: words().t('this entry is a link, and a link is not read') });
          continue;
        }
        if (entry.encrypted) {
          unchecked.push({ name: entry.name, reason: 'encrypted', detail: words().t('this entry is password protected, and this tool does not handle passwords') });
          continue;
        }
        if (entry.method !== 'store' && entry.method !== 'deflate') {
          unchecked.push({ name: entry.name, reason: 'method', detail: words().t('compression method {method} is not one this tool carries', { method: entry.methodCode }) });
          continue;
        }
        let crc = 0;
        let size = 0;
        try {
          const stream = await openZipEntry(fd, file, entry);
          if (ctl) ctl.stream = stream;
          for await (const chunk of stream) {
            crc = crc32(chunk, crc);
            size += chunk.length;
            bytes += chunk.length;
            onProgress({ entry: entry.name, bytes, totalBytes: total, fraction: total ? Math.min(1, bytes / total) : 1 });
          }
        } catch (err) {
          if (ctl && ctl.cancelled) throw new Cancelled();
          // zlib's own words are about its state, not about the file.
          problems.push({ name: entry.name, detail: String(err.code).startsWith('Z_') ? words().t('its compressed data is damaged, so it cannot be read') : err.message });
          continue;
        } finally {
          if (ctl) ctl.stream = null;
        }
        if (!wholeSize(entry, size)) problems.push({ name: entry.name, detail: words().t('it says {size} bytes and holds {held}', { size: entry.size, held: size }) });
        else if (crc !== (entry.crc >>> 0)) problems.push({ name: entry.name, detail: words().t('the contents do not match the checksum stored with them') });
        else checked++;
      }
    } finally {
      await fd.close();
    }
  } else {
    // A tar carries no checksum for the contents, only for its headers, which
    // walkTar already verified. Reading it through proves the gzip layer is
    // intact and that no header is malformed, and that is all it can prove.
    const walked = await walkTarFile(file, (header) => {
      if (header.isDir) return null;
      if (header.isLink) {
        unchecked.push({ name: header.name, reason: 'link', detail: words().t('this entry is a link, and a link is not read') });
        return null;
      }
      if (!header.isFile) {
        unchecked.push({ name: header.name, reason: 'special', detail: words().t('this entry is a device, pipe or other special tar member, which has no contents to read') });
        return null;
      }
      checked++;
      return {
        write: (piece) => { bytes += piece.length; onProgress({ entry: header.name, bytes, totalBytes: total, fraction: total ? Math.min(1, bytes / total) : 1 }); },
        end: () => {},
      };
    }, ctl).catch((err) => { throw ctl && ctl.cancelled && !err.cancelled ? new Cancelled() : err; });
    if (ctl && ctl.cancelled) throw new Cancelled();
    endMarker = walked.ended;
  }

  return { ok: problems.length === 0, checked, problems, unchecked, archive, endMarker };
}

/* ------------------------------------------------------------- extracting */

/*
 * The mark a system puts on a downloaded file, so that a program inside it is
 * still asked about before it runs. Unpacking carries the archive's mark to
 * everything it makes. Node cannot set it on a Mac, so the system's own xattr
 * is started, once for many paths rather than once for each.
 */
const QUARANTINE = 'com.apple.quarantine';
const xattr = (args) => new Promise((resolve) => execFile('/usr/bin/xattr', args, (err, out) => resolve(err ? null : out)));

async function downloadMark(file) {
  if (process.platform === 'darwin') return ((await xattr(['-p', QUARANTINE, file])) || '').trim();
  if (process.platform === 'win32') return fsp.readFile(`${file}:Zone.Identifier`).catch(() => null);
  return null;
}

/** The Mac's mark on all of these. False when the system would not take it. */
async function quarantine(mark, paths) {
  let took = true;
  for (let i = 0; i < paths.length; i += 200) {
    if ((await xattr(['-w', QUARANTINE, mark, ...paths.slice(i, i + 200)])) === null) took = false;
  }
  return took;
}

async function makeDirectories(root, relative, made) {
  const parts = relative.split('/').filter(Boolean);
  let here = root;
  for (const part of parts) {
    here = path.join(here, part);
    if (made.has(here)) continue;
    // Not recursive, and not through a path this did not create. The
    // destination is made fresh, so nothing inside it can be a symlink unless
    // this put one there, and this never does.
    try {
      await fsp.mkdir(here);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const stat = await fsp.lstat(here);
      if (!stat.isDirectory()) throw new Error(words().t('{name} cannot be created, because something that is not a folder is in the way', { name: relative }));
    }
    made.add(here);
  }
  return here;
}

/**
 * Unpack an archive into a folder that does not exist yet.
 *
 * The folder is created here, with mkdir rather than mkdir -p on the last
 * component, so a destination that already exists is an error rather than a
 * merge. Extracting into an existing folder is how a download quietly replaces
 * the copy of it that was already there.
 *
 * Every file is opened with the exclusive flag, so even a bug in the planning
 * above cannot write over something. Every path is checked against the
 * destination after it is joined, as well as before.
 */
async function extract(file, destination, options = {}) {
  const {
    keepJunk = false,
    platform = process.platform,
    onProgress = () => {},
    ctl = null,
    onlyPaths = null,
  } = options;

  const archive = await readArchive(file);
  const root = path.resolve(destination);
  const planned = plan.planExtraction(archive.entries, { keepJunk, platform, onlyPaths });
  // Stopped while the archive was first being read: nothing has been made yet.
  if (ctl && ctl.cancelled) throw Object.assign(new Cancelled(), { saved: 0 });

  try {
    await fsp.mkdir(path.dirname(root), { recursive: true });
  } catch (err) {
    throw writeFailure(err, root);
  }
  try {
    await fsp.mkdir(root);
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw new Error(words().t('{name} is already there, and nothing here writes into a folder that exists', { name: path.basename(root) }));
    }
    throw writeFailure(err, root);
  }

  // From here a stop has something to tidy, so it is waited for.
  if (ctl) ctl.tidying = true;

  const made = new Set([root]);
  const written = [];
  const mine = [];          // every file this run finished, as a path
  const mark = await downloadMark(file);
  let unmarked = false;
  let open = null;          // the file being written, until it is all there
  const total = planned.files.reduce((n, f) => n + (f.isDir ? 0 : f.size), 0);
  let bytes = 0;

  /** Turn one planned entry into an open file, refusing again on the way. */
  const openTarget = async (item) => {
    const target = path.resolve(root, ...item.segments);
    // The second of the two checks. plan.entryPath already refused everything
    // it could see in the name; this asks the same question of the joined path
    // in the engine's own terms, because a bug in one is not a bug in the
    // other and this costs a string comparison.
    if (!plan.isInside(root, target) || target === root) {
      throw new Error(words().t('{name} would be written outside the folder it was extracted into, so nothing was written', { name: item.name }));
    }
    await makeDirectories(root, item.segments.slice(0, -1).join('/'), made);
    // 'wx' rather than 'w'. Never over, always beside, and if something is
    // already at this path then the plan was wrong and this is the last
    // chance to notice.
    const handle = await fsp.open(target, 'wx', item.entry && item.entry.executable ? 0o755 : 0o644);
    open = { handle, target };
    return handle;
  };

  /** A file that is all there: marked as the archive is, then dated. */
  const finished = async (item, size, target) => {
    // On Windows the mark is a second stream of the file, and writing it moves
    // the date, so it goes first.
    if (process.platform === 'win32' && mark) await fsp.writeFile(`${target}:Zone.Identifier`, mark).catch(() => { unmarked = true; });
    const when = item.entry.mtimeMs;
    if (when) await fsp.utimes(target, new Date(when), new Date(when)).catch(() => {});
    mine.push(target);
    open = null;
    written.push({ name: item.name, isDir: false, bytes: size });
  };
  const markAll = async () => {
    if (process.platform !== 'darwin' || !mark) return;
    const there = [...made, ...mine].filter((p) => fs.existsSync(p));
    if (!(await quarantine(mark, there))) unmarked = true;
  };

  /** The folders this run made, deepest first, each only if nothing is in it. */
  const dropEmptyFolders = async () => {
    for (const dir of [...made].reverse()) await fsp.rmdir(dir).catch(() => {});
  };

  try {
    for (const item of planned.files.filter((f) => f.isDir)) {
      if (ctl && ctl.cancelled) throw new Cancelled();
      await makeDirectories(root, item.segments.join('/'), made);
      written.push({ name: item.name, isDir: true, bytes: 0 });
    }

    if (archive.kind === 'zip') {
      const fd = await fsp.open(file, 'r');
      try {
        for (const item of planned.files.filter((f) => !f.isDir)) {
          if (ctl && ctl.cancelled) throw new Cancelled();
          const entry = item.entry;
          const out = await openTarget(item);
          let crc = 0;
          let size = 0;
          try {
            const stream = await openZipEntry(fd, file, entry);
            if (ctl) ctl.stream = stream;
            const sink = new Writable({
              highWaterMark: CHUNK,
              write(chunk, _enc, done) {
                crc = crc32(chunk, crc);
                size += chunk.length;
                // The size in the directory is checked after the data, which is
                // too late for an entry that claims 10 bytes and inflates to
                // gigabytes: the disk fills first. So it is enforced as it goes.
                if (size > mostBytes(entry)) {
                  done(new Error(words().t('{name} holds more than the {size} bytes the archive says, so the archive is damaged or hostile and nothing was kept', { name: item.name, size: entry.size })));
                  return;
                }
                bytes += chunk.length;
                onProgress({ entry: item.name, bytes, totalBytes: total, fraction: total ? Math.min(1, bytes / total) : 1 });
                out.write(chunk).then(() => done(), done);
              },
            });
            await pipeline(stream, sink);
          } finally {
            if (ctl) ctl.stream = null;
            await out.close();
          }
          if (!wholeSize(entry, size) || crc !== (entry.crc >>> 0)) {
            throw new Error(words().t('{name} does not match the checksum stored with it, so the archive is damaged and this extraction is incomplete', { name: item.name }));
          }
          await finished(item, size, path.resolve(root, ...item.segments));
        }
      } finally {
        await fd.close();
      }
    } else {
      // A tar is read forwards once, so the plan is turned into a lookup and
      // consulted as each header goes past rather than driving the order.
      const wanted = new Map(planned.files.filter((f) => !f.isDir).map((f) => [f.source, f]));
      await walkTarFile(file, async (header) => {
        if (ctl && ctl.cancelled) throw new Cancelled();
        const item = wanted.get(header.name);
        if (!item) return null;
        // A name can appear twice in a tar (tar -r appends). The plan kept the
        // first and reported the rest, so the second header must not reopen
        // the same file, which 'wx' would refuse and roll everything back.
        wanted.delete(header.name);
        const out = await openTarget(item);
        let size = 0;
        return {
          async write(piece) {
            size += piece.length;
            bytes += piece.length;
            onProgress({ entry: item.name, bytes, totalBytes: total, fraction: total ? Math.min(1, bytes / total) : 1 });
            await out.write(piece);
          },
          async end() {
            await out.close();
            if (size < item.entry.size) return;   // cut short: not a finished file
            await finished(item, size, path.resolve(root, ...item.segments));
          },
        };
      }, ctl);
    }
    // A stop that came while the last entry was going out still counts: the
    // run says it was stopped, not that it finished.
    if (ctl && ctl.cancelled) throw new Cancelled();

    // Everything was left out: nothing is unpacked, so no empty folder is kept
    // to be shown as if it were a result.
    if (!written.length) await dropEmptyFolders();
    else await markAll();
  } catch (err) {
    // Only what this run made goes: never a file somebody else put here, and a
    // folder only once it is empty. A stop keeps the files that are finished,
    // a failure does not.
    const stopped = Boolean((ctl && ctl.cancelled) || err.cancelled);
    if (open) {
      await open.handle.close().catch(() => {});
      await fsp.rm(open.target, { force: true }).catch(() => {});
    }
    if (!stopped) for (const target of mine) await fsp.rm(target, { force: true }).catch(() => {});
    await dropEmptyFolders();
    if (!stopped) throw err;
    await markAll();
    throw Object.assign(new Cancelled(), { saved: mine.length });
  }

  return {
    path: root,
    // False when every entry was left out: there is no folder at `path`, which
    // is only where it would have been.
    created: written.length > 0,
    archive,
    written,
    files: written.filter((w) => !w.isDir).length,
    directories: written.filter((w) => w.isDir).length,
    bytes,
    skipped: planned.skipped,
    warnings: planned.warnings,
    // True when the download mark could not be put on what was unpacked.
    unmarked,
  };
}

/* --------------------------------------------------------------- exports */

module.exports = {
  // pure
  localHeader, centralHeader, endRecords, entryExtra, externalAttributes,
  patchOffsets, decodeName, findExtra, parseTarHeader, parsePax, tarNumber,
  crc32, crc32Slow,

  // impure
  control, scan, writeZip, readArchive, readZip, readTar, walkTar,
  openZipEntry, entryDataOffset, verify, inspect, extract,

  // for the tests and the command line
  Cancelled,
  SIG_LOCAL, SIG_CENTRAL, SIG_EOCD, SIG_ZIP64_EOCD, SIG_ZIP64_LOCATOR,
};
