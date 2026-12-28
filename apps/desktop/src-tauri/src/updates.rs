//! Updates (#65). Patina asks GitHub for the newest release only when the person says so, shows what changed, and
//! installs only the version it showed, after they press Install. The page never names an address or a file.
//!
//! Tauri's updater downloads the file and checks its minisign signature with the key in `tauri.conf.json`, the same as
//! `minisign.pub`. The version has to be in the signature too, so an old release can't be passed off as a new one. The
//! release notes aren't signed: they are only text, and come over HTTPS.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How long to wait for the short list of what the newest release holds.
const CHECK_WAIT: Duration = Duration::from_secs(20);

/// The update that was shown last. Only this one can be installed.
#[derive(Default)]
pub struct Shown(Mutex<Option<Update>>);

/// What one release says about checks whose results changed.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ResultsChange {
    version: String,
    text: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    version: String,
    current: String,
    notes: String,
    /// Every release since this copy that changes results, the newest first. None if the release doesn't say.
    results: Option<Vec<ResultsChange>>,
    /// False where Patina only downloads the file, and the person installs it.
    installs: bool,
}

/// How far a download is, as the "update" event.
#[derive(Clone, Serialize)]
struct Progress {
    received: u64,
    total: Option<u64>,
}

/// The versions after `current` that change results. A person may skip releases, so the newest one's notes aren't enough.
fn results_since(manifest: &serde_json::Value, current: &str) -> Option<Vec<ResultsChange>> {
    let current = Version::parse(current).ok()?;
    let all: Vec<ResultsChange> = serde_json::from_value(manifest.get("results")?.clone()).ok()?;
    let mut newer = Vec::new();
    for change in all {
        // One that can't be read makes the whole list doubtful, and Patina then says that it doesn't know.
        let version = Version::parse(&change.version).ok()?;
        if version > current {
            newer.push((version, change));
        }
    }
    newer.sort_by(|a, b| b.0.cmp(&a.0));
    Some(newer.into_iter().map(|it| it.1).collect())
}

/// Asks for the newest release, and remembers it if it is newer than this copy.
pub async fn check<R: Runtime>(app: &AppHandle<R>, shown: &Shown) -> Result<Option<Offer>, String> {
    let current = app.package_info().version.to_string();
    if current == "0.0.0" {
        return Err("This copy was built from source, so it has no updates. Get the newest source and build it again.".into());
    }
    let problem = |error: tauri_plugin_updater::Error| {
        format!(
            "Patina couldn't look for updates. Check the internet connection, and try again. {error}"
        )
    };
    let updater = app
        .updater_builder()
        .timeout(CHECK_WAIT)
        .build()
        .map_err(problem)?;
    let found = updater.check().await.map_err(problem)?;
    let offer = found.as_ref().map(|it| Offer {
        version: it.version.clone(),
        current: current.clone(),
        notes: it.body.clone().unwrap_or_default(),
        results: results_since(&it.raw_json, &current),
        installs: !cfg!(target_os = "linux"),
    });
    *shown.0.lock().map_err(|_| crate::BAD_STATE)? = found;
    Ok(offer)
}

/// Downloads the update that was shown, and checks its signature and version. Nothing is installed.
pub async fn download<R: Runtime>(
    app: &AppHandle<R>,
    shown: &Shown,
    version: &str,
) -> Result<(Update, Vec<u8>), String> {
    let update = shown
        .0
        .lock()
        .map_err(|_| crate::BAD_STATE)?
        .clone()
        .filter(|it| it.version == version)
        .ok_or("That isn't the update Patina showed. Look for updates again.")?;
    let mut received = 0;
    let mut told = 0;
    let bytes = update
        .download(
            |piece, total| {
                received += piece as u64;
                // About a hundred messages for a whole installer.
                if received - told >= 1_000_000 {
                    told = received;
                    let _ = app.emit("update", Progress { received, total });
                }
            },
            || (),
        )
        .await
        .map_err(|error| match error {
            tauri_plugin_updater::Error::Minisign(_)
            | tauri_plugin_updater::Error::MissingSignedVersion
            | tauri_plugin_updater::Error::SignedVersionMismatch { .. } => format!(
                "Nothing was installed. The download isn't signed by Patina's maintainer as version {version}, so it \
                 may have been tampered with. {error}"
            ),
            _ => format!("Nothing was installed. The download stopped. Try again. {error}"),
        })?;
    Ok((update, bytes))
}

/// Whether this copy is where it can be replaced, which is worked out before anything is stopped.
pub fn can_install_at(program: &Path) -> Result<(), String> {
    let at = program.to_string_lossy();
    if cfg!(target_os = "macos")
        && (at.starts_with("/Volumes/") || at.contains("/AppTranslocation/"))
    {
        return Err("Patina is running from where it was downloaded, so it can't replace itself. Drag it to \
                    Applications, open it there, and try again."
            .into());
    }
    Ok(())
}

/// Windows can't replace a program that runs. The user's own Claude Code may be running Patina's command, so this waits a
/// moment for Patina's own programs to end, and then says what to do. `folder` is where Patina is installed.
pub fn wait_until_unused(folder: &Path, patience: Duration) -> Result<(), String> {
    let from = std::time::Instant::now();
    for name in ["patina.exe", "dotnet/dotnet.exe"] {
        let file = folder.join(name);
        while file.exists() && std::fs::OpenOptions::new().write(true).open(&file).is_err() {
            if from.elapsed() > patience {
                return Err("Nothing was installed, because another program is using Patina. Close other programs that \
                            use it, such as Claude Code or a terminal, and try again."
                    .into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    Ok(())
}

/// Keeps a checked Linux package in `folder`, never over another file. Returns where it is.
pub fn keep_package(folder: &Path, version: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let problem = |error: std::io::Error| {
        format!(
            "Patina couldn't save the update in {}. {error}",
            folder.display()
        )
    };
    std::fs::create_dir_all(folder).map_err(problem)?;
    for number in 1..100 {
        let end = if number == 1 {
            String::new()
        } else {
            format!("-{number}")
        };
        let path = folder.join(format!("patina-cad-{version}-linux-x64{end}.deb"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                return file
                    .write_all(bytes)
                    .map(|()| path.clone())
                    .map_err(|error| {
                        let _ = std::fs::remove_file(&path);
                        problem(error)
                    });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(problem(error)),
        }
    }
    Err(format!(
        "{} is full of Patina's updates. Remove the old ones and try again.",
        folder.display()
    ))
}

/// The person's folder for downloads, for the Linux package.
pub fn downloads<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .download_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|error| format!("Patina can't find a folder to save the update in. {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};

    const FILE: &[u8] = include_bytes!("../tests/updates/update.bin");
    const KEY: &str = include_str!("../tests/updates/test.pub");
    const SIGNED: &str = include_str!("../tests/updates/0.2.0.minisig");
    const WITHOUT_VERSION: &str = include_str!("../tests/updates/no-version.minisig");

    fn base64(text: &str) -> String {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(text)
    }

    /// A stand-in for GitHub, which gives the list and the file until the test ends. Returns its address.
    fn release(version: &str, signature: &str, file: &'static [u8]) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", server.local_addr().unwrap());
        let one =
            serde_json::json!({ "url": format!("{address}/file"), "signature": base64(signature) });
        let manifest = serde_json::json!({
            "version": version,
            "notes": "### Fixed\n\n- A crash",
            "results": [
                { "version": "0.1.0", "text": "- Old news" },
                { "version": "0.1.5", "text": "- `min_wall` is stricter" },
                { "version": "0.2.0", "text": "- `mass` is lower" },
            ],
            "platforms": { "darwin-aarch64": one, "windows-x86_64": one, "linux-x86_64": one, "linux-aarch64": one },
        })
        .to_string();
        std::thread::spawn(move || {
            for stream in server.incoming() {
                let mut stream = stream.unwrap();
                let mut asked = [0; 4096];
                let read = stream.read(&mut asked).unwrap();
                let body = if asked[..read].starts_with(b"GET /file") {
                    file
                } else {
                    manifest.as_bytes()
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(body).unwrap();
            }
        });
        address
    }

    /// Patina `version`, which gets its updates from `address`.
    fn app(version: &str, address: &str, key: &str) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = Version::parse(version).unwrap();
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": base64(key),
                "endpoints": [format!("{address}/latest.json")],
                "requireSignedVersion": true,
                "dangerousInsecureTransportProtocol": true,
            }),
        );
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    fn run<T>(work: impl Future<Output = T>) -> T {
        tauri::async_runtime::block_on(work)
    }

    #[test]
    fn a_signed_update_is_offered_with_every_change_to_results_and_then_downloaded() {
        let app = app("0.1.0", &release("0.2.0", SIGNED, FILE), KEY);
        let shown = Shown::default();
        let offer = run(check(app.handle(), &shown)).unwrap().unwrap();
        assert_eq!(offer.version, "0.2.0");
        assert_eq!(offer.notes, "### Fixed\n\n- A crash");
        let versions: Vec<_> = offer
            .results
            .unwrap()
            .into_iter()
            .map(|it| it.version)
            .collect();
        assert_eq!(versions, ["0.2.0", "0.1.5"]);
        let (_, bytes) = run(download(app.handle(), &shown, "0.2.0")).unwrap();
        assert_eq!(bytes, FILE);
    }

    #[test]
    fn only_the_version_that_was_shown_is_downloaded() {
        let app = app("0.1.0", &release("0.2.0", SIGNED, FILE), KEY);
        let shown = Shown::default();
        let refused = |version: &str| run(download(app.handle(), &shown, version)).err().unwrap();
        assert!(refused("0.2.0").contains("isn't the update Patina showed"));
        run(check(app.handle(), &shown)).unwrap();
        assert!(refused("0.3.0").contains("isn't the update Patina showed"));
    }

    #[test]
    fn nothing_that_the_maintainer_didnt_sign_as_that_version_is_accepted() {
        let refused = |version: &str, signature: &str, file: &'static [u8], key: &str| {
            let app = app("0.1.0", &release(version, signature, file), key);
            let shown = Shown::default();
            run(check(app.handle(), &shown)).unwrap().unwrap();
            let said = run(download(app.handle(), &shown, version)).err().unwrap();
            assert!(
                said.contains("isn't signed by Patina's maintainer"),
                "{said}"
            );
        };
        // A changed file.
        refused("0.2.0", SIGNED, b"Something else", KEY);
        // An older release, passed off as a newer one.
        refused("0.3.0", SIGNED, FILE, KEY);
        // A signature that names no version.
        refused("0.2.0", WITHOUT_VERSION, FILE, KEY);
        // Another key.
        refused(
            "0.2.0",
            SIGNED,
            FILE,
            include_str!("../../../../minisign.pub"),
        );
    }

    #[test]
    fn the_same_version_an_older_one_and_a_copy_from_source_get_no_offer() {
        for version in ["0.2.0", "0.3.0"] {
            let app = app(version, &release("0.2.0", SIGNED, FILE), KEY);
            assert_eq!(run(check(app.handle(), &Shown::default())), Ok(None));
        }
        let app = app("0.0.0", "http://127.0.0.1:9", KEY);
        assert!(
            run(check(app.handle(), &Shown::default()))
                .unwrap_err()
                .contains("built from source")
        );
    }

    #[test]
    fn a_release_that_doesnt_say_clearly_whether_results_change_is_unknown() {
        let read = |manifest| results_since(&manifest, "0.1.0");
        assert_eq!(read(serde_json::json!({})), None);
        assert_eq!(
            read(serde_json::json!({ "results": [{ "version": "next", "text": "x" }] })),
            None
        );
        assert_eq!(read(serde_json::json!({ "results": [] })), Some(vec![]));
    }

    #[test]
    fn the_app_trusts_the_key_in_the_repository_and_insists_on_a_signed_version() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        let key = include_str!("../../../../minisign.pub").replace("\r\n", "\n");
        assert_eq!(updater["pubkey"], base64(&key));
        assert_eq!(updater["requireSignedVersion"], true);
        for (name, value) in updater.as_object().unwrap() {
            assert!(
                !name.starts_with("dangerous") && name != "allowDowngrades",
                "{name}: {value}"
            );
        }
        assert_eq!(
            updater["endpoints"],
            serde_json::json!([
                "https://github.com/nabeel-w/Patina/releases/latest/download/latest.json"
            ])
        );
    }

    #[test]
    fn a_linux_package_never_replaces_a_file() {
        let folder = std::env::temp_dir().join(format!("patina-updates-{}", std::process::id()));
        let first = keep_package(&folder, "0.2.0", b"one").unwrap();
        let second = keep_package(&folder, "0.2.0", b"two").unwrap();
        assert!(first.ends_with("patina-cad-0.2.0-linux-x64.deb"));
        assert!(second.ends_with("patina-cad-0.2.0-linux-x64-2.deb"));
        assert_eq!(std::fs::read(first).unwrap(), b"one");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_copy_in_a_disk_image_isnt_replaced() {
        assert!(
            can_install_at(Path::new(
                "/Volumes/Patina/Patina.app/Contents/MacOS/patina-desktop"
            ))
            .is_err()
        );
        assert!(
            can_install_at(Path::new(
                "/Applications/Patina.app/Contents/MacOS/patina-desktop"
            ))
            .is_ok()
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_program_in_use_stops_the_update_with_advice() {
        let folder = std::env::temp_dir().join(format!("patina-in-use-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let program = folder.join("patina.exe");
        std::fs::copy(r"C:\Windows\System32\cmd.exe", &program).unwrap();
        let wait = Duration::from_millis(300);
        assert_eq!(wait_until_unused(&folder, wait), Ok(()));
        let mut child = std::process::Command::new(&program)
            .args(["/c", "pause"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        assert!(
            wait_until_unused(&folder, wait)
                .unwrap_err()
                .contains("Claude Code")
        );
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(wait_until_unused(&folder, Duration::from_secs(5)), Ok(()));
        std::fs::remove_dir_all(folder).unwrap();
    }
}
