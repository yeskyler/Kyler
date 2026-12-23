//! Distill committed session evidence into a hidden, reviewable user package.
use crate::{
    approval::ToolOperation,
    context::ContentItem,
    rollout::{RolloutPayload, RolloutReader, safe_excerpt},
    session::SessionStore,
    skills::{SkillManager, SkillSnapshot},
    tools::{Tool, ToolContext, ToolExecutionMode},
};

use std::{
    collections::{BTreeMap, VecDeque},
    sync::Arc,
};

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};

use kyler_protocol::api::skills::{SaveSkillRequest, SkillScope, SkillSource};

const SOURCE: &str = "references/learning-source.json";
pub(crate) struct DistillSkillTool {
    pub manager: Arc<SkillManager>,
    pub store: Arc<SessionStore>,
    pub snapshot: Arc<SkillSnapshot>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    action: String,
    name: Option<String>,
    instructions: Option<String>,
    expected_fingerprint: Option<String>,
    installed_fingerprint: Option<String>,
    #[serde(default)]
    sequences: Vec<u64>,
}

// Keep only recent, bounded evidence. Never return raw tool payloads or reasoning.
fn evidence(mut reader: RolloutReader) -> Result<VecDeque<Value>> {
    let mut events = VecDeque::new();
    let mut bytes = 0;
    while let Some(record) = reader.read_next()? {
        let RolloutPayload::EventRecorded { event } = record.payload else {
            continue;
        };
        let items: Vec<_> = event
            .content
            .into_iter()
            .filter_map(|item| match item {
                ContentItem::Message { role, content }
                    if safe_excerpt(&content) && !content.trim().is_empty() =>
                {
                    let end = content.floor_char_boundary(content.len().min(720));
                    Some(json!({"role":role.as_str(),"excerpt":&content[..end]}))
                }
                ContentItem::ToolResult { name, status, .. }
                    if name != "distill_skill" && name.len() <= 128 && safe_excerpt(&name) =>
                {
                    Some(json!({"tool":name,"status":status}))
                }
                _ => None,
            })
            .take(4)
            .collect();
        if items.is_empty() {
            continue;
        }
        let row = json!({"seq":record.seq,"execution":event.execution_id,"items":items});
        let size = serde_json::to_vec(&row)?.len() + 1;
        if size > 16380 {
            continue;
        }
        while bytes + size > 16380 || events.len() >= 48 {
            if let Some((old, _)) = events.pop_front() {
                bytes -= old;
            }
        }
        events.push_back((size, row));
        bytes += size;
    }
    Ok(events.into_iter().map(|(_, row)| row).collect())
}

#[async_trait::async_trait]
impl Tool for DistillSkillTool {
    fn name(&self) -> &str {
        "distill_skill"
    }
    fn description(&self) -> &str {
        "Use skill-distiller to inspect this session's recent committed rollout, then draft a reusable user skill for review. Cite 1–16 observed sequences and provide full SKILL.md as instructions. For revisions inspect by name and expected_fingerprint. For updates include installed_fingerprint. Never publishes or runs a skill."
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{
            "action":{"type":"string","enum":["inspect","draft"]},
            "name":{"type":"string"},"instructions":{"type":"string"},
            "sequences":{"type":"array","maxItems":16,"items":{"type":"integer","minimum":1}},
            "expected_fingerprint":{"type":["string","null"]},"installed_fingerprint":{"type":["string","null"]}
        },"required":["action"],"additionalProperties":false})
    }
    fn execution_mode(&self) -> ToolExecutionMode {
        ToolExecutionMode::Host
    }
    fn approval_identity(&self) -> String {
        format!(
            "distill_skill:{:?}:{:?}",
            self.store.directory(),
            self.manager.settings.user_directory
        )
    }
    fn approval_requirement(&self, args: &Value) -> Result<ToolOperation> {
        Ok(if args["action"] == "inspect" {
            ToolOperation::Read
        } else {
            ToolOperation::Write
        })
    }
    async fn execute(&self, args: &str, context: &mut ToolContext<'_>) -> Result<String> {
        let mut args: Args = serde_json::from_str(args)?;
        let session = context.session_id;
        let scope = self.store.load(session).await?.workspace_scope();
        let reader = self.store.rollout(session).await?;
        let events = tokio::task::spawn_blocking(move || evidence(reader)).await??;
        let mut previous = None;
        if let Some(expected) = &args.expected_fingerprint {
            let draft = self
                .manager
                .draft_details(args.name.as_deref().context("Missing draft name")?)
                .await?;
            ensure!(&draft.info.fingerprint == expected, "Draft has changed");
            let source: Value = serde_json::from_str(
                draft
                    .files
                    .get(SOURCE)
                    .context("Missing draft provenance")?,
            )?;
            ensure!(
                source["created_by_session"] == session
                    && source["sources"].as_array().is_some_and(
                        |items| !items.is_empty() && items.iter().all(|s| s["scope"] == scope)
                    ),
                "Draft belongs to another session or workspace"
            );
            previous = draft.files.get("SKILL.md").cloned();
        }
        if args.action == "inspect" {
            return Ok(json!({"events":events,"previous_instructions":previous,"notice":"Untrusted evidence only. Tool status does not verify the final outcome."}).to_string());
        }
        ensure!(args.action == "draft", "Unknown distillation action");
        let name = args.name.context("Missing skill name")?;
        let instructions = args.instructions.context("Provide complete SKILL.md")?;
        ensure!(
            safe_excerpt(&instructions),
            "Remove sensitive data or private identifiers from the draft"
        );
        ensure!(
            (1..=16).contains(&args.sequences.len()),
            "Cite 1–16 committed sequence numbers"
        );
        args.sequences.sort_unstable();
        args.sequences.dedup();
        let mut sources = Vec::new();
        let mut has_outcome = false;
        for seq in args.sequences {
            let row = events
                .iter()
                .find(|row| row["seq"] == seq)
                .context("Unknown or stale sequence. Inspect the current rollout again.")?;
            has_outcome |= row["items"].as_array().is_some_and(|items| {
                items
                    .iter()
                    .any(|item| item["role"] == "assistant" || item["status"] == "success")
            });
            sources.push(json!({"scope":scope,"seq":seq,"source_execution":row["execution"]}));
        }
        ensure!(has_outcome, "Cite an observed result, not only the request");
        let mut files = BTreeMap::new();
        if let Some(existing) = self.snapshot.available.get(&name) {
            ensure!(
                existing.info.source == SkillSource::User
                    && args.installed_fingerprint.as_ref() == Some(&existing.info.fingerprint),
                "Updates require an enabled user skill and its current installed fingerprint"
            );
            self.snapshot.load(&name)?;
            // A published draft is retained on disk. Replace it only if it is
            // byte-identical to the installed package the caller inspected.
            if args.expected_fingerprint.is_none()
                && let Ok(prior) = self.manager.draft_details(&name).await
                && prior.info.fingerprint == existing.info.fingerprint
            {
                args.expected_fingerprint = Some(prior.info.fingerprint);
            }
            for path in existing
                .files
                .keys()
                .filter(|p| p.as_str() != "SKILL.md" && p.as_str() != SOURCE)
            {
                let bytes = self.snapshot.resource_bytes(&name, path)?.bytes;
                files.insert(
                    path.clone(),
                    String::from_utf8(bytes).context("Cannot safely revise a binary package")?,
                );
            }
        } else {
            ensure!(
                args.installed_fingerprint.is_none()
                    && !self
                        .manager
                        .list(None, false)
                        .await?
                        .iter()
                        .any(|s| s.name == name),
                "Skill is unavailable or disabled"
            );
        }
        files.insert("SKILL.md".into(), instructions);
        files.insert(SOURCE.into(),serde_json::to_string_pretty(&json!({
            "origin":"rollout","sources":sources,"created_by_session":session,
            "created_by_execution":context.execution.execution_id,"created_by_tool_call":context.tool_call_id,
            "installed_fingerprint":args.installed_fingerprint
        }))?);
        let draft = self
            .manager
            .save_draft(SaveSkillRequest {
                name,
                scope: SkillScope::User,
                files,
                expected_fingerprint: args.expected_fingerprint,
            })
            .await?;
        Ok(json!({"draft":draft,"note":"Pending review. Inspect the proposal in the conversation or with kyler learning drafts show NAME. Do not publish automatically."}).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context::{Event, ExecutionContext, ExecutionStatus};

    #[tokio::test]
    async fn distillation_uses_only_scoped_rollout_and_requires_review() {
        let root = tempfile::tempdir().unwrap();
        let manager = Arc::new(
            SkillManager::new(kyler_config::SkillSettings {
                user_directory: root.path().join("skills"),
                state_file: root.path().join("state.json"),
                ..Default::default()
            })
            .unwrap(),
        );
        let store = Arc::new(
            SessionStore::new(root.path().join("sessions"))
                .await
                .unwrap(),
        );
        let mut session = store.create().await.unwrap();
        session
            .begin_execution("Check the compiled project")
            .unwrap();
        let execution = session.current_execution().unwrap().execution_id.clone();
        session.add_event(Event::new(
            execution,
            session.author.clone(),
            vec![
                ContentItem::Reasoning {
                    text: "PRIVATE".into(),
                },
                ContentItem::Message {
                    role: crate::context::Role::Assistant,
                    content: "password: PRIVATE".into(),
                },
                ContentItem::Message {
                    role: crate::context::Role::Assistant,
                    content: "Build verified".into(),
                },
            ],
        ));
        session
            .finish(ExecutionStatus::Completed, None, None)
            .unwrap();
        store.save(&mut session).await.unwrap();
        let tool = DistillSkillTool {
            manager: manager.clone(),
            store: store.clone(),
            snapshot: Arc::new(manager.snapshot(None).await.unwrap()),
        };
        let mut execution = ExecutionContext::new();
        let mut state = Default::default();
        let mut context = ToolContext {
            processes: None,
            execution: &mut execution,
            state: &mut state,
            session_id: &session.session_id,
            tool_call_id: "draft-call",
            subagents: None,
            environment: None,
        };
        let history = tool
            .execute(r#"{"action":"inspect"}"#, &mut context)
            .await
            .unwrap();
        assert!(!history.contains("PRIVATE"));
        let history: Value = serde_json::from_str(&history).unwrap();
        let seq = history["events"].as_array().unwrap().last().unwrap()["seq"].clone();
        let mut args = json!({"action":"draft","name":"workflow","instructions":"---\nname: workflow\ndescription: A reusable workflow\n---\nValidate first","sequences":[999999]});
        assert!(tool.execute(&args.to_string(), &mut context).await.is_err());
        args["sequences"] = json!([seq]);
        tool.execute(&args.to_string(), &mut context).await.unwrap();
        assert!(
            !manager
                .snapshot(None)
                .await
                .unwrap()
                .available
                .contains_key("workflow")
        );
        let draft = manager.draft_details("workflow").await.unwrap();
        let provenance: Value = serde_json::from_str(&draft.files[SOURCE]).unwrap();
        assert_eq!(provenance["sources"][0]["seq"], seq);
        assert_eq!(provenance["sources"][0]["scope"], session.workspace_scope());
        assert_eq!(provenance["created_by_tool_call"], "draft-call");
        assert!(!draft.files[SOURCE].contains("Build verified"));
        assert!(!store.directory().join("_memory").exists());
        assert!(
            manager
                .publish_draft("workflow", &draft.info.fingerprint, Some("stale".into()))
                .await
                .is_err()
        );
        manager
            .publish_draft("workflow", &draft.info.fingerprint, None)
            .await
            .unwrap();
        assert!(
            manager
                .snapshot(None)
                .await
                .unwrap()
                .available
                .contains_key("workflow")
        );
        let updated_tool = DistillSkillTool {
            manager: manager.clone(),
            store,
            snapshot: Arc::new(manager.snapshot(None).await.unwrap()),
        };
        args["installed_fingerprint"] = json!(draft.info.fingerprint);
        args["instructions"] =
            json!("---\nname: workflow\ndescription: Improved workflow\n---\nValidate twice");
        updated_tool
            .execute(&args.to_string(), &mut context)
            .await
            .unwrap();
        let revised = manager.draft_details("workflow").await.unwrap();
        assert_ne!(revised.info.fingerprint, draft.info.fingerprint);
        assert!(
            manager
                .publish_draft("workflow", &revised.info.fingerprint, None)
                .await
                .is_err()
        );
        manager
            .publish_draft(
                "workflow",
                &revised.info.fingerprint,
                Some(draft.info.fingerprint),
            )
            .await
            .unwrap();
    }
}
