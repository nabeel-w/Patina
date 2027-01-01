//! Patina's desktop app: a window that starts, watches and stops the core (#50). The window's pages are a static export
//! of the Next.js app in apps/desktop, served by Tauri from the app itself, so there is no web server and no port.

mod approval;
mod core;
mod projects;
mod terminal;
mod updates;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::core::{Event, Launch, Supervisor};
use crate::terminal::{Kind, TerminalEvent, Terminals};

/// What the window is told about the core, as the "core" event. `generation` counts the projects opened, so that the
/// window can drop what an earlier core says after another was opened.
#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum CoreEvent {
    Started {
        generation: u64,
        project: String,
        restarts: u32,
    },
    Line {
        generation: u64,
        line: String,
    },
    Stopped {
        generation: u64,
        project: String,
        reason: String,
        again: bool,
    },
}

#[derive(Default)]
struct Open {
    generation: u64,
    core: Option<Supervisor>,
    /// The last start or stop, for a window that opened after it and so missed the event.
    last: Arc<Mutex<Option<CoreEvent>>>,
    /// The project the core was started for, so that starting it again keeps the panels.
    project: Option<String>,
}

struct App(Mutex<Open>, Arc<Mutex<Terminals>>);

/// Whether this window shows only the part, as the terminal app opens it (#276). It is fixed when Patina starts.
struct OnlyPart(bool);

/// Where the bundled `patina` command is, which is also the app's core: beside the app's own program, where Tauri puts an external binary.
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
        "patina.exe"
    } else {
        "patina"
    }))
}

/// `~` and `~/…` mean the home folder, as in a terminal.
fn expand_home(path: &str, home: Option<PathBuf>) -> Result<PathBuf, String> {
    let rest = match path.strip_prefix('~') {
        None => return Ok(PathBuf::from(path)),
        Some("") => "",
        Some(rest) if rest.starts_with('/') || rest.starts_with('\\') => &rest[1..],
        // "~name" means another person's home folder, which Patina doesn't look up.
        Some(_) => return Ok(PathBuf::from(path)),
    };
    let home = home.ok_or("Patina can't find your home folder. Type the whole path.")?;
    Ok(if rest.is_empty() {
        home
    } else {
        home.join(rest)
    })
}

fn home_folder() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Windows writes a canonical path as `\\?\C:\…`. The ordinary form is the one the person knows, and the core takes.
fn ordinary(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().into_owned();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        Some(rest) if rest.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &rest[4..])),
        _ => path,
    }
}

/// A project is a folder. It is checked here, and the core checks everything else.
fn project_folder(path: &str, home: Option<PathBuf>) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Choose a project folder.".into());
    }
    let path = expand_home(trimmed, home)?;
    let folder = Path::new(&path)
        .canonicalize()
        .map(ordinary)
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

/// Turns the supervisor's events into the window's, remembering the last start or stop.
fn tell_window(
    event: Event,
    generation: u64,
    project: &str,
    last: &Mutex<Option<CoreEvent>>,
) -> CoreEvent {
    let event = match event {
        Event::Started { restarts } => CoreEvent::Started {
            generation,
            project: project.into(),
            restarts,
        },
        Event::Line(line) => return CoreEvent::Line { generation, line },
        Event::Stopped { reason, again } => CoreEvent::Stopped {
            generation,
            project: project.into(),
            reason,
            again,
        },
    };
    if let Ok(mut last) = last.lock() {
        *last = Some(event.clone());
    }
    event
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
    // A panel works in the project that was open, so it goes with it. Starting the same project's core again keeps it.
    if open.project.as_deref() != Some(project.as_str())
        && let Ok(mut terminals) = state.1.lock()
    {
        terminals.close_all();
    }
    open.project = Some(project.clone());
    projects::remember(app, &project);
    open.generation += 1;
    let generation = open.generation;
    let last = Arc::new(Mutex::new(None));
    open.last = last.clone();
    open.core = Some(Supervisor::start(Launch::serve(program, &project), sender));
    let app = app.clone();
    thread::spawn(move || {
        for event in events {
            if app
                .emit("core", tell_window(event, generation, &project, &last))
                .is_err()
            {
                return;
            }
        }
    });
    Ok(())
}

/// The last start or stop of the core, for a window that opened after it. None before a project is opened.
#[tauri::command]
fn core_status(state: State<'_, App>) -> Option<CoreEvent> {
    core_status_of(&state)
}

/// Whether the page should draw only the part.
#[tauri::command]
fn only_part(only: State<'_, OnlyPart>) -> bool {
    only.0
}

/// Opens a project folder, as `patina watch --project` would.
#[tauri::command(async)]
fn open_project(app: AppHandle, state: State<'_, App>, path: String) -> Result<String, String> {
    let folder = project_folder(&path, home_folder())?;
    open_core(&app, &state, folder.clone())?;
    Ok(folder)
}

/// Asks for a folder with the system's dialog, then opens it. None when the person chose nothing.
#[tauri::command(async)]
fn choose_project(app: AppHandle, state: State<'_, App>) -> Result<Option<String>, String> {
    let Some(chosen) = projects::choose_folder(&app)? else {
        return Ok(None);
    };
    let folder = project_folder(&chosen.to_string_lossy(), None)?;
    open_core(&app, &state, folder.clone())?;
    Ok(Some(folder))
}

/// The projects opened before, the newest first, without those whose folder has gone.
#[tauri::command(async)]
fn recent_projects(app: AppHandle) -> Vec<projects::Recent> {
    projects::recent(&app)
}

/// Writes a saved version as a file, where the person says, with Patina's own `patina export` or `patina report` (#212).
/// Returns what the command said, or None when the person chose no place.
#[tauri::command(async)]
fn share_version(
    app: AppHandle,
    state: State<'_, App>,
    version: u32,
    format: String,
) -> Result<Option<String>, String> {
    let format = projects::Format::parse(&format)?;
    let project = current_project(&state)?;
    let Some(path) = projects::choose_file(&app, format, &project, version)? else {
        return Ok(None);
    };
    let out = path
        .to_str()
        .ok_or("That name has a character Patina can't use. Choose another.")?;
    said_by(format.args(&project, version, out), "write the file").map(Some)
}

/// Opens a saved version in the first slicer that `patina slice` finds (#269). Returns what the command said.
#[tauri::command(async)]
fn slice_version(state: State<'_, App>, version: u32) -> Result<String, String> {
    let project = current_project(&state)?;
    said_by(projects::slice_args(&project, version), "open a slicer")
}

/// Compares a scan that the person chooses with a saved version, with Patina's own `patina compare-scan` (#270). Returns
/// what the command said, or None when the person chose nothing.
#[tauri::command(async)]
fn compare_scan(
    app: AppHandle,
    state: State<'_, App>,
    version: u32,
) -> Result<Option<String>, String> {
    let project = current_project(&state)?;
    let Some(scan) = projects::choose_scan(&app)? else {
        return Ok(None);
    };
    said_by(
        projects::scan_args(&project, version, &scan)?,
        "compare the scan",
    )
    .map(Some)
}

/// What Patina's own command said, or why it couldn't do `what`.
fn said_by(args: Vec<String>, what: &str) -> Result<String, String> {
    let output = patina_command()?
        .args(args)
        // Not the project folder, for the same reason as in approve_change.
        .current_dir(std::env::temp_dir())
        .output()
        .map_err(|error| format!("Patina couldn't {what}. {error}"))?;
    let said = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_string();
    if output.status.success() {
        return Ok(said(&output.stdout));
    }
    let problem = said(&output.stderr);
    Err(if problem.is_empty() {
        format!("Patina couldn't {what}, and didn't say why.")
    } else {
        problem
    })
}

/// Patina's own command, for one short piece of work, with nothing to read from.
fn patina_command() -> Result<std::process::Command, String> {
    let mut command = std::process::Command::new(core_program()?);
    if let Some(path) = terminal::child_path() {
        command.env("PATH", path);
    }
    command.stdin(std::process::Stdio::null());
    // The command is a console program, which would otherwise open a console window over Patina on Windows.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(core::CREATE_NO_WINDOW);
    }
    Ok(command)
}

/// Whether the example was made in this folder before, so that it can be opened again instead of refused.
fn has_example(folder: &Path) -> bool {
    folder.join("model").join("Bracket.cs").is_file() && folder.join("requirements.yaml").is_file()
}

/// Makes the example project in a new or empty folder, with Patina's own `patina example`, then opens it (#59). One that
/// was made there before is opened as it is.
#[tauri::command(async)]
fn make_example(app: AppHandle, state: State<'_, App>, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Choose a folder for the example.".into());
    }
    let folder = expand_home(trimmed, home_folder())?;
    if !folder.is_absolute() {
        return Err("Type the whole path of the folder, such as ~/Patina/Example.".into());
    }
    if has_example(&folder) {
        let folder = project_folder(&folder.to_string_lossy(), None)?;
        open_core(&app, &state, folder.clone())?;
        return Ok(folder);
    }
    let output = patina_command()?
        .arg("example")
        .arg(&folder)
        .output()
        .map_err(|error| format!("Patina couldn't make the example. {error}"))?;
    if !output.status.success() {
        let said = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if said.is_empty() {
            "Patina couldn't make the example, and didn't say why.".into()
        } else {
            said
        });
    }
    let folder = project_folder(&folder.to_string_lossy(), None)?;
    open_core(&app, &state, folder.clone())?;
    Ok(folder)
}

/// Approves one change to the requirements, when the person presses Approve in the window (decision 36). The shell asks a
/// one-off copy of the core what approving would write, which writes nothing, then writes it itself, so that nothing an
/// agent can run or reach approves. `target` and `text_hash` say which change, and the text that was shown.
#[tauri::command(async)]
fn approve_change(
    state: State<'_, App>,
    only: State<'_, OnlyPart>,
    target: String,
    text_hash: String,
) -> Result<String, String> {
    if only.0 {
        return Err(
            "This window only shows the part. Open the project in Patina to approve.".into(),
        );
    }
    let well_formed = |text: &str, most: usize| {
        !text.is_empty()
            && text.len() <= most
            && text
                .chars()
                .all(|it| it.is_ascii_alphanumeric() || it == '-')
    };
    if !well_formed(&target, 100) || !well_formed(&text_hash, 64) {
        return Err(
            "Nothing was approved, because the change wasn't named as Patina names it.".into(),
        );
    }
    // One approval at a time, so that two presses can't both pass the checks and record twice.
    static APPROVING: Mutex<()> = Mutex::new(());
    let _one = APPROVING
        .lock()
        .map_err(|_| "Patina is in a bad state. Close it and open it again.")?;
    let project = current_project(&state)?;
    let output = patina_command()?
        .args([
            "approval-plan",
            "--project",
            &project,
            "--target",
            &target,
            "--shown",
            &text_hash,
        ])
        // Not the project folder, which can come from anyone and hold files that a program would read from where it runs.
        .current_dir(std::env::temp_dir())
        .output()
        .map_err(|error| {
            format!("Nothing was approved, because Patina's core couldn't start. {error}")
        })?;
    let plan = approval::read_plan(&String::from_utf8_lossy(&output.stdout))?;
    approval::apply(Path::new(&project), &target, &text_hash, plan)
}

/// Starts the core again by hand, after it stopped too often.
#[tauri::command(async)]
fn restart_core(app: AppHandle, state: State<'_, App>) -> Result<(), String> {
    open_core(&app, &state, current_project(&state)?)
}

/// One message for the core. It only queues the line, so a core that has stopped reading can't hold up the window.
#[tauri::command(async)]
fn core_send(state: State<'_, App>, generation: u64, line: String) -> Result<(), String> {
    let open = state
        .0
        .lock()
        .map_err(|_| "Patina is in a bad state. Close it and open it again.")?;
    if generation != open.generation {
        return Err("That project was closed.".into());
    }
    open.core
        .as_ref()
        .ok_or("Open a project first.")?
        .send(&line)
}

/// The project that is open, from the core's last start or stop.
fn current_project(state: &App) -> Result<String, String> {
    match core_status_of(state) {
        Some(CoreEvent::Started { project, .. } | CoreEvent::Stopped { project, .. }) => {
            Ok(project)
        }
        _ => Err("Open a project first.".into()),
    }
}

fn core_status_of(state: &App) -> Option<CoreEvent> {
    let open = state.0.lock().ok()?;
    open.last.lock().ok()?.clone()
}

/// Opens a terminal panel of one of the kinds in `terminal::Kind`, in the open project. Returns its id.
#[tauri::command(async)]
fn terminal_open(
    app: AppHandle,
    state: State<'_, App>,
    kind: String,
    cols: u16,
    rows: u16,
) -> Result<u64, String> {
    let kind = Kind::parse(&kind)?;
    let project = current_project(&state)?;
    let core = core_program()?;
    let command = terminal::command_for(kind, &core, &project, terminal::child_path())?;
    if kind == Kind::Claude {
        // Said before Claude Code starts, because it follows them. Starting it again goes on.
        if let Some(warning) = terminal::connect_claude(&core, &project)?
            && state.1.lock().map_err(|_| BAD_STATE)?.warn_once(&project)
        {
            return Err(warning);
        }
    }
    Terminals::open(
        &state.1,
        kind,
        command,
        &project,
        (cols, rows),
        move |event: TerminalEvent| {
            let _ = app.emit("terminal", event);
        },
    )
}

/// What the person typed in a panel.
#[tauri::command(async)]
fn terminal_write(state: State<'_, App>, id: u64, data: String) -> Result<(), String> {
    state.1.lock().map_err(|_| BAD_STATE)?.write(id, &data)
}

#[tauri::command(async)]
fn terminal_resize(state: State<'_, App>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    state
        .1
        .lock()
        .map_err(|_| BAD_STATE)?
        .resize(id, cols, rows)
}

#[tauri::command(async)]
fn terminal_close(state: State<'_, App>, id: u64) -> Result<(), String> {
    state.1.lock().map_err(|_| BAD_STATE)?.close(id);
    Ok(())
}

const BAD_STATE: &str = "Patina is in a bad state. Close it and open it again.";

/// The version of this copy, for the settings.
#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Asks GitHub whether there is a newer release. The page calls this only when the person wants it.
#[tauri::command]
async fn update_check(app: AppHandle) -> Result<Option<updates::Offer>, String> {
    updates::check(&app, &app.state::<updates::Shown>()).await
}

/// Installs the update that was shown, when the person presses Install (#65). On macOS and Windows, Patina then starts
/// again. On Linux it only saves the package, and returns where, because installing needs the person's password, which
/// Patina shouldn't ask for.
#[tauri::command]
async fn update_install(app: AppHandle, version: String) -> Result<String, String> {
    let program =
        std::env::current_exe().map_err(|error| format!("Patina can't find itself. {error}"))?;
    updates::can_install_at(&program)?;
    let (update, bytes) = updates::download(&app, &app.state::<updates::Shown>(), &version).await?;
    if cfg!(target_os = "linux") {
        let path = updates::keep_package(&updates::downloads(&app)?, &version, &bytes)?;
        return Ok(path.to_string_lossy().into_owned());
    }
    let project = stop_everything(&app.state::<App>())?;
    let installed = program
        .parent()
        .filter(|_| cfg!(windows))
        .map_or(Ok(()), |folder| {
            updates::wait_until_unused(folder, std::time::Duration::from_secs(5))
        })
        // On Windows this ends Patina, and the installer starts it again.
        .and_then(|()| {
            update
                .install(bytes)
                .map_err(|error| format!("Patina couldn't install the update. {error}"))
        });
    if let Err(problem) = installed {
        if let Some(project) = project {
            open_core(&app, &app.state::<App>(), project)?;
        }
        return Err(problem);
    }
    app.restart()
}

/// Stops the core and the panels, so that nothing uses the files that are replaced. Returns the project that was open.
fn stop_everything(state: &App) -> Result<Option<String>, String> {
    state.1.lock().map_err(|_| BAD_STATE)?.close_all();
    let mut open = state.0.lock().map_err(|_| BAD_STATE)?;
    if let Some(core) = open.core.take() {
        core.stop();
    }
    Ok(open.project.clone())
}

/// Takes `--view` off the start of the arguments, with which the terminal app opens a window for only the part.
fn view_from(args: &[String]) -> (bool, &[String]) {
    match args {
        [flag, rest @ ..] if flag == "--view" => (true, rest),
        _ => (false, args),
    }
}

/// Listens for the terminal app that opened this window, which can only ask for it to come to the front. It asks over
/// standard input, so nothing else can, and there is no port. The window stays when that program ends.
fn come_when_called(app: AppHandle) {
    thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            if line.trim() == "front"
                && let Some(window) = app.get_webview_window("main")
            {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    });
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
    let started: Vec<String> = std::env::args().skip(1).collect();
    let (only_the_part, args) = view_from(&started);
    let folder = folder_from(args);
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(App(Mutex::default(), Arc::default()))
        .manage(updates::Shown::default())
        .manage(OnlyPart(only_the_part))
        .setup(move |app| {
            let folder = folder.and_then(|it| project_folder(&it, home_folder()).ok());
            if only_the_part && let Some(window) = app.get_webview_window("main") {
                let name = folder.as_deref().and_then(|it| Path::new(it).file_name());
                let _ = window.set_title(&match name {
                    Some(name) => format!("{}: part", name.to_string_lossy()),
                    None => "Part".into(),
                });
                let _ = window.set_size(tauri::LogicalSize::new(1040.0, 760.0));
                let _ = window.set_focus();
                come_when_called(app.handle().clone());
            }
            if let Some(folder) = folder {
                let handle = app.handle().clone();
                open_core(&handle, &handle.state::<App>(), folder)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core_status,
            only_part,
            open_project,
            choose_project,
            recent_projects,
            make_example,
            share_version,
            slice_version,
            compare_scan,
            approve_change,
            restart_core,
            core_send,
            terminal_open,
            terminal_write,
            terminal_resize,
            terminal_close,
            app_version,
            update_check,
            update_install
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
        let expected = ordinary(here.canonicalize().unwrap());
        assert_eq!(
            project_folder(here.to_str().unwrap(), None).unwrap(),
            expected.to_str().unwrap()
        );
        assert!(project_folder("  ", None).unwrap_err().contains("Choose"));
        assert!(
            project_folder("/no/such/folder", None)
                .unwrap_err()
                .contains("can't be opened")
        );
        let file = here.join(format!("patina-desktop-{}", std::process::id()));
        std::fs::write(&file, "").unwrap();
        assert!(
            project_folder(file.to_str().unwrap(), None)
                .unwrap_err()
                .contains("isn't a folder")
        );
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn an_example_made_before_is_known_by_its_files() {
        let folder = std::env::temp_dir().join(format!("patina-example-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("model")).unwrap();
        assert!(!has_example(&folder));
        std::fs::write(folder.join("model").join("Bracket.cs"), "").unwrap();
        assert!(!has_example(&folder));
        std::fs::write(folder.join("requirements.yaml"), "").unwrap();
        assert!(has_example(&folder));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_tilde_is_the_home_folder() {
        let home = std::env::temp_dir();
        let expected = ordinary(home.canonicalize().unwrap());
        assert_eq!(
            project_folder("~", Some(home.clone())).unwrap(),
            expected.to_str().unwrap()
        );
        assert_eq!(
            expand_home("~/parts", Some(home.clone())).unwrap(),
            home.join("parts")
        );
        assert_eq!(
            expand_home("~other/parts", Some(home.clone())).unwrap(),
            PathBuf::from("~other/parts")
        );
        assert_eq!(
            expand_home("parts/~", Some(home)).unwrap(),
            PathBuf::from("parts/~")
        );
        assert!(
            expand_home("~/parts", None)
                .unwrap_err()
                .contains("home folder")
        );
    }

    #[test]
    fn windows_paths_lose_their_long_prefix() {
        assert_eq!(
            ordinary(PathBuf::from(r"\\?\C:\parts\bracket")),
            PathBuf::from(r"C:\parts\bracket")
        );
        assert_eq!(
            ordinary(PathBuf::from(r"\\?\UNC\server\share\part")),
            PathBuf::from(r"\\server\share\part")
        );
        assert_eq!(
            ordinary(PathBuf::from("/parts/bracket")),
            PathBuf::from("/parts/bracket")
        );
    }

    #[test]
    fn the_window_hears_each_event_with_its_generation_and_the_last_is_kept() {
        let last = Mutex::new(None);
        let started = tell_window(Event::Started { restarts: 1 }, 3, "/p", &last);
        assert_eq!(
            started,
            CoreEvent::Started {
                generation: 3,
                project: "/p".into(),
                restarts: 1
            }
        );
        let line = tell_window(Event::Line("x".into()), 3, "/p", &last);
        assert_eq!(
            line,
            CoreEvent::Line {
                generation: 3,
                line: "x".into()
            }
        );
        assert_eq!(*last.lock().unwrap(), Some(started));
        let stopped = tell_window(
            Event::Stopped {
                reason: "r".into(),
                again: false,
            },
            3,
            "/p",
            &last,
        );
        assert_eq!(*last.lock().unwrap(), Some(stopped));
        let json = serde_json::to_value(CoreEvent::Line {
            generation: 3,
            line: "x".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "kind": "line", "generation": 3, "line": "x" })
        );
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
        let started = args(&["--view", "--project", "parts/bracket"]);
        let (view, rest) = view_from(&started);
        assert!(view);
        assert_eq!(folder_from(rest), Some("parts/bracket".into()));
        // Only as the first word, so that a folder can have any name.
        let started = args(&["--project", "--view"]);
        assert_eq!(view_from(&started), (false, &started[..]));
        assert_eq!(folder_from(&started), Some("--view".into()));
        assert_eq!(folder_from(&args(&["--project"])), None);
        assert_eq!(folder_from(&args(&["-psn_0_123"])), None);
        assert_eq!(folder_from(&args(&[])), None);
    }
}
