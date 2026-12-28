//! Approving a change to the requirements, in the window only (decision 35, for now).
//!
//! Anything with a shell can start `patina serve` or run `patina review`, so neither approves. When the person presses
//! Approve in the window, the shell asks its own core for a plan of what approving would write
//! (`patina-core approval-plan`), which writes nothing, and then writes it here, in the window's own process. This stops
//! a Patina command or tool from approving for an agent. It doesn't stop a program of the same user from writing the
//! same files, or from pressing the button for the person: docs/decisions.md says so.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const REQUIREMENTS: &str = "requirements.yaml";
pub const HISTORY: &str = "requirements-history.jsonl";
const PROPOSALS: [&str; 2] = [".patina", "proposals"];

/// What the core worked out. `history` is the record's line, `current_hash` the hash of requirements.yaml when it was
/// worked out, and `requirements` with `proposal` what a proposal changes.
#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all_fields = "camelCase", tag = "ok")]
pub enum Plan {
    #[serde(rename = "true")]
    Ready {
        history: String,
        current_hash: String,
        requirements: Option<String>,
        proposal: Option<String>,
    },
    #[serde(rename = "false")]
    Refused { problem: String },
}

/// Reads the core's answer. Its "ok" is a JSON boolean, which serde's tags can't match, so it is turned into a string.
pub fn read_plan(output: &str) -> Result<Plan, String> {
    let mut value: serde_json::Value = serde_json::from_str(output.trim())
        .map_err(|_| "Patina's core gave an answer that it couldn't read.".to_string())?;
    if let Some(ok) = value.get("ok").and_then(|it| it.as_bool()) {
        value["ok"] = serde_json::Value::String(ok.to_string());
    }
    serde_json::from_value(value)
        .map_err(|_| "Patina's core gave an answer that it couldn't read.".to_string())
}

/// The hash that Patina's core gives a text: SHA-256 of its UTF-8, in lower-case hex. A file that isn't UTF-8 is read
/// as the core reads it, with each bad byte replaced.
pub fn hash_text(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A proposal's id, as Patina makes them. Anything else could name another file.
fn proposal_id_is_valid(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.len() == 5
        && groups.iter().zip([8, 4, 4, 4, 12]).all(|(group, length)| {
            group.len() == length
                && group
                    .chars()
                    .all(|it| it.is_ascii_digit() || ('a'..='f').contains(&it))
        })
}

/// Refuses a path that is a link, as the core does, because a project from someone else could lead anywhere.
fn not_a_link(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(found) if found.file_type().is_symlink() => Err(format!(
            "{} is a link, so Patina won't write through it. Replace it with an ordinary file or folder.",
            path.display()
        )),
        _ => Ok(()),
    }
}

fn read_requirements(path: &Path) -> Result<String, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(format!("Patina couldn't read {}. {error}", path.display())),
    }
}

/// Writes an approval that the core worked out, in the order the core itself would: the record first, then the new
/// requirements, which take the record back if they can't be written, then the proposal goes. Returns what was done.
pub fn apply(project: &Path, plan: Plan) -> Result<String, String> {
    let (history, current_hash, requirements, proposal) = match plan {
        Plan::Refused { problem } => return Err(format!("Nothing was approved. {problem}")),
        Plan::Ready {
            history,
            current_hash,
            requirements,
            proposal,
        } => (history, current_hash, requirements, proposal),
    };
    if history.contains('\n') || serde_json::from_str::<serde_json::Value>(&history).is_err() {
        return Err(
            "Nothing was approved, because the record that Patina's core made can't be read."
                .into(),
        );
    }
    let proposals: PathBuf = PROPOSALS
        .iter()
        .fold(project.to_path_buf(), |it, name| it.join(name));
    let proposal_path =
        match &proposal {
            Some(id) if proposal_id_is_valid(id) => Some(proposals.join(format!("{id}.json"))),
            Some(_) => return Err(
                "Nothing was approved, because the proposal's name isn't one that Patina makes."
                    .into(),
            ),
            None => None,
        };
    if requirements.is_some() != proposal.is_some() {
        return Err(
            "Nothing was approved, because the plan from Patina's core is incomplete.".into(),
        );
    }
    let approved = project.join(REQUIREMENTS);
    let record_path = project.join(HISTORY);
    let mut paths = vec![
        approved.clone(),
        record_path.clone(),
        project.join(PROPOSALS[0]),
        proposals.clone(),
    ];
    paths.extend(proposal_path.clone());
    for path in &paths {
        not_a_link(path)?;
    }
    // It may have changed since the core looked, and only the file that was shown may be approved.
    if hash_text(&read_requirements(&approved)?) != current_hash {
        return Err(
            "Nothing was approved, because requirements.yaml changed after it was shown. Start the review again.".into(),
        );
    }
    if let Some(path) = &proposal_path
        && !path.is_file()
    {
        return Err("Nothing was approved, because the proposal is no longer waiting.".into());
    }

    let size = fs::metadata(&record_path).map(|it| it.len()).unwrap_or(0);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&record_path)
        .map_err(|error| {
            format!("Nothing was approved, because Patina couldn't write {HISTORY}. {error}")
        })?;
    file.write_all(format!("{history}\n").as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|error| {
            format!("Nothing was approved, because Patina couldn't write {HISTORY}. {error}")
        })?;
    drop(file);

    let Some(text) = requirements else {
        return Ok("Approved. requirements.yaml is now the approved file.".into());
    };
    let temporary = project.join(format!(
        "{REQUIREMENTS}.{}.tmp",
        proposal.as_deref().unwrap_or("approval")
    ));
    let written =
        fs::write(&temporary, text.as_bytes()).and_then(|()| fs::rename(&temporary, &approved));
    if let Err(error) = written {
        let _ = fs::remove_file(&temporary);
        // Without the new requirements, the record would be false, so it is taken back.
        let _ = OpenOptions::new()
            .write(true)
            .open(&record_path)
            .and_then(|it| it.set_len(size));
        return Err(format!(
            "Nothing was approved, because Patina couldn't write requirements.yaml. {error}"
        ));
    }
    if let Some(path) = proposal_path {
        let _ = fs::remove_file(path);
    }
    Ok("Approved. requirements.yaml was updated.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123abcd-0000-4000-8000-0123456789ab";

    fn project() -> PathBuf {
        let folder = std::env::temp_dir().join(format!(
            "patina-approval-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(folder.join(".patina").join("proposals")).unwrap();
        folder
    }

    fn ready(current: &str, requirements: Option<&str>, proposal: Option<&str>) -> Plan {
        Plan::Ready {
            history: r#"{"decision":"approved"}"#.into(),
            current_hash: hash_text(current),
            requirements: requirements.map(Into::into),
            proposal: proposal.map(Into::into),
        }
    }

    #[test]
    fn hashes_as_the_core_does() {
        // The hashes of "" and "abc", as Node's sha256 gives them.
        assert_eq!(
            hash_text(""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hash_text("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn reads_the_core_s_answer() {
        let plan = read_plan(
            r#"{"ok":true,"history":"{}","currentHash":"ab","requirements":"x","proposal":"p"}"#,
        );
        assert_eq!(
            plan,
            Ok(Plan::Ready {
                history: "{}".into(),
                current_hash: "ab".into(),
                requirements: Some("x".into()),
                proposal: Some("p".into())
            })
        );
        assert_eq!(
            read_plan(r#"{"ok":false,"problem":"No."}"#),
            Ok(Plan::Refused {
                problem: "No.".into()
            })
        );
        assert!(read_plan("not json").is_err());
        assert!(read_plan(r#"{"ok":"true"}"#).is_err());
    }

    #[test]
    fn approves_a_proposal_and_records_it_first() {
        let folder = project();
        fs::write(folder.join(REQUIREMENTS), "old\n").unwrap();
        fs::write(
            folder.join(".patina/proposals").join(format!("{ID}.json")),
            "{}",
        )
        .unwrap();
        let said = apply(&folder, ready("old\n", Some("new\n"), Some(ID))).unwrap();
        assert!(said.contains("updated"));
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "new\n"
        );
        assert_eq!(
            fs::read_to_string(folder.join(HISTORY)).unwrap(),
            "{\"decision\":\"approved\"}\n"
        );
        assert!(
            !folder
                .join(".patina/proposals")
                .join(format!("{ID}.json"))
                .exists()
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn approves_a_change_made_outside_patina_as_it_is() {
        let folder = project();
        fs::write(folder.join(REQUIREMENTS), "edited\n").unwrap();
        apply(&folder, ready("edited\n", None, None)).unwrap();
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "edited\n"
        );
        assert_eq!(
            fs::read_to_string(folder.join(HISTORY))
                .unwrap()
                .lines()
                .count(),
            1
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn refuses_what_changed_after_it_was_shown_or_doesn_t_fit() {
        let folder = project();
        fs::write(folder.join(REQUIREMENTS), "changed since\n").unwrap();
        let refused = |plan| apply(&folder, plan).unwrap_err();
        assert!(refused(ready("shown\n", None, None)).contains("changed after it was shown"));
        assert!(
            refused(ready(
                "changed since\n",
                Some("x"),
                Some("../../etc/passwd")
            ))
            .contains("isn't one")
        );
        assert!(refused(ready("changed since\n", Some("x"), None)).contains("incomplete"));
        assert!(
            refused(ready("changed since\n", Some("x"), Some(ID))).contains("no longer waiting")
        );
        assert!(
            refused(Plan::Refused {
                problem: "It is outdated.".into()
            })
            .contains("It is outdated.")
        );
        let mut bad = ready("changed since\n", None, None);
        if let Plan::Ready { history, .. } = &mut bad {
            *history = "{}\n{\"decision\":\"approved\"}".into();
        }
        assert!(refused(bad).contains("can't be read"));
        assert!(!folder.join(HISTORY).exists());
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "changed since\n"
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_a_link() {
        let folder = project();
        let outside = project();
        fs::write(outside.join("elsewhere.jsonl"), "").unwrap();
        std::os::unix::fs::symlink(outside.join("elsewhere.jsonl"), folder.join(HISTORY)).unwrap();
        assert!(
            apply(&folder, ready("", None, None))
                .unwrap_err()
                .contains("is a link")
        );
        assert_eq!(
            fs::read_to_string(outside.join("elsewhere.jsonl")).unwrap(),
            ""
        );
        fs::remove_dir_all(folder).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
