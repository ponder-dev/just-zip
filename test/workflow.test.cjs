'use strict';

/*
 * How a release hands over its installers.
 *
 *   node test/workflow.test.cjs
 *
 * Installers never go through artifact storage, which has a cap that blocks
 * releases. One early job drafts the release, each platform uploads its own
 * files straight to the draft, and a last job checks every file is there
 * before it publishes. If a file is missing the draft stays a draft.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')
  .replace(/\r\n/g, '\n'); // a Windows checkout has CRLF
const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

// One top-level job's block of lines.
function job(id) {
  const m = code.match(new RegExp('^  ' + id + ':\\n((?:(?:    .*)?\\n)+)', 'm'));
  assert.ok(m, 'release.yml has a job called ' + id);
  return m[1];
}

test('no artifact storage for installers or tools', () => {
  assert.doesNotMatch(code, /actions\/upload-artifact/);
  assert.doesNotMatch(code, /actions\/download-artifact/);
});

test('the draft is made once, early, and a re-run reuses it', () => {
  const d = job('draft');
  assert.match(d, /gh release create .*--draft/);
  assert.match(d, /isDraft/);
  assert.match(job('build'), /needs: draft/);
});

test('a name with no wildcard that is not there is skipped, not handed to gh', () => {
  const b = job('build');
  assert.doesNotMatch(b, /nullglob/);
  assert.match(b, /\[ -e "\$f" \]/);
});

test('each platform uploads straight to the draft, replacing its own files', () => {
  const b = job('build');
  assert.match(b, /gh release upload .*--clobber/);
  assert.match(b, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('the last job checks every expected file, then publishes, and npm follows it', () => {
  const r = job('release');
  assert.match(r, /needs: build/);
  for (const f of ['JustZip-mac.dmg', 'JustZip-mac.zip', 'JustZip-linux-x86_64.AppImage',
    'JustZip-linux-x86_64.tar.gz', 'JustZip-windows-setup.exe', 'JustZip-windows-portable.exe',
    'JustZip-windows.zip', 'justzip.json']) {
    assert.ok(r.includes(f), f + ' is expected');
  }
  assert.ok(r.indexOf('size') < r.indexOf('draft=false'), 'sizes are checked before publishing');
  assert.match(job('npm'), /needs: release/);
  assert.match(job('npm'), /npm publish --access public --provenance/);
});

test('the release published event is gone, since npm now follows in the same run', () => {
  assert.doesNotMatch(code, /types: \[published\]/);
});
