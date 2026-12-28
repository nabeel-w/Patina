//! What `tests/windows.rs` starts in the sandbox, because the programs that come with Windows don't work well there.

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
