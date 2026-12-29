import { expect, spyOn, test } from "bun:test";
import type { LanguageModel } from "ai";
import { sdkModel } from "./sdk.ts";

test("a provider's warning is never printed, because it would land over the terminal app", async () => {
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const languageModel = {
    specificationVersion: "v4",
    provider: "stand-in",
    modelId: "test",
    supportedUrls: {},
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({
            type: "stream-start",
            warnings: [{ type: "compatibility", feature: "tool input", details: "Not every keyword is supported." }],
          });
          controller.enqueue({ type: "text-start", id: "1" });
          controller.enqueue({ type: "text-delta", id: "1", delta: "Done." });
          controller.enqueue({ type: "text-end", id: "1" });
          controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage });
          controller.close();
        },
      }),
    }),
  } as unknown as LanguageModel;
  const printed = [spyOn(process, "emitWarning"), spyOn(console, "warn"), spyOn(console, "error")];
  try {
    const model = sdkModel({ name: "stand-in/test", languageModel, describeError: String });
    const reply = await model.generate({
      system: "",
      messages: [{ role: "user", text: "Hello" }],
      tools: [],
      signal: new AbortController().signal,
    });
    expect(reply.text).toBe("Done.");
    for (const it of printed) expect(it).not.toHaveBeenCalled();
  } finally {
    for (const it of printed) it.mockRestore();
  }
});
