//! Safe model diagnostics. Provider bodies are discarded after classification.
use std::fmt::{Display, Formatter};

use async_openai::error::OpenAIError;
use tokio::time::error::Elapsed;

use kyler_protocol::api::{ApiErrorBody, ModelFailureDetails, models::WireProtocol};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Provider(kyler_provider::error::FailureKind),
    PatchGenerationLimit,
    OutputLimit(u32),
    InvalidToolHistory,
}

#[derive(Debug)]
pub struct ModelError {
    kind: Kind,
    details: ModelFailureDetails,
}
impl ModelError {
    pub(crate) fn output_limit(limit: u32) -> Self {
        Self {
            kind: Kind::OutputLimit(limit),
            details: ModelFailureDetails {
                suggestion: Some(
                    "Resume with a smaller step or review the configured output limit.".into(),
                ),
                ..Default::default()
            },
        }
    }
    pub fn wrap(source: anyhow::Error) -> Self {
        if let Some(existing) = source
            .chain()
            .find_map(|error| error.downcast_ref::<Self>())
        {
            return Self {
                kind: existing.kind,
                details: existing.details.clone(),
            };
        }
        let kind = source
            .chain()
            .find_map(|error| {
                if error.is::<crate::tools::apply_patch::PatchGenerationLimit>() {
                    return Some(Kind::PatchGenerationLimit);
                }
                if matches!(error.downcast_ref::<OpenAIError>(), Some(OpenAIError::InvalidArgument(reason)) if reason == kyler_provider::error::INVALID_TOOL_HISTORY) {
                    return Some(Kind::InvalidToolHistory);
                }
                if error.is::<Elapsed>() {
                    return Some(Kind::Provider(kyler_provider::error::FailureKind::Timeout));
                }
                error
                    .downcast_ref::<OpenAIError>()
                    .map(kyler_provider::error::classify_error)
                    .map(Kind::Provider)
            })
            .unwrap_or(Kind::Provider(
                kyler_provider::error::FailureKind::InvalidResponse,
            ));
        let mut details = ModelFailureDetails::default();
        // Codes and parameters are also provider-controlled strings. Publish only
        // known codes and request-field roots, never arbitrary identifier-shaped data.
        fn code(value: Option<&str>) -> Option<String> {
            value
                .filter(|code| {
                    matches!(
                        *code,
                        "invalid_request_error"
                            | "unsupported_parameter"
                            | "unsupported_value"
                            | "invalid_parameter"
                            | "model_not_found"
                            | "invalid_api_key"
                            | "authentication_error"
                            | "permission_denied"
                            | "rate_limit_exceeded"
                            | "rate_limit_error"
                            | "insufficient_quota"
                            | "credit_balance_exhausted"
                            | "organization_spend_limit_exceeded"
                            | "context_length_exceeded"
                            | "server_error"
                            | "service_unavailable"
                            | "invalid_prompt"
                            | "content_policy_violation"
                            | "invalid_value"
                            | "invalid_model"
                            | "request_timeout"
                    )
                })
                .map(str::to_owned)
        }
        fn inferred_field(message: &str) -> Option<String> {
            [
                "reasoning_content",
                "tool_call_id",
                "tool_calls",
                "reasoning_effort",
                "max_tokens",
            ]
            .into_iter()
            .find(|field| message.contains(field))
            .map(str::to_owned)
        }
        fn parameter(value: Option<&str>) -> Option<String> {
            let root = value?.split(['.', '[']).next()?;
            matches!(
                root,
                "model"
                    | "messages"
                    | "reasoning_content"
                    | "tool_calls"
                    | "tool_call_id"
                    | "tools"
                    | "tool_choice"
                    | "parallel_tool_calls"
                    | "functions"
                    | "function_call"
                    | "temperature"
                    | "top_p"
                    | "max_tokens"
                    | "max_completion_tokens"
                    | "max_output_tokens"
                    | "reasoning"
                    | "reasoning_effort"
                    | "enable_thinking"
                    | "stream"
                    | "stream_options"
                    | "response_format"
                    | "input"
                    | "instructions"
                    | "include"
                    | "store"
                    | "text"
                    | "metadata"
                    | "stop"
                    | "seed"
                    | "n"
                    | "presence_penalty"
                    | "frequency_penalty"
            )
            .then(|| root.to_owned())
        }
        let sdk = source.chain().find_map(|e| e.downcast_ref::<OpenAIError>());
        match sdk {
            Some(OpenAIError::Reqwest(error)) => {
                details.http_status = error.status().map(|s| s.as_u16());
                let hint = if error.is_connect() {
                    "Connection failed. Check the provider endpoint and network."
                } else {
                    "HTTP transport failed. Check endpoint availability and protocol settings."
                };
                details.suggestion = Some(hint.into());
            }
            Some(OpenAIError::ApiError(response)) => {
                let error = &response.api_error;
                details.http_status = Some(response.status_code.as_u16());
                details.provider_code =
                    code(error.code.as_deref()).or_else(|| code(error.r#type.as_deref()));
                details.parameter =
                    parameter(error.param.as_deref()).or_else(|| inferred_field(&error.message));
            }
            Some(OpenAIError::StreamError(_))
                if matches!(
                    kind,
                    Kind::Provider(kyler_provider::error::FailureKind::InvalidResponse)
                ) =>
            {
                details.suggestion = Some("The event stream failed. Check the provider's streaming protocol and tool history.".into());
            }
            _ => {}
        }
        let body = sdk.and_then(|e| match e {
            OpenAIError::JSONDeserialize(_, body) => Some(body.as_str()),
            OpenAIError::StreamError(error) => match error.as_ref() {
                async_openai::error::StreamError::EventStream(body) => Some(body.as_str()),
                _ => None,
            },
            _ => None,
        });
        if let Some(body) = body {
            if body.len() <= 65536 {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
                    let error = value
                        .get("error")
                        .filter(|v| v.is_object())
                        .unwrap_or(&value);
                    details.provider_code =
                        code(error["code"].as_str()).or_else(|| code(error["type"].as_str()));
                    details.http_status = error["status"]
                        .as_u64()
                        .or_else(|| value["status_code"].as_u64())
                        .filter(|s| (400..=599).contains(s))
                        .map(|s| s as u16);
                    details.parameter = parameter(error["param"].as_str())
                        .or_else(|| inferred_field(error["message"].as_str().unwrap_or_default()));
                }
            }
        }
        details.retryable = matches!(
            kind,
            Kind::Provider(
                kyler_provider::error::FailureKind::Timeout
                    | kyler_provider::error::FailureKind::RateLimit
                    | kyler_provider::error::FailureKind::Unavailable
            )
        );
        Self { kind, details }
    }
    pub(crate) fn chat_failure(&self) -> Option<&'static str> {
        use kyler_provider::error::FailureKind;
        match (self.details.http_status, self.kind) {
            (Some(403), _) => Some("permission_denied"),
            (Some(401), _) | (_, Kind::Provider(FailureKind::Authentication)) => {
                Some("authentication_failed")
            }
            (_, Kind::Provider(FailureKind::Timeout)) => Some("timeout"),
            (Some(500..=599), _) => Some("unavailable"),
            _ => None,
        }
    }
    pub fn with_model(mut self, model: &str, protocol: WireProtocol) -> Self {
        self.details.model = Some(model.into());
        self.details.protocol = Some(protocol);
        self
    }
    pub fn public_error(&self) -> ApiErrorBody {
        let (code, message) = match self.kind {
            Kind::Provider(kyler_provider::error::FailureKind::ProtocolIncompatible) => (
                "model_protocol_incompatible",
                "The Chat Completions endpoint cannot combine tools and reasoning for this model. Use Responses or set reasoning to Off.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::UnsupportedParameter) => (
                "model_parameter_unsupported",
                "The provider rejected a request parameter. Check the parameter and protocol in the error details.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::ModelNotFound) => (
                "model_not_found",
                "The model is unavailable for this provider or account. Select an available model or check model access.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::ImageUnsupported) => (
                "model_image_unsupported",
                "The selected model does not support image input. Use /model to select a vision-capable model, then resend.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::Authentication) => (
                "model_authentication_failed",
                "The model provider rejected authentication. Check the provider API key and access permissions.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::InsufficientQuota) => (
                "model_insufficient_quota",
                "The provider reports insufficient API quota. Check the API balance, billing status and spending limits, or select another model with /model.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::CreditBalanceExhausted) => (
                "model_credit_balance_exhausted",
                "The API credit balance is exhausted. Check the billing account for this API key or select another model with /model.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::OrganizationSpendLimit) => (
                "model_organization_spend_limit_exceeded",
                "The API organization has reached its spending limit. Check the organization's usage limits or select another model with /model.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::RateLimit) => (
                "model_rate_limited",
                "The model provider rate limit was reached. Wait briefly, then resend.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::ContextLimit) => (
                "model_context_exceeded",
                "The request exceeds the model's context limit. Use a model with a larger context window or start a new session.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::Timeout) => (
                "model_timeout",
                "The model request timed out. Check the connection and retry.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::Unavailable) => (
                "model_unavailable",
                "The model provider is temporarily unavailable. Retry later or select another model with /model.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::InvalidResponse) => (
                "model_invalid_response",
                "The model provider returned an invalid or incomplete response. Retry or check the provider's protocol compatibility.",
            ),
            Kind::InvalidToolHistory => (
                "model_invalid_tool_history",
                "Kyler could not pair the tool calls and results in this history. No request was sent. Start a new session or restore the missing tool results.",
            ),
            Kind::OutputLimit(_) => (
                "model_output_limit_exceeded",
                "The model reached its output limit.",
            ),
            Kind::PatchGenerationLimit => (
                "model_patch_generation_limit",
                "Patch generation exceeded the 16 KiB argument or 120-second generation budget. Automatic retries were exhausted. Request smaller, complete file edits.",
            ),
            Kind::Provider(kyler_provider::error::FailureKind::Request) => (
                "model_request_failed",
                "The model provider rejected this request. See the HTTP status, error code and parameter in the details.",
            ),
        };
        let mut details = self.details.clone();
        if code == "model_protocol_incompatible" {
            details.suggestion = Some(
                "Use protocol=responses for this provider, or explicitly select reasoning Off."
                    .into(),
            );
        }
        let message = if let Kind::OutputLimit(limit) = self.kind {
            format!(
                "The model reached its output limit of {limit} tokens before completing the task. No incomplete tool call was executed."
            )
        } else if code == "model_request_failed" {
            if details.http_status.is_none()
                && details.provider_code.is_none()
                && details.parameter.is_none()
            {
                return ApiErrorBody {
                    code: code.into(),
                    message: details.suggestion.clone().unwrap_or_else(|| {
                        "The model request failed without a status or provider error code.".into()
                    }),
                    details: Some(details),
                };
            }
            format!(
                "{}{}{}",
                message,
                details
                    .http_status
                    .map(|status| format!(" HTTP {status}."))
                    .unwrap_or_default(),
                details
                    .provider_code
                    .as_ref()
                    .map(|code| format!(" Provider code: {code}."))
                    .unwrap_or_default()
            )
        } else {
            message.into()
        };
        ApiErrorBody {
            code: code.into(),
            message,
            details: Some(details),
        }
    }
}
impl Display for ModelError {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.public_error().message)
    }
}
impl std::error::Error for ModelError {}

#[cfg(test)]
mod tests {
    use super::{Kind, ModelError};
    use kyler_provider::error::classify;

    use async_openai::error::OpenAIError;

    #[test]
    fn billing_stream_errors_have_specific_safe_messages_without_protocol_advice() {
        for (code, expected) in [
            ("insufficient_quota", "model_insufficient_quota"),
            ("credit_balance_exhausted", "model_credit_balance_exhausted"),
            (
                "organization_spend_limit_exceeded",
                "model_organization_spend_limit_exceeded",
            ),
        ] {
            for body in [
                serde_json::json!({"error":{"code":code,"message":"PRIVATE"}}),
                serde_json::json!({"code":null,"type":code,"message":"PRIVATE","status":429}),
            ] {
                let sdk = OpenAIError::StreamError(Box::new(
                    async_openai::error::StreamError::EventStream(body.to_string()),
                ));
                let public = ModelError::wrap(sdk.into())
                    .with_model(
                        "gpt-6.3-astra",
                        kyler_protocol::api::models::WireProtocol::Responses,
                    )
                    .public_error();
                assert_eq!(public.code, expected);
                assert!(!format!("{public:?}").contains("PRIVATE"));
                assert!(!public.message.contains("stream"));
                let details = public.details.unwrap();
                assert_eq!(details.provider_code.as_deref(), Some(code));
                assert!(!details.retryable);
                assert!(details.suggestion.is_none());
            }
        }
    }

    #[test]
    fn local_history_errors_are_not_provider_rejections() {
        let sdk = OpenAIError::InvalidArgument(kyler_provider::error::INVALID_TOOL_HISTORY.into());
        let public = ModelError::wrap(sdk.into()).public_error();
        assert_eq!(public.code, "model_invalid_tool_history");
        assert!(public.message.contains("No request was sent"));
    }
    #[test]
    fn nested_stream_failure_keeps_only_safe_fields() {
        let raw = serde_json::json!({"status_code":400,"error":{"type":"invalid_request_error","param":"input[2].content","message":"PRIVATE"}}).to_string();
        let sdk =
            OpenAIError::StreamError(Box::new(async_openai::error::StreamError::EventStream(raw)));
        let public = ModelError::wrap(sdk.into()).public_error();
        assert!(!format!("{public:?}").contains("PRIVATE"));
        let details = public.details.unwrap();
        assert_eq!(details.http_status, Some(400));
        assert_eq!(details.parameter.as_deref(), Some("input"));
        assert_eq!(
            details.provider_code.as_deref(),
            Some("invalid_request_error")
        );
    }
    #[test]
    fn protocol_errors_keep_actionable_metadata_without_provider_secrets() {
        let failure = ModelError::wrap(OpenAIError::StreamError(Box::new(async_openai::error::StreamError::EventStream(serde_json::json!({"error":{
            "code":"unsupported_parameter", "param":"reasoning_effort",
            "message":"tools and reasoning_effort cannot be combined in chat/completions; use responses PRIVATE_SECRET"
        }}).to_string()))).into()).with_model("fixture-model", kyler_protocol::api::models::WireProtocol::ChatCompletions);
        let public = failure.public_error();
        assert_eq!(public.code, "model_protocol_incompatible");
        let details = public.details.as_ref().unwrap();
        assert_eq!(details.parameter.as_deref(), Some("reasoning_effort"));
        assert_eq!(
            details.provider_code.as_deref(),
            Some("unsupported_parameter")
        );
        assert_eq!(details.model.as_deref(), Some("fixture-model"));
        assert!(!details.retryable);
        assert!(
            !serde_json::to_string(&public)
                .unwrap()
                .contains("PRIVATE_SECRET")
        );
        assert!(details.suggestion.as_ref().unwrap().contains("responses"));
    }
    #[test]
    fn identifier_shaped_provider_values_are_not_a_secret_exfiltration_channel() {
        let private = "PRIVATE_IDENTIFIER_VALUE";
        let raw = serde_json::json!({"error":{"code":private,"param":private,"message":private}})
            .to_string();
        let failure = ModelError::wrap(
            OpenAIError::StreamError(Box::new(async_openai::error::StreamError::EventStream(raw)))
                .into(),
        );
        let public = failure.public_error();
        assert!(!serde_json::to_string(&public).unwrap().contains(private));
        let details = public.details.unwrap();
        assert!(details.provider_code.is_none() && details.parameter.is_none());
    }
    #[test]
    fn flat_provider_vision_errors_are_classified_without_exposing_raw_details() {
        let parse_error = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
        let raw = r#"{"code":20041,"message":"The model is not a VLM (Vision Language Model). Please use text-only prompts. PRIVATE_KEY data:image/png;base64,PRIVATE_IMAGE","data":null}"#;
        let failure =
            ModelError::wrap(OpenAIError::JSONDeserialize(parse_error, raw.into()).into());
        let public = failure.public_error();
        assert_eq!(public.code, "model_image_unsupported");
        assert!(public.message.contains("/model"));
        assert!(!format!("{public:?}").contains("PRIVATE"));
        assert!(!format!("{:#}", anyhow::Error::new(failure)).contains("PRIVATE_KEY"));
    }
    #[test]
    fn structured_provider_errors_have_safe_actionable_messages() {
        for (status, code, expected) in [
            (401, "invalid_api_key", "model_authentication_failed"),
            (429, "rate_limit_exceeded", "model_rate_limited"),
            (400, "context_length_exceeded", "model_context_exceeded"),
            (503, "", "model_unavailable"),
            (504, "", "model_timeout"),
        ] {
            let kind = classify(code, "PRIVATE_PROVIDER_TEXT", Some(status));
            let public = ModelError {
                kind: Kind::Provider(kind),
                details: Default::default(),
            }
            .public_error();
            assert_eq!(public.code, expected);
            assert!(!public.message.contains("PRIVATE"));
        }
    }
}
