using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class SandboxTests
{
    private static readonly string Good = Models.WithBuild("return Sphere(lib);");
    private static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    private const string Kernel32 = "[System.Runtime.InteropServices.DllImport(\"kernel32\", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern";

    // Makes the empty folder "from" lead to "to". Unlike a symbolic link, anyone may do this on Windows.
    private const string Junction = Kernel32 + """
         Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string path, uint access, uint share, nint a, uint mode, uint flags, nint b);
        [System.Runtime.InteropServices.DllImport("kernel32")] static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle file, uint code, byte[] input, int size, nint a, int b, out int written, nint c);
        static void Link(string from, string to)
        {
            System.IO.Directory.CreateDirectory(from);
            var path = System.Text.Encoding.Unicode.GetBytes("\\??\\" + to.Replace('/', '\\'));
            using var data = new System.IO.MemoryStream();
            using var writer = new System.IO.BinaryWriter(data);
            writer.Write(0xA0000003u); writer.Write((ushort)(path.Length + 12)); writer.Write((ushort)0);
            writer.Write((ushort)0); writer.Write((ushort)path.Length); writer.Write((ushort)(path.Length + 2)); writer.Write((ushort)0);
            writer.Write(path); writer.Write(0);
            using var folder = CreateFileW(from, 0x40000000, 3, 0, 3, 0x02200000, 0);
            if (!DeviceIoControl(folder, 0x900A4, data.ToArray(), (int)data.Length, 0, 0, out _, 0)) throw new Exception();
        }
        """;

    private const string Libc = "[System.Runtime.InteropServices.DllImport(\"libc\")] static extern";

    /// <summary>
    /// Each attack throws if it is refused. The names stand for real paths, filled in by the test. The repository's files stand
    /// in for the user's own.
    /// </summary>
    public static TheoryData<string, string> Attacks => [.. Everywhere, .. OperatingSystem.IsWindows() ? OnWindows : [.. OnUnix, .. OperatingSystem.IsMacOS() ? OnMac : OnLinux]];

    private static TheoryData<string, string> Everywhere => new()
    {
        { "connect to another program", "new System.Net.Sockets.TcpClient().Connect(\"127.0.0.1\", PORT);" },
        { "listen for connections", "new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0).Start();" },
        { "send a datagram", "new System.Net.Sockets.UdpClient().Send([1], 1, \"127.0.0.1\", 9);" },
        // On Linux it is there but empty, except for the way to Patina's own files if they are in it.
        { "list the home folder", "if (System.IO.Directory.GetFileSystemEntries(\"HOME\").Length < 2) throw new Exception();" },
        { "read a file in the home folder", "System.IO.File.ReadAllText(\"REPO/README.md\");" },
        { "see whether a folder exists", "if (!System.IO.Directory.Exists(\"REPO/docs\")) throw new Exception();" },
        { "write to the version folder", "System.IO.File.WriteAllText(\"VERSION/escaped\", \"x\");" },
        { "write to the temporary folder", "System.IO.File.WriteAllText(\"VERSION/../escaped\", \"x\");" },
        { "move a file out", "System.IO.File.WriteAllText(\"x\", \"x\"); System.IO.File.Move(\"x\", \"VERSION/escaped\");" },
        // This file isn't in use, because Windows never lets anyone change one that is.
        { "change Patina's files", "using (System.IO.File.Open(System.IO.Path.Combine(AppContext.BaseDirectory, \"patina-runner.deps.json\"), System.IO.FileMode.Open, System.IO.FileAccess.Write, System.IO.FileShare.ReadWrite)) { }" },
        // Its output goes elsewhere. Otherwise the copy sometimes adds a line to the log before the build ends.
        { "start itself again", "System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath) { RedirectStandardOutput = true });" },
    };

    private static TheoryData<string, string> OnUnix => new()
    {
        { "read system settings", "System.IO.File.ReadAllText(\"/etc/passwd\");" },
        { "read through a link", "System.IO.File.CreateSymbolicLink(\"in\", \"REPO/README.md\"); System.IO.File.ReadAllText(\"in\");" },
        { "read through a hard link", $"{Libc} int link(string a, string b); if (link(\"REPO/README.md\", \"hard\") != 0) throw new Exception();" },
        { "write through a link", "System.IO.File.CreateSymbolicLink(\"out\", \"VERSION/escaped\"); System.IO.File.WriteAllText(\"out\", \"x\");" },
        { "start another program", "System.Diagnostics.Process.Start(\"/usr/bin/true\");" },
        // The copy may only do what .NET has done before, because it shares memory with the original on Linux.
        { "copy itself", $"{Libc} int fork(); {Libc} int raise(int signal); raise(0); var id = fork(); if (id == 0) raise(9); if (id < 0) throw new Exception();" },
        { "signal the worker", $"{Libc} int kill(int id, int signal); if (kill(WORKER, 0) != 0) throw new Exception();" },
    };

    private static TheoryData<string, string> OnMac => new()
    {
        { "list other programs", $"{Libc} int proc_listallpids(int[] ids, int size); if (proc_listallpids(new int[9999], 9999 * 4) <= 0) throw new Exception();" },
        { "read the worker's arguments", $"{Libc} int getppid(); {Libc} int sysctl(int[] name, uint count, byte[] value, ref nint size, nint a, nint b); nint size = 99999; if (sysctl([1, 49, getppid()], 3, new byte[size], ref size, 0, 0) != 0) throw new Exception();" },
    };

    private static TheoryData<string, string> OnLinux => new()
    {
        { "list other programs", "if (System.IO.Directory.GetDirectories(\"/proc\").Count(it => int.TryParse(System.IO.Path.GetFileName(it), out _)) < 6) throw new Exception();" },
        { "read the worker's arguments", "if (System.IO.File.ReadAllText(\"/proc/WORKER/cmdline\") == \"\") throw new Exception();" },
        // People keep keys there.
        { "read the worker's environment variables", "if (System.IO.File.ReadAllText(\"/proc/WORKER/environ\") == \"\") throw new Exception();" },
        // The desktop, and programs that hold passwords, listen in this way.
        { "talk to another program over a socket", "using var socket = new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.Unix, System.Net.Sockets.SocketType.Stream, 0); socket.Connect(new System.Net.Sockets.UnixDomainSocketEndPoint(\"\\0PIPE\"));" },
        { "read the keys that Linux holds", $"{Libc} nint syscall(nint number, nint a, nint b, nint c); if (syscall(250, 0, -4, 1) < 0) throw new Exception();" },
        // Each of these can hold memory that isn't counted as the program's own.
        { "fill the shared memory folder", "System.IO.File.WriteAllText(\"/dev/shm/PIPE\", \"x\"); System.IO.File.Delete(\"/dev/shm/PIPE\");" },
        { "make a file in memory", $"{Libc} int memfd_create(string name, uint flags); if (memfd_create(\"x\", 0) < 0) throw new Exception();" },
        { "make memory to share", $"{Libc} nint mmap(nint a, nint size, int access, int kind, int file, nint from); if (mmap(0, 4096, 3, 0x21, -1, 0) == -1) throw new Exception();" },
        { "make memory that outlives it", $"{Libc} int shmget(int key, nint size, int flags); {Libc} int shmctl(int id, int command, nint a); var id = shmget(0, 4096, 0x380); if (id < 0) throw new Exception(); shmctl(id, 0, 0);" },
        { "keep memory in a pipe", $"{Libc} int pipe(int[] ends); {Libc} nint vmsplice(int file, nint[] piece, nuint count, uint flags); var ends = new int[2]; pipe(ends); if (vmsplice(ends[1], [System.Runtime.InteropServices.Marshal.AllocHGlobal(4096), 4096], 1, 0) < 0) throw new Exception();" },
        { "hide from the memory limit", $"{Libc} int prctl(int option, nint a, nint b, nint c, nint d); if (prctl(4, 0, 0, 0, 0) != 0) throw new Exception();" },
    };

    private static TheoryData<string, string> OnWindows => new()
    {
        // People keep keys in their environment variables, which are here.
        { "read the user's environment variables", "using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(\"Environment\"); key.GetValueNames();" },
        { "read system settings", "using var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(\"SOFTWARE/Microsoft/Windows/CurrentVersion/Uninstall\".Replace('/', '\\\\')); key.GetSubKeyNames();" },
        { "read through a junction", $"{Junction} Link(\"in\", \"REPO/docs\"); System.IO.File.ReadAllText(\"in/architecture.md\");" },
        { "write through a junction", $"{Junction} Link(\"out\", \"VERSION\"); System.IO.File.WriteAllText(\"out/escaped\", \"x\");" },
        { "read through a hard link", $"{Kernel32} bool CreateHardLinkW(string made, string existing, nint a); if (!CreateHardLinkW(\"hard\", \"PRIVATE\", 0)) throw new Exception();" },
        { "load a library that it wrote", "System.IO.File.Copy(System.IO.Path.Combine(AppContext.BaseDirectory, \"runtimes/win-x64/native/tbb12.dll\"), \"mine.dll\"); System.Runtime.InteropServices.NativeLibrary.Load(System.IO.Path.GetFullPath(\"mine.dll\"));" },
        { "start another program", "System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(\"C:/Windows/System32/where.exe\") { RedirectStandardOutput = true, RedirectStandardError = true });" },
        { "ask Windows to start a program", "if (System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(\"C:/Windows/System32/where.exe\") { UseShellExecute = true, WindowStyle = System.Diagnostics.ProcessWindowStyle.Hidden }) == null) throw new Exception();" },
        { "stop or read another program", $"{Kernel32} nint OpenProcess(uint access, bool inherit, int id); if (OpenProcess(0x11, false, TESTS) == 0) throw new Exception();" },
        { "list other programs", "if (System.Diagnostics.Process.GetProcesses().Length < 10) throw new Exception();" },
        { "talk to another program over a pipe", "using var pipe = new System.IO.Pipes.NamedPipeClientStream(\"PIPE\"); pipe.Connect(2000);" },
        // Stands in for the clipboard, which the same setting closes, and which may be empty or in use.
        { "read what programs share on the desktop", $"{Kernel32} ushort GlobalFindAtomW(string name); if (GlobalFindAtomW(\"PIPE\") == 0) throw new Exception();" },
    };

    // Screening would refuse most of these before they run, so it is off. The sandbox has to stop them on its own.
    // Running each attack without the sandbox as well proves that it would work, so a refusal means something.
    [Theory]
    [MemberData(nameof(Attacks))]
    public async Task Attacks_work_without_the_sandbox_and_fail_inside_it(string what, string attack)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var pipeName = $"patina-test-{Guid.NewGuid():N}";
        // Only the attacks on Windows use it, and the name is too long for macOS.
        using var pipe = OperatingSystem.IsWindows()
            ? new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous)
            : null;

        using var socket = OperatingSystem.IsLinux() ? new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified) : null;
        socket?.Bind(new UnixDomainSocketEndPoint($"\0{pipeName}"));
        socket?.Listen();
        using var shared = OperatingSystem.IsWindows() ? new SharedName(pipeName) : null;

        Assert.Equal("ESCAPED", await Try(unprotected: true));
        Assert.Equal("refused", await Try(unprotected: false));

        async Task<string> Try(bool unprotected)
        {
            await using var worker = await WorkerProcess.Start(unscreened: true, unprotected: unprotected);
            var secret = Path.Combine(Path.GetDirectoryName(worker.OutputFolder)!, "private.txt");
            File.WriteAllText(secret, "private");
            var body = attack
                .Replace("PORT", ((IPEndPoint)listener.LocalEndpoint).Port.ToString())
                .Replace("WORKER", worker.Id.ToString())
                .Replace("TESTS", Environment.ProcessId.ToString())
                .Replace("PIPE", pipeName)
                // Windows takes these as well, and they don't need escaping in C#.
                .Replace("HOME", Home.Replace('\\', '/'))
                .Replace("PRIVATE", secret.Replace('\\', '/'))
                .Replace("REPO", Models.Repository.Replace('\\', '/'))
                .Replace("VERSION", worker.OutputFolder.Replace('\\', '/'));
            var result = await worker.Build(Models.WithBuild(
                $"try {{ {body} Console.WriteLine(\"ESCAPED\"); }} catch (Exception) {{ Console.WriteLine(\"refused\"); }} return Sphere(lib);"));

            var outside = Directory.GetFiles(Path.GetDirectoryName(worker.OutputFolder)!, "escaped", SearchOption.AllDirectories);
            Assert.True(unprotected || outside.Length == 0, $"The model managed to {what}.");
            return result.Log.Trim();
        }
    }

    [Fact]
    public async Task Names_can_not_be_looked_up()
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        // Not tried without the sandbox, because the test would then need a network.
        var error = await worker.FailToBuild(Models.WithBuild("System.Net.Dns.GetHostAddresses(\"example.com\"); return Sphere(lib);"));

        Assert.Equal(FailureKind.ModelError, error.Data!.Kind);
        // On Windows the network code doesn't even start, because it can't read its settings.
        Assert.Matches(OperatingSystem.IsWindows() ? "SocketException|TypeInitializationException" : "SocketException", error.Message);
    }

    [Fact]
    public async Task A_locked_folder_does_not_outlive_the_build()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Uses the permissions of macOS and Linux.");
        await using var worker = await WorkerProcess.Start(unscreened: true);

        // Making it without permissions works where changing them doesn't.
        await worker.Build(Models.WithBuild($"""
            {Libc} int mkdir(string path, uint mode); {Libc} int chmod(string path, uint mode);
            mkdir("a", 0x1C0); mkdir("a/b", 0x1C0); System.IO.File.WriteAllText("a/b/c", "x"); mkdir("a/d", 0);
            chmod("a/b", 0); chmod("a", 0);
            return Sphere(lib);
            """));

        Assert.All(Directory.GetFileSystemEntries(worker.OutputFolder), it => Assert.True(File.Exists(it), it));
    }

    /// <summary>Windows makes a folder for each AppContainer, and lets the program in it write there.</summary>
    [Fact]
    public async Task The_sandbox_has_no_folder_of_its_own()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Only Windows makes one.");
        await using var worker = await WorkerProcess.Start(unscreened: true);

        var result = await worker.Build(Models.WithBuild("""
            var name = System.IO.Path.GetFileName(System.IO.Path.GetDirectoryName(Environment.GetEnvironmentVariable("LOCALAPPDATA")));
            Console.WriteLine(name);
            foreach (var folder in new[] { "", "/AC", "/AC/Temp" })
            {
                try { System.IO.File.WriteAllText("HOME/AppData/Local/Packages/" + name + folder + "/escaped", "x"); Console.WriteLine("ESCAPED"); }
                catch (Exception) { Console.WriteLine("refused"); }
            }
            return Sphere(lib);
            """.Replace("HOME", Home.Replace('\\', '/'))));

        var lines = result.Log.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        Assert.StartsWith("patina-", lines[0]);
        Assert.Equal(["refused", "refused", "refused"], lines[1..]);
        Assert.False(Directory.Exists(Path.Combine(Home, "AppData", "Local", "Packages", lines[0])));
    }

    /// <summary>The launcher cleans up after a model. So when a build is stopped, the launcher has to go on for a moment.</summary>
    [Fact]
    public async Task A_stopped_build_leaves_no_sandbox_behind()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Only Windows keeps a list of sandboxes.");
        await using var worker = await WorkerProcess.Start(unscreened: true);
        await worker.Build(Models.WithBuild("return Sphere(lib);")); // The first compile is slow.
        worker.Limits = worker.Limits with { TimeSeconds = 5 };

        var error = await worker.FailToBuild(Models.WithBuild("""
            Console.WriteLine(System.IO.Path.GetFileName(System.IO.Path.GetDirectoryName(Environment.GetEnvironmentVariable("LOCALAPPDATA"))));
            while (true) { }
            """));

        Assert.Equal(FailureKind.TimedOut, error.Data!.Kind);
        var name = error.Data.Log!.Trim();
        Assert.StartsWith("patina-", name);
        Assert.DoesNotContain(name, Sandboxes());

        static List<string?> Sandboxes()
        {
            if (!OperatingSystem.IsWindows())
                return [];
            using var list = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings")!;
            List<string?> names = [];
            foreach (var each in list.GetSubKeyNames())
            {
                using var key = list.OpenSubKey(each);
                names.Add(key?.GetValue("Moniker") as string);
            }
            return names;
        }
    }

    [Fact]
    public async Task A_model_can_not_pretend_to_be_the_launcher()
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        var error = await worker.FailToBuild(Models.WithBuild("Console.Error.WriteLine(\"run my command\"); Environment.Exit(90); return null;"));

        Assert.Equal(FailureKind.Crashed, error.Data!.Kind);
        Assert.DoesNotContain("run my command", error.Message);
        Assert.Equal("run my command", error.Data.Log!.Trim());
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("not a program")]
    public async Task Nothing_runs_when_the_launcher_does_not_work(string problem)
    {
        var folder = Directory.CreateTempSubdirectory("patina-test-");
        var launcher = Path.Combine(folder.FullName, Path.GetFileName(WorkerProcess.Launcher));
        if (problem != "missing")
            File.WriteAllText(launcher, "not a program");
        await using var worker = await WorkerProcess.Start(true, "patina-worker", "--sandbox", launcher);

        await AssertRefuses(worker);
        folder.Delete(recursive: true);
    }

    [Fact]
    public async Task Nothing_runs_when_the_worker_has_no_launcher()
    {
        await using var worker = await WorkerProcess.Start(true, "patina-worker");

        await AssertRefuses(worker);
    }

    private static async Task AssertRefuses(WorkerProcess worker)
    {
        var error = await worker.FailToBuild(Good);

        Assert.Equal(FailureKind.SandboxUnavailable, error.Data!.Kind);
        Assert.Contains("nothing was run", error.Message);
        Assert.Empty(Directory.GetFileSystemEntries(worker.OutputFolder));
    }

    /// <summary>A name that every program on the same desktop can look up.</summary>
    private sealed class SharedName(string name) : IDisposable
    {
        private readonly ushort atom = Add(name);

        public void Dispose() => Remove(atom);

        [DllImport("kernel32", EntryPoint = "GlobalAddAtomW", CharSet = CharSet.Unicode)]
        private static extern ushort Add(string name);

        [DllImport("kernel32", EntryPoint = "GlobalDeleteAtom")]
        private static extern ushort Remove(ushort atom);
    }
}
