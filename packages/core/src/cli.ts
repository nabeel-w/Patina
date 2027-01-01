#!/usr/bin/env bun
import { AGENT_USAGE, runAgentCommand } from "./agent.ts";
import { BENCH_USAGE, runBenchCommand } from "./bench.ts";
import { BUILD_USAGE, build, parseBuild, UsageError } from "./build.ts";
import { CHAT_USAGE, runChat } from "./chat.ts";
import { CHATGPT_USAGE, isChatGptCommand, runChatGpt } from "./chatgpt.ts";
import { CONNECT_USAGE, isConnectCommand, runConnectCommand } from "./connect.ts";
import { EXAMPLE_USAGE, runExample } from "./example.ts";
import { EXPLORE_USAGE, runExplore } from "./explore.ts";
import { versions } from "./index.ts";
import { isKeysCommand, KEYS_USAGE, runKeys } from "./keys.ts";
import { MCP_USAGE, serveMcp } from "./mcp.ts";
import { OPTIMISE_USAGE, runOptimise } from "./optimise.ts";
import { REVIEW_USAGE, runApprovalPlan, runReview } from "./review.ts";
import { runServe, SERVE_USAGE } from "./serve.ts";
import { runShapes, SHAPES_USAGE } from "./shapes.ts";
import { isVersionCommand, runVersionCommand, VERSION_USAGE } from "./version-commands.ts";
import { runView, VIEW_USAGE } from "./view.ts";
import { runWatch, WATCH_USAGE } from "./watch.ts";

const USAGE = `${BUILD_USAGE}

${VERSION_USAGE}

${OPTIMISE_USAGE}

${EXPLORE_USAGE}

${SHAPES_USAGE}

${REVIEW_USAGE}

${WATCH_USAGE}

${VIEW_USAGE}

${SERVE_USAGE}

${CONNECT_USAGE}

${AGENT_USAGE}

${CHAT_USAGE}

${KEYS_USAGE}

${BENCH_USAGE}

${CHATGPT_USAGE}

${MCP_USAGE}

${EXAMPLE_USAGE}

       patina --version

Exit codes: 0 success, 1 it failed, 2 the command is wrong`;

/** Prints to the terminal and returns the exit code. */
export async function run([command, ...rest]: string[]): Promise<number> {
  try {
    if (command === "build") return await build(parseBuild(rest));
    if (isVersionCommand(command)) return await runVersionCommand(command, rest);
    if (isConnectCommand(command)) return await runConnectCommand(command, rest);
    if (command === "agent") return await runAgentCommand(rest);
    if (command === "chat") return await runChat(rest);
    if (isKeysCommand(command)) return await runKeys(rest);
    if (command === "bench") return await runBenchCommand(rest);
    if (isChatGptCommand(command)) return await runChatGpt(rest);
    if (command === "review") return await runReview(rest);
    if (command === "optimise") return await runOptimise(rest);
    if (command === "explore") return await runExplore(rest);
    if (command === "shapes") return await runShapes(rest);
    if (command === "watch") return await runWatch(rest);
    if (command === "view") return await runView(rest);
    if (command === "mcp") return await serveMcp(rest);
    if (command === "serve") return await runServe(rest);
    if (command === "example") return await runExample(rest);
    // Only for the desktop window, and it writes nothing (decision 36), so the usage leaves it out.
    if (command === "approval-plan") return await runApprovalPlan(rest);
    if (command === "--version" && !rest.length) {
      console.log(`patina ${versions.patina} (protocol ${versions.protocol})`);
      return 0;
    }
    if (command === "--help" || command === undefined) {
      console.log(USAGE);
      return 0;
    }
    throw new UsageError(`There is no command "${[command, ...rest].join(" ")}".`);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    console.error(`Patina could not finish. ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await run(process.argv.slice(2));
