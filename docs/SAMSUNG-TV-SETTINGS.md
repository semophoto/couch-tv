# Change notes: TV settings and the way back to Samsung's home

Branch `fix/samsung-tv-settings`, 22 December 2026, for issue #1. Based on 0.13.40 plus `fix/glass-settings-lag`.

**Tried on a real TV** (S85F, Tizen 10, 22 December 2026): the gear menu, TV settings and Back to TV-UI work.
Measured there: Back from a settings menu opened by the remote's own Settings key or by the bridge's `KEY_MENU`
closes only the menu; Back from one opened by our launch of `com.samsung.tv.csfs` hides couch-tv behind
Samsung's home instead, which is why the bridge step now goes first.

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

1. with a bridge: `POST /api/key {"key": "settings"}`, exactly what the phone remote sends, which presses
   `KEY_MENU` — first, because on the S85F (measured 22 December 2026) a menu opened this way takes Back
   correctly, and it works on a bridge without the settings launch too
2. `com.samsung.tv.csfs` with `entry_point=quicksetting_key` and `__NO_RAISE_WINDOW=enable`: what the remote's
   Settings key does, from the S85F's own manifest
3. `com.samsung.tv.coba.setting`
4. `org.tizen.menu`

Without a bridge the three app launches are tried in that order. Parts the TV does not list go last of the
three. If nothing takes the screen, a notice says so.

The button in This TV launches `com.samsung.tv.csfs`. It does not press Home when the TV lists that app, because Home
opens couch-tv once the Home button is redirected (`feat/home-button-redirect`).

## If something breaks

| What you see | Where to look |
|---|---|
| Samsung's home opens, not the settings menu | the csfs launch's `entry_point` was ignored: move or remove it in `openSettings()` |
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
