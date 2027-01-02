// The built-in agent's design loop (#33): the model writes, builds, checks and revises through Patina's tools, and
// code decides when to stop. The model never decides that a part passed, or that the loop is done because it says so.
import { type BuildFailed, type Checked, type Core, DEFAULT_VOXEL_MM } from "@patina/mcp";
import { FINE_VOXEL_MM, voxelOptions } from "@patina/requirements";
import { BudgetSpent } from "./budget.ts";
import type { Message, Model, Usage } from "./model.ts";
import { dollars } from "./prices.ts";
import { improves, passesFinely, type Score, scoreOf } from "./progress.ts";
import { askReviewer, type Design, describeConcerns, type Opinion } from "./reviewer.ts";
import type { SessionState, SessionStore } from "./sessions.ts";
import { type Alone, openTools, type Tools } from "./tools.ts";

export type Limits = {
  /** Checks in one run, started by one message from the user. */
  attempts: number;
  /** Tokens in and out, over the whole session. */
  tokens: number;
  /** Model calls in one run, so that a model that only calls tools can't run forever. */
  steps: number;
  /** Checks in a row that bring no improvement. */
  withoutImprovement: number;
  /** US dollars over the whole session, or undefined for no limit. Only for a model whose cost Patina can tell. */
  costUsd?: number;
};

export const DEFAULT_LIMITS: Limits = { attempts: 10, tokens: 500_000, steps: 40, withoutImprovement: 3 };

export type AgentEvent =
  /** Part of a reply, as it arrives. The whole reply follows as "text", unless the model fails or is stopped. */
  | { type: "words"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "progress"; name: string; message: string }
  | { type: "result"; name: string; text: string; isError: boolean }
  /** Patina's own words about the run, never the model's. */
  | { type: "notice"; message: string }
  | { type: "usage"; total: Usage };

/** Why a run ended. `message` is Patina's own words, for the user. */
export type Stop =
  | { kind: "answered" }
  | {
      kind: "passed" | "shapes" | "attempts" | "tokens" | "cost" | "no_improvement" | "steps" | "cancelled" | "failed";
      message: string;
    };

const RULES = `Rules that the tools enforce, whatever you say:
- Only the check tool decides whether a requirement passes. Never say a part passes because it looks right or because you calculated it.
- Only the user can approve requirements. They do it themselves, in Patina's desktop app. You can't, and no tool does.
- Patina keeps the design that came closest so far. If a change made the part worse, go back with restore_best and try something else.
- Never shrink or move a region that carries a load or a support to get a better result. Regions that the requirements limit are held by the check.
- Saving a version is the user's step.

Patina stops the loop when every requirement passes at ${FINE_VOXEL_MM} mm, at the user's limits, or after checks that bring no improvement. When it stops, explain to the user what is blocking the design and offer them choices.`;

const LOOP_PROMPT = `You are Patina's built-in design agent. You design a part for the user as a PicoGK model in C#, using only Patina's tools.

Work in this loop: clarify what the part must do and propose requirements; estimate sizes where a formula fits; write the model; build it; check it; revise it from the numbers the check gives; and finally check again at ${FINE_VOXEL_MM} mm voxels.

A check with "parameters" given to it alone doesn't finish the design, because saving uses params.json. Use set_params, then check again.

${RULES}`;

/** Shorter, because a small model has little room and follows few instructions at once. */
const GUIDED_PROMPT = `You are Patina's built-in design agent. You design a part for the user from building blocks, using only Patina's tools. Always act by calling a tool. Don't describe a piece in words: put it.

Work in this loop: read the project; put the part; check it; change its sizes from the numbers the check gives; and at the end check at ${FINE_VOXEL_MM} mm voxels.

${RULES}`;

/** For an agent that makes one shape beside others, each with its own copy of the project (#265). */
const ALONE_PROMPT = `You are one of Patina's built-in design agents. You make one shape for a part as a PicoGK model in C#, using only Patina's tools. Other agents make other shapes at the same time, and the user compares them afterwards.

Nobody is there to answer a question, so decide for yourself. Work in this loop: read the project; estimate sizes where a formula fits; write the model; build it; check it; revise it from the numbers the check gives; check again at ${FINE_VOXEL_MM} mm voxels; and then keep the shape with keep_concept. That ends your work.

A model that is there already is the user's present design. Use it for the places that the requirements name and for what the part has to fit. Then replace it with your own shape.

A check with "parameters" given to it alone doesn't change the shape that is kept. Use set_params, then check again. Give the size parameters wide limits, because Patina tries other sizes by itself afterwards.

Rules that the tools enforce, whatever you say:
- Only the check tool decides whether a requirement passes. Never say a part passes because it looks right or because you calculated it.
- The user approved the requirements. You can't change them.
- Patina keeps the design that came closest so far. If a change made the part worse, go back with restore_best and try something else.
- Never shrink or move a region that carries a load or a support to get a better result. Regions that the requirements limit are held by the check.`;

const stopNote = (why: string) =>
  `[Patina] The loop has stopped: ${why} Don't call any tools. In a few sentences, tell the user what is blocking the design and offer two or three choices, such as a thicker part, a different material or a looser requirement for them to approve.`;

const sum = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  ...(a.costUsd === undefined && b.costUsd === undefined ? {} : { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) }),
});
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const tokensOf = (usage: Usage) => usage.inputTokens + usage.outputTokens;

export type AgentOptions = {
  project: string;
  core: Core;
  model: Model;
  store: SessionStore;
  /** A session to resume. A new one is started without it. */
  sessionId?: number;
  limits?: Partial<Limits>;
  /** For small models: they put building blocks together, instead of writing C# (#68). */
  guided?: boolean;
  /** It makes one shape and keeps it, with nobody there to answer (#265). Each message then ends with a kept shape, or without. */
  alone?: Alone;
  /** The design as it is now, for the reviewer to look at. */
  design?: () => Promise<Design>;
  onEvent?: (event: AgentEvent) => void;
};

/** A step that got exactly the same error this often in a row won't get further by itself. */
const SAME_MISTAKE = 4;

/** Tools that change nothing a check depends on. Any other call after a passing check makes that pass stale. */
const LOOKS_ONLY = new Set(["read_docs", "compare", "estimate", "render", "requirements_format", "keep_concept"]);

/** A check that couldn't give results for the reasons only the user can fix. It isn't an attempt at the design. */
const isUsersToFix = (failed: BuildFailed) => failed.kind === "requirements" || failed.kind === "unapproved";

export class Agent {
  readonly sessionId: number;
  readonly limits: Limits;
  readonly #messages: Message[];
  #state: SessionState;
  #checked: Checked | BuildFailed | undefined;
  /** The shapes that were kept since the last message, by their number. */
  #kept = new Set<number>();
  #running = false;
  #tools!: Tools;

  private constructor(
    private readonly options: AgentOptions,
    sessionId: number,
    messages: Message[],
    state: SessionState,
  ) {
    this.sessionId = sessionId;
    this.#messages = messages;
    this.#state = state;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
  }

  static async start(options: AgentOptions): Promise<Agent> {
    const { store, model } = options;
    const id = options.sessionId ?? store.create(model.name);
    const { messages, state } = store.load(id);
    // A session that stopped mid-step, as in a crash, may end with a call that has no result.
    const repaired: Message[] = [];
    answerDangling(messages, repaired);
    if (repaired.length) store.append(id, repaired, state);
    const agent = new Agent(options, id, messages, state);
    const onChecked = (checked: Checked | BuildFailed) => {
      agent.#checked = checked;
    };
    agent.#tools = await openTools(
      options.project,
      options.core,
      onChecked,
      options.guided,
      (id) => agent.#kept.add(id),
      options.alone,
    );
    return agent;
  }

  /** The conversation so far, oldest first. */
  get messages(): readonly Message[] {
    return this.#messages;
  }

  get usage(): Usage {
    return this.#state.usage;
  }

  /** True when some reply's cost couldn't be told, so the cost shown is only part of the whole. */
  get costUnknown(): boolean {
    return this.#state.costUnknown === true;
  }

  async close() {
    await this.#tools.close();
  }

  /**
   * Sends the user's message and runs the loop until code decides to stop, or the model answers in words. `shapes` is how many
   * different shapes the user asked for (#79). Then a pass isn't the end, and each shape gets the limits on checks for itself.
   * Those on tokens and cost stay for all of them.
   */
  async send(text: string, signal: AbortSignal, { shapes = 1 }: { shapes?: number } = {}): Promise<Stop> {
    if (this.#running) throw new Error("The agent is still working on the last message. Wait for it, or stop it.");
    this.#running = true;
    try {
      return await this.#run(text, signal, shapes);
    } finally {
      this.#running = false;
    }
  }

  /** Why the model can't be asked again, if it can't. */
  #limitReached(lastCostUsd = this.#state.lastCostUsd ?? 0): Exclude<Stop, { kind: "answered" }> | undefined {
    if (tokensOf(this.#state.usage) >= this.limits.tokens)
      return {
        kind: "tokens",
        message: `The session reached its limit of ${this.limits.tokens} tokens. Raise the limit to go on.`,
      };
    const max = this.limits.costUsd;
    if (max === undefined) return undefined;
    const goOn = `End the conversation with /exit, then carry on with a higher limit: patina chat --resume ${this.sessionId} --max-cost <dollars>, with the same --provider and --model.`;
    if (this.#state.costUnknown)
      return {
        kind: "cost",
        message: `Patina couldn't tell what a reply in this conversation cost, so it can't keep to your limit of ${dollars(max)}. Carry on without --max-cost, or start a new conversation with it.`,
      };
    // The next reply costs at least about as much as the last, because the conversation only grows.
    const spent = this.#state.usage.costUsd ?? 0;
    if (spent + lastCostUsd > max)
      return {
        kind: "cost",
        message: `Another reply would likely take this conversation past its limit of ${dollars(max)}. It has cost about ${dollars(spent)} so far. ${goOn}`,
      };
    return undefined;
  }

  #emit(event: AgentEvent) {
    // Whatever shows the events, a mistake there must not leave the conversation half written.
    try {
      this.options.onEvent?.(event);
    } catch {}
  }

  /**
   * Asks the same model for a second look at the design, in a conversation of its own and without tools (#37). It
   * counts towards the session's limits. Nothing else changes: not the conversation, a result, or a requirement.
   */
  async concerns(signal: AbortSignal): Promise<Opinion> {
    if (this.#running) throw new Error("The agent is still working on the last message. Wait for it, or stop it.");
    this.#running = true;
    try {
      const request = this.#messages.flatMap((it) => (it.role === "user" && !it.fromPatina ? [it.text] : []));
      if (!request.length) return { note: "Describe the part first, so that there is something to compare it with." };
      const design = await this.options.design?.();
      if (!design?.requirements.trim())
        return {
          note: "There are no requirements to review yet. Ask the agent to propose them, and approve them in Patina's desktop app.",
        };
      const { lastCostUsd = 0, lastReviewCostUsd = 0 } = this.#state;
      const limited = this.#limitReached(Math.max(lastCostUsd, lastReviewCostUsd));
      if (limited) return { note: limited.message };
      const { usage, reviewed } = await askReviewer(this.options.model, request.join("\n\n"), design, signal);
      this.#state = {
        ...this.#state,
        usage: sum(this.#state.usage, usage),
        ...(usage.costUsd === undefined ? { costUnknown: true } : { lastReviewCostUsd: usage.costUsd }),
      };
      this.#emit({ type: "usage", total: this.#state.usage });
      const opinion = describeConcerns(reviewed);
      try {
        this.options.store.append(this.sessionId, [], this.#state);
      } catch (error) {
        // The answer is there and paid for, so it is shown all the same.
        opinion.note += ` Its tokens couldn't be saved with the conversation: ${messageOf(error)}`;
      }
      return opinion;
    } catch (error) {
      if (signal.aborted) return { note: "Stopped, as you asked." };
      return { note: `The reviewer gave no answer: ${messageOf(error)}` };
    } finally {
      this.#running = false;
    }
  }

  async #run(text: string, signal: AbortSignal, shapes: number): Promise<Stop> {
    const emit = (event: AgentEvent) => this.#emit(event);
    const added: Message[] = [];
    const add = (message: Message) => {
      this.#messages.push(message);
      added.push(message);
    };
    // Saved after each whole step, so a crash loses at most the step under way.
    const save = () => this.options.store.append(this.sessionId, added.splice(0), this.#state);
    const isAlone = this.options.alone !== undefined;
    const prompt = isAlone ? ALONE_PROMPT : this.options.guided ? GUIDED_PROMPT : LOOP_PROMPT;
    const system = [prompt, this.#tools.instructions].filter(Boolean).join("\n\n");

    // Asks the model once. Undefined when a limit is already reached.
    const ask = async (withTools: boolean) => {
      if (this.#limitReached()) return undefined;
      // The tools are always described, because some providers refuse a history of tool calls without them.
      const reply = await this.options.model.generate({
        system,
        messages: [...this.#messages],
        tools: this.#tools.specs,
        signal,
        onText: (words) => {
          if (!signal.aborted) emit({ type: "words", text: words });
        },
      });
      const cost = reply.usage.costUsd;
      this.#state = {
        ...this.#state,
        usage: sum(this.#state.usage, reply.usage),
        ...(cost === undefined ? { costUnknown: true } : { lastCostUsd: cost }),
      };
      emit({ type: "usage", total: this.#state.usage });
      add({ role: "assistant", text: reply.text, toolCalls: withTools ? reply.toolCalls : [] });
      // Kept at once, with the tokens it cost. A crash before its tools finish is repaired when the session resumes.
      save();
      if (reply.text) emit({ type: "text", text: reply.text });
      if (reply.cutOff)
        emit({
          type: "notice",
          message: "The model's reply was cut off at its length limit, so it may be incomplete.",
        });
      return reply;
    };

    // Ends with a model reply in words, so that the user hears what is blocking and what they can do.
    const explain = async (stop: Exclude<Stop, { kind: "answered" }>): Promise<Stop> => {
      if (signal.aborted) return { kind: "cancelled", message: "Stopped, as you asked." };
      // Nobody would read it, and it would cost another reply.
      if (isAlone) return stop;
      add({ role: "user", text: stopNote(stop.message), fromPatina: true });
      try {
        await ask(false);
      } catch {
        // The stop stands even if the model can't explain it.
      }
      return stop;
    };

    add({ role: "user", text });
    let attempts = 0;
    let withoutImprovement = 0;
    let best: { score: Score; requirements: string | undefined } | undefined;
    // Whether the last check was of a worse design than one before it, which Patina kept.
    let isWorse = false;
    // The same mistake again and again, which a small model doesn't notice. Told by the answer, not by the call.
    let mistake = { text: "", times: 0 };
    this.#kept.clear();
    // Shapes that Patina gave up on. The model may still keep the last of them, which doesn't make it another one.
    let givenUp = 0;
    let isLeft = false;
    // Set once the last shape had its checks, with one step left in which to keep it.
    let isLast = false;
    const next = (why: string) => {
      [attempts, withoutImprovement, best, isWorse] = [0, 0, undefined, false];
      const text = `[Patina] ${why} The user asked for ${shapes} shapes, and ${this.#kept.size} ${this.#kept.size === 1 ? "is" : "are"} kept. Now write one that carries the load in a different way, not the same one with other sizes.`;
      add({ role: "user", text, fromPatina: true });
    };
    const isEnough = () => this.#kept.size + givenUp >= shapes;
    const keptOf = () =>
      `${this.#kept.size || "None"} of the ${shapes} shapes ${this.#kept.size === 1 ? "is" : "are"} kept.`;
    const shapesStop = async (): Promise<Stop> => {
      const count = this.#kept.size;
      if (isAlone)
        return count
          ? { kind: "shapes", message: "The shape is kept." }
          : { kind: "no_improvement", message: "It used up its checks without a shape that it wanted to keep." };
      const compare = count ? ' Compare them with "patina explore".' : "";
      if (count >= shapes) return { kind: "shapes", message: `${count} shapes are kept.${compare}` };
      return await explain({
        kind: count ? "shapes" : "no_improvement",
        message: `${keptOf()} The others used up their checks.${compare}`,
      });
    };
    const goBack = () =>
      isWorse && !isAlone ? " A design before this one did better. Patina kept it, so ask me to go back to it." : "";
    let isNudged = false;
    try {
      for (let step = 0; step < this.limits.steps * shapes; step++) {
        if (signal.aborted) return { kind: "cancelled", message: "Stopped, as you asked." };
        const limited = this.#limitReached();
        if (limited) return limited;
        const reply = await ask(true);
        if (!reply) return this.#limitReached() ?? { kind: "failed", message: "The model couldn't be asked." };
        if (!reply.toolCalls.length) {
          if (isLast) return await shapesStop();
          if (!isAlone || isNudged) return { kind: "answered" };
          isNudged = true;
          const text =
            "[Patina] No shape is kept yet, and nobody is there to answer. Decide for yourself and go on with the tools. If the shape is ready, keep it with keep_concept.";
          add({ role: "user", text, fromPatina: true });
          save();
          continue;
        }
        // Whether the part as it now stands passed finely. Set by a check, and cleared by anything that changes it.
        let passed = false;
        let passedAtMm = FINE_VOXEL_MM;
        let saveWith = voxelOptions(FINE_VOXEL_MM, FINE_VOXEL_MM);
        let notCovered: string[] = [];
        let isKept = false;
        // Whether it began another shape in the same reply that kept one.
        let isBegun = false;
        for (const [index, call] of reply.toolCalls.entries()) {
          if (signal.aborted) {
            // Every call gets an answer, or the next request to the model would be refused.
            for (const unanswered of reply.toolCalls.slice(index))
              add({
                role: "tool",
                callId: unanswered.id,
                name: unanswered.name,
                text: "Cancelled by the user.",
                isError: true,
                images: [],
              });
            return { kind: "cancelled", message: "Stopped, as you asked." };
          }
          emit({ type: "tool", name: call.name, input: call.input });
          this.#checked = undefined;
          const keptBefore = this.#kept.size;
          const result = call.invalid
            ? { text: call.invalid, isError: true, images: [] }
            : await this.#tools.call(call.name, call.input, signal, (message) =>
                emit({ type: "progress", name: call.name, message }),
              );
          add({ role: "tool", callId: call.id, name: call.name, ...result });
          emit({ type: "result", name: call.name, text: result.text, isError: result.isError });
          const again = result.isError && result.text === mistake.text;
          mistake = result.isError
            ? { text: result.text, times: again ? mistake.times + 1 : 1 }
            : { text: "", times: 0 };
          if (this.#kept.size > keptBefore) {
            // At once, because a new model in the same reply is another shape already.
            if (isLeft) givenUp--;
            [isLeft, isKept, isBegun] = [false, true, false];
            [attempts, withoutImprovement, best, isWorse] = [0, 0, undefined, false];
          }
          const checked = this.#checked as Checked | BuildFailed | undefined;
          if (!checked) {
            if (!LOOKS_ONLY.has(call.name)) passed = false;
            if (call.name === "restore_best" && !result.isError) isWorse = false;
            if (call.name === "write_model" && !result.isError) {
              isLeft = false;
              isBegun = isKept;
            }
            continue;
          }
          if (!checked.ok) {
            // A model that doesn't build is an attempt that brought nothing.
            passed = false;
            if (isUsersToFix(checked)) continue;
            attempts++;
            withoutImprovement++;
            continue;
          }
          attempts++;
          const results = checked.results ?? [];
          isWorse = checked.better !== undefined;
          // Values given to this check only aren't what "patina save" would build.
          const overrides = call.input.parameters as Record<string, unknown> | undefined;
          passed = passesFinely(results, checked.voxelSizeMm) && !(overrides && Object.keys(overrides).length);
          passedAtMm = checked.voxelSizeMm;
          // Often finer than was asked for, and saving with exactly those voxels would do something else.
          const { voxelSizeMm: asked } = call.input;
          saveWith = voxelOptions(typeof asked === "number" ? asked : DEFAULT_VOXEL_MM, passedAtMm);
          notCovered = checked.notCovered ?? [];
          const score = scoreOf(results);
          // Other requirements start the comparison again.
          const same = best && best.requirements === checked.requirementsSha256;
          if (!same || improves(score, best?.score)) {
            best = { score, requirements: checked.requirementsSha256 };
            withoutImprovement = 0;
          } else withoutImprovement++;
        }
        if (shapes > 1 || isAlone) {
          const say = (text: string) => add({ role: "user", text: `[Patina] ${text}`, fromPatina: true });
          if (isLast) {
            save();
            return await shapesStop();
          }
          // Before a pass, or one that is never kept could go on without an end.
          if (withoutImprovement >= this.limits.withoutImprovement || attempts >= this.limits.attempts) {
            givenUp++;
            isLeft = true;
            isLast = isEnough();
            const share =
              "This shape had its share of checks. Keep it if other sizes might be enough, or leave it out.";
            if (isLast) say(`${share} It is the last one, so stop after that.`);
            else next(share);
          } else if (passed && !(isKept && !isBegun))
            say("Every requirement passed for this shape. Keep it with keep_concept, before you change it.");
          else if (isKept && !isBegun && !isEnough()) next("That shape is kept.");
          save();
          if (isEnough() && !isLast) return await shapesStop();
          if (mistake.times < SAME_MISTAKE) continue;
        }
        save();
        if (passed)
          return {
            kind: "passed",
            message:
              `Every requirement passed at ${passedAtMm} mm voxels. To keep this design, save it with "patina save ${saveWith}".` +
              (notCovered.length ? ` No check covers: ${notCovered.join("; ")}. Confirm those another way.` : ""),
          };
        if (mistake.times >= SAME_MISTAKE)
          return await explain({
            kind: "no_improvement",
            message: `The model made the same mistake ${mistake.times} times in a row: ${mistake.text.split("\n")[0]}${goBack()}`,
          });
        if (withoutImprovement >= this.limits.withoutImprovement)
          return await explain({
            kind: "no_improvement",
            message: `${withoutImprovement} checks in a row brought no improvement.${goBack()}`,
          });
        if (attempts >= this.limits.attempts)
          return await explain({
            kind: "attempts",
            message: `It reached its limit of ${this.limits.attempts} checks for one request. Ask again to go on.${goBack()}`,
          });
      }
      return await explain({
        kind: "steps",
        message: `It used ${this.limits.steps * shapes} steps without finishing.${shapes > 1 ? ` ${keptOf()}` : goBack()}`,
      });
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled", message: "Stopped, as you asked." };
      if (error instanceof BudgetSpent) return { kind: error.kind, message: error.message };
      return {
        kind: "failed",
        message: `The model gave an error: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      answerDangling(this.#messages, added);
      save();
    }
  }
}

/**
 * Gives every tool call that has no result one, so the conversation stays valid for the next request. Results are
 * added to `added` as well, so that they are saved.
 */
function answerDangling(messages: Message[], added?: Message[]) {
  const answered = new Set(messages.flatMap((it) => (it.role === "tool" ? [it.callId] : [])));
  const last = messages.findLast((it) => it.role === "assistant");
  if (last?.role !== "assistant") return;
  for (const call of last.toolCalls)
    if (!answered.has(call.id)) {
      const message: Message = {
        role: "tool",
        callId: call.id,
        name: call.name,
        text: "Interrupted before it ran.",
        isError: true,
        images: [],
      };
      messages.push(message);
      added?.push(message);
    }
}

export { answerDangling };
