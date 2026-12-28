# @patina/ui

Patina's colours and shared components for its desktop app ([#51](https://github.com/nabeel-w/Patina/issues/51)), from [docs/design.md](../../docs/design.md).

- `tokens.ts` holds the colours, and `theme.css` gives Tailwind the same ones and no others. A test checks that the two match the design document, and that every text colour has a contrast of at least 4.5 to 1 on every surface.
- `ResultBadge` shows a result with an icon, a word and a colour, never the colour alone. The word is the core's.
- `Button` and `Panel` follow [shadcn/ui](https://ui.shadcn.com) (MIT), written here in Patina's colours. Every control shows a rust outline when the keyboard reaches it.
- Animation stops when the system asks for reduced motion.

**Status:** built, and used by [apps/desktop](../../apps/desktop/README.md). Tested with automatic tests and seen in the window on Linux only. Inter and JetBrains Mono aren't bundled yet, so the system's fonts stand in unless they are installed.
