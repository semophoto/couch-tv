// Home settings is a solid page with no blur of its own, in Glass too, and the home behind it is hidden, so
// the browser does not draw or blur either on every press (a 2025 Samsung was slow there with Glass on).
const fs = require('fs');
const path = require('path');
const assert = require('assert');

console.log('Running Home settings cheap-draw tests...');
const css = fs.readFileSync(path.join(__dirname, '../tv-home/web/app.css'), 'utf8');

// the home behind the settings page is hidden, not removed
const hide = css.match(/html\.setting #bg,[\s\S]*?html\.setting #rem-chips \{ visibility: hidden; \}/);
assert(hide, 'the home behind Home settings is hidden');
for (const sel of ['html.setting #bg', 'html.setting #bgvid', 'html.setting #scenes', 'html.setting #ambient-lighting', 'html.setting #weather-canvas', 'html.setting header.top', 'html.setting main.home']) {
  assert(hide[0].indexOf(sel) >= 0, `${sel} is hidden`);
}
assert(hide[0].indexOf('display: none') < 0, 'hidden with visibility, so code can still measure it');

// the panel is fully opaque while the home is hidden (OLED's own near-black is already solid)
assert(/html\.setting:not\(\.theme-oled\) \.settings \{ background: #0a080c; \}/.test(css), 'the settings panel is fully opaque');

// Glass: no blur and no see-through page (the rules for WebViews with no blur at all are left out)
const live = css.replace(/@supports not [^{]*\{[\s\S]*?\n\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = live.match(/[^{}]+\{[^{}]*\}/g);
const panels = rules.filter((r) => /\.set-(side|main)\b/.test(r.split('{')[0]));
assert(panels.some((r) => r.indexOf('.glass .set-side') >= 0), 'Glass still styles the two panels');
for (const r of panels) assert(!/backdrop-filter/.test(r), `no blur on the panels: ${r.trim().split('\n')[0]}`);
const page = rules.filter((r) => /\.glass \.settings\s*(,|$)/.test(r.split('{')[0]));
assert(!page.some((r) => /background:[^;}]*rgba\(/.test(r)), 'Glass does not make the page see-through again');

// frost.js watches the "setting" class so it draws its glass again once settings closes
const frost = fs.readFileSync(path.join(__dirname, '../tv-home/web/frost.js'), 'utf8');
const keys = frost.match(/var KEYS = \/\^\((.*?)\)\$\//);
assert(keys, 'frost.js has a KEYS class list');
assert(keys[1].split('|').indexOf('setting') >= 0, 'frost.js watches the setting class');

console.log('Home settings cheap-draw tests passed.');
