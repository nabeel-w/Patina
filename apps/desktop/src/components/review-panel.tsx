"use client";

import type { Choice, Decided, ReviewList, ReviewLook } from "@patina/app-protocol";
import { Button, Panel } from "@patina/ui";
import { useCallback, useEffect, useState } from "react";

export type ReviewApi = {
  list(): Promise<ReviewList>;
  look(id: number): Promise<ReviewLook>;
  decide(id: number, choice: Choice): Promise<Decided>;
};

const LABEL: Record<Choice, string> = { reject: "Reject", skip: "Skip" };

/**
 * What waits for the person: proposals from agents, their own edits, and a requirements.yaml changed outside Patina.
 * They can reject or skip each here. Approving is done in a terminal, with "patina review" (decision 33), because
 * anything with a shell could reach the core that this window talks to.
 */
export function ReviewPanel({ waiting, api }: { waiting: number; api: ReviewApi }) {
  const [list, setList] = useState<ReviewList>();
  const [at, setAt] = useState(0);
  const [look, setLook] = useState<ReviewLook>();
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState(false);

  const start = useCallback(async () => {
    setSaid(undefined);
    setAt(0);
    setLook(undefined);
    setList(await api.list());
  }, [api]);

  const steps = list && "steps" in list ? list.steps : [];
  const step = steps[at];

  useEffect(() => {
    if (!step) return;
    let current = true;
    api.look(step.id).then(
      (it) => current && setLook(it),
      (error) => current && setSaid(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      current = false;
    };
  }, [api, step]);

  const decide = async (choice: Choice) => {
    if (!step) return;
    setBusy(true);
    try {
      const decided = await api.decide(step.id, choice);
      setSaid(decided.message);
      setLook(undefined);
      setAt((it) => it + 1);
    } catch (error) {
      setSaid(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title={waiting ? `Review (${waiting} waiting)` : "Review"}
      actions={
        <Button variant={waiting && !list ? "primary" : "ghost"} onClick={() => void start()}>
          {list ? "Start again" : "Start review"}
        </Button>
      }
    >
      {said ? (
        <p role="status" className="mb-2 text-sm text-ash">
          {said}
        </p>
      ) : null}
      {!list ? (
        <p className="text-sm text-ash">
          {waiting ? "Changes to the requirements wait for you." : "Nothing waits for you."}
        </p>
      ) : "problem" in list ? (
        <p role="alert" className="text-sm text-amber">
          {list.problem}
        </p>
      ) : !step ? (
        <p className="text-sm text-ash">{steps.length ? "That was the last one." : "Nothing waits for you."}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{step.title}</h3>
          <pre className="max-h-96 overflow-auto rounded-md bg-slag p-2 font-mono text-xs whitespace-pre-wrap text-bone">
            {look?.text ?? "Loading…"}
          </pre>
          <div className="flex flex-wrap gap-2">
            {(look?.choices ?? []).map((choice) => (
              <Button key={choice} disabled={busy} onClick={() => void decide(choice)}>
                {LABEL[choice]}
              </Button>
            ))}
          </div>
          <p className="text-xs text-ash">To approve it, run "patina review" in a terminal in the project folder.</p>
        </div>
      )}
    </Panel>
  );
}
