// P1 read-only query helper for Couch TV.
// Port of arn0-tv native/Query.cs (https://github.com/NelsonEU/arn0-tv).
// Prints the current home/boot keys on the TV. NO writes anywhere in this
// file: no vconf_set_*, no app_operation_set_current_app. bundle_create and
// aul_svc_set_operation only configure the query bundle; they change nothing
// on the TV.
//
// Guards re-derived from P0 (p0-probe/P0-FINDINGS.md), NOT copied from arn0-tv:
//   - 32-bit process (armv7, ptrsize=4)
//   - uid 0: root via the hyperuart_vddebugmenu transport (the uid-901
//     appinstall-tpk transport is dead on Tizen 10)
//   - firmware string T-PTMFUABC-0100 from /etc/prd_info.ini (S85F, Tizen 10;
//     arn0-tv's T-PTMDEUC-1720.7 was a Q70B on Tizen 6.5)
//
// Tizen-10 adaptation: vconf_get_str on db/appfw/home_appid is flaky
// in-process (null on most consecutive reads), so string reads retry a few
// times before giving up. The authoritative home read is the aul
// main-operation query (home_operation= below).

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

internal static class Query
{
    private const string TargetApp = "CouchTVApp.Home";
    private static readonly string[] Keys = {
        "db/appfw/home_appid",
        "db/first_screen/type",
        "db/appfw/startup_appid",
        "db/appfw/booting_appid_backup"
    };
    private const string AutoKey = "db/menu/smart_hub/ontvsetting/auto_start";
    private const string FirmwareGuard = "T-PTMFUABC-0100";
    private const int MaxReadAttempts = 5;

    [DllImport("libbundle.so.0")] private static extern IntPtr bundle_create();
    [DllImport("libbundle.so.0")] private static extern void bundle_free(IntPtr bundle);
    [DllImport("libaul.so.0")] private static extern int aul_svc_set_operation(IntPtr bundle, string operation);
    [DllImport("libaul.so.0")] private static extern int aul_get_default_app(IntPtr bundle, out IntPtr app);
    [DllImport("libapp-context-manager-common.so")] private static extern byte util_is_appbooting_supported_webapp_byappid(string appId);
    [DllImport("libvconf.so.0")] private static extern IntPtr vconf_get_str(string key);
    [DllImport("libvconf.so.0")] private static extern int vconf_get_int(string key, out int value);
    [DllImport("libc.so.6")] private static extern uint getuid();
    [DllImport("libc.so.6")] private static extern void free(IntPtr ptr);

    private static string ReadVconf(string key)
    {
        // Tizen 10: a null return is often transient; retry before throwing.
        for (int attempt = 1; ; attempt++)
        {
            IntPtr value = vconf_get_str(key);
            if (value != IntPtr.Zero)
            {
                try { return Marshal.PtrToStringAnsi(value); }
                finally { free(value); }
            }
            if (attempt >= MaxReadAttempts)
                throw new Exception("Unable to read string key after " + MaxReadAttempts + " attempts: " + key);
            Thread.Sleep(200);
        }
    }

    private static string ReadHomeOperation()
    {
        IntPtr bundle = bundle_create();
        if (bundle == IntPtr.Zero) throw new Exception("bundle_create failed");
        try
        {
            const string operation = "http://tizen.org/appcontrol/operation/main";
            if (aul_svc_set_operation(bundle, operation) != 0) throw new Exception("Unable to query main operation");
            IntPtr app;
            if (aul_get_default_app(bundle, out app) != 0 || app == IntPtr.Zero) throw new Exception("Unable to read default main app");
            try { return Marshal.PtrToStringAnsi(app); }
            finally { free(app); }
        }
        finally { bundle_free(bundle); }
    }

    public static int Main()
    {
        try
        {
            if (IntPtr.Size != 4) throw new Exception("Expected 32-bit process; stopped");
            uint uid = getuid();
            if (uid != 0) throw new Exception("Expected root UID 0 (hyperuart transport), got " + uid + "; stopped");
            string prd = File.ReadAllText("/etc/prd_info.ini");
            if (prd.IndexOf(FirmwareGuard, StringComparison.Ordinal) < 0)
                throw new Exception("Firmware guard did not match the expected " + FirmwareGuard + "; stopped");
            Console.WriteLine("QUERY_BEGIN");
            Console.WriteLine("uid=" + uid);
            Console.WriteLine("architecture_bits=" + (IntPtr.Size * 8));
            Console.WriteLine("firmware_guard=matched");
            Console.WriteLine("home_operation=" + ReadHomeOperation());
            foreach (string key in Keys) Console.WriteLine(key + "=" + ReadVconf(key));
            int auto;
            if (vconf_get_int(AutoKey, out auto) != 0) throw new Exception("Unable to read integer key: " + AutoKey);
            Console.WriteLine(AutoKey + "=" + auto);
            Console.WriteLine("launcher_boot_supported=" + util_is_appbooting_supported_webapp_byappid(TargetApp));
            Console.WriteLine("QUERY_END");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("QUERY_ABORTED=" + ex);
            return 1;
        }
    }
}