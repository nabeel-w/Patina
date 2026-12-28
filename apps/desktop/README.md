# @patina/desktop

Patina's desktop app ([#6](https://github.com/nabeel-w/Patina/issues/6)): a Tauri 2 window around a static export of a Next.js app, in Patina's colours. So far it has the shell ([#50](https://github.com/nabeel-w/Patina/issues/50)), the shared colours and components ([#51](https://github.com/nabeel-w/Patina/issues/51)), the requirements panel ([#54](https://github.com/nabeel-w/Patina/issues/54)), the part viewer ([#52](https://github.com/nabeel-w/Patina/issues/52)), the stress overlay ([#57](https://github.com/nabeel-w/Patina/issues/57)), parameter sliders ([#55](https://github.com/nabeel-w/Patina/issues/55)) and comparing versions ([#56](https://github.com/nabeel-w/Patina/issues/56)). The conversation, settings and the temperature overlay come later.

**Status:** built, with [installers](../../docs/architecture.md#installers) that aren't released yet. No fonts are bundled, so Inter and JetBrains Mono are used only if they are installed. The window has been opened on Linux only, in a virtual display in the cloud, with software drawing. There it started the core, showed a project, started the core again after it was killed, drew a part of 720,000 triangles, coloured it by a made-up stress, and compared two versions made with a stand-in build. Linux has no sandbox yet ([#61](https://github.com/nabeel-w/Patina/issues/61)), so moving a slider there showed the core's refusal to build, and no real part was built or checked from the window. DESKTOP_RESULT The automatic tests cover the messages, the core's side, starting the core again, the colours, the components, the stress colours, the sliders and the comparison.

## How it works

- **The core runs beside the window.** The app starts `patina serve --project <folder>`, the `patina` command compiled into one program with Bun, and talks to it over standard input and output, one JSON-RPC message per line. The messages are defined once, in [`packages/app-protocol`](../../packages/app-protocol/src/messages.ts), and each side checks what the other sends. The built app opens no network port: the pages come from the app itself, not from a server. Only `tauri dev`, for development, serves the pages from `127.0.0.1`.
- **A crash loses nothing.** A project's work is in its folder, and the core writes it before it answers. If the core stops, the window says so, and the app starts it again, up to five times a minute. The window then says hello again and reads the project afresh.
- **The window only shows what the core says.** Every word in the panels is the core's, the same as in the terminal app. A result always has an icon, a word and a colour.
- **Editing limits makes a proposal.** "Edit limits" opens `requirements.yaml`, and sending it makes a proposal that waits in the review, like an agent's. The review shows each change, and can reject or skip it.
- **Approving is done in a terminal,** with `patina review` ([decision 33](../../docs/decisions.md)). Anything with a shell, such as Claude Code, could start `patina serve` itself, so the core never approves over these messages.
- **The page can do almost nothing.** It may listen for the core's events and call four commands in [src-tauri/src/lib.rs](src-tauri/src/lib.rs): open a project, say how the core is, start it again and send it a message. A strict content security policy blocks everything else. The pages' own inline scripts run only because Tauri adds their hashes to that policy, so `dangerousDisableAssetCspModification` must stay off.
- **The part comes from the core, simplified.** The core reads the last build's surface, or a saved version's, and merges corners closer than a small cell until it has at most 300,000 triangles, then sends it in pieces. The window draws it with three.js. It shows the shape, never a result.
- **Stress is the worker's, per triangle.** For each simulated load, the worker saves the von Mises stress on every surface triangle beside the part, and marks triangles where the highest stress could be but can't be trusted. The window colours them on the Inferno scale, and those marked in grey, which isn't on the scale, so a doubtful place never looks like a low stress.
- **A result can say where.** A failed or doubtful result of the size, wall, gap, overhang, single body, trapped powder or simulation checks carries up to five places, worst first. "Show where on the part" turns the camera to the first and marks it.
- **Sliders run the same builds as the commands.** Moving a slider asks the core for a rough build, with voxels about an 80th of the part's length, and a check at 0.5 mm runs once it settles, as `patina check` would. Saving a version is `patina save`, which decides whether it passes. New work stops the work before it, so only the latest values are built. The compiled core finds the worker in the checkout or Patina folder around it, never from a setting.
- **A core that misbehaves can't freeze the window.** Messages for it are queued on a thread of their own, every request gives up after a minute, and an answer from a core opened earlier is ignored.

## Running it

From a source checkout, after `bun run setup`:

```sh
cd apps/desktop
bun run sidecar                      # compiles the "patina" command into src-tauri/binaries
bun x tauri dev -- -- ~/parts/bracket
```

On Linux, Tauri needs WebKitGTK and a few other libraries first, for example on Ubuntu:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev
```

`bun run test` at the root runs the window's Rust tests only where it can build them, and says when it skips them.

## Dependencies

All are MIT, ISC or Apache-2.0: Next.js, React, Tailwind CSS, lucide-react, clsx, tailwind-merge and class-variance-authority on the page, and Tauri, serde and serde_json in the shell. The components follow [shadcn/ui](https://ui.shadcn.com) (MIT), written here rather than generated. Next.js installs `sharp` for image resizing, with prebuilt libvips binaries under LGPL-3.0. The static export doesn't use it, and none of it ships in the app.
