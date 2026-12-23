# Typo

Typo is an Android app for [Typst](https://typst.app) notes in a plain folder.
Open the folder, search your notes, write, and take the compiled PDF with you.
Your `.typ` files are the source of truth. There is no account, server, or
app-specific sync layer.

<p align="center">
  <img src="docs/images/library.png" width="240" alt="Library with folders, notes, and search">
  <img src="docs/images/editor.png" width="240" alt="Source editor with Typst syntax highlighting">
  <img src="docs/images/preview.png" width="240" alt="PDF preview of a compiled note">
</p>

## Install

Typo ships as an APK on
[Tangled releases](https://tangled.org/dontblameme.dontblameme.dev/typo/tags/latest). It needs
Android 7.0 or newer and a 64-bit ARM phone.

### Obtainium (recommended)

[Add Typo to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22org.dontblameme.typo%22%2C%22url%22%3A%22https%3A%2F%2Ftangled.org%2Fdontblameme.dontblameme.dev%2Ftypo%2Ftags%2Flatest%22%2C%22author%22%3A%22DontBlameMe%22%2C%22name%22%3A%22Typo%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22customLinkFilterRegex%5C%22%3A%5C%22%5C%5C%5C%5C.apk%28%3F%21%5C%5C%5C%5C.%29%5C%22%2C%5C%22filterByLinkText%5C%22%3Atrue%2C%5C%22versionExtractWholePage%5C%22%3Atrue%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22typo-%28%5C%5C%5C%5Cd%2B%5C%5C%5C%5C.%5C%5C%5C%5Cd%2B%5C%5C%5C%5C.%5C%5C%5C%5Cd%2B%29%5B%5E%5C%5C%5C%5Cs%5C%5C%5C%5C%5C%5C%5C%22%3C%3E%5D%2A%5C%5C%5C%5C.apk%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%241%5C%22%2C%5C%22defaultPseudoVersioningMethod%5C%22%3A%5C%22APKLinkHash%5C%22%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Typo%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22DontBlameMe%5C%22%7D%22%2C%22overrideSource%22%3A%22HTML%22%7D)

Install [Obtainium](https://github.com/ImranR98/Obtainium) from
[F-Droid](https://f-droid.org/packages/dev.imranr.obtainium.fdroid/) or its
[releases page](https://github.com/ImranR98/Obtainium/releases), then open the
Obtainium link above.

### Manual

Download `typo-<version>.apk` from the
[latest release](https://tangled.org/dontblameme.dontblameme.dev/typo/tags/latest) and
open it. Android may ask you to allow installs from your browser or file
manager.

## Set up a vault

1. Keep the notes in one folder on the phone. To use them on more than one
   device, sync that folder with [Syncthing](https://syncthing.net) or another
   file sync tool.
2. Open Typo and pick the folder in Android's folder picker.
3. Typo remembers the folder and opens it on later launches.

If you sync the folder, pick the copy Syncthing writes, not an imported copy.
Typo opens internal storage and SD-card folders through Android's picker. Cloud
and third-party document providers are not supported.

## Use it

<p align="center">
  <img src="docs/images/demo.gif" width="300" alt="Searching for a note, opening it, and switching to the PDF preview">
</p>

Search every note's name and text as you type. Tap a folder to browse, swipe a
note right to star it or left to move it to `.trash`, and long-press to
move it. The theme, accent color, and appearance live under the logo.

Source and PDF share one screen. Tap **Source** or **PDF** and the views slide
across. Type `#` to complete Typst commands, names defined with `#let`, and
imported names. Tap the ghost text or press Tab to accept. PDF text can be
selected, and URL links open in the browser.

Typo compiles with bundled fonts and fetches missing public packages from
`packages.typst.org`. Add the Quick Settings tiles to start a note from
anywhere or append to a chosen note section. Set the append target in Settings,
under Quick append.

## Template

<p align="center">
  <img src="docs/images/new-note.png" width="240" alt="New note screen with the vault folder, template, and confirm actions">
  <img src="docs/images/template.png" width="240" alt="Template editor with title and body placeholders">
</p>

New notes start from `template.typ` in the vault root. If the file does not
exist, Typo uses a default template and saving the template creates it. Open
the Template note, or tap **Template** on the New note screen, to change it. Use
`{{title}}` and `{{body}}` where the note title and text belong.

## Privacy

Notes stay on the device. Typo only connects to `packages.typst.org` to fetch
missing public packages. If you sync the vault, Syncthing or the file sync tool
you choose handles it.

## License

GPL-3.0. See [LICENSE](LICENSE).
