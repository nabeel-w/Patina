// The agents that Patina started, one for each shape (#265), as the core last said they are.
import type { AgentsState, Params, Result } from "@patina/app-protocol";
import { useCallback, useEffect, useMemo, useState } from "react";

export type AgentsApi = {
  models: () => Promise<Result<"chat.models">>;
  suggest: (asked: Params<"agents.suggest">) => Promise<Result<"agents.suggest">>;
  start: (asked: Params<"agents.start">) => Promise<Result<"agents.start">>;
  stop: (agent?: number) => Promise<unknown>;
  onAgents: (listener: (state: AgentsState) => void) => () => void;
};

/** `core` counts how often the core started again, which ends the agents. */
export function useAgents(api: AgentsApi, core: number) {
  const [state, setState] = useState<AgentsState>();
  useEffect(() => api.onAgents(setState), [api]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `core` is the signal.
  useEffect(() => setState(undefined), [core]);
  const stop = useCallback(
    (agent?: number): void => {
      api.stop(agent).catch(() => undefined);
    },
    [api],
  );
  const clear = useCallback((): void => setState((it) => (it?.running ? it : undefined)), []);
  /** Changes when one of them keeps a shape. */
  const kept = state?.agents.map((it) => it.shape ?? 0).join(",") ?? "";
  return useMemo(() => ({ state, stop, clear, kept }), [state, stop, clear, kept]);
}
export type Agents = ReturnType<typeof useAgents>;
