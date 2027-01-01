# Design

> **Status:** built. The logo and colours are final, and the [desktop app](../apps/desktop/README.md) and the [terminal app](../apps/tui/README.md) follow this page. The first mock-ups are kept, with what changed since. See [what works today](../README.md#what-works-today).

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
| Cobalt | `#4C8FDB` | A shape in a comparison, code on the website, never text | 5.7 |
| Mallow | `#C2609C` | A shape in a comparison, agents on the website, never text | 4.9 |

All text colours exceed the 4.5 minimum for normal text on Soot, Iron and Slag. The logo uses a slightly deeper verdigris, `#4F9E89`.

Rust and crimson are close, so **a result is never shown by colour alone**. It always has an icon and a word: ✓ Pass, ✕ Fail, ? Inconclusive.

Shapes that are compared take copper, cobalt and mallow in turn, and each has a marker of its own, such as a circle or a square, with its name beside it. So no shape is known by its colour alone, and none wears the colour of a result.

The [website](../site/README.md#colour) uses the same three for who does what: copper for the person, mallow for agents and cobalt for code. Only icons, lines and bars take them, with the word beside them.

Stress and temperature maps use a perceptually even scale such as Inferno. Rainbow scales, like the one in the mock-up, create false edges and are hard to read for colour-blind users.

A difference to a scan goes two ways, so its scale does too: cobalt where there is less material, Bone where it is the same, copper where there is more. A place that wasn't scanned is Slag, which isn't on the scale. None of them is the colour of a result.

## Type and shape

- **Interface:** Inter. **Code and measurements:** JetBrains Mono, so digits line up in columns.
- Corners 6 px, borders 1 px, spacing in steps of 4 px.
- No glows or decorative texture on the interface. Rust is a colour here, not a texture. Only the 3D part looks like metal, in a softly lit space of its own.
- One Rust button at a time, for whatever does the next step.

## Motion and fun

Decided in [decision 46](decisions.md). Animation shows that something is running, that something has just appeared, or that something was done:

- Panels, dialogs and messages come in within a quarter of a second, and the camera turns to a view instead of jumping.
- **The part is bare copper until a saved version passes.** Verdigris then spreads over it once, and that version keeps it. The words "✓ Passed" are always beside it. A check that isn't saved never shows it.
- A project's first part, first version and first pass each get one message. It says what was done, never how good a part is.
- **Playful words never touch a result, a limit or a review.**
- With the system's reduced-motion setting, nothing moves.

## Desktop

![Patina's window: a conversation with an agent on the left, a lattice bracket green with patina in the centre, its four passed requirements on the right, and its versions below](assets/window.png)

- **Top:** the project, the four steps (describe, approve, check, save), and one line with what comes next and the button for it
- **Left:** conversation, with tool steps collapsed to one line each, and Claude Code in a second tab
- **Centre:** the part, with section cut, overlays and view controls, and a caption that says which part it is. It stands on a [grid with the origin](#the-part-on-screen)
- **Right:** requirements in plain words with rounded values, which open for the method, the source and the exact number. A second tab has the sizes, and "Make it lighter…", which shows what it tries and what it proposes above the sliders. A third has the shapes to compare. Their plot stands under the part, with a marker shape as well as a colour for each, and the same designs in a table
- **Bottom:** version history, as pictures
- `Ctrl+K` or `Cmd+K` finds everything the window can do

The side columns resize and fold away, with the mouse or the keyboard. On narrow windows the side panels become tabs, and the part stays visible.

A review, and anything else that needs care, takes the whole window, with its buttons always on screen. A dialog hangs from the top, so that nothing moves from under the pointer when it grows.

A simulation's colours take no light from the scene, so a colour on the part is the same colour on the scale beside it.

What changed from the [mock-up](assets/mockup-gui.png):

- v5 shows a green tick while its stress check is failing. **A version may only show a pass when every requirement passes.**
- A failed row links to its location, so clicking it moves the camera to the problem.
- The stress scale changes from rainbow to Inferno.
- Pass changes from bright green to verdigris.
- The top navigation goes away in favour of a project switcher, giving the part more room.

## The part on screen

Decided in [decision 66](decisions.md), for the desktop window and for the part's own window, which a terminal opens:

![The part's own window: a copper bracket with a lattice, cut open at 30 mm, on a grid numbered in millimetres, with arrows for x, y and z at the origin](assets/window-part.png)

- **It looks like the metal part it is,** in a small photo studio: soft shadows on the ground, and darker corners and holes where less light reaches. The light is worked out once for each part and each cut, from 192 directions, so turning the part costs nothing more.
- **Only the light is smoothed, never the shape.** Voxels leave a surface that wobbles a little, which metal shows as ripples. The direction of each triangle is evened out with its neighbours for the light, but not across an edge, and no corner moves.
- **The edges get finer when the part rests.** Then 16 pictures, each moved by less than a pixel, are averaged. After that, nothing is drawn until something changes.
- **A cut shows solid material as solid,** with the slanted lines of an engineering drawing. While the part has a simulation's colours, its face is grey, because nothing was simulated there.
- **The grid is in millimetres,** with numbered lines at 1, 2 or 5 times a power of ten. It lies under the part's lowest point, and never crosses the part: seen from below, the part hides it, and its numbers move to the far edges. The lines through the origin are brighter, and arrows show x, y and z at the origin itself, faintly where the part hides them. For a part far from the origin, the caption says how far it is instead.
- **Its colours are neutral,** not the usual red, green and blue, because red and green are only for results.

## Terminal

![The terminal app: each requirement with its result, and four saved versions](assets/terminal.png)

- Same colours, with a 16-colour fallback
- Below 100 columns, requirements move under the conversation
- The part opens in [a window of its own](#the-part-on-screen) with Ctrl+G. Where none can open, it appears as an image in terminals that support them, and as block characters elsewhere. It never covers the conversation beside it
- Every action has a key and appears in a `Ctrl+K` command menu. A letter alone is never a key, because people type there
- "Leave" comes last in that menu, and asks first

What changed from the [mock-up](assets/mockup-tui.png):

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
