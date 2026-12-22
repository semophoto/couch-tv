# Home-button redirect on Samsung — what was actually done (S85F / Tizen 10)

Status: **DONE and live on the S85F.** The remote's Home button opens the couch-tv home
(`CouchTVApp.Home`), the redirect is applied and **left in place**, and the revert path is
kept. Verified 2026-12-22 with Salem at the TV: he pressed the physical Home button and
Couch TV opened. Final on-TV read-back (`control query`):

- `home_operation = CouchTVApp.Home`
- `db/appfw/home_appid = CouchTVApp.Home`
- `db/menu/smart_hub/ontvsetting/auto_start = 0` (Home button ONLY; power-on boot OFF)
- unchanged == baseline: `startup_appid = org.tizen.tv-viewer`,
  `booting_appid_backup = org.tizen.tv-viewer`, `first_screen/type = 2WypXqAbpb.CleanFrame`

This doc replaces the original feature plan. It records the real procedure, the guards as
re-derived for this TV, the transport that actually worked on Tizen 10, and the caveats
found along the way. The method adapts arn0-tv's guarded native helpers (see Sources);
guards, key names and transport were re-derived on the real TV, not copied.

## The gap

On Samsung TVs, couch-tv installs as an app but the remote's Home button still opens
Samsung's own home (`com.samsung.tv.csfs`). Google TV / Android TV / Fire TV get a real
Home-button takeover; Samsung does not. There is no public API for assigning the Home
button — the trick is undocumented platform preferences (vconf keys + the app-operation
table), which a firmware update can change or undo.

## Guards (re-derived for the S85F — do not weaken)

Both helpers refuse to run unless ALL of these hold:

1. **32-bit process** (armv7, `IntPtr.Size == 4`).
2. **`getuid() == 0`** — root via the hyperuart transport. arn0-tv's reference TV ran as
   uid 901 (Developer Mode appinstall-tpk); that transport is dead on this Tizen 10 TV,
   so the guard is uid 0, not 901.
3. **Firmware string** `T-PTMFUABC-0100` present in `/etc/prd_info.ini`
   (77" S85F OLED QA77S85FAEXSA, Tizen 10 / 25_PTM_QD_T10).
4. Runner-side **model guard**: the TV's port-8001 REST API must report
   `modelName == QA77S85FAEXSA`, checked BEFORE anything is staged.

Guards are per-device. On another TV, re-derive them (firmware string, uid, bitness);
never copy these blindly and never weaken them to make a run pass.

## Transport that worked (Tizen 10)

- **Root via the `hyperuart_vddebugmenu` transport** (`sdb connect 10.10.0.115:26101`,
  sdb v4.2.36). The uid-901 `appinstall-tpk` transport CleanFrame/arn0-tv use does not
  work on this TV.
- **`sdb push` does not land in `/tmp`** on this TV (reports ok, file never appears), so
  everything stages in `/home/owner/share/tmp/sdk_tools` and is cleaned up after.
- **The hyperuart shell truncates command lines over ~150 chars**, and Tizen's `uep/bash`
  refuses **unsigned `.sh` files** — so there is no wrapper script. The runner sends a
  direct `cd <dir> && /usr/bin/dotnet ...` command and stages the baseline under the short
  name `cb.json` to fit.
- The helpers run in the build container (tv-bridge is SSH-unreachable from there); they
  are re-staged on every run and the runner cleans up after itself.

## Files

- `samsung/native/Query.cs` (+ `CouchHomeQuery.csproj`, `run-query.sh`) — read-only query
  helper; prints the current home/startup values. Verified on the S85F.
- `samsung/native/control/Control.cs` (+ `CouchHomeControl.csproj`) — the control helper
  (assembly `couchhomecontrol`): `query` / `verify` / `apply` / `restore`.
- `samsung/native/run_home.py` — the runner: model guard -> stage -> run as uid 0 over
  hyperuart -> capture -> clean up. Built for `linux-arm` (32-bit) with
  `dotnet publish samsung/native/control`.
- **Baseline: `/home/hermes/samsung/couch-tv-home-baseline.json`** — off the TV, off the
  repo, **never committed** (path via the `BASELINE` env var; on tv-bridge set it to
  `/home/couchtv/couch-tv-home-baseline.json`). It holds the pre-redirect Samsung-home
  state in Control.cs shape `{Home, Strings, Autostart}`. `save-baseline` refuses to
  overwrite an existing baseline unless `--force`, so a later (applied-state) run can
  never clobber it.

## Runner usage

```sh
python3 samsung/native/run_home.py query            # read-only snapshot (default)
python3 samsung/native/run_home.py save-baseline    # write the baseline (refuses to clobber)
python3 samsung/native/run_home.py control query    # read-only snapshot (no baseline needed)
python3 samsung/native/run_home.py control verify   # live == baseline? (DRY: no writes)
python3 samsung/native/run_home.py control apply    # baseline -> CouchTVApp.Home (writes)
python3 samsung/native/run_home.py control restore  # CouchTVApp.Home -> baseline (writes)
```

Env overrides (so it can run on the bridge host without edits): `SDB` (sdb binary path),
`TV` (serial host:port, default `10.10.0.115:26101`), `TV_IP` (for the 8001 model guard),
`HELPER_DIR`, `CONTROL_DIR`, `BASELINE`.

## What `apply` writes (and what it only reads)

Written (each write is read back; a mismatch throws and auto-restores the baseline):

- `main` app-control operation (via `app_operation_set_current_app`) -> `CouchTVApp.Home`
- `db/appfw/home_appid` -> `CouchTVApp.Home`, via `/usr/bin/vconftool set -f -t string`
- `db/menu/smart_hub/ontvsetting/auto_start` — written back **unchanged** from the saved
  baseline. On this TV it is `0`: a no-op write that pins the value, and the run prints
  `COUCH_AUTO_START_ZERO` so the output carries the warning.

Read-only into the baseline: `db/appfw/startup_appid`, `db/appfw/booting_appid_backup`,
`db/first_screen/type`. `apply` also checks the package dir
`/opt/usr/home/owner/apps_rw/CouchTVApp` exists (package name `CouchTVApp`, NOT the app id
`CouchTVApp.Home`).

Safety properties: `apply` refuses unless the live values match the saved baseline
exactly; mid-apply failure auto-restores the baseline; `restore` refuses if a value
changed to something that is neither baseline nor launcher.

## auto_start = 0 (Salem's decision: Home button only)

`auto_start` controls booting into the home app at power-on; it does **not** gate the Home
button — the Home button resolves the `main` operation via `app_operation`, which works at
`auto_start=0` (proven on this TV; the home assignment survives reboot at `0`). Salem's
call for this TV: **Home button only, keep `auto_start = 0`** (power-on boot off). If a
future TV needs power-on boot, set it to `1` with a one-off `vconftool set` and watch the
side effect one community guide reports: the platform update also rewrote `startup_appid`
to the launcher.

## Recovery

- **Revert the redirect:** `python3 samsung/native/run_home.py control restore` — puts
  `com.samsung.tv.csfs` and the baseline values back. This is the tested path (used during
  the live test: restore -> Home opened Samsung's home again).
- **Escape hatch caveat:** the planned "Samsung Home" entry in couch-tv Home settings does
  **not exist** (never built; Salem chose to skip it and rely on `restore`). The gear
  tile's "TV settings" entry launches `com.android.tv.settings` (an Android package) and
  cannot open Samsung's home on this TV. Until that entry is built, `control restore` is
  the only way back to Samsung's home.
- **After a firmware update:** these are undocumented preferences — re-run the read-only
  query (`run_home.py control query`) and re-verify before trusting the redirect.

## Tizen-10 caveats found (what the arn0-tv method needed here)

All probed on the real TV:

- **READ home via aul**, and **READ string keys via `/usr/bin/vconftool get`** (native,
  fresh process: reliable). In-process `vconf_get_str` on `db/appfw/home_appid` is flaky
  (null on most consecutive reads).
- **WRITE `db/appfw/home_appid` via `/usr/bin/vconftool set -f -t string`.** In-process
  `vconf_set_str` returns rc=-1 on this TV. The couchroot "privilege fields became 0"
  theory is **ruled out**: `buxton2ctl get-read-priv`/`get-write-priv system
  db/appfw/home_appid` both already return
  `http://tizen.org/privilege/internal/default/public` (same as `auto_start`, which
  `vconf_set_int` writes fine). So rc=-1 is a vconf client issue, not a privilege issue;
  no `buxton2ctl set-*-priv` fix is needed.
- **`app_operation_set_current_app` does NOT update `db/appfw/home_appid`** (probe: set
  main op -> `CouchTVApp.Home`, `home_appid` stayed `com.samsung.tv.csfs`). `apply`
  therefore writes `home_appid` explicitly, exactly as arn0-tv does.
- **Package dir is `/opt/usr/home/owner/apps_rw/CouchTVApp`** — package name `CouchTVApp`,
  NOT the app id `CouchTVApp.Home`.
- **`libapp-context-manager-common.so` + `util_is_appbooting_supported_webapp_byappid`
  exist on Tizen 10** (`launcher_boot_supported=1`), so the boot-eligibility check is kept.
- **First Home press after apply may not take** (observed once during the live test: 1st
  press opened Samsung's home, 2nd opened Couch TV). Most likely a propagation/cache delay
  after the vconf write; not investigated further. If it happens: wait a few seconds and
  press Home again before diagnosing.

## Known limits

- No compatibility claim beyond the S85F (QA77S85FAEXSA, Tizen 10, firmware
  `T-PTMFUABC-0100`). Guards must be re-derived per device.
- A firmware update can change or undo these preferences; re-query after any update.
- The "Samsung Home" escape entry in couch-tv Home settings is not built yet.

## Sources

- arn0-tv README: https://github.com/NelsonEU/arn0-tv
- arn0-tv TV setup guide (the detailed method, guards, keys, recovery):
  https://github.com/NelsonEU/arn0-tv/blob/main/docs/setup-tv.md
- arn0-tv helper source: https://github.com/NelsonEU/arn0-tv/tree/main/native
  (`Query.cs`, `Control.cs`)
- CleanFrame (the method arn0-tv's Home-button approach follows, documented on a 2024
  Frame): https://github.com/nthnclrk/CleanFrame
- couch-tv Samsung setup (current state, no Home-button takeover):
  https://github.com/Seagey/couch-tv/blob/main/docs/SAMSUNG.md
- Samsung developer docs (Developer Mode / sdb): https://developer.samsung.com/smart-tv