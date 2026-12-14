//! Plain text for a public display. Select a range of the original Markdown
//! events so slicing cannot change fences or lose link definitions.

use std::ops::Range;

use pulldown_cmark::{BrokenLink, CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};

use super::{LINK_PREFIX, is_players_heading, looks_like_uuid};

#[cfg(test)]
mod tests;

const AMBIGUOUS: &str = "Use a single, unambiguous Players know heading outside lists and quotes.";
const HIDDEN: &str = "(hidden)";

pub(super) fn render(
    body: &str,
    mut public: impl FnMut(&str) -> Result<bool, String>,
) -> Result<(String, bool), String> {
    if body.len() > 256 * 1024 {
        return Err("Choose a page smaller than 256 KiB.".into());
    }
    if body.lines().any(|line| line.contains('\r')) {
        return Err(AMBIGUOUS.into());
    }
    let options = Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS;
    // An unresolved reference would otherwise become ordinary text with
    // its potentially private label intact.
    let events: Vec<_> = Parser::new_with_broken_link_callback(
        body,
        options,
        Some(|_: BrokenLink<'_>| Some(("".into(), "".into()))),
    )
    .collect();
    let range = section(&events, body)?;
    let whole_body = range.is_none();
    let selected = &events[range.unwrap_or(0..events.len())];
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
                } else if let Some(id) = url.strip_prefix(LINK_PREFIX) {
                    looks_like_uuid(id) && public(id)?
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

fn public_heading(label: &str) -> bool {
    is_players_heading(&label.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// An empty range is a deliberate empty section. Only a missing range
/// permits the whole body, with the GM's warning.
fn section(events: &[Event<'_>], body: &str) -> Result<Option<Range<usize>>, String> {
    let mut start = None;
    let mut end = events.len();
    let mut depth = 0;
    let mut heading = 0;
    let mut opaque = false;
    for (i, event) in events.iter().enumerate() {
        match event {
            Event::Start(Tag::BlockQuote(_) | Tag::List(_)) => depth += 1,
            Event::End(TagEnd::BlockQuote(_) | TagEnd::List(_)) => depth -= 1,
            // An over-indented closing heading or a heading swallowed by
            // an HTML block could accidentally extend the public section.
            Event::Start(Tag::CodeBlock(CodeBlockKind::Indented) | Tag::HtmlBlock) => opaque = true,
            Event::End(TagEnd::CodeBlock | TagEnd::HtmlBlock) => opaque = false,
            Event::Text(value) | Event::Html(value)
                if opaque
                    && start.is_some()
                    && end == events.len()
                    && value.lines().any(|line| line.trim_start().starts_with('#')) =>
            {
                return Err(AMBIGUOUS.into());
            }
            Event::Start(Tag::Heading { level, .. }) => {
                heading = i;
                if end == events.len() && start.is_some_and(|(_, opening)| *level <= opening) {
                    if depth != 0 {
                        return Err(AMBIGUOUS.into());
                    }
                    end = i;
                }
            }
            Event::End(TagEnd::Heading(level)) => {
                let mut label = String::new();
                let mut simple = true;
                for part in &events[heading + 1..i] {
                    match part {
                        Event::Text(value) => label.push_str(value),
                        // A Setext heading can span lines. Keep the word
                        // boundary so "Players\nknow" matches "Players know".
                        Event::SoftBreak | Event::HardBreak => label.push('\n'),
                        Event::Code(value) => {
                            label.push_str(value);
                            simple = false;
                        }
                        Event::Start(Tag::Strong | Tag::Emphasis)
                        | Event::End(TagEnd::Strong | TagEnd::Emphasis) => {}
                        _ => simple = false,
                    }
                }
                if public_heading(&label) {
                    if start.is_some() || depth != 0 || !simple {
                        return Err(AMBIGUOUS.into());
                    }
                    start = Some((i + 1, *level));
                } else if label.contains('\n')
                    && (label.lines().any(public_heading)
                        || public_heading(&label.replace('\n', "")))
                {
                    // A marker absorbed into an adjacent paragraph or
                    // split mid-word cannot grant whole-page access.
                    return Err(AMBIGUOUS.into());
                }
            }
            _ => {}
        }
    }
    // A marker swallowed by code, malformed syntax or an HTML block
    // cannot grant permission to show everything else.
    if start.is_none()
        && body.lines().any(|line| {
            let line = line.trim_start().to_ascii_lowercase();
            (line.starts_with('#') || line.starts_with('<'))
                && ["players know", "player facing", "player-facing"]
                    .iter()
                    .any(|&s| line.contains(s))
        })
    {
        return Err(AMBIGUOUS.into());
    }
    Ok(start.map(|(from, _)| from..end))
}
