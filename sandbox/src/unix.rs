//! What the sandboxes of macOS and Linux share.

use std::ffi::c_int;
use std::path::{Path, PathBuf};

unsafe extern "C" {
    fn close(file: c_int) -> c_int;
}

/// The path without links.
pub fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|error| {
        format!(
            "{} can't be used: {error}. Check that it exists, then try again.",
            path.display()
        )
    })
}

pub fn absolute(path: &Path) -> Result<PathBuf, String> {
    std::path::absolute(path).map_err(|error| {
        format!(
            "{} can't be used: {error}. Check that it exists, then try again.",
            path.display()
        )
    })
}

/// The sandbox checks a file when it is opened, so one that is already open would stay usable.
pub fn close_inherited_files() -> Result<(), String> {
    let open: Vec<c_int> = std::fs::read_dir("/dev/fd")
        .map_err(|error| format!("Open files can't be listed: {error}."))?
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
        .filter(|file| *file > 2)
        .collect();
    for file in open {
        // SAFETY: nothing in this program still uses these. Closing one that is already closed is harmless.
        unsafe { close(file) };
    }
    Ok(())
}
