// Looking for a newer Patina (#65). It asks GitHub only when the person said that it may, or pressed the button, and
// installs only after they press Install. The shell downloads the file and checks its signature.
import { useCallback, useEffect, useRef, useState } from "react";

export type ResultsChange = { version: string; text: string };

/** A newer release, as the shell describes it. */
export type Offer = {
  version: string;
  current: string;
  notes: string;
  /** Every release since this copy that changes check results, the newest first. Null when the release doesn't say. */
  results: ResultsChange[] | null;
  /** False on Linux, where Patina only saves the package and the person installs it. */
  installs: boolean;
};

export type UpdatesApi = {
  version(): Promise<string>;
  /** The newer release, or null when this copy is the newest. */
  check(): Promise<Offer | null>;
  /** Installs the release that was offered. Resolves only where Patina doesn't start again, with the saved file. */
  install(version: string): Promise<string>;
  listen(listener: (progress: { received: number; total: number | null }) => void): Promise<() => void>;
};

/** Whether the person lets Patina look by itself, kept in the window's own storage. Null until they say. */
export type Answers = { get(): boolean | null; set(yes: boolean): void };

const KEY = "patina.look-for-updates";
export const storedAnswer: Answers = {
  get: () => {
    try {
      const kept = localStorage.getItem(KEY);
      return kept === null ? null : kept === "yes";
    } catch {
      return null;
    }
  },
  set: (yes) => {
    try {
      localStorage.setItem(KEY, yes ? "yes" : "no");
    } catch {
      // Without storage, Patina asks again next time.
    }
  },
};

export type UpdateState =
  | { step: "idle" }
  | { step: "checking" }
  | { step: "newest" }
  | { step: "offered"; offer: Offer; problem?: string }
  | { step: "installing"; offer: Offer; percent?: number }
  | { step: "saved"; offer: Offer; file: string }
  | { step: "failed"; problem: string };

export type Updates = {
  /** This copy's version, once it is known. */
  version?: string;
  /** A copy built from source has no updates. */
  fromSource: boolean;
  mayLook: boolean | null;
  allow(yes: boolean): void;
  state: UpdateState;
  look(): void;
  install(): void;
  dismiss(): void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useUpdates(api: UpdatesApi | undefined, answers: Answers = storedAnswer): Updates {
  const [version, setVersion] = useState<string>();
  const [mayLook, setMayLook] = useState<boolean | null>(null);
  const [state, setState] = useState<UpdateState>({ step: "idle" });
  const fromSource = version === "0.0.0";
  const looked = useRef(false);

  /** `quiet` is for looking by itself: being offline is nothing to interrupt anyone for. */
  const check = useCallback(
    (quiet: boolean) => {
      if (!api) return;
      setState({ step: "checking" });
      api.check().then(
        (offer) => setState(offer ? { step: "offered", offer } : { step: quiet ? "idle" : "newest" }),
        (error) => setState(quiet ? { step: "idle" } : { step: "failed", problem: messageOf(error) }),
      );
    },
    [api],
  );

  useEffect(() => {
    if (!api) return;
    setMayLook(answers.get());
    api.version().then(setVersion, () => undefined);
    // Once for each start of the window.
  }, [api, answers]);
  useEffect(() => {
    if (!version || fromSource || !mayLook || looked.current) return;
    looked.current = true;
    check(true);
  }, [version, fromSource, mayLook, check]);

  const offer = "offer" in state ? state.offer : undefined;
  const install = useCallback(() => {
    if (!api || !offer) return;
    setState({ step: "installing", offer });
    const listening = api.listen(({ received, total }) =>
      setState((it) =>
        it.step === "installing" && total
          ? { ...it, percent: Math.min(100, Math.round((received / total) * 100)) }
          : it,
      ),
    );
    api
      .install(offer.version)
      .then(
        (file) => setState({ step: "saved", offer, file }),
        (error) => setState({ step: "offered", offer, problem: messageOf(error) }),
      )
      .finally(() => void listening.then((stop) => stop()).catch(() => undefined));
  }, [api, offer]);

  return {
    ...(version ? { version } : {}),
    fromSource,
    mayLook,
    allow: (yes) => {
      answers.set(yes);
      setMayLook(yes);
    },
    state,
    look: () => check(false),
    install,
    dismiss: () => setState({ step: "idle" }),
  };
}
