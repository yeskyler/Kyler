//! Model/tool iteration and step budget enforcement.
use super::{
    Agent,
    events::{AgentStreamEvent, StreamControl},
    model_stream::ModelStep,
};
use crate::{
    context::{ContentItem, Role},
    models::error::ModelError,
    session::Session,
    subagent::SubagentScope,
    tools::{ToolExecutionMode, apply_patch::PatchGenerationLimit, is_subagent_management},
};

use std::time::Duration;

use anyhow::{Context, Result};
use async_openai::types::chat::{
    ChatCompletionRequestSystemMessageArgs, CreateChatCompletionRequestArgs,
    CreateChatCompletionResponse, FinishReason,
};
use backon::{ExponentialBuilder, Retryable};

use kyler_protocol::api::event::ExecutionProgress;

impl Agent {
    fn chat_error(&self, error: anyhow::Error) -> ModelError {
        let network = error.chain().any(|source| matches!(source.downcast_ref::<async_openai::error::OpenAIError>(),Some(async_openai::error::OpenAIError::Reqwest(e)) if e.is_connect()));
        let failure = ModelError::wrap(error);
        if let Some(snapshot) = &self.model_snapshot
            && let Some(status) = failure
                .chat_failure()
                .or(network.then_some("network_error"))
        {
            snapshot.record_chat(status);
        }
        failure
    }

    pub(super) async fn run_loop(
        &self,
        session: &mut Session,
        scope: Option<&SubagentScope>,
        stream: Option<&StreamControl>,
        compact: bool,
    ) -> Result<String> {
        #[cfg(not(test))]
        let client = kyler_provider::transport::client(&self.base_url, &self.api_key);
        #[cfg(test)]
        let client = super::tests::local_fixture_client(
            async_openai::config::OpenAIConfig::new()
                .with_api_base(&self.base_url)
                .with_api_key(&self.api_key),
            &self.base_url,
        )?;
        let adapter = self
            .model_snapshot
            .as_ref()
            .map(|s| s.adapter)
            .unwrap_or_else(|| {
                kyler_provider::Adapter::resolve(kyler_provider::AdapterKind::Auto, &self.base_url)
            });
        let protocol = adapter.protocol(
            &self.model,
            self.model_snapshot
                .as_ref()
                .map(|s| s.info.protocol)
                .unwrap_or_default(),
        );
        let client = kyler_provider::transport::ModelSession::new(client, protocol);
        if compact {
            let question = session.memory.current_question_index;
            let has_history = session
                .visible_event_indices()
                .into_iter()
                .any(|index| index != question);
            let text = if has_history {
                self.prepare_messages(session, &[], &client, stream, true)
                    .await?;
                "Conversation history compacted."
            } else {
                "No conversation history to compact."
            }
            .to_owned();
            self.record(
                session,
                vec![ContentItem::Message {
                    role: Role::Assistant,
                    content: text.clone(),
                }],
            )?;
            if let Some(stream) = stream {
                stream
                    .emit(AgentStreamEvent::TextDelta {
                        step: 0,
                        text: text.clone(),
                    })
                    .await?;
            }
            return Ok(text);
        }
        let mut retrieval = super::mcp_tools::McpRetrieval::default();
        let mut explicit_loaded = false;
        let mut patch_retries = 0;
        let mut recovery_instruction: Option<String> = None;
        let mut length_retries = 0;
        let mut prefix = String::new();
        loop {
            if let Some(stream) = stream {
                stream
                    .emit(AgentStreamEvent::ExecutionProgress {
                        progress: ExecutionProgress::PrepareTools,
                    })
                    .await?;
            }
            let preparing = crate::diagnostics::enabled().then(std::time::Instant::now);
            if !explicit_loaded && self.mcp_tools_allowed() {
                let ids = crate::mcp::references(&super::mcp_tools::task_input(session));
                if !ids.is_empty() {
                    if let Some(manager) = &self.mcp {
                        manager
                            .wait_for_servers(
                                self.mcp_scope.as_deref().unwrap_or(&session.session_id),
                                self.environment.clone(),
                                &ids,
                                Duration::from_millis(manager.search_settings().explicit_wait_ms),
                            )
                            .await?;
                    }
                }
            }
            // Capture before discovery so a concurrent directory change is observed next step.
            let mcp_revision = if let Some(manager) = &self.mcp {
                manager
                    .scope_revision(self.mcp_scope.as_deref().unwrap_or(&session.session_id))
                    .await
            } else {
                String::new()
            };
            let mut step_agent = self.tool_snapshot(&session.session_id, stream).await?;
            if !explicit_loaded {
                step_agent
                    .load_requested_skills(session, scope, stream)
                    .await?;
                explicit_loaded = true;
            }
            step_agent
                .select_mcp_tools(session, &mut retrieval, &mcp_revision)
                .await?;
            let mut ordered_tools = step_agent.toolbox.values().collect::<Vec<_>>();
            ordered_tools.sort_by(|a, b| a.name().cmp(b.name()));
            let mut tools = ordered_tools
                .into_iter()
                .filter(|tool| scope.is_some() || !is_subagent_management(tool.as_ref()))
                .filter(|tool| {
                    step_agent.environment.is_none()
                        || tool.execution_mode() != ToolExecutionMode::Unspecified
                })
                .filter(|tool| {
                    step_agent.environment.as_ref().is_none_or(|environment| {
                        !matches!(
                            tool.name(),
                            "shell" | "exec_command" | "run_command" | "write_process"
                        ) || environment.policy().process.allow_commands
                    })
                })
                .map(|tool| {
                    let mut definition = tool.definition()?;
                    crate::approval::policy::advertise(&mut definition.parameters)?;
                    crate::models::project_tool(definition)
                })
                .collect::<Result<Vec<_>>>()?;
            if self
                .model_info()
                .is_some_and(|model| model.capabilities.tools == Some(false))
            {
                tools.clear();
            }
            if self.observer.is_some() {
                use sha2::{Digest, Sha256};
                // Sort before hashing: toolbox HashMap iteration order is not stable.
                let mut definitions = tools
                    .iter()
                    .map(serde_json::to_value)
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                definitions.sort_by_key(|value| {
                    value["function"]["name"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned()
                });
                let names = definitions
                    .iter()
                    .filter_map(|value| value["function"]["name"].as_str().map(str::to_owned))
                    .collect();
                let fingerprint =
                    format!("{:x}", Sha256::digest(serde_json::to_vec(&definitions)?));
                self.observe(super::observation::RuntimeObservation::ToolSnapshot {
                    fingerprint,
                    names,
                });
            }
            let execution = session.current_execution_mut()?;
            anyhow::ensure!(
                execution.current_step < self.max_steps,
                "Agent exceeded the maximum of {} steps without a final answer",
                self.max_steps
            );
            execution.current_step += 1;
            tracing::debug!(step = execution.current_step, "agent step started");
            if let Some(stream) = stream {
                stream
                    .emit(AgentStreamEvent::StepStarted {
                        step: execution.current_step,
                    })
                    .await?;
            }
            if let Some(stream) = stream {
                stream
                    .emit(AgentStreamEvent::ExecutionProgress {
                        progress: ExecutionProgress::PrepareContext {
                            tools: tools.len(),
                            skills: step_agent
                                .skill_snapshot
                                .as_ref()
                                .map(|snapshot| snapshot.available.len()),
                        },
                    })
                    .await?;
            }
            let mut messages = step_agent
                .prepare_messages(session, &tools, &client, stream, false)
                .await?;
            if let Some(started) = preparing {
                tracing::info!(target: "kyler_latency", session_id=%session.session_id,
                    execution_id=%session.current_execution()?.execution_id,
                    step=session.current_execution()?.current_step, elapsed_ms=started.elapsed().as_secs_f64()*1000.0, "step preparation latency");
            }
            if let Some(instruction) = recovery_instruction.take() {
                messages.push(
                    ChatCompletionRequestSystemMessageArgs::default()
                        .content(instruction)
                        .build()?
                        .into(),
                );
            }
            let mut builder = CreateChatCompletionRequestArgs::default();
            builder.model(&self.model).messages(messages);
            if !tools.is_empty() {
                builder.tools(tools.clone());
            }
            let mut request = builder.build()?;
            if !tools.is_empty() {
                request.parallel_tool_calls = self.parallel_tool_calls;
            }
            crate::models::set_output_limit(
                &mut request,
                self.output_token_parameter(),
                self.context_policy.output_tokens,
            );
            let step = if let Some(stream) = stream {
                stream
                    .emit(AgentStreamEvent::ExecutionProgress {
                        progress: ExecutionProgress::RequestModel,
                    })
                    .await?;
                match self
                    .streaming_response(&client, request, session, stream)
                    .await
                {
                    Ok(response) => response,
                    Err(error)
                        if error.downcast_ref::<PatchGenerationLimit>().is_some()
                            && patch_retries < 2 =>
                    {
                        patch_retries += 1;
                        tracing::warn!(
                            retry = patch_retries,
                            "apply_patch generation budget exceeded; requesting a smaller complete call"
                        );
                        // No calls from the rejected batch have executed. Never replay side effects.
                        recovery_instruction = Some(format!(
                            "Host feedback: the previous model response was interrupted before any tool in that response executed. {} Return a smaller complete tool call for a coherent subset, substantially reducing the rejected scope; reduce it further if interrupted again. Do not regenerate or resend the rejected full-file patch. If the target file exists, read its relevant section and use Update File; otherwise create a complete smaller functional part and add the remaining parts in later patches. Do not minify code, bypass the budget with shell/exec_command, or repeat already completed work. After all parts are implemented, validate the full result and register the final artifacts.",
                            error
                        ));
                        continue;
                    }
                    Err(error) => {
                        return Err(self
                            .chat_error(error)
                            .with_model(&self.model, protocol)
                            .into());
                    }
                }
            } else {
                let request = self.provider_request(request, session)?;
                let request_started = std::time::Instant::now();
                let response = tokio::time::timeout(
                    Duration::from_secs(60),
                    (|| async {
                        self.observe(super::observation::RuntimeObservation::ModelRequestStarted);
                        kyler_provider::transport::complete(&client, request.clone()).await
                    })
                    .retry(ExponentialBuilder::default().with_max_times(3))
                    .when(kyler_provider::error::retryable),
                )
                .await
                .map_err(|error| {
                    self.chat_error(error.into())
                        .with_model(&self.model, protocol)
                })?
                .map_err(|error| {
                    self.chat_error(error.into())
                        .with_model(&self.model, protocol)
                })?;
                let request_elapsed = request_started.elapsed();
                self.observe(super::observation::RuntimeObservation::FirstModelEvent);
                if let Some(text) = response["choices"][0]["message"]["reasoning_content"]
                    .as_str()
                    .or(response["choices"][0]["message"]["reasoning"].as_str())
                    .filter(|text| !text.is_empty())
                {
                    let item = if protocol == kyler_provider::WireProtocol::Responses {
                        ContentItem::ReasoningSummary { text: text.into() }
                    } else {
                        ContentItem::Reasoning { text: text.into() }
                    };
                    self.record(session, vec![item])?;
                }
                let response: CreateChatCompletionResponse = serde_json::from_value(response)
                    .map_err(|error| {
                        ModelError::wrap(error.into()).with_model(&self.model, protocol)
                    })?;
                let output_tokens = response
                    .usage
                    .as_ref()
                    .map_or(0, |usage| usage.completion_tokens);
                if let Some(u) = response.usage {
                    session.memory.observe_prompt_tokens(u.prompt_tokens);
                    session.add_usage(u.prompt_tokens, u.completion_tokens, u.total_tokens);
                }
                let choice = response
                    .choices
                    .into_iter()
                    .next()
                    .context("No choices in response")?;
                let message = choice.message;
                session
                    .memory
                    .record_model_response(&self.model, output_tokens, request_elapsed);
                if matches!(choice.finish_reason, Some(FinishReason::Length)) {
                    ModelStep::Truncated {
                        output_tokens,
                        text: message.content.unwrap_or_default(),
                        has_calls: message.tool_calls.is_some_and(|calls| !calls.is_empty()),
                    }
                } else {
                    ModelStep::Complete(message.content, message.tool_calls)
                }
            };
            if let Some(snapshot) = &self.model_snapshot {
                snapshot.record_chat("connected");
            }
            let (content, tool_calls) = match step {
                ModelStep::Complete(content, calls) => (content, calls),
                ModelStep::Truncated {
                    text,
                    has_calls,
                    output_tokens,
                } => {
                    let step = session.current_execution()?.current_step;
                    let limit = self.context_policy.output_tokens;
                    tracing::warn!(
                        step,
                        limit,
                        length_retries,
                        has_calls,
                        has_text = !text.is_empty(),
                        "model reached output limit"
                    );
                    // Streamed text is already recorded. Never parse or dispatch a partial call.
                    if stream.is_none() && !text.is_empty() {
                        self.record(
                            session,
                            vec![ContentItem::Message {
                                role: Role::Assistant,
                                content: text.clone(),
                            }],
                        )?;
                    }
                    let last_event_id = session.events.last().map(|event| event.id.clone());
                    session.current_execution_mut()?.output_truncations.push(
                        crate::context::execution::OutputTruncation {
                            step,
                            limit,
                            output_tokens,
                            has_text: !text.is_empty(),
                            has_calls,
                            last_event_id,
                        },
                    );
                    if length_retries >= 2 || step >= self.max_steps {
                        return Err(ModelError::output_limit(limit)
                            .with_model(&self.model, protocol)
                            .into());
                    }
                    length_retries += 1;
                    let action = if has_calls {
                        prefix.clear();
                        "The incomplete tool batch was discarded. Send one smaller, complete call with valid arguments."
                    } else if !text.is_empty() {
                        prefix.push_str(&text);
                        "Continue the partial answer exactly where it stopped. Do not repeat its text."
                    } else {
                        "No answer or tool call was produced. Minimize deliberation and immediately take one small concrete step or give a concise answer."
                    };
                    recovery_instruction = Some(format!(
                        "Host feedback: output limit ({limit} tokens) reached. Recovery attempt {length_retries} of 2. {action} No tool from the truncated response ran. Preserve completed work and do not replay earlier side effects."
                    ));
                    self.checkpoint(session).await?;
                    continue;
                }
            };
            if let Some(calls) = tool_calls.filter(|calls| !calls.is_empty()) {
                prefix.clear();
                if stream.is_none() {
                    if let Some(content) = content.filter(|text| !text.is_empty()) {
                        self.record(
                            session,
                            vec![ContentItem::Message {
                                role: Role::Assistant,
                                content,
                            }],
                        )?;
                    }
                }
                step_agent.record_tool_calls(session, &calls)?;
                // Persist intent before side effects; interrupted calls are never auto-replayed.
                self.checkpoint(session).await?;
                step_agent
                    .execute_tool_calls(session, &calls, scope, stream)
                    .await?;
                retrieval.note_calls(&calls);
            } else {
                let output = content.context("No content in final response")?;
                if stream.is_none() {
                    self.record(
                        session,
                        vec![ContentItem::Message {
                            role: Role::Assistant,
                            content: output.clone(),
                        }],
                    )?;
                }
                prefix.push_str(&output);
                return Ok(prefix);
            }
        }
    }
}
