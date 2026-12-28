//! Patina's desktop app: a window that starts, watches and stops the core (#50). The window's pages are a static export
//! of the Next.js app in apps/desktop, served by Tauri from the app itself, so there is no web server and no port.

mod core;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::core::{Event, Launch, Supervisor};

/// What the window is told about the core, as the "core" event.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CoreEvent {
    Started { project: String, restarts: u32 },
    Line { line: String },
    Stopped { reason: String, again: bool },
}

#[derive(Default)]
struct Open {
    project: Option<String>,
    core: Option<Supervisor>,
}

struct App(Mutex<Open>);

/// Where the bundled core is: beside the app's own program, where Tauri puts an external binary.
fn core_program() -> Result<PathBuf, String> {
    // Only a development build may run another core, such as one built from the repository.
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("PATINA_CORE") {
        return Ok(path.into());
    }
    let exe =
        std::env::current_exe().map_err(|error| format!("Patina can't find itself. {error}"))?;
    let folder = exe.parent().ok_or("Patina can't find its own folder.")?;
    Ok(folder.join(if cfg!(windows) {
        "patina-core.exe"
    } else {
        "patina-core"
    }))
}

/// A project is a folder. It is checked here, and the core checks everything else.
fn project_folder(path: &str) -> Result<String, String> {
    let path = Path::new(path.trim());
    if path.as_os_str().is_empty() {
        return Err("Choose a project folder.".into());
    }
    let folder = path
        .canonicalize()
        .map_err(|error| format!("{} can't be opened. {error}", path.display()))?;
    if !folder.is_dir() {
        return Err(format!(
            "{} isn't a folder. Choose the folder that holds the project.",
            folder.display()
        ));
    }
    folder
        .to_str()
        .map(str::to_string)
        .ok_or_else(|| format!("{} has a name Patina can't use.", folder.display()))
}

/// Starts the core for `project`, stopping the one before. Its events go to the window.
fn open_core(app: &AppHandle, state: &App, project: String) -> Result<(), String> {
    let program = core_program()?;
    let (sender, events) = core::events();
    let mut open = state
        .0
        .lock()
        .map_err(|_| "Patina is in a bad state. Close it and open it again.")?;
    if let Some(old) = open.core.take() {
        old.stop();
    }
    open.core = Some(Supervisor::start(Launch::serve(program, &project), sender));
    open.project = Some(project.clone());
    let app = app.clone();
    thread::spawn(move || {
        for event in events {
            let event = match event {
                Event::Started { restarts } => CoreEvent::Started {
                    project: project.clone(),
                    restarts,
                },
                Event::Line(line) => CoreEvent::Line { line },
                Event::Stopped { reason, again } => CoreEvent::Stopped { reason, again },
            };
            if app.emit("core", event).is_err() {
                return;
            }
        }
    });
    Ok(())
}

/// The project open now, if any.
#[tauri::command]
fn project(state: State<'_, App>) -> Option<String> {
    state.0.lock().ok().and_then(|open| open.project.clone())
}

/// Opens a project folder, as `patina watch --project` would.
#[tauri::command]
fn open_project(app: AppHandle, state: State<'_, App>, path: String) -> Result<String, String> {
    let folder = project_folder(&path)?;
    open_core(&app, &state, folder.clone())?;
    Ok(folder)
}

/// Starts the core again by hand, after it stopped too often.
#[tauri::command]
fn restart_core(app: AppHandle, state: State<'_, App>) -> Result<(), String> {
    let project = project(state.clone()).ok_or("Open a project first.")?;
    open_core(&app, &state, project)
}

/// One message for the core.
#[tauri::command]
fn core_send(state: State<'_, App>, line: String) -> Result<(), String> {
    let open = state
        .0
        .lock()
        .map_err(|_| "Patina is in a bad state. Close it and open it again.")?;
    open.core
        .as_ref()
        .ok_or("Open a project first.")?
        .send(&line)
}

/// The folder given when Patina was started, as in `patina-desktop ~/parts/bracket` or `--project <folder>`.
fn folder_from(args: &[String]) -> Option<String> {
    match args {
        [flag, folder, ..] if flag == "--project" => Some(folder.clone()),
        [folder, ..] if !folder.starts_with('-') => Some(folder.clone()),
        _ => None,
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(App(Mutex::default()))
        .setup(|app| {
            let args: Vec<String> = std::env::args().skip(1).collect();
            if let Some(folder) = folder_from(&args).and_then(|it| project_folder(&it).ok()) {
                let handle = app.handle().clone();
                open_core(&handle, &handle.state::<App>(), folder)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project,
            open_project,
            restart_core,
            core_send
        ])
        .run(tauri::generate_context!())
        .expect("Patina's window couldn't open");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_is_an_existing_folder() {
        let here = std::env::temp_dir();
        assert_eq!(
            project_folder(here.to_str().unwrap()).unwrap(),
            here.canonicalize().unwrap().to_str().unwrap()
        );
        assert!(project_folder("  ").unwrap_err().contains("Choose"));
        assert!(
            project_folder("/no/such/folder")
                .unwrap_err()
                .contains("can't be opened")
        );
        let file = here.join(format!("patina-desktop-{}", std::process::id()));
        std::fs::write(&file, "").unwrap();
        assert!(
            project_folder(file.to_str().unwrap())
                .unwrap_err()
                .contains("isn't a folder")
        );
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn the_folder_comes_from_the_arguments() {
        let args = |list: &[&str]| list.iter().map(|it| it.to_string()).collect::<Vec<_>>();
        assert_eq!(
            folder_from(&args(&["parts/bracket"])),
            Some("parts/bracket".into())
        );
        assert_eq!(
            folder_from(&args(&["--project", "parts/bracket"])),
            Some("parts/bracket".into())
        );
        assert_eq!(folder_from(&args(&["--project"])), None);
        assert_eq!(folder_from(&args(&["-psn_0_123"])), None);
        assert_eq!(folder_from(&args(&[])), None);
    }
}
