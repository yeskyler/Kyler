//! Append-only, committed execution history. Replay never executes models or tools.
pub mod reader;
pub mod record;
pub mod replay;
pub mod writer;

pub use reader::RolloutReader;
pub use record::{RolloutPayload, RolloutPosition, RolloutRecord};
pub use writer::RolloutWriter;

// Drop secret-shaped messages instead of passing their raw text to the model.
pub(crate) fn safe_excerpt(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ![
        "authorization:",
        "bearer ",
        "api_key",
        "api key",
        "api-key",
        "apikey",
        "password",
        "secret",
        "access_token",
        "token:",
        "token=",
        "private key",
        "sk-",
        "ghp_",
        "github_pat_",
        "akia",
        "密码",
        "密钥",
        "令牌",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
        && !text
            .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_' && ch != '-')
            .any(|word| word.len() >= 32 && word.bytes().any(|byte| byte.is_ascii_digit()))
}
