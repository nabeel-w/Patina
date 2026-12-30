"use client";

import type { GuideStep, ProjectView } from "@patina/app-protocol";
import { Button, cn } from "@patina/ui";
import { Check, LoaderCircle, X } from "lucide-react";
import type { WorkStatus } from "@/lib/use-design.ts";

const NAMES: Record<GuideStep["step"], string> = {
  describe: "Describe",
  approve: "Approve",
  check: "Check",
  save: "Save",
};

/** The four steps from an idea to a saved version, as the core sees them. A tick means done, not passed. */
export function Steps({ guide, go }: { guide: GuideStep[]; go: (step: GuideStep["step"]) => void }) {
  return (
    <ol aria-label="Steps" className="flex items-center">
      {guide.map(({ step, state, text }, index) => (
        <li key={step} aria-current={state === "now" ? "step" : undefined} className="flex items-center">
          {index ? <span aria-hidden="true" className="h-px w-3 bg-seam lg:w-6" /> : null}
          <button
            type="button"
            title={text}
            onClick={() => go(step)}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-slag",
              state === "now" ? "font-semibold text-bone" : "text-ash",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-5 items-center justify-center rounded-full border font-mono",
                state === "now" ? "border-copper text-copper" : "border-seam",
                state === "done" && "bg-slag text-bone",
              )}
            >
              {state === "done" ? <Check size={12} /> : index + 1}
            </span>
            {NAMES[step]}
            <span className="sr-only">{state === "done" ? ", done" : state === "now" ? ", now" : ", later"}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

export type NextActions = {
  describe: () => void;
  review: () => void;
  /** Goes to the agent the person uses, to ask for the part. */
  agent: () => void;
  check: () => void;
  save: () => void;
  sizes: () => void;
  share: () => void;
};

/** What to press next, for where the project is. The first is the window's one main button. */
export function nextFor(view: ProjectView, act: NextActions): { label: string; go: () => void }[] {
  const now = view.guide.find((it) => it.state === "now")?.step;
  if (now === "describe") return [{ label: "Start in the chat", go: act.describe }];
  if (now === "approve")
    return [{ label: view.waiting > 1 ? `Read them (${view.waiting})` : "Read it over", go: act.review }];
  if (now === "check" && view.noModel) return [{ label: "Ask the agent", go: act.agent }];
  if (now === "check") return [{ label: "Check the part", go: act.check }];
  if (now === "save")
    return view.standing?.mark === "pass"
      ? [{ label: "Save a version", go: act.save }]
      : view.standing?.mark === "doubt"
        ? [
            { label: "Save a version", go: act.save },
            { label: "Change a size", go: act.sizes },
          ]
        : [
            { label: "Change a size", go: act.sizes },
            { label: "Save it as it is", go: act.save },
          ];
  const share = { label: "Export or report…", go: act.share };
  return view.versions[0]?.mark === "pass" ? [share] : [share, { label: "Change a size", go: act.sizes }];
}

/**
 * One line that always says what comes next, or what is running now. The words are the core's, and so is the order of
 * the steps, so a playful window never changes what a result means.
 */
export function NextStep({
  view,
  act,
  status,
  ready,
  stop,
  dismiss,
  finer,
}: {
  view: ProjectView;
  act: NextActions;
  status?: WorkStatus;
  ready: boolean;
  stop: () => void;
  dismiss: () => void;
  /** Checks with finer voxels, if the project's are coarser. Offered after a check that they could help with. */
  finer?: { voxelMm: number; go: () => void } | undefined;
}) {
  const now = view.guide.find((it) => it.state === "now");
  const buttons = nextFor(view, act);
  return (
    <section aria-label="What comes next" className="border-b border-seam bg-iron">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-1.5">
        {status?.running ? (
          <>
            <p role="status" className="flex items-center gap-2 text-sm">
              <LoaderCircle aria-hidden="true" size={16} className="shrink-0 animate-spin text-copper" />
              {status.text}
            </p>
            <Button onClick={stop}>Stop</Button>
          </>
        ) : (
          <>
            <p
              role={view.agent ? "status" : undefined}
              className={cn("min-w-0 text-sm", view.agent && "flex items-center gap-2")}
            >
              {view.agent ? (
                <>
                  <LoaderCircle aria-hidden="true" size={16} className="shrink-0 animate-spin text-copper" />
                  {view.agent}
                </>
              ) : now ? (
                <>
                  <span className="mr-2 text-ash">Next</span>
                  {now.text}
                </>
              ) : (
                view.guide.at(-1)?.text
              )}
            </p>
            <span className="flex gap-2">
              {buttons.map(({ label, go }, index) => (
                <Button
                  key={label}
                  // Nothing is the next thing to do while an agent works on it, but nothing is taken away either.
                  variant={index === 0 && now && !view.agent ? "primary" : "secondary"}
                  disabled={!ready}
                  onClick={go}
                  className={index ? "" : "order-last"}
                >
                  {label}
                </Button>
              ))}
            </span>
          </>
        )}
      </div>
      {status && !status.running ? (
        <div className="patina-enter flex items-start justify-between gap-3 border-t border-seam px-4 py-1.5">
          <p
            role={status.problem ? "alert" : "status"}
            className={cn(
              "max-h-40 min-w-0 flex-1 overflow-y-auto text-sm [@media(max-height:600px)]:max-h-10 [@media(max-height:600px)]:text-xs break-words whitespace-pre-wrap",
              status.problem ? "text-amber" : "text-ash",
            )}
          >
            {status.text}
          </p>
          {finer && status.finerHelps && status.kind === "check" ? (
            <Button className="shrink-0 text-xs" disabled={!ready} onClick={finer.go}>
              Try with {finer.voxelMm} mm voxels
            </Button>
          ) : null}
          <button
            type="button"
            aria-label="Hide this message"
            title="Hide this message"
            className="rounded-md p-1 text-ash hover:text-bone"
            onClick={dismiss}
          >
            <X aria-hidden="true" size={14} />
          </button>
        </div>
      ) : null}
    </section>
  );
}
