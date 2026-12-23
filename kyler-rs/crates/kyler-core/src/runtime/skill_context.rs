use super::{Agent, stream::StreamControl};
use crate::{
    context::ContentItem, mcp, session::Session, skills::references, subagent::SubagentScope,
    tools::ToolSource,
};

use async_openai::types::chat::{
    ChatCompletionMessageToolCall, ChatCompletionMessageToolCalls, FunctionCall,
};

impl Agent {
    pub(super) async fn load_requested_skills(
        &self,
        session: &mut Session,
        scope: Option<&SubagentScope>,
        stream: Option<&StreamControl>,
    ) -> anyhow::Result<()> {
        let input = session
            .events
            .get(session.memory.current_question_index)
            .and_then(|event| {
                event.content.iter().find_map(|item| match item {
                    ContentItem::Message { content, .. } => Some(content.as_str()),
                    _ => None,
                })
            })
            .unwrap_or_default();
        for id in mcp::references(input) {
            let available = self.toolbox.values().any(|tool| {
                matches!(tool.source(), ToolSource::Mcp { server_id, .. } if server_id == id)
            });
            anyhow::ensure!(
                available,
                "Requested connector {id} has no tools available under this session policy yet. Check its connection status and permissions, then retry after discovery completes."
            );
        }
        let mut names = references(input);
        let mut selected = session.current_execution()?.selected_skills.clone();
        if names.is_empty() && selected.is_empty() {
            let Some(snapshot) = &self.skill_snapshot else {
                return Ok(());
            };
            names = automatic_skills(
                input,
                snapshot
                    .available
                    .values()
                    .map(|pkg| (pkg.info.name.as_str(), pkg.activation_keywords.as_slice())),
            );
            if names.is_empty() {
                return Ok(());
            }
        }
        let snapshot = self
            .skill_snapshot
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Skills are disabled or unavailable."))?;
        for name in names {
            let package = snapshot.available.get(&name).ok_or_else(|| {
                anyhow::anyhow!("Requested skill {name} is not enabled or is shadowed.")
            })?;
            if !selected
                .iter()
                .any(|reference| reference.id == package.info.id)
            {
                selected.push(kyler_protocol::api::skills::SkillReference {
                    id: package.info.id.clone(),
                    fingerprint: package.info.fingerprint.clone(),
                });
            }
        }
        crate::skills::validate_references(&selected)?;
        let mut calls = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for reference in &selected {
            if !seen.insert(reference.id.clone()) {
                continue;
            }
            let snapshot = snapshot.clone();
            let reference = reference.clone();
            let details =
                tokio::task::spawn_blocking(move || snapshot.load_reference(&reference)).await??;
            calls.push(ChatCompletionMessageToolCalls::Function(ChatCompletionMessageToolCall {
                id:format!("skill-{}",uuid::Uuid::new_v4()),
                function:FunctionCall {name:"load_skill".into(),arguments:serde_json::json!({"name":details.info.name,"expected_fingerprint":details.info.fingerprint}).to_string()},
            }));
        }
        session.current_execution_mut()?.selected_skills = selected;
        self.record_tool_calls(session, &calls)?;
        self.checkpoint(session).await?;
        self.execute_tool_calls(session, &calls, scope, stream)
            .await
    }
}

impl Agent {
    pub(super) fn preferred_skill_names(&self, session: &Session) -> Vec<String> {
        let mut names = references(&super::mcp_tools::task_input(session));
        if let (Some(snapshot), Ok(execution)) = (&self.skill_snapshot, session.current_execution())
        {
            for reference in &execution.selected_skills {
                if let Ok(info) = snapshot.resolve(reference) {
                    if !names.contains(&info.name) {
                        names.push(info.name.clone());
                    }
                }
            }
        }
        names
    }
}

// Keep ambiguous requests for semantic selection by the model. Only current
// user text can trigger a preload, never a tool result or attachment body.
fn automatic_skills<'a>(
    input: &str,
    packages: impl Iterator<Item = (&'a str, &'a [String])>,
) -> Vec<String> {
    if input.len() > 1024 || input.contains(['?', '？', '`']) {
        return vec![];
    }
    let text = input.to_lowercase();
    let contains = |term: &str| {
        text.match_indices(term).any(|(start, _)| {
            let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
            (!term.starts_with(word) || !text[..start].ends_with(word))
                && (!term.ends_with(word) || !text[start + term.len()..].starts_with(word))
        })
    };
    let exclusions = "不要 不用 无需 别 禁止 不需要 不生成 不使用 不做 不想 不要用 什么是 是什么 如何 怎么 解释 介绍一下 举例 只看 先看看 \
        no not without don't avoid explain what how instead";
    let actions = "搜 查找 查一下 查询 网上查 查下 检索 search find lookup 做 制作 创建 生成 导出 整理 编写 写一 绘制 画 设计 修改 编辑 分析 调研 研究 合并 拆分 翻译 转换 提取 总结 \
        create make generate build design draw export edit write convert translate analyze analyse summarize merge split prepare";
    if exclusions.split_whitespace().any(contains) || !actions.split_whitespace().any(contains) {
        return vec![];
    }
    let mut matches = packages
        .filter(|(_, terms)| terms.iter().any(|term| contains(term)))
        .map(|(name, _)| name.to_owned())
        .take(4)
        .collect::<Vec<_>>();
    if matches.len() > 3 {
        matches.clear();
    }
    matches
}
