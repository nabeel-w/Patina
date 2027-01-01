using Patina.Geometry;
using Patina.Worker;

switch (args)
{
    case []:
        await Server.Serve(new Sandbox(null), screen: true);
        return 0;

    case ["--sandbox", var launcher]:
        await Server.Serve(new Sandbox(launcher), screen: true);
        return 0;

    case [Measurement.Command]:
        return Measurement.Answer();

    case [VoxelNotes.Command]:
        return VoxelNotes.Answer();

    case [PrintMeasure.Command]:
        return PrintMeasure.Answer();

    case [ScanWork.Command]:
        return ScanWork.Answer();

    case ["--version"]:
        Console.WriteLine($"patina-worker {Versions.Of(typeof(Server))} (.NET {Environment.Version}, PicoGK {PicoGKPart.KernelVersion})");
        return 0;

    default:
        Console.Error.WriteLine(
            "Usage: patina-worker --sandbox <path of patina-sandbox>\n       patina-worker --version\n\n" +
            "The first reads JSON-RPC messages from standard input.");
        return 2;
}
