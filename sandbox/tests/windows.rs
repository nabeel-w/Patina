//! Runs the real launcher with `examples/look.rs`. The attacks by generated code are in
//! `worker/tests/Patina.Worker.Tests/SandboxTests.cs`.
#![cfg(windows)]

use std::collections::BTreeSet;
use std::fs;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;

use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
use windows_sys::Win32::Security::Authorization::{SE_FILE_OBJECT, SetNamedSecurityInfoW};
use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;

const LAUNCHER: &str = env!("CARGO_BIN_EXE_patina-sandbox");
const REFUSED: Option<i32> = Some(90);

/// A folder with `look.exe`, `allowed`, `other/private` and an empty `out`, deleted at the end of the test.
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
        let look = Path::new(LAUNCHER).with_file_name("examples/look.exe");
        fs::copy(look, path.join("look.exe")).unwrap();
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
            .args(["--read", &self.at("look.exe")])
            .args(["--read", &self.at("allowed")])
            .args(["--write", &self.at("out"), "--", &self.at("look.exe")])
            .args(arguments);
        command
    }

    fn run(&self, arguments: &[&str]) -> Output {
        self.command(arguments).output().unwrap()
    }

    /// Who may use it, as `icacls` shows it. Windows sometimes puts two entries for the same one together.
    fn users(&self, name: &str) -> BTreeSet<String> {
        let output = Command::new("icacls").arg(self.at(name)).output().unwrap();
        String::from_utf8_lossy(&output.stdout)
            .replace(&self.at(name), "")
            .lines()
            .filter_map(|line| Some(line.split_once(":(")?.0.trim().into()))
            .collect()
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

    let allowed = folder.run(&["read", &folder.at("allowed")]);
    assert_eq!(String::from_utf8_lossy(&allowed.stdout), "allowed");

    assert_was_refused(&folder.run(&["read", &folder.at("other/private")]));
}

/// An ordinary AppContainer could, and could read most of the registry in the same way.
#[test]
fn reads_nothing_that_is_open_to_every_app() {
    let folder = Folder::new("apps");
    let private = folder.at("other/private");
    let opened = Command::new("icacls")
        .args([&private, "/grant", "*S-1-15-2-1:(R)"])
        .output()
        .unwrap();
    assert!(opened.status.success());

    assert_was_refused(&folder.run(&["read", &private]));
}

#[test]
fn writes_only_to_its_folder() {
    let folder = Folder::new("write");

    let written = folder.run(&["write", &folder.at("out/new")]);
    assert!(written.status.success());
    assert!(folder.0.join("out/new").exists());

    for place in ["new", "other/new", "allowed"] {
        assert_was_refused(&folder.run(&["write", &folder.at(place)]));
    }
    assert!(!folder.0.join("new").exists() && !folder.0.join("other/new").exists());
    assert_eq!(fs::read_to_string(folder.at("allowed")).unwrap(), "allowed");
}

#[test]
fn its_permissions_end_with_it() {
    let folder = Folder::new("after");
    let before = ["allowed", "out"].map(|it| folder.users(it));

    assert!(before.iter().all(|it| !it.is_empty()));

    assert!(folder.run(&["exit", "0"]).status.success());

    assert_eq!(["allowed", "out"].map(|it| folder.users(it)), before);
}

/// Patina's own program folders keep theirs. The first run can be stopped while Windows still changes their files.
#[test]
fn a_first_run_that_was_stopped_is_finished_by_the_next() {
    let folder = Folder::new("stopped");
    fs::create_dir_all(folder.at("app/files")).unwrap();
    for number in 0..1000 {
        fs::write(folder.at(&format!("app/files/{number:03}")), "library").unwrap();
    }
    let run = |file: &str| {
        let mut command = Command::new(LAUNCHER);
        command
            .current_dir(folder.0.join("out"))
            .args(["--read", &folder.at("look.exe")])
            .args(["--read", &folder.at("app/files")])
            .args(["--write", &folder.at("out"), "--", &folder.at("look.exe")])
            .args(["read", &folder.at(&format!("app/files/{file}"))]);
        command
    };

    let mut first = run("000").stdout(Stdio::null()).spawn().unwrap();
    std::thread::sleep(Duration::from_millis(50)); // On one computer, 1000 files took 120 ms.
    first.kill().unwrap();
    first.wait().unwrap();

    for file in ["000", "500", "999"] {
        let output = run(file).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), "library");
    }
}

#[test]
fn never_shuts_others_out_of_a_file_without_a_list() {
    let folder = Folder::new("list");
    let allowed = folder.at("allowed");
    let name: Vec<u16> = allowed.encode_utf16().chain([0]).collect();
    // SAFETY: the name ends with a zero. Without a list, everyone may do everything with the file.
    let result = unsafe {
        SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    assert_eq!(result, 0);

    let refused = folder.run(&["exit", "0"]);

    assert_eq!(refused.status.code(), REFUSED);
    assert!(String::from_utf8_lossy(&refused.stderr).contains("has no list"));
    assert_eq!(fs::read_to_string(allowed).unwrap(), "allowed");
}

#[test]
fn passes_on_the_exit_code() {
    let folder = Folder::new("exit");

    // The second is how Windows says that a program read memory that isn't its own.
    for code in ["7", "-1073741819"] {
        let status = folder.run(&["exit", code]).status;
        assert_eq!(status.code().unwrap().to_string(), code);
    }
}

#[test]
fn passes_on_every_argument_as_it_is() {
    let folder = Folder::new("arguments");
    let arguments = [
        "", "a b", "\"", "a\\", "a b\\", "\\\\\"", "c\\\" d", "%PATH%", "--write",
    ];

    let output = folder.run(&[&["print"], &arguments[..]].concat());

    let printed = String::from_utf8(output.stdout).unwrap();
    assert_eq!(printed.lines().collect::<Vec<_>>(), arguments);
}

#[test]
fn files_that_were_already_open_are_closed() {
    let folder = Folder::new("inherit");
    let open = fs::File::open(folder.at("other/private")).unwrap();
    // SAFETY: the file is open. This lets programs that the test starts have it too.
    let worked = unsafe {
        SetHandleInformation(
            open.as_raw_handle(),
            HANDLE_FLAG_INHERIT,
            HANDLE_FLAG_INHERIT,
        )
    };
    assert_ne!(worked, 0);
    let number = (open.as_raw_handle() as usize).to_string();

    // Without the sandbox it can be read, so the test would notice.
    let without = Command::new(folder.at("look.exe"))
        .args(["handle", &number])
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&without.stdout).trim(), "private");
    std::io::Seek::rewind(&mut &open).unwrap(); // Both programs share the place in the file.

    let inside = folder.run(&["handle", &number]);
    assert!(!inside.status.success() && inside.stdout.is_empty());
}

#[test]
fn refuses_when_something_is_missing() {
    let folder = Folder::new("refuse");
    let run = |read: &str, program: &str| {
        Command::new(LAUNCHER)
            .current_dir(folder.0.join("out"))
            .args(["--read", read, "--write", &folder.at("out"), "--"])
            .args([program, "write", "ran"])
            .output()
            .unwrap()
    };

    for output in [
        run(&folder.at("nowhere"), &folder.at("look.exe")),
        run(&folder.at("look.exe"), &folder.at("nowhere.exe")),
    ] {
        assert_eq!(output.status.code(), REFUSED);
        let said = String::from_utf8_lossy(&output.stderr);
        assert!(said.starts_with("Refusing to run without a sandbox."));
        assert!(!folder.0.join("out/ran").exists());
    }
}

/// The program ran and was stopped by the sandbox, as opposed to never starting.
fn assert_was_refused(output: &Output) {
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).starts_with("Error: Os { code: "));
}
