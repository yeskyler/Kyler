//! Durable, provider-independent conversation history for every client.
use super::attachments::AttachmentInfo;
use crate::activity::{ActivityKind, ToolSource};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolPresentation {
    pub step: u32,
    pub activity: ActivityKind,
    pub source: ToolSource,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
}
/// Bounded task status for the parent conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubagentPresentation {
    pub task_id: String,
    pub name: String,
    pub agent: crate::review::AgentKind,
    pub status: String,
    pub target: Option<crate::review::ReviewTarget>,
    pub summary: Option<String>,
    pub error: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HistoryContent {
    Subagent {
        task: SubagentPresentation,
    },
    ContextCompaction {
        compaction: super::compaction::CompactionInfo,
    },
    ReasoningSummary {
        text: String,
    },
    Reasoning {
        text: String,
    },
    Message {
        role: String,
        text: String,
    },
    Attachment {
        attachment: AttachmentInfo,
    },
    /// Legacy inline images have no downloadable attachment identifier.
    Image {
        name: String,
    },
    ToolCall {
        call_id: String,
        name: String,
        arguments: Value,
        summary: Option<String>,
        presentation: Option<ToolPresentation>,
    },
    ToolResult {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        patch: Option<super::tools::PatchResult>,
        call_id: String,
        name: String,
        status: String,
        output: String,
        output_bytes: usize,
        truncated: bool,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEvent {
    pub id: String,
    pub execution_id: String,
    pub timestamp_ms: i64,
    pub content: Vec<HistoryContent>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryExecution {
    pub execution_id: String,
    pub status: String,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryPage {
    pub events: Vec<HistoryEvent>,
    pub executions: Vec<HistoryExecution>,
    pub next_cursor: Option<usize>,
}

pub fn is_subagent_control_tool(name: &str) -> bool {
    matches!(
        name,
        "delegate_task" | "wait_tasks" | "cancel_task" | "get_task"
    )
}
