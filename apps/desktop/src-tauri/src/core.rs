//! Starts Patina's core as a child process, passes lines to and from it, and starts it again if it stops (#50).
//!
//! The core is the bundled `patina-core` sidecar, run as `patina-core serve --project <folder>`. It speaks JSON-RPC over
//! its standard input and output, one message per line, so nothing here opens a network port. All of a project's work is
//! in its folder, which the core writes before it answers, so starting it again loses nothing. The app says hello again
//! after each start.
//!
//! This module knows nothing of Tauri, so that its tests can run a stand-in for the core.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// The longest line passed on, the same as the core's own limit. A longer one is dropped.
pub const MAX_LINE: usize = 4 * 1024 * 1024;

/// What the supervisor tells the window.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// The core started, or started again. `restarts` counts the times since the app opened the project.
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

struct Running {
    child: Child,
    stdin: ChildStdin,
}

/// One project's core. Dropping it stops the core.
pub struct Supervisor {
    running: Arc<Mutex<Option<Running>>>,
    stopping: Arc<Mutex<bool>>,
}

impl Supervisor {
    /// Starts the core, and a thread that watches it. Every event goes to `events`.
    pub fn start(launch: Launch, events: Sender<Event>) -> Self {
        let running = Arc::new(Mutex::new(None));
        let stopping = Arc::new(Mutex::new(false));
        let (watch_running, watch_stopping) = (running.clone(), stopping.clone());
        thread::spawn(move || watch(launch, events, watch_running, watch_stopping));
        Self { running, stopping }
    }

    /// Writes one line to the core. It fails if the core isn't running, or the line holds a line break or is too long.
    pub fn send(&self, line: &str) -> Result<(), String> {
        if line.contains('\n') || line.contains('\r') {
            return Err("A message must be one line.".into());
        }
        if line.len() > MAX_LINE {
            return Err("The message is too long.".into());
        }
        let mut running = self
            .running
            .lock()
            .map_err(|_| "The core can't be reached.".to_string())?;
        let Some(core) = running.as_mut() else {
            return Err("The core isn't running. Patina is starting it again.".into());
        };
        core.stdin
            .write_all(format!("{line}\n").as_bytes())
            .and_then(|()| core.stdin.flush())
            .map_err(|error| format!("The core didn't take the message. {error}"))
    }

    /// Stops the core and doesn't start it again.
    pub fn stop(&self) {
        if let Ok(mut stopping) = self.stopping.lock() {
            *stopping = true;
        }
        if let Ok(mut running) = self.running.lock()
            && let Some(mut core) = running.take()
        {
            // Closing its input asks it to end. Killing it makes sure.
            drop(core.stdin);
            let _ = core.child.kill();
            let _ = core.child.wait();
        }
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn stopping(flag: &Mutex<bool>) -> bool {
    flag.lock().map(|it| *it).unwrap_or(true)
}

/// Starts the core, passes on its lines until it stops, then starts it again unless that has happened too often.
fn watch(
    launch: Launch,
    events: Sender<Event>,
    running: Arc<Mutex<Option<Running>>>,
    stop: Arc<Mutex<bool>>,
) {
    let mut restarts = 0;
    let mut recent: Vec<Instant> = Vec::new();
    let mut wait = launch.first_wait;
    loop {
        if stopping(&stop) {
            return;
        }
        let reason = match spawn(&launch) {
            Err(error) => format!("Patina's core couldn't start. {error}"),
            Ok((child, stdin, stdout)) => {
                if let Ok(mut slot) = running.lock() {
                    *slot = Some(Running { child, stdin });
                }
                let _ = events.send(Event::Started { restarts });
                pass_on(stdout, &events);
                // Its output ended, so it stopped or is stopping. Wait for it, to learn how.
                let status =
                    running
                        .lock()
                        .ok()
                        .and_then(|mut slot| slot.take())
                        .map(|mut core| {
                            drop(core.stdin);
                            core.child.wait()
                        });
                match status {
                    Some(Ok(status)) => format!("Patina's core stopped ({status})."),
                    Some(Err(error)) => format!("Patina's core stopped. {error}"),
                    None => "Patina's core stopped.".into(),
                }
            }
        };
        if stopping(&stop) {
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
        let _ = events.send(Event::Stopped { reason, again });
        if !again {
            return;
        }
        recent.push(now);
        restarts += 1;
        thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_secs(1));
    }
}

fn spawn(launch: &Launch) -> std::io::Result<(Child, ChildStdin, std::process::ChildStdout)> {
    let mut child = Command::new(&launch.program)
        .args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Its messages for people, which aren't part of the protocol, go where the app's own do.
        .stderr(Stdio::inherit())
        .spawn()?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return Err(std::io::Error::other(
            "its input and output couldn't be opened",
        ));
    };
    Ok((child, stdin, stdout))
}

/// Passes on each line, dropping one that is too long or isn't text. Returns when the output ends.
fn pass_on(stdout: impl std::io::Read, events: &Sender<Event>) {
    let mut reader = BufReader::new(stdout);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match read_line(&mut reader, &mut buffer) {
            Ok(None) | Err(_) => return,
            Ok(Some(true)) => {
                if let Ok(text) = std::str::from_utf8(&buffer) {
                    let text = text.trim_end_matches(['\r', '\n']);
                    if !text.is_empty() && events.send(Event::Line(text.to_string())).is_err() {
                        return;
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

/// Collects events for a test, or for the window's thread.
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
    fn stopping_it_doesnt_start_it_again() {
        let (sender, events) = events();
        let core = Supervisor::start(script("cat"), sender);
        assert_eq!(next(&events), Event::Started { restarts: 0 });
        core.stop();
        assert!(events.recv_timeout(Duration::from_millis(300)).is_err());
        assert!(core.send("x").is_err());
    }

    #[test]
    fn a_core_that_cant_start_is_reported() {
        let (sender, events) = events();
        let mut launch = Launch::serve("/no/such/patina-core".into(), ".");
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
        pass_on(input.as_bytes(), &sender);
        assert_eq!(next(&events), Event::Line("first".into()));
        assert_eq!(next(&events), Event::Line("last".into()));
        assert!(events.try_recv().is_err());
    }

    #[test]
    fn drops_a_line_that_isnt_text() {
        let (sender, events) = events();
        pass_on(&b"\xff\xfe\nok\n"[..], &sender);
        assert_eq!(next(&events), Event::Line("ok".into()));
    }
}
