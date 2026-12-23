//! State for one agent execution within a session.
use crate::context::{ExecutionPlan, TokenUsage};

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use kyler_protocol::api::{
    history::ToolPresentation,
    models::ModelInfo,
    permissions::{ApprovalRecord, PermissionSnapshot},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

/// Safe recovery metadata. A boundary prevents carrying discarded reasoning
/// into a later tool continuation within the same execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutputTruncation {
    pub step: u32,
    pub limit: u32,
    pub output_tokens: u32,
    pub has_text: bool,
    pub has_calls: bool,
    pub last_event_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resumed_from: Option<String>,
    pub execution_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected_skills: Vec<kyler_protocol::api::skills::SkillReference>,
    #[serde(default)]
    pub approvals: Vec<ApprovalRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<PermissionSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_snapshot: Option<ModelInfo>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub tool_presentations: HashMap<String, ToolPresentation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub output_truncations: Vec<OutputTruncation>,
    pub current_step: u32,
    pub plan: Option<ExecutionPlan>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deliverables: Vec<crate::artifacts::Deliverable>,
    pub final_result: Option<String>,
    pub usage: TokenUsage,
    #[serde(default)]
    pub subagent_usage: TokenUsage,
    pub status: ExecutionStatus,
    pub error: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

impl ExecutionContext {
    pub fn new() -> Self {
        Self {
            resumed_from: None,
            execution_id: Uuid::new_v4().to_string(),
            selected_skills: Vec::new(),
            approvals: Vec::new(),
            permissions: None,
            model: None,
            model_snapshot: None,
            tool_presentations: HashMap::new(),
            output_truncations: Vec::new(),
            current_step: 0,
            plan: None,
            deliverables: Vec::new(),
            final_result: None,
            usage: TokenUsage::default(),
            subagent_usage: TokenUsage::default(),
            status: ExecutionStatus::Running,
            error: None,
            started_at: chrono::Utc::now().timestamp_millis(),
            finished_at: None,
        }
    }
}

impl Default for ExecutionContext {
    fn default() -> Self {
        Self::new()
    }
}
