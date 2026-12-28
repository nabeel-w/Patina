//! Starts a program inside the operating system's sandbox.
//!
//! `patina-sandbox --read <path> --write <folder> -- <program> [arguments]`
//!
//! The program can read what `--read` names, write what `--write` names, and do almost nothing else. If the sandbox can't
//! be used, this refuses. It must never fall back to running a program without protection.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;

/// The program was not started. The geometry worker looks for this code.
const REFUSED: u8 = 90;

#[derive(Debug, Default, PartialEq)]
struct Request {
    readable: Vec<PathBuf>,
    writable: Vec<PathBuf>,
    program: PathBuf,
    arguments: Vec<OsString>,
}

fn main() -> ExitCode {
    let arguments: Vec<OsString> = std::env::args_os().skip(1).collect();
    if arguments == ["--version"] {
        println!("patina-sandbox {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    match parse(arguments).and_then(|request| run(&request)) {
        // All 32 bits of it, because Windows uses them to say how a program crashed.
        Ok(code) => std::process::exit(code as i32),
        Err(problem) => {
            eprintln!("Refusing to run without a sandbox. {problem}");
            ExitCode::from(REFUSED)
        }
    }
}

fn parse(arguments: Vec<OsString>) -> Result<Request, String> {
    let mut request = Request::default();
    let mut arguments = arguments.into_iter();
    while let Some(argument) = arguments.next() {
        let paths = match argument.to_str() {
            Some("--read") => &mut request.readable,
            Some("--write") => &mut request.writable,
            Some("--") => {
                request.program = arguments.next().ok_or("No program was given.")?.into();
                request.arguments = arguments.collect();
                return Ok(request);
            }
            _ => return Err(format!("Unknown option {argument:?}.")),
        };
        paths.push(arguments.next().ok_or("An option has no path.")?.into());
    }
    Err("No program was given after \"--\".".into())
}

/// The exit code of the program, or why it was not started.
#[cfg(target_os = "macos")]
fn run(request: &Request) -> Result<u32, String> {
    // On success this never returns, because the program replaces this one.
    Err(macos::run(request))
}

#[cfg(windows)]
fn run(request: &Request) -> Result<u32, String> {
    windows::run(request)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn run(_: &Request) -> Result<u32, String> {
    Err("There is no sandbox for this system yet. Linux is issue #61.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_text(text: &str) -> Result<Request, String> {
        parse(text.split(' ').map(OsString::from).collect())
    }

    #[test]
    fn reads_paths_and_the_program() {
        let request = parse_text("--read /a --write /b --read /c -- /bin/x --read y").unwrap();
        assert_eq!(request.readable, [PathBuf::from("/a"), "/c".into()]);
        assert_eq!(request.writable, [PathBuf::from("/b")]);
        assert_eq!(request.program, PathBuf::from("/bin/x"));
        assert_eq!(request.arguments, ["--read", "y"]);
    }

    #[test]
    fn refuses_unclear_requests() {
        for text in [
            "",
            "/bin/ls",
            "--read",
            "--read /a",
            "--write /a --",
            "--allow-all -- /bin/ls",
        ] {
            assert!(parse_text(text).is_err(), "{text}");
        }
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    #[test]
    fn refuses_on_systems_without_a_sandbox() {
        assert!(
            run(&parse_text("-- /bin/ls").unwrap())
                .unwrap_err()
                .contains("no sandbox")
        );
    }
}
