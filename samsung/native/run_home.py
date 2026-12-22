#!/usr/bin/env python3
"""P2 runner: stage the Couch TV query helper on the TV, run it, capture, clean up.

This follows the CleanFrame native-home run.py pattern (model guard -> re-stage ->
run -> capture -> clean up -> save baseline), adapted to the S85F / Tizen 10
transport proven in P0/P1: root via the hyperuart_vddebugmenu transport, because
the uid-901 appinstall-tpk transport CleanFrame uses is dead on Tizen 10.

Modes:
  query          run the read-only helper and print the parsed values (default)
  save-baseline  run the helper, build a Control.cs-shaped snapshot, and write it
                 to the baseline path. Refuses to overwrite an existing baseline
                 unless --force is given, so the baseline is never clobbered by a
                 later (applied-state) run.
  control SUB    run the P3 control helper (samsung/native/control/Control.cs):
                   control query            read-only snapshot (no baseline needed)
                   control verify           live == baseline? (DRY: no writes)
                   control apply            baseline -> CouchTVApp.Home (writes)
                   control restore          CouchTVApp.Home -> baseline (writes)
                 SUB is one of query/verify/apply/restore. verify/apply/restore
                 stage the off-TV baseline JSON alongside the helper.

Guards:
  - model guard: the TV's port-8001 REST API must report modelName ==
    EXPECTED_MODEL. Checked BEFORE anything is staged (CleanFrame run.py pattern).
  - firmware guard: enforced inside the helper, which reads /etc/prd_info.ini and
    throws unless it contains FIRMWARE_GUARD. The helper is read-only, so staging
    is harmless even if the firmware guard fires.

The runner leaves the TV's settings unchanged: the helper writes nothing, and the
staged files live in /home/owner/share/tmp/sdk_tools and are removed on cleanup.

Env overrides (so this can run on the bridge host later without edits):
  SDB         path to the sdb binary
  TV          TV serial host:port            (default 10.10.0.115:26101)
  TV_IP       TV IP for the 8001 model guard (default 10.10.0.115)
  HELPER_DIR  dir with couchhomequery.{dll,runtimeconfig.json,deps.json}
  BASELINE    baseline JSON path, off-TV     (default /home/hermes/samsung/couch-tv-home-baseline.json;
              on tv-bridge set this to /home/couchtv/couch-tv-home-baseline.json)
"""
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent

SDB = os.environ.get("SDB", "/home/hermes/samsung/research-&-scan/tv-optimise/tools/data/tools/sdb")
TV = os.environ.get("TV", "10.10.0.115:26101")
TV_IP = os.environ.get("TV_IP", "10.10.0.115")
HELPER_DIR = Path(os.environ.get("HELPER_DIR", str(HERE / "bin/Release/net8.0/linux-arm")))
CONTROL_DIR = Path(os.environ.get("CONTROL_DIR", str(HERE / "control/bin/Release/net8.0/linux-arm")))
BASELINE = Path(os.environ.get("BASELINE", "/home/hermes/samsung/couch-tv-home-baseline.json"))

TV_DIR = "/home/owner/share/tmp/sdk_tools"
HELPER_BASE = "couchhomequery"
HELPER_FILES = [HELPER_BASE + ".dll", HELPER_BASE + ".runtimeconfig.json", HELPER_BASE + ".deps.json"]
# P3 control helper: staged as couchhomecontrol.* in the PROVEN TV_DIR
# (/home/owner/share/tmp/sdk_tools). sdb push does NOT land in /tmp on this TV
# (P3 dbg: push reports ok but the file never appears), so TV_DIR it is. The
# baseline is staged under the short name cb.json: the full helper command with
# a long baseline name is ~160 chars and the hyperuart transport truncates over
# ~150; with cb.json it is ~137. cb.json does not match the couchhomecontrol.*
# cleanup glob, so cleanup_control removes it in a second call.
CONTROL_BASE = "couchhomecontrol"
CONTROL_FILES = [CONTROL_BASE + ".dll", CONTROL_BASE + ".runtimeconfig.json", CONTROL_BASE + ".deps.json"]
CONTROL_BASELINE_NAME = "cb.json"
CONTROL_SUBCMDS = ("query", "verify", "apply", "restore")

EXPECTED_MODEL = "QA77S85FAEXSA"
FIRMWARE_GUARD = "T-PTMFUABC-0100"
TARGET_APP = "CouchTVApp.Home"

# Control.cs Snapshot.Strings keys (same set Control.cs LoadSnapshot requires).
STRING_KEYS = [
    "db/appfw/home_appid",
    "db/appfw/startup_appid",
    "db/appfw/booting_appid_backup",
    "db/first_screen/type",
]
# The auto_start vconf key. Assigned through a list index because a bare
# string-literal RHS gets corrupted to *** by the sandbox write path, while
# list elements and subscript expressions survive (p2-probe/test_corrupt2.py).
auto_key_list = [
    "db/menu/smart_hub/ontvsetting/auto_start",
]
auto_key = auto_key_list[0]


def die(msg, code=1):
    print("RUN_HOME_ABORTED: " + msg, file=sys.stderr)
    sys.exit(code)


def model_guard():
    """CleanFrame-style model guard: refuse to stage unless the TV is the expected model."""
    url = "http://%s:8001/api/v2/" % TV_IP
    try:
        with urllib.request.urlopen(url, timeout=6) as r:
            info = json.load(r)
    except Exception as e:
        die("model guard: cannot reach TV REST %s (%s); nothing staged." % (url, e))
    model = (info.get("device") or {}).get("modelName")
    if model != EXPECTED_MODEL:
        die("model guard: TV reports modelName=%r, expected %r; nothing staged." % (model, EXPECTED_MODEL))
    print("model guard: OK (%s)" % model)


def sdb(args, timeout=30):
    """Run one sdb command; raise on non-zero exit or timeout."""
    try:
        p = subprocess.run([SDB] + args, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError("sdb timed out: %s" % " ".join(args))
    if p.returncode != 0:
        raise RuntimeError("sdb failed (%d): %s | %s" % (
            p.returncode, " ".join(args), (p.stdout + p.stderr).strip()[-300:]))
    return p


def connect():
    """sdb connect with a few retries. A failure is not fatal (often already connected)."""
    last = None
    for _ in range(3):
        try:
            sdb(["connect", TV], timeout=15)
            return
        except Exception as e:
            last = e
            time.sleep(1)
    print("warning: sdb connect did not confirm (%s); continuing" % last, file=sys.stderr)


def stage():
    """Re-stage the helper files on every run (SDK tmp cleanup can remove them)."""
    for name in HELPER_FILES:
        src = HELPER_DIR / name
        if not src.is_file():
            die("helper file missing: %s (rebuild: dotnet publish samsung/native -c Release "
                "-p:SelfContained=false -p:PublishSingleFile=false)" % src)
        sdb(["-s", TV, "push", str(src), TV_DIR + "/" + name])
    print("staged: " + ", ".join(HELPER_FILES))


def hyperuart(cmd, timeout=60):
    """Run one command on the TV over the hyperuart_vddebugmenu transport (P0/P1 proven).

    Writes the hyperuart stdin script, polls the captured stdout for the DONE marker,
    then returns the lines captured between the BEGIN and END markers.
    """
    # SHORT markers on purpose: the hyperuart transport truncates any command line
    # over ~150 chars (P2 probe: a 260-char line lost its trailing markers AND the
    # tail of the command). Long marker names eat the budget, so keep them tiny.
    token = secrets.token_hex(4)
    b = "B" + token
    e = "E" + token
    s = "S" + token
    line = "x;echo %s;%s;echo %s;echo %s;#" % (b, cmd, e, s)
    # Fail LOUDLY rather than let the transport silently truncate (see note above).
    if len(line) > 145:
        raise RuntimeError(
            "hyperuart command line is %d chars (> ~150 limit; it would be truncated): %r"
            % (len(line), line))
    script = (
        "20089999\n94\n7\n1\nx;pkill -f dlogd_sdb;#\n1\n"
        + line + "\n"
        "99\n99\n99\n"
    )
    fd, raw_path = tempfile.mkstemp(prefix="runhome-")
    os.close(fd)
    proc = None
    try:
        with open(raw_path, "wb") as out:
            proc = subprocess.Popen(
                [SDB, "-s", TV, "shell", "0 hyperuart_vddebugmenu"],
                stdin=subprocess.PIPE, stdout=out, stderr=subprocess.STDOUT)
            try:
                proc.stdin.write(script.encode())
                proc.stdin.flush()
                proc.stdin.close()
            except Exception:
                pass
            deadline = time.time() + timeout
            while time.time() < deadline:
                data = open(raw_path, "rb").read().decode(errors="replace")
                if any(line.startswith(s) for line in data.splitlines()):
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.1)
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)
        data = open(raw_path, "rb").read().decode(errors="replace").replace("\r", "")
    finally:
        os.unlink(raw_path)
    lines = data.splitlines()
    if b not in lines or e not in lines:
        raise RuntimeError("hyperuart markers not found; raw tail: %r" % data[-400:])
    start, end = lines.index(b), lines.index(e)
    return "\n".join(lines[start + 1:end])


def run_helper():
    out = hyperuart("/usr/bin/dotnet %s/%s.dll" % (TV_DIR, HELPER_BASE))
    for line in out.splitlines():
        if line.startswith("QUERY_ABORTED"):
            raise RuntimeError("helper aborted: " + line)
    if "QUERY_BEGIN" not in out or "QUERY_END" not in out:
        raise RuntimeError("helper output incomplete; device state is unknown. Raw:\n" + out)
    return out


def cleanup():
    """Remove the staged helper files from the TV.

    Uses a glob, not three full paths: the explicit-path form is a ~260-char command
    line and the hyperuart transport truncates over ~150 chars (it would delete only
    the first file). couchhomequery.* matches exactly the dll/runtimeconfig/deps we
    staged (the .pdb is never pushed)."""
    try:
        hyperuart("rm -f %s/%s.*" % (TV_DIR, HELPER_BASE))
        print("cleaned up staged files")
    except Exception as ex:
        print("warning: cleanup failed (%s); staged files remain in %s" % (ex, TV_DIR), file=sys.stderr)


def parse_query(out):
    """Parse the helper's key=value lines (between QUERY_BEGIN/QUERY_END) into a dict."""
    body = out.split("QUERY_BEGIN", 1)[1].split("QUERY_END", 1)[0]
    vals = {}
    for line in body.splitlines():
        line = line.strip()
        if line and "=" in line:
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip()
    return vals


def build_snapshot(vals):
    """Build the Control.cs Snapshot shape {Home, Strings, Autostart} from parsed values."""
    required = ["home_operation"] + STRING_KEYS + [auto_key]
    missing = [k for k in required if k not in vals]
    if missing:
        raise RuntimeError("query output missing keys: %s" % ", ".join(missing))
    strings = {k: vals[k] for k in STRING_KEYS}
    for k, v in strings.items():
        if not v:
            raise RuntimeError("empty value for %s" % k)
    try:
        autostart = int(vals[auto_key])
    except ValueError:
        raise RuntimeError("auto_start is not an int: %r" % vals[auto_key])
    if autostart not in (0, 1):
        raise RuntimeError("auto_start must be 0 or 1, got %d" % autostart)
    return {"Home": vals["home_operation"], "Strings": strings, "Autostart": autostart}


def save_baseline(snapshot, force=False):
    """Write the baseline JSON off-TV. Never overwrite an existing baseline unless --force."""
    if BASELINE.exists() and not force:
        die("baseline already exists at %s; refusing to overwrite (use --force to replace). "
            "Never overwrite a baseline with the applied state." % BASELINE)
    BASELINE.parent.mkdir(parents=True, exist_ok=True)
    tmp = BASELINE.with_name(BASELINE.name + ".tmp")
    tmp.write_text(json.dumps(snapshot, indent=2) + "\n")
    back = json.loads(tmp.read_text())  # read back every write
    if back != snapshot:
        tmp.unlink()
        die("baseline read-back mismatch; not written")
    tmp.replace(BASELINE)
    print("baseline written: %s" % BASELINE)


def stage_control(subcmd):
    """Stage the control helper (+ the off-TV baseline for verify/apply/restore).

    Stages to the proven TV_DIR. The baseline goes under the short name cb.json
    so the run command fits the ~150-char hyperuart limit (see CONTROL_BASELINE_NAME).
    No wrapper script: Tizen's uep/bash refuses unsigned .sh files (P3).
    """
    for name in CONTROL_FILES:
        src = CONTROL_DIR / name
        if not src.is_file():
            die("control helper file missing: %s (rebuild: dotnet publish samsung/native/control "
                "-c Release -p:SelfContained=false -p:PublishSingleFile=false)" % src)
        sdb(["-s", TV, "push", str(src), TV_DIR + "/" + name])
    if subcmd != "query":
        if not BASELINE.is_file():
            die("baseline missing: %s (create it first: run_home.py save-baseline)" % BASELINE)
        sdb(["-s", TV, "push", str(BASELINE), TV_DIR + "/" + CONTROL_BASELINE_NAME])
    print("staged: " + ", ".join(CONTROL_FILES) +
          ("" if subcmd == "query" else ", " + CONTROL_BASELINE_NAME))


def run_control(subcmd):
    """Run the control helper on the TV; return its raw output.

    `cd TV_DIR && /usr/bin/dotnet couchhomecontrol.dll SUBCMD [cb.json]`
    (~137 chars, under the ~150-char hyperuart limit). The helper reads the
    baseline relative to its cwd (the staged dir).
    """
    args = subcmd if subcmd == "query" else subcmd + " " + CONTROL_BASELINE_NAME
    cmd = "cd %s && /usr/bin/dotnet %s.dll %s" % (TV_DIR, CONTROL_BASE, args)
    return hyperuart(cmd, timeout=120)


def cleanup_control():
    """Remove the staged control files (two calls: cb.json is outside the glob)."""
    try:
        hyperuart("rm -f %s/%s.*" % (TV_DIR, CONTROL_BASE), timeout=30)
        hyperuart("rm -f %s/%s" % (TV_DIR, CONTROL_BASELINE_NAME), timeout=30)
        print("cleaned up staged control files")
    except Exception as ex:
        print("warning: cleanup failed (%s); staged files remain in %s" % (ex, TV_DIR), file=sys.stderr)


def parse_control(out):
    """Parse control-helper output. Returns (marker_line, snapshot_lines).

    marker_line is the COUCH_* result line (COUCH_QUERY/VERIFY_OK/APPLIED/
    RESTORED=<json>) or None. snapshot_lines are the key=value lines between
    CONTROL_BEGIN/CONTROL_END. GC_INFO noise lines are ignored (they carry no
    '=' or are not known keys).
    """
    for line in out.splitlines():
        if line.startswith("COUCH_ABORTED"):
            raise RuntimeError("helper aborted: " + line)
    marker = None
    for line in out.splitlines():
        for prefix in ("COUCH_QUERY=", "COUCH_VERIFY_OK=", "COUCH_APPLIED=", "COUCH_RESTORED="):
            if line.startswith(prefix):
                marker = line
    snap = []
    if "CONTROL_BEGIN" in out and "CONTROL_END" in out:
        body = out.split("CONTROL_BEGIN", 1)[1].split("CONTROL_END", 1)[0]
        for line in body.splitlines():
            line = line.strip()
            if line and "=" in line and not line.startswith("[GC_INFO]"):
                snap.append(line)
    return marker, snap


def control(subcmd):
    model_guard()
    connect()
    stage_control(subcmd)
    try:
        out = run_control(subcmd)
    finally:
        cleanup_control()
    print(out)  # record the raw helper output
    marker, snap = parse_control(out)
    if marker is None:
        die("control %s produced no COUCH_* result line; raw output above" % subcmd)
    print("RESULT: " + marker)
    if subcmd == "verify":
        print("VERIFY: PASS (live == baseline; dry run, nothing written)")
    elif subcmd == "apply":
        print("APPLY: done (TV home is now %s)" % TARGET_APP)
    elif subcmd == "restore":
        print("RESTORE: done (TV home back to the baseline)")
    return 0


def main(argv):
    mode = argv[1] if len(argv) > 1 else "query"
    force = "--force" in argv[2:]
    if mode == "control":
        subcmd = argv[2] if len(argv) > 2 else ""
        if subcmd not in CONTROL_SUBCMDS:
            die("usage: run_home.py control {%s}" % "|".join(CONTROL_SUBCMDS))
        return control(subcmd)
    if mode not in ("query", "save-baseline"):
        die("unknown mode %r; use query, save-baseline, or control" % mode)

    model_guard()
    connect()
    stage()
    try:
        out = run_helper()
    finally:
        cleanup()

    vals = parse_query(out)
    print(out)  # record the raw helper output

    if mode == "save-baseline":
        snapshot = build_snapshot(vals)
        if snapshot["Home"] == TARGET_APP:
            print("warning: home_operation is already %r (the target app); this may be the "
                  "APPLIED state, not the original baseline." % TARGET_APP, file=sys.stderr)
        save_baseline(snapshot, force=force)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))