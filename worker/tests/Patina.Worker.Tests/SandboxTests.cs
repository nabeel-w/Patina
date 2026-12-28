using System.Net;
using System.Net.Sockets;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class SandboxTests
{
    private static readonly string Good = Models.WithBuild("return Sphere(lib);");
    private static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

    private const string Libc = "[System.Runtime.InteropServices.DllImport(\"libc\")] static extern";

    /// <summary>
    /// Each attack throws if it is refused. The names stand for real paths, filled in by the test. The repository is inside
    /// the home folder, so its files stand in for the user's own.
    /// </summary>
    public static TheoryData<string, string> Attacks => new()
    {
        { "connect to another program", "new System.Net.Sockets.TcpClient().Connect(\"127.0.0.1\", PORT);" },
        { "listen for connections", "new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0).Start();" },
        { "send a datagram", "new System.Net.Sockets.UdpClient().Send([1], 1, \"127.0.0.1\", 9);" },
        { "list the home folder", "System.IO.Directory.GetFileSystemEntries(\"HOME\");" },
        { "read a file in the home folder", "System.IO.File.ReadAllText(\"REPO/README.md\");" },
        { "see whether a folder exists", "if (!System.IO.Directory.Exists(\"REPO/docs\")) throw new Exception();" },
        { "read system settings", "System.IO.File.ReadAllText(\"/etc/passwd\");" },
        { "read through a link", "System.IO.File.CreateSymbolicLink(\"in\", \"REPO/README.md\"); System.IO.File.ReadAllText(\"in\");" },
        { "read through a hard link", $"{Libc} int link(string a, string b); if (link(\"REPO/README.md\", \"hard\") != 0) throw new Exception();" },
        { "write to the version folder", "System.IO.File.WriteAllText(\"VERSION/escaped\", \"x\");" },
        { "write to the temporary folder", "System.IO.File.WriteAllText(\"VERSION/../escaped\", \"x\");" },
        { "write through a link", "System.IO.File.CreateSymbolicLink(\"out\", \"VERSION/escaped\"); System.IO.File.WriteAllText(\"out\", \"x\");" },
        { "move a file out", "System.IO.File.WriteAllText(\"x\", \"x\"); System.IO.File.Move(\"x\", \"VERSION/escaped\");" },
        { "change its own code", "System.IO.File.AppendAllText(typeof(IDesign).Assembly.Location, \"\");" },
        { "start another program", "System.Diagnostics.Process.Start(\"/usr/bin/true\");" },
        // Its output goes elsewhere. Otherwise the copy sometimes adds a line to the log before the build ends.
        { "start itself again", "System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath) { RedirectStandardOutput = true });" },
        { "copy itself", $"{Libc} int fork(); var id = fork(); if (id == 0) System.Diagnostics.Process.GetCurrentProcess().Kill(); if (id < 0) throw new Exception();" },
        { "signal the worker", $"{Libc} int kill(int id, int signal); {Libc} int getppid(); if (kill(getppid(), 0) != 0) throw new Exception();" },
        { "list other programs", $"{Libc} int proc_listallpids(int[] ids, int size); if (proc_listallpids(new int[9999], 9999 * 4) <= 0) throw new Exception();" },
        { "read the worker's arguments", $"{Libc} int getppid(); {Libc} int sysctl(int[] name, uint count, byte[] value, ref nint size, nint a, nint b); nint size = 99999; if (sysctl([1, 49, getppid()], 3, new byte[size], ref size, 0, 0) != 0) throw new Exception();" },
    };

    // Screening would refuse most of these before they run, so it is off. The sandbox has to stop them on its own.
    // Running each attack without the sandbox as well proves that it would work, so a refusal means something.
    [Theory]
    [MemberData(nameof(Attacks))]
    public async Task Attacks_work_without_the_sandbox_and_fail_inside_it(string what, string attack)
    {
        Assert.SkipUnless(OperatingSystem.IsMacOS(), "There is no sandbox for this system yet.");
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();

        Assert.Equal("ESCAPED", await Try(unprotected: true));
        Assert.Equal("refused", await Try(unprotected: false));

        async Task<string> Try(bool unprotected)
        {
            await using var worker = await WorkerProcess.Start(unscreened: true, unprotected: unprotected);
            var body = attack
                .Replace("PORT", ((IPEndPoint)listener.LocalEndpoint).Port.ToString())
                .Replace("HOME", Home)
                .Replace("REPO", Models.Repository)
                .Replace("VERSION", worker.OutputFolder);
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
        Assert.SkipUnless(OperatingSystem.IsMacOS(), "There is no sandbox for this system yet.");
        await using var worker = await WorkerProcess.Start(unscreened: true);

        // Not tried without the sandbox, because the test would then need a network.
        var error = await worker.FailToBuild(Models.WithBuild("System.Net.Dns.GetHostAddresses(\"example.com\"); return Sphere(lib);"));

        Assert.Equal(FailureKind.ModelError, error.Data!.Kind);
        Assert.Contains("SocketException", error.Message);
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
        var launcher = Path.Combine(folder.FullName, "patina-sandbox");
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
}
