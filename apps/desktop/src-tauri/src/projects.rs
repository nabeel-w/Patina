//! The projects the person opened, and the system's own dialogs for choosing a folder or a file (#212, #235). The page
//! asks for a dialog and gets back only what the person chose there. It can't name a program or its arguments: a
//! version is a number, and a format is one of the list below.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};

/// How many projects are remembered.
const MOST: usize = 8;
const FILE: &str = "recent-projects.json";

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Recent {
    pub path: String,
    pub name: String,
}

/// `project` first, then the others that were there, without repeats and without folders that have gone.
pub fn with_newest(before: Vec<Recent>, project: Option<&str>) -> Vec<Recent> {
    let newest = project.map(|path| Recent {
        path: path.into(),
        name: Path::new(path)
            .file_name()
            .map_or_else(|| path.into(), |it| it.to_string_lossy().into_owned()),
    });
    let others = before
        .into_iter()
        .filter(|it| Some(it.path.as_str()) != project);
    newest
        .into_iter()
        .chain(others)
        .filter(|it| Path::new(&it.path).is_dir())
        .take(MOST)
        .collect()
}

fn list_at(folder: &Path) -> Vec<Recent> {
    fs::read_to_string(folder.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok()
}

pub fn recent(app: &AppHandle) -> Vec<Recent> {
    folder(app).map_or_else(Vec::new, |it| with_newest(list_at(&it), None))
}

/// Remembers a project that was opened. Only a convenience, so a list that can't be kept stops nothing.
pub fn remember(app: &AppHandle, project: &str) {
    let Some(folder) = folder(app) else { return };
    let list = with_newest(list_at(&folder), Some(project));
    if let Ok(text) = serde_json::to_string(&list)
        && fs::create_dir_all(&folder).is_ok()
    {
        let _ = fs::write(folder.join(FILE), text);
    }
}

fn path_of(chosen: Option<FilePath>) -> Result<Option<PathBuf>, String> {
    chosen
        .map(|it| {
            it.into_path()
                .map_err(|_| "Patina can only use a folder on this computer.".to_string())
        })
        .transpose()
}

/// The system's folder dialog. None when the person chose nothing.
pub fn choose_folder(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    path_of(
        app.dialog()
            .file()
            .set_title("Choose a project folder")
            .blocking_pick_folder(),
    )
}

/// The system's dialog for a scan of a printed part (#270). None when the person chose nothing.
pub fn choose_scan(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    path_of(
        app.dialog()
            .file()
            .set_title("Choose a scan of the printed part, in mm")
            .add_filter("STL", &["stl", "STL"])
            .blocking_pick_file(),
    )
}

/// The arguments for opening a version in a slicer. Which one is for Patina's own command to find.
pub fn slice_args(project: &str, version: u32) -> Vec<String> {
    ["slice", &version.to_string(), "--project", project]
        .map(String::from)
        .to_vec()
}

/// The arguments for comparing a scan. The dialog gives a whole path, which can't pass for an option.
pub fn scan_args(project: &str, version: u32, scan: &Path) -> Result<Vec<String>, String> {
    let name = scan
        .to_str()
        .filter(|_| scan.is_absolute())
        .ok_or("That name has a character Patina can't use. Rename the file and try again.")?;
    Ok([
        "compare-scan",
        &version.to_string(),
        "--project",
        project,
        "--",
        name,
    ]
    .map(String::from)
    .to_vec())
}

/// What a version can be written as. Nothing else can be asked for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Format {
    pub name: &'static str,
    command: &'static str,
    about: &'static str,
}

const FORMATS: [Format; 5] = [
    Format {
        name: "3mf",
        command: "export",
        about: "3MF, for a slicer",
    },
    Format {
        name: "stl",
        command: "export",
        about: "STL",
    },
    Format {
        name: "vdb",
        command: "export",
        about: "VDB voxels",
    },
    Format {
        name: "pdf",
        command: "report",
        about: "PDF report",
    },
    Format {
        name: "md",
        command: "report",
        about: "Markdown report",
    },
];

impl Format {
    pub fn parse(name: &str) -> Result<Format, String> {
        FORMATS
            .into_iter()
            .find(|it| it.name == name)
            .ok_or_else(|| format!("Patina can't write a version as \"{name}\"."))
    }

    /// The arguments of Patina's own command, which decides what goes in the file and refuses what it can't stand for.
    pub fn args(self, project: &str, version: u32, out: &str) -> Vec<String> {
        [
            self.command,
            &version.to_string(),
            "--project",
            project,
            "--format",
            self.name,
            // One argument, so that a name that starts with "-" can't pass for an option.
            &format!("--out={out}"),
        ]
        .map(String::from)
        .to_vec()
    }

    /// The name that the dialog starts with, such as "Shelf bracket v3.3mf".
    pub fn first_name(self, project: &str, version: u32) -> String {
        let name = Path::new(project)
            .file_name()
            .map_or_else(|| "part".into(), |it| it.to_string_lossy().into_owned());
        let kind = if self.command == "report" {
            " report"
        } else {
            ""
        };
        format!("{name} v{version}{kind}.{}", self.name)
    }
}

/// `path` with the format's ending, which a person can leave out in the dialog, and which the command needs.
pub fn with_ending(path: PathBuf, format: Format) -> PathBuf {
    if path
        .extension()
        .is_some_and(|it| it.eq_ignore_ascii_case(format.name))
    {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".");
    name.push(format.name);
    name.into()
}

/// The system's dialog for where to save, which also asks before it replaces a file. None when the person chose nothing.
pub fn choose_file(
    app: &AppHandle,
    format: Format,
    project: &str,
    version: u32,
) -> Result<Option<PathBuf>, String> {
    let chosen = path_of(
        app.dialog()
            .file()
            .set_title("Save as")
            .add_filter(format.about, &[format.name])
            .set_file_name(format.first_name(project, version))
            .blocking_save_file(),
    )?;
    let Some(path) = chosen else { return Ok(None) };
    let whole = with_ending(path.clone(), format);
    // The dialog asked about the name as it was typed, not about this one.
    if whole != path && whole.exists() {
        return Err(format!(
            "{} exists already. Choose that name in the dialog to replace it, or another one.",
            whole.display()
        ));
    }
    Ok(Some(whole))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_project_is_first_once_and_missing_folders_go() {
        let here = std::env::temp_dir();
        let here = here.to_str().unwrap();
        let old = |path: &str| Recent {
            path: path.into(),
            name: "x".into(),
        };
        let list = with_newest(
            vec![old("/no/such/folder"), old("/"), old(here)],
            Some(here),
        );
        assert_eq!(
            list.iter().map(|it| it.path.as_str()).collect::<Vec<_>>(),
            [here, "/"]
        );
        assert_eq!(with_newest(vec![old("/"); 20], None).len(), MOST);
    }

    #[test]
    fn only_listed_formats_are_written_by_patinas_own_commands() {
        let args = |name| Format::parse(name).unwrap().args("/p", 3, "/out/a.x");
        assert_eq!(
            args("3mf"),
            [
                "export",
                "3",
                "--project",
                "/p",
                "--format",
                "3mf",
                "--out=/out/a.x"
            ]
        );
        assert_eq!(args("pdf")[0], "report");
        for name in ["", "sh", "../3mf", "3MF", "--out=/x"] {
            assert!(Format::parse(name).is_err(), "{name}");
        }
    }

    #[test]
    fn a_scan_and_a_slicer_get_only_a_version_and_what_the_dialog_gave() {
        assert_eq!(slice_args("/p", 3), ["slice", "3", "--project", "/p"]);
        let scan = std::env::temp_dir().join("--with.stl");
        assert_eq!(
            scan_args("/p", 3, &scan).unwrap(),
            [
                "compare-scan",
                "3",
                "--project",
                "/p",
                "--",
                scan.to_str().unwrap()
            ]
        );
        assert!(scan_args("/p", 3, Path::new("--with.stl")).is_err());
    }

    #[test]
    fn a_file_gets_its_ending_and_a_name_that_says_what_it_is() {
        let stl = Format::parse("stl").unwrap();
        assert_eq!(
            with_ending("/a/part".into(), stl),
            PathBuf::from("/a/part.stl")
        );
        assert_eq!(
            with_ending("/a/part.STL".into(), stl),
            PathBuf::from("/a/part.STL")
        );
        assert_eq!(
            with_ending("/a/v1.2".into(), stl),
            PathBuf::from("/a/v1.2.stl")
        );
        assert_eq!(stl.first_name("/p/Shelf", 2), "Shelf v2.stl");
        assert_eq!(
            Format::parse("pdf").unwrap().first_name("/p/Shelf", 2),
            "Shelf v2 report.pdf"
        );
    }
}
