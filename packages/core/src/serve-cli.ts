#!/usr/bin/env bun
// The desktop app's sidecar (#50, #53): "patina serve" for the window, and the commands that its terminal panels and
// Claude Code run, so that the bundled core holds nothing else. apps/desktop/scripts/sidecar.ts compiles it.
import { UsageError } from "./build.ts";
import { CHAT_USAGE, runChat } from "./chat.ts";
import { CHATGPT_USAGE, runChatGpt } from "./chatgpt.ts";
import { CONNECT_USAGE, isConnectCommand, runConnectCommand } from "./connect.ts";
import { EXAMPLE_USAGE, runExample } from "./example.ts";
import { KEYS_USAGE, runKeys } from "./keys.ts";
import { MCP_USAGE, serveMcp } from "./mcp.ts";
import { APPROVAL_PLAN_USAGE, REVIEW_USAGE, runApprovalPlan, runReview } from "./review.ts";
import { runServe, SERVE_USAGE } from "./serve.ts";

/**
 * What the app runs: the window's core, the built-in conversation, the review, Patina's tools for Claude Code, keys and
 * the ChatGPT sign-in for the settings, the example project for a first run, and the plan of an approval that the window
 * writes itself (decision 36).
 */
export const SIDECAR_COMMANDS = [
  "serve",
  "chat",
  "review",
  "mcp",
  "connect",
  "disconnect",
  "keys",
  "chatgpt",
  "example",
  "approval-plan",
] as const;

/** The usage that a mistake in each command shows. */
function usageOf(command: string | undefined): string {
  const usage: Record<string, string> = {
    chat: CHAT_USAGE,
    review: REVIEW_USAGE,
    mcp: MCP_USAGE,
    connect: CONNECT_USAGE,
    disconnect: CONNECT_USAGE,
    keys: KEYS_USAGE,
    chatgpt: CHATGPT_USAGE,
    example: EXAMPLE_USAGE,
    "approval-plan": APPROVAL_PLAN_USAGE,
  };
  return (usage[command ?? ""] ?? SERVE_USAGE).trim();
}

export async function main([command, ...rest]: string[]): Promise<number> {
  try {
    if (command === "serve") return await runServe(rest);
    if (command === "chat") return await runChat(rest);
    if (command === "review") return await runReview(rest);
    if (command === "mcp") return await serveMcp(rest);
    if (isConnectCommand(command)) return await runConnectCommand(command, rest);
    if (command === "keys") return await runKeys(rest);
    if (command === "chatgpt") return await runChatGpt(rest);
    if (command === "example") return await runExample(rest);
    if (command === "approval-plan") return await runApprovalPlan(rest);
    throw new UsageError(
      `This program runs only ${SIDECAR_COMMANDS.join(", ")}. It was asked to run "${command ?? ""}".`,
    );
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\nUsage: ${usageOf(command)}`);
      return 2;
    }
    console.error(`Patina's core could not finish. ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
