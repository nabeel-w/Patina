# Changelog

Notable changes to Patina. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

<!--
Add changes under Unreleased, in the pull request that makes them.
Write for users: say what they can now do, or what stopped going wrong.
End each line with the issue or pull request, for example (#12).

Use only the headings you need, in this order:

### Check results   A check, formula or solver now gives different answers. Say which, why and by how much.
### Added           New features
### Changed         Changes to existing features
### Deprecated      Features that will be removed
### Removed         Features that are gone
### Fixed           Bug fixes
### Security        Fixed vulnerabilities
-->

## [Unreleased]

### Added

- Product, architecture, agent, verification and design documents, with a roadmap from M0 to M5.
- Logo, colour palette, and mock-ups for the desktop and terminal apps.
- Contribution guide, issue forms, and guides for coding agents.
- Proposed plan for simulation-driven design, and a clear split between what works today and what is planned.
- Project structure for TypeScript, C# and Rust, with one command each to set up, check, test and build (#9).
- Messages between the core and the geometry worker, defined once and shared by TypeScript and C#. Mismatched versions are refused with a clear error (#11).
- Every pull request is built and tested on macOS ARM64, Windows x64 and Linux x64, and reports the PicoGK version and a measured volume for each (#10).
- Starter material list for AlSi10Mg, 316L, Ti-6Al-4V, PLA, PETG and PA12. Every value has a source and a condition, values without a trustworthy source are left out, and you can add your own (#26).
- Preview images of a part from any angle, with section cuts and failed areas marked. They need no window or display (#28).
- Structural formulas for axial, bending, bearing and hoop stress, cantilever deflection, column buckling and lattice stiffness. Each has a source and a valid range, and is inconclusive outside it (#25).
- Geometry worker that compiles a C# model, builds it in a separate process, and measures its volume and size. Compile errors give the line, column and code, and a model that crashes does not stop the worker (#12).
- `patina build <model.cs>` writes an STL and prints the volume, size and time. Set the voxel size with `--voxel`, parameters with `--param` and the file with `--out` (#17).
- Builds stop after 2 minutes or 4 GB of memory, together with everything they started. Change either limit under `limits` in `patina.yaml` (#13).
- Models declare their largest size with `[MaxSize(x, y, z)]`. Patina uses it to refuse a voxel size that could not fit in memory, and suggests one that does (#13).
- `patina save` keeps a version with its model, parameters, requirements, measurements and voxels. `patina versions`, `compare`, `restore` and `rebuild` list versions, show what changed, go back to one, and check that it still builds exactly the same (#27).
- On macOS, models run in a sandbox with no network, no access to your files and no other programs. They can write only to their own build folder. Patina refuses to build if the sandbox can't start, which for now includes Linux and Windows (#14).
- Models that use files, the network, other programs, threads, reflection or a viewer window are refused before they run, with the line, the call and what to do instead. The sandbox is still what provides the safety (#15).
- Release workflow that builds, checksums and publishes assets when a version is tagged.
- `requirements.yaml` is read and validated, with the line and a suggested fix for each mistake, units converted in one place, and agent proposals kept apart until the user approves them (#19).
- Ten bracket problems for the benchmark, from easy to hard, two of which can't be solved as stated. Every load, limit and material value has a source or a hand calculation (#41).
- Searchable PicoGK reference for agents, generated from the installed package, with compiled examples and suggestions for method names that don't exist (#29).

### Fixed

- For contributors: the voxel file tests no longer fail at random on Windows with "being used by another process" (#105).
