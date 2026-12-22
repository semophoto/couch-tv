# Change notes: TV settings and the way back to Samsung's home

Branch `fix/samsung-tv-settings`, 22 December 2026, for issue #1. Based on 0.13.40 plus `fix/glass-settings-lag`.

**Not yet tried on a real TV.** Checked with the unit tests and in Chrome with a pretend Tizen (gear menu, Studio
widget, Studio dock; Night, Classic and a Studio design).

## The bug

TV settings launched `com.android.tv.settings`, an Android app no Samsung has. `launch()` answered "opened" before
Tizen refused it, so nothing came up and nothing was said.

## What changed

| File | Change |
|---|---|
| `samsung/app/tizen.js` | `openSettings()`, `openStockHome()`, `hasStockHome()`, and `openFirst()`, which tries each step in turn |
| `tv-home/web/app.js` | the `couchtv-open` listener and `tvNote()` (the notice), `stockHomeRows()` (the button in Home settings, This TV) |
| `tv-home/web/app.css` | `.tv-note`; and a missing `}` after `.tile.has-new .caption span`, so rules after it (`.sr-only`) apply again |
| `tv-home/web/i18n.js` | 6 new strings in every language: `stock_home*`, `tv_settings_opening`, `tv_settings_key` |
| `bridge/samsung.py` | "settings" presses `KEY_MENU` instead of asking the TV for the Android app |
| `tests/` | `test_samsung_app.js`, `test_samsung_settings.py`; `test_settings_words_i18n.js` no longer stops at en-GB |

TV settings tries these, 2.5 seconds each, and stops when couch-tv's page loses the screen or the focus:

1. `com.samsung.tv.csfs` with `entry_point=quicksetting_key` and `__NO_RAISE_WINDOW=enable`: what the remote's
   Settings key does, from the S85F's own manifest
2. `com.samsung.tv.coba.setting`
3. `org.tizen.menu`
4. with a bridge: `POST /api/launch {"app": "settings"}`, which presses `KEY_MENU`

Parts the TV does not list go last of the three. If nothing takes the screen, a notice says so.

The button in This TV launches `com.samsung.tv.csfs`. It does not press Home when the TV lists that app, because Home
opens couch-tv once the Home button is redirected (`feat/home-button-redirect`).

## If something breaks

| What you see | Where to look |
|---|---|
| Samsung's home opens, not the settings menu | step 1's `entry_point` was ignored: move or remove it in `openSettings()` |
| The quick menu opens, then another settings screen over it | the page got no `blur` from the menu: raise `OPEN_WAIT`, or drop the later steps |
| "did not open" shows although a menu is open | the same cause, in `openFirst()` |
| "did not open" and nothing came up | build with `--log-url` and read the `settings:` lines: each launch and its error |
| No button in This TV | the TV does not list `com.samsung.tv.csfs` and there is no bridge: `hasStockHome()` |
| Something looks different on every TV | the `}` fix in `app.css` |
| The phone remote's Settings acts differently | `SETTINGS_PACKAGE` in `bridge/samsung.py` |

## Undo

Both commits, newest first (keeps the glass lag fix):

```sh
git revert --no-edit 99a94dc2 880b4915
```

Then build and install the Samsung app again, and restart the bridge.
