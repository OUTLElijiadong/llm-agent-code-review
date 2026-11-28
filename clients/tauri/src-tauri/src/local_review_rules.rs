//! 用固定规则在本机预览文本质量。

#[cfg(any(test, target_arch = "wasm32"))]
const MAX_FINDINGS: usize = 30;

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Finding {
    pub rule: String,
    pub line: u32,
    pub message: String,
}

#[cfg(any(test, target_arch = "wasm32"))]
#[derive(Clone, Copy, PartialEq, Eq)]
enum LineEnding {
    Lf,
    CrLf,
    Cr,
}

#[cfg(any(test, target_arch = "wasm32"))]
struct Lines<'a>(&'a str);

#[cfg(any(test, target_arch = "wasm32"))]
impl<'a> Iterator for Lines<'a> {
    type Item = (&'a str, Option<LineEnding>);

    fn next(&mut self) -> Option<Self::Item> {
        if self.0.is_empty() {
            return None;
        }
        if self.0.starts_with('\n') {
            self.0 = &self.0[1..];
            return Some(("", Some(LineEnding::Lf)));
        }
        let Some(offset) = self.0.find(['\n', '\r']) else {
            return Some((std::mem::take(&mut self.0), None));
        };
        let (line, remainder) = self.0.split_at(offset);
        let (ending, length) = if remainder.starts_with("\r\n") {
            (LineEnding::CrLf, 2)
        } else if remainder.starts_with('\r') {
            (LineEnding::Cr, 1)
        } else {
            (LineEnding::Lf, 1)
        };
        self.0 = &remainder[length..];
        Some((line, Some(ending)))
    }
}

#[cfg(any(test, target_arch = "wasm32"))]
enum Conflict {
    BeforeSeparator { opening: u32, has_base: bool },
    AfterSeparator(u32),
}

#[cfg(any(test, target_arch = "wasm32"))]
fn labeled_marker(line: &str, prefix: &str) -> bool {
    line.strip_prefix(prefix)
        .is_some_and(|label| !label.trim().is_empty())
}

#[cfg(any(test, target_arch = "wasm32"))]
fn inspect_conflict(state: &mut Option<Conflict>, line: &str, number: u32) -> Option<u32> {
    if labeled_marker(line, "<<<<<<< ") {
        *state = Some(Conflict::BeforeSeparator {
            opening: number,
            has_base: false,
        });
    } else if labeled_marker(line, "||||||| ") {
        *state = match state.take() {
            Some(Conflict::BeforeSeparator {
                opening,
                has_base: false,
            }) => Some(Conflict::BeforeSeparator {
                opening,
                has_base: true,
            }),
            _ => None,
        };
    } else if line == "=======" {
        *state = match state.take() {
            Some(Conflict::BeforeSeparator { opening, .. }) => {
                Some(Conflict::AfterSeparator(opening))
            }
            _ => None,
        };
    } else if labeled_marker(line, ">>>>>>> ") {
        if let Some(Conflict::AfterSeparator(opening)) = state.take() {
            return Some(opening);
        }
    }
    None
}

#[cfg(any(test, target_arch = "wasm32"))]
fn add_finding(findings: &mut Vec<Finding>, rule: &str, line: u32, message: &str) {
    if findings.len() < MAX_FINDINGS {
        findings.push(Finding {
            rule: rule.into(),
            line,
            message: message.into(),
        });
    }
}

#[cfg(any(test, target_arch = "wasm32"))]
pub(crate) fn inspect(text: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut whitespace_lines = Vec::new();
    let mut first_ending = None;
    let mut mixed_ending = None;
    let mut final_line_without_ending = None;
    let mut conflict = None;

    for (index, (line, ending)) in Lines(text).enumerate() {
        let number = u32::try_from(index + 1).unwrap_or(u32::MAX);

        if let Some(ending) = ending {
            if *first_ending.get_or_insert(ending) != ending {
                mixed_ending.get_or_insert(number);
            }
        } else {
            final_line_without_ending = Some(number);
        }

        if line.is_empty() {
            continue;
        }
        if let Some(opening) = inspect_conflict(&mut conflict, line, number) {
            add_finding(
                &mut findings,
                "merge_conflict_markers",
                opening,
                "发现完整的 Git 合并冲突标记组。",
            );
        }

        if whitespace_lines.len() < MAX_FINDINGS
            && !line.is_empty()
            && line.bytes().all(|byte| matches!(byte, b' ' | b'\t'))
        {
            whitespace_lines.push(number);
        }
    }

    if let Some(line) = mixed_ending {
        add_finding(
            &mut findings,
            "mixed_line_endings",
            line,
            "文件混用了不同的换行符。",
        );
    }
    if let Some(line) = final_line_without_ending {
        add_finding(
            &mut findings,
            "missing_final_newline",
            line,
            "文件末尾缺少换行符。",
        );
    }

    // 常见排版问题不应挤占完整冲突和换行格式的名额。
    for line in whitespace_lines {
        add_finding(
            &mut findings,
            "blank_line_whitespace",
            line,
            "该空白行包含空格或制表符。",
        );
    }
    findings.sort_by_key(|finding| finding.line);
    findings
}

#[cfg(test)]
mod tests {
    use super::inspect;

    fn assert_rules(text: &str, expected: &[(&str, u32)]) {
        let findings = inspect(text);
        let actual: Vec<_> = findings
            .iter()
            .map(|finding| (finding.rule.as_str(), finding.line))
            .collect();
        assert_eq!(actual, expected);
    }

    #[test]
    fn recognizes_complete_standard_and_diff3_markers() {
        assert_rules(
            "ordinary\n<<<<<<< current\nfirst\n=======\nsecond\n>>>>>>> other\n",
            &[("merge_conflict_markers", 2)],
        );
        assert_rules(
            "<<<<<<< current\r\n||||||| common\r\n=======\r\n>>>>>>> other\r\n",
            &[("merge_conflict_markers", 1)],
        );
    }

    #[test]
    fn ignores_incomplete_indented_and_nonstandard_markers() {
        for text in [
            "=======\n>>>>>>> peer\n",
            "<<<<<<< HEAD\nours\n>>>>>>> peer\n",
            "<<<<<<< HEAD\nours\n=======\ntheirs\n",
            "<<<<<<<< HEAD\n=======\n>>>>>>> peer\n",
            "<<<<<<< HEAD\n======= extra\n>>>>>>> peer\n",
            "    <<<<<<< HEAD\n    =======\n    >>>>>>> peer\n",
            "<<<<<<<   \n=======\n>>>>>>> peer\n",
            "<<<<<<< HEAD\n||||||| first\n||||||| second\n=======\n>>>>>>> peer\n",
            "<<<<<<< HEAD\n=======\n=======\n>>>>>>> peer\n",
        ] {
            assert_rules(text, &[]);
        }
    }

    #[test]
    fn an_incomplete_start_does_not_claim_the_next_block() {
        assert_rules(
            "<<<<<<< incomplete\npartial\n<<<<<<< current\n=======\n>>>>>>> peer\n",
            &[("merge_conflict_markers", 3)],
        );
    }

    #[test]
    fn mixed_endings_are_reported_at_the_first_different_separator() {
        for text in ["", "a\nb\n", "a\r\nb\r\n", "a\rb\r"] {
            assert_rules(text, &[]);
        }
        assert_rules("a\r\nb\nc\r", &[("mixed_line_endings", 2)]);
        assert_rules("a\rb\n", &[("mixed_line_endings", 2)]);
    }

    #[test]
    fn formatting_hints_are_exact_and_use_physical_line_numbers() {
        assert_rules(
            "普通文本  \n \t\n\n终行",
            &[("blank_line_whitespace", 2), ("missing_final_newline", 4)],
        );
        assert_rules("普通文本  \n", &[]);
    }

    #[test]
    fn caps_results_and_retains_higher_priority_findings() {
        let mut text = " \n".repeat(40);
        text.push_str("code\r\n<<<<<<< current\none\n=======\ntwo\n>>>>>>> peer\nend");
        let findings = inspect(&text);
        assert_eq!(findings.len(), 30);
        assert!(findings.windows(2).all(|pair| pair[0].line <= pair[1].line));
        for (rule, line) in [
            ("mixed_line_endings", 41),
            ("merge_conflict_markers", 42),
            ("missing_final_newline", 47),
        ] {
            assert!(findings
                .iter()
                .any(|finding| finding.rule == rule && finding.line == line));
        }
    }

    #[test]
    fn report_text_never_includes_input_or_marker_labels() {
        let findings = inspect(
            "<<<<<<< synthetic-private-label\nsynthetic-private-body\n=======\nother\n>>>>>>> peer\n",
        );
        assert_eq!(findings.len(), 1);
        assert!(!findings[0].rule.contains("synthetic-private"));
        assert!(!findings[0].message.is_empty());
        assert!(!findings[0].message.contains("synthetic-private"));
    }
}
