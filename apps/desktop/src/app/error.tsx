"use client";

import { Button } from "@patina/ui";

/** What shows when the window itself breaks. The project's files are the core's, so they are as they were. */
export default function WindowProblem({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-3 bg-soot p-6 text-center text-bone">
      <h1 className="text-lg font-semibold">Patina&apos;s window ran into a problem</h1>
      <p role="alert" className="max-w-md text-sm text-ash">
        Your project and its saved versions are still on your computer, as they were. Try again, and if this comes back,
        close Patina and open it once more.
      </p>
      <Button variant="primary" onClick={reset}>
        Try again
      </Button>
      <details className="max-w-lg text-xs text-ash">
        <summary>What went wrong</summary>
        <p className="mt-1 font-mono break-words">{error.message}</p>
      </details>
    </main>
  );
}
