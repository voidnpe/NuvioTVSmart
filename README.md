<h1 align="center">NuvioTVSmart, Tizen fork</h1>

<p align="center">
  <b>Nuvio for Samsung Tizen TVs that update themselves.</b><br />
  A fork of <a href="https://github.com/NuvioMedia/NuvioTVSmart">NuvioMedia/NuvioTVSmart</a>, kept close to upstream.
</p>

<p align="center">
  <a href="https://github.com/voidnpe/NuvioTVSmart/releases/latest"><img src="https://img.shields.io/github/v/release/voidnpe/NuvioTVSmart?label=release&labelColor=0a1530&color=ffc72c" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Samsung-Tizen-0a1530?labelColor=1d2d51" alt="Samsung Tizen" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-GPL--3.0-0a1530?labelColor=1d2d51" alt="Licence: GPL-3.0" /></a>
</p>

> [!NOTE]
> Unofficial. This fork is not affiliated with or endorsed by NuvioMedia.
> All credit for Nuvio goes to its authors. Report problems with the fork
> here, not upstream.

## Why a fork

On a Samsung TV, Nuvio is installed from a computer, and every new
version needs that computer again. This fork lets the TV update Nuvio by
itself, and it picks up upstream's changes every three hours, so a TV
stays current without a PC.

| Update from the TV                                                     | Certificate made on the TV                                                  |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| ![The update dialog downloading a release](docs/fork/update-on-tv.png) | ![The certificate dialog with its QR code](docs/fork/certificate-on-tv.png) |

## What it adds

- **Updates from the TV.** At startup and in Settings > About, Nuvio
  downloads the next fork release, checks its size and SHA-256, signs it
  for this TV and installs it, with live progress. The dialog lists the
  notes of every release you skipped.
- **Your data stays.** When an update needs a one-time reinstall,
  settings, profiles and your sign-in come back afterwards.
- **Certificate made on the TV.** Scan a QR code, sign in to Samsung on
  your phone, and Nuvio creates a certificate for this TV only.
- **No keys in the package.** Releases ship without backend settings. A
  TV keeps its own, and they survive updates.
- **Smoother on Tizen.** Over 70 performance changes to Home, Details,
  the source list and the player.
- **Fixes.** Continue a series from the source you used last, an "up
  next" prompt when an episode ends, steadier skip-intro and plugin
  lookups.
- **Release automation.** Upstream is merged, tested, started in the
  TV's Chromium 120 and released by CI. A bad release can be rolled back.

## Install and update

1. Download `NuvioTV-Tizen-<version>.wgt` from
   [Releases](https://github.com/voidnpe/NuvioTVSmart/releases/latest)
   and install it with a Tizen installer that signs for your TV.
2. To update from the TV, turn on Developer Mode (Apps, then 1 2 3 4 5 on
   the remote), set Host PC IP to `127.0.0.1` and restart the TV. Nuvio
   checks each step and says what is missing.

## Versioning

Fork `1.5.4xx` contains upstream `1.5.3`: the patch number is
(upstream patch + 1) × 100, plus one per fork release. A fork release
always sorts above the upstream release it contains.

## Credits

Nuvio TV is made by [NuvioMedia](https://github.com/NuvioMedia) and its
contributors. The fork's changes are by
[voidnpe](https://github.com/voidnpe). Licensed under
[GPL-3.0](LICENSE), like upstream.

<details>
<summary><b>Nuvio's own README</b> (upstream, unchanged)</summary>

<div align="center">

  <img src="assets/brand/app_logo_wordmark.png" alt="Nuvio" width="300" />

  <p>
    A free, open-source media app for your phone, your desktop, and the TV you already own.
    <br />
    Bring your own sources. Nuvio turns them into a library with artwork, ratings, subtitles, and your place saved on every screen.
  </p>

[Website](https://nuvio.tv) · [GitHub releases](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) · [Support Nuvio](https://nuvio.tv/support)

</div>

## Get Nuvio TV

Nuvio TV supports **Samsung Tizen TVs from 2018 onward (Tizen 4+)** and **LG webOS TVs from 2020 onward (webOS 5+)**.
The startup compatibility baseline is Samsung Tizen 4.0 / Chromium 56 and LG webOS 5.0 / Chromium 68 when the platform reports those versions.

Platform capabilities are intentionally version-dependent:

- **Samsung Tizen 4.x** — the app and direct playback are supported, but torrent/P2P playback is unavailable by design. Some advanced audio and subtitle features may also be limited.
- **Samsung Tizen 5.x** — torrent/P2P playback is supported through the bundled local EngineFS service. The packaged PluginService, plugin execution and remote plugin synchronization also run on Tizen 5.x, including the Node 4.4.3 service runtime of Tizen 5.5.
- **Samsung Tizen 6+** — torrent/P2P and the packaged PluginService are supported. Plugin execution requires the packaged service plus the TV runtime's Worker and WebAssembly support. Tizen 6 and later use the same current Tizen service pipeline.
- **LG webOS 5.x** — torrent/P2P and the packaged plugin service are supported, with the limited plugin resource quotas used by the older webOS runtime.
- **LG webOS 6+** — torrent/P2P and the packaged plugin service are supported with the modern plugin resource quotas.

On Tizen 5+ and LG webOS, torrent/P2P uses only the bundled local companion service; no external torrent streaming server is configured or required.

- [Nuvio TV Installer](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for Windows, macOS, and Linux
- [Nuvio TV Installer for iPhone and iPad](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) as an unsigned IPA, also available as an [AltStore/SideStore source](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest/download/NuvioTVSmart-Installer-AltStore.json)
- [Nuvio TV Installer for Android](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) as an APK for phones and tablets
- [Samsung Tizen WGT](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation
- [LG webOS Homebrew repository](https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json)
- [LG webOS IPK](https://github.com/NuvioMedia/NuvioTVSmart/releases/latest) for manual installation

## Build from source

```bash
git clone https://github.com/NuvioMedia/NuvioTVSmart.git NuvioTVSmart
cd NuvioTVSmart
npm install
npm run build
```

Build TV packages with:

```bash
npm run package:tizen
npm run package:tizen:store
npm run package:webos
```

`package:tizen` creates the unsigned WGT used by development and the Nuvio TV Installer. The installer signs it locally for the target TV before installation. `package:tizen:store` is a separate Seller Office build: it requires Tizen Studio/Web CLI and a configured security profile, and creates the signed Store package with the local EngineFS service included so Tizen 5+ retains torrent/P2P playback. Tizen 4 still reports P2P as unsupported at runtime. Nuvio TV is built with JavaScript, HTML, CSS, and platform TV APIs. Building requires Node.js and npm; package installation additionally requires the relevant Tizen or webOS tools.

## License

[GNU General Public License v3.0](./LICENSE)

</details>
