"use client";

import type { Choice, Decided, ReviewList, ReviewLook } from "@patina/app-protocol";
import { Button, Panel } from "@patina/ui";
import { useCallback, useEffect, useRef, useState } from "react";

export type ReviewApi = {
  list(): Promise<ReviewList>;
  look(id: number): Promise<ReviewLook>;
  decide(id: number, choice: Choice): Promise<Decided>;
  /**
   * The window's own Approve (decision 35): the shell writes the approval itself, never the core. Resolves with what
   * was done, or fails with why nothing was approved.
   */
  approve?(target: string, textHash: string): Promise<string>;
};

const LABEL: Record<Choice, string> = { reject: "Reject", skip: "Skip" };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A message after a step, in crimson as an alert when it failed. */
function Said({ said }: { said?: { text: string; failed: boolean } }) {
  if (!said?.text) return null;
  return said.failed ? (
    <p role="alert" className="mb-2 text-sm text-crimson">
      {said.text}
    </p>
  ) : (
    <p role="status" className="mb-2 text-sm text-ash">
      {said.text}
    </p>
  );
}

/**
 * What waits for the person: proposals from agents, their own edits, and a requirements.yaml changed outside Patina.
 * They can approve, reject or skip each here. Approving is done only in this window, for now (decision 35): the shell
 * writes it itself, because anything with a shell could reach the core that this window talks to.
 */
export function ReviewPanel({ waiting, api, ready = true }: { waiting: number; api: ReviewApi; ready?: boolean }) {
  const [list, setList] = useState<ReviewList>();
  const [at, setAt] = useState(0);
  const [look, setLook] = useState<ReviewLook>();
  const [said, setSaid] = useState<{ text: string; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const start = useCallback(async () => {
    setSaid(undefined);
    setAt(0);
    setLook(undefined);
    try {
      setList(await api.list());
    } catch (error) {
      setSaid({ text: messageOf(error), failed: true });
    }
  }, [api]);

  const steps = list && "steps" in list ? list.steps : [];
  const step = steps[at];

  useEffect(() => {
    if (!step) return;
    let current = true;
    api.look(step.id).then(
      (it) => current && setLook(it),
      (error) => current && setSaid({ text: messageOf(error), failed: true }),
    );
    return () => {
      current = false;
    };
  }, [api, step]);

  const decide = async (choice: Choice | "approve") => {
    if (!step) return;
    setBusy(true);
    try {
      if (choice === "approve") {
        if (!look?.approve || !api.approve) return;
        const done = await api.approve(look.approve.target, look.approve.textHash);
        const after = list && "steps" in list ? ` ${list.afterApproval}` : "";
        setSaid({ text: `✓ ${done}${after}`, failed: false });
      } else {
        const decided = await api.decide(step.id, choice);
        setSaid({ text: decided.message, failed: decided.failed });
      }
      setLook(undefined);
      setAt((it) => it + 1);
      // The buttons go with the step, so the keyboard moves on with it.
      requestAnimationFrame(() => heading.current?.focus());
    } catch (error) {
      setSaid({ text: messageOf(error), failed: true });
    } finally {
      setBusy(false);
    }
  };

  // Skip is always offered, so that a step that can't be decided here, or can't be shown, never stops the review.
  const choices: Choice[] = look?.choices.length ? look.choices : ["skip"];
  return (
    <Panel
      title={waiting ? `Review (${waiting} waiting)` : "Review"}
      actions={
        <Button variant={waiting && !list ? "primary" : "ghost"} disabled={!ready} onClick={() => void start()}>
          {list ? "Start again" : "Start review"}
        </Button>
      }
    >
      <Said said={said} />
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
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
            {step.title}
          </h3>
          <pre className="max-h-96 overflow-auto rounded-md bg-slag p-2 font-mono text-xs whitespace-pre-wrap text-bone">
            {look?.text ?? "Loading…"}
          </pre>
          <div className="flex flex-wrap gap-2">
            {look?.approve && api.approve ? (
              <Button variant="primary" disabled={busy || !ready} onClick={() => void decide("approve")}>
                Approve
              </Button>
            ) : null}
            {choices.map((choice) => (
              <Button key={choice} disabled={busy || !ready} onClick={() => void decide(choice)}>
                {LABEL[choice]}
              </Button>
            ))}
          </div>
          {look?.approve && api.approve ? (
            <p className="text-xs text-ash">
              Approving is done only here, in Patina&apos;s window. It stops a Patina command or an agent&apos;s tools
              from approving, but not a program on this computer set on cheating, which could edit the files itself.
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
