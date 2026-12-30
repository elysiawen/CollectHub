# CollectHub

CollectHub is a desktop app for organizing and downloading your likes and favorites from **Douyin**, **Xiaohongshu (RedNote)**, and **Pixiv**. Browse your collection by account or author, save works to a shared local library, and open them in a standalone player.

Built with **Electron 38 + React 19 + TypeScript + SQLite**.

## Features

- **Multi-platform, multi-account**
  - Add multiple accounts per platform; each account uses its own persistent browser partition and login session.
  - Switch accounts without interfering with other accounts' data or running tasks.
- **Collection & sync**
  - Likes: supports “Collect New” (scans from the top and stops after hitting already-collected works) and “Full Collect”.
  - Favorites: full sync, incremental “new” sync, folder (Pixiv tags) sync, and per-folder browsing.
  - Real-time task progress and pause / resume / stop controls with resumable checkpoints.
- **Online browsing**
  - Unified likes / favorites browser with search, platform/account/type/year/month filters, sorting, and pagination.
  - Download a single work from its context menu, select multiple works, or download everything matching your filters.
  - Remove likes or favorites from your platform account individually or in batches. Downloaded files stay in your local library.
- **Highest-quality downloads**
  - Downloads the best available video/image/live-photo/music files according to your content preferences.
  - Gallery works save their original images without an extra cover; video works and Pixiv ugoira save a cover as needed.
  - Concurrent file downloads (up to 3), resumable `.part` files, automatic skip of completed files, and task history management.
- **Local library**
  - One shared local library across accounts, with platform/account filters, folders, multi-select, delete, and re-download.
  - The Local Library and author pages show up to 50 works per page. CollectHub prioritizes visible covers and preloads nearby rows as you scroll.
  - Works in progress or downloaded works can be played locally without relying on the platform.
  - Local library data lives in its own database inside the download directory, so it can travel with your files or be restored by selecting its folder in Settings.
- **Author pages**
  - Click an author's name to see their profile and the works you've collected or downloaded. The window follows the app's light or dark theme and shows an ink-wash landscape when the author has no banner.
  - Open a profile from Likes or Favorites to see **Collected works** (已采集) for the current account. Open it from the Local Library to start on **Local downloads** (本地作品), with collected works scoped to all accounts on that platform.
  - Use the sticky toolbar to switch accounts, search, filter by media type or publication date, and sort by publication, collection, or download time. Play works, download a selection, or manage local files directly from the gallery.
  - By default, CollectHub requests the author's avatar, banner, bio, and statistics from the platform. Turn off **Settings → 常规 → 本地库与作者页 → 联网获取作者资料** to use saved author details the next time you open a profile.
- **Standalone player**
  - Videos resume from the saved position. Hover over the timeline to preview a timestamp, then click or drag to seek.
  - Galleries start at the first image and support live photos and background music. Use the side arrows or click a timeline segment to jump to an image. Galleries with more than 30 images use a slider.
  - Open the playlist, work details, or online comments and replies alongside the media. Clean mode hides the controls and side panel until you exit it.
  - Adjust playback speed, shuffle the queue, or enable continuous playback to preload the next work. The player remembers your volume setting (50% by default).
- **Privacy-first local storage**
  - CollectHub stores account data, preferences, playback progress, and download records on your device.
  - Downloaded files are stored under a download root directory that you choose.

## Supported Platforms

| Platform | Likes | Favorites / Folders | Notes |
| --- | --- | --- | --- |
| Douyin | ✅ | ✅ | Video, gallery, live photo |
| Xiaohongshu (RedNote) | ✅ | ✅ | Works via the real web session; expired `xsec_token` is refreshed automatically from your lists or by searching the work title on demand |
| Pixiv | — | ✅ | Favorites only (public + private merged); tags as folders; original quality; ugoira archive support |

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 26 is recommended to match CI. The database tests use the built-in `node:sqlite` module.
- [pnpm](https://pnpm.io/) 11.22.0, pinned in `package.json`
- Windows (primary target), macOS, or Linux
- A valid login for the platforms you want to use

### Install

```bash
pnpm install
```

`postinstall` runs `scripts/ensure-electron.mjs` to make sure the Electron binary is available.

### Run in development

```bash
pnpm dev
```

### Build & preview

```bash
pnpm build
pnpm start
```

### Package locally

```bash
pnpm package:win    # Windows x64 + arm64 (NSIS installer + zip)
pnpm package:mac    # macOS x64 + arm64 (dmg + zip, run on macOS)
pnpm package:linux  # Linux x64 + arm64 (AppImage + deb, run on Linux)
```

Output is generated by `electron-builder` (see `electron-builder.yml`) into `dist/`.

### Automatic builds

`.github/workflows/build.yml` runs on GitHub Actions when a version tag (`v*`) is pushed, or manually via **Actions → Build → Run workflow**.
For each platform it runs unit tests, builds, packages both `x64` and `arm64` on a single runner,
uploads the artifacts, and (for version tags only) publishes them to a GitHub Release.
The Release is created first, and each platform uploads its installers and update metadata as soon as
that platform finishes, without waiting for the other platforms:


| Runner | Architectures | Artifacts |
| --- | --- | --- |
| `windows-latest` | x64, arm64 | NSIS installer (`CollectHub-Setup-<version>-<arch>.exe`, plus combined multi-arch installer) and portable zip |
| `macos-latest` | x64, arm64 | `.dmg` and `.zip` (unsigned; allow the app in macOS Gatekeeper on first launch) |
| `ubuntu-latest` | x64, arm64 | `.AppImage` and `.deb` |

The workflow uses Node.js 26 and pnpm 11.22.0. Ordinary pushes to `main` and pull requests do not trigger builds.

For a manual build, run the **Build** workflow from the **Actions** tab and pick the `main` branch. The packaged installers are kept as downloadable workflow artifacts; no GitHub Release is published for a manual run on a branch.

To publish a new version:

1. Update `version` in `package.json`; the pushed tag must match it exactly (for example `1.0.1` → `v1.0.1`).
2. Commit and push to `main`.
3. Create and push the tag, e.g. `git tag -a v1.0.1 -m "CollectHub v1.0.1" && git push origin v1.0.1`.

### Auto update

Packaged builds check GitHub Releases for updates on launch. You can also check manually under **Settings → 数据与更新 → 软件更新**.
The workflow uploads the update manifests (`latest*.yml`) and `.blockmap` files needed by `electron-updater`.

- **Windows**: supported for the NSIS installer build.
- **Linux**: supported for AppImage; `.deb` users update manually.
- **macOS**: automatic updates require a signed and notarized app; unsigned builds show a link to the Releases page instead.

The first release that contains `latest*.yml` assets is required before auto-update can work.

### App icon

The vector master is `build/icon.svg`; `build/icon.png` (1024×1024) and `build/icon.ico`
(16–256 multi-size) are rendered from it and used by the installers and the in-app UI
(`src/renderer/src/assets/icon.png`).

### Checks

```bash
pnpm typecheck   # TypeScript check
pnpm test        # Vitest unit tests
pnpm build       # typecheck + production build
```

## Usage Overview

1. Click **Add Account**, choose a platform, and finish login in the opened window.
2. Open **Likes** or **Favorites** under an account:
   - Use **Collect New** to only fetch newly added items.
   - Use **Full Collect** to fetch the complete list.
   - Favorites support folder sync (Pixiv tags become folders).
3. Click a work to play it or click the author's name to browse their collected works and local downloads.
4. Right-click a card to download it, or use the toolbar to download selected works or all matching results.
5. Open **Task Center** (任务中心) to track downloads under **下载任务** and batch removals of likes or favorites under **取消任务**.
6. Open **Local Library** to manage downloaded works, add them to folders, re-download, delete, or play them.
7. Open **Settings** to adjust appearance and browsing (**常规**), downloads (**下载**), playback defaults (**播放**), shortcuts (**快捷键**), or diagnostics and updates (**数据与更新**).

By default, closing the main window hides CollectHub in the system tray. Use the tray menu to restore the window (**显示主窗口**) or quit the app (**退出 CollectHub**). To change this behavior, turn off **Settings → 常规 → 外观与窗口 → 关闭窗口时最小化到托盘**.

### Local cover settings

Open **Settings → 常规 → 本地库与作者页** to adjust covers in the Local Library and the **本地作品** tab on author pages.

- **本地封面** defaults to **缩略图**. CollectHub sizes gallery previews to fit the cards and caches them in memory without writing extra thumbnail files to disk. Choose **原图** to load the original images directly. Both modes reuse existing video covers without recompressing them.
- **封面并发数** limits how many local covers can load at once across the main window and all author windows. Choose **1–10** (default **5**). The limit applies to both modes.

### Signing in again

In **账户管理**, select **重新登录** on the account you want to use. Review the account name in the warning dialog. Select **取消** or press `Esc` to keep the current session.

Choosing **清除并重新登录** closes that account's built-in browser, clears its cookies and site `localStorage` on this device, and opens the login window. This may interrupt online tasks for that account. CollectHub keeps your likes, favorites, downloads, app preferences, and other accounts' sessions.

Sign in with the original platform account. If you close the window before verification finishes, the account stays linked and shows **待登录**.

### Comments and replies

Open an online work from Douyin, Xiaohongshu, or Pixiv and press `C` or click the speech bubble to open the comments panel. Scroll down to load more comments.

- Select **查看回复** or **查看 … 条回复** to expand a thread. On Pixiv, the button omits the count when the platform only indicates that replies exist.
- On Xiaohongshu, a comment may include just one preview reply. Expanding the thread loads the next batch and merges it with the preview, removing duplicates.
- Select **加载更多回复** to continue a thread or **收起回复** to collapse it. If a page fails to load, select **重试** to retry that page while keeping earlier replies visible.

### Default player shortcuts

Customize these keys in **Settings → 快捷键 → 播放器快捷键**. Hover over a player control to see its assigned shortcut.

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `←` / `→` | Seek backward or forward (5 seconds by default), or move between gallery images |
| `P` / `N` | Previous or next work |
| `↑` / `↓` | Raise or lower the volume |
| `M` | Mute or unmute |
| `F` | Toggle fullscreen |
| `H` | Toggle clean mode |
| `L` | Toggle the playlist |
| `C` | Toggle comments for an online work |
| `A` | Toggle continuous playback |

Press `Esc` in clean mode to restore the controls and the previous side panel. Outside clean mode, `Esc` closes the player.

## Data Storage

CollectHub keeps online account data and the local library in two separate SQLite databases:

- **Online database** (app state): `<Electron userData>/collecthub.db`
  - Accounts, likes, favorites, works, folders, download settings, video playback progress, and task history.
  - On Windows this is typically `%APPDATA%/collecthub-desktop/collecthub.db`.
  - Development builds (`pnpm dev`, unpackaged) use a separate `%APPDATA%/collecthub-desktop-dev` directory, so test data never mixes with an installed release.
- **Local library database** (local file catalog): inside the download root, named `local-library.db`
  - Example: if your download root is `F:\ce`, the local database is `F:\ce\local-library.db`.
  - Contains only local file records: downloaded works and their metadata, file paths, tags, and library groups.
  - Paths are stored relative to the download root (for example `pixiv/55758315/146353632`); absolute paths are resolved at runtime by joining the configured download root.
  - Before a download root is chosen, it is stored under `<Electron userData>/local-library/local-library.db` and automatically moves into the download root once a root is selected.
  - Copying the download folder to another computer lets CollectHub pick up the local library automatically after selecting the same download root.
  - Selecting a download folder in **Settings → 下载 → 下载根目录** reads the existing `local-library.db` in that folder when present, or creates a new local library there when none exists.
- **Interface preferences** live in the app's `localStorage`. These include the theme, close-to-tray behavior, local cover mode and concurrency, author profile lookup setting, playback defaults, volume, and keyboard shortcuts.
- Browser sessions: `<Electron userData>/Partitions/collecthub-<accountId>`
- Downloaded files: user-selected download root, organized by platform / author / work (for example `xhs/<authorId>/<workId>`; the database platform id for Xiaohongshu is `xhs`).
- Encrypted/authenticated cookies stay in Chromium's local profile and are never uploaded anywhere by the app.

## Project Structure

```text
CollectHub/
├─ src/
│  ├─ main/                 # Electron main process
│  │  ├─ index.ts           # App bootstrap, windows, IPC, media request headers
│  │  ├─ application.ts     # Command router / app-level orchestration
│  │  ├─ services/          # Auth, collection, favorites, downloads, interactions
│  │  ├─ storage/           # Online/local SQLite stores and worker protocol
│  │  └─ platforms/         # Douyin / xhs / Pixiv adapters & engines
│  ├─ preload/              # Safe renderer bridge
│  ├─ renderer/src/         # React UI
│  │  ├─ main.tsx           # Window selection and stylesheet imports
│  │  ├─ App.tsx            # Main window
│  │  ├─ AuthorWindow.tsx   # Author profiles and works
│  │  ├─ PlayerWindow.tsx   # Standalone player
│  │  ├─ components/        # Pages, media controls, and shared UI
│  │  ├─ thumbnails/        # Shared worker, cover loading queue, and memory cache
│  │  ├─ assets/            # App icon and default author banner
│  │  └─ styles/
│  │     ├─ global.css      # Theme variables, shared controls, and main app
│  │     ├─ author.css      # Author window
│  │     └─ player.css      # Player window and side panels
│  └─ shared/               # Contracts, preferences, IPC channel names
├─ tests/unit/              # Vitest unit tests
├─ scripts/                 # Helper scripts
├─ electron.vite.config.ts
├─ vitest.config.ts
└─ package.json
```

## Architecture Notes

- **Platform engines** use a hidden Electron `BrowserWindow` with a per-account persistent partition to replicate real browser sign-in and requests. This keeps request signing and anti-bot environment handling inside the real page rather than reimplementing it.
- **Local library and online data** share a common presentation layer (`MediaCard`, filters, toolbars, paging), and likes/favorites share `WorkBrowserPage`.
- **Local covers** use a `SharedWorker` to merge duplicate requests across windows, cancel unneeded loads, and resize images off the UI thread. Small static images can skip resizing. The worker evicts the least recently used covers to keep its cache within 256 MiB and 2,000 entries.
- **State consistency**: list queries use identity guards to avoid stale data from previous accounts/filters/pages, and account switching is optimistic in the UI with rollback on failure.
- **Download isolation**: download tasks resolve the correct account per platform item, support pause/stop without race conditions, and resume partial files.
- **Split local storage** keeps the file catalog in `local-library.db` alongside the downloads. The main database holds account data, task history, and video progress. The renderer saves interface preferences in `localStorage`.

## Limitations & Notes

- This project is intended for personal backup and organization of your own liked/favorited content. Please respect each platform's terms of service and applicable laws.
- Platforms change their APIs, DOM, and risk-control rules frequently; selectors, endpoints, or token handling may need updates over time.
- Xiaohongshu note detail access relies on short-lived `xsec_token` tickets issued with list/feed responses. CollectHub automatically refreshes them from your own likes/favorites lists when needed, and falls back to searching the work title in your logged-in web session if the lists do not contain the work, which may add a short delay on the first open after expiration.
- Logged-in content is only available while your platform session remains valid; re-login is required after a session expires.
- Xiaohongshu author profiles are fetched from the mobile web profile page; if the platform asks for verification, a verification window pops up and the profile loads after you complete it. Pixiv's author API does not expose follower counts, so that stat is shown as `—`.
- Electron does not include a browser sandbox for arbitrary external pages; only trusted CollectHub pages can call the local IPC bridge.

## License

MIT
