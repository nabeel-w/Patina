//! Approving a change to the requirements, in the window only (decision 36, for now).
//!
//! Anything with a shell can start `patina serve` or run `patina review`, so neither approves. When the person presses
//! Approve in the window, the shell asks its own core for a plan of what approving would write
//! (`patina-core approval-plan`), which writes nothing, and then writes it here, in the window's own process, after
//! checking that it approves exactly the text that was shown. This stops a Patina command or tool from approving for an
//! agent. It doesn't stop a program of the same user from writing the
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

/// Who the window's approvals are recorded as coming from, as `WINDOW_USER` in packages/core/src/review.ts says.
pub const WINDOW_USER: &str = "the user, in Patina's desktop window";
/// The target of a change made outside Patina, as `CHANGED_OUTSIDE` in packages/core/src/review.ts says.
pub const CHANGED_OUTSIDE: &str = "changed-outside-patina";

/// Whether the record approves exactly what the person was shown, whatever else the plan says, so that a plan can't
/// approve another text than the one on the screen.
fn record_fits(
    history: &str,
    target: &str,
    shown: &str,
    current: &str,
    requirements: Option<&str>,
) -> bool {
    if history.contains('\n') {
        return false;
    }
    let Ok(record) = serde_json::from_str::<serde_json::Value>(history) else {
        return false;
    };
    let text = |key: &str| record.get(key).and_then(|it| it.as_str());
    // A proposal makes a new file, and a change made outside Patina is approved as the file is.
    let after = requirements
        .map(hash_text)
        .unwrap_or_else(|| current.to_string());
    text("decision") == Some("approved")
        && text("decidedBy") == Some(WINDOW_USER)
        && text("proposalId") == Some(target)
        && text("afterHash") == Some(after.as_str())
        && after == shown
        && (requirements.is_none() || text("beforeHash") == Some(current))
}

/// Writes an approval that the core worked out: the new file beside the old one, then the record, then the new file in
/// place, which takes the record back if it fails, then the proposal goes. `target` and `shown` are the change and the
/// hash of the text that the window showed. Returns what was done.
pub fn apply(project: &Path, target: &str, shown: &str, plan: Plan) -> Result<String, String> {
    let (history, current_hash, requirements, proposal) = match plan {
        Plan::Refused { problem } => return Err(format!("Nothing was approved. {problem}")),
        Plan::Ready {
            history,
            current_hash,
            requirements,
            proposal,
        } => (history, current_hash, requirements, proposal),
    };
    let expected = (target != CHANGED_OUTSIDE).then_some(target);
    if proposal.as_deref() != expected
        || requirements.is_some() != proposal.is_some()
        || !record_fits(
            &history,
            target,
            shown,
            &current_hash,
            requirements.as_deref(),
        )
    {
        return Err(
            "Nothing was approved, because the plan from Patina's core isn't for what was shown."
                .into(),
        );
    }
    let proposals: PathBuf = PROPOSALS
        .iter()
        .fold(project.to_path_buf(), |it, name| it.join(name));
    let proposal_path = match &proposal {
        Some(id) if proposal_id_is_valid(id) => Some(proposals.join(format!("{id}.json"))),
        Some(_) => {
            return Err(
                "Nothing was approved, because the proposal's name isn't one that Patina makes."
                    .into(),
            );
        }
        None => None,
    };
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

    // A file or link already at the new file's name is removed, and the new one must be new, so that nothing planted
    // there can send the text elsewhere.
    let temporary = requirements.as_ref().map(|_| {
        project.join(format!(
            "{REQUIREMENTS}.{}.tmp",
            proposal.as_deref().unwrap_or("approval")
        ))
    });
    if let (Some(text), Some(temporary)) = (&requirements, &temporary) {
        let _ = fs::remove_file(temporary);
        let written = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(temporary)
            .and_then(|mut file| {
                file.write_all(text.as_bytes())
                    .and_then(|()| file.sync_all())
            });
        if let Err(error) = written {
            let _ = fs::remove_file(temporary);
            return Err(format!(
                "Nothing was approved, because Patina couldn't write requirements.yaml. {error}"
            ));
        }
    }

    let size = fs::metadata(&record_path).map(|it| it.len()).unwrap_or(0);
    // Without the new requirements, or with half a line, the record would be false or damaged, so it is taken back.
    let take_back = || {
        if let Some(temporary) = &temporary {
            let _ = fs::remove_file(temporary);
        }
        let _ = OpenOptions::new()
            .write(true)
            .open(&record_path)
            .and_then(|it| it.set_len(size));
    };
    let recorded = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&record_path)
        .and_then(|mut file| {
            file.write_all(format!("{history}\n").as_bytes())
                .and_then(|()| file.sync_all())
        });
    if let Err(error) = recorded {
        take_back();
        return Err(format!(
            "Nothing was approved, because Patina couldn't write {HISTORY}. {error}"
        ));
    }

    let Some(temporary) = &temporary else {
        return Ok("Approved. requirements.yaml is now the approved file.".into());
    };
    if let Err(error) = fs::rename(temporary, &approved) {
        take_back();
        return Err(format!(
            "Nothing was approved, because Patina couldn't write requirements.yaml. {error}"
        ));
    }
    if let Some(path) = proposal_path
        && let Err(error) = fs::remove_file(&path)
    {
        return Ok(format!(
            "Approved. requirements.yaml was updated, but Patina couldn't remove the proposal's file, {}. {error} \
             Delete that file yourself, rather than rejecting it.",
            path.display()
        ));
    }
    Ok("Approved. requirements.yaml was updated.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123abcd-0000-4000-8000-0123456789ab";

    /// A folder of its own for each test. The tests run side by side, and macOS keeps time only to the
    /// microsecond, so the time alone could give two of them the same folder.
    fn project() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let folder = std::env::temp_dir().join(format!(
            "patina-approval-{}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(folder.join(".patina").join("proposals")).unwrap();
        folder
    }

    /// A plan as the core makes it, with a record like the store's.
    fn ready(current: &str, requirements: Option<&str>, proposal: Option<&str>) -> Plan {
        let after = requirements
            .map(hash_text)
            .unwrap_or_else(|| hash_text(current));
        let record = serde_json::json!({
            "decision": "approved",
            "proposalId": proposal.unwrap_or(CHANGED_OUTSIDE),
            "proposedBy": "an agent",
            "reason": "",
            "proposedAt": "2026-12-28T00:00:00.000Z",
            "decidedBy": WINDOW_USER,
            "decidedAt": "2026-12-28T00:00:00.000Z",
            "beforeHash": hash_text(current),
            "afterHash": after,
            "changes": [],
        });
        Plan::Ready {
            history: record.to_string(),
            current_hash: hash_text(current),
            requirements: requirements.map(Into::into),
            proposal: proposal.map(Into::into),
        }
    }

    /// The target and the shown hash that the window would pass for a plan.
    fn shown(plan: &Plan) -> (String, String) {
        let Plan::Ready {
            current_hash,
            requirements,
            proposal,
            ..
        } = plan
        else {
            return (CHANGED_OUTSIDE.into(), String::new());
        };
        (
            proposal.clone().unwrap_or_else(|| CHANGED_OUTSIDE.into()),
            requirements
                .as_deref()
                .map(hash_text)
                .unwrap_or_else(|| current_hash.clone()),
        )
    }

    fn apply_shown(folder: &Path, plan: Plan) -> Result<String, String> {
        let (target, hash) = shown(&plan);
        apply(folder, &target, &hash, plan)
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
        let said = apply_shown(&folder, ready("old\n", Some("new\n"), Some(ID))).unwrap();
        assert!(said.contains("updated"));
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "new\n"
        );
        let history = fs::read_to_string(folder.join(HISTORY)).unwrap();
        let record: serde_json::Value = serde_json::from_str(history.trim_end()).unwrap();
        assert_eq!(record["afterHash"], hash_text("new\n"));
        assert_eq!(history.lines().count(), 1);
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
        apply_shown(&folder, ready("edited\n", None, None)).unwrap();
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
        let refused = |plan| apply_shown(&folder, plan).unwrap_err();
        assert!(refused(ready("shown\n", None, None)).contains("changed after it was shown"));
        assert!(
            refused(ready(
                "changed since\n",
                Some("x"),
                Some("../../etc/passwd")
            ))
            .contains("isn't one")
        );
        assert!(
            refused(ready("changed since\n", Some("x"), None)).contains("isn't for what was shown")
        );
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
        assert!(refused(bad).contains("isn't for what was shown"));
        assert!(!folder.join(HISTORY).exists());
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "changed since\n"
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn approves_only_the_text_that_was_shown() {
        let folder = project();
        fs::write(folder.join(REQUIREMENTS), "old\n").unwrap();
        fs::write(
            folder.join(".patina/proposals").join(format!("{ID}.json")),
            "{}",
        )
        .unwrap();
        // A plan for another text than the one on the screen, as code loaded into the core could make (#205).
        let other = ready("old\n", Some("max: 100000\n"), Some(ID));
        let refused = apply(&folder, ID, &hash_text("max: 60\n"), other).unwrap_err();
        assert!(refused.contains("isn't for what was shown"));
        // A record that says something else than the plan, or comes from someone else.
        for (key, value) in [
            ("afterHash", hash_text("max: 100000\n")),
            ("decision", "rejected".into()),
            ("decidedBy", "an agent".into()),
            ("proposalId", "0123abcd-0000-4000-8000-000000000000".into()),
            ("beforeHash", hash_text("")),
        ] {
            let mut plan = ready("old\n", Some("max: 60\n"), Some(ID));
            if let Plan::Ready { history, .. } = &mut plan {
                let mut record: serde_json::Value = serde_json::from_str(history).unwrap();
                record[key] = serde_json::Value::String(value);
                *history = record.to_string();
            }
            assert!(
                apply_shown(&folder, plan)
                    .unwrap_err()
                    .contains("isn't for what was shown"),
                "{key}"
            );
        }
        // Another change than the one shown.
        let elsewhere = ready("old\n", Some("max: 60\n"), Some(ID));
        assert!(apply(&folder, CHANGED_OUTSIDE, &hash_text("max: 60\n"), elsewhere).is_err());
        assert!(!folder.join(HISTORY).exists());
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "old\n"
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_the_new_file_through_a_link_planted_at_its_name() {
        let folder = project();
        let outside = project();
        fs::write(folder.join(REQUIREMENTS), "old\n").unwrap();
        fs::write(
            folder.join(".patina/proposals").join(format!("{ID}.json")),
            "{}",
        )
        .unwrap();
        fs::write(outside.join("victim"), "mine").unwrap();
        std::os::unix::fs::symlink(
            outside.join("victim"),
            folder.join(format!("{REQUIREMENTS}.{ID}.tmp")),
        )
        .unwrap();
        apply_shown(&folder, ready("old\n", Some("new\n"), Some(ID))).unwrap();
        assert_eq!(fs::read_to_string(outside.join("victim")).unwrap(), "mine");
        assert!(
            !fs::symlink_metadata(folder.join(REQUIREMENTS))
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            fs::read_to_string(folder.join(REQUIREMENTS)).unwrap(),
            "new\n"
        );
        fs::remove_dir_all(folder).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_a_link() {
        let folder = project();
        let outside = project();
        fs::write(outside.join("elsewhere.jsonl"), "").unwrap();
        std::os::unix::fs::symlink(outside.join("elsewhere.jsonl"), folder.join(HISTORY)).unwrap();
        assert!(
            apply_shown(&folder, ready("", None, None))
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
