//! Explicit facts and reviewable experience; candidates never enter automatic context.
use crate::{
    approval::ToolOperation,
    memory::{MemoryMetadata, MemoryStatus, MemoryStore},
    tools::{Tool, ToolContext, ToolExecutionMode},
};

use std::sync::Arc;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
pub struct MemoryTool {
    pub store: Arc<MemoryStore>,
    pub scope: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    action: String,
    #[serde(default)]
    query: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    tags: Vec<String>,
    expected_revision: Option<u64>,
    metadata: Option<MemoryMetadata>,
    status: Option<MemoryStatus>,
    #[serde(default)]
    offset: usize,
    #[serde(default = "page_limit")]
    limit: usize,
}
fn page_limit() -> usize {
    8
}
#[async_trait::async_trait]
impl Tool for MemoryTool {
    fn name(&self) -> &str {
        "memory"
    }
    fn description(&self) -> &str {
        "Search active project facts; save only when the user explicitly asks to remember a confirmed fact or preference, or clearly sets a preference for future tasks. Use propose for inferred lessons/preferences, with applicability conditions and evidence. Candidates are excluded from automatic context until the user reviews their exact revision in Memory or with the local learning CLI. List inspects scoped entries; delete requires expected_revision. Never persist credentials, sensitive data, temporary progress or claims of verification without evidence."
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{
            "action":{"type":"string","enum":["search","save","propose","list","delete"]},
            "query":{"type":"string"},"key":{"type":"string"},"content":{"type":"string"},
            "tags":{"type":"array","items":{"type":"string"}},"expected_revision":{"type":"integer","minimum":0},
            "metadata":{"type":"object","properties":{"kind":{"type":"string","enum":["fact","preference","lesson"]},"conditions":{"type":"string"},"evidence":{"type":"array","items":{"type":"string"}},"expires_at":{"type":["integer","null"]},"sensitive":{"type":"boolean"}},"additionalProperties":false},
            "status":{"type":"string","enum":["candidate","active","rejected","invalid"]},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":16}
        },"required":["action"],"additionalProperties":false})
    }
    fn approval_identity(&self) -> String {
        format!("memory:{}:{:?}", self.scope, self.store.directory())
    }
    fn execution_mode(&self) -> ToolExecutionMode {
        ToolExecutionMode::Host
    }
    fn approval_requirement(&self, args: &Value) -> Result<ToolOperation> {
        Ok(
            if matches!(args["action"].as_str(), Some("search" | "list")) {
                ToolOperation::Read
            } else {
                ToolOperation::Write
            },
        )
    }
    async fn execute(&self, args: &str, context: &mut ToolContext<'_>) -> Result<String> {
        let args: Args = serde_json::from_str(args)?;
        let store = self.store.clone();
        let scope = self.scope.clone();
        let session = context.session_id.to_owned();
        let execution = context.execution.execution_id.clone();
        let call = context.tool_call_id.to_owned();
        tokio::task::spawn_blocking(move || {
            local_action(&store, &scope, &session, &execution, &call, args)
                .map(|value| value.to_string())
        })
        .await?
    }
}

fn local_action(
    store: &MemoryStore,
    scope: &str,
    session: &str,
    execution: &str,
    call: &str,
    args: Args,
) -> Result<Value> {
    match args.action.as_str() {
        "search" => Ok(serde_json::to_value(store.search(scope, &args.query)?)?),
        "save" => {
            ensure!(
                args.metadata.is_none(),
                "Use propose to attach evidence and applicability metadata before review"
            );
            Ok(serde_json::to_value(store.put(
                scope,
                &args.key,
                &args.content,
                args.tags,
                args.expected_revision,
                session,
            )?)?)
        }
        "propose" => {
            ensure!(
                !args
                    .metadata
                    .as_ref()
                    .is_some_and(|m| m.kind == crate::memory::MemoryKind::Procedure),
                "Use skill-distiller for reusable procedures"
            );
            Ok(
                json!({"store":store.directory(),"scope":scope,"entry":store.propose(scope,&args.key,&args.content,args.tags,args.metadata.unwrap_or_default(),args.expected_revision,session,execution,call)?}),
            )
        }
        "list" => {
            ensure!(
                (1..=16).contains(&args.limit),
                "Memory list limit must be in 1..=16"
            );
            let entries = store
                .list(scope)?
                .into_iter()
                .filter(|entry| args.status.is_none_or(|status| entry.status == status))
                .collect::<Vec<_>>();
            ensure!(
                args.offset <= entries.len(),
                "Memory offset exceeds result length"
            );
            let mut page = Vec::new();
            let mut bytes = 0;
            for entry in entries.iter().skip(args.offset).take(args.limit) {
                let size = serde_json::to_vec(entry)?.len();
                if bytes + size > 16384 {
                    break;
                }
                bytes += size;
                page.push(entry);
            }
            let next = args.offset + page.len();
            ensure!(
                next > args.offset || args.offset == entries.len(),
                "One memory exceeds the model page budget; inspect it with the local learning CLI"
            );
            Ok(
                json!({"store":store.directory(),"scope":scope,"entries":page,"total":entries.len(),"next_offset":(next<entries.len()).then_some(next)}),
            )
        }
        "delete" => Ok(
            json!({"deleted":store.delete_checked(scope,&args.key,args.expected_revision.context("delete requires expected_revision")?)?}),
        ),
        _ => anyhow::bail!("Invalid memory action"),
    }
}
