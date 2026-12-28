//! What `tests/windows.rs` and `tests/linux.rs` start in the sandbox, because the systems' own programs aren't there or
//! don't work well there.

use std::io::Write;

fn main() -> std::io::Result<()> {
    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    let path = arguments.get(1).cloned().unwrap_or_default();
    match arguments.first().and_then(|it| it.to_str()) {
        Some("read") => std::io::stdout().write_all(&std::fs::read(path)?),
        Some("write") => std::fs::write(path, "written"),
        Some("exit") => std::process::exit(path.to_str().unwrap().parse().unwrap()),
        Some("print") => {
            for argument in &arguments[1..] {
                println!("{}", argument.to_str().unwrap());
            }
            Ok(())
        }
        #[cfg(target_os = "linux")]
        Some("wait") => {
            println!("waiting");
            std::thread::sleep(std::time::Duration::from_secs(60));
            Ok(())
        }
        #[cfg(target_os = "linux")]
        Some("call") => {
            unsafe extern "C" {
                fn syscall(number: std::ffi::c_long, ...) -> std::ffi::c_long;
            }
            let numbers: Vec<std::ffi::c_long> = arguments[1..]
                .iter()
                .map(|it| it.to_str().unwrap().parse().unwrap())
                .collect();
            // SAFETY: the tests only name calls that change nothing for the rest of this program.
            let result = unsafe { syscall(numbers[0], numbers[1], 0, 0, 0) };
            let error = std::io::Error::last_os_error().raw_os_error();
            println!("{}", if result < 0 { error.unwrap() } else { 0 });
            Ok(())
        }
        #[cfg(windows)]
        Some("handle") => {
            use std::io::Read;
            use std::os::windows::io::FromRawHandle;
            let number: usize = path.to_str().unwrap().parse().unwrap();
            let mut text = String::new();
            // SAFETY: if the number isn't an open file, reading it is an error, which is what the test looks for.
            let mut file = unsafe { std::fs::File::from_raw_handle(number as _) };
            let result = file.read_to_string(&mut text);
            std::mem::forget(file);
            result?;
            println!("{text}");
            Ok(())
        }
        _ => panic!("Unknown command."),
    }
}
