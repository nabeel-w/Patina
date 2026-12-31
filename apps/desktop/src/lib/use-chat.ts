// The conversation with Patina's agent, as the window holds it (decision 45). Every word of Patina's own comes from the
// core. What the model writes stays marked as the agent's.
import type { ChatEvent, ChatItem, ChatOpened, Params, Result } from "@patina/app-protocol";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

export type ChatApi = {
  models: () => Promise<Result<"chat.models">>;
  open: (asked: Params<"chat.open">) => Promise<ChatOpened>;
  send: (session: number, text: string, shapes?: number) => Promise<Result<"chat.send">>;
  concerns: (session: number) => Promise<Result<"chat.concerns">>;
  stop: (session: number) => Promise<unknown>;
  sessions: () => Promise<Result<"chat.sessions">>;
  onChat: (listener: (event: ChatEvent) => void) => () => void;
};

export type Shown = ChatItem & {
  key: number;
  /** What the running step is doing now, and when it began. */
  progress?: string;
  since?: number;
};
export type Talk = { items: Shown[]; words: string; running: boolean; spent: string };
export const EMPTY: Talk = { items: [], words: "", running: false, spent: "" };

type Action =
  | { type: "opened"; items: ChatItem[]; spent: string }
  | { type: "sent"; text?: string }
  | { type: "refused"; problem: string }
  | { type: "event"; event: ChatEvent["event"]; now: number };

let keys = 0;
const add = (items: Shown[], item: ChatItem, more: Partial<Shown> = {}): Shown[] => [
  ...items,
  { ...item, ...more, key: ++keys } as Shown,
];

/** The last step, if it is still running, changed. */
function changeStep(items: Shown[], change: Partial<Extract<Shown, { kind: "step" }>>): Shown[] {
  const at = items.findLastIndex((it) => it.kind === "step" && it.status === "running");
  return at < 0 ? items : items.map((it, index) => (index === at ? ({ ...it, ...change } as Shown) : it));
}

export function talk(state: Talk, action: Action): Talk {
  if (action.type === "opened")
    return { ...EMPTY, items: action.items.reduce((all, it) => add(all, it), [] as Shown[]), spent: action.spent };
  if (action.type === "sent")
    return {
      ...state,
      running: true,
      words: "",
      items: action.text === undefined ? state.items : add(state.items, { kind: "you", text: action.text }),
    };
  if (action.type === "refused")
    return { ...state, running: false, items: add(state.items, { kind: "patina", text: action.problem }) };
  const { event, now } = action;
  if (event.type === "words") return { ...state, words: state.words + event.text };
  if (event.type === "item")
    return {
      ...state,
      words: "",
      items: add(state.items, event.item, event.item.kind === "step" ? { since: now } : {}),
    };
  if (event.type === "progress") return { ...state, items: changeStep(state.items, { progress: event.text }) };
  if (event.type === "stepped")
    return {
      ...state,
      items: changeStep(state.items, { status: event.status, result: event.result, progress: undefined }),
    };
  // A reply that was cut off is kept, because the person has already read it.
  let items = state.words ? add(state.items, { kind: "agent", text: state.words }) : state.items;
  items = items.map((it) => (it.kind === "step" && it.status === "running" ? { ...it, status: "stopped" } : it));
  if (event.message) items = add(items, { kind: "patina", text: event.message });
  return { items, words: "", running: false, spent: event.spent };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
type Opened = Exclude<ChatOpened, { problem: string }>;

/** `core` changes when the core starts again, which ends the conversation there. It is then opened again. */
export function useChat(api: ChatApi, ready: boolean, core: number) {
  const [state, dispatch] = useReducer(talk, EMPTY);
  const [opened, setOpened] = useState<Opened>();
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string>();
  const asked = useRef<Params<"chat.open">>(undefined);
  const session = useRef<number>(undefined);
  session.current = opened?.session;

  useEffect(
    () =>
      api.onChat(({ session: from, event }) => {
        if (from === session.current) dispatch({ type: "event", event, now: Date.now() });
      }),
    [api],
  );

  const open = useCallback(
    async (wanted: Params<"chat.open">) => {
      setOpening(true);
      setProblem(undefined);
      try {
        const answer = await api.open(wanted);
        if ("problem" in answer) {
          setProblem(answer.problem);
          return false;
        }
        asked.current = { ...wanted, session: answer.session };
        session.current = answer.session;
        setOpened(answer);
        dispatch({ type: "opened", items: answer.items, spent: answer.spent });
        return true;
      } catch (error) {
        setProblem(messageOf(error));
        return false;
      } finally {
        setOpening(false);
      }
    },
    [api],
  );

  /** Goes on with a saved conversation, or a new one, with the model that is open. */
  const reopen = useCallback(
    async (wanted: number | undefined) => {
      if (!asked.current) return false;
      const { session: _, ...rest } = asked.current;
      return open(wanted === undefined ? rest : { ...rest, session: wanted });
    },
    [open],
  );

  const known = useRef(core);
  useEffect(() => {
    if (!ready || known.current === core) return;
    known.current = core;
    const again = asked.current;
    if (!again) return;
    void open(again).then((ok) => {
      if (!ok) setOpened(undefined);
    });
  }, [ready, core, open]);

  const ask = useCallback(async (work: (session: number) => Promise<Result<"chat.send">>, text?: string) => {
    const mine = session.current;
    if (mine === undefined) return;
    dispatch({ type: "sent", ...(text === undefined ? {} : { text }) });
    try {
      const answer = await work(mine);
      if (!answer.ok) dispatch({ type: "refused", problem: answer.problem });
    } catch (error) {
      dispatch({ type: "refused", problem: messageOf(error) });
    }
  }, []);
  const send = useCallback(
    (text: string, shapes?: number) =>
      ask((mine) => (shapes === undefined ? api.send(mine, text) : api.send(mine, text, shapes)), text),
    [api, ask],
  );
  const concerns = useCallback(() => ask(api.concerns), [api, ask]);
  const stop = useCallback(() => {
    if (session.current !== undefined) void api.stop(session.current).catch(() => undefined);
  }, [api]);

  return useMemo(
    // The one that puts blocks together has fewer tools.
    () => ({
      ...state,
      guided: asked.current?.guided === true,
      opened,
      opening,
      problem,
      open,
      reopen,
      send,
      concerns,
      stop,
    }),
    [state, opened, opening, problem, open, reopen, send, concerns, stop],
  );
}
export type Chat = ReturnType<typeof useChat>;
