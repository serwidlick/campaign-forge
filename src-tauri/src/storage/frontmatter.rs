//! Minimal YAML frontmatter split/join.
//!
//! A document is frontmatter if it starts with a line that is exactly `---`,
//! followed by YAML, followed by another `---` line. Everything after that is
//! the body. Line endings may be `\n` or `\r\n`.

/// Splits a document into `(yaml, body)`. Returns `None` if the document has
/// no frontmatter block.
pub fn split(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix("---")?;
    let rest = rest
        .strip_prefix("\r\n")
        .or_else(|| rest.strip_prefix('\n'))?;

    // Find the closing delimiter at the start of a line.
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == "---" {
            let yaml = &rest[..offset];
            let body = &rest[offset + line.len()..];
            return Some((yaml, body));
        }
        offset += line.len();
    }
    None
}

/// The writer supplies the blank separator and the final LF. Ignore just
/// those boundaries when comparing editor input with a body read from disk.
pub(crate) fn body_content(mut body: &str) -> &str {
    // A lone CR is part of the line. Removing it can expose a sharing heading.
    while let Some(rest) = body
        .strip_prefix('\n')
        .or_else(|| body.strip_prefix("\r\n"))
    {
        body = rest;
    }
    body.strip_suffix('\n').unwrap_or(body)
}

/// Joins YAML and body back into a document.
pub fn join(yaml: &str, body: &str) -> String {
    let yaml = yaml.trim_end_matches('\n');
    let body = body_content(body);
    let mut out = String::with_capacity(yaml.len() + body.len() + 16);
    out.push_str("---\n");
    out.push_str(yaml);
    out.push_str("\n---\n\n");
    out.push_str(body);
    if !body.is_empty() {
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{join, split};

    #[test]
    fn splits_unix() {
        let doc = "---\nname: Bob\n---\n\n# Bob\n";
        let (yaml, body) = split(doc).unwrap();
        assert_eq!(yaml, "name: Bob\n");
        assert_eq!(body, "\n# Bob\n");
    }

    #[test]
    fn splits_windows() {
        let doc = "---\r\nname: Bob\r\n---\r\nbody";
        let (yaml, body) = split(doc).unwrap();
        assert_eq!(yaml, "name: Bob\r\n");
        assert_eq!(body, "body");
    }

    #[test]
    fn none_without_frontmatter() {
        assert!(split("# Just a heading\n").is_none());
    }

    #[test]
    fn preserves_lone_cr_before_a_literal_heading() {
        let doc = join("name: Bob", "\r\n\n\r## Players know\nGM only");
        let (_, body) = split(&doc).unwrap();
        assert_eq!(body, "\n\r## Players know\nGM only\n");
    }

    // The players' note editors undo this to show only what was typed:
    // `textOf` in PlayerNoteEditor.tsx and `noteText` in player.html.
    #[test]
    fn saving_again_adds_no_lines() {
        for (typed, stored) in [
            ("", "\n"),
            ("One", "\nOne\n"),
            ("One\n", "\nOne\n"),
            ("One\n\n", "\nOne\n\n"),
            ("\n\nOne", "\nOne\n"),
        ] {
            let doc = join("name: Bob", typed);
            let (yaml, body) = split(&doc).unwrap();
            assert_eq!(body, stored);
            assert_eq!(join(yaml, body), doc);
        }
    }

    #[test]
    fn round_trips() {
        let doc = join("name: Bob", "# Bob\n");
        let (yaml, body) = split(&doc).unwrap();
        assert_eq!(yaml.trim(), "name: Bob");
        assert_eq!(body.trim(), "# Bob");
    }
}
