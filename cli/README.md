# wow.export CLI

Exports terrain, its models and game tables from the console, using the wow.export app's own code.
It does not export textures, game objects or glTF.

## Setup

You need [Node.js](https://nodejs.org/) 22.13 or newer. In this folder, run once:

    npm install

The CLI also needs the app's `mmap` addon, `node_addons/mmap/build/Release/mmap.node`. If you have
built the app, it is already there. Otherwise build it with the C++ build tools for your system and
Python installed:

    cd ../node_addons/mmap
    npm install
    npx node-gyp rebuild

## Use

Double-click `wow.export-cli.cmd`, or run it without arguments, to choose everything in an
interactive dialog. Tab completes folder names, and Delete unticks everything in a list. Before it
starts, and again when the export is finished, it shows the command that does the same.

In scripts, use the commands (`wow.export-cli --help` lists every option):

    wow.export-cli builds
    wow.export-cli maps   --product wow_classic_era
    wow.export-cli export --product wow_classic_era --maps kalimdor,azeroth --tables AreaTable,Map --out D:\export
    wow.export-cli export --source local --local-path "C:\World of Warcraft" --product wow_classic_era --maps 1 --tiles 31_35 --out D:\export

Files go to `<out>/<product>/<version>/`.

- **Exit codes:** 0 success, 1 something failed, 2 wrong arguments, 130 cancelled. Failed tiles and
  models are listed at the end; the rest of the export is still complete.
- **Encrypted data:** Blizzard encrypts some content that is not released yet. Table rows whose key is
  not public are left out and listed at the end, which does not count as a failure. Encrypted models
  are listed as failed. Exporting again once a key is published adds them, so the same version can
  give more data later.
- **Output:** results go to stdout (`--json` for JSON), progress and messages to stderr.
- **Ctrl+C** finishes the tiles in progress and stops. Press it again to quit at once.
- **Liquids** (`--export-liquids`, on by default) also writes `<wmo>.liquid.json` beside each WMO
  that has water, lava or slime.
- **`--skip-existing`** continues an export that was stopped or had failures.
- **`--jobs`** sets how many tiles are exported at the same time. By default
  this is chosen from the number of cores, the free memory (each worker needs a little over 2 GB) and the
  number of tiles, up to 8. Workers are only started while there is memory for them. If one crashes
  anyway, the tile it was on is reported as failed and the others continue.
- **Data** is kept in `%LOCALAPPDATA%\wow.export-cli`: downloads, logs and the last answers of the
  dialog. Set `WOW_EXPORT_CLI_DATA` to use another folder. The app's own settings and cache are never
  touched. After an export, logs older than 14 days and downloads that were not used for 30 days are
  deleted, unless you pass `--no-clean`. `wow.export-cli cache clear` deletes all downloads.

## Updating to a new wow.export version

The CLI replaces or extends parts of the app's code while it runs (`src/host.js`, `src/hooks.js`).
Outside this folder only two files differ from upstream:

- `src/js/3D/exporters/ADTExporter.js`: maps without MAID entries, failed models are returned to the
  caller, and WMO files are named after their doodad sets
- `src/js/3D/loaders/WMOLoader.js`: reads the `MPY2` chunk, needed for collision

To update:

1. Before merging, export a tile that has buildings on it:

       wow.export-cli export <source and build> --maps kalimdor --tiles 40_29 --out before

2. Merge upstream: `git fetch origin`, then `git merge origin/main` on the `cli` branch. Keep the
   changes to the two files above if they conflict. `git diff origin/main --stat -- . ":!cli"` must
   list only those two.
3. Run `npm test` here. A test fails with the name of the function if the CLI depends on something
   that upstream renamed or removed.
4. Export the same tile of the same build to `after` and compare:

       node test/compare.js before/<product>/<version> after/<product>/<version>

   Differences should be explained by upstream's changelog.
