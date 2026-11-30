# Third party notices

This file records what Just Zip carries that somebody else wrote, under what
terms, and where to get the original source. The full licence texts are in the
`licenses/` folder and are also readable inside the app under **Licences and
credits** in the footer.

Just Zip itself is GPL-3.0-or-later. See `LICENSE`.

## The short version, which is genuinely short

**There is one third party component, and the command line does not even carry
that one.**

Just Zip vendors no binaries and has no runtime dependencies. Nothing under
`node_modules` ships. There is no encoder, no decoder, no wasm module, no
model, no font, and no library.

That is not restraint, it is what the job turned out to need. The ZIP container
is a handful of short records, node carries `zlib` and a CRC in its standard
library, and a tar header is 512 bytes, so `src/engine.cjs` implements the
whole of both formats against node alone. Every other tool in this family
bundles something: Just Cut carries FFmpeg, Just Caption carries FFmpeg and a
speech model and a font and a wasm renderer. This one carries the standard
library.

The consequence worth stating plainly: **the command line is Just Zip, entire.**
`src/plan.js`, `src/engine.cjs` and `src/cli.cjs` are the tool, they run on a
plain node with nothing installed, and the desktop app is those three files
with a window around them.

It also makes **no network calls**, so nothing here is a service, an API or a
model, only code that runs on the machine it was installed on.

---

## Electron, Chromium and Node.js

The application shell, and the only bundled third party component. Chromium
draws the window, Node handles the files.

- Project: <https://www.electronjs.org>, source at
  <https://github.com/electron/electron>
- **Licence: MIT.** Full text: `licenses/electron-mit.txt`
- Electron is a devDependency here, because no source file in this repo needs
  it at runtime, but electron-builder packs the Electron runtime into the
  desktop app, so it is genuinely bundled and belongs in this list.
- Electron carries Chromium and Node.js, which are themselves hundreds of
  components under their own terms. Their combined licence text ships inside
  the packaged app as `LICENSES.chromium.html`, put there by Electron rather
  than by us, and it is far too large to reproduce here.
- The command line does not use Electron at all. `justzip` runs under any
  node 22 with nothing installed.

## The formats, which are specifications rather than code

Nothing here is a dependency. They are listed because "where did the container
layout come from" is a fair question about a tool that writes one, and the
answer should not be "somebody's blog post".

- **ZIP** follows PKWARE's APPNOTE.TXT, the format's own published
  specification, including the zip64 records and the general purpose bit 11
  that marks a name as UTF-8. A specification is not copyrightable subject
  matter and no PKWARE code is present.
- **tar** follows the POSIX ustar layout, with the GNU long name extension and
  pax extended headers, which is what every tarball actually arriving from a
  release page is written with. Reading only. Nothing here writes a tar.
- **CP437** is the DOS code page a ZIP entry name is written in when it is not
  flagged as UTF-8. The table in `src/plan.js` is the published mapping.
- **DEFLATE** is RFC 1951, implemented by node's own `zlib` and not by this.
- **CRC-32** is the one every ZIP uses, checked in the tests against the
  specification's own value for `123456789`.

## What is not here

No fonts are bundled: the interface uses the system UI font. No models, no
sounds, no icon sets, no analytics, no crash reporter, no update checker. No
7-Zip and no unrar, which is a deliberate choice rather than an omission:
either would mean vendoring a binary for each of three platforms, and the whole
of the paragraph at the top of this file is what that would cost.

If any of that changes, this file changes with it in the same commit.

## Meeting the GPL terms

Just Zip is GPL-3.0-or-later and bundles one MIT component, which is a much
smaller obligation than the rest of this family carries. It is met like this:

0. **Compatibility.** MIT is compatible with the GPL in the direction that
   matters: MIT code can be combined into a GPL work. There is no combination
   problem to solve.
1. **Notice.** This file, and the credits screen inside the app, name every
   bundled component, its licence and whether it was modified. Nothing was
   modified.
2. **Licence texts.** Shipped in full, in `licenses/`, in the packaged app, and
   readable from the footer without leaving the app. GPL v3 and the Electron
   MIT text are both present, because between them they cover everything here.
3. **Source.** Just Zip's own source is the repository this file is in:
   <https://github.com/ponder-dev/just-zip>. Electron's is linked above, and
   the build used is the published release, unmodified.
4. **Replacing it.** Electron is packed by electron-builder from the version
   pinned in `package.json` and `package-lock.json`. Change the pin, run the
   build, and the app is built on your Electron instead. Nothing is patched.
5. **Provenance.** There is no fetch script here, because there is nothing to
   fetch. `package-lock.json` is the whole record of where the one component
   came from, which is the point of the short version above.

If you would rather have the source on a disk than a link, ask and it will be
sent.
