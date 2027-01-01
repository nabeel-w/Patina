"use client";

import { askForShapes, MOST_ASKED_SHAPES } from "@patina/app-protocol";
import { Button, Dialog, IconButton } from "@patina/ui";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { AgentsAtWork } from "@/components/agents.tsx";
import { Marker } from "@/components/explore-panel.tsx";
import { type ExploreForm, exploreFrom, FIRST_FORM } from "@/lib/explore.ts";
import type { Agents } from "@/lib/use-agents.ts";
import type { Chat } from "@/lib/use-chat.ts";
import type { Design } from "@/lib/use-design.ts";
import type { ShapesState } from "@/lib/use-shapes.ts";

const FIELD = "rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone";

/**
 * Asks an agent for several shapes. In Patina's chat it sends the words. For the person's own Claude Code it only copies them,
 * because Patina never types into that terminal.
 */
export function AskShapesDialog({
  first,
  chat,
  ready,
  close,
  toChat,
  toClaude,
  toAgents,
  agentsWork,
}: {
  /** What it starts with, so that nothing typed is lost on the way back. */
  first: { count: number; wishes: string };
  chat: Pick<Chat, "opened" | "running" | "guided" | "send">;
  ready: boolean;
  close: () => void;
  toChat: () => void;
  toClaude: () => void;
  /** Goes on to one agent for each shape (#265), which Patina starts itself. */
  toAgents: (count: number, wishes: string) => void;
  /** Whether such agents are working already. */
  agentsWork: boolean;
}) {
  const [count, setCount] = useState(first.count);
  const [wishes, setWishes] = useState(first.wishes);
  const [problem, setProblem] = useState<string>();
  const words = askForShapes(count, wishes);
  const cant = !chat.opened
    ? "To ask in Patina's chat, choose an AI model there first."
    : chat.guided
      ? "The model that is open in Patina's chat only puts building blocks together, so it can't do this. Open one without that, or use Claude Code."
      : chat.running
        ? "The agent in Patina's chat is still working."
        : undefined;
  const send = () => {
    void chat.send(words, count);
    toChat();
    close();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(words);
      toClaude();
      close();
    } catch {
      setProblem("Patina couldn't copy it. Select the words above and copy them yourself.");
    }
  };
  return (
    <Dialog
      title="Ask for shapes"
      close={close}
      footer={
        <div className="flex flex-col gap-2">
          {problem ? (
            <p role="alert" className="text-sm text-amber">
              ? {problem}
            </p>
          ) : null}
          {cant ? <p className="text-xs text-ash">{cant}</p> : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button onClick={() => void copy()}>Copy for Claude Code</Button>
            <Button disabled={!ready || agentsWork} onClick={() => toAgents(count, wishes)}>
              One agent for each…
            </Button>
            <Button variant="primary" disabled={!ready || cant !== undefined} onClick={send}>
              Send to Patina&apos;s agent
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p>
          The agent writes and checks each shape, and keeps it here. That uses your AI model, once for each shape or
          more. Comparing them afterwards doesn&apos;t. With one agent for each shape, they don&apos;t influence each
          other, and together they cost more.
        </p>
        <label className="flex items-center gap-2">
          How many
          <select className={FIELD} value={count} onChange={(event) => setCount(Number(event.target.value))}>
            {Array.from({ length: MOST_ASKED_SHAPES - 1 }, (_, index) => index + 2).map((it) => (
              <option key={it} value={it}>
                {it}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          What matters to you, if anything
          <textarea
            className={`${FIELD} resize-y`}
            rows={2}
            maxLength={2_000}
            placeholder="Such as: printed without supports, or one of them with a lattice"
            value={wishes}
            onChange={(event) => setWishes(event.target.value)}
          />
        </label>
        <div>
          <p className="mb-1 text-xs text-ash">The agent gets these words:</p>
          <p className="rounded-md bg-soot p-2 text-xs select-text">{words}</p>
        </div>
      </div>
    </Dialog>
  );
}

/** The shapes that can be compared, and the start of a comparison (#79). It changes nothing in the project. */
export function ShapesPanel({
  state,
  design,
  agents,
  ready,
  ask,
}: {
  state: ShapesState;
  design: Design;
  agents: Agents;
  ready: boolean;
  /** Opens the dialog that asks an agent for more. */
  ask: () => void;
}) {
  const [form, setForm] = useState<ExploreForm>(FIRST_FORM);
  const [problem, setProblem] = useState<string>();
  const { shapes, ticked } = state;
  const running = design.status?.running === true;
  const start = () => {
    const asked = exploreFrom(form, ticked);
    if ("problem" in asked) return setProblem(asked.problem);
    // The number that was compared last, unless the requirements changed since.
    const goal = state.outdated ? undefined : state.exploration?.plot?.goal;
    const explore = { ...asked.explore, ...(goal ? { goal: { check: goal.check, index: goal.index } } : {}) };
    state.begin(explore);
    void design.start("explore", undefined, undefined, undefined, { explore });
  };
  if (!shapes)
    return (
      <div className="flex flex-col gap-4">
        <AgentsAtWork agents={agents} />
        <p className="text-sm text-ash">{state.problem ?? "Reading the shapes…"}</p>
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      <AgentsAtWork agents={agents} />
      <p className="text-xs text-ash">
        See what a stiffer or a lighter part costs, and which shape is better where. Patina tries sizes of each one,
        without any AI. Your project stays as it is until you use a design.
      </p>
      {shapes.length ? (
        <ul className="flex flex-col gap-3">
          {shapes.map((it) => {
            const id = `shape-${it.id}`;
            return (
              <li key={it.id} className="flex items-start gap-2 text-sm">
                <input
                  id={id}
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-copper"
                  disabled={running}
                  checked={ticked.includes(it.id)}
                  onChange={(event) => {
                    setProblem(undefined);
                    state.tick(it.id, event.target.checked);
                  }}
                />
                <label htmlFor={id} className="min-w-0 flex-1 break-words">
                  <span className="flex items-center gap-1.5">
                    <Marker shape={it.id} />
                    {it.id === 0 ? "Your design as it is now" : it.name}
                  </span>
                  {it.idea ? <span className="block text-xs text-ash">{it.idea}</span> : null}
                </label>
                {it.id === 0 ? null : (
                  <IconButton
                    icon={Trash2}
                    size={14}
                    className="size-7"
                    label={`Take away ${it.name}`}
                    disabled={!ready || running}
                    onClick={() => state.remove(it.id)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {shapes.some((it) => it.id !== 0) ? null : (
        <p className="text-sm text-ash">
          {shapes.length
            ? "There is only your own design so far. Ask an agent for others to compare it with."
            : "There are none yet. Ask an agent for a few, and it keeps them here."}
        </p>
      )}
      <Button className="self-start" disabled={!ready} onClick={ask}>
        Ask for shapes…
      </Button>
      {shapes.length ? (
        <>
          <div className="flex flex-col gap-2 text-xs text-ash">
            {(["trials", "minutes"] as const).map((field) => (
              <label key={field} className="flex items-center justify-between gap-2">
                {field === "trials" ? "Designs to try, at most" : "Minutes, at most"}
                <input
                  className={`${FIELD} w-20 text-right font-mono`}
                  inputMode="decimal"
                  disabled={running}
                  value={form[field]}
                  onChange={(event) => {
                    setProblem(undefined);
                    setForm({ ...form, [field]: event.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          {problem ? (
            <p role="alert" className="text-sm text-amber">
              ? {problem}
            </p>
          ) : null}
          <Button className="self-start" disabled={!ready || running} onClick={start}>
            Compare shapes
          </Button>
        </>
      ) : null}
      {state.problem ? (
        <p role="alert" className="text-sm text-amber">
          ? {state.problem}
        </p>
      ) : null}
      <p className="text-xs text-ash">
        Shapes are kept only on this computer. Save a version of the one you choose, to keep it for good.
      </p>
    </div>
  );
}
