# Contributing

Patina is at the design stage, so the most useful contributions right now are ideas, corrections and test cases.

- **Found an error in a formula or a limit?** Open an issue with a source. Mistakes in [verification](docs/verification.md) matter more than any other kind.
- **Disagree with a choice?** Check [decisions](docs/decisions.md) first. If your reason isn't covered there, open an issue.
- **Have a part with a known answer?** Tested parts, textbook problems and measured prints all make good validation cases.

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

You need [Bun](https://bun.sh) 1.4.4 or later and Node 22 or later. macOS also needs the Xcode command line tools, Linux needs a C compiler, and Windows needs the Visual Studio C++ build tools.

```sh
bun run setup   # installs .NET, Rust and packages inside this folder
bun run test
```

Everything goes into `.tools`, so deleting the folder removes it all. Every pull request runs setup, checks, tests and a build on macOS ARM64, Windows x64 and Linux x64. The tests are split into parts that run at the same time on separate computers. To run one of them yourself, name it, as in `bun run test code`. [`scripts/dev.ts`](scripts/dev.ts) lists them.

## Making a change

1. Create a branch from `main`. Direct pushes to `main` are blocked.
2. Make the change and add a line under **Unreleased** in the [changelog](CHANGELOG.md). If users won't notice the change, use the `no changelog` label instead.
3. Run `bun run check` and `bun run test`.
4. Open a pull request. The **Checks** and **Changelog** jobs must pass before it can be merged. Use whichever merge method keeps the history clearest.

If you work with a coding agent, it should read [AGENTS.md](AGENTS.md) first.

## Releases

Versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes. A change that alters check results is never a patch release.

1. On a branch, run `node scripts/changelog.mjs release 0.1.0`. This moves **Unreleased** into a dated version.
2. Open a pull request and merge it.
3. Tag the merged commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -a v0.1.0 -m "Patina 0.1.0"
   git push origin v0.1.0
   ```

The [release workflow](.github/workflows/release.yml) then makes the installers, installs and uses each one, adds checksums, signs every file, records where they were built, and publishes a GitHub release using the changelog as its notes. Versions such as `0.1.0-beta.1` are marked as pre-releases.

To rehearse without publishing, run the workflow by hand from the Actions tab. It signs with a key that it makes and throws away.

### The signing key

The maintainer has the secret key. GitHub has a copy, which only the last job of a release can read. `minisign.pub` is its public half. Only the maintainer should ever see the secret one or its password: never paste them into an issue, a chat or a coding agent.

To make another one, for example because this one was lost or stolen, you need [minisign](https://jedisct1.github.io/minisign/) 2.0 or later, and the [GitHub CLI](https://cli.github.com).

1. Make the key, outside the repository. Choose a password when it asks. `-E` is needed, because minisign 0.12 and earlier can't read the newer kind of key, and most people and our CI still have those.

   ```sh
   mkdir -p ~/.minisign && minisign -G -E -p ~/.minisign/patina-cad.pub -s ~/.minisign/patina-cad.key
   ```

2. Make a place for it on GitHub that only version tags can use:

   ```sh
   gh api -X PUT repos/nabeel-w/Patina/environments/release -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/nabeel-w/Patina/environments/release/deployment-branch-policies -f name='v*' -f type=tag
   ```

3. Store the key and its password there. The second command asks for the password.

   ```sh
   gh secret set MINISIGN_SECRET_KEY --env release --repo nabeel-w/Patina < ~/.minisign/patina-cad.key
   gh secret set MINISIGN_PASSWORD --env release --repo nabeel-w/Patina
   ```

4. Copy `~/.minisign/patina-cad.pub` to `minisign.pub` at the top of the repository, and merge it through a pull request.
5. Keep a copy of the key and its password somewhere safe that isn't this computer. If they are lost, people can't check later releases with the key they already have.

## Ground rules

1. A check may never report a pass it cannot support. If the result is uncertain, it reports **inconclusive**.
2. Every new check ships with a test against a known answer.
3. All quantities carry units. Internally: mm, N, MPa, kg, K, W and s.
4. By contributing, you agree that your work is licensed under [Apache-2.0](LICENSE).
