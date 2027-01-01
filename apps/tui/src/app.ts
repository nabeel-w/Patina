// The terminal app (#38, #39): the conversation with Patina's own agent, beside the requirements and versions. Without
// a conversation it shows only those, for work that another agent does. It shows what the core gives it and passes on
// what the person types. Only the core approves anything, and only for an answer typed on the review screen.
import { basename } from "node:path";
import { format } from "node:util";
import {
  BoxRenderable,
  type CliRenderer,
  createCliRenderer,
  InputRenderable,
  InputRenderableEvents,
  type KeyEvent,
  SelectRenderable,
  SelectRenderableEvents,
  TextAttributes,
  TextareaRenderable,
  TextRenderable,
} from "@opentui/core";
import type { AgentEvent, Message, Opinion, SessionInfo, Stop, Usage } from "@patina/agent";
import { Banner } from "./banner.ts";
import { Conversation, clean, toolName } from "./conversation.ts";
import { Panels, WIDE } from "./panels.ts";
import { type DrawPreview, PreviewScreen } from "./preview.ts";
import type { ProjectView, Review, VersionDetail } from "./project.ts";
import { ReviewScreen } from "./review.ts";
import { type Colours, chooseColours, type Theme, themeFor } from "./theme.ts";
import { VersionScreen } from "./version.ts";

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

/** One model in the list to pick from (#172). The core writes every word of it, and decides what it opens. */
export type ModelChoice = {
  id: string;
  /** The provider's name, such as "Anthropic". */
  provider: string;
  /** Empty for a note about the provider, such as that it has no key yet. */
  model: string;
  /** Such as its price. */
  detail: string;
  /** Why it can't be picked. */
  unavailable?: string;
};

export type Chat = {
  /** Undefined until a model is picked from the list. */
  model?: string;
  /** What the person reads before a conversation starts. */
  intro: string;
  /** The models to pick from. Without it, the model can't be changed here. */
  models?: () => Promise<ModelChoice[]>;
  /** Uses the model picked, and gives its name and what to read before carrying on with it. */
  useModel?: (id: string) => Promise<{ model: string; intro: string }>;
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
  /** Starts with the requirements and versions hidden, as in the desktop app, which shows its own. Ctrl+P shows them. */
  panelsHidden?: boolean;
  /** Calls `show` with the project now and after every change to it, until the returned function is called. */
  watch(show: (view: ProjectView) => void): () => void;
  /** The changes that wait for the person. Called only when they ask for the review. */
  review(): Promise<Review>;
  /** Opens the part in a window of its own, or brings that to the front (#276). `problem` says why it couldn't. */
  window?: () => Promise<{ problem?: string }>;
  /** Draws the last part built, here in the terminal. Without this and `window`, the app shows no part. */
  preview?: DrawPreview;
  /** One saved version's results, and what changed from the one before. Without it, versions can't be opened. */
  version?: (number: number) => Promise<VersionDetail>;
  /** For tests. */
  renderer?: CliRenderer;
};

/** One command, with its key, its slash command, or both. Ctrl+K and the hints above the message box both list these. */
type Action = { name: string; key?: string; slash?: string; run: () => unknown };
type MenuItem = { name: string; run: () => unknown };
/** The agent's current turn: how to stop it, when it started, when it has ended, and the tool it is running. */
type Working = { stop: AbortController; since: number; done: Promise<void>; tool?: string };

/** A mark that moves while the agent works, so that a long build doesn't look stuck. Characters, not colour. */
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** How often the status line is drawn again, and how long a notice in it stays. */
const TICK_MS = 250;
const NOTICE_MS = 5000;

/** How many slash commands the hints above the message box show at once. */
const HINTS = 6;

/** How long leaving waits for the agent to stop and save its work. */
const LEAVE_MS = 5000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runApp(options: AppOptions): Promise<void> {
  const colours = options.colours ?? chooseColours();
  const theme = themeFor(colours);
  // Before the screen opens, so that nothing a library prints can land on it. A test's own renderer has no screen.
  const release = options.renderer ? () => {} : holdErrors();
  let renderer: CliRenderer;
  try {
    renderer = options.renderer ?? (await openScreen(theme));
  } catch (error) {
    release();
    throw error;
  }
  const app = new App(options, renderer, theme, colours);
  try {
    await app.start();
    await app.left;
  } finally {
    await app.close();
    renderer.destroy();
    // Anything printed before the ordinary screen is back would be lost, such as why the command failed.
    await renderer.closed;
    release();
  }
}

/** The most text kept from standard error while the app has the screen. */
const HELD_CHARACTERS = 20_000;

/**
 * Keeps what is written to standard error off the screen, where it would lie over the conversation until the window is
 * resized (#235). The returned function writes the newest of it, once the ordinary screen is back.
 */
export function holdErrors(stream: Pick<NodeJS.WriteStream, "write"> = process.stderr): () => void {
  const { write } = stream;
  const saved = { error: console.error, warn: console.warn };
  let held = "";
  const keep = (text: string) => {
    held = (held + text).slice(-HELD_CHARACTERS);
  };
  stream.write = ((data: string | Uint8Array, ...rest: unknown[]) => {
    keep(typeof data === "string" ? data : new TextDecoder().decode(data));
    const done = rest.at(-1);
    if (typeof done === "function") done();
    return true;
  }) as typeof stream.write;
  // Bun's console writes to standard error by itself, not through the stream.
  console.error = console.warn = (...args: unknown[]) => keep(`${format(...args)}\n`);
  return () => {
    stream.write = write;
    Object.assign(console, saved);
    if (held) stream.write(held);
    held = "";
  };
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
  #panelsHidden: boolean;
  #review: ReviewScreen | undefined;
  #agent: AppAgent | undefined;
  #usage: Usage = { inputTokens: 0, outputTokens: 0 };
  #working: Working | undefined;
  /** What the status line says for a while in place of the state, such as why a message wasn't sent. */
  #notice: { text: string; until: number } | undefined;
  /** The messages the person sent in this conversation, oldest first, for Up and Down. */
  #history: string[] = [];
  /** Where Up and Down have got to, and what was being typed before. */
  #recall: { index: number; draft: string } | undefined;
  /** Opening a conversation, or away for a review. Nothing else may start meanwhile. */
  #busy: string | undefined;
  /** The part, over the conversation. */
  #preview: PreviewScreen | undefined;
  /** A saved version, over everything else. */
  #version: VersionScreen | undefined;
  #menu: { box: BoxRenderable; list: SelectRenderable; items: MenuItem[]; shown: MenuItem[] } | undefined;
  /** The slash commands that match what is typed, above the message box. */
  readonly #hints: TextRenderable;
  #hinted: Action[] = [];
  readonly #clock: ReturnType<typeof setInterval>;
  readonly #theme: Theme;
  readonly #colours: Colours;
  /** What a new conversation opens with, until the first message. */
  #banner: Banner | undefined;
  /** The model in use, and what to read before talking to it. They change when another model is picked. */
  #model: string | undefined;
  #intro: string;
  /** Opening a conversation for a model just picked, whose failure is told in the conversation, not by leaving. */
  #picking = false;

  constructor(
    private readonly options: AppOptions,
    private readonly renderer: CliRenderer,
    theme: Theme,
    colours: Colours,
  ) {
    this.left = new Promise((resolve) => {
      this.#leave = resolve;
    });
    this.#theme = theme;
    this.#colours = colours;
    this.#model = options.chat?.model;
    this.#intro = options.chat?.intro ?? "";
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
    this.#panelsHidden = Boolean(options.chat && options.panelsHidden);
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
      onContentChange: () => this.#hint(),
      placeholder: "Describe the part you need",
      placeholderColor: theme.secondary,
      textColor: theme.text,
      focusedTextColor: theme.text,
      backgroundColor: theme.background,
      focusedBackgroundColor: theme.background,
    });
    box.add(this.#input);
    this.#hints = new TextRenderable(renderer, {
      fg: theme.secondary,
      flexShrink: 0,
      paddingLeft: 1,
      wrapMode: "none",
      visible: false,
    });
    this.#status = new TextRenderable(renderer, {
      fg: theme.secondary,
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
    });
    for (const part of [header, this.#middle, ...(options.chat ? [this.#hints, box] : []), this.#status])
      root.add(part);
    renderer.root.add(root);
    renderer.keyInput.on("keypress", this.#key);
    renderer.once("destroy", this.#leave);
    renderer.on("resize", this.#arrange);
    this.#arrange();
    this.#input.focus();
    this.#clock = setInterval(() => this.#drawStatus(), TICK_MS);
    this.#drawStatus();
    this.#stopWatching = options.watch((view) => {
      if (renderer.isDestroyed) return;
      this.#panels.show(view);
      this.#drawStatus();
      // Without a conversation there are no tool steps to say that a part was built, so any change draws it again.
      if (!options.chat) void this.#preview?.refresh();
    });
  }

  /** docs/design.md: beside the conversation, or below it in a narrow window. */
  readonly #arrange = () => {
    if (this.renderer.isDestroyed) return;
    const wide = this.renderer.width >= WIDE;
    this.#middle.flexDirection = wide ? "row" : "column";
    this.#panels.view.visible = !this.#panelsHidden;
    this.#panels.place(this.options.chat ? (wide ? "beside" : "below") : "alone");
    this.#placePreview();
    this.#version?.place(this.renderer.width, this.renderer.height);
    this.#review?.resized();
  };

  #fitBanner() {
    const { width, height } = this.renderer;
    const shown = !this.#panelsHidden;
    // The conversation's padding takes two columns, and its scroll bar one more. The header, the message box and the
    // status line take five rows.
    const room = Number(this.#conversation.view.marginRight) || 0;
    const columns = width - (shown ? this.#panels.besideColumns : 0) - room - 3;
    const rows = height - 5 - (shown ? this.#panels.belowRows : 0);
    this.#banner?.fit(columns, rows, width);
  }

  /** The first message takes the banner away, and the conversation follows its newest lines again. */
  #dropBanner() {
    if (!this.#banner) return;
    this.#banner.box.destroyRecursively();
    this.#banner = undefined;
    this.#conversation.view.stickyStart = "bottom";
  }

  async start() {
    const { chat } = this.options;
    if (!chat) return;
    if (this.#model) return this.#open(chat.resume);
    // No model yet, so the conversation waits for one to be picked.
    this.#conversation.patina(this.#intro);
    await this.#pickModel();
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
    if (!this.options.chat)
      return this.#watchActions.filter(
        (it) =>
          (it.key !== "Ctrl+G" || this.#showsPart) &&
          (it.run !== this.#picture || this.options.preview) &&
          (it.key !== "Ctrl+Y" || this.options.version),
      );
    // Without a list of models, the model can't be changed here, and without a way to draw it, there is no part.
    return this.#chatActions.filter(
      (it) =>
        (it.slash !== "/model" || this.options.chat?.models) &&
        (it.key !== "Ctrl+G" || this.#showsPart) &&
        (it.run !== this.#picture || this.options.preview) &&
        (it.slash !== "/versions" || this.options.version),
    );
  }

  get #showsPart() {
    return Boolean(this.options.window || this.options.preview);
  }

  readonly #picture = () => this.#showPreview();

  readonly #watchActions: Action[] = [
    { name: "List every command", key: "Ctrl+K", run: () => this.#commands() },
    { name: "Open the part in a window", key: "Ctrl+G", run: () => this.#showPart() },
    { name: "Draw the part here, in the terminal", run: this.#picture },
    { name: "Open a saved version", key: "Ctrl+Y", run: () => this.#pickVersion() },
    { name: "Review the changes that wait for you", key: "Ctrl+R", run: () => this.#startReview() },
    { name: "Scroll up", key: "PageUp", run: () => this.#panels.scroll(-1) },
    { name: "Scroll down", key: "PageDown", run: () => this.#panels.scroll(1) },
    { name: "Leave", key: "Ctrl+C", run: () => this.#askToLeave() },
  ];

  readonly #chatActions: Action[] = [
    { name: "Review the changes that wait for you", key: "Ctrl+R", slash: "/review", run: () => this.#startReview() },
    { name: "List every command", key: "Ctrl+K", slash: "/help", run: () => this.#commands() },
    { name: "Ask the model to look for gaps in the design", slash: "/concerns", run: () => this.#concerns() },
    { name: "Hide or show the requirements and versions", key: "Ctrl+P", run: () => this.#togglePanels() },
    { name: "Scroll the requirements and versions up", key: "Alt+Up", run: () => this.#panels.scroll(-0.5) },
    { name: "Scroll the requirements and versions down", key: "Alt+Down", run: () => this.#panels.scroll(0.5) },
    { name: "Choose the model", key: "Ctrl+O", slash: "/model", run: () => this.#pickModel() },
    { name: "Open the part in a window", key: "Ctrl+G", slash: "/view", run: () => this.#showPart() },
    { name: "Draw the part here, or draw it again", slash: "/picture", run: this.#picture },
    { name: "Open a saved version", key: "Ctrl+Y", slash: "/versions", run: () => this.#pickVersion() },
    { name: "Clear the screen", key: "Ctrl+L", slash: "/clear", run: () => this.#clear() },
    { name: "Open a saved conversation", key: "Ctrl+S", slash: "/sessions", run: () => this.#pickSession() },
    { name: "Start a new conversation", key: "Ctrl+N", slash: "/new", run: () => this.#open(undefined) },
    { name: "Open or close every tool step", key: "Ctrl+T", run: () => this.#conversation.toggleAll() },
    {
      name: "Move through the tool steps, and Enter to open one",
      key: "Tab",
      run: () => this.#conversation.move("older"),
    },
    { name: "Scroll up", key: "PageUp", run: () => this.#conversation.scroll(-1) },
    { name: "Scroll down", key: "PageDown", run: () => this.#conversation.scroll(1) },
    { name: "Start a new line in the message", key: "Alt+Enter", run: () => this.#input.insertText("\n") },
    // Last, and never leaving at once: the first item is already chosen when the menu opens (#235).
    { name: "Stop the agent", key: "Ctrl+C", run: () => this.#stopAgent() },
    { name: "Leave", slash: "/exit", run: () => this.#askToLeave() },
  ];

  readonly #key = (key: KeyEvent) => {
    const name = `${key.ctrl ? "ctrl+" : ""}${key.meta || key.option ? "alt+" : ""}${key.shift ? "shift+" : ""}${key.name}`;
    const act = (run: () => unknown) => {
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
    if (this.#version) {
      // An open version has the keys. Ctrl-C closes it, as it closes the review, rather than leaving.
      if (name === "escape" || name === "ctrl+y" || name === "ctrl+c") return act(() => this.#closeVersion());
      if (name === "pageup" || name === "up") return act(() => this.#version?.scroll(name === "up" ? -0.2 : -1));
      if (name === "pagedown" || name === "down") return act(() => this.#version?.scroll(name === "down" ? 0.2 : 1));
      return key.preventDefault();
    }
    if (name === "ctrl+c") return act(() => this.#interrupt());
    if (this.#menu) {
      // The open menu has the keys: typing filters it, the arrows move and Enter picks.
      const { list } = this.#menu;
      const moves: Record<string, () => void> = {
        up: () => list.moveUp(),
        down: () => list.moveDown(),
        pageup: () => list.moveUp(5),
        pagedown: () => list.moveDown(5),
        return: () => list.selectCurrent(),
        kpenter: () => list.selectCurrent(),
      };
      if (name === "escape" || name === "ctrl+k") act(() => {});
      else if (Object.hasOwn(moves, name)) {
        key.preventDefault();
        moves[name]?.();
      }
      return;
    }
    if (name === "ctrl+k") return act(() => this.#commands());
    if (name === "ctrl+r") return act(() => this.#startReview());
    if (name === "ctrl+g") return act(() => (this.#preview ? this.#closePreview() : this.#showPart()));
    if (name === "ctrl+y") return act(() => this.#pickVersion());
    if (this.#preview) {
      const preview = this.#preview;
      if (name === "escape") return act(() => this.#closePreview());
      // The arrows move the cursor in a message being written, so they turn the part only when there is none.
      const empty = !this.options.chat || !this.#input.plainText;
      if (name === "left" && empty) return act(() => preview.turn(-1));
      if (name === "right" && empty) return act(() => preview.turn(1));
    }
    if (!this.options.chat) {
      if (name === "pageup") act(() => this.#panels.scroll(-1));
      else if (name === "pagedown") act(() => this.#panels.scroll(1));
      else key.preventDefault();
      return;
    }
    if (name === "ctrl+p") act(() => this.#togglePanels());
    else if (name === "alt+up") act(() => this.#panels.scroll(-0.5));
    else if (name === "alt+down") act(() => this.#panels.scroll(0.5));
    else if (name === "ctrl+l") act(() => this.#clear());
    else if (name === "ctrl+s") act(() => this.#pickSession());
    else if (name === "ctrl+o") act(() => this.#pickModel());
    else if (name === "ctrl+n") act(() => this.#open(undefined));
    else if (name === "ctrl+t") act(() => this.#conversation.toggleAll());
    else if (name === "up" && this.#canRecall("up")) act(() => this.#recallMessage(-1));
    else if (name === "down" && this.#canRecall("down")) act(() => this.#recallMessage(1));
    else if (name === "tab" && this.#hinted.length) act(() => this.#complete());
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
    // A message that starts with "/" is a command, so a mistyped one isn't sent to the model. "//" sends one "/".
    if (text.startsWith("/") && !text.startsWith("//")) {
      const command = this.#actions.find((it) => it.slash === text);
      if (!command) {
        const word = clean(text.split(/\s/)[0] ?? text).slice(0, 30);
        this.#drawStatus(
          `${word} isn't a command. Ctrl+K lists them. Start with // to send a message that begins with /.`,
        );
        return;
      }
      this.#input.setText("");
      // Typed in full, so there is nothing left to ask.
      if (command.slash === "/exit") return this.#leave();
      void command.run();
    } else if (!this.#agent) {
      this.#drawStatus("Choose a model first, with Ctrl+O or /model.");
    } else if (this.#isFree()) {
      this.#input.setText("");
      this.#send(text.startsWith("//") ? text.slice(1) : text, text);
    }
  }

  /** Up on the first line of the message box, or Down on its last line while going through earlier messages. */
  #canRecall(direction: "up" | "down"): boolean {
    if (!this.#history.length) return false;
    const { row } = this.#input.logicalCursor;
    if (direction === "up") return row === 0;
    return this.#recall !== undefined && row === this.#input.plainText.split("\n").length - 1;
  }

  /** Brings back an earlier message, or what was being typed after the newest one. */
  #recallMessage(step: -1 | 1) {
    const recall = this.#recall ?? { index: this.#history.length, draft: this.#input.plainText };
    const index = Math.max(0, Math.min(this.#history.length, recall.index + step));
    const text = index === this.#history.length ? recall.draft : (this.#history[index] ?? "");
    this.#recall = index === this.#history.length ? undefined : { ...recall, index };
    this.#input.setText(text);
    this.#input.cursorOffset = text.length;
  }

  /** Lists the slash commands that start with what is typed, while it is one word that starts with "/". */
  #hint() {
    const text = this.#input.plainText;
    this.#hinted =
      /^\/[^\s/]*$/.test(text) && this.options.chat
        ? this.#actions.filter((it) => it.slash?.startsWith(text) && it.slash !== text)
        : [];
    this.#hints.visible = this.#hinted.length > 0;
    this.#placePreview();
    const width = Math.max(...this.#hinted.map((it) => it.slash?.length ?? 0), 0) + 2;
    this.#hints.content = this.#hinted
      .slice(0, HINTS)
      .map((it, index) => `${index ? " " : "›"} ${(it.slash ?? "").padEnd(width)}${it.name}`)
      .concat(
        this.#hinted.length > HINTS
          ? [`  and ${this.#hinted.length - HINTS} more. Tab completes.`]
          : ["  Tab completes."],
      )
      .join("\n");
  }

  /** Completes the first slash command that the hints show. */
  #complete() {
    const [first] = this.#hinted;
    if (!first?.slash) return;
    this.#input.setText(first.slash);
    this.#input.cursorOffset = first.slash.length;
    this.#hint();
  }

  /** Whether something new may start. If not, it says why, and what was typed stays in the box. */
  #isFree(): boolean {
    if (this.#working) this.#drawStatus("The agent is still working. Ctrl-C stops it.");
    else if (this.#busy) this.#drawStatus(this.#busy);
    return !this.#working && !this.#busy;
  }

  /** `typed` is what Up brings back, which may start with "//" where the message starts with "/". */
  #send(text: string, typed = text) {
    const agent = this.#agent;
    if (!agent) return;
    this.#history.push(typed);
    this.#recall = undefined;
    this.#dropBanner();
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
    if (!agent) return this.#drawStatus("Choose a model first, with Ctrl+O or /model.");
    if (!this.#isFree()) return;
    this.#dropBanner();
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
    // Set before the agent starts, because its first events can come before it returns.
    const working: Working = { stop, since: Date.now(), done: Promise.resolve() };
    this.#working = working;
    working.done = run(stop.signal)
      .catch((error) => {
        if (this.renderer.isDestroyed) return;
        this.#conversation.ended();
        this.#conversation.patina(message(error));
      })
      .finally(() => {
        this.#working = undefined;
        // A notice about the work that has ended no longer applies.
        this.#notice = undefined;
        this.#usage = agent.usage;
        this.#drawStatus();
      });
    this.#drawStatus();
  }

  /** From the menu, which must never close the app when there is nothing to stop. */
  #stopAgent() {
    if (this.#working) this.#interrupt();
    else this.#drawStatus("The agent isn't working, so there is nothing to stop.");
  }

  /** "Stay" is first, so that Enter pressed twice doesn't leave. */
  #askToLeave() {
    this.#openMenu(" Leave Patina? ", [
      { name: "Stay", run: () => {} },
      { name: "Leave. The conversation is saved", run: () => this.#leave() },
    ]);
  }

  /** An empty screen for the same conversation. The model still knows all of it, and opening it again shows it. */
  #clear() {
    if (!this.#isFree()) return;
    this.#conversation.clear();
    this.#banner = undefined;
    this.#conversation.view.stickyStart = "bottom";
    this.#drawStatus("Cleared the screen. The conversation goes on, and /new starts another one.");
  }

  /** As in the plain chat: the first Ctrl-C stops the agent, and one with nothing left to stop leaves. */
  #interrupt() {
    if (this.#working && !this.#working.stop.signal.aborted) {
      this.#notice = undefined;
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
    else if (event.type === "tool") {
      conversation.step(event.name, event.input);
      if (this.#working) this.#working.tool = toolName(event.name);
    } else if (event.type === "result") {
      conversation.result(event.text, event.isError);
      if (this.#working) this.#working.tool = undefined;
      // A new part may have been built, so the one shown is drawn again.
      if (!event.isError && (event.name === "build" || event.name === "check")) void this.#preview?.refresh();
    } else if (event.type === "progress") conversation.progress(event.message);
    else if (event.type === "notice") conversation.patina(event.message);
    else if (event.type === "usage") {
      this.#usage = event.total;
      this.#drawStatus();
    }
  };

  /** Whether a conversation was opened. */
  async #open(session: number | undefined): Promise<boolean> {
    const { chat } = this.options;
    if (!chat) return false;
    if (!this.#model) {
      this.#drawStatus("Choose a model first, with Ctrl+O or /model.");
      return false;
    }
    if (!this.#isFree()) return false;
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
      this.#banner = undefined;
      // A new conversation opens with the banner, from the top. A saved one opens at its newest lines, as before.
      if (session === undefined && !agent.messages.length) {
        this.#banner = new Banner(this.renderer, this.#theme, this.#colours, this.#model);
        this.#conversation.view.add(this.#banner.box);
        this.#fitBanner();
      }
      this.#conversation.view.stickyStart = this.#banner ? "top" : "bottom";
      this.#conversation.patina(this.#intro);
      this.#conversation.restore(agent.messages);
      // What was sent, as it would have to be typed: a message that starts with "/" was typed with "//".
      this.#history = agent.messages.flatMap((it) =>
        it.role === "user" && !it.fromPatina ? [it.text.startsWith("/") ? `/${it.text}` : it.text] : [],
      );
      this.#recall = undefined;
      if (session !== undefined)
        this.#conversation.patina(
          `This is conversation ${session}, with ${agent.messages.length} messages.` +
            (earlier && earlier !== this.#model
              ? ` It was started with ${earlier}, and carries on now with ${this.#model}.`
              : ""),
        );
      return true;
    } catch (error) {
      // Without any conversation there is nothing to show, so the command itself reports it.
      if (!this.#agent && !this.#picking) throw error;
      this.#conversation.patina(`That conversation couldn't be opened. ${message(error)}`);
      return false;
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

  /** The list of models. Picking one carries the conversation on with it, or starts the first one. */
  async #pickModel() {
    const { chat } = this.options;
    if (!chat?.models || !chat.useModel || !this.#isFree()) return;
    this.#busy = "Listing the models.";
    this.#drawStatus();
    let choices: ModelChoice[];
    try {
      choices = await chat.models();
    } catch (error) {
      this.#conversation.patina(`The models couldn't be listed. ${message(error)}`);
      return;
    } finally {
      this.#busy = undefined;
      this.#drawStatus();
    }
    if (this.renderer.isDestroyed) return;
    const width = (pick: (it: ModelChoice) => string) =>
      Math.min(40, Math.max(0, ...choices.map((it) => pick(it).length)));
    const [providers, models] = [width((it) => it.provider), width((it) => it.model)];
    this.#openMenu(
      " Models ",
      choices.map((choice) => ({
        name: `${clean(choice.provider).padEnd(providers)}  ${clean(choice.model).padEnd(models)}  ${choice.unavailable ? "– " : ""}${clean(choice.unavailable ?? choice.detail)}`,
        run: () => this.#useModel(choice),
      })),
    );
  }

  async #useModel(choice: ModelChoice) {
    const { chat } = this.options;
    if (!chat?.useModel) return;
    // A model that can't be used says why, where there is room for the whole reason.
    if (choice.unavailable) return this.#conversation.patina(choice.unavailable);
    if (!this.#isFree()) return;
    const first = !this.#model;
    this.#busy = `Opening ${clean(choice.model)}.`;
    this.#drawStatus();
    let used: { model: string; intro: string };
    try {
      used = await chat.useModel(choice.id);
    } catch (error) {
      this.#conversation.patina(`${clean(choice.model)} couldn't be used. ${message(error)}`);
      return;
    } finally {
      this.#busy = undefined;
      this.#drawStatus();
    }
    // The conversation so far carries on with the new model, as --resume does. The first one starts as asked. If it
    // can't, the model before stays, with what was said about it, so the screen never names a model not in use.
    const before = { model: this.#model, intro: this.#intro };
    this.#model = used.model;
    this.#intro = used.intro;
    this.#picking = true;
    try {
      if (!(await this.#open(first ? chat.resume : this.#agent?.sessionId))) {
        this.#model = before.model;
        this.#intro = before.intro;
        this.#conversation.patina(
          before.model ? `${before.model} is still the model in use.` : "Choose another model, with Ctrl+O or /model.",
        );
      }
    } finally {
      this.#picking = false;
      this.#drawStatus();
    }
  }

  #commands() {
    const slashes = this.options.chat ? 10 : 0;
    this.#openMenu(
      " Commands ",
      this.#actions.map((it) => ({
        name: `${(it.key ?? "").padEnd(9)} ${slashes ? (it.slash ?? "").padEnd(slashes) : ""}${it.name}`,
        run: it.run,
      })),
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
        // One line each, because this text comes from the project.
        name: clean(
          `${it.id}  ${it.createdAt.slice(0, 16).replace("T", " ")} UTC  ${it.model}  ${it.messages} messages`,
        ).replaceAll("\n", " "),
        run: () => this.#open(it.id),
      })),
    );
  }

  /** A list to pick from, with a box above it that filters it as the person types. */
  #openMenu(title: string, items: MenuItem[]) {
    this.#closeMenu();
    const theme = this.#theme;
    const menu = new BoxRenderable(this.renderer, {
      position: "absolute",
      // Above the part and an open version, which are 15 and 18, and below the review, which is 20.
      zIndex: 19,
      left: 2,
      right: 2,
      top: 2,
      height: Math.min(items.length + 4, Math.max(6, this.renderer.height - 4)),
      border: true,
      borderColor: theme.accent,
      backgroundColor: theme.raised,
      flexDirection: "column",
      title,
    });
    const filter = new InputRenderable(this.renderer, {
      width: "100%",
      flexShrink: 0,
      placeholder: "Type to filter",
      placeholderColor: theme.secondary,
      textColor: theme.text,
      focusedTextColor: theme.text,
      backgroundColor: theme.raised,
      focusedBackgroundColor: theme.raised,
    });
    const nothing = new TextRenderable(this.renderer, {
      content: "Nothing matches.",
      fg: theme.secondary,
      flexShrink: 0,
      visible: false,
    });
    const list = new SelectRenderable(this.renderer, {
      width: "100%",
      flexGrow: 1,
      marginTop: 1,
      options: this.#fitted(items),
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
    const state = { box: menu, list, items, shown: items };
    list.on(SelectRenderableEvents.ITEM_SELECTED, (index: number) => {
      const chosen = state.shown[index];
      this.#closeMenu();
      void chosen?.run();
    });
    filter.on(InputRenderableEvents.INPUT, () => {
      state.shown = matching(items, filter.plainText);
      list.options = this.#fitted(state.shown);
      list.setSelectedIndex(0);
      nothing.visible = !state.shown.length;
    });
    for (const part of [filter, nothing, list]) menu.add(part);
    this.#menu = state;
    this.#root.add(menu);
    filter.focus();
  }

  /** The names as they fit the menu, with "…" where one is cut. Filtering still looks at the whole name. */
  #fitted(items: MenuItem[]) {
    // The menu's place takes four columns, its border two, and the list's mark and scroll bar four.
    const columns = Math.max(10, this.renderer.width - 10);
    return items.map(({ name }) => ({ name: cut(name, columns), description: "" }));
  }

  #closeMenu() {
    if (!this.#menu) return;
    this.#menu.box.destroyRecursively();
    this.#menu = undefined;
    this.#input.focus();
  }

  /** The saved versions, from the panel, to pick one to open. */
  #pickVersion() {
    if (!this.options.version) return;
    const rows = this.#panels.versions;
    if (!rows.length) return this.#drawStatus("No versions are saved yet.");
    this.#openMenu(
      " Versions ",
      rows.map((row) => ({
        name: `${clean(row.label).padEnd(14)} ${clean(row.text)}`,
        run: () => (row.version === undefined ? undefined : this.#openVersion(row.version)),
      })),
    );
  }

  async #openVersion(number: number) {
    const read = this.options.version;
    if (!read) return;
    this.#closeVersion();
    const screen = new VersionScreen(this.renderer, this.#theme, `Version ${number}`);
    screen.place(this.renderer.width, this.renderer.height);
    this.#version = screen;
    this.#root.add(screen.box);
    let text: string;
    try {
      text = (await read(number)).text;
    } catch (error) {
      text = `Version ${number} can't be read. ${message(error)}`;
    }
    if (this.#version === screen && !this.renderer.isDestroyed) screen.show(text);
  }

  #closeVersion() {
    this.#version?.close();
    this.#version = undefined;
  }

  /**
   * The part in a window of its own. Where none can open, such as over SSH, it is drawn here, with the reason. Ctrl+G
   * then closes it again.
   */
  async #showPart() {
    if (!this.options.window) return this.#showPreview();
    this.#drawStatus("Opening the part in a window.");
    let problem: string | undefined;
    try {
      ({ problem } = await this.options.window());
    } catch (error) {
      problem = message(error);
    }
    if (this.renderer.isDestroyed) return;
    if (!problem) {
      this.#closePreview();
      return this.#drawStatus("The part is in its own window. Ctrl+G brings it to the front.");
    }
    // Said where the part is drawn, or in the status line when it can't be drawn either.
    if (!this.options.preview) return this.#drawStatus(clean(problem));
    this.#drawStatus("The part is drawn here.");
    this.#showPreview(problem);
  }

  /** Draws the part here, or draws it again if it is already shown. `why` says why it isn't in a window. */
  #showPreview(why?: string) {
    if (!this.options.preview) return this.#drawStatus("This terminal can't show the part.");
    if (!this.#preview) {
      this.#preview = new PreviewScreen(this.renderer, this.#theme, this.options.preview, why);
      this.#root.add(this.#preview.box);
      this.#placePreview();
    }
    void this.#preview.refresh();
  }

  #closePreview() {
    this.#preview?.close();
    this.#preview = undefined;
    this.#placePreview();
  }

  /**
   * Beside the conversation in a wide window, over the requirements and versions, and over everything in a narrow one.
   * It is often wider than those, so the conversation makes room for it, or the ends of its lines would be covered
   * (#276). Without a conversation it has the window. The message box and the status line stay in view.
   */
  #placePreview() {
    const { width } = this.renderer;
    const beside = this.#preview && this.options.chat && width >= WIDE;
    const side = beside ? Math.max(this.#panels.besideColumns, Math.floor(width * 0.45)) : 0;
    const panels = this.#panelsHidden ? 0 : this.#panels.besideColumns;
    this.#conversation.view.marginRight = Math.max(0, side - panels);
    this.#fitBanner();
    if (!this.#preview) return;
    const below = this.options.chat ? 4 + (this.#hints.visible ? Math.min(this.#hinted.length, HINTS) + 1 : 0) : 1;
    this.#preview.place(width - (side || width), side || width, below);
  }

  #togglePanels() {
    this.#panelsHidden = !this.#panelsHidden;
    this.#arrange();
  }

  #drawStatus(text?: string) {
    if (this.renderer.isDestroyed) return;
    const now = Date.now();
    if (text) this.#notice = { text, until: now + NOTICE_MS };
    if (this.#notice && this.#notice.until <= now) this.#notice = undefined;
    const notice = this.#notice?.text;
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
          : `${SPINNER[Math.floor(now / TICK_MS) % SPINNER.length]} Working, ${Math.round((now - working.since) / 1000)} s${working.tool ? `, ${working.tool}` : ""}`
        : "Ready");
    const session = this.#agent ? `  │  Conversation ${this.#agent.sessionId}` : "";
    // The state and the way to the commands come first, because a narrow window cuts off the end.
    this.#status.content = ` ${state}${review}  │  Ctrl+K commands  │  ${clean(this.options.chat.spent?.(this.#usage, this.#agent?.costUnknown === true) ?? `${tokensOf(this.#usage).toLocaleString("en-GB")} tokens`)}  │  ${clean(this.#model ?? "No model yet")}${session}`;
  }
}

/** The start of a line, with "…" when some of it doesn't fit. */
export function cut(text: string, columns: number): string {
  if (Bun.stringWidth(text) <= columns) return text;
  let kept = "";
  for (const character of text) {
    if (Bun.stringWidth(kept + character) > columns - 1) break;
    kept += character;
  }
  return `${kept.trimEnd()}…`;
}

const tokensOf = (usage: Usage) => usage.inputTokens + usage.outputTokens;

/** The items whose text has every word typed, in any order and case. */
export function matching<T extends { name: string }>(items: T[], typed: string): T[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((it) => words.every((word) => it.name.toLowerCase().includes(word)));
}
