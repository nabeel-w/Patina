//! Runs the real launcher with ordinary system programs. The attacks by generated code are in
//! `worker/tests/Patina.Worker.Tests/SandboxTests.cs`.
#![cfg(target_os = "macos")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const LAUNCHER: &str = env!("CARGO_BIN_EXE_patina-sandbox");
const REFUSED: Option<i32> = Some(90);

/// A folder with `in/allowed`, `other/private` and an empty `out`, deleted at the end of the test.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("patina-sandbox-{}-{name}", std::process::id()));
        for folder in ["in", "out", "other"] {
            fs::create_dir_all(path.join(folder)).unwrap();
        }
        fs::write(path.join("in/allowed"), "allowed").unwrap();
        fs::write(path.join("other/private"), "private").unwrap();
        Self(path)
    }

    fn run(&self, program: &str, arguments: &[&str]) -> Output {
        Command::new(LAUNCHER)
            .current_dir(&self.0)
            .args(["--read", "in", "--write", "out", "--", program])
            .args(arguments)
            .output()
            .unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn reads_only_what_it_was_given() {
    let folder = Folder::new("read");

    let allowed = folder.run("/bin/cat", &["in/allowed"]);
    assert_eq!(String::from_utf8_lossy(&allowed.stdout), "allowed");

    let refused = folder.run("/bin/cat", &["other/private"]);
    assert_cat_was_refused(&refused);
}

#[test]
fn writes_only_to_its_folder() {
    let folder = Folder::new("write");

    assert!(folder.run("/usr/bin/touch", &["out/new"]).status.success());
    assert!(folder.0.join("out/new").exists());

    assert!(!folder.run("/usr/bin/touch", &["in/new"]).status.success());
    assert!(
        !folder
            .run("/usr/bin/touch", &["other/new"])
            .status
            .success()
    );
    assert!(!folder.0.join("in/new").exists() && !folder.0.join("other/new").exists());
}

#[test]
fn passes_on_the_exit_code() {
    let folder = Folder::new("exit");

    assert_eq!(folder.run("/usr/bin/false", &[]).status.code(), Some(1));
}

#[test]
fn a_path_can_not_add_a_rule() {
    let folder = Folder::new("inject");
    let name = "in\"))(allow default)(allow file-read* (subpath \"";
    fs::create_dir(folder.0.join(name)).unwrap();

    let output = Command::new(LAUNCHER)
        .current_dir(&folder.0)
        .args(["--read", name, "--", "/bin/cat", "other/private"])
        .output()
        .unwrap();

    assert_cat_was_refused(&output);
}

#[test]
fn files_that_were_already_open_are_closed() {
    let folder = Folder::new("inherit");

    // The shell opens the file as number 9, then the program tries to read it.
    let script = format!(
        "exec 9< other/private; exec {} --read in --write out -- /bin/cat /dev/fd/9",
        quote(LAUNCHER)
    );
    let output = Command::new("/bin/sh")
        .current_dir(&folder.0)
        .args(["-c", &script])
        .output()
        .unwrap();

    assert_cat_was_refused(&output);
}

#[test]
fn refuses_when_the_sandbox_can_not_start() {
    let folder = Folder::new("refuse");
    let marker = folder.0.join("out/ran");

    // macOS doesn't allow a sandbox inside another one.
    let nested = Command::new("/usr/bin/sandbox-exec")
        .current_dir(&folder.0)
        .args(["-p", "(version 1)(allow default)", LAUNCHER])
        .args(["--write", "out", "--", "/usr/bin/touch", "out/ran"])
        .output()
        .unwrap();
    assert_refused(&nested, &marker);
    assert!(String::from_utf8_lossy(&nested.stderr).contains("inside another sandbox"));

    let missing_folder = Command::new(LAUNCHER)
        .current_dir(&folder.0)
        .args([
            "--read",
            "nowhere",
            "--write",
            "out",
            "--",
            "/usr/bin/touch",
            "out/ran",
        ])
        .output()
        .unwrap();
    assert_refused(&missing_folder, &marker);
}

/// The program ran and was stopped by the sandbox, as opposed to never starting.
fn assert_cat_was_refused(output: &Output) {
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).starts_with("cat: "));
}

fn assert_refused(output: &Output, marker: &Path) {
    assert_eq!(output.status.code(), REFUSED);
    assert!(
        String::from_utf8_lossy(&output.stderr).starts_with("Refusing to run without a sandbox.")
    );
    assert!(!marker.exists());
}

fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}
