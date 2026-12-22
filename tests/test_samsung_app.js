// The Samsung app's own pages (samsung/app): kept.js keeps the bridge across a reinstall of the
// plain release package, and update.js says honestly that a Samsung does not update itself.
// Run: node tests/test_samsung_app.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const app = path.join(__dirname, "../samsung/app");
function run(file, sandbox) {
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(app, file), "utf8"), sandbox);
  return sandbox;
}
function storage(mem) {
  return { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
}

console.log("Running Samsung app tests...");

// ---- kept.js ----
{
  const mem = {};
  const built = { COUCH_TIZEN: { bridge: "http://192.0.2.20:5400", key: "abcdefghijkl", tv: "lounge" }, localStorage: storage(mem) };
  built.window = built;
  run("kept.js", built);
  assert.deepStrictEqual(JSON.parse(mem["couch.tizen.kept"]), { bridge: "http://192.0.2.20:5400", key: "abcdefghijkl", tv: "lounge" });

  // later the plain release package goes on: no bridge in it, the kept one is used
  const plain = { COUCH_TIZEN: { bridge: "", key: "", tv: "" }, localStorage: storage(mem) };
  plain.window = plain;
  run("kept.js", plain);
  assert.strictEqual(plain.COUCH_TIZEN.bridge, "http://192.0.2.20:5400");
  assert.strictEqual(plain.COUCH_TIZEN.key, "abcdefghijkl");
  assert.strictEqual(plain.COUCH_TIZEN.tv, "lounge");

  // nothing kept: nothing changes
  const fresh = { COUCH_TIZEN: { bridge: "" }, localStorage: storage({}) };
  fresh.window = fresh;
  run("kept.js", fresh);
  assert.strictEqual(fresh.COUCH_TIZEN.bridge, "");

  // a kept value that is not a plain bridge address is never used
  for (const bad of ["javascript:alert(1)", "http://x/evil?y", "file:///etc", "http://a b"]) {
    const m = { "couch.tizen.kept": JSON.stringify({ bridge: bad }) };
    const s = { COUCH_TIZEN: { bridge: "" }, localStorage: storage(m) };
    s.window = s;
    run("kept.js", s);
    assert.strictEqual(s.COUCH_TIZEN.bridge, "", bad);
  }
  // storage that throws (a private profile) breaks nothing
  const broken = { COUCH_TIZEN: {}, localStorage: { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); } } };
  broken.window = broken;
  run("kept.js", broken);
}

// ---- update.js ----
function updater(version, mem, xhr) {
  const timers = [];
  const s = {
    COUCH_TIZEN: { version }, localStorage: storage(mem || {}), location: { search: "" },
    navigator: { onLine: true }, setTimeout: (f, ms) => { timers.push(f); return timers.length; }, Date,
    XMLHttpRequest: xhr || function () { throw new Error("no network in this test"); },
    document: { hidden: false, body: null, getElementById: () => null, addEventListener() {}, removeEventListener() {} }
  };
  s.window = s;
  run("update.js", s);
  return { U: s.CouchSamsungUpdate, timers, s };
}
{
  const { U } = updater("0.13.3");
  assert.strictEqual(U.newer("0.13.4", "0.13.3"), true);
  assert.strictEqual(U.newer("v0.14.0", "0.13.3"), true);
  assert.strictEqual(U.newer("0.13.3", "0.13.3"), false);
  assert.strictEqual(U.newer("0.13.2", "0.13.3"), false);
  assert.strictEqual(U.newer("0.13.10", "0.13.9"), true);
  assert.strictEqual(U.newer("nonsense", "0.13.3"), false);

  const rel = (tag, assets, extra) => JSON.stringify(Object.assign({ tag_name: tag, assets: assets.map((n) => ({ name: n })) }, extra || {}));
  assert.strictEqual(U.fromRelease(rel("v0.13.4", ["couch-tv-home.apk", "couch-tv-samsung-setup.zip", "couch-tv-samsung.wgt"])), "0.13.4");
  // an Android-only release never asks a Samsung to update
  assert.strictEqual(U.fromRelease(rel("v0.13.4", ["couch-tv-home.apk"])), "");
  assert.strictEqual(U.fromRelease(rel("v0.13.4", ["couch-tv-samsung.wgt"], { prerelease: true })), "");
  assert.strictEqual(U.fromRelease(rel("<script>", ["couch-tv-samsung.wgt"])), "");
  assert.strictEqual(U.fromRelease("not json"), "");

  // the words: honest about how it updates, no "coming soon" or "beta", no "Press Home"
  const w = U.words("0.13.4");
  assert.ok(/does not update itself/.test(w));
  assert.ok(/Samsung setup again/.test(w));
  assert.ok(w.indexOf("couchtv.joshuaseage.com/help/tv-samsung") >= 0);
  assert.ok(!/coming soon|beta|press home|github\.com\/.*SAMSUNG\.md/i.test(w));
}
{
  // it waits for the home to settle, then asks GitHub once a day at most, with no credentials
  const calls = [];
  function FakeXHR() { this.headers = {}; }
  FakeXHR.prototype.open = function (m, u) { calls.push(u); this.u = u; };
  FakeXHR.prototype.setRequestHeader = function (k, v) { this.headers[k] = v; };
  FakeXHR.prototype.send = function () { this.sent = true; this.creds = this.withCredentials; };
  const mem = {};
  const { timers } = updater("0.13.3", mem, FakeXHR);
  assert.strictEqual(calls.length, 0, "nothing is asked before the home settles");
  timers[0]();
  assert.deepStrictEqual(calls, ["https://api.github.com/repos/Seagey/couch-tv/releases/latest"]);
  const again = updater("0.13.3", mem, FakeXHR);
  again.timers[0]();
  assert.strictEqual(calls.length, 1, "once a day at most");
  assert.strictEqual(updater("", {}, FakeXHR).timers.length, 0, "no version: no check");
}
{
  // Home settings, About on a Samsung: an Update couch-tv row with the version and the steps
  // (20 Nov 2026 on a real Frame it said "Web preview" and had no row)
  const calls = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function (m, u) { calls.push(u); };
  FakeXHR.prototype.setRequestHeader = function () {};
  FakeXHR.prototype.send = function () {
    this.status = 200;
    this.responseText = JSON.stringify({ tag_name: "v0.13.7", assets: [{ name: "couch-tv-samsung-setup.zip" }] });
    this.onload();
  };
  const mem = {};
  const { s } = updater("0.13.6", mem, FakeXHR);
  assert.ok(s.TVUP, "window.TVUP is there");
  let st = JSON.parse(s.TVUP.state());
  assert.strictEqual(st.supported, true);
  assert.strictEqual(st.manual, true);
  assert.strictEqual(st.current, "0.13.6");
  assert.strictEqual(st.available, false);
  assert.ok(st.steps.length >= 2 && /Samsung setup again/.test(st.steps[0]));
  // never a button that can't work on a Samsung: the steps, and a QR code for them on a phone
  assert.ok(!st.can_install && !st.self, "a Samsung never installs by itself");
  assert.strictEqual(st.help_url, "https://couchtv.joshuaseage.com/help/update-couch-tv/");
  s.TVUP.check();   // Check for updates now: no once-a-day limit
  assert.strictEqual(calls.length, 1);
  st = JSON.parse(s.TVUP.state());
  assert.strictEqual(st.latest, "0.13.7");
  assert.strictEqual(st.available, true);
  s.TVUP.check();
  assert.strictEqual(calls.length, 2, "asking again looks again");
  s.TVUP.auto(false);
  assert.strictEqual(JSON.parse(s.TVUP.state()).auto, false);
  const off = updater("0.13.6", mem, FakeXHR);
  off.timers[0]();
  assert.strictEqual(calls.length, 2, "with the weekly look off, nothing is asked by itself");
}

// ---- tizen-policy.js: a design's page policy lets this TV's bridge in, and nothing else ----
{
  const gate = path.join(__dirname, "../tv-home/web/designer-gate.js");
  function withGate(search, settings) {
    const metas = [];
    const doc = { head: { appendChild: (m) => metas.push(m) }, querySelector: () => null,
      createElement: () => { const a = {}; return { setAttribute: (k, v) => { a[k] = v; }, attrs: a }; } };
    const s = { location: { search }, COUCH_TIZEN: settings || {}, document: doc };
    s.window = s;
    vm.createContext(s);
    vm.runInContext(fs.readFileSync(gate, "utf8"), s);
    vm.runInContext(fs.readFileSync(path.join(app, "tizen-policy.js"), "utf8"), s);
    s.CouchDesigner.lockPage(doc);
    return metas.length ? metas[0].attrs.content : "";
  }
  const p = withGate("?api=" + encodeURIComponent("http://192.0.2.20:5400"), {});
  // 192.0.2.x is not a home network address: refused
  assert.ok(!/192\.0\.2\.20/.test(p), "only home network bridges");
  // a made-up home address, joined so the privacy scan does not read test data as a real one
  const HOME = ["10", "0", "0", "20"].join(".");
  const q = withGate("?api=" + encodeURIComponent("http://" + HOME + ":5400"), {});
  assert.ok(/connect-src 'self' http:\/\/10\.0\.0\.20:5400 /.test(q), q);
  assert.ok(/img-src 'self' http:\/\/10\.0\.0\.20:5400 /.test(q));
  assert.ok(/object-src 'none'/.test(q), "the rest of the policy is untouched");
  // no bridge: the policy is exactly designer-gate.js's own
  const none = withGate("", {});
  assert.ok(/connect-src 'self' https:/.test(none));
  for (const bad of ["http://" + HOME + ":5400/x?y", "javascript:alert(1)", "https://evil.example", "http://" + HOME + ":5400 https://evil.example"]) {
    const r = withGate("?api=" + encodeURIComponent(bad), {});
    assert.ok(!/evil|javascript|\/x/.test(r.split("connect-src")[1].split(";")[0]), bad);
  }
}

// ---- tizen.js: Samsung's keyboard Done (65376) in a text box is Enter ----
{
  const listeners = { keydown: [] }, fired = [], later = [];
  let blurred = false;
  const box = { tagName: "INPUT", blur() { blurred = true; s.document.activeElement = null; } };
  const s = {
    location: { search: "" }, COUCH_TIZEN: {}, COUCH_TIZEN_APPS: {}, localStorage: storage({}),
    setTimeout: (f) => { later.push(f); return later.length; }, clearTimeout() {}, JSON,
    tizen: { application: { getAppsInfo() {} }, tvinputdevice: { registerKey() { throw new Error("no"); } } },
    KeyboardEvent: function (type, init) { this.type = type; this.key = init.key; this.keyCode = 0; },
    document: { activeElement: box, hidden: false,
      addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
      dispatchEvent: (e) => { fired.push(e.key); } },
    addEventListener() {}
  };
  s.window = s;
  run("tizen.js", s);
  const ev = { keyCode: 65376, preventDefault() {}, stopImmediatePropagation() {} };
  listeners.keydown.forEach((f) => f(ev));
  assert.deepStrictEqual(fired, [], "waits a moment for text from the phone");
  later.forEach((f) => f());
  assert.deepStrictEqual(fired, ["Enter"]);
  assert.ok(blurred, "the keyboard closes");
}

// ---- tizen.js: the icon of an app couch-tv has no logo for ----
{
  const apps = [
    { id: "AbCdEfGhIj.Other", packageId: "AbCdEfGhIj", name: "Other - Movies and Shows", show: true, iconPath: "/opt/usr/apps/AbCdEfGhIj/icon.png" },
    { id: "WSRedi0001.WorkspaceRedi", packageId: "WSRedi0001", name: "Workspace", show: true, iconPath: "/opt/usr/apps/WSRedi0001/icon.png" }
  ];
  const s = {
    location: { search: "" }, COUCH_TIZEN: {}, COUCH_TIZEN_APPS: {}, COUCH_TIZEN_OWN_LOGOS: ["Workspace"],
    localStorage: storage({ "couch.tizen.apps": JSON.stringify(apps) }),
    setTimeout() { return 0; }, clearTimeout() {}, JSON,
    tizen: { application: { getAppsInfo() {} }, tvinputdevice: { registerKey() { throw new Error("no"); } } },
    document: { hidden: false, addEventListener() {} },
    addEventListener() {}
  };
  s.window = s;
  run("tizen.js", s);
  assert.strictEqual(s.TVOS.iconUrl("AbCdEfGhIj.Other"), "file:///opt/usr/apps/AbCdEfGhIj/icon.png", "the TV's icon without a bridge");
  assert.strictEqual(JSON.parse(s.TVOS.apps())[0].label, "Other", "the tile leaves off a store tagline");

  // with a bridge: the bridge finds the icon by the app's name (the TV hands over no other app's icon)
  const b = Object.assign({}, s, { location: { search: "?api=http%3A%2F%2Fpi%3A5400&tv=lounge" }, COUCH_TIZEN: { key: "k y" },
    XMLHttpRequest: function () { this.open = () => {}; this.setRequestHeader = () => {}; this.send = () => {}; } });
  b.window = b;
  run("tizen.js", b);
  assert.strictEqual(b.TVOS.iconUrl("AbCdEfGhIj.Other"),
    "http://pi:5400/api/tizen/icon?name=Other%20-%20Movies%20and%20Shows&tv=lounge&key=k%20y");
  assert.strictEqual(b.TVOS.iconUrl("WSRedi0001.WorkspaceRedi"), "logos/Workspace.png", "an own logo, by the TV's app name, before the look-up");
}

// ---- tizen.js: a store app couch-tv knows by name only gets its bundled logo (an Instagram report from a
// Samsung: "apps show as text not icons"), and the home knows it is on a Samsung ----
{
  const apps = [
    { id: "AbcIview01.ABCiview", packageId: "AbcIview01", name: "ABC iview", show: true, iconPath: "/opt/usr/apps/AbcIview01/icon.png" },
    { id: "DaznSport1.DAZN", packageId: "DaznSport1", name: "DAZN - Live Sports", show: true, iconPath: "/opt/usr/apps/DaznSport1/icon.png" },
    { id: "Kd1AbcKids.ABCKids", packageId: "Kd1AbcKids", name: "ABC Kids", show: true, iconPath: "/opt/usr/apps/Kd1AbcKids/icon.png" },
    { id: "WSRedi0001.WorkspaceRedi", packageId: "WSRedi0001", name: "Workspace", show: true, iconPath: "/opt/usr/apps/WSRedi0001/icon.png" }
  ];
  const base = {
    COUCH_TIZEN: {}, COUCH_TIZEN_APPS: {}, COUCH_TIZEN_OWN_LOGOS: ["Workspace"],
    COUCH_TIZEN_LOGO_NAMES: { abciview: "au.net.abc.iview", dazn: "dazn", workspace: "com.example.wrong" },
    localStorage: storage({ "couch.tizen.apps": JSON.stringify(apps) }),
    setTimeout() { return 0; }, clearTimeout() {}, JSON,
    tizen: { application: { getAppsInfo() {} }, tvinputdevice: { registerKey() { throw new Error("no"); } } },
    document: { hidden: false, addEventListener() {} },
    addEventListener() {},
    XMLHttpRequest: function () { this.open = () => {}; this.setRequestHeader = () => {}; this.send = () => {}; }
  };
  for (const search of ["", "?api=http%3A%2F%2Fpi%3A5400"]) {
    const s = Object.assign({}, base, { location: { search } });
    s.window = s;
    run("tizen.js", s);
    const how = search ? " (with a bridge)" : " (no bridge)";
    assert.strictEqual(s.TVOS.iconUrl("AbcIview01.ABCiview"), "logos/au.net.abc.iview.png", "ABC iview by its name" + how);
    assert.strictEqual(s.TVOS.iconUrl("DaznSport1.DAZN"), "logos/dazn.png", "DAZN by its name, the store tagline left off" + how);
    assert.strictEqual(s.TVOS.iconUrl("WSRedi0001.WorkspaceRedi"), "logos/Workspace.png", "an own logo comes first" + how);
    assert.strictEqual(s.TVOS.platform(), "samsung");
    // only the same name counts: ABC Kids is not ABC iview
    assert.strictEqual(s.TVOS.iconUrl("Kd1AbcKids.ABCKids"), search
      ? "http://pi:5400/api/tizen/icon?name=ABC%20Kids" : "file:///opt/usr/apps/Kd1AbcKids/icon.png", "ABC Kids gets no other app's logo" + how);
  }
}

// ---- tizen.js: an input tile from home.inputs opens that HDMI port ----
{
  const shown = [], sources = [{ type: "TV", number: 1 }, { type: "HDMI", number: 1 }, { type: "HDMI", number: 3 }];
  const s = {
    location: { search: "" }, COUCH_TIZEN: {}, COUCH_TIZEN_APPS: {}, localStorage: storage({}),
    setTimeout() { return 0; }, clearTimeout() {}, JSON,
    tizen: {
      application: { getAppsInfo() {} }, tvinputdevice: { registerKey() { throw new Error("no"); } },
      systeminfo: { getPropertyValue(name, ok) { assert.strictEqual(name, "VIDEOSOURCE"); ok({ connected: sources }); } },
      tvwindow: { setSource(src, ok) { shown.push(src.type + " " + src.number); ok(); }, show(ok) { ok(); }, hide(ok) { ok(); } }
    },
    document: { hidden: false, addEventListener() {} },
    addEventListener() {}
  };
  s.window = s;
  run("tizen.js", s);
  assert.strictEqual(s.TVOS.openInput("HDMI_3"), true);
  assert.deepStrictEqual(shown, ["HDMI 3"]);
  for (const other of ["HDMI_5", "input_PlayStation", "", null]) assert.strictEqual(s.TVOS.openInput(other), false, String(other));
  assert.deepStrictEqual(shown, ["HDMI 3"], "nothing else opens a window");
}

// A minimized #327 observation plus a synthetic successful-visibility control.
{
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/compatibility/adapter-cases.json"), "utf8")).samsung;
  for (const test of fixture.cases) {
    const calls = [], timers = [];
    const s = {
      location: { search: "?api=http%3A%2F%2F127.0.0.1%3A5400&tv=example" },
      COUCH_TIZEN: {}, COUCH_TIZEN_APPS: { "com.example.video": { name: "Example", ids: ["ABCDEFGHIJ.Player"] } },
      localStorage: storage({}), JSON,
      setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
      tizen: { application: { getAppsInfo() {}, launch(id, ok) { ok(); } }, tvinputdevice: { registerKey() {} } },
      document: { hidden: test.hidden, addEventListener() {} }, addEventListener() {},
      XMLHttpRequest: function () {
        this.open = (method, url) => { this.url = url; };
        this.setRequestHeader = () => {};
        this.send = (body) => {
          if (this.url.endsWith("/api/launch")) calls.push({ url: this.url, body: JSON.parse(body) });
        };
      }
    };
    s.window = s;
    run("tizen.js", s);
    assert.strictEqual(s.TVOS.launch("com.example.video"), true);
    assert.strictEqual(calls.length, 0, "native success is given time to take the screen");
    const checks = timers.filter((t) => t.ms === 3500);
    assert.strictEqual(checks.length, 1);
    checks[0].fn();
    assert.strictEqual(calls.length, test.bridge_launches, fixture.condition);
    if (calls.length) assert.deepStrictEqual(calls[0], {
      url: "http://127.0.0.1:5400/api/launch", body: { app: "com.example.video", tv: "example" }
    });
  }
}

// ---- tizen.js: TV settings opens Samsung's settings, and the way back to Samsung's own home ----
{
  const SET = "com.samsung.tv.coba.setting", MENU = "org.tizen.menu", HOME = "com.samsung.tv.csfs";
  // how: what the TV does with each id: "hide" (it takes the screen), "blur" (a menu over the page),
  // "nothing" (accepted, nothing shows); anything else is refused
  function tv(how, opts) {
    const o = Object.assign({ list: Object.keys(how), search: "", status: 200, postHow: "" }, opts || {});
    const on = {}, opened = [], posts = [], said = [], timers = [], seq = [];
    const add = (t, f) => { (on[t] = on[t] || []).push(f); }, off = (t, f) => { on[t] = (on[t] || []).filter((x) => x !== f); };
    const fire = (t) => (on[t] || []).slice().forEach((f) => f({}));
    const go = (id, extra, ok, no) => {
      const what = extra ? id + " " + JSON.stringify(extra) : id;
      seq.push(what);
      opened.push(what);
      if (!how[id]) return no({ name: "NotFoundError" });
      ok();
      if (how[id] === "hide") { s.document.hidden = true; fire("visibilitychange"); }
      if (how[id] === "blur") fire("blur");
    };
    const s = {
      location: { search: o.search }, COUCH_TIZEN: {}, COUCH_TIZEN_APPS: {}, JSON,
      localStorage: storage({ "couch.tizen.apps": JSON.stringify(o.list.map((id) => ({ id, name: id, packageId: id }))) }),
      setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {},
      CustomEvent: function (type, init) { this.type = type; this.detail = init.detail; },
      tizen: {
        ApplicationControlData: function (k, v) { this.k = k; this.v = v; },
        ApplicationControl: function (op, u, m, c, data) { this.data = data; },
        application: { getAppsInfo() {}, launch: (id, ok, no) => go(id, null, ok, no),
          launchAppControl: (c, id, ok, no) => go(id, Object.assign({}, ...c.data.map((d) => ({ [d.k]: d.v[0] }))), ok, no) },
        tvinputdevice: { registerKey() { throw new Error("no"); } }
      },
      document: { hidden: false, addEventListener: add, removeEventListener: off, dispatchEvent: (e) => { said.push(e.detail.what + " " + e.detail.state); } },
      addEventListener: add, removeEventListener: off,
      XMLHttpRequest: function () {
        this.open = (m, url) => { this.url = url; }; this.setRequestHeader = () => {};
        this.send = (body) => {
          if (!body) return;
          posts.push([this.url, JSON.parse(body)]);
          seq.push("post " + this.url);
          this.status = o.status;
          this.onload();
          // what the TV does with a bridge step it accepted: postHow "hide"/"blur" takes the screen or the focus
          if (this.status >= 200 && this.status < 300) {
            if (o.postHow === "hide") { s.document.hidden = true; fire("visibilitychange"); }
            if (o.postHow === "blur") fire("blur");
          }
        };
      }
    };
    s.window = s;
    run("tizen.js", s);
    const wait = () => { let t; while ((t = timers.findIndex((x) => x.ms === 2500)) >= 0) timers.splice(t, 1)[0].fn(); };
    return { TVOS: s.TVOS, opened, posts, said, seq, wait };
  }
  const BRIDGE = "?api=http%3A%2F%2Fpi%3A5400&tv=lounge";
  const QUICK = HOME + ' {"entry_point":"quicksetting_key","__NO_RAISE_WINDOW":"enable"}';
  const ALL = { [HOME]: "nothing", [SET]: "nothing", [MENU]: "nothing" };

  // the menu of the remote's Settings key first, never Android's settings; it stops once the page loses the screen or focus
  for (const how of ["hide", "blur"]) {
    const a = tv(Object.assign({}, ALL, { [HOME]: how }));
    assert.strictEqual(a.TVOS.launch("com.android.tv.settings"), true);
    assert.deepStrictEqual(a.said, ["settings trying"], "said at the press");
    a.wait();
    assert.deepStrictEqual(a.opened, [QUICK], how);
    assert.deepStrictEqual(a.said, ["settings trying", "settings open"]);
  }
  // accepted but nothing shows: the next one, each in turn
  let a = tv(Object.assign({}, ALL, { [SET]: "hide" }));
  a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.opened, [QUICK, SET]);
  // the parts this TV lists go first
  a = tv({ [MENU]: "hide" });
  a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.opened, [MENU]);
  // everything accepted and nothing shown, with and without a bridge that says "sent": never silent
  for (const search of ["", BRIDGE]) {
    a = tv(ALL, { search });
    a.TVOS.openSettings(); a.wait();
    assert.deepStrictEqual(a.opened, [QUICK, SET, MENU]);
    assert.deepStrictEqual(a.posts, search ? [["http://pi:5400/api/key", { key: "settings", tv: "lounge" }]] : []);
    assert.deepStrictEqual(a.said, ["settings trying", "settings none"]);
  }
  // with a bridge the Menu key goes first (measured on the S85F: Back from a menu opened this way closes
  // only the menu, so it is tried before the app launches): the page loses the screen or the focus, and
  // nothing is launched
  for (const postHow of ["hide", "blur"]) {
    a = tv(ALL, { search: BRIDGE, postHow });
    a.TVOS.openSettings(); a.wait();
    assert.deepStrictEqual(a.seq, ["post http://pi:5400/api/key"], "the Menu key took the screen");
    assert.deepStrictEqual(a.opened, [], "nothing is launched after it");
    assert.deepStrictEqual(a.said, ["settings trying", "settings open"]);
  }
  // the bridge says "sent" but nothing shows: the app launches follow, in the same order as without a bridge
  a = tv(ALL, { search: BRIDGE });
  a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.seq, ["post http://pi:5400/api/key", QUICK, SET, MENU], "the Menu key first, then the same order as without a bridge");
  assert.deepStrictEqual(a.said, ["settings trying", "settings none"]);
  // the bridge refuses: the app launches follow, in the same order as without a bridge
  a = tv(ALL, { search: BRIDGE, status: 503 });
  a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.seq, ["post http://pi:5400/api/key", QUICK, SET, MENU], "the Menu key was tried first and refused");
  assert.deepStrictEqual(a.said, ["settings trying", "settings none"]);
  // everything refused, the bridge too
  a = tv({}, { search: BRIDGE, status: 503 });
  a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.said, ["settings trying", "settings none"]);
  // pressed twice: one chain goes on, and it ends once
  a = tv(ALL);
  a.TVOS.openSettings(); a.TVOS.openSettings(); a.wait();
  assert.deepStrictEqual(a.opened, [QUICK, QUICK, SET, MENU]);
  assert.deepStrictEqual(a.said, ["settings trying", "settings trying", "settings none"]);

  // Samsung's own home: by its app
  a = tv({ [HOME]: "hide" });
  assert.strictEqual(a.TVOS.hasStockHome(), true);
  a.TVOS.openStockHome(); a.wait();
  assert.deepStrictEqual(a.opened, [HOME]);
  assert.deepStrictEqual(a.said, ["home trying", "home open"]);
  // never the Home key where the app is there: redirected, that key opens couch-tv
  a = tv({ [HOME]: "nothing" }, { search: BRIDGE });
  a.TVOS.openStockHome(); a.wait();
  assert.deepStrictEqual(a.posts, []);
  assert.deepStrictEqual(a.said, ["home trying", "home none"]);
  assert.strictEqual(tv({}).TVOS.hasStockHome(), false, "not listed and no bridge: no button");
  a = tv({}, { search: BRIDGE });
  assert.strictEqual(a.TVOS.hasStockHome(), true, "a bridge can press Home");
  a.TVOS.openStockHome(); a.wait();
  assert.deepStrictEqual(a.posts, [["http://pi:5400/api/key", { key: "smart_hub", tv: "lounge" }]]);
  assert.deepStrictEqual(a.said, ["home trying", "home none"], "the key was sent and nothing came up");

  // Home settings, This TV: the button is there only when the TV has a home to go to
  const js = fs.readFileSync(path.join(__dirname, "../tv-home/web/app.js"), "utf8");
  const fn = /function stockHomeRows\(\) \{[\s\S]*?\n  \}/.exec(js)[0];
  const rows = (TV, SET2) => new Function("TV", "SET", "t", fn + "; return stockHomeRows();")(TV, SET2 || {}, (k) => k);
  assert.deepStrictEqual(rows(null), []);
  assert.deepStrictEqual(rows({ launch() {} }), [], "an Android TV or a browser");
  assert.deepStrictEqual(rows({ hasStockHome: () => false, openStockHome() {} }), []);
  let went = 0;
  const row = rows({ hasStockHome: () => true, openStockHome: () => { went++; return true; } })[0];
  assert.strictEqual(row.label, "stock_home");
  row.act();
  assert.strictEqual(went, 1);
  assert.ok(/rows\.concat\(stockHomeRows\(\)\)/.test(/function thisTvRows\(\) \{[\s\S]*?\n  \}/.exec(js)[0]));
}

console.log("Samsung app tests passed.");
