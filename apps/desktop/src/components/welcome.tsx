"use client";

import { Button } from "@patina/ui";
import { FolderOpen, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

export type Recent = { path: string; name: string };
export type ProjectsApi = {
  /** Asks for a folder with the system's own dialog, then opens it. Null when the person chose none. */
  choose(): Promise<string | null>;
  open(path: string): Promise<string>;
  makeExample(path: string): Promise<string>;
  recent(): Promise<Recent[]>;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Card({ title, children, icon }: { title: string; children: ReactNode; icon: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="flex flex-1 basis-64 flex-col items-start gap-3 rounded-md border border-seam bg-iron p-5"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The first thing anyone sees: what Patina is, in a sentence, and two ways to start (#59, #235). */
export function Welcome({
  api,
  problem: first,
  children,
}: {
  api: ProjectsApi;
  problem?: string;
  children?: ReactNode;
}) {
  const [recent, setRecent] = useState<Recent[]>([]);
  const [example, setExample] = useState("~/Patina/Example bracket");
  const [problem, setProblem] = useState(first);
  const [busy, setBusy] = useState<"example" | "open">();
  useEffect(() => {
    let live = true;
    api.recent().then(
      (it) => live && setRecent(it),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  const run = async (kind: "example" | "open", work: () => Promise<unknown>) => {
    setBusy(kind);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <main className="h-full overflow-y-auto">
      <div className="patina-enter mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-6 p-6">
        <header className="flex items-center gap-4">
          {/* biome-ignore lint/performance/noImgElement: the logo is a file of the app itself. */}
          <img src="/logo.svg" alt="" className="size-14" />
          <div>
            <h1 className="text-2xl font-semibold">Describe a part. Get one that is checked.</h1>
            <p className="mt-1 text-ash">
              An AI writes the model, and ordinary code checks it against limits that only you can set.
            </p>
          </div>
        </header>
        {problem ? (
          <p role="alert" className="text-sm whitespace-pre-wrap text-crimson">
            {problem}
          </p>
        ) : null}
        {children}
        <div className="flex flex-wrap gap-4">
          <Card title="Look around first" icon={<Sparkles aria-hidden="true" size={18} className="text-copper" />}>
            <p className="text-sm text-ash">
              Open a finished bracket, approve what it has to do, and watch Patina check it. It takes a few minutes and
              needs no AI account.
            </p>
            <Button
              variant="primary"
              className="mt-auto"
              disabled={busy !== undefined || !example.trim()}
              onClick={() => void run("example", () => api.makeExample(example))}
            >
              {busy === "example" ? "Making it…" : "Try the example"}
            </Button>
            <details className="w-full text-xs text-ash">
              <summary>Where it goes</summary>
              <label className="mt-1 flex flex-col gap-1" htmlFor="example-path">
                A new or empty folder
                <input
                  id="example-path"
                  className="rounded-md border border-seam bg-slag px-2 py-1 font-mono text-bone"
                  value={example}
                  onChange={(event) => setExample(event.target.value)}
                  spellCheck={false}
                />
              </label>
            </details>
          </Card>
          <Card
            title="Start or open a project"
            icon={<FolderOpen aria-hidden="true" size={18} className="text-copper" />}
          >
            <p className="text-sm text-ash">
              A project is a folder. Choose an empty one to start something new, or one you already have.
            </p>
            <Button className="mt-auto" disabled={busy !== undefined} onClick={() => void run("open", api.choose)}>
              Choose a folder…
            </Button>
          </Card>
        </div>
        {recent.length ? (
          <section aria-label="Recent projects">
            <h2 className="mb-1 text-sm text-ash">Recent projects</h2>
            <ul className="flex flex-col">
              {recent.map((it) => (
                <li key={it.path}>
                  <button
                    type="button"
                    disabled={busy !== undefined}
                    className="flex w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-slag"
                    onClick={() => void run("open", () => api.open(it.path))}
                  >
                    <span className="max-w-1/2 shrink-0 truncate text-sm font-medium">{it.name}</span>
                    <span className="truncate font-mono text-xs text-ash" title={it.path}>
                      {it.path}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </main>
  );
}
