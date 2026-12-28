"use client";

import { Button, Panel } from "@patina/ui";
import type { Offer, Updates } from "@/lib/updates.ts";

/** The changelog's Markdown as plain text: a link becomes its words, because the window opens no pages. */
export const plain = (markdown: string) =>
  markdown
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
    .replace(/^#+ /gm, "")
    .replace(/[`*]/g, "");

/** The first thing to know about an update to a tool that checks parts: whether its answers change. */
function Results({ offer }: { offer: Offer }) {
  if (!offer.results)
    return (
      <p className="text-sm text-amber">
        This release doesn&apos;t say whether any check gives different results. Read its notes before you update.
      </p>
    );
  if (!offer.results.length)
    return <p className="text-sm">No check gives different results from version {offer.current}.</p>;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="font-medium text-amber">
        <span aria-hidden="true">▲ </span>Some checks give different results from version {offer.current}. A part that
        passed may fail now, or the other way round.
      </p>
      <div className="max-h-48 overflow-y-auto">
        {offer.results.map((it) => (
          <div key={it.version}>
            <p className="text-ash">Since {it.version}</p>
            <p className="whitespace-pre-wrap">{plain(it.text)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Offered({ updates, offer, problem }: { updates: Updates; offer: Offer; problem?: string }) {
  return (
    <>
      <p className="font-medium">
        Patina {offer.version} is available. You have {offer.current}.
      </p>
      <Results offer={offer} />
      <details className="text-sm">
        <summary className="cursor-pointer text-ash">What else is new in {offer.version}</summary>
        <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">{plain(offer.notes)}</p>
      </details>
      <p className="text-sm text-ash">
        {offer.installs
          ? "Patina downloads it, checks its signature, then closes and starts again. Checks that are running and open terminals stop."
          : "Patina downloads the package and checks its signature. You then install it yourself, because that needs your password."}
      </p>
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      <span className="flex gap-2">
        <Button variant="primary" onClick={updates.install}>
          {offer.installs ? "Install and restart" : "Download"}
        </Button>
        <Button variant="ghost" onClick={updates.dismiss}>
          Not now
        </Button>
      </span>
    </>
  );
}

/** Above everything else in the window: the question whether Patina may look, and then an update when there is one. */
export function UpdateBar({ updates }: { updates: Updates }) {
  const { state } = updates;
  const content = () => {
    if (state.step === "offered")
      return <Offered updates={updates} offer={state.offer} {...(state.problem ? { problem: state.problem } : {})} />;
    if (state.step === "installing")
      return (
        <p role="status" className="text-sm">
          {state.percent === undefined || state.percent < 100
            ? `Downloading Patina ${state.offer.version}${state.percent === undefined ? "…" : `: ${state.percent}%`}`
            : `Checking and installing Patina ${state.offer.version}…`}
        </p>
      );
    if (state.step === "saved")
      return (
        <>
          <p role="status" className="text-sm">
            Patina {state.offer.version} is downloaded, and its signature is right. To install it, close Patina and type
            this in a terminal:
          </p>
          <code className="font-mono text-sm break-all select-all">
            sudo apt install &apos;{state.file.replaceAll("'", "'\\''")}&apos;
          </code>
          <span>
            <Button variant="ghost" onClick={updates.dismiss}>
              Close
            </Button>
          </span>
        </>
      );
    if (updates.mayLook === null && updates.version && !updates.fromSource)
      return (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            May Patina look for a new version each time it starts? It asks GitHub, which sees your internet address.
            Nothing is installed without asking you.
          </p>
          <span className="flex gap-2">
            <Button variant="secondary" onClick={() => updates.allow(true)}>
              Yes, look
            </Button>
            <Button variant="ghost" onClick={() => updates.allow(false)}>
              No
            </Button>
          </span>
        </div>
      );
    return null;
  };
  const shown = content();
  return shown ? (
    <section aria-label="Updates" className="flex flex-col gap-2 border-b border-seam bg-iron px-4 py-2">
      {shown}
    </section>
  ) : null;
}

/** In the settings: this copy's version, and when to look for another. */
export function UpdatesPanel({ updates }: { updates: Updates }) {
  const { state } = updates;
  return (
    <Panel title="Updates">
      <div className="flex flex-col gap-3 text-sm">
        {updates.fromSource ? (
          <p>This copy was built from source, so it has no updates. Get the newest source and build it again.</p>
        ) : (
          <>
            <p>You have Patina {updates.version ?? "…"}.</p>
            <label className="flex items-center gap-2" htmlFor="look-for-updates">
              <input
                id="look-for-updates"
                type="checkbox"
                checked={updates.mayLook === true}
                onChange={(event) => updates.allow(event.target.checked)}
              />
              Look for a new version each time Patina starts
            </label>
            <p className="text-ash">
              Patina asks GitHub, which sees your internet address. Nothing is installed without asking you.
            </p>
            {state.step === "newest" ? <p role="status">This is the newest version.</p> : null}
            {state.step === "offered" ? (
              <p role="status">Patina {state.offer.version} is available. See the top of the window.</p>
            ) : null}
            {state.step === "failed" ? (
              <p role="alert" className="text-crimson">
                {state.problem}
              </p>
            ) : null}
            <span>
              <Button
                variant="secondary"
                disabled={!updates.version || state.step === "checking" || state.step === "installing"}
                onClick={updates.look}
              >
                {state.step === "checking" ? "Looking…" : "Look for updates now"}
              </Button>
            </span>
          </>
        )}
      </div>
    </Panel>
  );
}
