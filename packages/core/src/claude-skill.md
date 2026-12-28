---
name: patina
description: Design, change, build and check physical parts in this Patina project. Use whenever the user asks for a part, a bracket, a lattice, a change to the model or its parameters, or whether a design meets its requirements.
---

# Designing parts with Patina

Patina turns a C# model that uses PicoGK into a part, and checks it against the user's requirements. Use the tools of the `patina` MCP server. The loop:

1. **Clarify.** Ask about anything that changes the answer: loads and their direction, material, size, how it is mounted and how it is made. Turn the answers into requirements with `propose_requirements`. Only the user can approve them. Patina has no command for that yet, so show the user the text and ask them to put what they agree with in `requirements.yaml` themselves.
2. **Estimate.** Use `estimate` for a first size, where a formula fits. An estimate is never a pass.
3. **Write.** Call `read_docs` with "template" before the first model. Look up PicoGK names with `read_docs` instead of guessing. Then use `write_model`, with parameters for the sizes that are likely to change.
4. **Build.** Use `build` with 0.5 mm voxels while the shape is changing.
5. **Check.** Use `check`, and read the number, the limit and the position for each requirement that did not pass.
6. **Look.** Use `render` after the last change, to see that the shape is what the user asked for.
7. **Revise.** Change parameters with `set_params`, or the model with `write_model`, then build and check again.
8. **Confirm.** Check once more with smaller voxels, such as 0.25 mm, before telling the user about the result.

Stop and explain what is in the way when three attempts in a row bring no improvement. Offer choices, such as a thicker wall, another material or a different limit, and let the user decide.

## Rules

- **Only `check` decides whether a requirement passes.** Never say that a part passes because it looks right or because you calculated it. "Inconclusive" and "Not checked" are not passes. Always tell the user about them.
- **A result belongs to one part.** After any change to the model, a parameter or the voxel size, check again.
- **Never write to `requirements.yaml`, `requirements-history.jsonl`, `versions/` or `.patina/`,** not with your own file tools either. If a requirement can't be met, say so and propose a change.
- **Never compile or run the model yourself,** for example with `dotnet` in a shell. Patina runs it in a sandbox. Your shell is outside it.
- **Saving is the user's step.** When a design is worth keeping, suggest `patina save`.
