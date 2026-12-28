# Software included with Patina

Patina itself is licensed under Apache-2.0. See `LICENSE` in the folder above.

| Software | Licence | More |
| --- | --- | --- |
| .NET runtime and reference assemblies | MIT | `dotnet/` |
| Roslyn, the C# compiler | MIT, the same text as .NET | `roslyn/` lists what it includes |
| PicoGK and its native runtime | Apache-2.0, the same text as Patina | [PicoGK](https://github.com/leap71/PicoGK) and [PicoGKRuntime](https://github.com/leap71/PicoGKRuntime) |
| OpenVDB, inside the PicoGK runtime | Mozilla Public License 2.0 | [Source code](https://github.com/AcademySoftwareFoundation/openvdb) |
| oneTBB, next to the PicoGK runtime | Apache-2.0 | [Source code](https://github.com/uxlfoundation/oneTBB) |
| GLFW, inside the PicoGK runtime | zlib | [Source code](https://github.com/glfw/glfw) |
| YamlDotNet | MIT | `yamldotnet.txt` |
| SkiaSharp and Skia | MIT and BSD | `skiasharp/` |
| Rust standard library, inside the sandbox launcher | MIT or Apache-2.0 | `rust/` |

The PicoGK package doesn't list what its runtime includes. The rows for OpenVDB, oneTBB and GLFW come from looking inside the file, so there may be more.
