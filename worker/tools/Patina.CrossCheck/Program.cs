// Compares Patina's stress solver with CalculiX on whole parts, for docs/simulation.md. It decides nothing.
//
// It needs two programs that Patina never ships, so install them yourself, outside the repository:
// - CalculiX (GPL-2.0), from http://www.dhondt.de/. Version 2.23 was used, ccx_static.exe on Windows.
// - fTetWild (MPL-2.0), which makes the mesh, in a virtual environment of Python: python -m venv <folder>, then
//   <folder>'s own python -m pip install pytetwild==0.4.2. Give this tool that same python.
//
// Usage: Patina.CrossCheck <python> <ccx> <folder for its files> [part or all] [voxel size in mm] [edge lengths in mm, such as 1.5,1]
//   --keep            uses the meshes and answers that an earlier run left for exactly the same input. A mesh can take minutes
//                     and CalculiX half an hour.
//   --iterative       uses CalculiX's slower solver, which needs less memory. Large meshes always do.
//   --surface <stl>   gives CalculiX another surface, such as the same shape without the small steps that voxels leave.
using System.Globalization;
using System.Numerics;
using System.Security.Cryptography;
using Patina.Checks;
using Patina.Checks.Materials;
using Patina.CrossCheck;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using Patina.Solver;
using Patina.Worker;
using PicoGK;

CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
// The options can stand anywhere, so they are taken out first.
var given = args.ToList();
var (keep, iterative) = (given.Remove("--keep"), given.Remove("--iterative"));
string? surface = null;
if (given.IndexOf("--surface") is >= 0 and var at && at + 1 < given.Count)
{
    surface = given[at + 1];
    given.RemoveRange(at, 2);
}
args = [.. given];
if (args.Length is < 3 or > 6 || args.Any(it => it.StartsWith("--")) || args.Length > 3 && args[3] != "all" && !Case.All.Any(it => it.Name == args[3]))
{
    Console.Error.WriteLine("Usage: Patina.CrossCheck <python with pytetwild> <ccx> <folder for its files> [part] [voxel size in mm] [edge lengths in mm, such as 1.5,1] [--keep] [--iterative] [--surface <stl>]");
    Console.Error.WriteLine($"The parts are {string.Join(", ", Case.All.Select(it => it.Name))}.");
    return 1;
}
var (python, ccx, folder) = (args[0], args[1], Path.GetFullPath(args[2]));
var material = MaterialList.Starter.Find("ti-6al-4v-lpbf-as-built")!;
var elastic = new ElasticMaterial(material.YoungsModulusMPa!.Value, material.PoissonsRatio!.Value);

foreach (var case_ in Case.All.Where(it => args.Length < 4 || args[3] == "all" || it.Name == args[3]))
{
    var voxelMm = args.Length > 4 ? float.Parse(args[4]) : case_.VoxelMm;
    var edges = args.Length > 5 ? [.. args[5].Split(',').Select(double.Parse)] : case_.EdgesMm;
    var files = Directory.CreateDirectory(Path.Combine(folder, $"{case_.Name}-{voxelMm}")).FullName;
    var (vdb, marks, stl) = (Path.Combine(files, "part.vdb"), Path.Combine(files, "regions.vdb"), Path.Combine(files, "part.stl"));
    using (var library = KernelLibrary.Open(voxelMm))
    {
        var design = case_.Design();
        design.Build(library).SaveToVdbFile(vdb);
        design.Regions!.Save(library, marks);
    }

    var force = new Vector3d(case_.ForceN[0], case_.ForceN[1], case_.ForceN[2]);
    var requirements = new Requirements
    {
        Loads = [new Load { Name = "load", Region = case_.Loaded, ForceN = case_.ForceN }],
        Supports = [new Support { Region = case_.Held, Fixed = [Axis.X, Axis.Y, Axis.Z] }],
        List = [],
    };
    using var part = PicoGKPart.Open(vdb, voxelMm);
    part.SaveStl(stl);
    // Such as the same shape without the small steps that voxels leave on its surface.
    if (surface is not null)
        File.Copy(surface, stl, overwrite: true);
    using var simulation = new Simulation(part, marks);
    var ours = simulation.Solve(requirements, "load", elastic).Fine;
    var sharp = simulation.Sharp(requirements);
    var most = ours.Movement();
    Console.WriteLine($"\n{case_.Name}, {voxelMm} mm voxels, {part.Measure().VolumeMm3:0} mm³. Patina: moves {most.Mm:0.00000} mm at {most.AtMm}");

    var solved = simulation.Solve(requirements, "load", elastic);
    var peak = RequirementChecks.Peak(simulation.Surface, ours.Read(simulation.Surface), solved.Coarse?.Read(simulation.Surface), solved.NotCompared, sharp);
    var doubt = SimulationChecks.StressDoubt(new SimulatedLoad("load", voxelMm, solved.Solver), peak, out _);
    Console.WriteLine($"  Its highest stress on the whole part is {peak.MPa.Fine:0.000} MPa at {peak.MPa.PositionMm}. What it says about that: {doubt ?? "nothing against it."}");

    foreach (var edge in edges)
    {
        var run = Directory.CreateDirectory(Path.Combine(files, $"edge-{edge}")).FullName;
        var tets = Path.Combine(run, "tets.bin");
        // What the mesh was made from, so that one of another surface is never used.
        var (madeFrom, now) = (Path.Combine(run, "made-from.txt"), $"{Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(stl)))} {edge} {voxelMm / 10}");
        if (!keep || !File.Exists(tets) || !File.Exists(madeFrom) || File.ReadAllText(madeFrom).Trim() != now)
        {
            File.Delete(madeFrom);
            Programs.Run(python, ["-I", Path.Combine(AppContext.BaseDirectory, "mesh.py"), stl, tets, $"{edge}", $"{voxelMm / 10}"], run);
            File.WriteAllText(madeFrom, now);
        }
        var mesh = new TetMesh(tets);
        // The middles of a region's triangles are less than a voxel apart.
        var held = mesh.On(simulation.Region(case_.Held).Patches, voxelMm * 0.75);
        var forces = mesh.Load(simulation.Region(case_.Loaded).Patches, force, edge);
        Console.WriteLine($"  {edge} mm edges: {mesh.Elements.Count:N0} tetrahedra, {mesh.Nodes.Count:N0} nodes, {mesh.VolumeMm3:0} mm³, {held.Count:N0} nodes held");
        // Its direct solver needs too much memory for these.
        var isLarge = mesh.Nodes.Count > 400_000 || iterative;
        var theirs = CalculiX.Solve(ccx, run, mesh, elastic, held, forces, isLarge, keep);
        Console.WriteLine($"    CalculiX took {theirs.Seconds:0} s with its {(isLarge ? "iterative" : "direct")} solver. Out of balance: {(theirs.ReactionN + force).Size / force.Size:0.0e0} of the load");
        Comparison.Print(mesh, theirs, ours, sharp, held, forces.Keys, voxelMm);
    }
}
return 0;

/// <summary>One part under one load.</summary>
internal sealed record Case(string Name, Func<IDesign> Design, string Held, string Loaded, double[] ForceN, float VoxelMm, double[] EdgesMm)
{
    public static readonly Case[] All =
    [
        new("plate", () => new PlateWithHole(), "root", "tip", [1440, 0, 0], 0.5f, [2, 1.3]),
        new("shelf-bracket", () => new ShelfBracket(), "wall_holes", "shelf_face", [0, 0, -49.03], 0.5f, [1.5, 1]),
        new("lattice-bracket", () => new Bracket(), "bolt_holes", "load_face", [0, 0, -30], 0.5f, [1.5, 1]),
    ];
}

/// <summary>A plate with a hole, pulled at one end. Its stress is in handbooks, so it shows how good the comparison itself is.</summary>
[MaxSize(150, 80, 20)]
internal sealed class PlateWithHole : IDesign
{
    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var plate = new Plate(new(0, 0, 0), new(144, 72, 2));
        Regions.Mark("root", plate.Face(lib, -Vector3.UnitX));
        Regions.Mark("tip", plate.Face(lib, Vector3.UnitX));
        var part = plate.Build(lib);
        part.BoolSubtract(new BoltHole(new(72, 36, 0), Vector3.UnitZ, 24, 2).Build(lib));
        return part;
    }
}
