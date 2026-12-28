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
| Bun, which the `patina` command is compiled into | MIT, with parts under other licences | `bun.md` lists them |
| JavaScriptCore, inside Bun | LGPL-2.0 | `lgpl-2.0-javascriptcore.txt` and [source code](https://github.com/oven-sh/WebKit) |
| TinyCC, inside Bun | LGPL-2.1 | `lgpl-2.1-tinycc.txt` and [source code](https://github.com/oven-sh/tinycc) |
| JavaScript packages in the `patina` command | MIT, Apache-2.0 and similar | `command.txt` |
| JavaScript packages in the desktop app's pages | MIT, Apache-2.0 and similar | `window-pages.txt` |
| Rust packages in the desktop app's window | MIT, Apache-2.0, MPL-2.0 and similar | `window.txt` |
| DejaVu fonts, for PDF reports | Bitstream Vera and Arev licences | `dejavu.txt` |
| Microsoft Visual C++ runtime, on Windows only | [Microsoft's terms](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution), which allow programs to include it | The `msvcp140` and `vcruntime140` files |
| Rust standard library, inside the sandbox launcher | MIT or Apache-2.0 | `rust/` |
| windows-sys and windows-link, inside the sandbox launcher on Windows only | MIT or Apache-2.0. The second has the same text as Patina | [Source code](https://github.com/microsoft/windows-rs) |

**Using another version of JavaScriptCore or TinyCC.** Their licence lets you change them and use the result here. `bun.md` says how to build Bun with your own. Patina's own part is public, so you can then compile the command with that Bun: get [Patina's source](https://github.com/nabeel-w/Patina) for this version, run `bun install`, then run `apps/desktop/scripts/sidecar.ts --release` with your Bun, and replace the `patina` program with the one it writes.

The rows for Bun, the `patina` command, the desktop app and the fonts apply only to the installers. The folder that `bun run package` writes has none of these.

**Changed files.** On Windows, Patina's copies of `picogk.26.dll` and `tbb12.dll` no longer point to the manifest inside them, so that they load in the sandbox. Their code is unchanged. `worker/Directory.Build.targets` in Patina's source does this.

The PicoGK package doesn't list what its runtime includes. The rows for OpenVDB, oneTBB and GLFW come from looking inside the file, so there may be more.
