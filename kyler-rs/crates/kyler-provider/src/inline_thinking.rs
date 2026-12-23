//! Compatibility for chat providers wrapping private reasoning in a leading think block.
//! Once ordinary output starts, tags (including examples in code) are literal text.
#[derive(Default)]
pub(super) struct InlineThinking {
    pending: String,
    inside: bool,
    answered: bool,
}

impl InlineThinking {
    pub(super) fn split(&mut self, text: String, finished: bool) -> (String, String) {
        if self.answered {
            return (String::new(), text);
        }
        const OPEN: &str = "<think>";
        const CLOSE: &str = "</think>";
        self.pending.push_str(&text);
        let mut private = String::new();
        loop {
            if !self.inside {
                let trimmed = self.pending.trim_start();
                if let Some(body) = trimmed.strip_prefix(OPEN) {
                    self.pending = body.to_owned();
                    self.inside = true;
                } else if !finished && OPEN.starts_with(trimmed) && self.pending.len() < 4096 {
                    return (private, String::new());
                } else {
                    self.answered = true;
                    return (private, std::mem::take(&mut self.pending));
                }
            }
            if let Some((body, rest)) = self.pending.split_once(CLOSE) {
                private.push_str(body);
                self.pending = rest.to_owned();
                self.inside = false;
                continue;
            }
            let keep = if finished {
                0
            } else {
                (1..CLOSE.len())
                    .rev()
                    .find(|&n| self.pending.ends_with(&CLOSE[..n]))
                    .unwrap_or(0)
            };
            let end = self.pending.len() - keep;
            private.push_str(&self.pending[..end]);
            self.pending = self.pending[end..].to_owned();
            return (private, String::new());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::InlineThinking;

    #[test]
    fn fragmented_tags_do_not_escape_into_the_answer() {
        let mut parser = InlineThinking::default();
        let mut private = String::new();
        let mut visible = String::new();
        for c in " <think>分析</think><think>x</think>正文 `<think>`".chars() {
            let (hidden, answer) = parser.split(c.to_string(), false);
            private.push_str(&hidden);
            visible.push_str(&answer);
        }
        assert_eq!(private, "分析x");
        assert_eq!(visible, "正文 `<think>`");
    }

    #[test]
    fn incomplete_reasoning_stays_private_and_code_is_preserved() {
        let code = "```xml\n<think>example</think>\n```";
        assert_eq!(InlineThinking::default().split(code.into(), true).1, code);
        assert_eq!(
            InlineThinking::default()
                .split("<think>unfinished".into(), true)
                .1,
            ""
        );
        assert_eq!(InlineThinking::default().split("<th".into(), true).1, "<th");
    }
}
