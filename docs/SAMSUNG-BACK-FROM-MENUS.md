# Samsung: Back from the TV settings and Inputs menus (issue #2)

Status, 22 December 2026: **stopped, not finished.** Work on this branch ended before the Inputs part was solved.
Nothing here is merged.

**The aim:** Back from a Samsung menu opened by couch-tv closes only that menu, in one press, with couch-tv still on
the screen. The Inputs menu has to stay Samsung's own, because its sources then run with game mode and 120 Hz.

## What is on this branch

| Part | State |
|---|---|
| TV settings: with a bridge, press the remote's Menu key first (`openSettings()` in `samsung/app/tizen.js`) | Written, unit tests pass. **Not confirmed on a TV with this exact version.** |
| Inputs: keep Samsung's own menu and return to couch-tv on Back | **Not solved.** Leads below. |
| `samsung-back-from-menus/inputs-own-list-fallback.patch` | Not applied. Couch-tv's own input list instead of Samsung's. HDMI then plays in a `tizen.tvwindow` over couch-tv; nobody has checked game mode or 120 Hz there. |
| `samsung-back-from-menus/back-trace.patch` | Not applied. Test builds only: a small box that shows the last 14 key and window events. |

Both patches apply on top of the settings commit (`git apply docs/samsung-back-from-menus/<file>`), one at a time.

## Measured on a 2025 S85F (Tizen 10)

| How the menu was opened | One Back |
|---|---|
| Settings, the physical remote's key | right: only the menu closes |
| Settings, phone remote (`POST /api/key {"key": "settings"}`, `KEY_MENU`) | right |
| Settings, our launch of `com.samsung.tv.csfs` | wrong: Samsung's home replaces couch-tv, a second Back closes the menu |
| Settings, a test build that sent `POST /api/launch {"app": "settings"}` first | wrong. Why was not established; the next version sends what the phone sends |
| Inputs, `POST /api/key {"key": "input"}` (`KEY_SOURCE`), from couch-tv or the phone | wrong, the same way |

- No Back key reaches couch-tv's page while a Samsung menu is open. The page gets `blur` when the menu opens and
  `visibilitychange` (hidden) after Back.
- Choosing an HDMI input gives the same two events. `tizen.tvwindow.getSource()` still names the old input at that
  moment, and the page's timers stop while it is hidden. So the page cannot tell Back from choosing an input in time,
  and reopening couch-tv whenever it is hidden would pull people out of the input they chose.

## Tried and dropped

Cancelling Back's `keyup` in the page. It passed its tests and did nothing on the TV, because the page never gets
that key.

## Leads for Inputs, none of them tested

From the manifest and the text strings of Samsung's home app, `com.samsung.tv.csfs` (a .NET app):

- Its manifest ties the Source key (`XF86Display`) to a launch of itself with `entry_point=source_key`, and the
  Settings key (`XF86KeyQuickSetting`) to `entry_point=quicksetting_key`, both with `__NO_RAISE_WINDOW=enable`. So the
  same app opens both menus.
- It also contains the entry points `quick_source` and `partial_menu`, and the names `__TVCONTEXT_PREV_APP__` and
  `CallerApplicationId`.
- A guess: one of those two names tells it which app to return to after Back. The next step would be a launch with
  `entry_point=source_key` or `quick_source` plus `__TVCONTEXT_PREV_APP__` set to couch-tv's app id, then one Back.

## Unit tests

The new settings tests in `tests/test_samsung_app.js` fail on `main` and pass here. The full JavaScript suite gives the
same result on this branch and on `main`: 119 files pass, and the same 9 fail on both.
