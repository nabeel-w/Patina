"use client";

import { Button, Panel } from "@patina/ui";
import { useState } from "react";
import type { TerminalBridge } from "@/lib/terminal.ts";
import { TerminalPanel } from "./terminal-panel.tsx";

export type Route = "claude" | "chat";

const ROUTES: { route: Route; label: string }[] = [
  { route: "claude", label: "Claude Code" },
  { route: "chat", label: "Patina's agent" },
];

/**
 * The agent (#53): the person's own Claude Code, or Patina's built-in agent, each in a terminal. Both stay open when
 * the person switches between them, so either can carry on. Neither can approve a requirement or decide a result.
 */
export function AgentPanel({ bridge, ready }: { bridge: TerminalBridge; ready: boolean }) {
  const [route, setRoute] = useState<Route>("claude");
  return (
    <Panel
      title="Agent"
      className="flex min-h-0 flex-col"
      actions={
        <div role="tablist" aria-label="Which agent" className="flex gap-1">
          {ROUTES.map((it) => (
            <Button
              key={it.route}
              role="tab"
              id={`route-${it.route}`}
              aria-selected={route === it.route}
              aria-controls={`agent-${it.route}`}
              variant={route === it.route ? "secondary" : "ghost"}
              onClick={() => setRoute(it.route)}
            >
              {it.label}
            </Button>
          ))}
        </div>
      }
    >
      <div
        id="agent-claude"
        role="tabpanel"
        aria-labelledby="route-claude"
        hidden={route !== "claude"}
        className="h-full"
      >
        <TerminalPanel
          kind="claude"
          bridge={bridge}
          ready={ready}
          startLabel="Start Claude Code"
          intro={
            <>
              <p>
                Your own Claude Code, unchanged, in this project, with Patina&apos;s tools connected as{" "}
                <code className="font-mono text-bone">patina connect claude</code> does. You sign in to Claude Code
                yourself, and Patina never sees that sign-in.
              </p>
              <p className="mt-2">
                Claude Code&apos;s own shell and file tools run outside Patina&apos;s sandbox, under its permissions.
                Read what it asks to run before you allow it. Only the models it writes run in the sandbox.
              </p>
            </>
          }
        />
      </div>
      <div id="agent-chat" role="tabpanel" aria-labelledby="route-chat" hidden={route !== "chat"} className="h-full">
        <TerminalPanel
          kind="chat"
          bridge={bridge}
          ready={ready}
          startLabel="Start Patina's agent"
          intro={
            <p>
              Patina&apos;s own agent, with a local model, your API key or your ChatGPT plan. It lists the models you
              can use, and says where your messages go before it starts.
            </p>
          }
        />
      </div>
    </Panel>
  );
}
