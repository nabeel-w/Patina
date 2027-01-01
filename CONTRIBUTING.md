# Contributing

Patina is in beta, so the most useful contributions right now are trying it, corrections and test cases.

- **Found an error in a formula or a limit?** Open an issue with a source. Mistakes in [verification](docs/verification.md) matter more than any other kind.
- **Found a security problem?** [Report it privately](SECURITY.md), not in an issue.
- **Disagree with a choice?** Check [decisions](docs/decisions.md) first. If your reason isn't covered there, open an issue.
- **Have a part with a known answer?** Tested parts, textbook problems and measured prints all make good validation cases. [Tests](docs/testing.md) lists what there is.

## How work is organised

- **Milestones** (M0 to M5) are the stages in the [roadmap](docs/roadmap.md).
- **Epics** are large goals within a milestone. Each lists its tasks as sub-issues.
- **Tasks** say what to build and how we will know it is done.

| Label | Meaning |
| --- | --- |
| `epic` | A goal made up of several tasks |
| `area: …` | The part of the project it touches |
| `P0` to `P3` | Needed to finish the milestone, down to nice to have |
| `size: S`, `M`, `L` | Rough effort |
| `validation` | Proves a result is correct |
| `needs decision` | Waiting on an answer before work can start |

Pick a task whose blockers are closed, and comment on it before you start.

## Setting up

You need [Bun](https://bun.sh) 1.4.4 or later and Node 22 or later. macOS also needs the Xcode command line tools, Linux needs a C compiler and Bubblewrap, and Windows needs the Visual Studio C++ build tools.

```sh
bun run setup   # installs .NET, Rust and packages inside this folder
bun run test
```

Everything goes into `.tools`, so deleting the folder removes it all. Every pull request runs setup, checks, tests and a build on macOS ARM64, Windows x64 and Linux x64. The tests are split into parts that run at the same time on separate computers. To run one of them yourself, name it, as in `bun run test code`. [`scripts/dev.ts`](scripts/dev.ts) lists them.

On Ubuntu 24.04, the tests put the sandbox launcher in more places than [the rule for it](docs/installing.md#linux) can name. Run `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` before them. It lasts until you restart, and lets every program make a sandbox until then.

## Making a change

1. Create a branch from `main`. Direct pushes to `main` are blocked.
2. Make the change and add a line under **Unreleased** in the [changelog](CHANGELOG.md). If users won't notice the change, use the `no changelog` label instead.
3. Run `bun run check` and `bun run test`.
4. Open a pull request. The **Checks** and **Changelog** jobs must pass before it can be merged. Use whichever merge method keeps the history clearest.

If you work with a coding agent, it should read [AGENTS.md](AGENTS.md) first.

## Releases

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes. A change that alters check results is never a patch release.

1. On a branch, run `node scripts/changelog.mjs release 0.1.0`. This moves **Unreleased** into a dated version.
2. Open a pull request with it. Rehearse the release from that branch, as described below.
3. Merge it. **That publishes the release:** [tag.yml](.github/workflows/tag.yml) tags the merged commit and starts the release workflow.

The [release workflow](.github/workflows/release.yml) makes the installers, installs and uses each one, adds checksums, signs every file, records where they were built, and publishes a GitHub release using the changelog as its notes. Versions such as `0.1.0-beta.1` are marked as pre-releases.

Patina's window then offers it as an [update](docs/architecture.md#updates), except a pre-release. It shows what **Check results** in the changelog says before anything else, so write every change to a result there.

If a step fails, nothing is published. Run the failed jobs again from the Actions tab. If the code has to change, release it as the next version, because a tag stays where it is.

To rehearse without publishing, run the workflow by hand from the Actions tab, **for a branch**. For a version tag it publishes. A rehearsal signs with a key that it makes and throws away.

At the end, the workflow publishes the [website](site/README.md) again, so that its download links lead to the new files.

## Ground rules

1. A check may never report a pass it cannot support. If the result is uncertain, it reports **inconclusive**.
2. Every new check ships with a test against a known answer.
3. All quantities carry units. Internally: mm, N, MPa, kg, K, W and s.
4. By contributing, you agree that your work is licensed under [Apache-2.0](LICENSE).
