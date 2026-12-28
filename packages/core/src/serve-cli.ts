#!/usr/bin/env bun
// The desktop app's sidecar (#50, #53): "patina serve" for the window, and the commands that its terminal panels and
// Claude Code run, so that the bundled core holds nothing else. apps/desktop/scripts/sidecar.ts compiles it.
import { UsageError } from "./build.ts";
import { runChat } from "./chat.ts";
import { runChatGpt } from "./chatgpt.ts";
import { isConnectCommand, runConnectCommand } from "./connect.ts";
import { runExample } from "./example.ts";
import { runKeys } from "./keys.ts";
import { serveMcp } from "./mcp.ts";
import { runReview } from "./review.ts";
import { runServe, SERVE_USAGE } from "./serve.ts";

/**
 * What the app runs: the window's core, the built-in conversation, the review, Patina's tools for Claude Code, keys and
 * the ChatGPT sign-in for the settings, and the example project for a first run.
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
] as const;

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
    throw new UsageError(
      `This program runs only ${SIDECAR_COMMANDS.join(", ")}. It was asked to run "${command ?? ""}".`,
    );
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\nUsage: ${SERVE_USAGE.trim()}`);
      return 2;
    }
    console.error(`Patina's core could not finish. ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
