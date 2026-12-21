# Feature plan: Home-button redirect on Samsung (guarded native helpers)

Status: P2 done — runner `samsung/native/run_home.py` (model guard -> stage -> run -> capture -> clean up; `save-baseline` mode) plus an off-TV baseline in Control.cs shape `{Home, Strings, Autostart}` (matches P0's `baseline-s85f.json`; path via the `BASELINE` env var, never committed). It runs as uid 0 over the hyperuart transport, in the build container (tv-bridge is SSH-unreachable from here); the helper is re-staged every run and the TV's settings are left unchanged. P1 done — read-only query helper `samsung/native/Query.cs` (runner `run-query.sh`) verified on the S85F (uid 0, 32-bit, firmware `T-PTMFUABC-0100`). Control.cs (apply/restore) is next.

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