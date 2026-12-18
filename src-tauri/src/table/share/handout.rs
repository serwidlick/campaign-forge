//! Plain text for a public display. Select a range of the original Markdown
//! events so slicing cannot change fences or lose link definitions.

use pulldown_cmark::{Event, LinkType, Tag, TagEnd};

use super::markdown::{AMBIGUOUS, HIDDEN, parse};
use crate::storage::element_target;

#[cfg(test)]
mod tests;

pub(super) fn render(
    body: &str,
    mut public: impl FnMut(&str) -> Result<bool, String>,
) -> Result<(String, bool), String> {
    if body.len() > 256 * 1024 {
        return Err("Choose a page smaller than 256 KiB.".into());
    }
    let parsed = parse(body)?;
    let whole_body = parsed.whole_body();
    let selected = parsed.selected();
    let mut text = String::new();
    let mut skip = 0;
    let mut link_start = None;
    for event in selected {
        if skip > 0 {
            match event {
                Event::Start(_) => skip += 1,
                Event::End(_) => skip -= 1,
                _ => {}
            }
            continue;
        }
        match event {
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                ..
            }) => {
                let url = dest_url.to_ascii_lowercase();
                let keep = if matches!(link_type, LinkType::Autolink | LinkType::Email) {
                    false
                } else if let Some((id, "")) = element_target(&url) {
                    public(id)?
                } else {
                    url.starts_with("https://") || url.starts_with("http://")
                };
                if keep {
                    link_start = Some(text.len());
                } else {
                    text.push_str(HIDDEN);
                    skip = 1;
                }
            }
            Event::End(TagEnd::Link) => {
                if let Some(start) = link_start.take()
                    && !plain(&text[start..])
                {
                    text.truncate(start);
                    text.push_str(HIDDEN);
                }
            }
            Event::Start(
                Tag::Image { .. } | Tag::CodeBlock(_) | Tag::HtmlBlock | Tag::MetadataBlock(_),
            ) => skip = 1,
            // Dropping an inline anchor's tags alone would expose its label.
            Event::InlineHtml(_) => return Err("Remove inline HTML from the handout first.".into()),
            Event::Text(value) => text.push_str(value),
            Event::SoftBreak | Event::HardBreak => text.push('\n'),
            Event::End(TagEnd::Heading(_) | TagEnd::Paragraph | TagEnd::Item) => text.push('\n'),
            _ => {}
        }
    }
    if !plain(&text) {
        return Err(
            "Remove raw addresses, file paths or incomplete links from the handout.".into(),
        );
    }
    if text.lines().any(|line| line.trim_start().starts_with('#')) {
        return Err(AMBIGUOUS.into());
    }
    Ok((text.trim().to_owned(), whole_body))
}

/// Check the flattened result too. Entity decoding, escapes or adjacent
/// emphasis spans can turn harmless-looking fragments into a URL or path.
pub(super) fn plain(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    !text.contains(['<', '>', '[', ']', '\\'])
        && text.split_whitespace().all(|word| {
            // Common game text includes fractions and counts such as 1/2 or 7/10.
            let Some((left, right)) = word
                .trim_matches(['(', ')', '.', ',', '!', '?'])
                .split_once('/')
            else {
                return true;
            };
            !left.is_empty()
                && !right.is_empty()
                && left
                    .bytes()
                    .chain(right.bytes())
                    .all(|b| b.is_ascii_digit())
        })
        && ![
            "data:",
            "file:",
            "cf:",
            "javascript:",
            "mailto:",
            "http:",
            "https:",
            "www.",
        ]
        .iter()
        .any(|&s| lower.contains(s))
}
