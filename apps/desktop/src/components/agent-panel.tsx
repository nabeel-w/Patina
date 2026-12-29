"use client";

import { Panel, Tabs, tabPanel } from "@patina/ui";
import type { ReactNode } from "react";
import type { TerminalBridge } from "@/lib/terminal.ts";
import { TerminalPanel } from "./terminal-panel.tsx";

export type Route = "patina" | "claude";

/**
 * The two ways to an agent (#53, decision 44): Patina's own, as a conversation in the window, or the person's own Claude
 * Code in a terminal. Both stay open when the person switches between them, so either can carry on. Neither can approve
 * a requirement or decide a result.
 */
export function AgentPanel({
  bridge,
  ready,
  route,
  change,
  children,
}: {
  bridge: TerminalBridge;
  ready: boolean;
  route: Route;
  change: (route: Route) => void;
  /** The conversation with Patina's agent. */
  children: ReactNode;
}) {
  return (
    <Panel
      title="Agent"
      bare
      className="h-full"
      heading={
        <Tabs
          name="agent"
          label="Which agent"
          tabs={[
            { id: "patina", label: "Chat" },
            { id: "claude", label: "Claude Code" },
          ]}
          value={route}
          change={change}
        />
      }
    >
      <div {...tabPanel("agent", "patina")} hidden={route !== "patina"} className="absolute inset-0">
        {children}
      </div>
      <div {...tabPanel("agent", "claude")} hidden={route !== "claude"} className="absolute inset-0 p-3">
        <TerminalPanel
          kind="claude"
          bridge={bridge}
          ready={ready}
          startLabel="Start Claude Code"
          intro={
            <div className="flex flex-col gap-2">
              <p className="text-base font-semibold text-bone">Use the Claude plan you have</p>
              <p>
                This is your own Claude Code, unchanged, in this project, with Patina&apos;s tools connected as{" "}
                <code className="font-mono text-bone">patina connect claude</code> does. You sign in to Claude Code
                yourself, and Patina never sees that sign-in.
              </p>
              <p>
                Claude Code&apos;s own shell and file tools run outside Patina&apos;s sandbox, under its permissions.
                Read what it asks to run before you allow it. Only the models it writes run in the sandbox.
              </p>
            </div>
          }
        />
      </div>
    </Panel>
  );
}
