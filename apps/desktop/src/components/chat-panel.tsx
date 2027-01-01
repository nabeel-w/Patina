"use client";

import type { ChatModel, Params, Result } from "@patina/app-protocol";
import { Button, cn, Dialog, IconButton } from "@patina/ui";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  History,
  LoaderCircle,
  MessageCircleQuestion,
  Plus,
  SendHorizontal,
  Square,
} from "lucide-react";
import { Fragment, type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { typedNumber } from "@/lib/typed.ts";
import type { Chat, ChatApi, Shown } from "@/lib/use-chat.ts";
import { when } from "@/lib/when.ts";
import { Markdown } from "./markdown.tsx";

/** Starting points to click. Each says what a good request says: what it is for, a size, and a load. */
export const SAMPLES = [
  "A wall bracket for a shelf 200 mm deep that holds 5 kg",
  "A hook for a 25 mm rail, for a bag of 3 kg",
  "A phone stand that prints without supports",
];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How long a step has run, so that a slow build never looks stuck. */
function Seconds({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return seconds >= 2 ? <span className="font-mono">{seconds} s</span> : null;
}

export const STEPS = {
  running: { icon: LoaderCircle, word: "Working" },
  done: { icon: Check, word: "Done" },
  failed: { icon: CircleAlert, word: "Didn't work" },
  stopped: { icon: CircleStop, word: "Stopped" },
} as const;

/** A tool the agent used, on one line. "Done" is about the step, not the part, so it has no result's colour. */
function Step({ step }: { step: Extract<Shown, { kind: "step" }> }) {
  const { icon: Icon, word } = STEPS[step.status];
  const line = (
    <>
      <Icon
        aria-hidden="true"
        size={14}
        className={cn("shrink-0", step.status === "running" ? "animate-spin text-copper" : "text-ash")}
      />
      <span className="sr-only">{word}: </span>
      <span className="text-bone">{step.title}</span>
      {step.status === "failed" ? <span>didn&apos;t work</span> : null}
      {step.progress ? <span className="truncate">{step.progress}</span> : null}
      {step.status === "running" && step.since ? <Seconds since={step.since} /> : null}
    </>
  );
  const row = "flex min-w-0 items-center gap-2 text-xs text-ash";
  if (!step.asked && !step.result) return <p className={row}>{line}</p>;
  return (
    <details>
      <summary className={cn(row, "list-none [&::-webkit-details-marker]:hidden hover:text-bone")}>{line}</summary>
      <div className="mt-1 ml-5 flex flex-col gap-1">
        {[step.asked, step.result].map((text, index) =>
          text ? (
            <pre
              // biome-ignore lint/suspicious/noArrayIndexKey: always the question, then the answer.
              key={index}
              className="max-h-60 overflow-auto rounded-md bg-soot p-2 font-mono text-xs whitespace-pre-wrap text-ash"
            >
              {text}
            </pre>
          ) : null,
        )}
      </div>
    </details>
  );
}

function Item({ item }: { item: Shown }) {
  if (item.kind === "step") return <Step step={item} />;
  if (item.kind === "you")
    return (
      <div className="ml-8 self-end rounded-md bg-slag px-3 py-2 text-sm break-words whitespace-pre-wrap">
        <span className="sr-only">You: </span>
        {item.text}
      </div>
    );
  if (item.kind === "patina")
    return (
      <p className="border-l-2 border-copper pl-3 text-xs whitespace-pre-wrap text-ash">
        <span className="font-medium text-bone">Patina: </span>
        {item.text}
      </p>
    );
  return (
    <div className="text-sm">
      <p className="mb-0.5 text-xs text-ash">{item.kind === "reviewer" ? "A second look, only an opinion" : "Agent"}</p>
      <Markdown text={item.text} />
    </div>
  );
}

/** The models to talk to, with what each would mean for the person's money and words. */
function ModelDialog({
  api,
  chat,
  close,
  settings,
  claude,
}: {
  api: ChatApi;
  chat: Chat;
  close: () => void;
  settings: () => void;
  claude: () => void;
}) {
  const [found, setFound] = useState<Result<"chat.models">>();
  const [problem, setProblem] = useState<string>();
  const [find, setFind] = useState("");
  const [picked, setPicked] = useState<string>();
  const [guided, setGuided] = useState(false);
  const [limit, setLimit] = useState("");
  useEffect(() => {
    let live = true;
    api.models().then(
      (it) => {
        if (!live) return;
        setFound(it);
        const usable = it.models.filter((model) => model.model && !model.unavailable);
        // The one used last, or the only one there is.
        const last = usable.find((model) => model.id === it.last) ?? (usable.length === 1 ? usable[0] : undefined);
        setPicked(last?.id);
      },
      (error) => live && setProblem(messageOf(error)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const groups = useMemo(() => {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    const all = new Map<string, ChatModel[]>();
    for (const it of found?.models ?? []) {
      if (!words.every((word) => `${it.provider} ${it.model}`.toLowerCase().includes(word))) continue;
      all.set(it.provider, [...(all.get(it.provider) ?? []), it]);
    }
    const usable = (it: ChatModel) => it.model !== "" && !it.unavailable;
    return {
      ready: [...all].filter(([, models]) => models.some(usable)),
      // Each once, with its reason, however many models it would have.
      waiting: [...all].flatMap(([provider, models]) => {
        const reason = models.some(usable) ? undefined : models.find((it) => it.unavailable)?.unavailable;
        return reason === undefined ? [] : [{ provider, reason }];
      }),
    };
  }, [found, find]);
  const model = found?.models.find((it) => it.id === picked);
  const cost = typedNumber(limit);
  const badLimit = limit.trim() !== "" && !(Number.isFinite(cost) && cost > 0);
  const some = found?.models.some((it) => it.model && !it.unavailable);

  const start = async () => {
    if (!model) return;
    const asked: Params<"chat.open"> = {
      model: model.id,
      guided,
      ...(model.priced && limit.trim() ? { maxCostUsd: cost } : {}),
    };
    if (await chat.open(asked)) close();
  };

  return (
    <Dialog
      title="Who do you want to design with?"
      close={close}
      footer={
        <div className="flex flex-col gap-2">
          {problem || chat.problem ? (
            <p role="alert" className="text-sm text-crimson">
              {problem ?? chat.problem}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-ash">
            <span className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  className="accent-copper"
                  checked={guided}
                  onChange={(event) => setGuided(event.target.checked)}
                />
                Building blocks only, for a small model
              </label>
              {model?.priced ? (
                <label className="flex items-center gap-1.5">
                  Stop at US$
                  <input
                    className="w-16 rounded-md border border-seam bg-slag px-1.5 py-0.5 text-right font-mono text-bone placeholder:text-ash"
                    inputMode="decimal"
                    placeholder="none"
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                  />
                </label>
              ) : null}
            </span>
            <Button
              // Until a model is ready, setting one up is the one main action.
              variant={found && !some ? "secondary" : "primary"}
              disabled={!model || chat.opening || badLimit}
              onClick={() => void start()}
            >
              {chat.opening ? "Opening…" : "Start talking"}
            </Button>
          </div>
        </div>
      }
    >
      {!found && !problem ? <p className="text-sm text-ash">Asking which models you can use…</p> : null}
      {found && !some ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="min-w-0 flex-1">
            No model is ready yet. You can use a plan you have, a key, or a free model on this computer. Or use your own
            Claude Code, which has its own tab and its own sign-in.
          </p>
          <Button
            onClick={() => {
              close();
              claude();
            }}
          >
            Use Claude Code
          </Button>
        </div>
      ) : null}
      {(found?.models.filter((it) => it.model && !it.unavailable).length ?? 0) > 8 ? (
        <input
          aria-label="Find a model"
          placeholder="Find a model"
          className="mb-3 w-full rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone placeholder:text-ash"
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
      ) : null}
      {groups.ready.map(([provider, models]) => (
        <fieldset key={provider} className="mb-4">
          <legend className="mb-1 text-xs font-medium text-ash">{provider}</legend>
          {models.map((it) =>
            it.model ? (
              <label
                key={it.id}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm",
                  it.unavailable ? "opacity-60" : "cursor-pointer hover:bg-slag",
                  picked === it.id && "bg-slag",
                )}
              >
                <input
                  type="radio"
                  name="model"
                  className="mt-1 accent-copper"
                  disabled={Boolean(it.unavailable)}
                  checked={picked === it.id}
                  onChange={() => setPicked(it.id)}
                />
                <span className="min-w-0">
                  <span className="block font-mono break-words">{it.model}</span>
                  <span className="block text-xs text-ash">{it.unavailable ?? it.detail}</span>
                </span>
              </label>
            ) : (
              <p key={it.id} className="px-2 text-xs text-ash">
                {it.unavailable ?? it.detail}
              </p>
            ),
          )}
        </fieldset>
      ))}
      {groups.waiting.length ? (
        <section aria-label="Not set up yet" className="flex flex-col gap-2 border-t border-seam pt-3 first:border-t-0">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">Not set up yet</h3>
            <Button
              variant={some ? "secondary" : "primary"}
              onClick={() => {
                close();
                settings();
              }}
            >
              Set up an AI model
            </Button>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            {groups.waiting.map(({ provider, reason }) => (
              <Fragment key={provider}>
                <dt className="text-bone">{provider}</dt>
                <dd className="text-ash">{reason}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      ) : null}
    </Dialog>
  );
}

export type ChatHandle = { focus(): void };

/**
 * The conversation with Patina's own agent (decision 45). It has only Patina's tools, so it can suggest requirements
 * and build and check parts, and can't approve, decide a result or save a version.
 */
export function ChatPanel({
  api,
  chat,
  ready,
  settings,
  claude,
  handle,
}: {
  api: ChatApi;
  chat: Chat;
  ready: boolean;
  settings: () => void;
  /** Goes to the person's own Claude Code, beside this. */
  claude: () => void;
  handle?: Ref<ChatHandle>;
}) {
  const [text, setText] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [earlier, setEarlier] = useState<Result<"chat.sessions">["sessions"]>();
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Whether the person is at the end, so that new words are followed only when they are reading there. */
  const following = useRef(true);
  const { opened, items, words, running } = chat;

  useImperativeHandle(handle, () => ({
    focus: () => (opened ? box.current?.focus() : setChoosing(true)),
  }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: anything new in the conversation moves its end.
  useEffect(() => {
    const element = list.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [items, words, running, opened]);

  // After the list of models has gone, and has given the focus back to where it was, the person can type at once.
  const chose = useRef(false);
  useEffect(() => {
    if (chose.current && !choosing) box.current?.focus();
    chose.current = choosing;
  }, [choosing]);

  // The box grows with what is typed, up to a third of the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text decides the height.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight + 2, 160)}px`;
  }, [text]);

  const canSend = ready && Boolean(opened) && !running && text.trim() !== "";
  const send = () => {
    if (!canSend) return;
    following.current = true;
    void chat.send(text.trim());
    setText("");
  };
  const openEarlier = async () => {
    try {
      setEarlier((await api.sessions()).sessions);
    } catch {
      setEarlier([]);
    }
  };

  return (
    <div className="absolute inset-0 flex flex-col">
      <div
        ref={list}
        role="log"
        aria-label="Conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard.
        tabIndex={0}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          following.current = scrollHeight - scrollTop - clientHeight < 40;
        }}
        className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
      >
        {!items.length && !words ? (
          <div className="my-auto flex flex-col gap-3 text-sm">
            <p className="text-base font-semibold">What shall we make?</p>
            <p className="text-ash">
              Say what the part is for, how big it is and what it has to hold. The agent suggests requirements for you
              to approve, then writes the model. Patina&apos;s checks decide whether it passes, not the agent.
            </p>
            <ul className="flex flex-col gap-1.5">
              {SAMPLES.map((sample) => (
                <li key={sample}>
                  <button
                    type="button"
                    className="w-full rounded-md border border-seam px-3 py-2 text-left text-sm text-bone transition-colors hover:border-copper hover:bg-slag"
                    onClick={() => {
                      setText(sample);
                      if (opened) box.current?.focus();
                      else setChoosing(true);
                    }}
                  >
                    {sample}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {opened && !items.length ? (
          <ul className="flex flex-col gap-1 rounded-md bg-slag p-3 text-xs text-ash">
            {opened.goes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
        {items.map((item) => (
          <Item key={item.key} item={item} />
        ))}
        {words ? <Item item={{ key: -1, kind: "agent", text: words }} /> : null}
        {running && !words && items.at(-1)?.kind !== "step" ? (
          <p role="status" className="flex items-center gap-2 text-xs text-ash">
            <LoaderCircle aria-hidden="true" size={14} className="animate-spin text-copper" />
            Thinking it over…
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 border-t border-seam p-2">
        {chat.problem && !choosing ? (
          <p role="alert" className="text-xs text-crimson">
            {chat.problem}
          </p>
        ) : null}
        {opened ? (
          <div className="flex items-end gap-1 rounded-md border border-seam bg-slag p-1 focus-within:border-ash">
            <textarea
              ref={box}
              rows={1}
              aria-label="Message to the agent"
              placeholder={running ? "The agent is working…" : "Describe the part, or what to change"}
              className="min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-bone outline-none placeholder:text-ash"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                // While an input method is choosing a character, Enter belongs to it. WebKit, on a Mac, says so only with
                // the key code 229.
                if (event.key !== "Enter" || event.shiftKey) return;
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                send();
              }}
            />
            {running ? (
              <IconButton icon={Square} label="Stop the agent" className="text-bone" onClick={chat.stop} />
            ) : (
              <IconButton
                icon={SendHorizontal}
                label="Send (Enter)"
                className="enabled:text-rust"
                disabled={!canSend}
                onClick={send}
              />
            )}
          </div>
        ) : (
          <Button disabled={!ready || chat.opening} onClick={() => setChoosing(true)}>
            {chat.opening ? "Opening…" : "Choose who to design with"}
          </Button>
        )}
        <div className="flex items-center justify-between gap-2 text-xs text-ash">
          {opened ? (
            <button
              type="button"
              className="flex min-w-0 items-center gap-1 rounded-md hover:text-bone disabled:opacity-60"
              disabled={!ready || running}
              title={`${opened.goes.join("\n")}\n\nPress to choose another model.`}
              onClick={() => setChoosing(true)}
            >
              <span className="truncate font-mono">{opened.model}</span>
              <ChevronDown aria-hidden="true" size={12} className="shrink-0" />
            </button>
          ) : (
            <span />
          )}
          <span className="flex shrink-0 items-center gap-1">
            {opened ? <span title="What this conversation has used">{chat.spent}</span> : null}
            {opened && items.length ? (
              <IconButton
                icon={MessageCircleQuestion}
                size={14}
                className="size-7"
                label="Ask for a second look at what could be missing"
                disabled={!ready || running}
                onClick={() => void chat.concerns()}
              />
            ) : null}
            {opened && items.length ? (
              <IconButton
                icon={Plus}
                size={14}
                className="size-7"
                label="New conversation"
                disabled={!ready || running}
                onClick={() => void chat.reopen(undefined)}
              />
            ) : null}
            <IconButton
              icon={History}
              size={14}
              className="size-7"
              label="Earlier conversations"
              disabled={!ready || running}
              onClick={() => void openEarlier()}
            />
          </span>
        </div>
      </div>
      {choosing ? (
        <ModelDialog api={api} chat={chat} settings={settings} claude={claude} close={() => setChoosing(false)} />
      ) : null}
      {earlier ? (
        <Dialog title="Earlier conversations" size="small" close={() => setEarlier(undefined)}>
          {earlier.length ? (
            <ul className="flex flex-col gap-1">
              {earlier.map((it) => (
                <li key={it.id}>
                  <EarlierButton chat={chat} session={it} done={() => setEarlier(undefined)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ash">There are none in this project yet.</p>
          )}
          {chat.problem ? (
            <p role="alert" className="mt-2 text-sm text-crimson">
              {chat.problem}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}

/** Goes on with a saved conversation, with the model that is open now. */
function EarlierButton({
  chat,
  session,
  done,
}: {
  chat: Chat;
  session: Result<"chat.sessions">["sessions"][number];
  done: () => void;
}) {
  return (
    <button
      type="button"
      disabled={!chat.opened || chat.opening}
      title={chat.opened ? undefined : "Choose a model first. The conversation goes on with it."}
      className="w-full rounded-md px-2 py-1.5 text-left hover:bg-slag disabled:cursor-not-allowed disabled:opacity-60"
      onClick={() => void chat.reopen(session.id).then((ok) => ok && done())}
    >
      <span className="block truncate text-sm">{session.title}</span>
      <span className="block truncate text-xs text-ash">
        {[when(session.at), session.model, `${session.messages} messages`].filter(Boolean).join(" · ")}
      </span>
    </button>
  );
}
