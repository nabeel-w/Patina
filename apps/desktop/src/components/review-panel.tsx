"use client";

import type { Choice, Decided, ReviewChange, ReviewList, ReviewLook } from "@patina/app-protocol";
import { Button, cn, Dialog } from "@patina/ui";
import { CircleHelp, FileCheck, TrendingDown, TrendingUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { keysOf } from "@/lib/keys.ts";
import { exactly } from "@/lib/when.ts";

export type ReviewApi = {
  list(): Promise<ReviewList>;
  look(id: number): Promise<ReviewLook>;
  decide(id: number, choice: Choice): Promise<Decided>;
  /**
   * The window's own Approve (decision 36): the shell writes the approval itself, never the core. Resolves with what
   * was done, or fails with why nothing was approved.
   */
  approve?(target: string, textHash: string): Promise<string>;
};

const LABEL: Record<Choice, string> = { reject: "Reject", skip: "Skip" };
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What a change does to the part's chances, in a word and a shape. No result's colour, because it isn't a result. */
const DIRECTIONS = {
  looser: { word: "Easier", why: "A part passes this more easily than before.", icon: TrendingDown },
  stricter: { word: "Stricter", why: "A part passes this less easily than before.", icon: TrendingUp },
  unclear: { word: "Unclear", why: "Patina can't tell whether this is easier or harder to pass.", icon: CircleHelp },
} as const;

function Changes({ changes }: { changes: ReviewChange[] }) {
  if (!changes.length) return <p className="text-sm text-ash">Only comments or layout change.</p>;
  const keys = keysOf(changes, (it) => it.description);
  return (
    <ul className="flex flex-col">
      {changes.map(({ direction, description }, index) => {
        const { word, why, icon: Icon } = direction ? DIRECTIONS[direction] : {};
        return (
          <li key={keys[index]} className="flex items-start gap-3 border-b border-seam py-2 last:border-b-0">
            {word && Icon ? (
              <span className="flex w-20 shrink-0 items-center gap-1 text-xs text-copper" title={why}>
                <Icon aria-hidden="true" size={14} />
                {word}
              </span>
            ) : null}
            <span className="min-w-0 text-sm break-words">{description}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** One change that waits, in parts: what it changes beside the whole file it would make. */
function Look({ look }: { look: ReviewLook }) {
  const { parts, text } = look;
  if (!parts)
    return (
      <pre className="h-full overflow-auto p-4 font-mono text-xs whitespace-pre-wrap text-bone">
        {text || "Loading…"}
      </pre>
    );
  const { by, reason, at, about, changes, file } = parts;
  return (
    <div className="grid h-full grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:grid-rows-1">
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard. */}
      <section aria-label="What changes" tabIndex={0} className="relative flex flex-col gap-4 overflow-y-auto p-4">
        {by ? (
          <div>
            <p className="text-xs text-ash" title={at ? exactly(at) : undefined}>
              Suggested by {by}, who gives this reason:
            </p>
            <blockquote className="mt-1 border-l-2 border-seam pl-3 text-sm break-words">{reason}</blockquote>
          </div>
        ) : null}
        {about.map((it) => (
          <p key={it} className="text-sm text-amber">
            {it}
          </p>
        ))}
        {changes ? (
          <div>
            <h3 className="mb-1 text-sm font-semibold">{by ? "What changes" : "What it asks for"}</h3>
            <Changes changes={changes} />
          </div>
        ) : (
          <p className="text-sm">Patina can&apos;t tell what changed, so read the whole file before you approve it.</p>
        )}
        <div className="rounded-md bg-slag p-3 text-sm">
          <p className="font-medium">Ask yourself</p>
          <ul className="mt-1 list-disc pl-5 text-ash">
            <li>Is each number what I meant, in the unit I meant?</li>
            <li>Is a load missing, or in the wrong place?</li>
            <li>What does the part need that no check here looks at?</li>
          </ul>
        </div>
      </section>
      <section
        aria-label="The whole file"
        className="flex min-h-0 flex-col border-t border-seam bg-soot md:border-t-0 md:border-l"
      >
        <h3 className="border-b border-seam px-4 py-2 text-xs text-ash">requirements.yaml, as it would be</h3>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard. */}
        <pre tabIndex={0} className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs whitespace-pre-wrap text-bone">
          {file}
        </pre>
      </section>
    </div>
  );
}

/**
 * What waits for the person, over the whole window: proposals from agents, their own edits, and a requirements.yaml
 * changed outside Patina. They approve, reject or skip each. Approving is done only in this window, for now (decision
 * 36): the shell writes it itself, because anything with a shell could reach the core that this window talks to.
 */
export function ReviewDialog({
  api,
  close,
  ready = true,
  next,
}: {
  api: ReviewApi;
  close: () => void;
  ready?: boolean;
  /** Offered once something was approved and nothing is left, such as checking the part. */
  next?: { label: string; go: () => void };
}) {
  const [list, setList] = useState<ReviewList>();
  const [at, setAt] = useState(0);
  const [look, setLook] = useState<ReviewLook>();
  const [said, setSaid] = useState<{ text: string; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const heading = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let live = true;
    api.list().then(
      (it) => live && setList(it),
      (error) => live && setSaid({ text: messageOf(error), failed: true }),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const steps = list && "steps" in list ? list.steps : [];
  const step = steps[at];

  useEffect(() => {
    if (!step) return;
    let live = true;
    api.look(step.id).then(
      (it) => live && setLook(it),
      (error) => live && setSaid({ text: messageOf(error), failed: true }),
    );
    return () => {
      live = false;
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
        setApproved(true);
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
  const choices: Choice[] = look?.choices.length ? [...look.choices].reverse() : ["skip"];
  const canApprove = Boolean(look?.approve && api.approve);
  return (
    <Dialog
      size="full"
      scroll={false}
      title="Review"
      close={close}
      footer={
        <div className="flex flex-col gap-2">
          {said?.text && step ? (
            <p
              role={said.failed ? "alert" : "status"}
              className={cn("max-h-24 overflow-y-auto text-sm", said.failed ? "text-crimson" : "text-bone")}
            >
              {said.text}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-xl min-w-0 flex-1 text-xs text-ash">
              {canApprove
                ? "Approving is done only here, in Patina's window. It stops a Patina command or an agent's tools from approving, but not a program on this computer set on cheating, which could edit the files itself."
                : null}
            </p>
            <span className="flex gap-2">
              {step ? (
                <>
                  {choices.map((choice) => (
                    <Button key={choice} disabled={busy || !ready} onClick={() => void decide(choice)}>
                      {LABEL[choice]}
                    </Button>
                  ))}
                  {canApprove ? (
                    <Button variant="primary" disabled={busy || !ready} onClick={() => void decide("approve")}>
                      Approve
                    </Button>
                  ) : null}
                </>
              ) : (
                <>
                  <Button variant={approved && next ? "ghost" : "primary"} onClick={close}>
                    Back to the part
                  </Button>
                  {approved && next ? (
                    <Button
                      variant="primary"
                      disabled={!ready}
                      onClick={() => {
                        close();
                        next.go();
                      }}
                    >
                      {next.label}
                    </Button>
                  ) : null}
                </>
              )}
            </span>
          </div>
        </div>
      }
    >
      <div className="flex h-full flex-col">
        <p ref={heading} tabIndex={-1} className="border-b border-seam px-4 py-2 text-sm font-medium">
          {step
            ? step.title
            : list && "problem" in list
              ? list.problem
              : steps.length
                ? "That was the last one."
                : list
                  ? "Nothing waits for you."
                  : "Looking for what waits…"}
        </p>
        <div className="min-h-0 flex-1">
          {step ? (
            <Look look={look ?? { text: "", choices: [] }} />
          ) : said?.text ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center">
              {approved ? <FileCheck aria-hidden="true" size={40} strokeWidth={1.5} className="text-copper" /> : null}
              <p
                role={said.failed ? "alert" : "status"}
                className={cn("max-w-md text-sm", said.failed ? "text-crimson" : "text-bone")}
              >
                {said.text}
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
