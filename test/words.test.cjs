'use strict';

/*
 * The language path: what plan and the engine say to a person goes through
 * the words they are handed, and the command line, which never hands any
 * over, keeps its English.
 *
 *   node test/words.test.cjs
 *
 * The window and the main side hand over the kit's words (plan.useWords); a
 * stand-in here wraps every sentence in brackets, so a sentence that missed
 * the hook shows up bare. The command line is spawned, because what matters
 * there is the bytes it prints, and it is a separate process with plan's
 * own English.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const english = plan.words();

// Filled the way the kit fills a sentence, then wrapped.
const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
const bracketed = {
  t: (source, vars) => `[${fill(source, vars)}]`,
  tn: (n, one, other, vars = {}) => `[${fill(n === 1 ? one : other, { n, ...vars })}]`,
};

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justzip-words-'));
  fs.mkdirSync(path.join(dir, 'f'));
  fs.writeFileSync(path.join(dir, 'f', 'a.txt'), 'a');
  fs.writeFileSync(path.join(dir, 'f', '.DS_Store'), 'junk');
  return dir;
}

test('until words are handed over, plan says its English', () => {
  assert.equal(plan.entryPath('../x').reason, 'the name climbs out of the folder with "..", which is how an archive writes over files it was never given');
  assert.equal(plan.savingSummary(0, 10), 'nothing to compare');
});

test('plan and the engine say what reaches the window through the words handed over', async () => {
  const dir = workspace();
  try {
    plan.useWords(bracketed);
    // plan: a refusal's reason, a skipped entry's detail, a list joined inside one sentence
    assert.equal(plan.entryPath('/etc/passwd').reason, '[the name is an absolute path, and an entry may only be relative]');
    const planned = plan.planArchive([{ name: 'f/.DS_Store', size: 4 }, { name: 'f/a:b?.txt', size: 1 }]);
    assert.equal(planned.skipped[0].detail, '[left behind by an operating system rather than put there on purpose]');
    assert.match(planned.warnings[0].detail, /^\[Windows will refuse this name: \[the character \["[:?]" and "[:?]"\]\]\]$/);
    assert.match(plan.savingSummary(100000, 50000), /^\[.* percent smaller\]$/);

    // the engine: a scan's detail, an archive's notes (a plural), an error
    const scanned = await engine.scan([path.join(dir, 'f')]);
    assert.equal(scanned.skipped[0].detail, '[left behind by an operating system rather than put there on purpose]');
    const zip = path.join(dir, 'junk.zip');
    const withJunk = await engine.scan([path.join(dir, 'f')], { keepJunk: true });
    await engine.writeZip(plan.planArchive(withJunk.items, { keepJunk: true }).entries, zip);
    const notes = engine.inspect(await engine.readArchive(zip)).notes;
    assert.equal(notes[0].message, '[1 of these is a file an operating system left behind rather than anything that was sent, and it is left out unless you ask for it.]');
    fs.writeFileSync(path.join(dir, 'broken.zip'), 'not a zip');
    await assert.rejects(engine.readArchive(path.join(dir, 'broken.zip')), /^Error: \[.+\]$/);
  } finally {
    plan.useWords(english);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the command line still prints plain English', () => {
  const dir = workspace();
  try {
    const made = spawnSync(process.execPath, [CLI, 'make', 'f'], { cwd: dir, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const said = made.stdout + made.stderr;
    assert.match(said, /1 left out \(junk\): left behind by an operating system rather than put there on purpose/);
    assert.doesNotMatch(said, /[[\]]/);

    spawnSync(process.execPath, [CLI, 'make', 'f', '--keep-junk', '-o', 'j.zip'], { cwd: dir, encoding: 'utf8' });
    const listed = spawnSync(process.execPath, [CLI, 'list', 'j.zip'], { cwd: dir, encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout + listed.stderr, /\n {2}1 of these is a file an operating system left behind rather than anything that was sent, and it is left out unless you ask for it\.\n/);
    assert.doesNotMatch(listed.stdout + listed.stderr, /[[\]]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
