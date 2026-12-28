//! Runs the real launcher with `examples/look.rs`. The attacks by generated code are in
//! `worker/tests/Patina.Worker.Tests/SandboxTests.cs`.
#![cfg(target_os = "linux")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

const LAUNCHER: &str = env!("CARGO_BIN_EXE_patina-sandbox");
const REFUSED: Option<i32> = Some(90);

/// A folder with `look`, `allowed`, `other/private` and an empty `out`, deleted at the end of the test.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
        let _ = fs::remove_dir_all(&path); // From a test that was stopped.
        for folder in ["out", "other"] {
            fs::create_dir_all(path.join(folder)).unwrap();
        }
        fs::write(path.join("allowed"), "allowed").unwrap();
        fs::write(path.join("other/private"), "private").unwrap();
        // Cargo builds the examples before it runs the tests.
        let look = Path::new(LAUNCHER).with_file_name("examples/look");
        fs::copy(look, path.join("look")).unwrap();
        Self(path)
    }

    /// The path of something in the folder, because the program starts in `out`.
    fn at(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().into()
    }

    fn command(&self, arguments: &[&str]) -> Command {
        let mut command = Command::new(LAUNCHER);
        command
            .current_dir(self.0.join("out"))
            .args(["--read", &self.at("look")])
            .args(["--read", &self.at("allowed")])
            .args(["--write", &self.at("out"), "--", &self.at("look")])
            .args(arguments);
        command
    }

    fn run(&self, arguments: &[&str]) -> Output {
        self.command(arguments).output().unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().into()
}

/// The program ran and was stopped by the sandbox, as opposed to never starting.
fn assert_stopped(output: &Output) {
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(output.stdout.is_empty(), "{output:?}");
    assert!(
        text(&output.stderr).starts_with("Error: Os {"),
        "{output:?}"
    );
}

#[test]
fn reads_only_what_it_was_given() {
    let folder = Folder::new("read");

    assert_eq!(
        text(&folder.run(&["read", &folder.at("allowed")]).stdout),
        "allowed"
    );
    for private in [
        &folder.at("other/private"),
        "/etc/passwd",
        "/proc/1/root/etc/passwd",
        "/proc/1/cwd/etc/passwd",
    ] {
        assert_stopped(&folder.run(&["read", private]));
    }
}

#[test]
fn writes_only_to_its_folder() {
    let folder = Folder::new("write");

    // It starts there.
    assert!(folder.run(&["write", "new"]).status.success());
    assert_eq!(fs::read_to_string(folder.at("out/new")).unwrap(), "written");

    // The last four are in memory, where a model could otherwise put more than it may use.
    for place in [
        &folder.at("allowed"),
        &folder.at("other/new"),
        &folder.at("new"),
        "/new",
        "/dev/new",
        "/dev/shm/new",
        "/tmp/new",
    ] {
        assert_stopped(&folder.run(&["write", place]));
    }
    assert_eq!(fs::read_to_string(folder.at("allowed")).unwrap(), "allowed");
    assert!(!folder.0.join("new").exists() && !folder.0.join("other/new").exists());
}

#[test]
fn a_link_leads_nowhere_new() {
    let folder = Folder::new("link");
    std::os::unix::fs::symlink(folder.at("other/private"), folder.at("out/link")).unwrap();

    assert_stopped(&folder.run(&["read", "link"]));
}

#[test]
fn passes_on_arguments_and_the_exit_code() {
    let folder = Folder::new("exit");

    let odd = ["", "two words", "--unshare-all", "\"'\\", "\u{e9}"];
    let output = folder.run(&[&["print"][..], &odd].concat());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        odd.map(|it| format!("{it}\n")).concat()
    );

    assert_eq!(folder.run(&["exit", "7"]).status.code(), Some(7));
}

#[test]
fn files_that_were_already_open_are_closed() {
    let folder = Folder::new("inherit");

    // The shell opens the file as number 9, then the program tries to read it.
    let script = r#"exec 9< "$0"; exec "$@" /proc/self/fd/9"#;
    let run = |program: &Command| {
        Command::new("/bin/sh")
            .args(["-c", script, &folder.at("other/private")])
            .arg(program.get_program())
            .args(program.get_args())
            .output()
            .unwrap()
    };
    let mut outside = Command::new(folder.at("look"));
    outside.arg("read");

    assert_eq!(text(&run(&outside).stdout), "private");
    assert_stopped(&run(&folder.command(&["read"])));
}

/// Such a call would only fail for want of rights otherwise, or because the C library avoids it.
#[test]
fn the_filter_is_on() {
    let folder = Folder::new("filter");

    // The program, and the process that Bubblewrap keeps beside it.
    for process in ["self", "1"] {
        let status = text(
            &folder
                .run(&["read", &format!("/proc/{process}/status")])
                .stdout,
        );
        for line in [
            "Seccomp:\t2",
            "NoNewPrivs:\t1",
            "CapEff:\t0000000000000000",
            "CapBnd:\t0000000000000000",
        ] {
            assert!(
                status.lines().any(|it| it == line),
                "{line} is missing from:\n{status}"
            );
        }
    }
    // "unshare", which starts a sandbox of its own, and "clone3", with nothing to clone.
    assert_eq!(text(&folder.run(&["call", "272", "268435456"]).stdout), "1");
    assert_eq!(text(&folder.run(&["call", "435", "0"]).stdout), "38");
    // The same call as "getpid", by its other number.
    assert_eq!(
        folder.run(&["call", "1073741863", "0"]).status.code(),
        Some(128 + 31)
    );
}

#[test]
fn everything_ends_with_the_launcher() {
    let folder = Folder::new("kill");
    let mut launcher = folder
        .command(&["wait"])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // Its line says that it is running.
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(launcher.stdout.take().unwrap()),
        &mut String::new(),
    )
    .unwrap();
    let running = || {
        fs::read_dir("/proc")
            .unwrap()
            .filter_map(|it| fs::read(it.ok()?.path().join("cmdline")).ok())
            .any(|it| String::from_utf8_lossy(&it).starts_with(&folder.at("look")))
    };
    assert!(running());

    launcher.kill().unwrap();
    launcher.wait().unwrap();

    let start = Instant::now();
    while running() {
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "The program outlived the launcher."
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn refuses_when_the_sandbox_can_not_start() {
    let folder = Folder::new("refuse");
    let out = folder.at("out");

    // As in a container: no more namespaces may be made. Bubblewrap itself sets this up.
    let nested = Command::new("/usr/bin/bwrap")
        .args([
            "--unshare-user",
            "--disable-userns",
            "--bind",
            "/",
            "/",
            LAUNCHER,
        ])
        .args([
            "--read",
            &folder.at("look"),
            "--write",
            &out,
            "--",
            &folder.at("look"),
            "write",
            &folder.at("out/ran"),
        ])
        .output()
        .unwrap();
    assert_refused(&nested, &folder);

    let missing = Command::new(LAUNCHER)
        .args([
            "--read",
            &folder.at("nowhere"),
            "--read",
            &folder.at("look"),
            "--write",
            &out,
        ])
        .args(["--", &folder.at("look"), "write", &folder.at("out/ran")])
        .output()
        .unwrap();
    assert_refused(&missing, &folder);

    // What Bubblewrap starts, started by hand. The namespaces are the ones outside, so there is no sandbox.
    let kinds = ["user", "mnt", "pid", "net", "ipc", "uts"];
    let here = kinds.map(|it| fs::read_link(format!("/proc/self/ns/{it}")).unwrap());
    let inside = Command::new("/bin/sh")
        .args(["-c", r#"exec "$0" "$@" 3>&1"#, LAUNCHER, "--inside"])
        .args(here)
        .args([&folder.at("look"), "write", &folder.at("out/ran")])
        .output()
        .unwrap();
    assert_eq!(inside.status.code(), REFUSED, "{inside:?}");
    assert!(
        text(&inside.stdout).contains("did not make a new user namespace"),
        "{inside:?}"
    );
    assert!(!folder.0.join("out/ran").exists());
}

fn assert_refused(output: &Output, folder: &Folder) {
    assert_eq!(output.status.code(), REFUSED, "{output:?}");
    assert!(
        text(&output.stderr).contains("Refusing to run without a sandbox."),
        "{output:?}"
    );
    assert!(!folder.0.join("out/ran").exists());
}
