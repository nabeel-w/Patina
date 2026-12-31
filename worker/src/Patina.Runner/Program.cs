// Everything this process writes comes from generated code, so the worker trusts none of it. It measures the saved
// voxels itself.
using System.Reflection;
using System.Text.Json;
using Patina.Geometry;
using Patina.Runner;
using Patina.Sdk;
using PicoGK;

StartMarker.Print();
ProcessGroup.Create();
Crashes.EndAtOnce();

var job = Console.In.ReadLine() is { } line ? JsonSerializer.Deserialize<Job>(line) : null;
if (job is null)
{
    Console.Error.WriteLine("patina-runner is started by patina-worker, and can't be used by hand.");
    return RunnerExitCodes.BadJob;
}

// The worker keeps our input open for as long as it is alive. This stops an endless loop outliving it.
new Thread(() =>
{
    while (Console.In.Read() >= 0) { }
    ProcessGroup.Stop(RunnerExitCodes.Abandoned);
})
{ IsBackground = true }.Start();

// An exception on a thread that the model started never reaches the catch below.
AppDomain.CurrentDomain.UnhandledException += (_, args) =>
{
    if (IsOutOfMemory(args.ExceptionObject as Exception))
        Environment.Exit(RunnerExitCodes.OutOfMemory);
};

try
{
    NativeFiles.Load();
    var type = Assembly.LoadFrom(job.AssemblyPath).GetType(job.TypeName, throwOnError: true)!;
    var design = (IDesign)Activator.CreateInstance(type)!;
    foreach (var (name, value) in job.Parameters)
    {
        var field = type.GetField(name)!;
        field.SetValue(design, Convert.ChangeType(value, field.FieldType));
    }

    using var library = KernelLibrary.Open(job.VoxelSizeMm);
    var part = design.Build(library) ?? throw new InvalidOperationException("Build returned null instead of a part.");
    if (part.fVoxelSize != library.fVoxelSize)
        throw new InvalidOperationException("Build must use the Library it is given, not create its own.");
    part.SaveToVdbFile(job.VdbPath);
    var regions = design.Regions;
    if (!ReferenceEquals(regions, design.Regions))
        throw new InvalidOperationException("Regions gives a new object each time, so what was marked is lost. Write it as \"public Regions Regions { get; } = new();\".");
    regions?.Save(library, job.RegionsPath);
    var fluids = design.Fluids;
    if (!ReferenceEquals(fluids, design.Fluids))
        throw new InvalidOperationException("Fluids gives a new object each time, so what was marked is lost. Write it as \"public Fluids Fluids { get; } = new();\".");
    fluids?.Save(library, job.FluidsPath);
    return 0;
}
catch (Exception error)
{
    var cause = error is TargetInvocationException { InnerException: { } inner } ? inner : error;
    Console.Error.WriteLine($"{cause.GetType().Name}: {cause.Message}");
    // Only the model's own lines help whoever wrote it.
    foreach (var frame in new System.Diagnostics.StackTrace(cause, fNeedFileInfo: true).GetFrames())
    {
        if (frame.GetMethod() is { } method && method.Module.Assembly.Location == job.AssemblyPath)
            Console.Error.WriteLine($"  at {method.DeclaringType?.Name}.{method.Name}, line {frame.GetFileLineNumber()}");
    }
    return IsOutOfMemory(error) ? RunnerExitCodes.OutOfMemory : RunnerExitCodes.ModelError;
}

// Parallel code and static fields wrap the exception that matters in others.
static bool IsOutOfMemory(Exception? error) => error is OutOfMemoryException
    || (error is AggregateException all ? all.InnerExceptions.Any(IsOutOfMemory) : error is not null && IsOutOfMemory(error.InnerException));
