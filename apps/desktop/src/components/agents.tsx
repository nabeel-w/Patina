"use client";

import type { AgentAtWork, ChatModel, Result, ShapeIdea } from "@patina/app-protocol";
import { Button, cn, Dialog, IconButton } from "@patina/ui";
import { CircleAlert, CircleStop, Clock, LoaderCircle, type LucideIcon, Minus, Shapes, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { STEPS } from "@/components/chat-panel.tsx";
import { typedNumber } from "@/lib/typed.ts";
import type { Agents, AgentsApi } from "@/lib/use-agents.ts";

const FIELD = "rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isUsable = (it: ChatModel) => it.model !== "" && !it.unavailable;
type Suggested = Exclude<Result<"agents.suggest">, { problem: string }>;

/**
 * Starts one agent for each shape (#265), in two steps: the model suggests what each should make, and then the person changes
 * that and starts them. They read where everything goes, and the limits, before the agents begin.
 */
export function AgentsDialog({
  api,
  count,
  wishes,
  ready,
  close,
  back,
  settings,
}: {
  api: AgentsApi;
  count: number;
  wishes: string;
  ready: boolean;
  close: () => void;
  back: () => void;
  settings: () => void;
}) {
  const [models, setModels] = useState<ChatModel[]>();
  const [picked, setPicked] = useState("");
  const [limit, setLimit] = useState("");
  const [suggested, setSuggested] = useState<Suggested>();
  const [ideas, setIdeas] = useState<(ShapeIdea & { key: number })[]>([]);
  const [busy, setBusy] = useState<"suggest" | "start">();
  const [problem, setProblem] = useState<string>();
  /** What came after the dialog was closed is for nobody. */
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    api.models().then(
      (found) => {
        if (!live.current) return;
        const usable = found.models.filter(isUsable);
        setModels(usable);
        setPicked((usable.find((it) => it.id === found.last) ?? usable[0])?.id ?? "");
      },
      (error) => live.current && setProblem(messageOf(error)),
    );
    return () => {
      live.current = false;
    };
  }, [api]);

  const model = models?.find((it) => it.id === picked);
  const cost = typedNumber(limit);
  const badLimit = limit.trim() !== "" && !(Number.isFinite(cost) && cost > 0);
  const isEmpty = ideas.some((it) => !it.name.trim() || !it.idea.trim());

  const run = async <T,>(what: "suggest" | "start", ask: () => Promise<T>, then: (answer: T) => void) => {
    setBusy(what);
    setProblem(undefined);
    try {
      const answer = await ask();
      if (live.current) then(answer);
    } catch (error) {
      if (live.current) setProblem(messageOf(error));
    } finally {
      if (live.current) setBusy(undefined);
    }
  };
  const suggest = () =>
    run(
      "suggest",
      () =>
        api.suggest({
          model: picked,
          count,
          wishes,
          ...(model?.priced && limit.trim() ? { maxCostUsd: cost } : {}),
        }),
      (answer) => {
        if ("problem" in answer) return setProblem(answer.problem);
        setSuggested(answer);
        setIdeas(answer.ideas.map((it, key) => ({ ...it, key })));
      },
    );
  const start = () =>
    run(
      "start",
      () => api.start({ team: suggested?.team ?? 0, ideas: ideas.map(({ name, idea }) => ({ name, idea })), wishes }),
      (answer) => (answer.ok ? close() : setProblem(answer.problem)),
    );
  const leave = (go: () => void) => () => {
    // So that a request that nobody waits for doesn't go on costing something.
    if (busy === "suggest") void api.stop().catch(() => undefined);
    go();
  };
  const change = (key: number, to: Partial<ShapeIdea>) =>
    setIdeas((all) => all.map((it) => (it.key === key ? { ...it, ...to } : it)));

  return (
    <Dialog
      title="One agent for each shape"
      close={leave(close)}
      footer={
        <div className="flex flex-col gap-2">
          {problem ? (
            <p role="alert" className="text-sm text-amber">
              ? {problem}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="ghost"
              disabled={busy === "start"}
              onClick={suggested ? () => setSuggested(undefined) : leave(back)}
            >
              Back
            </Button>
            {suggested ? (
              <Button
                variant="primary"
                disabled={!ready || busy !== undefined || isEmpty || !ideas.length}
                onClick={start}
              >
                {busy === "start" ? "Starting…" : `Start ${ideas.length} ${ideas.length === 1 ? "agent" : "agents"}`}
              </Button>
            ) : (
              <Button variant="primary" disabled={!ready || busy !== undefined || !model || badLimit} onClick={suggest}>
                {busy === "suggest" ? "Asking for ideas…" : "Suggest ideas"}
              </Button>
            )}
          </div>
        </div>
      }
    >
      {suggested ? (
        <div className="flex flex-col gap-4 text-sm">
          <p>The model suggests these. Change them as you like: each agent makes one.</p>
          <ol className="flex flex-col gap-3">
            {ideas.map(({ key, name, idea }, index) => (
              <li key={key} className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <input
                    aria-label={`Name of shape ${index + 1}`}
                    className={FIELD}
                    maxLength={60}
                    placeholder="A short name"
                    value={name}
                    onChange={(event) => change(key, { name: event.target.value })}
                  />
                  <textarea
                    aria-label={`Idea for shape ${index + 1}`}
                    className={cn(FIELD, "resize-y")}
                    rows={2}
                    maxLength={300}
                    placeholder="How it carries the load"
                    value={idea}
                    onChange={(event) => change(key, { idea: event.target.value })}
                  />
                </div>
                <IconButton
                  icon={X}
                  size={14}
                  className="size-7"
                  label={`Leave out shape ${index + 1}`}
                  disabled={ideas.length === 1}
                  onClick={() => setIdeas((all) => all.filter((it) => it.key !== key))}
                />
              </li>
            ))}
          </ol>
          <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-ash">
            {suggested.before.map((it) => (
              <li key={it}>{it}</li>
            ))}
            <li>So far: {suggested.spent}.</li>
          </ul>
        </div>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          <p>
            Patina starts {count} agents. Each makes one shape in a copy of your project, without seeing the others.
            Your design and your requirements stay as they are.
          </p>
          {!models && !problem ? <p className="text-ash">Asking which models you can use…</p> : null}
          {models && !models.length ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1">
                No model is ready yet. Patina can&apos;t start your own Claude Code for this, so it needs a key, a
                ChatGPT plan or a model on this computer.
              </p>
              <Button onClick={leave(settings)}>Set up an AI model</Button>
            </div>
          ) : null}
          {models?.length ? (
            <>
              <label className="flex flex-col gap-1">
                The model for all of them
                <select
                  className={FIELD}
                  disabled={busy !== undefined}
                  value={picked}
                  onChange={(event) => setPicked(event.target.value)}
                >
                  {[...new Set(models.map((it) => it.provider))].map((provider) => (
                    <optgroup key={provider} label={provider}>
                      {models
                        .filter((it) => it.provider === provider)
                        .map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.model}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
                {model?.detail ? <span className="text-xs text-ash">{model.detail}</span> : null}
              </label>
              {model?.priced ? (
                <label className="flex items-center gap-2">
                  Stop all of them at US$
                  <input
                    className={cn(FIELD, "w-20 text-right font-mono placeholder:text-ash")}
                    inputMode="decimal"
                    placeholder="none"
                    disabled={busy !== undefined}
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                  />
                </label>
              ) : null}
              <p className="text-xs text-ash">
                First the model suggests an idea for each. For that it gets your requirements, your design and what you
                wrote. You see the ideas and the limits before any agent starts.
              </p>
            </>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

/** "Kept" says that there is a shape to compare, not that it is good, so it has no result's colour. */
const STATUS: Record<AgentAtWork["status"], { icon: LucideIcon; word: string }> = {
  waiting: { icon: Clock, word: "Waiting" },
  working: { icon: LoaderCircle, word: "Working" },
  kept: { icon: Shapes, word: "Kept a shape" },
  none: { icon: Minus, word: "No shape" },
  stopped: { icon: CircleStop, word: "Stopped" },
  failed: { icon: CircleAlert, word: "Didn't work" },
};

function AgentRow({ agent, stop }: { agent: AgentAtWork; stop: () => void }) {
  const { icon: Icon, word } = STATUS[agent.status];
  const isLive = agent.status === "working" || agent.status === "waiting";
  const step = agent.steps.at(-1);
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon
        aria-hidden="true"
        size={14}
        className={cn("mt-1 shrink-0", agent.status === "working" ? "animate-spin text-copper" : "text-ash")}
      />
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer break-words">
          {agent.name}
          <span className="block text-xs text-ash">
            {word}
            {agent.status === "working" && step ? `: ${agent.doing ?? step.title}` : ""}
          </span>
        </summary>
        <div className="mt-1 flex flex-col gap-1 text-xs text-ash">
          <p>{agent.idea}</p>
          <ol className="flex flex-col gap-0.5">
            {agent.steps.map((it, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the same step can come again, and they never change places.
              <li key={index}>
                {it.title}: {STEPS[it.status].word.toLowerCase()}
              </li>
            ))}
          </ol>
          {agent.words ? (
            <p className="break-words">
              <span className="text-bone">Agent: </span>
              {agent.words}
            </p>
          ) : null}
        </div>
      </details>
      {isLive ? (
        <IconButton
          icon={Square}
          size={12}
          className="size-7 [&_svg]:fill-current"
          label={`Stop ${agent.name}`}
          onClick={stop}
        />
      ) : null}
    </li>
  );
}

/** What each agent does now, and how it ended. */
export function AgentsAtWork({ agents }: { agents: Agents }) {
  const { state, stop, clear } = agents;
  if (!state) return null;
  return (
    <section aria-label="Agents at work" className="flex flex-col gap-2 rounded-md border border-seam p-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{state.running ? "Agents at work" : "The agents have ended"}</h3>
        {state.running ? (
          <Button onClick={() => stop()}>Stop all</Button>
        ) : (
          <IconButton icon={X} size={14} className="size-7" label="Close this list" onClick={clear} />
        )}
      </div>
      <ul className="flex flex-col gap-2">
        {state.agents.map((it) => (
          <AgentRow key={it.id} agent={it} stop={() => stop(it.id)} />
        ))}
      </ul>
      {state.agents.map((it) =>
        it.message ? (
          <p key={it.id} className="text-xs break-words text-ash">
            {it.name}: {it.message}
          </p>
        ) : null,
      )}
      <p className="text-xs text-ash">All together: {state.spent}</p>
    </section>
  );
}
