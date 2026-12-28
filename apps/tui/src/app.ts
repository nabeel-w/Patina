// The terminal app (#38, #39): the conversation with Patina's own agent, beside the requirements and versions. Without
// a conversation it shows only those, for work that another agent does. It shows what the core gives it and passes on
// what the person types. Only the core approves anything, and only for an answer typed on the review screen.
import { basename } from "node:path";
import {
  BoxRenderable,
  type CliRenderer,
  createCliRenderer,
  type KeyEvent,
  SelectRenderable,
  SelectRenderableEvents,
  TextAttributes,
  TextareaRenderable,
  TextRenderable,
} from "@opentui/core";
import type { AgentEvent, Message, Opinion, SessionInfo, Stop, Usage } from "@patina/agent";
import { Conversation, clean } from "./conversation.ts";
import { Panels, WIDE } from "./panels.ts";
import type { ProjectView, Review } from "./project.ts";
import { ReviewScreen } from "./review.ts";
import { type Colours, chooseColours, type Theme, themeFor } from "./theme.ts";

/** The part of the agent that the app uses. */
export type AppAgent = {
  readonly sessionId: number;
  readonly messages: readonly Message[];
  readonly usage: Usage;
  /** True when some reply's cost couldn't be told. */
  readonly costUnknown?: boolean;
  send(text: string, signal: AbortSignal): Promise<Stop>;
  /** A second look at the design by the model. Only an opinion. */
  concerns(signal: AbortSignal): Promise<Opinion>;
  close(): Promise<void>;
};

export type Chat = {
  model: string;
  /** What the person reads before a conversation starts. */
  intro: string;
  /** The conversation to open first. A new one without it. */
  resume?: number;
  /** Starts the agent, on a saved conversation or a new one. */
  open(session: number | undefined, onEvent: (event: AgentEvent) => void): Promise<AppAgent>;
  sessions(): SessionInfo[];
  /** What the conversation has used so far, such as its tokens and cost. Its tokens alone without this. */
  spent?: (usage: Usage, costUnknown: boolean) => string;
};

export type AppOptions = {
  project: string;
  /** Undefined to choose by the terminal. */
  colours: Colours | undefined;
  /** Without it, the app only shows the project. */
  chat?: Chat;
  /** Calls `show` with the project now and after every change to it, until the returned function is called. */
  watch(show: (view: ProjectView) => void): () => void;
  /** The changes that wait for the person. Called only when they ask for the review. */
  review(): Promise<Review>;
  /** For tests. */
  renderer?: CliRenderer;
};

type Action = { name: string; key: string; run: () => void | Promise<void> };

/** How long leaving waits for the agent to stop and save its work. */
const LEAVE_MS = 5000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runApp(options: AppOptions): Promise<void> {
  const theme = themeFor(options.colours ?? chooseColours());
  const renderer = options.renderer ?? (await openScreen(theme));
  const app = new App(options, renderer, theme);
  try {
    await app.start();
    await app.left;
  } finally {
    await app.close();
    renderer.destroy();
    // Anything printed before the ordinary screen is back would be lost, such as why the command failed.
    await renderer.closed;
  }
}

/** OpenTUI's native library is loaded here, not when it is imported, so this is where an unsuitable system shows. */
async function openScreen(theme: Theme): Promise<CliRenderer> {
  try {
    return await createCliRenderer({
      exitOnCtrlC: false,
      consoleMode: "disabled",
      backgroundColor: theme.background,
      // A click must not take the keyboard away from the message box.
      autoFocus: false,
    });
  } catch (error) {
    throw new Error(
      `The full-screen app can't run on this system. For lines of text, use "patina chat --plain", or "patina review" and "patina versions". It said: ${message(error)}`,
    );
  }
}

class App {
  /** Settles when the person leaves, or when the screen is closed from outside. */
  readonly left: Promise<void>;
  #leave!: () => void;
  readonly #conversation: Conversation;
  readonly #input: TextareaRenderable;
  readonly #status: TextRenderable;
  readonly #root: BoxRenderable;
  readonly #middle: BoxRenderable;
  readonly #panels: Panels;
  readonly #stopWatching: () => void;
  #panelsHidden = false;
  #review: ReviewScreen | undefined;
  #agent: AppAgent | undefined;
  #usage: Usage = { inputTokens: 0, outputTokens: 0 };
  #working: { stop: AbortController; since: number; done: Promise<void> } | undefined;
  /** Opening a conversation, or away for a review. Nothing else may start meanwhile. */
  #busy: string | undefined;
  #menu: BoxRenderable | undefined;
  readonly #clock: ReturnType<typeof setInterval>;
  readonly #theme: Theme;

  constructor(
    private readonly options: AppOptions,
    private readonly renderer: CliRenderer,
    theme: Theme,
  ) {
    this.left = new Promise((resolve) => {
      this.#leave = resolve;
    });
    this.#theme = theme;
    const root = new BoxRenderable(renderer, {
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.background,
    });
    this.#root = root;
    const header = new TextRenderable(renderer, {
      content: ` Patina  ${clean(basename(options.project))}`,
      fg: theme.accent,
      attributes: TextAttributes.BOLD,
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
    });
    this.#conversation = new Conversation(renderer, theme);
    this.#panels = new Panels(renderer, theme, !options.chat);
    this.#middle = new BoxRenderable(renderer, { flexGrow: 1, flexShrink: 1, minHeight: 0 });
    if (options.chat) this.#middle.add(this.#conversation.view);
    this.#middle.add(this.#panels.view);
    const box = new BoxRenderable(renderer, { flexShrink: 0, border: true, borderColor: theme.divider });
    // It grows with the message, and keeps the lines of a pasted one.
    this.#input = new TextareaRenderable(renderer, {
      minHeight: 1,
      maxHeight: 5,
      wrapMode: "word",
      keyBindings: [
        { name: "return", action: "submit" },
        { name: "kpenter", action: "submit" },
        { name: "return", shift: true, action: "newline" },
        { name: "return", meta: true, action: "newline" },
      ],
      onSubmit: () => this.#entered(),
      placeholder: "Describe the part you need",
      placeholderColor: theme.secondary,
      textColor: theme.text,
      focusedTextColor: theme.text,
      backgroundColor: theme.background,
      focusedBackgroundColor: theme.background,
    });
    box.add(this.#input);
    this.#status = new TextRenderable(renderer, {
      fg: theme.secondary,
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
    });
    for (const part of [header, this.#middle, ...(options.chat ? [box] : []), this.#status]) root.add(part);
    renderer.root.add(root);
    renderer.keyInput.on("keypress", this.#key);
    renderer.once("destroy", this.#leave);
    renderer.on("resize", this.#arrange);
    this.#arrange();
    this.#input.focus();
    this.#clock = setInterval(() => this.#drawStatus(), 1000);
    this.#drawStatus();
    this.#stopWatching = options.watch((view) => {
      if (renderer.isDestroyed) return;
      this.#panels.show(view);
      this.#drawStatus();
    });
  }

  /** docs/design.md: beside the conversation, or below it in a narrow window. */
  readonly #arrange = () => {
    if (this.renderer.isDestroyed) return;
    const wide = this.renderer.width >= WIDE;
    this.#middle.flexDirection = wide ? "row" : "column";
    this.#panels.view.visible = !this.#panelsHidden;
    this.#panels.place(this.options.chat ? (wide ? "beside" : "below") : "alone");
    this.#review?.resized();
  };

  async start() {
    if (this.options.chat) await this.#open(this.options.chat.resume);
  }

  async close() {
    clearInterval(this.#clock);
    this.#stopWatching();
    this.renderer.keyInput.off("keypress", this.#key);
    this.#working?.stop.abort();
    // The agent saves the conversation as it stops, so leaving waits for that.
    if (this.#working) await Promise.race([this.#working.done, Bun.sleep(LEAVE_MS)]);
    await this.#agent?.close();
  }

  get #actions(): Action[] {
    return this.options.chat ? this.#chatActions : this.#watchActions;
  }

  readonly #watchActions: Action[] = [
    { name: "Review the changes that wait for you", key: "Ctrl+R", run: () => this.#startReview() },
    { name: "Scroll up", key: "PageUp", run: () => this.#panels.scroll(-1) },
    { name: "Scroll down", key: "PageDown", run: () => this.#panels.scroll(1) },
    { name: "Leave", key: "Ctrl+C", run: () => this.#leave() },
  ];

  readonly #chatActions: Action[] = [
    { name: "Stop the agent, or leave when it isn't working", key: "Ctrl+C", run: () => this.#interrupt() },
    { name: "Review the changes that wait for you, as /review does", key: "Ctrl+R", run: () => this.#startReview() },
    { name: "Ask the model to look for gaps in the design", key: "/concerns", run: () => this.#concerns() },
    { name: "Hide or show the requirements and versions", key: "Ctrl+P", run: () => this.#togglePanels() },
    { name: "Scroll the requirements and versions up", key: "Alt+Up", run: () => this.#panels.scroll(-0.5) },
    { name: "Scroll the requirements and versions down", key: "Alt+Down", run: () => this.#panels.scroll(0.5) },
    { name: "Open a saved conversation", key: "Ctrl+L", run: () => this.#pickSession() },
    { name: "Start a new conversation", key: "Ctrl+N", run: () => this.#open(undefined) },
    { name: "Open or close every tool step", key: "Ctrl+T", run: () => this.#conversation.toggleAll() },
    {
      name: "Move through the tool steps, and Enter to open one",
      key: "Tab",
      run: () => this.#conversation.move("older"),
    },
    { name: "Scroll up", key: "PageUp", run: () => this.#conversation.scroll(-1) },
    { name: "Scroll down", key: "PageDown", run: () => this.#conversation.scroll(1) },
    { name: "Start a new line in the message", key: "Alt+Enter", run: () => this.#input.insertText("\n") },
    { name: "Leave", key: "/exit", run: () => this.#leave() },
  ];

  readonly #key = (key: KeyEvent) => {
    const name = `${key.ctrl ? "ctrl+" : ""}${key.meta || key.option ? "alt+" : ""}${key.shift ? "shift+" : ""}${key.name}`;
    const act = (run: () => void | Promise<void>) => {
      key.preventDefault();
      this.#closeMenu();
      void run();
    };
    if (this.#review) {
      // The review has every key. What isn't here is typed into its own box.
      if (name === "ctrl+c" || name === "escape") act(() => this.#review?.close());
      else if (name === "pageup") act(() => this.#review?.scroll(-1));
      else if (name === "pagedown") act(() => this.#review?.scroll(1));
      return;
    }
    if (name === "ctrl+c") return act(() => this.#interrupt());
    if (this.#menu) {
      // The open menu has the keys, apart from the ones that close it.
      if (name === "escape" || name === "ctrl+k") act(() => {});
      return;
    }
    if (name === "ctrl+k") return act(() => this.#commands());
    if (name === "ctrl+r") return act(() => this.#startReview());
    if (!this.options.chat) {
      if (name === "pageup") act(() => this.#panels.scroll(-1));
      else if (name === "pagedown") act(() => this.#panels.scroll(1));
      else key.preventDefault();
      return;
    }
    if (name === "ctrl+p") act(() => this.#togglePanels());
    else if (name === "alt+up") act(() => this.#panels.scroll(-0.5));
    else if (name === "alt+down") act(() => this.#panels.scroll(0.5));
    else if (name === "ctrl+l") act(() => this.#pickSession());
    else if (name === "ctrl+n") act(() => this.#open(undefined));
    else if (name === "ctrl+t") act(() => this.#conversation.toggleAll());
    else if (name === "tab") act(() => this.#conversation.move("older"));
    else if (name === "shift+tab") act(() => this.#conversation.move("newer"));
    else if (name === "pageup") act(() => this.#conversation.scroll(-1));
    else if (name === "pagedown") act(() => this.#conversation.scroll(1));
    else if (name === "escape") act(() => this.#conversation.unselect());
    else if (name === "return" && this.#conversation.selected && !this.#input.plainText)
      act(() => this.#conversation.toggle());
  };

  #entered() {
    const text = this.#input.plainText.trim();
    if (!text) return;
    const commands: Record<string, () => void | Promise<void>> = {
      "/exit": () => this.#leave(),
      "/review": () => this.#startReview(),
      "/concerns": () => this.#concerns(),
      "/sessions": () => this.#pickSession(),
      "/new": () => this.#open(undefined),
      "/help": () => this.#commands(),
    };
    const command = Object.hasOwn(commands, text) ? commands[text] : undefined;
    if (command) {
      this.#input.setText("");
      void command();
    } else if (this.#isFree()) {
      this.#input.setText("");
      this.#send(text);
    }
  }

  /** Whether something new may start. If not, it says why, and what was typed stays in the box. */
  #isFree(): boolean {
    if (this.#working) this.#drawStatus("The agent is still working. Ctrl-C stops it.");
    else if (this.#busy) this.#drawStatus(this.#busy);
    return !this.#working && !this.#busy;
  }

  #send(text: string) {
    const agent = this.#agent;
    if (!agent) return;
    this.#conversation.you(text);
    this.#work(agent, async (signal) => {
      const ended = await agent.send(text, signal);
      if (this.renderer.isDestroyed) return;
      this.#conversation.ended();
      if (ended.kind !== "answered") this.#conversation.patina(ended.message);
    });
  }

  #concerns() {
    const agent = this.#agent;
    if (!agent || !this.#isFree()) return;
    this.#conversation.you("/concerns");
    this.#work(agent, async (signal) => {
      const { words, note } = await agent.concerns(signal);
      if (this.renderer.isDestroyed) return;
      if (words) this.#conversation.reviewer(words);
      this.#conversation.patina(note);
    });
  }

  /** Something that the model does, which Ctrl-C stops. */
  #work(agent: AppAgent, run: (signal: AbortSignal) => Promise<void>) {
    this.#conversation.unselect();
    this.#conversation.view.scrollTo(this.#conversation.view.scrollHeight);
    const stop = new AbortController();
    const done = run(stop.signal)
      .catch((error) => {
        if (this.renderer.isDestroyed) return;
        this.#conversation.ended();
        this.#conversation.patina(message(error));
      })
      .finally(() => {
        this.#working = undefined;
        this.#usage = agent.usage;
        this.#drawStatus();
      });
    this.#working = { stop, since: Date.now(), done };
    this.#drawStatus();
  }

  /** As in the plain chat: the first Ctrl-C stops the agent, and one with nothing left to stop leaves. */
  #interrupt() {
    if (this.#working && !this.#working.stop.signal.aborted) {
      this.#working.stop.abort();
      this.#drawStatus();
    } else this.#leave();
  }

  readonly #event = (event: AgentEvent) => {
    const conversation = this.#conversation;
    // The window may be closed while the agent is still stopping.
    if (this.renderer.isDestroyed) return;
    if (event.type === "words") conversation.words(event.text);
    else if (event.type === "text") conversation.reply(event.text);
    else if (event.type === "tool") conversation.step(event.name, event.input);
    else if (event.type === "progress") conversation.progress(event.message);
    else if (event.type === "result") conversation.result(event.text, event.isError);
    else if (event.type === "notice") conversation.patina(event.message);
    else if (event.type === "usage") {
      this.#usage = event.total;
      this.#drawStatus();
    }
  };

  async #open(session: number | undefined) {
    const { chat } = this.options;
    if (!chat || !this.#isFree()) return;
    this.#busy = "Opening the conversation.";
    this.#drawStatus();
    try {
      const earlier = session === undefined ? undefined : chat.sessions().find((it) => it.id === session)?.model;
      const agent = await chat.open(session, this.#event);
      const last = this.#agent;
      this.#agent = agent;
      await last?.close();
      this.#usage = agent.usage;
      this.#conversation.clear();
      this.#conversation.patina(chat.intro);
      this.#conversation.restore(agent.messages);
      if (session !== undefined)
        this.#conversation.patina(
          `This is conversation ${session}, with ${agent.messages.length} messages.` +
            (earlier && earlier !== chat.model
              ? ` It was started with ${earlier}, and carries on now with ${chat.model}.`
              : ""),
        );
    } catch (error) {
      // Without any conversation there is nothing to show, so the command itself reports it.
      if (!this.#agent) throw error;
      this.#conversation.patina(`That conversation couldn't be opened. ${message(error)}`);
    } finally {
      this.#busy = undefined;
      this.#drawStatus();
    }
  }

  async #startReview() {
    if (!this.#isFree()) return;
    this.#busy = "Reviewing.";
    const screen = new ReviewScreen(this.renderer, this.#theme);
    const gone = () => screen.close(true);
    this.renderer.once("destroy", gone);
    // From here on, the keys belong to the review.
    this.#review = screen;
    this.#root.add(screen.box);
    try {
      await screen.run(() => this.options.review());
    } finally {
      this.#review = undefined;
      this.#busy = undefined;
      this.renderer.off("destroy", gone);
      if (!this.renderer.isDestroyed) {
        screen.box.destroyRecursively();
        this.#input.focus();
        this.#drawStatus();
      }
    }
  }

  #commands() {
    this.#openMenu(
      " Commands ",
      this.#actions.map((it) => ({ name: `${it.key.padEnd(10)} ${it.name}`, run: it.run })),
    );
  }

  #pickSession() {
    if (!this.#isFree()) return;
    const all = (this.options.chat?.sessions() ?? []).filter(
      (it) => it.messages > 0 && it.id !== this.#agent?.sessionId,
    );
    if (!all.length) return this.#drawStatus("There are no other saved conversations.");
    this.#openMenu(
      " Saved conversations ",
      all.reverse().map((it) => ({
        name: `${it.id}  ${it.createdAt.slice(0, 16).replace("T", " ")} UTC  ${clean(it.model)}  ${it.messages} messages`,
        run: () => this.#open(it.id),
      })),
    );
  }

  #openMenu(title: string, items: { name: string; run: () => void | Promise<void> }[]) {
    this.#closeMenu();
    const theme = this.#theme;
    const menu = new BoxRenderable(this.renderer, {
      position: "absolute",
      zIndex: 10,
      left: 2,
      right: 2,
      top: 2,
      height: Math.min(items.length + 2, Math.max(4, this.renderer.height - 4)),
      border: true,
      borderColor: theme.accent,
      backgroundColor: theme.raised,
      title,
    });
    const list = new SelectRenderable(this.renderer, {
      width: "100%",
      height: "100%",
      options: items.map(({ name }) => ({ name, description: "" })),
      showDescription: false,
      showScrollIndicator: true,
      wrapSelection: true,
      backgroundColor: theme.raised,
      focusedBackgroundColor: theme.raised,
      textColor: theme.text,
      focusedTextColor: theme.text,
      selectedBackgroundColor: theme.raised,
      selectedTextColor: theme.accent,
    });
    list.on(SelectRenderableEvents.ITEM_SELECTED, (index: number) => {
      this.#closeMenu();
      void items[index]?.run();
    });
    menu.add(list);
    this.#menu = menu;
    this.#root.add(menu);
    list.focus();
  }

  #closeMenu() {
    if (!this.#menu) return;
    this.#menu.destroyRecursively();
    this.#menu = undefined;
    this.#input.focus();
  }

  #togglePanels() {
    this.#panelsHidden = !this.#panelsHidden;
    this.#arrange();
  }

  #drawStatus(notice?: string) {
    if (this.renderer.isDestroyed) return;
    const { waiting } = this.#panels;
    const review = waiting
      ? `  │  ${waiting === 1 ? "1 change waits" : `${waiting} changes wait`} for you: Ctrl+R`
      : "";
    this.#status.fg = waiting ? this.#theme.warning : this.#theme.secondary;
    if (!this.options.chat) {
      this.#status.content = ` ${notice ?? this.#busy ?? "Watching"}${review}  │  Ctrl+K commands  │  Ctrl+C leaves`;
      return;
    }
    const working = this.#working;
    const state =
      notice ??
      this.#busy ??
      (working
        ? working.stop.signal.aborted
          ? "Stopping"
          : `Working, ${Math.round((Date.now() - working.since) / 1000)} s`
        : "Ready");
    const session = this.#agent ? `  │  Conversation ${this.#agent.sessionId}` : "";
    // The state and the way to the commands come first, because a narrow window cuts off the end.
    this.#status.content = ` ${state}${review}  │  Ctrl+K commands  │  ${clean(this.options.chat.spent?.(this.#usage, this.#agent?.costUnknown === true) ?? `${tokensOf(this.#usage).toLocaleString("en-GB")} tokens`)}  │  ${clean(this.options.chat.model)}${session}`;
  }
}

const tokensOf = (usage: Usage) => usage.inputTokens + usage.outputTokens;
