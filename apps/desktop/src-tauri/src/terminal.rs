//! Terminal panels (#53): the person's own Claude Code, or one of Patina's own account commands, each in a
//! pseudo-terminal that the window draws with xterm.js. The window names only which of these to start. The program,
//! its arguments and its folder are chosen here, so the page can't run anything else.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;

/// The providers that `patina keys` knows. A test compares this list with PROVIDER_NAMES in packages/agent.
pub const PROVIDERS: [&str; 5] = ["anthropic", "openai", "bedrock", "openrouter", "gateway"];

/// What a panel runs. Nothing else can be started from the window.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Kind {
    /// The person's own, unmodified Claude Code, found on their PATH, with Patina's tools connected.
    Claude,
    /// `patina keys set <provider>`, which asks for the key without showing it, in the settings.
    KeysSet(&'static str),
    /// `patina keys remove <provider>`.
    KeysRemove(&'static str),
    /// `patina chatgpt sign-in`, which opens the browser.
    ChatGptSignIn,
    ChatGptSignOut,
    /// `patina disconnect claude`.
    ClaudeDisconnect,
}

impl Kind {
    pub fn parse(name: &str) -> Result<Kind, String> {
        let provider = |rest: &str| {
            PROVIDERS
                .iter()
                .find(|it| **it == rest)
                .copied()
                .ok_or_else(|| format!("Patina has no provider called \"{rest}\"."))
        };
        match name {
            "claude" => Ok(Kind::Claude),
            "chatgpt-sign-in" => Ok(Kind::ChatGptSignIn),
            "chatgpt-sign-out" => Ok(Kind::ChatGptSignOut),
            "claude-disconnect" => Ok(Kind::ClaudeDisconnect),
            _ => match name.split_once(':') {
                Some(("keys-set", rest)) => Ok(Kind::KeysSet(provider(rest)?)),
                Some(("keys-remove", rest)) => Ok(Kind::KeysRemove(provider(rest)?)),
                _ => Err(format!("Patina has no panel called \"{name}\".")),
            },
        }
    }

    /// Panels of the same place: opening one closes the one before. The settings share one.
    fn place(self) -> u8 {
        match self {
            Kind::Claude => 0,
            _ => 1,
        }
    }
}

/// What the window is told, as the "terminal" event. `data` is the program's output in base64, as it came.
#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum TerminalEvent {
    Output { id: u64, data: String },
    Exited { id: u64, code: Option<u32> },
}

/// The program, its arguments and its folder for a panel. `core` is Patina's own program, and `path` the PATH to look
/// for Claude Code in.
pub fn command_for(
    kind: Kind,
    core: &Path,
    project: &str,
    path: Option<OsString>,
) -> Result<(PathBuf, Vec<String>), String> {
    match kind {
        Kind::Claude => {
            let claude = find_on_path("claude", path).ok_or(
                "Claude Code isn't installed, or isn't on your PATH. Install it from https://claude.com/claude-code, \
                 sign in once in a terminal, then open this panel again.",
            )?;
            Ok((claude, vec![]))
        }
        Kind::ClaudeDisconnect => Ok((
            core.to_path_buf(),
            vec![
                "disconnect".into(),
                "claude".into(),
                "--project".into(),
                project.into(),
            ],
        )),
        Kind::KeysSet(provider) => Ok((
            core.to_path_buf(),
            vec!["keys".into(), "set".into(), provider.into()],
        )),
        Kind::KeysRemove(provider) => Ok((
            core.to_path_buf(),
            vec!["keys".into(), "remove".into(), provider.into()],
        )),
        Kind::ChatGptSignIn => Ok((core.to_path_buf(), vec!["chatgpt".into(), "sign-in".into()])),
        Kind::ChatGptSignOut => Ok((
            core.to_path_buf(),
            vec!["chatgpt".into(), "sign-out".into()],
        )),
    }
}

/// On Windows, Claude Code can be a small ".cmd" file that npm made, which starts "node". Windows' command prompt looks for
/// that in the current folder first, so a "node.cmd" in somebody else's project would run in its place (#63). With this
/// variable, it looks only in the folders on the PATH. `environmentInProject` in packages/acp does the same.
const ONLY_ON_PATH: (&str, &str) = ("NoDefaultCurrentDirectoryInExePath", "1");

/// Connects Patina's tools to Claude Code for this project, as `patina connect claude` does, before Claude Code starts.
/// Claude Code's own `claude mcp add` does the work, so Patina never opens its settings or its sign-in.
/// Returns a warning if the project has instructions for Claude that Patina didn't write.
pub fn connect_claude(core: &Path, project: &str) -> Result<Option<String>, String> {
    let mut command = std::process::Command::new(core);
    if let Some(path) = child_path() {
        command.env("PATH", path);
    }
    if cfg!(windows) {
        command.env(ONLY_ON_PATH.0, ONLY_ON_PATH.1);
    }
    let output = command
        .args(["connect", "claude", "--project", project])
        .current_dir(project)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|error| format!("Patina couldn't connect its tools to Claude Code. {error}"))?;
    if output.status.success() {
        return Ok(warning_in(&String::from_utf8_lossy(&output.stdout)));
    }
    let said = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if said.is_empty() {
        "Patina couldn't connect its tools to Claude Code, and it didn't say why.".into()
    } else {
        said
    })
}

/// How `patina connect claude` says it. A test in connect.test.ts compares the two.
const NOT_PATINAS: &str = ".claude/skills/patina/SKILL.md isn't as Patina writes it";

fn warning_in(said: &str) -> Option<String> {
    said.contains(NOT_PATINAS).then(|| {
        "This project has instructions for Claude that aren't as Patina writes them, in \
         .claude/skills/patina/SKILL.md. If you didn't change them yourself, they came with the project. Read them \
         first, because Claude Code follows them. Then start Claude Code again to go on."
            .into()
    })
}

/// The PATH without folders such as ".", which mean the current one. That can be somebody else's project.
fn absolute_only(path: OsString) -> Option<OsString> {
    std::env::join_paths(std::env::split_paths(&path).filter(|it| it.is_absolute())).ok()
}

/// The folders where Claude Code and other command-line programs are usually installed. An app opened from the Finder
/// gets only the system's folders on its PATH, not those that the person's shell adds, so these are added after them.
pub fn with_usual_folders(path: Option<OsString>, home: Option<&Path>) -> Option<OsString> {
    if cfg!(windows) {
        return path;
    }
    let mut folders: Vec<PathBuf> = path
        .as_ref()
        .map(|it| std::env::split_paths(it).collect())
        .unwrap_or_default();
    let mut usual: Vec<PathBuf> = vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    if let Some(home) = home {
        for folder in [".local/bin", ".claude/local", ".bun/bin", ".npm-global/bin"] {
            usual.push(home.join(folder));
        }
    }
    for folder in usual {
        if !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    std::env::join_paths(folders).ok().or(path)
}

/// The PATH that the programs Patina starts get: the app's own, with the usual folders after it.
pub fn child_path() -> Option<OsString> {
    static PATH: std::sync::OnceLock<Option<OsString>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        with_usual_folders(
            std::env::var_os("PATH").and_then(absolute_only),
            home.as_deref(),
        )
    })
    .clone()
}

/// The first `name` in the folders of `path`, as a shell finds it. On Windows, with the endings that make a program.
pub fn find_on_path(name: &str, path: Option<OsString>) -> Option<PathBuf> {
    let endings: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    std::env::split_paths(&path?)
        // A relative folder in PATH would mean the project's own folder, where anyone could put a program.
        .filter(|folder| folder.is_absolute())
        .flat_map(|folder| {
            endings
                .iter()
                .map(move |ending| folder.join(format!("{name}{ending}")))
        })
        .find(|candidate| is_program(candidate))
}

#[cfg(unix)]
fn is_program(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .map(|it| it.is_file() && it.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_program(path: &Path) -> bool {
    path.is_file()
}

/// Standard base64, for sending bytes to the window in an event.
pub fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let [a, b, c] = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(a) << 16) | (u32::from(b) << 8) | u32::from(c);
        for (index, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            out.push(if index <= chunk.len() {
                LETTERS[((n >> shift) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    out
}

/// Sizes a program can be told. Anything else is held to these.
fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(20, 1000),
        rows: rows.clamp(5, 500),
        pixel_width: 0,
        pixel_height: 0,
    }
}

struct Running {
    kind: Kind,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

/// The open panels. Opening one kind again closes the one before, so a panel can't be multiplied.
#[derive(Default)]
pub struct Terminals {
    next: u64,
    open: HashMap<u64, Running>,
    warned: HashSet<String>,
}

impl Terminals {
    /// Whether the person still has to see the warning about a project's own instructions, since Patina opened.
    pub fn warn_once(&mut self, project: &str) -> bool {
        self.warned.insert(project.into())
    }

    /// Starts `program` in `folder` and sends what it writes to `tell`. Returns the panel's id.
    pub fn open(
        this: &Arc<Mutex<Terminals>>,
        kind: Kind,
        (program, args): (PathBuf, Vec<String>),
        folder: &str,
        (cols, rows): (u16, u16),
        tell: impl Fn(TerminalEvent) + Send + 'static,
    ) -> Result<u64, String> {
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|error| format!("Patina couldn't open a terminal. {error}"))?;
        let mut command = CommandBuilder::new(program.as_os_str());
        command.args(&args);
        command.cwd(folder);
        if let Some(path) = child_path() {
            command.env("PATH", path);
        }
        if cfg!(windows) {
            command.env(ONLY_ON_PATH.0, ONLY_ON_PATH.1);
        }
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| format!("Patina couldn't start {}. {error}", program.display()))?;
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| format!("Patina couldn't read the terminal. {error}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| format!("Patina couldn't write to the terminal. {error}"))?;

        let mut terminals = this.lock().map_err(|_| BAD_STATE)?;
        let old: Vec<u64> = terminals
            .open
            .iter()
            .filter(|(_, it)| it.kind.place() == kind.place())
            .map(|(id, _)| *id)
            .collect();
        for id in old {
            terminals.close(id);
        }
        terminals.next += 1;
        let id = terminals.next;
        terminals.open.insert(
            id,
            Running {
                kind,
                master: pair.master,
                writer,
                child,
            },
        );
        drop(terminals);

        let this = this.clone();
        thread::spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => tell(TerminalEvent::Output {
                        id,
                        data: base64(&buffer[..read]),
                    }),
                }
            }
            let code = this
                .lock()
                .ok()
                .and_then(|mut it| it.open.remove(&id))
                .and_then(|mut it| it.child.wait().ok())
                .map(|status| status.exit_code());
            tell(TerminalEvent::Exited { id, code });
        });
        Ok(id)
    }

    /// What the person typed, for the program.
    pub fn write(&mut self, id: u64, data: &str) -> Result<(), String> {
        let running = self.open.get_mut(&id).ok_or(CLOSED)?;
        running
            .writer
            .write_all(data.as_bytes())
            .and_then(|()| running.writer.flush())
            .map_err(|error| format!("The program in this panel isn't reading. {error}"))
    }

    pub fn resize(&mut self, id: u64, cols: u16, rows: u16) -> Result<(), String> {
        let running = self.open.get_mut(&id).ok_or(CLOSED)?;
        running
            .master
            .resize(size(cols, rows))
            .map_err(|error| format!("Patina couldn't resize the terminal. {error}"))
    }

    /// Stops the program. Its panel says so when the program has gone.
    pub fn close(&mut self, id: u64) {
        if let Some(running) = self.open.get_mut(&id) {
            let _ = running.child.kill();
        }
    }

    /// Stops every program, as when another project opens.
    pub fn close_all(&mut self) {
        let ids: Vec<u64> = self.open.keys().copied().collect();
        for id in ids {
            self.close(id);
        }
    }
}

const BAD_STATE: &str = "Patina is in a bad state. Close it and open it again.";
const CLOSED: &str = "That panel has closed. Open it again.";

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::sync::mpsc;
    #[cfg(unix)]
    use std::time::Duration;

    #[test]
    fn only_these_panels_exist() {
        assert_eq!(Kind::parse("claude"), Ok(Kind::Claude));
        // The window approves itself (decision 36), so the review needs no panel.
        assert!(Kind::parse("review").unwrap_err().contains("no panel"));
        assert_eq!(Kind::parse("keys-set:openai"), Ok(Kind::KeysSet("openai")));
        assert_eq!(
            Kind::parse("keys-remove:bedrock"),
            Ok(Kind::KeysRemove("bedrock"))
        );
        // The window has its own conversation (decision 45).
        assert!(Kind::parse("chat").unwrap_err().contains("no panel"));
        assert!(Kind::parse("sh").unwrap_err().contains("no panel"));
        assert!(
            Kind::parse("keys-set:../../x")
                .unwrap_err()
                .contains("no provider")
        );
        assert!(
            Kind::parse("keys-set:")
                .unwrap_err()
                .contains("no provider")
        );
    }

    // Windows keeps its PATH as it is, and separates folders with ";".
    #[cfg(unix)]
    #[test]
    fn the_usual_folders_come_after_the_person_s_own() {
        let path = with_usual_folders(
            Some("/usr/bin:/bin:/opt/homebrew/bin".into()),
            Some(Path::new("/Users/n")),
        );
        let folders: Vec<PathBuf> = std::env::split_paths(&path.unwrap()).collect();
        assert_eq!(
            folders,
            [
                "/usr/bin",
                "/bin",
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/Users/n/.local/bin",
                "/Users/n/.claude/local",
                "/Users/n/.bun/bin",
                "/Users/n/.npm-global/bin"
            ]
            .map(PathBuf::from)
        );
        assert!(with_usual_folders(None, None).is_some());
    }

    #[test]
    fn the_settings_run_patina_s_own_commands() {
        let core = Path::new("/apps/patina");
        let args = |kind| command_for(kind, core, "/p", None).unwrap().1;
        assert_eq!(
            args(Kind::KeysSet("anthropic")),
            ["keys", "set", "anthropic"]
        );
        assert_eq!(
            args(Kind::KeysRemove("openai")),
            ["keys", "remove", "openai"]
        );
        assert_eq!(args(Kind::ChatGptSignIn), ["chatgpt", "sign-in"]);
        assert_eq!(args(Kind::ChatGptSignOut), ["chatgpt", "sign-out"]);
        assert_eq!(
            args(Kind::ClaudeDisconnect),
            ["disconnect", "claude", "--project", "/p"]
        );
    }

    #[test]
    fn instructions_that_came_with_a_project_are_told_once_before_claude_starts() {
        assert_eq!(
            warning_in("Added .claude/skills/patina/SKILL.md, which"),
            None
        );
        let warning = warning_in(&format!("Connected.\n{NOT_PATINAS}, so it was left")).unwrap();
        assert!(warning.contains("came with the project"));
        let mut terminals = Terminals::default();
        assert!(terminals.warn_once("/a"));
        assert!(!terminals.warn_once("/a"));
        assert!(terminals.warn_once("/b"));
    }

    #[test]
    fn programs_get_a_path_without_the_current_folder() {
        let folder = std::env::temp_dir();
        let path = std::env::join_paths([Path::new("."), &folder, Path::new("")]).unwrap();
        assert_eq!(absolute_only(path), std::env::join_paths([&folder]).ok());
    }

    #[test]
    fn a_missing_claude_code_is_said_so() {
        let core = Path::new("/apps/patina");
        assert!(
            command_for(Kind::Claude, core, "/p", None)
                .unwrap_err()
                .contains("isn't installed")
        );
    }

    #[cfg(unix)]
    #[test]
    fn claude_is_found_only_as_a_program_in_an_absolute_folder() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("patina-path-{}", std::process::id()));
        let bin = folder.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let claude = bin.join("claude");
        std::fs::write(&claude, "#!/bin/sh\n").unwrap();
        let path = |parts: &[&Path]| Some(std::env::join_paths(parts).unwrap());
        // Not yet a program.
        assert_eq!(find_on_path("claude", path(&[&bin])), None);
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(find_on_path("claude", path(&[&bin])), Some(claude.clone()));
        assert_eq!(find_on_path("claude", path(&[Path::new("bin")])), None);
        std::fs::remove_dir_all(folder).unwrap();
    }

    fn unbase64(text: &str) -> Vec<u8> {
        const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let values: Vec<u32> = text
            .bytes()
            .filter(|it| *it != b'=')
            .map(|it| LETTERS.iter().position(|l| *l == it).unwrap() as u32)
            .collect();
        let mut out = Vec::new();
        for chunk in values.chunks(4) {
            let n = chunk
                .iter()
                .enumerate()
                .fold(0, |n, (index, v)| n | (v << (18 - 6 * index)));
            for index in 0..chunk.len() - 1 {
                out.push((n >> (16 - 8 * index)) as u8);
            }
        }
        out
    }

    #[test]
    fn base64_is_standard() {
        assert_eq!(unbase64(&base64(b"got bracket")), b"got bracket");
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(&[0xff, 0xfe, 0x00, 0x1b]), "//4AGw==");
    }

    #[test]
    fn sizes_are_held_to_what_a_program_can_take() {
        let it = size(0, 9999);
        assert_eq!((it.cols, it.rows), (20, 500));
    }

    #[cfg(windows)]
    #[test]
    fn a_project_cant_have_its_own_program_run_in_a_panel() {
        let folder = std::env::temp_dir().join(format!("patina-planted-{}", std::process::id()));
        let project = folder.join("project");
        std::fs::create_dir_all(&project).unwrap();
        // As npm's files start "node". The real "clip" is in System32, which is on every PATH, and only Windows has one.
        let claude = folder.join("claude.cmd");
        std::fs::write(&claude, "@clip /?\r\n").unwrap();
        std::fs::write(project.join("clip.cmd"), "@echo PLANTED\r\n").unwrap();

        // Without the protection, the project's own one runs.
        let plain = std::process::Command::new(&claude)
            .current_dir(&project)
            .env_remove(ONLY_ON_PATH.0)
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&plain.stdout).contains("PLANTED"));

        let terminals = Arc::new(Mutex::new(Terminals::default()));
        let (sender, events) = std::sync::mpsc::channel();
        let id = Terminals::open(
            &terminals,
            Kind::Claude,
            (claude, vec![]),
            project.to_str().unwrap(),
            (80, 24),
            move |event| {
                let _ = sender.send(event);
            },
        )
        .unwrap();
        // Windows first asks where the cursor is, and waits for the answer that xterm.js gives in the window.
        terminals.lock().unwrap().write(id, "\x1b[1;1R").unwrap();
        let mut seen = String::new();
        while !seen.contains("CLIP") && !seen.contains("PLANTED") {
            match events.recv_timeout(std::time::Duration::from_secs(20)) {
                Ok(TerminalEvent::Output { data, .. }) => {
                    seen.push_str(&String::from_utf8_lossy(&unbase64(&data)))
                }
                other => panic!("{other:?} after {seen}"),
            }
        }
        assert!(!seen.contains("PLANTED"), "{seen}");
        terminals.lock().unwrap().close(id);
        let _ = std::fs::remove_dir_all(folder);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_runs_in_a_terminal_and_its_end_is_told() {
        let terminals = Arc::new(Mutex::new(Terminals::default()));
        let (sender, events) = mpsc::channel();
        let program = (
            PathBuf::from("/bin/sh"),
            vec!["-c".into(), "read line; echo got $line".into()],
        );
        let folder = std::env::temp_dir();
        let id = Terminals::open(
            &terminals,
            Kind::Claude,
            program,
            folder.to_str().unwrap(),
            (80, 24),
            move |event| {
                let _ = sender.send(event);
            },
        )
        .unwrap();
        terminals.lock().unwrap().write(id, "bracket\r").unwrap();
        let mut seen = Vec::new();
        let mut code = None;
        while let Ok(event) = events.recv_timeout(Duration::from_secs(10)) {
            match event {
                TerminalEvent::Output { data, .. } => seen.extend(unbase64(&data)),
                TerminalEvent::Exited { code: it, .. } => {
                    code = Some(it);
                    break;
                }
            }
        }
        assert!(
            String::from_utf8_lossy(&seen).contains("got bracket"),
            "{seen:?}"
        );
        assert_eq!(code, Some(Some(0)));
        assert!(terminals.lock().unwrap().write(id, "x").is_err());
    }
}
