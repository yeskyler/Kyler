//! Provider error classification without exposing response bodies to clients.
use async_openai::error::OpenAIError;

pub const INVALID_TOOL_HISTORY: &str = "Tool calls and results could not be paired for Responses";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureKind {
    ProtocolIncompatible,
    UnsupportedParameter,
    ModelNotFound,
    ImageUnsupported,
    Authentication,
    InsufficientQuota,
    CreditBalanceExhausted,
    OrganizationSpendLimit,
    RateLimit,
    ContextLimit,
    Timeout,
    Unavailable,
    InvalidResponse,
    Request,
}

pub fn classify_error(sdk: &OpenAIError) -> FailureKind {
    match sdk {
        OpenAIError::ApiError(response) => classify_fields(
            response.api_error.code.as_deref(),
            response.api_error.r#type.as_deref(),
            &response.api_error.message,
            Some(response.status_code.as_u16()),
        ),
        OpenAIError::JSONDeserialize(_, body) => classify_body(body),
        OpenAIError::StreamError(error) => match error.as_ref() {
            async_openai::error::StreamError::EventStream(body) => classify_body(body),
            _ => FailureKind::InvalidResponse,
        },
        OpenAIError::Reqwest(error) if error.is_timeout() => FailureKind::Timeout,
        OpenAIError::Reqwest(error) => {
            classify("", "", error.status().map(|status| status.as_u16()))
        }
        _ => FailureKind::Request,
    }
}
fn classify_body(body: &str) -> FailureKind {
    // Compatible providers may return a flat {code,message} envelope.
    let parsed = (body.len() <= 65536)
        .then(|| serde_json::from_str::<serde_json::Value>(body).ok())
        .flatten();
    match parsed {
        Some(value) => {
            let error = value
                .get("error")
                .filter(|v| v.is_object())
                .unwrap_or(&value);
            let status = error["status"]
                .as_u64()
                .or_else(|| value["status_code"].as_u64())
                .filter(|s| (400..=599).contains(s))
                .map(|s| s as u16);
            classify_fields(
                error["code"].as_str(),
                error["type"].as_str(),
                error["message"].as_str().unwrap_or_default(),
                status,
            )
        }
        None => FailureKind::InvalidResponse,
    }
}

pub fn classify(code: &str, message: &str, status: Option<u16>) -> FailureKind {
    classify_fields(Some(code), None, message, status)
}

fn classify_fields(
    code: Option<&str>,
    error_type: Option<&str>,
    message: &str,
    status: Option<u16>,
) -> FailureKind {
    // Billing failures can also arrive as HTTP 429. A specific code takes
    // precedence over the broader error type and the HTTP status.
    for field in [code, error_type].into_iter().flatten() {
        match field.to_ascii_lowercase().as_str() {
            "credit_balance_exhausted" => return FailureKind::CreditBalanceExhausted,
            "organization_spend_limit_exceeded" => return FailureKind::OrganizationSpendLimit,
            "insufficient_quota" => return FailureKind::InsufficientQuota,
            "rate_limit_exceeded" | "rate_limit_error" => return FailureKind::RateLimit,
            _ => {}
        }
    }
    let code = code.or(error_type).unwrap_or_default();
    let message = message.to_ascii_lowercase();
    let code = code.to_ascii_lowercase();
    if message.contains("reasoning_effort")
        && message.contains("tools")
        && message.contains("chat/completions")
        && message.contains("responses")
    {
        FailureKind::ProtocolIncompatible
    } else if code == "model_not_found" {
        FailureKind::ModelNotFound
    } else if matches!(
        code.as_str(),
        "unsupported_parameter" | "unsupported_value" | "invalid_parameter"
    ) {
        FailureKind::UnsupportedParameter
    } else if message.contains("not a vlm")
        || message.contains("does not support image")
        || message.contains("image input is not supported")
        || message.contains("image inputs are not supported")
        || message.contains("image_url is only supported by certain models")
    {
        FailureKind::ImageUnsupported
    } else if matches!(status, Some(401 | 403))
        || matches!(code.as_str(), "invalid_api_key" | "authentication_error")
    {
        FailureKind::Authentication
    } else if code == "context_length_exceeded"
        || message.contains("maximum context length")
        || message.contains("context window exceeded")
    {
        FailureKind::ContextLimit
    } else if status == Some(429) {
        FailureKind::RateLimit
    } else if matches!(status, Some(408 | 504)) {
        FailureKind::Timeout
    } else if status.is_some_and(|status| status >= 500)
        || matches!(code.as_str(), "server_error" | "service_unavailable")
    {
        FailureKind::Unavailable
    } else {
        FailureKind::Request
    }
}

/// Only transient failures may be replayed before any result has been emitted.
pub fn retryable(error: &OpenAIError) -> bool {
    matches!(
        classify_error(error),
        FailureKind::Timeout | FailureKind::RateLimit | FailureKind::Unavailable
    ) || matches!(error, OpenAIError::Reqwest(e) if e.is_connect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_openai::error::{ApiError, ApiErrorResponse, StreamError};

    #[test]
    fn billing_failures_are_not_retried_even_on_http_429() {
        for (code, expected) in [
            ("insufficient_quota", FailureKind::InsufficientQuota),
            (
                "credit_balance_exhausted",
                FailureKind::CreditBalanceExhausted,
            ),
            (
                "organization_spend_limit_exceeded",
                FailureKind::OrganizationSpendLimit,
            ),
        ] {
            let error = OpenAIError::ApiError(ApiErrorResponse {
                status_code: reqwest::StatusCode::TOO_MANY_REQUESTS,
                api_error: ApiError {
                    code: Some(code.into()),
                    r#type: Some("insufficient_quota".into()),
                    message: String::new(),
                    param: None,
                },
            });
            assert_eq!(classify_error(&error), expected);
            assert!(!retryable(&error));
            let body = serde_json::json!({"status_code":429,"error":{"type":code,"code":null}})
                .to_string();
            let stream = OpenAIError::StreamError(Box::new(StreamError::EventStream(body)));
            assert_eq!(classify_error(&stream), expected);
            assert!(!retryable(&stream));
        }
        assert_eq!(classify("", "", Some(429)), FailureKind::RateLimit);
        let stream = OpenAIError::StreamError(Box::new(StreamError::EventStream(
            r#"{"code":"rate_limit_exceeded"}"#.into(),
        )));
        assert!(retryable(&stream));
    }
}
