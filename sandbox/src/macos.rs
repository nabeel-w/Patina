//! Applies a Seatbelt profile to this process, then replaces it with the program.

use std::ffi::{CStr, CString, c_char, c_int};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::Request;

const BASE_PROFILE: &str = include_str!("macos.sb");

/// For faults that the user can't fix.
const REPORT: &str = "A macOS update may have changed how sandboxes work. Update Patina, or report it at \
     https://github.com/nabeel-w/Patina/issues.";

// In libSystem, which every program links. The first is not in Apple's public headers, but it is the only one of the two
// ways to pass paths safely. Browsers rely on it too.
unsafe extern "C" {
    fn sandbox_init_with_parameters(
        profile: *const c_char,
        flags: u64,
        parameters: *const *const c_char,
        error: *mut *mut c_char,
    ) -> c_int;
    fn sandbox_check(pid: c_int, operation: *const c_char, filter: c_int, ...) -> c_int;
    fn close(file: c_int) -> c_int;
}

/// Only returns if something went wrong. In that case the program has not started.
pub fn run(request: &Request) -> String {
    match prepare(request) {
        Err(message) => message,
        Ok(mut command) => format!(
            "The program could not be started: {}. Build Patina again, then retry.",
            command.exec()
        ),
    }
}

fn prepare(request: &Request) -> Result<Command, String> {
    let program = real(&request.program)?;
    let (profile, parameters) = profile(&program, &request.readable, &request.writable)?;
    close_inherited_files()?;
    apply(&profile, &parameters)?;
    let mut command = Command::new(program);
    command.args(&request.arguments);
    Ok(command)
}

/// Seatbelt compares real paths, so `/tmp` has to become `/private/tmp`.
fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|error| {
        format!(
            "{} can't be used: {error}. Check that it exists, then try again.",
            path.display()
        )
    })
}

fn absolute(path: &Path) -> Result<PathBuf, String> {
    std::path::absolute(path).map_err(|error| {
        format!(
            "{} can't be used: {error}. Check that it exists, then try again.",
            path.display()
        )
    })
}

/// The rules, and the paths they mention as name and value pairs.
fn profile(
    program: &Path,
    readable: &[PathBuf],
    writable: &[PathBuf],
) -> Result<(String, Vec<CString>), String> {
    let mut rules = BASE_PROFILE.to_owned();
    let mut parameters = Vec::new();
    let mut add = |name: String, path: &Path| -> Result<(), String> {
        let value = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| "A path contains a zero byte. Rename it, then try again.".to_owned())?;
        parameters.push(CString::new(name).expect("names have no zero bytes"));
        parameters.push(value);
        Ok(())
    };

    add("PROGRAM".into(), program)?;
    let readable = readable.iter().map(|path| (path, "file-map-executable"));
    // Can't load code from here, because the program could have written it.
    let writable = writable
        .iter()
        .map(|path| (path, "file-write-create file-write-data file-write-unlink"));
    for (index, (path, more)) in readable.chain(writable).enumerate() {
        add(format!("PATH{index}"), &real(path)?)?;
        add(format!("GIVEN{index}"), &absolute(path)?)?;
        // Finding a file means looking at every folder above it, including links on the way, such as /var. That shows
        // whether those folders exist, but not what is in them.
        rules.push_str(&format!(
            "(allow file-read* {more} (subpath (param \"PATH{index}\")))\n\
             (allow file-read-metadata\n    \
                 (path-ancestors (param \"PATH{index}\"))\n    \
                 (path-ancestors (param \"GIVEN{index}\")))\n"
        ));
    }
    Ok((rules, parameters))
}

/// The sandbox checks a file when it is opened, so one that is already open would stay usable.
fn close_inherited_files() -> Result<(), String> {
    let open: Vec<c_int> = std::fs::read_dir("/dev/fd")
        .map_err(|error| format!("Open files can't be listed: {error}. {REPORT}"))?
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
        .filter(|file| *file > 2)
        .collect();
    for file in open {
        // SAFETY: nothing in this program still uses these. Closing one that is already closed is harmless.
        unsafe { close(file) };
    }
    Ok(())
}

fn in_sandbox() -> bool {
    // SAFETY: with no operation, this only asks whether the process is in a sandbox.
    unsafe { sandbox_check(std::process::id() as c_int, std::ptr::null(), 0) == 1 }
}

fn apply(profile: &str, parameters: &[CString]) -> Result<(), String> {
    if in_sandbox() {
        return Err(
            "Patina was started inside another sandbox, and macOS doesn't allow a second one. \
             Start it from an ordinary terminal."
                .into(),
        );
    }
    let profile = CString::new(profile).expect("the profile has no zero bytes");
    let mut pointers: Vec<*const c_char> = parameters.iter().map(|text| text.as_ptr()).collect();
    pointers.push(std::ptr::null());
    let mut error: *mut c_char = std::ptr::null_mut();
    // SAFETY: every pointer is to a string that outlives the call, and the list ends with a null.
    let result =
        unsafe { sandbox_init_with_parameters(profile.as_ptr(), 0, pointers.as_ptr(), &mut error) };
    if result != 0 {
        let reason = if error.is_null() {
            "no reason given".into()
        } else {
            // SAFETY: when set, this is a string from the system. It is never freed, because we are about to exit.
            unsafe { CStr::from_ptr(error) }.to_string_lossy()
        };
        return Err(format!(
            "macOS refused the sandbox: {}. {REPORT}",
            reason.trim()
        ));
    }
    if !in_sandbox() {
        return Err(format!("macOS did not turn the sandbox on. {REPORT}"));
    }
    Ok(())
}
