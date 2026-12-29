//! Starts Patina's core as a child process, passes lines to and from it, and starts it again if it stops (#50).
//!
//! The core is the bundled `patina` command, run as `patina serve --project <folder>`. It speaks JSON-RPC over its
//! standard input and output, one message per line, so nothing here opens a network port. All of a project's work is
//! in its folder, which the core writes before it answers, so starting it again loses nothing. The app says hello again
//! after each start.
//!
//! This module knows nothing of Tauri, so that its tests can run a stand-in for the core.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// The longest line passed on, the same as the core's own limit. A longer one is dropped.
pub const MAX_LINE: usize = 4 * 1024 * 1024;

/// So that Windows opens no console window for a console program.
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// How many of the core's last lines on standard error a stop reports.
const ERROR_LINES: usize = 5;

/// What the supervisor tells the window.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The core started, or started again. `restarts` counts the times since the project was opened.
    Started { restarts: u32 },
    /// One line the core wrote.
    Line(String),
    /// The core stopped. `again` says whether it will be started again.
    Stopped { reason: String, again: bool },
}

/// How to start the core, and how often to try again.
#[derive(Debug, Clone)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// How many restarts are allowed within `window`, so that a core that stops at once isn't started for ever.
    pub max_restarts: u32,
    pub window: Duration,
    /// The wait before the first restart. It doubles after each, up to a second.
    pub first_wait: Duration,
}

impl Launch {
    pub fn serve(program: PathBuf, project: &str) -> Self {
        Self {
            program,
            args: vec!["serve".into(), "--project".into(), project.into()],
            max_restarts: 5,
            window: Duration::from_secs(60),
            first_wait: Duration::from_millis(100),
        }
    }
}

/// The running core. Lines for it go through `input` to a thread of their own, so that a core that stops reading
/// can't hold up the window, and `child` can always be killed.
struct Running {
    child: Child,
    input: Sender<String>,
}

#[derive(Default)]
struct Shared {
    running: Option<Running>,
    /// Set by `stop`. Checked under the same lock as `running`, so a core can't start after it.
    stopping: bool,
}

/// One project's core. Dropping it stops the core.
pub struct Supervisor {
    shared: Arc<Mutex<Shared>>,
}

impl Supervisor {
    /// Starts the core, and a thread that watches it. Every event goes to `events`.
    pub fn start(launch: Launch, events: Sender<Event>) -> Self {
        let shared = Arc::new(Mutex::new(Shared::default()));
        let watched = shared.clone();
        thread::spawn(move || watch(launch, events, watched));
        Self { shared }
    }

    /// Queues one line for the core. It fails if the core isn't running, or the line holds a line break or is too long.
    pub fn send(&self, line: &str) -> Result<(), String> {
        if line.contains('\n') || line.contains('\r') {
            return Err("A message must be one line.".into());
        }
        if line.len() > MAX_LINE {
            return Err("The message is too long.".into());
        }
        let shared = self
            .shared
            .lock()
            .map_err(|_| "The core can't be reached.".to_string())?;
        let Some(core) = shared.running.as_ref() else {
            return Err("The core isn't running. Patina is starting it again.".into());
        };
        core.input
            .send(line.to_string())
            .map_err(|_| "The core isn't running. Patina is starting it again.".to_string())
    }

    /// Stops the core and doesn't start it again.
    pub fn stop(&self) {
        stop_running(&self.shared);
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Stops the core, and stops it being started again.
fn stop_running(shared: &Mutex<Shared>) {
    let running = shared.lock().ok().and_then(|mut state| {
        state.stopping = true;
        state.running.take()
    });
    if let Some(core) = running {
        end(core);
    }
}

/// Closes the core's input, which asks it to end, and kills it to make sure.
fn end(core: Running) {
    let Running { mut child, input } = core;
    drop(input);
    let _ = child.kill();
    let _ = child.wait();
}

/// Starts the core, passes on its lines until it stops, then starts it again unless that has happened too often or
/// nobody listens any more.
fn watch(launch: Launch, events: Sender<Event>, shared: Arc<Mutex<Shared>>) {
    let mut restarts = 0;
    let mut recent: Vec<Instant> = Vec::new();
    let mut wait = launch.first_wait;
    loop {
        let reason = match spawn(&launch) {
            Err(error) => format!("Patina's core couldn't start. {error}"),
            Ok((child, input, stdout, (errors, reader))) => {
                {
                    let Ok(mut state) = shared.lock() else { return };
                    if state.stopping {
                        drop(state);
                        end(Running { child, input });
                        return;
                    }
                    state.running = Some(Running { child, input });
                }
                if events.send(Event::Started { restarts }).is_err() || !pass_on(stdout, &events) {
                    stop_running(&shared);
                    return;
                }
                // Its output ended, so it stopped or is stopping. Wait for it, to learn how.
                let status = shared
                    .lock()
                    .ok()
                    .and_then(|mut state| state.running.take())
                    .map(|core| {
                        let Running { mut child, input } = core;
                        drop(input);
                        child.wait()
                    });
                // Its last words on standard error, unless something it started still holds that open.
                for _ in 0..20 {
                    if reader.is_finished() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                let said = errors
                    .lock()
                    .map(|it| Vec::from(it.clone()).join(" "))
                    .unwrap_or_default();
                let said = if said.is_empty() {
                    String::new()
                } else {
                    format!(" It said: {said}")
                };
                match status {
                    Some(Ok(status)) => format!("Patina's core stopped ({status}).{said}"),
                    Some(Err(error)) => format!("Patina's core stopped. {error}{said}"),
                    // `stop` took it, so this was asked for.
                    None => return,
                }
            }
        };
        if shared.lock().map(|state| state.stopping).unwrap_or(true) {
            return;
        }
        let now = Instant::now();
        recent.retain(|it| now.duration_since(*it) < launch.window);
        let again = (recent.len() as u32) < launch.max_restarts;
        let reason = if again {
            format!(
                "{reason} Patina is starting it again. Your work is saved in the project folder."
            )
        } else {
            format!(
                "{reason} It stopped too often, so Patina won't start it again. Open the project again to retry."
            )
        };
        if events.send(Event::Stopped { reason, again }).is_err() || !again {
            return;
        }
        recent.push(now);
        restarts += 1;
        thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_secs(1));
    }
}

/// What the core last said on standard error, and the thread that reads it.
type Errors = (Arc<Mutex<VecDeque<String>>>, thread::JoinHandle<()>);
type Spawned = (Child, Sender<String>, std::process::ChildStdout, Errors);

fn spawn(launch: &Launch) -> std::io::Result<Spawned> {
    let mut command = Command::new(&launch.program);
    // The core looks for Claude Code for the settings, so it gets the same PATH as the panels.
    if let Some(path) = crate::terminal::child_path() {
        command.env("PATH", path);
    }
    command
        .args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // The window's program has no console on Windows, so a console program it starts would open one of its own.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn()?;
    let (Some(mut stdin), Some(stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(std::io::Error::other(
            "its input and output couldn't be opened",
        ));
    };
    let (input, lines) = channel::<String>();
    thread::spawn(move || {
        for line in lines {
            if stdin
                .write_all(format!("{line}\n").as_bytes())
                .and_then(|()| stdin.flush())
                .is_err()
            {
                return;
            }
        }
    });
    let errors = Arc::new(Mutex::new(VecDeque::new()));
    let kept = errors.clone();
    let reader = thread::spawn(move || keep_errors(stderr, &kept));
    Ok((child, input, stdout, (errors, reader)))
}

/// Passes on what the core says for people, as the app's own output, and keeps its last few lines for a stop.
fn keep_errors(stderr: impl Read, kept: &Mutex<VecDeque<String>>) {
    let mut reader = BufReader::new(stderr);
    let mut buffer = Vec::new();
    while let Ok(Some(_)) = read_line(&mut reader, &mut buffer) {
        let text = String::from_utf8_lossy(&buffer).trim_end().to_string();
        buffer.clear();
        if text.is_empty() {
            continue;
        }
        eprintln!("{text}");
        if let Ok(mut lines) = kept.lock() {
            if lines.len() == ERROR_LINES {
                lines.pop_front();
            }
            lines.push_back(text.chars().take(500).collect());
        }
    }
}

/// Passes on each line, dropping one that is too long or isn't text. False if nobody listens any more.
fn pass_on(stdout: impl Read, events: &Sender<Event>) -> bool {
    let mut reader = BufReader::new(stdout);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match read_line(&mut reader, &mut buffer) {
            Ok(None) | Err(_) => return true,
            Ok(Some(true)) => {
                if let Ok(text) = std::str::from_utf8(&buffer) {
                    let text = text.trim_end_matches(['\r', '\n']);
                    if !text.is_empty() && events.send(Event::Line(text.to_string())).is_err() {
                        return false;
                    }
                }
            }
            Ok(Some(false)) => {} // Too long: dropped.
        }
    }
}

/// Reads one line into `buffer`, keeping at most MAX_LINE bytes. None at the end, Some(false) if it was too long.
fn read_line(reader: &mut impl BufRead, buffer: &mut Vec<u8>) -> std::io::Result<Option<bool>> {
    let mut fits = true;
    let mut read_any = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(read_any.then_some(fits));
        }
        read_any = true;
        let (chunk, done) = match available.iter().position(|it| *it == b'\n') {
            Some(end) => (&available[..=end], true),
            None => (available, false),
        };
        if fits && buffer.len() + chunk.len() <= MAX_LINE + 2 {
            buffer.extend_from_slice(chunk);
        } else {
            fits = false;
            buffer.clear();
        }
        let used = chunk.len();
        reader.consume(used);
        if done {
            return Ok(Some(fits));
        }
    }
}

/// A channel for the supervisor's events.
pub fn events() -> (Sender<Event>, Receiver<Event>) {
    channel()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in for the core: a shell script, so the tests need no Bun.
    #[cfg(unix)]
    fn script(body: &str) -> Launch {
        Launch {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), body.into()],
            max_restarts: 2,
            window: Duration::from_secs(60),
            first_wait: Duration::from_millis(10),
        }
    }

    fn next(events: &Receiver<Event>) -> Event {
        events
            .recv_timeout(Duration::from_secs(10))
            .expect("an event")
    }

    #[cfg(unix)]
    #[test]
    fn passes_lines_both_ways() {
        let (sender, events) = events();
        let core = Supervisor::start(
            script("while read line; do echo \"got $line\"; done"),
            sender,
        );
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        core.send("hello").unwrap();
        assert_eq!(next(&events), Event::Line("got hello".into()));
    }

    #[cfg(unix)]
    #[test]
    fn starts_again_after_a_crash_then_gives_up() {
        let (sender, events) = events();
        let core = Supervisor::start(script("echo up; exit 3"), sender);
        for restarts in 0..=2 {
            assert_eq!(next(&events), Event::Started { restarts });
            assert_eq!(next(&events), Event::Line("up".into()));
            let Event::Stopped { reason, again } = next(&events) else {
                panic!("expected a stop")
            };
            assert!(reason.contains("stopped"), "{reason}");
            assert_eq!(again, restarts < 2, "{reason}");
            if !again {
                assert!(reason.contains("too often"), "{reason}");
            }
        }
        assert!(events.recv_timeout(Duration::from_millis(200)).is_err());
        assert!(core.send("anything").unwrap_err().contains("isn't running"));
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_says_what_the_core_said_last() {
        let (sender, events) = events();
        let mut launch = script("echo 'There is no folder at /nope.' >&2; exit 2");
        launch.max_restarts = 0;
        let _core = Supervisor::start(launch, sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        let Event::Stopped { reason, .. } = next(&events) else {
            panic!("expected a stop")
        };
        assert!(
            reason.contains("It said: There is no folder at /nope."),
            "{reason}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn stopping_it_doesnt_start_it_again() {
        let (sender, events) = events();
        let core = Supervisor::start(script("cat"), sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        core.stop();
        assert!(events.recv_timeout(Duration::from_millis(300)).is_err());
        assert!(core.send("x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_before_it_starts_leaves_no_core() {
        let (sender, events) = events();
        let core = Supervisor::start(script("sleep 30"), sender);
        core.stop();
        thread::sleep(Duration::from_millis(300));
        assert!(core.send("x").is_err());
        // It may have started just before the stop, but then it was killed, and nothing started after it.
        while let Ok(event) = events.try_recv() {
            assert_eq!(event, Event::Started { restarts: 0 });
        }
    }

    #[cfg(unix)]
    #[test]
    fn nothing_starts_again_once_nobody_listens() {
        let (sender, events) = events();
        let mut launch = script("sleep 0.1; exit 1");
        launch.max_restarts = 100;
        let core = Supervisor::start(launch, sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        drop(events);
        thread::sleep(Duration::from_millis(600));
        assert!(core.send("x").is_err());
        assert!(core.shared.lock().unwrap().running.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_core_that_stops_reading_doesnt_hold_up_sending() {
        let (sender, events) = events();
        let core = Supervisor::start(script("sleep 30"), sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        let line = "x".repeat(1024 * 1024);
        let started = Instant::now();
        for _ in 0..8 {
            core.send(&line).unwrap();
        }
        assert!(started.elapsed() < Duration::from_secs(5));
        core.stop();
    }

    #[test]
    fn a_core_that_cant_start_is_reported() {
        let (sender, events) = events();
        let mut launch = Launch::serve("/no/such/patina".into(), ".");
        launch.max_restarts = 0;
        let _core = Supervisor::start(launch, sender);
        let Event::Stopped { reason, again } = next(&events) else {
            panic!("expected a stop")
        };
        assert!(reason.contains("couldn't start"), "{reason}");
        assert!(!again);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_message_that_isnt_one_line() {
        let (sender, events) = events();
        let core = Supervisor::start(script("cat"), sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        assert!(core.send("one\ntwo").is_err());
        assert!(core.send("one\rtwo").is_err());
        assert!(core.send(&"x".repeat(MAX_LINE + 1)).is_err());
    }

    #[test]
    fn drops_a_line_that_is_too_long_and_goes_on() {
        let long = "x".repeat(MAX_LINE + 10);
        let input = format!("first\n{long}\nlast");
        let (sender, events) = events();
        assert!(pass_on(input.as_bytes(), &sender));
        assert_eq!(next(&events), Event::Line("first".into()));
        assert_eq!(next(&events), Event::Line("last".into()));
        assert!(events.try_recv().is_err());
    }

    #[test]
    fn drops_a_line_that_isnt_text() {
        let (sender, events) = events();
        assert!(pass_on(&b"\xff\xfe\nok\n"[..], &sender));
        assert_eq!(next(&events), Event::Line("ok".into()));
    }

    #[test]
    fn keeps_the_last_few_error_lines() {
        let kept = Mutex::new(VecDeque::new());
        keep_errors(&b"1\n2\n\n3\n4\n5\n6\n7"[..], &kept);
        assert_eq!(
            Vec::from(kept.lock().unwrap().clone()),
            ["3", "4", "5", "6", "7"]
        );
    }
}
