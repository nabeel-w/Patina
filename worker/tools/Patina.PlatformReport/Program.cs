// Prints the PicoGK version and a measured volume, so CI shows any difference between platforms.
// It decides nothing. The pass or fail test is in Patina.Worker.Tests.
using System.Globalization;
using System.Numerics;
using System.Runtime.InteropServices;
using Patina.Geometry;
using PicoGK;

using var library = KernelLibrary.Open(0.5f);
var lattice = new Lattice(library);
lattice.AddSphere(Vector3.Zero, 10f);
new Voxels(lattice).CalculateProperties(out var volume, out _);

var exact = 4.0 / 3.0 * Math.PI * 1000.0;
var error = (volume - exact) / exact * 100.0;
Console.WriteLine($"{RuntimeInformation.RuntimeIdentifier}: .NET {Environment.Version}, PicoGK {PicoGKPart.KernelVersion}, runtime {Library.strVersion()}");
Console.WriteLine(string.Create(
    CultureInfo.InvariantCulture,
    $"Sphere, 10 mm radius, 0.5 mm voxels: {volume:F4} mm3 (exact {exact:F4}, error {error:F3}%)"));
