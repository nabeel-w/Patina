// Patina's tools for the built-in agent: the same MCP server that Claude Code and other agents get, connected in
// the same process. So the rules that the tools enforce hold here too (#33).
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { type BuildFailed, type Checked, type Core, createServer } from "@patina/mcp";
import type { Image, ToolSpec } from "./model.ts";

export type ToolResult = { text: string; isError: boolean; images: Image[] };

export type Tools = {
  specs: ToolSpec[];
  /** The server's own instructions, which describe the design loop. */
  instructions: string;
  call(
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    onProgress?: (message: string) => void,
  ): Promise<ToolResult>;
  close(): Promise<void>;
};

/**
 * A build and its checks can take minutes at fine voxels. Each step of progress resets the wait, up to an hour in all.
 * The build's own time limit, from patina.yaml, stops a model that runs too long.
 */
const QUIET_MS = 10 * 60_000;
const LONGEST_MS = 60 * 60_000;

/** For an agent that works alone beside others (#265). */
export type Alone = {
  /** How many agents wait for each other's builds, so that waiting for its turn never ends a call. */
  agents: number;
};

/**
 * Starts Patina's MCP server on `core` and connects to it. `onChecked` sees each finished check, or a check that
 * couldn't build, as the core gave it, so that code, not the model's words, follows the progress. `guided` gives the
 * tools for small models instead, which put building blocks together (#68). `onKept` sees each shape that was kept (#79).
 * With `alone` there is no tool for the requirements, because nobody is there to approve a change.
 */
export async function openTools(
  project: string,
  core: Core,
  onChecked: (checked: Checked | BuildFailed) => void,
  guided = false,
  onKept: (id: number) => void = () => {},
  alone?: Alone,
): Promise<Tools> {
  const observed: Core = {
    command: core.command,
    build: (...args) => core.build(...args),
    compare: (...args) => core.compare(...args),
    estimate: (...args) => core.estimate(...args),
    render: (...args) => core.render(...args),
    restoreBest: () => core.restoreBest(),
    async keepConcept(shape) {
      const result = await core.keepConcept(shape);
      if (result.ok) onKept(result.id);
      return result;
    },
    async check(...args) {
      const result = await core.check(...args);
      onChecked(result);
      return result;
    },
  };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const server = createServer({ project, core: observed, guided, fixedRequirements: alone !== undefined });
  await server.connect(theirs);
  const client = new Client({ name: "patina-agent", version: "0.0.0" });
  await client.connect(ours);
  const { tools } = await client.listTools();
  return {
    specs: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema as Record<string, unknown>,
    })),
    instructions: client.getInstructions() ?? "",
    async call(name, input, signal, onProgress) {
      try {
        const result = await client.callTool(
          { name, arguments: input },
          {
            signal,
            timeout: QUIET_MS,
            resetTimeoutOnProgress: true,
            maxTotalTimeout: LONGEST_MS * (alone?.agents ?? 1),
            onprogress: (progress) => onProgress?.(progress.message ?? ""),
          },
        );
        const content = (result.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[];
        return {
          text: content
            .filter((it) => it.type === "text")
            .map((it) => it.text ?? "")
            .join("\n"),
          isError: result.isError === true,
          images: content
            .filter((it) => it.type === "image" && it.data && it.mimeType)
            .map((it) => ({ mediaType: it.mimeType as string, base64: it.data as string })),
        };
      } catch (error) {
        // An unknown tool, or input that doesn't fit its schema. The model is told, and the loop goes on.
        return { text: error instanceof Error ? error.message : String(error), isError: true, images: [] };
      }
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
