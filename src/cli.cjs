#!/usr/bin/env node
'use strict';

/*
 * Just Zip on the command line.
 *
 * The decisions live in plan.js and the container work in engine.cjs, neither
 * of which knows anything about Electron, so this is a wrapper rather than a
 * second implementation. The app and this produce identical archives from
 * identical input, which is the whole reason those two modules are kept
 * Electron free.
 *
 * The result path goes to stdout so it pipes, and progress goes to stderr, so
 * the two can be told apart by a script as easily as by a person. With --json
 * stdout carries JSON lines and nothing else (CONTRACT.md section 4), so piping
 * it into a parser cannot pick up a progress line by accident.
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');
const engine = require('./engine.cjs');
const { switchOn } = require('./kit/options.cjs');

const VERSION = require('../package.json').version;
const VERBS = ['make', 'extract', 'list', 'check'];

/*
 * Every option, once. --help is printed from this and --describe is built from
 * it, so the two cannot drift apart (CONTRACT.md section 3). `verbs` says which
 * of the four an option belongs to; an option for all of them is listed under
 * "Everywhere" in the help.
 */
const LEVEL_NAMES = Object.keys(plan.LEVELS);
const OPTIONS = [
  { flags: ['-o', '--output'], name: 'output', metavar: 'path', type: 'path', default: null, verbs: ['make', 'extract'],
    help: 'where to write: the archive for make, the folder for extract. Defaults to a new name beside the input. Never a path that already exists: that is a usage error (exit 2) and nothing is written. "-" is refused, because neither can stream to stdout.',
    byVerb: {
      make: 'the archive to write. Defaults to a name taken from what is going in, beside it. Never a file that exists: that is a usage error (exit 2), and nothing is written over it. "-" is refused: a zip is written by going back to fill in sizes, so it cannot stream.',
      extract: 'the folder to unpack into. Defaults to a new folder beside the archive, named after it. It must not exist: one that does is a usage error (exit 2). "-" is refused: a folder cannot go to stdout.',
    } },
  { flags: ['--level'], name: 'level', metavar: 'name', type: 'string', default: plan.DEFAULT_LEVEL, values: LEVEL_NAMES, verbs: ['make'],
    help: `how hard to compress: ${LEVEL_NAMES.join(', ')}. Default ${plan.DEFAULT_LEVEL}.` },
  { flags: ['--store'], name: 'store', type: 'boolean', verbs: ['make'], help: 'the same as --level store. No compression, fastest.' },
  { flags: ['--smallest'], name: 'smallest', type: 'boolean', verbs: ['make'], help: 'the same as --level small. Slowest.' },
  { flags: ['--keep-junk'], name: 'keep-junk', type: 'boolean', verbs: ['make', 'extract'],
    help: 'keep .DS_Store, __MACOSX and the rest, which are left out by default in both directions because they are not your files.',
    byVerb: { extract: 'keep the junk on the way out too.' } },
  { flags: ['--portable-names'], name: 'portable-names', type: 'boolean', verbs: ['make'],
    help: 'rewrite names Windows cannot take, rather than warning about them. Off by default: a filename is data, and rewriting one without being asked is its own damage.' },
  { flags: ['--dry-run'], name: 'dry-run', type: 'boolean', verbs: ['make', 'extract'],
    help: 'work out what would be written, and write nothing. With --json the plan is the result line.',
    byVerb: { extract: 'say where it would unpack and what it would refuse, and write nothing. With --json the plan is the result line.' } },
  { flags: ['--json'], name: 'json', type: 'boolean', verbs: VERBS, help: 'results as JSON lines on stdout, and nothing else there.' },
  { flags: ['--progress'], name: 'progress', type: 'boolean', verbs: VERBS, help: 'with --json, progress as JSON lines on stderr.' },
  { flags: ['--quiet'], name: 'quiet', type: 'boolean', verbs: VERBS, help: 'nothing on stderr but errors.' },
  { flags: ['-h', '--help'], name: 'help', type: 'boolean', verbs: VERBS, help: 'this, and nothing else.' },
  { flags: ['-V', '--version'], name: 'version', type: 'boolean', verbs: VERBS, help: 'the version number.' },
  { flags: ['--describe'], name: 'describe', type: 'boolean', verbs: VERBS, help: 'what this command line accepts and promises, as JSON.' },
];

const EXIT = [
  { code: 0, meaning: 'Done. make: everything asked for went in. extract: every entry that was not junk was written. check: every entry was read and matched.' },
  { code: 1, meaning: 'Failed, or check found the archive damaged. Nothing usable was written.' },
  { code: 2, meaning: 'Usage: a bad option, a missing value, no verb, a missing input, or an output path that already exists. Nothing was started.' },
  { code: 3, meaning: 'Partly done, the same for make, extract and check: the work was done, and some entries were refused, could not be read, or (check) could not be checked. Each one is named. Junk left out on purpose does not count. A check that read nothing at all is also 3, never 0. 3 is also a tar with no end marker (extract, list, check).' },
  { code: 129, meaning: 'Stopped by a hang-up. Part files removed.' },
  { code: 130, meaning: 'Stopped with Ctrl-C. Part files removed.' },
  { code: 143, meaning: 'Stopped by a terminate signal. Part files removed.' },
];

/* --- parsing ------------------------------------------------------------ */

/*
 * A command line that is wrong exits 2 and a refused or damaged archive exits
 * 1, so a script can tell "I called it wrong" from "the archive is bad".
 * Thrown from anywhere, this is what keeps the two apart.
 */
class UsageError extends Error {
  constructor(message) { super(message); this.code = 'usage'; }
}

/** A failure with a word a script can switch on, as well as the sentence. */
function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function parseArgs(argv) {
  const parsed = {
    verb: null, inputs: [], output: null, level: plan.DEFAULT_LEVEL,
    keepJunk: false, portable: false, json: false, quiet: false,
    progress: false, dryRun: false,
    // Option names as written, for refusing one that belongs to another verb.
    given: [],
  };

  let optionsDone = false;
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i];
    let inline = null;
    // After --, everything is a name, so a file called -x can still be reached.
    if (optionsDone) { parsed.inputs.push(flag); continue; }
    if (flag === '--') { optionsDone = true; continue; }
    if (flag.startsWith('--')) {
      const equals = flag.indexOf('=');
      if (equals > 0) { inline = flag.slice(equals + 1); flag = flag.slice(0, equals); }
    }
    const value = () => {
      const next = inline !== null ? inline : argv[++i];
      // Taking a flag as the value would quietly turn `-o --json` into an
      // archive called --json and drop JSON mode, so it is refused instead.
      // An empty value is refused too: a script passing an empty variable
      // must not get a default it did not ask for.
      if (next === undefined || next === '' || (next.startsWith('-') && next !== '-')) throw new UsageError(`${flag} needs a value.`);
      return next;
    };

    const named = OPTIONS.find((o) => o.flags.includes(flag));
    if (named) parsed.given.push({ flag, name: named.name });

    const on = () => switchOn(flag, inline, UsageError);

    switch (flag) {
      case '-o': case '--output': parsed.output = value(); break;
      case '--level': parsed.level = value(); break;
      case '--store': if (on()) parsed.level = 'store'; break;
      case '--smallest': if (on()) parsed.level = 'small'; break;
      case '--keep-junk': parsed.keepJunk = on(); break;
      case '--portable-names': parsed.portable = on(); break;
      case '--dry-run': parsed.dryRun = on(); break;
      case '--json': parsed.json = on(); break;
      case '--progress': parsed.progress = on(); break;
      case '--quiet': parsed.quiet = on(); break;
      // Answered in main() when on, so only =false gets this far.
      case '--help': case '--version': case '--describe': on(); break;
      default:
        if (flag.startsWith('-') && flag !== '-') throw new UsageError(`I do not know the option ${flag}.`);
        if (parsed.verb === null && parsed.inputs.length === 0 && VERBS.includes(flag)) parsed.verb = flag;
        else parsed.inputs.push(flag);
    }
  }

  // An option that does nothing for this verb is refused, not ignored: a
  // script that believes it set a level or an output would never find out.
  if (parsed.verb) {
    for (const { flag, name } of parsed.given) {
      const option = OPTIONS.find((o) => o.name === name);
      if (!option.verbs.includes(parsed.verb)) {
        throw new UsageError(`${flag} is not an option of ${parsed.verb}. It is for ${option.verbs.join(' and ')}.`);
      }
    }
  }
  if (!plan.LEVELS[parsed.level]) {
    throw new UsageError(`--level ${parsed.level}: pick one of ${LEVEL_NAMES.join(', ')}.`);
  }
  if (parsed.output === '-') {
    throw new UsageError(parsed.verb === 'extract'
      ? 'An extraction is a folder, so it cannot go to stdout. Name a folder with -o, or leave -o out.'
      : 'An archive cannot go to stdout: each entry\'s sizes are filled in after its data, so it needs a real file. Name one with -o, or leave -o out.');
  }
  return parsed;
}

/* --- saying what happened ----------------------------------------------- */

/*
 * "1 entries" and "1 files" are the sort of line that tells a person the tool
 * was written in a hurry, so counting and grammar go together everywhere a
 * number is printed.
 */
function many(n, one, plural = `${one}s`) {
  return `${n} ${n === 1 ? one : plural}`;
}

/*
 * Entry names come from whoever made the archive. Printed raw, a newline in one
 * forges an extra line for anything reading the output line by line, and an
 * escape sequence can rewrite the terminal. Control characters are shown as
 * escapes instead. --json needs none of this: JSON.stringify already escapes.
 */
function shown(name) {
  // eslint-disable-next-line no-control-regex
  return String(name).replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => {
    const code = c.charCodeAt(0);
    return code === 10 ? '\\n' : code === 13 ? '\\r' : code === 9 ? '\\t' : `\\x${code.toString(16).padStart(2, '0')}`;
  });
}

function say(parsed, text) {
  if (!parsed.quiet && !parsed.json) process.stderr.write(`${text}\n`);
}

/*
 * JSON lines (CONTRACT.md section 4): result, skip and error lines, then a done
 * line, always. One object per line, never pretty printed, because a reader
 * splits on newlines.
 */
const report = {
  on: false,
  counts: { results: 0, skipped: 0, failed: 0 },
  line(object) { if (this.on) process.stdout.write(`${JSON.stringify(object)}\n`); },
  result(object) { this.counts.results++; this.counts.skipped += Array.isArray(object.skipped) ? object.skipped.length : 0; this.line({ type: 'result', ok: true, ...object }); },
  error(code, message, extra = {}) { this.counts.failed++; this.line({ type: 'error', ok: false, code, message, ...extra }); },
  done(exit, extra) { this.line({ type: 'done', ok: exit === 0, ...this.counts, exit, ...extra }); },
};

/**
 * Progress on stderr. With --json and --progress it is JSON lines, one each
 * time the percentage moves. Otherwise a bar redrawn in place, and only when
 * somebody is watching: written to a pipe it would be thousands of lines of
 * carriage returns in a log, so it checks.
 */
function reporter(parsed, stage) {
  if (parsed.json) {
    if (!parsed.progress) return () => {};
    let last = -1;
    return ({ fraction }) => {
      const percent = Math.round(Math.min(1, fraction || 0) * 100);
      if (percent === last) return;
      last = percent;
      process.stderr.write(`${JSON.stringify({ type: 'progress', stage, percent })}\n`);
    };
  }
  if (parsed.quiet || !process.stderr.isTTY) return () => {};
  let last = 0;
  return ({ fraction, entry }) => {
    const now = Date.now();
    if (now - last < 80 && fraction < 1) return;
    last = now;
    const width = 28;
    const filled = Math.round(Math.min(1, fraction || 0) * width);
    const name = shown(entry || '').slice(-40);
    process.stderr.write(`\r  [${'#'.repeat(filled)}${'.'.repeat(width - filled)}] ${String(Math.round((fraction || 0) * 100)).padStart(3)}%  ${name}\u001b[K`);
  };
}

function clearProgress(parsed) {
  if (parsed && !parsed.quiet && !parsed.json && process.stderr.isTTY) process.stderr.write('\r\u001b[K');
}

/** Everything the tool decided about somebody's files, said out loud. */
function reportNotes(parsed, { skipped = [], warnings = [] }) {
  // Grouped by the reason AND the sentence, not by the reason alone. Six
  // refused entries can be refused for six different reasons that all count as
  // "unsafe", and printing the first one's sentence over all of them says
  // something untrue about five of them.
  const groups = new Map();
  for (const item of skipped) {
    const key = `${item.reason}\u0000${item.detail}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [key, items] of groups) {
    const reason = key.split('\u0000')[0];
    say(parsed, `  ${items.length} left out (${reason}): ${shown(items[0].detail)}`);
    // Every name, however many: "named in the report" is the promise, and a
    // list cut short makes the person re-run with --json to find the rest.
    for (const item of items) say(parsed, `    ${shown(item.name)}`);
  }
  for (const warning of warnings) say(parsed, `  ${shown(warning.name)}: ${shown(warning.detail)}`);
}

/*
 * What counts as a failure inside a run that otherwise worked. Junk and the
 * archive itself are left out on purpose and say so; everything else was
 * something the person asked for and did not get (unreadable, a name refused
 * or colliding with another, a link or a device that is not followed), which
 * is what makes a run "partly done" (exit 3) rather than done. make and
 * extract keep the same rule, so a script reads the same exit from both.
 */
const MAKE_PURPOSEFUL = new Set(['junk', 'self']);
const EXTRACT_PURPOSEFUL = new Set(['junk']);

function reportFailures(parsed, input, skipped, failed) {
  const bad = skipped.filter(failed);
  for (const item of bad) {
    report.error(item.reason, `${item.name}: ${item.detail}`, { input, entry: item.name });
    // Without --json or --quiet the notes above have already said it, grouped.
    // Under --quiet they were silenced, and a refusal is an error, which --quiet
    // keeps.
    if (report.on || parsed.quiet) process.stderr.write(`${shown(item.name)}: ${shown(item.detail)}\n`);
  }
  return bad.length;
}

/*
 * A tar's timestamp is whatever its maker wrote, and one past the range a Date
 * can hold would make toISOString throw and lose the whole listing over one
 * entry, so an impossible time is null instead.
 */
function isoTime(ms) {
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/* --- the verbs ---------------------------------------------------------- */

// A tar cut between two entries is byte for byte one without its end blocks, so this is all there is to say.
const NO_END = 'this tar has no end marker, so whether files are missing from its end cannot be told';
const endWarnings = (read, archive) => (read.endMarker === false ? [{ kind: 'end-marker', name: path.basename(archive), detail: NO_END }] : []);
const endFields = (read) => (read.endMarker === false ? { endMarker: false } : {});

/**
 * Such a tar is a warning, not plain success: an error line of its own and
 * exit 3. `said` is that the run has already printed the sentence; --quiet
 * and --json silence that, and keep errors on stderr. True when there was one.
 */
function noEndMarker(parsed, read, input, said = true) {
  if (read.endMarker !== false) return false;
  report.error('no-end-marker', `${path.basename(input)}: ${NO_END}`, { input });
  if (!said || report.on || parsed.quiet) process.stderr.write(`${shown(path.basename(input))}: ${NO_END}\n`);
  return true;
}

/*
 * A device name given with -o is refused before anything is read. On Windows
 * the write goes to the device and reports success, so without this the tool
 * prints a path to an archive that is not there. It is refused everywhere,
 * not only on Windows, so a script that works on a Mac fails the same way
 * before it reaches a Windows machine.
 */
function refuseDeviceName(given) {
  if (given && plan.isDeviceName(given)) {
    throw new UsageError(`${path.basename(given.replace(/\\/g, '/'))} is a name Windows keeps for a device, so nothing would be saved. Choose another name with -o.`);
  }
}

/** The one archive extract, list and check take, checked before any work. */
function oneArchive(parsed) {
  if (parsed.inputs.length !== 1) throw new UsageError(`${parsed.verb} takes one archive.`);
  const archive = path.resolve(parsed.inputs[0]);
  // The same sentence for every verb, rather than Node's ENOENT text, so a
  // script sees one wording for one cause.
  if (!fs.existsSync(archive)) throw new UsageError(`there is nothing at ${archive}.`);
  if (fs.statSync(archive).isDirectory()) throw failure('not-an-archive', `${archive} is a folder, not an archive.`);
  return archive;
}

/*
 * Reading an archive fails in two ways that a script cares about: it is not an
 * archive at all, or it is one and it is broken. The engine says which.
 */
async function readOrSay(archive) {
  try {
    return await engine.readArchive(archive);
  } catch (err) {
    if (!['not-an-archive', 'damaged', 'unreadable', 'sparse'].includes(err.code)) err.code = 'damaged';
    throw err;
  }
}

// What a signal has to stop, and where a stopped run might have left a part.
const running = { ctl: null, partDir: null, partPrefix: null, signal: null, stopped: 'Stopped.', saved: null };

// A signal that arrived before the work began still stops it, at once.
function startControl() {
  running.ctl = engine.control();
  if (running.signal) running.ctl.cancel();
  return running.ctl;
}

async function make(parsed) {
  if (!parsed.inputs.length) throw new UsageError('make what? Name the files or folders to put in the archive.');
  // The archive is written under another name and renamed when whole, so this holds wherever the stop lands.
  running.stopped = 'Stopped. Nothing half made was left behind.';
  for (const input of parsed.inputs) {
    if (!fs.existsSync(input)) throw new UsageError(`there is nothing at ${input}.`);
  }

  refuseDeviceName(parsed.output);
  const exists = (p) => fs.existsSync(p);
  const inputs = parsed.inputs.map((p) => path.resolve(p));
  // plan.js joins with '/', so resolve its name too: one separator on Windows.
  const out = path.resolve(parsed.output || plan.archiveNameFor(inputs, { exists }));
  if (fs.existsSync(out)) {
    throw new UsageError(`${path.basename(out)} is already there. Nothing here writes over a file that exists, so give it another name with -o.`);
  }

  const scanned = await engine.scan(parsed.inputs, { keepJunk: parsed.keepJunk, exclude: [out] });
  const planned = plan.planArchive(scanned.items, {
    keepJunk: parsed.keepJunk, portable: parsed.portable, level: parsed.level,
  });
  const skipped = [...scanned.skipped, ...planned.skipped];
  if (!planned.entries.length) {
    // Files that could not be read are not "nothing": say that, with each
    // one's reason, so the person knows what to fix.
    const left = skipped.filter((s) => !MAKE_PURPOSEFUL.has(s.reason));
    if (left.length) {
      reportNotes(parsed, { skipped });
      for (const item of left) report.error(item.reason, `${item.name}: ${item.detail}`, { input: inputs[0], entry: item.name });
      throw failure('unreadable', `nothing could be put in the archive: ${many(left.length, 'thing')} asked for could not be used, and each is named above.`);
    }
    throw failure('nothing-to-archive', 'there is nothing to put in an archive.');
  }
  const files = planned.entries.filter((e) => !e.isDir).length;

  if (parsed.dryRun) {
    say(parsed, `Would make ${path.basename(out)} from ${many(files, 'file')}, ${plan.humanSize(planned.totalSize)} before compression.`);
    reportNotes(parsed, { skipped, warnings: planned.warnings });
    const wouldFail = skipped.filter((s) => !MAKE_PURPOSEFUL.has(s.reason)).length;
    report.result({
      dryRun: true, action: 'make', input: inputs[0], inputs, output: out, archive: out,
      entries: planned.entries.length, originalBytes: planned.totalSize, zip64: planned.zip64,
      skipped, warnings: planned.warnings,
    });
    if (!parsed.json) process.stdout.write(`${out}\n`);
    return wouldFail ? 3 : 0;
  }

  say(parsed, `Making ${path.basename(out)} from ${many(files, 'file')}.`);
  startControl();
  running.partDir = path.dirname(out);
  running.partPrefix = `.${path.basename(out)}.part-${process.pid.toString(36)}`;
  const result = await engine.writeZip(planned.entries, out, {
    level: parsed.level, onProgress: reporter(parsed, 'make'), ctl: running.ctl,
  });
  running.ctl = null;
  clearProgress(parsed);

  reportNotes(parsed, { skipped, warnings: planned.warnings });
  say(parsed, result.originalBytes
    ? `${plan.savingSummary(result.originalBytes, result.bytes)}.`
    : 'Everything that went in is empty (0 bytes), so there is no size to compare.');
  if (result.zip64) say(parsed, 'Written with zip64, because it is past one of the old 4GB or 65535 entry limits.');

  report.result({
    action: 'make', input: inputs[0], inputs, output: result.path, archive: result.path,
    bytes: result.bytes, entries: result.entries, originalBytes: result.originalBytes,
    zip64: result.zip64, skipped, warnings: planned.warnings,
  });
  const failed = reportFailures(parsed, inputs[0], skipped, (s) => !MAKE_PURPOSEFUL.has(s.reason));
  if (!parsed.json) process.stdout.write(`${result.path}\n`);
  return failed ? 3 : 0;
}

async function extract(parsed) {
  const archive = oneArchive(parsed);

  refuseDeviceName(parsed.output);
  const exists = (p) => fs.existsSync(p);
  const dest = path.resolve(parsed.output || plan.extractDirFor(archive, { exists }));
  if (fs.existsSync(dest)) {
    throw new UsageError(`${path.basename(dest)} is already there. Nothing here unpacks into a folder that exists, so give it another name with -o.`);
  }

  if (parsed.dryRun) {
    const read = await readOrSay(archive);
    const planned = plan.planExtraction(read.entries, { keepJunk: parsed.keepJunk, platform: process.platform });
    const fileItems = planned.files.filter((f) => !f.isDir);
    const bytes = fileItems.reduce((n, f) => n + (f.size || 0), 0);
    say(parsed, `Would unpack ${path.basename(archive)} into ${path.basename(dest)}: ${many(fileItems.length, 'file')}, ${plan.humanSize(bytes)}.`);
    const warnings = [...planned.warnings, ...endWarnings(read, archive)];
    reportNotes(parsed, { skipped: planned.skipped, warnings });
    report.result({
      dryRun: true, action: 'extract', input: archive, output: dest, archive, folder: dest,
      bytes, files: fileItems.length, directories: planned.files.length - fileItems.length,
      skipped: planned.skipped, warnings, ...endFields(read),
    });
    const cut = noEndMarker(parsed, read, archive);
    if (!parsed.json) process.stdout.write(`${dest}\n`);
    return cut || planned.skipped.some((s) => !EXTRACT_PURPOSEFUL.has(s.reason)) ? 3 : 0;
  }

  say(parsed, `Opening ${path.basename(archive)} into ${path.basename(dest)}.`);
  if (plan.archiveKind(archive) !== 'zip') say(parsed, 'A tar has no index, so it is read through once before the first file comes out.');
  startControl();
  running.stopped = 'Stopped. Nothing was written.';
  running.saved = 0;
  // How a stop from here on is said: what is in the folder to keep.
  const stoppedAt = (saved) => {
    running.saved = saved;
    if (saved) running.stopped = `Stopped. ${saved} ${saved === 1 ? 'file was' : 'files were'} saved in ${dest}.`;
  };
  let result;
  try {
    result = await engine.extract(archive, dest, {
      keepJunk: parsed.keepJunk, onProgress: reporter(parsed, 'extract'), ctl: running.ctl,
    });
  } catch (err) {
    if (err.cancelled) stoppedAt(err.saved);
    if (!err.cancelled && !['not-an-archive', 'damaged', 'unreadable', 'sparse', 'failed'].includes(err.code)) err.code = 'damaged';
    throw err;
  } finally {
    running.ctl = null;
  }
  stoppedAt(result.files);
  clearProgress(parsed);

  say(parsed, result.created
    ? `${many(result.files, 'file')} and ${many(result.directories, 'folder')}, ${plan.humanSize(result.bytes)}.`
    : 'Nothing was unpacked, and no folder was made.');
  if (result.unmarked) result.warnings.push({ kind: 'unmarked', name: path.basename(result.path), detail: 'the archive is marked as downloaded and that mark could not be put on what was unpacked, so nothing here will be asked about before it runs' });
  result.warnings.push(...endWarnings(result.archive, archive));
  reportNotes(parsed, result);

  report.result({
    action: 'extract', input: archive, output: result.created ? result.path : null, archive, folder: result.created ? result.path : null,
    unpacked: result.created,
    bytes: result.bytes, files: result.files, directories: result.directories,
    skipped: result.skipped, warnings: result.warnings, ...endFields(result.archive),
  });
  // An extraction that refused something is not a failure, but it is not a
  // clean success either, and a script should be able to tell. Junk is left
  // out by design and --keep-junk brings it back, so it is the one exception.
  const failed = reportFailures(parsed, archive, result.skipped, (s) => !EXTRACT_PURPOSEFUL.has(s.reason));
  const cut = noEndMarker(parsed, result.archive, archive);
  if (!parsed.json && result.created) process.stdout.write(`${result.path}\n`);
  return failed || cut ? 3 : 0;
}

async function list(parsed) {
  const archive = oneArchive(parsed);
  const read = await readOrSay(archive);
  const found = engine.inspect(read);
  if (read.endMarker === false) found.notes.push({ kind: 'end-marker', count: 1, message: NO_END, examples: [] });
  // Each entry with what extract would do to it when it would not write it.
  const marked = plan.markEntries(read.entries, plan.planExtraction(read.entries, { platform: process.platform }));

  if (parsed.json) {
    report.result({
      action: 'list', input: archive, output: null, archive,
      bytes: read.archiveBytes, kind: read.kind, archiveBytes: read.archiveBytes, zip64: read.zip64,
      entries: read.entries.map((e, i) => ({
        name: e.name, size: e.size, compressedSize: e.compressedSize,
        method: e.method, isDir: e.isDir, isLink: e.isLink,
        encrypted: e.encrypted, encoding: e.encoding, mtime: isoTime(e.mtimeMs),
        safe: plan.entryPath(e.name).ok,
        ...(marked[i].refusal ? { leftOut: marked[i].refusal } : {}),
      })),
      notes: found.notes, ...endFields(read),
    });
    return noEndMarker(parsed, read, archive) ? 3 : 0;
  }

  const widest = read.entries.reduce((n, e) => Math.max(n, plan.humanSize(e.size).length), 0);
  for (const [i, entry] of read.entries.entries()) {
    const size = entry.isDir ? '' : plan.humanSize(entry.size);
    const why = marked[i].refusal;
    const mark = !why ? ''
      : why.reason === 'link' ? ' <- a link, which is not created'
        : why.reason === 'encrypted' ? ' <- password protected'
          : ` <- ${why.reason === 'unsafe' ? 'refused' : 'left out'}: ${shown(why.detail)}`;
    process.stdout.write(`${size.padStart(widest)}  ${shown(entry.name)}${entry.isDir && !entry.name.endsWith('/') ? '/' : ''}${mark}\n`);
  }
  const files = read.entries.filter((e) => !e.isDir).length;
  say(parsed, `\n${many(files, 'file')}, ${plan.humanSize(read.entries.reduce((n, e) => n + e.size, 0))} unpacked, ${plan.humanSize(read.archiveBytes)} as it stands.`);
  for (const note of found.notes) say(parsed, `  ${note.message}`);
  return noEndMarker(parsed, read, archive) ? 3 : 0;
}

async function check(parsed) {
  const archive = oneArchive(parsed);
  say(parsed, `Checking ${path.basename(archive)}.`);
  startControl();
  let result;
  try {
    result = await engine.verify(archive, { onProgress: reporter(parsed, 'check'), ctl: running.ctl });
  } catch (err) {
    if (!['not-an-archive', 'sparse'].includes(err.code) && !err.cancelled) err.code = 'damaged';
    throw err;
  } finally {
    running.ctl = null;
  }
  clearProgress(parsed);
  const found = engine.inspect(result.archive);
  const zip = result.archive && result.archive.kind === 'zip';

  const fields = {
    action: 'check', input: archive, archive, kind: result.archive.kind,
    checked: result.checked, problems: result.problems, unchecked: result.unchecked, notes: found.notes,
  };
  if (result.endMarker === false) fields.endMarker = false;
  if (result.ok) {
    report.result({ ...fields, output: null, bytes: result.archive.archiveBytes });
  }

  const damaged = `damaged: ${result.problems.length} of ${many(result.checked + result.problems.length, 'entry', 'entries')} ${result.problems.length === 1 ? 'is' : 'are'} not what the archive says ${result.problems.length === 1 ? 'it is' : 'they are'}`;
  if (!result.ok) {
    report.error('damaged', damaged, fields);
    if (parsed.json) process.stderr.write(`${damaged}\n`);
  }

  // Everything was read and matched, or something was not read. Reading
  // nothing is never "ok" for an archive that held something to read.
  const partial = result.ok && result.unchecked.length > 0;
  if (partial) {
    for (const item of result.unchecked) report.error(item.reason, `${item.name}: ${item.detail}`, { input: archive, entry: item.name });
    if (parsed.json) for (const item of result.unchecked) process.stderr.write(`${shown(item.name)}: ${shown(item.detail)}\n`);
  }

  if (!parsed.json) {
    if (partial) {
      const what = zip ? 'matching the checksum stored with it' : 'read to the end';
      process.stdout.write(`${result.checked ? `read ${many(result.checked, 'entry', 'entries')}, ${result.checked === 1 ? what : `every one ${what}`}; ` : 'read nothing; '}${many(result.unchecked.length, 'entry', 'entries')} could not be checked, so this does not say the archive is intact\n`);
      for (const item of result.unchecked) process.stdout.write(`  ${shown(item.name)}: ${shown(item.detail)}\n`);
    } else if (result.ok) {
      // A zip carries a checksum for every entry and a tar does not, so a tar
      // check proves only that every header reads and the data runs to the
      // end. Saying "checksum" for a tar would promise more than was checked.
      const what = zip ? 'matching the checksum stored with' : 'read to the end, though a tar stores no checksum to compare';
      process.stdout.write(result.checked === 0
        ? 'ok: there was nothing in it to read\n'
        : result.checked === 1
          ? `ok: 1 entry, ${what}${zip ? ' it' : ''}\n`
          : `ok: ${result.checked} entries, ${zip ? `every one ${what} it` : `every one ${what}`}\n`);
    }
    else {
      process.stdout.write(`${damaged}\n`);
      for (const problem of result.problems) process.stdout.write(`  ${shown(problem.name)}: ${shown(problem.detail)}\n`);
    }
    if (result.endMarker === false) process.stdout.write(`  ${NO_END}\n`);
    for (const note of found.notes) say(parsed, `  ${note.message}`);
  }
  if (!result.ok) return 1;
  // Its sentence is on stdout already, so stderr has it only where stdout is JSON.
  const cut = result.endMarker === false;
  if (cut) {
    report.error('no-end-marker', `${path.basename(archive)}: ${NO_END}`, { input: archive });
    if (parsed.json) process.stderr.write(`${shown(path.basename(archive))}: ${NO_END}\n`);
  }
  return partial || cut ? 3 : 0;
}

/* --- help and describe -------------------------------------------------- */

function optionLines(verb) {
  return OPTIONS
    .filter((o) => (verb === 'all' ? o.verbs.length === VERBS.length : o.verbs.length < VERBS.length && o.verbs.includes(verb)))
    .map((o) => {
      const left = `  ${o.flags.join(', ')}${o.metavar ? ` <${o.metavar}>` : ''}`;
      // Wrapped by hand at the width the rest of the help keeps.
      const words = ((o.byVerb && o.byVerb[verb]) || o.help).split(' ');
      const lines = [];
      let line = '';
      for (const word of words) {
        if (line && (line.length + word.length + 1) > 50) { lines.push(line); line = word; }
        else line = line ? `${line} ${word}` : word;
      }
      if (line) lines.push(line);
      const pad = ' '.repeat(24);
      return lines.map((l, i) => (i === 0 ? `${left.padEnd(23)} ${l}` : `${pad}${l}`)).join('\n');
    })
    .join('\n');
}

function usage() {
  return `Just Zip ${VERSION}
Make an archive the other person can actually open, and open the ones you are sent.

  justzip make <file or folder>... [options]
  justzip extract <archive> [options]
  justzip list <archive> [options]
  justzip check <archive> [options]

What it is actually for
  Not compression. The thing that goes wrong with archives is that the one you
  sent does not open cleanly on a machine that is not yours, and that is
  everything around the compression rather than the compression itself.

  So, without being asked: the junk one operating system leaves behind is left
  out, names outside ASCII are flagged as UTF-8 so they are not mangled, zip64
  is used the moment it is needed rather than silently truncating, and a name
  that Windows will refuse is reported to you by name.

  And in the other direction, an entry that tries to write outside the folder
  it was unpacked into is refused and named, every time.

make
${optionLines('make')}

  The archive goes beside what went in, named after it, then "name 2.zip" and
  counting up if that is taken. Already-compressed files are stored rather
  than run through deflate again, because a folder of photos or video spends
  minutes to save a fraction of a percent. Symbolic links are not followed,
  and are reported.

extract
${optionLines('extract')}

  The folder is always a new one, then "name 2" and counting up: unpacking into
  a folder that is already there is how a download quietly replaces what was
  in it. Only .zip, .tar.gz, .tgz and .tar are read, by name or, for a zip or
  a gzip under any other name, by what is inside. Not .7z and not .rar,
  because both would mean carrying somebody else's binary for three
  platforms, and this tool has no dependencies at all.

list
  Every entry, with the ones that would be refused marked. Writes nothing.

check
  Reads every byte and, in a zip, compares it against the checksum stored with
  it. A tar has no checksums, so for a tar it proves the archive reads whole
  to the end. Writes nothing. This is the answer to "did that download finish",
  which is a different question from whether the archive lists. Entries it
  cannot read (password protected, links, a method it does not carry) are
  named and are not counted as checked: the exit is then 3, never 0.

Everywhere
${optionLines('all')}

Exit status: 0 done, 1 failed or damaged, 2 usage, 3 partly done: make or extract
wrote it with some entries refused, left out (a duplicate name, an unsafe name,
a link, an unreadable file) or unreadable, or check could not read some entries,
each one named.
3 is also a tar with no end marker (extract, list, check).
With --json every outcome,
a bad option included, is JSON lines on stdout ending in a "done" line, and the
reason also goes to stderr. Put -- after every option and before a name that
starts with a dash: everything after it is a name, -o included.

Your files are only ever read. Nothing is written over, nothing is unpacked
outside the folder you named, and nothing is uploaded: this command line makes no network
connection of any kind. (The window opens a link in your browser only when
you click one; this command line has no such thing.)`;
}

const ARCHIVES = {
  mediaTypes: ['application/zip', 'application/gzip', 'application/x-tar'],
  extensions: ['.zip', '.tar.gz', '.tgz', '.tar'],
};

function describe() {
  const pkg = require('../package.json');
  return {
    schema: 'ponderdev.cli-describe/1',
    name: 'justzip',
    product: 'Just Zip',
    version: VERSION,
    licence: pkg.license,
    // The kit the app is built with (decided 2026-11-20), from the kit's own copy.
    kit: require('./kit/scan.cjs').VERSION,
    command: 'justzip',
    job: 'Make a zip archive that opens cleanly on any machine, and list, check or unpack zip and tar archives safely.',
    network: false,
    accepts: {
      // make takes any file or folder; extract, list and check take an archive.
      mediaTypes: ['*/*', 'inode/directory'],
      extensions: ['*'],
      byVerb: { make: { mediaTypes: ['*/*', 'inode/directory'], extensions: ['*'] }, extract: ARCHIVES, list: ARCHIVES, check: ARCHIVES },
    },
    emits: {
      mediaTypes: ['application/zip', 'inode/directory'],
      extensions: ['.zip'],
      byVerb: {
        make: { mediaTypes: ['application/zip'], extensions: ['.zip'] },
        extract: { mediaTypes: ['inode/directory'], extensions: [] },
        list: { mediaTypes: [], extensions: [] },
        check: { mediaTypes: [], extensions: [] },
      },
    },
    arguments: [
      { name: 'verb', type: 'string', required: true, repeatable: false, values: VERBS, help: 'what to do. It comes first, before the input.' },
      { name: 'input', type: 'path', required: true, repeatable: true, help: 'make: the files or folders to put in the archive, one or more. extract, list, check: one archive.' },
    ],
    options: OPTIONS,
    output: {
      make: 'name.zip beside the first input, named after it (several inputs: after the folder they are in)',
      extract: 'a new folder beside the archive, named after it',
      taken: 'name 2.zip or folder "name 2", then 3, never over an existing file or folder; a path given with -o that exists is a usage error (exit 2)',
    },
    result: {
      fields: { action: 'string', input: 'path', output: 'path or null', bytes: 'integer' },
      byVerb: {
        make: { inputs: 'array of paths', archive: 'path', entries: 'integer', originalBytes: 'integer', zip64: 'boolean', skipped: 'array of {name, reason, detail}', warnings: 'array of {name, kind, detail}', dryRun: 'boolean, only with --dry-run' },
        extract: { archive: 'path', folder: 'path, or null when every entry was left out and no folder was made', unpacked: 'boolean', files: 'integer', directories: 'integer', skipped: 'array of {name, reason, detail}', warnings: 'array of {name, kind, detail}', endMarker: 'false, only for a tar with no end marker', dryRun: 'boolean, only with --dry-run' },
        list: { archive: 'path', kind: 'string', archiveBytes: 'integer', zip64: 'boolean', entries: 'array of {name, size, compressedSize, method, isDir, isLink, encrypted, encoding, mtime, safe, and leftOut {reason, detail} on an entry extract would not write}', notes: 'array', endMarker: 'false, only for a tar with no end marker' },
        check: { archive: 'path', kind: 'string', checked: 'integer', problems: 'array of {name, detail}', unchecked: 'array of {name, reason, detail}: entries that were not read, which make the exit 3', notes: 'array', endMarker: 'false, only for a tar with no end marker' },
      },
      errors: {
        usage: 'the command line was wrong',
        'not-an-archive': 'the input is not a zip, tar or tar.gz this tool reads, including text or a web page saved under one of those names',
        damaged: 'the archive is empty (0 bytes), truncated, or does not match its own records; a .tar.gz that stops early is this too; from check, the line also carries checked and problems',
        'nothing-to-archive': 'nothing was left to put in an archive',
        cancelled: 'stopped by a signal',
        unreadable: 'make: one file or folder could not be read and was left out (exit 3); list, check, extract: the archive file could not be opened (exit 1)',
        unsafe: 'make: a name that is not allowed in an archive was left out; extract: an entry that would land outside the folder was refused (exit 3 both)',
        link: 'make: a link was not followed and left out; extract: a link entry was not created; check: a link was not read (exit 3)',
        encrypted: 'extract: a password protected entry was not written; check: it was not read (exit 3)',
        special: 'make: a device, socket or pipe was left out; extract: a special tar entry was not created; check: a special tar entry has nothing to read (exit 3)',
        method: 'extract, check: an entry uses a compression method this tool does not carry (exit 3)',
        duplicate: 'make, extract: a second entry for the same path (names equal ignoring case and accents spelled two ways) was not written (exit 3)',
        'no-end-marker': 'extract, list, check: a tar with no end marker (exit 3)',
        sparse: 'extract, list, check: a tar that stores files with their empty stretches left out (GNU tar -S); nothing is written (exit 1)',
        failed: 'anything else',
      },
    },
    needs: [],
    io: {
      stdin: 'never read',
      stdout: 'make and extract: the path written; list: the listing; check: the verdict. With --json, JSON lines and nothing else.',
      stderr: 'progress and messages for people; with --json and --progress, progress as JSON lines',
    },
    exitCodes: EXIT,
    guarantees: [
      'never writes over an input or an existing file or folder',
      'never writes outside the folder being extracted into',
      'the archive is written to a temporary name and renamed into place, so a stopped run leaves no half archive',
      'a failed extraction removes what it made; a stopped one keeps the finished files; neither removes a file it did not make',
      'list and check write nothing',
      'no network connection of any kind',
      'never prompts',
    ],
  };
}

/* --- doing it ----------------------------------------------------------- */

// Only the part before --, where a flag can still be a flag.
function flagsPart(argv) {
  const end = argv.indexOf('--');
  return end === -1 ? argv : argv.slice(0, end);
}

async function main(argv) {
  // Answered before anything else is looked at, wherever they are, a verb
  // included: a bad option beside them still gets an answer, no file is
  // opened, stdin is never read and nothing is started (CONTRACT.md section 2).
  const flags = flagsPart(argv);
  const asked = (...names) => flags.some((f) => {
    const [name, ...written] = f.split('=');
    return names.includes(name) && (!written.length || switchOn(name, written.join('='), UsageError));
  });
  // --json=false is off; a word that is neither is refused further on, in JSON.
  report.on = flags.some((f) => /^--json(=(?!(false|no|off|0)$).*)?$/i.test(f));
  if (asked('-h', '--help')) { process.stdout.write(`${usage()}\n`); return 0; }
  if (asked('-V', '--version')) { process.stdout.write(`${VERSION}\n`); return 0; }
  if (asked('--describe')) { process.stdout.write(`${JSON.stringify(describe(), null, 2)}\n`); return 0; }

  const parsed = parseArgs(argv);

  if (!parsed.verb) {
    if (!parsed.inputs.length) {
      if (!parsed.json) process.stderr.write(`${usage()}\n\n`);
      throw new UsageError(`Say what to do: ${VERBS.join(', ')}.`);
    }
    // A bare path is almost always one of two intentions, and guessing which
    // would be the one thing worse than asking.
    const guess = plan.archiveKind(parsed.inputs[0])
      ? `justzip extract ${parsed.inputs[0]}`
      : `justzip make ${parsed.inputs[0]}`;
    throw new UsageError(`Say what to do: ${VERBS.join(', ')}.\n\nFrom the look of it you want:\n  ${guess}`);
  }

  try {
    if (parsed.verb === 'make') return await make(parsed);
    if (parsed.verb === 'extract') return await extract(parsed);
    if (parsed.verb === 'list') return await list(parsed);
    return await check(parsed);
  } finally {
    clearProgress(parsed);
  }
}

// A reader that stops early (`| head`) is not an error worth a stack trace.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  process.stderr.write(`${err.message || err}\n`);
  process.exit(1);
});

// Waits until everything written to stdout has been handed to the OS, so
// exiting straight after cannot cut the end off the last JSON line.
function drainStdout() {
  return new Promise((resolve) => process.stdout.write('', () => resolve()));
}

/*
 * Stopped by a signal. The run is cancelled through the engine, which removes
 * its own part file or the folder it was unpacking into, and the exit code is
 * the one the contract gives each signal. If the engine is somewhere it does
 * not look at the handle (reading a big tar before the first entry), the part
 * is removed here and the process leaves without waiting for it.
 */
function removeParts() {
  if (running.partDir && running.partPrefix) {
    try {
      for (const name of fs.readdirSync(running.partDir)) {
        if (name.startsWith(running.partPrefix)) fs.rmSync(path.join(running.partDir, name), { force: true });
      }
    } catch (e) { /* the folder went too */ }
  }
}

function onSignal(code) {
  if (running.signal) return;
  running.signal = code;
  if (running.ctl) running.ctl.cancel();
  // An unpack that has made its folder is left to tidy up, however long it takes.
  setTimeout(() => {
    if (running.ctl && running.ctl.tidying) return;
    removeParts();
    finish(code, failure('cancelled', running.stopped));
  }, 2000).unref();
}

let finished = false;
async function finish(code, err) {
  if (finished) return;
  finished = true;
  if (err) {
    const message = String(err.message || err);
    const word = typeof err.code === 'string' && /^[a-z][a-z-]*$/.test(err.code) ? err.code : 'failed';
    report.error(word, message);
    // A usage message is this tool's own sentence about what the person typed,
    // and may run to more than one line. Anything else can carry an entry name
    // from somebody else's archive, so it is escaped.
    process.stderr.write(word === 'usage' ? `${message}\n\nTry justzip --help\n` : `${shown(message)}\n`);
  }
  report.done(code, running.signal && running.saved !== null ? { saved: running.saved } : {});
  await drainStdout();
  process.exit(code);
}

module.exports = { parseArgs, usage, describe, main, OPTIONS, EXIT };

if (require.main === module) {
  for (const [sig, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(sig, () => onSignal(code));
  }
  main(process.argv.slice(2)).then(
    // A stop that came too late for the engine to act on is still a stop: the
    // run says so rather than reporting done.
    (code) => (running.signal ? finish(running.signal, failure('cancelled', running.stopped)) : finish(code)),
    (err) => {
      // The engine has already removed its own part file or folder by now.
      if (running.signal) return finish(running.signal, failure('cancelled', running.stopped));
      return finish(err instanceof UsageError ? 2 : 1, err);
    },
  );
}
