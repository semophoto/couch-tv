// P3 control helper for Couch TV: query / verify / apply / restore.
// Port of arn0-tv native/Control.cs (https://github.com/NelsonEU/arn0-tv),
// adapted to the S85F / Tizen 10 transport proven in P0-P2.
//
// Guards re-derived from P0 (p0-probe/P0-FINDINGS.md), NOT copied from arn0-tv:
//   - 32-bit process (armv7, ptrsize=4)
//   - uid 0: root via the hyperuart_vddebugmenu transport (the uid-901
//     appinstall-tpk transport is dead on Tizen 10)
//   - firmware string T-PTMFUABC-0100 from /etc/prd_info.ini (S85F, Tizen 10;
//     arn0-tv's T-PTMDEUC-1720.7 was a Q70B on Tizen 6.5)
//
// Tizen-10 adaptations (P0 + P3 probes, p3-probe/):
//   - READ home via aul (bundle_create -> aul_svc_set_operation ->
//     aul_get_default_app). In-process vconf_get_str on db/appfw/home_appid
//     is flaky (null on most consecutive reads, P0).
//   - READ string keys via /usr/bin/vconftool get (native, fresh process:
//     reliable, P0). In-process vconf_get_str is flaky on Tizen 10.
//   - WRITE db/appfw/home_appid via /usr/bin/vconftool set -f -t string.
//     In-process vconf_set_str returns rc=-1 on this TV (P0), and the
//     couchroot priv theory is RULED OUT: P3 probed
//     buxton2ctl get-read-priv/get-write-priv system db/appfw/home_appid ->
//     both already http://tizen.org/privilege/internal/default/public (same
//     as auto_start, which vconf_set_int writes fine). So rc=-1 is a vconf
//     client issue, not a privilege issue; vconftool set -f is the proven
//     write path (P3 probe8: change + restore + readback all correct).
//   - app_operation_set_current_app does NOT update db/appfw/home_appid
//     (P3 linkprobe: set main op -> CouchTVApp.Home, home_appid stayed
//     com.samsung.tv.csfs). apply therefore writes home_appid explicitly.
//   - Package dir is /opt/usr/home/owner/apps_rw/CouchTVApp (package name
//     "CouchTVApp", NOT the app id "CouchTVApp.Home") - P3 probe2.
//   - libapp-context-manager-common.so + util_is_appbooting_supported_webapp_byappid
//     exist on Tizen 10 (P3 probe2; P1 read launcher_boot_supported=1), so
//     the boot-eligibility check is kept, not dropped.
//
// auto_start: baseline is 0 on this TV (and on couchroot's S90D/Tizen 9).
// arn0-tv's reference TV had 1; its docs say stop and research if 0.
// Research (P3): apply writes auto_start back UNCHANGED (0 -> 0, a no-op
// write that pins the value). The STOP gate is procedural: P4 runs the
// first live apply with Salem watching; he decides whether 0 is acceptable
// or apply should set 1. apply prints COUCH_AUTO_START_ZERO when the
// baseline value is 0 so the run output carries the warning.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;

internal static class Control
{
    private const string Target = "CouchTVApp.Home";
    private const string TargetPackage = "CouchTVApp";
    private const string MainOperation = "http://tizen.org/appcontrol/operation/main";
    private const string AutoKey = "db/menu/smart_hub/ontvsetting/auto_start";
    private const string HomeKey = "db/appfw/home_appid";
    private const string FirmwareGuard = "T-PTMFUABC-0100";
    private const string VconfTool = "/usr/bin/vconftool";
    private static readonly string[] Keys = {
        HomeKey,
        "db/appfw/startup_appid",
        "db/appfw/booting_appid_backup",
        "db/first_screen/type"
    };

    [DllImport("libbundle.so.0")] private static extern IntPtr bundle_create();
    [DllImport("libbundle.so.0")] private static extern void bundle_free(IntPtr bundle);
    [DllImport("libaul.so.0")] private static extern int aul_svc_set_operation(IntPtr bundle, string operation);
    [DllImport("libaul.so.0")] private static extern int aul_get_default_app(IntPtr bundle, out IntPtr app);
    [DllImport("libapp-context-manager-common.so")] private static extern byte util_is_appbooting_supported_webapp_byappid(string appId);
    [DllImport("libcapi-appfw-app-operation-tv.so.0")] private static extern int app_operation_set_current_app(string operation, string appId);
    [DllImport("libvconf.so.0")] private static extern int vconf_get_int(string key, out int value);
    [DllImport("libvconf.so.0")] private static extern int vconf_set_int(string key, int value);
    [DllImport("libc.so.6")] private static extern uint getuid();
    [DllImport("libc.so.6")] private static extern void free(IntPtr ptr);

    private sealed class Snapshot
    {
        public string Home { get; set; }
        public Dictionary<string, string> Strings { get; set; }
        public int Autostart { get; set; }
    }

    private static void Guard()
    {
        if (IntPtr.Size != 4) throw new Exception("Expected 32-bit process; stopped");
        uint uid = getuid();
        if (uid != 0) throw new Exception("Expected root UID 0 (hyperuart transport), got " + uid + "; stopped");
        string prd = File.ReadAllText("/etc/prd_info.ini");
        if (prd.IndexOf(FirmwareGuard, StringComparison.Ordinal) < 0)
            throw new Exception("Firmware guard did not match the expected " + FirmwareGuard + "; stopped");
    }

    // --- reliable read paths (Tizen 10) ---

    private static string ReadHomeOperation()
    {
        IntPtr bundle = bundle_create();
        if (bundle == IntPtr.Zero) throw new Exception("bundle_create failed");
        try
        {
            if (aul_svc_set_operation(bundle, MainOperation) != 0)
                throw new Exception("Unable to query main operation");
            IntPtr app;
            if (aul_get_default_app(bundle, out app) != 0 || app == IntPtr.Zero)
                throw new Exception("Unable to read default main app");
            try { return Marshal.PtrToStringAnsi(app); }
            finally { free(app); }
        }
        finally { bundle_free(bundle); }
    }

    private static int RunVconfTool(string[] args, out string stdout)
    {
        var psi = new ProcessStartInfo(VconfTool);
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        foreach (string a in args) psi.ArgumentList.Add(a);
        using (Process p = Process.Start(psi))
        {
            stdout = p.StandardOutput.ReadToEnd();
            p.StandardError.ReadToEnd();
            p.WaitForExit();
            return p.ExitCode;
        }
    }

    private static string VconfToolGet(string key)
    {
        // Output form: "db/appfw/home_appid, value = com.samsung.tv.csfs (String)"
        string stdout;
        int rc = RunVconfTool(new string[] { "get", key }, out stdout);
        if (rc != 0) throw new Exception("vconftool get rc=" + rc + " for " + key);
        int i = stdout.IndexOf("value = ", StringComparison.Ordinal);
        if (i < 0) throw new Exception("vconftool get unparseable for " + key + ": " + stdout);
        string rest = stdout.Substring(i + "value = ".Length).Trim();
        int j = rest.IndexOf(" (", StringComparison.Ordinal);
        return j >= 0 ? rest.Substring(0, j) : rest;
    }

    private static string ReadString(string key)
    {
        return VconfToolGet(key);
    }

    private static Snapshot Query()
    {
        var s = new Snapshot { Home = ReadHomeOperation(), Strings = new Dictionary<string, string>() };
        foreach (string key in Keys) s.Strings[key] = ReadString(key);
        int autostart;
        if (vconf_get_int(AutoKey, out autostart) != 0) throw new Exception("Unable to read integer key: " + AutoKey);
        s.Autostart = autostart;
        return s;
    }

    private static Snapshot LoadSnapshot(string path)
    {
        var s = JsonSerializer.Deserialize<Snapshot>(File.ReadAllText(path));
        if (s == null || String.IsNullOrWhiteSpace(s.Home) || s.Strings == null ||
            s.Strings.Count != Keys.Length || (s.Autostart != 0 && s.Autostart != 1))
            throw new Exception("Invalid original snapshot");
        foreach (string key in Keys)
            if (!s.Strings.ContainsKey(key) || String.IsNullOrWhiteSpace(s.Strings[key]))
                throw new Exception("Snapshot missing " + key);
        return s;
    }

    // --- write paths (every write read back; mismatch throws) ---

    private static void SetString(string key, string value)
    {
        // Tizen 10: in-process vconf_set_str returns rc=-1 on db/ string keys
        // (P0; P3 ruled out buxton2 privs). vconftool set -f is the proven path.
        string stdout;
        int rc = RunVconfTool(new string[] { "set", "-f", "-t", "string", key, value }, out stdout);
        if (rc != 0) throw new Exception("Write failed (rc=" + rc + "): " + key + " " + stdout);
        if (VconfToolGet(key) != value) throw new Exception("Write/readback failed: " + key);
    }

    private static void SetInt(string key, int value)
    {
        int actual;
        if (vconf_set_int(key, value) != 0 || vconf_get_int(key, out actual) != 0 || actual != value)
            throw new Exception("Write/readback failed: " + key);
    }

    private static void SetHome(string appId)
    {
        if (app_operation_set_current_app(MainOperation, appId) != 0 || ReadHomeOperation() != appId)
            throw new Exception("Home operation write/readback failed");
    }

    private static void Restore(Snapshot s)
    {
        SetHome(s.Home);
        foreach (string key in Keys) SetString(key, s.Strings[key]);
        SetInt(AutoKey, s.Autostart);
    }

    private static void RequireOriginal(Snapshot before, Snapshot original)
    {
        if (before.Home != original.Home) throw new Exception("Home operation differs from saved original");
        foreach (string key in Keys)
            if (before.Strings[key] != original.Strings[key])
                throw new Exception("Setting differs from saved original: " + key);
        if (before.Autostart != original.Autostart)
            throw new Exception("Autostart differs from saved original");
    }

    private static void RequireRestorable(Snapshot before, Snapshot original)
    {
        if (before.Home != original.Home && before.Home != Target)
            throw new Exception("Home operation changed to an unexpected app; refusing restore");
        foreach (string key in Keys)
            if (before.Strings[key] != original.Strings[key] && before.Strings[key] != Target)
                throw new Exception("Setting changed unexpectedly; refusing restore: " + key);
        if (before.Autostart != original.Autostart)
            throw new Exception("Autostart changed unexpectedly; refusing restore");
    }

    private static void PrintSnapshotLines(Snapshot s)
    {
        Console.WriteLine("home_operation=" + s.Home);
        foreach (string key in Keys) Console.WriteLine(key + "=" + s.Strings[key]);
        Console.WriteLine(AutoKey + "=" + s.Autostart);
    }

    private static int Main(string[] args)
    {
        try
        {
            Guard();
            if (args.Length == 1 && args[0] == "query")
            {
                Snapshot s = Query();
                Console.WriteLine("CONTROL_BEGIN");
                Console.WriteLine("uid=" + getuid());
                Console.WriteLine("architecture_bits=" + (IntPtr.Size * 8));
                Console.WriteLine("firmware_guard=matched");
                PrintSnapshotLines(s);
                Console.WriteLine("launcher_boot_supported=" + util_is_appbooting_supported_webapp_byappid(Target));
                Console.WriteLine("package_dir_exists=" + (Directory.Exists("/opt/usr/home/owner/apps_rw/" + TargetPackage) ? 1 : 0));
                Console.WriteLine("CONTROL_END");
                Console.WriteLine("COUCH_QUERY=" + JsonSerializer.Serialize(s));
                return 0;
            }
            if (args.Length != 2 || (args[0] != "apply" && args[0] != "restore" && args[0] != "verify"))
                throw new Exception("Use query, or verify|apply|restore SNAPSHOT");
            Snapshot original = LoadSnapshot(args[1]);
            Snapshot before = Query();
            if (args[0] == "verify")
            {
                RequireOriginal(before, original);
                Console.WriteLine("CONTROL_BEGIN");
                PrintSnapshotLines(before);
                Console.WriteLine("CONTROL_END");
                Console.WriteLine("COUCH_VERIFY_OK=" + JsonSerializer.Serialize(before));
                return 0;
            }
            if (args[0] == "restore")
            {
                RequireRestorable(before, original);
                Restore(original);
                Snapshot after = Query();
                Console.WriteLine("CONTROL_BEGIN");
                PrintSnapshotLines(after);
                Console.WriteLine("CONTROL_END");
                Console.WriteLine("COUCH_RESTORED=" + JsonSerializer.Serialize(after));
                return 0;
            }

            // apply
            RequireOriginal(before, original);
            string appDir = "/opt/usr/home/owner/apps_rw/" + TargetPackage;
            if (!Directory.Exists(appDir)) throw new Exception("Expected package directory missing: " + appDir);
            if (util_is_appbooting_supported_webapp_byappid(Target) == 0)
                throw new Exception("TV says " + Target + " is not eligible for boot; stopped");

            try
            {
                SetHome(Target);
                SetString(HomeKey, Target);
                SetInt(AutoKey, original.Autostart);
                if (original.Autostart == 0)
                    Console.WriteLine("COUCH_AUTO_START_ZERO: baseline auto_start=0; apply wrote it back unchanged (P4/Salem gate)");
                Snapshot after = Query();
                if (after.Home != Target || after.Strings[HomeKey] != Target ||
                    after.Autostart != original.Autostart)
                    throw new Exception("Applied values failed verification");
                Console.WriteLine("CONTROL_BEGIN");
                PrintSnapshotLines(after);
                Console.WriteLine("CONTROL_END");
                Console.WriteLine("COUCH_APPLIED=" + JsonSerializer.Serialize(after));
                return 0;
            }
            catch
            {
                try
                {
                    Restore(original);
                    Console.Error.WriteLine("Original values restored and verified after apply failure");
                }
                catch (Exception restoreError)
                {
                    Console.Error.WriteLine("URGENT: automatic restore failed: " + restoreError);
                }
                throw;
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("COUCH_ABORTED=" + ex);
            return 1;
        }
    }
}