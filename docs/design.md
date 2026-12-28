# Design

> **Status:** the logo and colours are final. The screens are mock-ups. Of these, the [terminal app](../apps/tui/README.md) is built: the conversation, requirements, versions and previews. The [desktop app](../apps/desktop/README.md) has its window, colours, requirements, part viewer with the stress overlay, sliders and version comparison so far, but not the conversation. See [what works today](../README.md#what-works-today).

Patina is the film that forms on metal as it ages: copper turning green, iron turning to rust. The interface is dark and warm, and uses colour sparingly so that a failed check stands out.

## Logo

<img src="assets/icon.svg" width="112" alt="Patina app icon">

An isometric voxel that forms the letter P: rust on the outside, verdigris where the patina has formed, and a pale cube at the core. The verdigris also nods to PicoGK, pronounced "peacock".

| File | Use |
| --- | --- |
| [`logo.svg`](assets/logo.svg) | Dark backgrounds |
| [`logo-light.svg`](assets/logo-light.svg) | Light backgrounds |
| [`icon.svg`](assets/icon.svg) | App icon |

Keep clear space of at least a quarter of the logo's width. Don't recolour, outline or add effects to it. It was chosen from an [exploration of six](assets/logo-exploration.png).

## Colour

| Name | Hex | Use | Contrast on background |
| --- | --- | --- | --- |
| Soot | `#12100E` | App background | |
| Iron | `#1A1714` | Panels | |
| Slag | `#25201B` | Raised items, inputs | |
| Seam | `#3A322B` | Dividers | Decorative only |
| Bone | `#F2E6D5` | Main text | 15.4 |
| Ash | `#A8998A` | Secondary text | 6.9 |
| Rust | `#E06C36` | Main actions, current selection | 5.8 |
| Copper | `#C98A5B` | Links, highlights, parameters | 6.6 |
| Verdigris | `#5DAE98` | Pass, and nothing else | 7.2 |
| Crimson | `#EF5B5B` | Fail | 5.7 |
| Amber | `#D9A441` | Inconclusive, warnings | 8.4 |

All text colours exceed the 4.5 minimum for normal text on Soot, Iron and Slag. The logo uses a slightly deeper verdigris, `#4F9E89`.

Rust and crimson are close, so **a result is never shown by colour alone**. It always has an icon and a word: ✓ Pass, ✕ Fail, ? Inconclusive.

Stress and temperature maps use a perceptually even scale such as Inferno. Rainbow scales, like the one in the mock-up, create false edges and are hard to read for colour-blind users.

## Type and shape

- **Interface:** Inter. **Code and measurements:** JetBrains Mono, so digits line up in columns.
- Corners 6 px, borders 1 px, spacing in steps of 4 px.
- No glows, gradients or decorative texture. Rust is a colour here, not a texture. Only the 3D part looks like metal.
- Animation only shows that something is running, and respects the system's reduced-motion setting.

## Desktop

![Desktop mock-up](assets/mockup-gui.png)

- **Left:** conversation, with tool steps collapsed to one line each
- **Centre:** the part, with section cut, overlays and view controls
- **Right:** requirements, with a second tab for parameter sliders
- **Bottom:** version history

The three columns resize and collapse. On narrow windows the side panels become tabs, and the part stays visible.

What changes from the mock-up:

- v5 shows a green tick while its stress check is failing. **A version may only show a pass when every requirement passes.**
- A failed row links to its location, so clicking it moves the camera to the problem.
- The stress scale changes from rainbow to Inferno.
- Pass changes from bright green to verdigris.
- The top navigation goes away in favour of a project switcher, giving the part more room.

## Terminal

![Terminal mock-up](assets/mockup-tui.png)

- Same colours, with a 16-colour fallback
- Below 100 columns, requirements move under the conversation
- Previews appear as images in terminals that support them, and as block characters elsewhere
- Pressing `o` opens the current version in the desktop app
- Every action has a key and appears in a `Ctrl+K` command menu

What changes from the mock-up:

- Borders use Seam, so rust is reserved for what matters.
- The status bar shows the AI model in use, and cost.
- The model's words are labelled "Agent", with a line beside them, not "Patina", so that they can't pass for a result.
- Each result comes before the name of its requirement, in a column of its own, so that no name or note can look like a result.
- A finished tool step isn't in Verdigris, because "done" doesn't mean that the part passed.

## Writing style

Say what happened and what to do next. Give numbers with their limits.

> **Do:** Max stress is 125 MPa, limit 120. The peak is at the inner corner. Try a 3 mm fillet.
>
> **Don't:** Oops! Your design didn't quite make it.
