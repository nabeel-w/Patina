// The agents that the desktop window starts, one for each shape (#265). The window names a model from the list, never a key
// or an address, and gets the whole state each time that it changes.
import { type Idea, OLLAMA_URL, type SharedBudget } from "@patina/agent";
import type { AgentsState } from "@patina/app-protocol";
import { type ChatDeps, forWindow } from "./app-chat.ts";
import { printable } from "./build.ts";
import { pickedFrom } from "./chat.ts";
import { openTeam, type Running, removeLeftCopies, startAgents, suggestIdeas, type Team } from "./shape-agents.ts";

/** Steps follow each other quickly, so the window hears of them at most this often. */
const CHANGED_MS = 150;

const wordsOf = (error: unknown) => printable(forWindow(error instanceof Error ? error.message : String(error)));

export function agentsFor(
  project: string,
  send: (state: AgentsState) => void,
  chatDeps: Pick<ChatDeps, "secrets" | "model" | "core" | "localUrl"> & { sandbox?: () => Promise<string | undefined> },
) {
  const { localUrl, ...deps } = chatDeps;
  let team: { id: number; it: Team } | undefined;
  let count = 0;
  let asking: AbortController | undefined;
  let running: Running | undefined;
  let isStarting = false;
  let closed = false;
  /** What the ideas have cost since agents last started, whichever the person went on with. */
  let spent: SharedBudget | undefined;
  // The window may have been closed while agents worked, which leaves no time to remove their folders.
  void removeLeftCopies();

  let latest: AgentsState | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (latest && !closed) send(latest);
    latest = undefined;
  };
  const say = (state: AgentsState) => {
    const agents = state.agents.map((it) =>
      it.message === undefined ? it : { ...it, message: forWindow(it.message) },
    );
    latest = { ...state, agents };
    if (!state.running) flush();
    else timer ??= setTimeout(flush, CHANGED_MS);
  };
  const isBusy = () => running !== undefined || isStarting;
  const BUSY = "The agents from before are still working. Stop them, or wait for them.";

  return {
    async suggest(asked: { model: string; count: number; wishes: string; maxCostUsd?: number | undefined }) {
      const picked = pickedFrom(asked.model);
      if (!picked) return { problem: "That isn't a model Patina can open. Choose one from the list." };
      if (isBusy()) return { problem: BUSY };
      asking?.abort();
      const mine = new AbortController();
      asking = mine;
      try {
        const { provider, model } = picked;
        const { maxCostUsd } = asked;
        const url = localUrl ?? OLLAMA_URL;
        const it = await openTeam(
          { project, provider, model, url, thinking: undefined, count: asked.count, maxCostUsd },
          deps,
          spent,
        );
        // At once, so that a request that fails or is stopped counts too.
        spent = it.budget;
        mine.signal.throwIfAborted();
        const ideas = await suggestIdeas(it, asked.wishes, mine.signal);
        mine.signal.throwIfAborted();
        team = { id: ++count, it };
        // The person can still write the missing ones.
        const all = [...ideas, ...Array.from({ length: asked.count - ideas.length }, () => ({ name: "", idea: "" }))];
        return { team: team.id, ideas: all, before: it.before.map((line) => printable(line)), spent: it.spent() };
      } catch (error) {
        return { problem: mine.signal.aborted ? "Stopped, as you asked." : wordsOf(error) };
      } finally {
        if (asking === mine) asking = undefined;
      }
    },

    async start(id: number, ideas: readonly Idea[], wishes: string) {
      if (isBusy()) return { ok: false as const, problem: BUSY };
      if (team?.id !== id || closed)
        return {
          ok: false as const,
          problem: "Patina has other ideas meanwhile, so nothing started. Ask for ideas again.",
        };
      // At once, so that a second click can't start them twice.
      isStarting = true;
      try {
        const started = await startAgents(team.it, ideas, wishes, deps, say);
        running = started;
        team = undefined;
        spent = undefined;
        void started.done.finally(() => {
          if (running === started) running = undefined;
        });
        if (closed) started.stop();
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, problem: wordsOf(error) };
      } finally {
        isStarting = false;
      }
    },

    stop(agent?: number) {
      if (agent === undefined) asking?.abort();
      running?.stop(agent);
    },

    /** Ends a request for ideas, when nobody is there any more to read them. */
    stopAsking: () => asking?.abort(),

    /** Waits for the agents to end, so that none of their folders or builds is left behind. */
    async close() {
      closed = true;
      clearTimeout(timer);
      asking?.abort();
      running?.stop();
      await running?.done;
    },
  };
}
