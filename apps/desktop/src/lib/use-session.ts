// Connects a window to its core for as long as the window is open.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { type Bridge, type CoreEvent, type CoreState, Session } from "./session.ts";

/** `bridge` and `status` must stay the same ones. `status` gives the core's last start or stop. */
export function useSession(
  bridge: Bridge,
  status: () => Promise<CoreEvent | null>,
): { session: Session; state: CoreState } {
  const session = useMemo(() => new Session(bridge), [bridge]);
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  useEffect(() => {
    let gone = false;
    void session.connect().then(async () => {
      // The core may have started, or stopped, before the window listened.
      const last = await status().catch(() => null);
      if (!gone) session.resume(last);
    });
    return () => {
      gone = true;
      session.disconnect();
    };
  }, [session, status]);
  return { session, state };
}
