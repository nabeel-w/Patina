"use client";

import type { Defaults, SettingsView } from "@patina/app-protocol";
import { Button, cn, Panel, Tabs, tabPanel } from "@patina/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { AccountStep, TerminalBridge } from "@/lib/terminal.ts";
import type { Updates } from "@/lib/updates.ts";
import { TerminalPanel } from "./terminal-panel.tsx";
import { UpdatesPanel } from "./updates.tsx";

export type SettingsApi = {
  read(): Promise<SettingsView>;
  saveDefaults(defaults: Defaults): Promise<{ ok: true } | { ok: false; problem: string }>;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What each account step is called above its terminal, and what to do there. */
export function stepText(step: AccountStep, label = (provider: string) => provider): { title: string; intro: string } {
  if (step.startsWith("keys-set:"))
    return {
      title: `Keep a key for ${label(step.slice("keys-set:".length))}`,
      intro:
        "Patina asks for the key below and doesn't show what you type. It goes straight to this computer's keychain.",
    };
  if (step.startsWith("keys-remove:"))
    return {
      title: `Remove the key for ${label(step.slice("keys-remove:".length))}`,
      intro: "Patina removes it from the keychain.",
    };
  if (step === "chatgpt-sign-in")
    return {
      title: "Sign in with ChatGPT",
      intro: "Patina opens OpenAI's sign-in in your browser. Follow the steps there, then come back here.",
    };
  if (step === "chatgpt-sign-out") return { title: "Sign out of ChatGPT", intro: "Patina forgets the sign-in." };
  return {
    title: "Disconnect Claude Code",
    intro:
      "Patina takes its tools out of Claude Code for this project. Your Claude Code and its sign-in stay as they are.",
  };
}

function Row({ name, state, children }: { name: string; state: string; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b border-seam py-2 last:border-b-0">
      <span>
        <span className="font-medium">{name}</span>
        <span className="ml-2 text-sm text-ash">{state}</span>
      </span>
      <span className="flex gap-2">{children}</span>
    </li>
  );
}

/** A number field for one default, empty when the person leaves it to Patina. */
function NumberField({
  id,
  label,
  value,
  placeholder,
  step,
  set,
}: {
  id: string;
  label: string;
  value: number | undefined;
  placeholder: number;
  step: number;
  set: (value: number | undefined) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-ash" htmlFor={id}>
      {label}
      <input
        id={id}
        type="number"
        step={step}
        className="rounded-md border border-seam bg-slag px-2 py-1 font-mono text-sm text-bone placeholder:text-ash"
        value={value ?? ""}
        placeholder={String(placeholder)}
        onChange={(event) => set(event.target.value === "" ? undefined : Number(event.target.value))}
      />
    </label>
  );
}

type Have = "claude" | "chatgpt" | "key" | "local" | "none";
const HAVE: { id: Have; label: string }[] = [
  { id: "claude", label: "A Claude plan" },
  { id: "chatgpt", label: "A ChatGPT plan" },
  { id: "key", label: "An API key" },
  { id: "local", label: "A model on this computer" },
  { id: "none", label: "None of these yet" },
];

/** What is set up already, so that the settings open on it, or on the first way otherwise. */
export function whatYouHave(view: SettingsView): Have {
  if (view.claude.installed) return "claude";
  if (view.chatgpt.signedIn) return "chatgpt";
  if (view.keys.some((it) => it.kept)) return "key";
  if (view.local.models.length) return "local";
  return "none";
}

/** Which of those ways an account step belongs to, so that its terminal shows only there. */
const wayOf = (step: AccountStep): Have =>
  step.startsWith("keys-") ? "key" : step.startsWith("chatgpt-") ? "chatgpt" : "claude";

type SettingsTab = "models" | "projects" | "updates";

/**
 * Settings (#58, #235): the ways to a model, asked as "what do you have?", and the person's own defaults for new
 * projects. A key or a sign-in is only ever typed into Patina's own command, in a terminal here: the page passes the
 * keystrokes on as for any terminal and keeps nothing, and the core that the page talks to never sees them, and only
 * learns whether a key is kept. Each project's patina.yaml still sets its own limits, and a version still passes only
 * when checked at 0.25 mm or finer (decision 23).
 */
export function SettingsPanel({
  api,
  terminal,
  ready,
  updates,
  model,
  useClaude,
  useChat,
}: {
  api: SettingsApi;
  terminal: TerminalBridge;
  ready: boolean;
  updates?: Updates;
  /** The model that the conversation uses now. */
  model?: string;
  /** Goes to Claude Code's terminal, and to the conversation. */
  useClaude: () => void;
  useChat: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>("models");
  const [view, setView] = useState<SettingsView>();
  const [have, setHave] = useState<Have>();
  const [problem, setProblem] = useState<string>();
  const [step, setStep] = useState<AccountStep>();
  const [draft, setDraft] = useState<Defaults>({});
  const [said, setSaid] = useState<{ text: string; failed: boolean }>();

  const reload = useCallback(
    () =>
      api.read().then(
        (it) => {
          setView(it);
          setHave((before) => before ?? whatYouHave(it));
          setDraft(it.defaults);
          setProblem(undefined);
        },
        (error) => setProblem(`Patina couldn't read the settings. ${messageOf(error)}`),
      ),
    [api],
  );
  useEffect(() => void reload(), [reload]);

  const run = (it: AccountStep) => {
    setSaid(undefined);
    setStep(it);
  };
  // The step's terminal is below the lists, so it is brought into view, where the person types.
  const stepPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (step) stepPanel.current?.scrollIntoView?.({ block: "nearest" });
  }, [step]);
  const labelOf = (provider: string) => view?.keys.find((it) => it.provider === provider)?.label ?? provider;

  const save = async () => {
    setSaid(undefined);
    try {
      const answer = await api.saveDefaults(draft);
      if (answer.ok) {
        setSaid({ text: "Saved. Projects that Patina makes, such as the example, start with these.", failed: false });
        await reload();
      } else setSaid({ text: answer.problem, failed: true });
    } catch (error) {
      setSaid({ text: messageOf(error), failed: true });
    }
  };

  /** What to know and press for the way that is chosen. */
  const way = (view: SettingsView): ReactNode => {
    if (have === "claude")
      return (
        <>
          <p>
            Patina works inside your own Claude Code, on the plan you pay for already. Patina never sees that sign-in.
          </p>
          <ul>
            <Row
              name="Claude Code"
              state={
                !view.claude.installed
                  ? "Not installed. Install it from claude.com/claude-code, sign in to it, then come back here."
                  : view.claude.connected
                    ? "Connected to this project"
                    : "Installed. Patina connects it when you start it."
              }
            >
              {view.claude.connected ? (
                <Button variant="ghost" disabled={!ready} onClick={() => run("claude-disconnect")}>
                  Disconnect
                </Button>
              ) : null}
              {view.claude.installed ? <Button onClick={useClaude}>Go to Claude Code</Button> : null}
            </Row>
          </ul>
        </>
      );
    if (have === "chatgpt")
      return (
        <>
          <p>Patina&apos;s own agent uses the plan you pay for already. You sign in at OpenAI, in your browser.</p>
          <ul>
            <Row name="ChatGPT plan" state={view.chatgpt.signedIn ? "Signed in" : "Not signed in"}>
              <Button
                variant={view.chatgpt.signedIn ? "ghost" : "secondary"}
                disabled={!ready}
                onClick={() => run(view.chatgpt.signedIn ? "chatgpt-sign-out" : "chatgpt-sign-in")}
              >
                {view.chatgpt.signedIn ? "Sign out" : "Sign in"}
              </Button>
              {view.chatgpt.signedIn ? <Button onClick={useChat}>Go to the chat</Button> : null}
            </Row>
          </ul>
          <p className="text-ash">
            If you would rather use the Codex app, type <code className="font-mono">patina agent codex</code> in a
            terminal.
          </p>
        </>
      );
    if (have === "key")
      return (
        <>
          <p>
            Patina&apos;s own agent uses your key, and the company charges your account for each reply. You can set a
            limit when you choose the model. Keys stay in this computer&apos;s keychain.
          </p>
          <ul>
            {view.keys.map((key) => (
              <Row key={key.provider} name={key.label} state={key.kept ? "Kept in the keychain" : "No key"}>
                <Button
                  variant={key.kept ? "ghost" : "secondary"}
                  disabled={!ready}
                  onClick={() => run(`keys-set:${key.provider}`)}
                >
                  {key.kept ? "Replace" : "Add a key"}
                </Button>
                {key.kept ? (
                  <Button variant="ghost" disabled={!ready} onClick={() => run(`keys-remove:${key.provider}`)}>
                    Remove
                  </Button>
                ) : null}
              </Row>
            ))}
          </ul>
        </>
      );
    if (have === "local")
      return (
        <>
          <p>
            Free, and nothing you write leaves this computer. Small models make more mistakes, so choose &quot;Building
            blocks only&quot; when you start to talk.
          </p>
          <p>
            {view.local.reachable
              ? view.local.models.length
                ? `Ollama is running at ${view.local.url}, with ${view.local.models.join(", ")}.`
                : `Ollama is running at ${view.local.url}, with no models yet. Type "ollama pull qwen3" in a terminal to get one.`
              : `Ollama isn't running at ${view.local.url}. Install it from ollama.com and start it, then look again.`}
          </p>
          <span className="flex gap-2">
            <Button disabled={!ready} onClick={() => void reload()}>
              Look again
            </Button>
            {view.local.models.length ? <Button onClick={useChat}>Go to the chat</Button> : null}
          </span>
        </>
      );
    return (
      <>
        <p>
          You need no AI to check a part, change its sizes and save it. The example project works as it is. To design
          your own part, one of these gets you started:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>To pay nothing: a model on this computer, with Ollama.</li>
          <li>If you pay for Claude or ChatGPT already: use that plan.</li>
          <li>To pay only for what you use: an API key, with a limit you set.</li>
        </ul>
      </>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <Tabs
        name="settings"
        label="Settings"
        tabs={[
          { id: "models", label: "AI models" },
          { id: "projects", label: "New projects" },
          ...(updates ? [{ id: "updates" as const, label: "Updates" }] : []),
        ]}
        value={tab}
        change={setTab}
      />
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      {view && !view.keychain ? (
        <p role="alert" className="text-sm text-amber">
          Patina couldn&apos;t read this computer&apos;s keychain, so it can&apos;t keep keys, sign-ins or defaults.
          Check that the keychain is unlocked, then open the settings again.
        </p>
      ) : null}
      {!view && !problem && tab !== "updates" ? (
        <p className="text-sm text-ash">
          Reading the settings… If your computer asks about its keychain, that is Patina looking for its own entries.
        </p>
      ) : null}
      <div {...tabPanel("settings", "models")} hidden={tab !== "models"} className="flex flex-col gap-3">
        {view ? (
          <>
            {model ? (
              <p className="text-sm">
                <span className="text-ash">In use in the chat:</span> <span className="font-mono">{model}</span>
              </p>
            ) : null}
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">What do you have?</legend>
              <div className="flex flex-wrap gap-2">
                {HAVE.map(({ id, label }) => (
                  <label
                    key={id}
                    className={cn(
                      "cursor-pointer rounded-md border px-3 py-1.5 text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-rust",
                      have === id ? "border-copper bg-slag text-bone" : "border-seam text-ash hover:text-bone",
                    )}
                  >
                    <input
                      type="radio"
                      name="have"
                      className="sr-only"
                      checked={have === id}
                      onChange={() => setHave(id)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-col items-start gap-3 text-sm [&>ul]:w-full">{way(view)}</div>
          </>
        ) : null}
        {step ? (
          <div ref={stepPanel} hidden={have !== wayOf(step)}>
            <Panel title={stepText(step, labelOf).title}>
              <div className="flex h-72 flex-col">
                <TerminalPanel
                  key={step}
                  kind={step}
                  bridge={terminal}
                  intro={stepText(step, labelOf).intro}
                  startLabel="Start"
                  ready={ready}
                  autoStart
                  ended={() => void reload()}
                />
              </div>
            </Panel>
          </div>
        ) : null}
      </div>
      <div {...tabPanel("settings", "projects")} hidden={tab !== "projects"}>
        {view ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <p className="text-sm text-ash">
              Projects that Patina makes, such as the example, start with these. Leave a field empty to use
              Patina&apos;s own. Each project&apos;s patina.yaml can still set its own limits. A version passes only
              when it is checked at 0.25 mm or finer, whatever the voxel size here.
            </p>
            <label className="flex flex-col gap-1 text-xs text-ash" htmlFor="default-material">
              Material
              <select
                id="default-material"
                className="rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone"
                value={draft.material ?? ""}
                onChange={(event) =>
                  setDraft(({ material: _, ...rest }) =>
                    event.target.value ? { ...rest, material: event.target.value } : rest,
                  )
                }
              >
                <option value="">None: choose one for each part</option>
                {view.materials.map((it) => (
                  <option key={it} value={it}>
                    {it}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <NumberField
                id="default-voxel"
                label="Voxel size to start from (mm)"
                value={draft.voxelMm}
                placeholder={view.builtIn.voxelMm}
                step={0.05}
                set={(voxelMm) =>
                  setDraft(({ voxelMm: _, ...rest }) => (voxelMm === undefined ? rest : { ...rest, voxelMm }))
                }
              />
              <NumberField
                id="default-time"
                label="Time limit for a build (s)"
                value={draft.timeSeconds}
                placeholder={view.builtIn.timeSeconds}
                step={1}
                set={(timeSeconds) =>
                  setDraft(({ timeSeconds: _, ...rest }) =>
                    timeSeconds === undefined ? rest : { ...rest, timeSeconds },
                  )
                }
              />
              <NumberField
                id="default-memory"
                label="Memory limit (MB)"
                value={draft.memoryMb}
                placeholder={view.builtIn.memoryMb}
                step={256}
                set={(memoryMb) =>
                  setDraft(({ memoryMb: _, ...rest }) => (memoryMb === undefined ? rest : { ...rest, memoryMb }))
                }
              />
            </div>
            {said ? (
              <p
                role={said.failed ? "alert" : "status"}
                className={`text-sm ${said.failed ? "text-crimson" : "text-ash"}`}
              >
                {said.text}
              </p>
            ) : null}
            <div>
              <Button variant="primary" type="submit" disabled={!ready || !view.keychain}>
                Save the defaults
              </Button>
            </div>
          </form>
        ) : null}
      </div>
      {updates ? (
        <div {...tabPanel("settings", "updates")} hidden={tab !== "updates"}>
          <UpdatesPanel updates={updates} />
        </div>
      ) : null}
    </div>
  );
}
