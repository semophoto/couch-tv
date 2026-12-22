# Feature plan: Home-button redirect on Samsung (guarded native helpers)

Status: P3 done — control helper `samsung/native/control/Control.cs` (query/verify/apply/restore) ported and wired into the P2 runner (`run_home.py control <sub>`). Dry `verify` PASSES on the S85F (live == baseline); **apply NOT run on the real TV yet** (P4, Salem watching). P2 done — runner `samsung/native/run_home.py` (model guard -> stage -> run -> capture -> clean up; `save-baseline` mode) plus an off-TV baseline in Control.cs shape `{Home, Strings, Autostart}` (matches P0's `baseline-s85f.json`; path via the `BASELINE` env var, never committed). It runs as uid 0 over the hyperuart transport, in the build container (tv-bridge is SSH-unreachable from here); the helper is re-staged every run and the TV's settings are left unchanged. P1 done — read-only query helper `samsung/native/Query.cs` (runner `run-query.sh`) verified on the S85F (uid 0, 32-bit, firmware `T-PTMFUABC-0100`).

## The gap

On Samsung TVs, couch-tv installs as an app but the remote's Home button still opens
Samsung's own home (`com.samsung.tv.csfs`). Google TV / Android TV / Fire TV get a real
Home-button takeover; Samsung does not. This feature would make the Home button (and
optionally power-on) open the couch-tv home on Samsung, the way arn0-tv does it.

## How arn0-tv does it (the method to adapt)

There is no public API for assigning the Home button. arn0-tv's approach, tested on a
Q70B / Tizen 6.5 / armv7:

- Two small .NET console helpers in `native/`, run on the TV over the Developer Mode
  connection as UID 901 (no root):
  - `Query.cs` (Arn0HomeQuery) — read-only, prints current values.
  - `Control.cs` (Arn0HomeControl) — `query` / `verify` / `apply` / `restore`.
- **Guards:** both helpers refuse to run unless the process is 32-bit, `getuid()` is 901,
  and `/etc/prd_info.ini` contains the expected firmware string. Guards are per-device and
  must be re-derived for each TV; do not weaken them.
- **Keys written by `apply`:**
  - `main` app-control operation (via `app_operation_set_current_app`) → couch-tv app id
  - `db/appfw/home_appid` → couch-tv app id
  - `db/menu/smart_hub/ontvsetting/auto_start` → written back unchanged from the saved
    baseline (if the baseline is `0`, stop and research separately)
  - Read-only into the baseline: `db/appfw/startup_appid`, `db/appfw/booting_appid_backup`,
    `db/first_screen/type`
- **Safety properties:** every write is read back and a mismatch throws; `apply` refuses
  unless live values match the saved baseline exactly; mid-apply failure auto-restores the
  baseline; `restore` refuses if a value changed to something that is neither baseline nor
  launcher.
- **Order of operations:** `sdb connect` → read-only query → save baseline JSON off the TV
  → `verify` → `apply` → test Home from another app. Recovery: `restore`; keep a
  "Samsung Home" entry in couch-tv settings so the TV's own menus stay one press away.
- **Caveats:** undocumented platform preferences — a firmware update can change or undo
  them; re-run the read-only query after any update. No compatibility claim beyond the
  reference device. arn0-tv ships source but no ready-to-run SDB staging/runner script;
  a normal `sdb shell` is not sufficient — the runner must stage the helper, run it under
  the expected UID, capture output, and clean up.

## What adaptation for couch-tv would look like

1. Port/rewrite the two helpers for the couch-tv Samsung app id and the S85F's firmware
   string (Tizen 10, 2025 — guards and key names must be re-derived, not copied).
2. Decide where the runner lives: the tv-bridge host already has sdb access and pairing,
   so a bridge-side runner script fits the existing architecture.
3. Keep the escape hatch: a "Samsung Home" button in couch-tv Home settings (arn0-tv keeps
   `com.samsung.tv.csfs` reachable for exactly this reason).
4. Per-device baseline file stored off the TV (bridge host), never committed.
5. Re-query after firmware updates; treat `auto_start=0` TVs as untested.

## P3 findings (Tizen-10 adaptations, verified on the S85F)

The control helper is `samsung/native/control/Control.cs` (assembly `couchhomecontrol`),
run by the P2 runner as `run_home.py control {query|verify|apply|restore}`. Guards are
re-derived, not copied: 32-bit + **uid 0** (root via hyperuart) + firmware
`T-PTMFUABC-0100`. Dry `verify` passes on the real TV; apply is NOT run from this card.

What the arn0-tv/CleanFrame method needed on Tizen 10 (all probed on the real TV,
evidence in `p3-probe/`):

- **READ home via aul**, and **READ string keys via `/usr/bin/vconftool get`** (native,
  fresh process: reliable). In-process `vconf_get_str` on `db/appfw/home_appid` is flaky
  (null on most consecutive reads, P0).
- **WRITE `db/appfw/home_appid` via `/usr/bin/vconftool set -f -t string`.** In-process
  `vconf_set_str` returns rc=-1 on this TV (P0). The couchroot "privilege fields became 0"
  theory is **ruled out**: `buxton2ctl get-read-priv`/`get-write-priv system
  db/appfw/home_appid` both already return
  `http://tizen.org/privilege/internal/default/public` (same as `auto_start`, which
  `vconf_set_int` writes fine). So rc=-1 is a vconf client issue, not a privilege issue;
  no `buxton2ctl set-*-priv` fix is needed. `vconftool set -f` is the proven write path
  (change + restore + readback all correct).
- **`app_operation_set_current_app` does NOT update `db/appfw/home_appid`** (probe: set
  main op -> `CouchTVApp.Home`, `home_appid` stayed `com.samsung.tv.csfs`). apply therefore
  writes `home_appid` explicitly, exactly as arn0-tv does.
- **Package dir is `/opt/usr/home/owner/apps_rw/CouchTVApp`** — package name `CouchTVApp`,
  NOT the app id `CouchTVApp.Home`. apply checks this dir exists.
- **`libapp-context-manager-common.so` + `util_is_appbooting_supported_webapp_byappid` exist
  on Tizen 10** (P1 read `launcher_boot_supported=1`), so the boot-eligibility check is kept.
- **Transport limits:** the hyperuart shell truncates command lines over ~150 chars, and
  Tizen's `uep/bash` refuses **unsigned `.sh` files**, so there is no wrapper script; the
  runner sends a direct `cd <dir> && /usr/bin/dotnet ...` command and stages the baseline
  under the short name `cb.json` to fit. `sdb push` does **not** land in `/tmp` on this TV
  (reports ok, file never appears), so everything stages in `/home/owner/share/tmp/sdk_tools`.

**auto_start=0 (the STOP rule).** The baseline `auto_start` is `0` on this TV (and on
couchroot's S90D/Tizen 9). arn0-tv's reference TV had `1`; its docs say stop and research
if `0`. Research: `auto_start` controls booting into the home app at power-on (community
guides: `vconftool set -f -t int .../auto_start 1` "forces the TV to always boot directly
into the home screen"; Settle and CleanFrame both set it to `1` for power-on). It does
**not** gate the Home button — the Home button resolves the `main` operation via
`app_operation`, and P0 proved that works on this TV at `auto_start=0` (couchroot also
confirms the home assignment survives reboot at `0`). So `apply` writes `auto_start` back
**unchanged** (0 -> 0, a no-op write that pins the value) and prints `COUCH_AUTO_START_ZERO`
so the run output carries the warning: the Home-button redirect works, power-on behaviour is
left as-is. The STOP gate is procedural, not code: **P4 runs the first live apply with Salem
watching, and Salem decides whether to keep `0` (Home button only) or set `1` (also try
power-on boot).** Context: CleanFrame was applied to this same TV model on Tizen 9 with
`auto_start` 0 -> 1, but the Home button never opened CleanFrame (that TV later went
Tizen 9 -> 10, so the remap may have been reset) — inconclusive, which is why this is
Salem's call, not a code decision. Note: one community guide reports setting `auto_start` to
`1` also made the platform update `startup_appid` to the launcher — a side effect to watch
if Salem opts for `1`.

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