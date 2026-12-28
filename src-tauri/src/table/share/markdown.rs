//! Select public Markdown from the original document. The player view keeps
//! the source formatting. Screen handouts render the same events as text.

use std::collections::HashSet;
use std::ops::Range;

use pulldown_cmark::{
    BrokenLink, CodeBlockKind, Event, HeadingLevel, LinkType, Options, Parser, Tag, TagEnd,
};

use crate::storage::element_target;

pub(super) const AMBIGUOUS: &str =
    "Use a single, unambiguous Players know heading outside lists and quotes.";
pub(super) const HIDDEN: &str = "(hidden)";

pub(super) struct Parsed<'a> {
    events: Vec<Event<'a>>,
    spans: Vec<Range<usize>>,
    section: Option<Range<usize>>,
    definitions: Vec<Range<usize>>,
}

impl Parsed<'_> {
    pub(super) fn whole_body(&self) -> bool {
        self.section.is_none()
    }

    fn range(&self) -> Range<usize> {
        self.section.clone().unwrap_or(0..self.events.len())
    }

    pub(super) fn selected(&self) -> &[Event<'_>] {
        &self.events[self.range()]
    }
}

pub(super) fn parse(body: &str) -> Result<Parsed<'_>, String> {
    if body.lines().any(|line| line.contains('\r')) {
        return Err(AMBIGUOUS.into());
    }
    let options = Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS;
    // Keep unresolved references distinguishable from ordinary text. Do
    // not make a bare [word] into a link. That would break valid enclosing
    // mentions such as [Dara [NPC]](cf://element/...) before redaction.
    let parser = Parser::new_with_broken_link_callback(
        body,
        options,
        Some(|link: BrokenLink<'_>| {
            (link.link_type != LinkType::Shortcut).then(|| ("".into(), "".into()))
        }),
    );
    let definitions = parser
        .reference_definitions()
        .iter()
        .filter(|(_, def)| def.dest.to_ascii_lowercase().starts_with("cf:"))
        .map(|(_, def)| def.span.clone())
        .collect();
    let (events, spans): (Vec<_>, Vec<_>) = parser.into_offset_iter().unzip();
    let section = section(&events, &spans, body)?;
    Ok(Parsed {
        events,
        spans,
        section,
        definitions,
    })
}

fn unresolved(source: &str, visible: Option<&HashSet<String>>) -> bool {
    let lower = source.to_ascii_lowercase();
    lower.match_indices("cf://element/").any(|(i, _)| {
        element_target(&lower[i..])
            .is_none_or(|(id, _)| visible.is_some_and(|ids| !ids.contains(id)))
    })
}

/// The index has no viewer yet. It records all public-section targets and
/// filters those IDs against each viewer's permissions when listing pages.
pub(super) fn project(body: &str, visible: Option<&HashSet<String>>) -> (String, bool) {
    let Ok(parsed) = parse(body) else {
        // An ambiguous marker cannot grant whole-page access.
        return (String::new(), false);
    };
    let mut source = 0..body.len();
    if let Some(range) = &parsed.section {
        source.start = parsed.spans[range.start - 1].end;
        if let Some(next) = parsed.spans.get(range.end) {
            source.end = next.start;
        }
    }

    // A definition can sit outside the selected section. Resolve it before
    // slicing and inline only permitted element links. Never send a hidden
    // definition with its ID, title or reference name still in the source.
    let mut edits: Vec<_> = parsed
        .definitions
        .iter()
        .filter(|span| source.contains(&span.start))
        .map(|span| (span.clone(), String::new()))
        .collect();
    for i in parsed.range() {
        let span = &parsed.spans[i];
        let (kind, target) = match &parsed.events[i] {
            // Code has no nested Markdown events. Redact the whole example
            // (including any label) without losing unrelated public prose.
            Event::Code(_) | Event::Start(Tag::CodeBlock(_)) => {
                if unresolved(&body[span.clone()], visible) {
                    edits.push((span.clone(), HIDDEN.to_owned()));
                }
                continue;
            }
            Event::Start(
                Tag::Link {
                    link_type,
                    dest_url,
                    ..
                }
                | Tag::Image {
                    link_type,
                    dest_url,
                    ..
                },
            ) => (link_type, dest_url.to_ascii_lowercase()),
            Event::InlineHtml(raw) | Event::Html(raw)
                if raw.to_ascii_lowercase().contains("cf:") =>
            {
                return (String::new(), false);
            }
            _ => continue,
        };
        if matches!(
            kind,
            LinkType::ReferenceUnknown | LinkType::CollapsedUnknown
        ) {
            edits.push((span.clone(), HIDDEN.to_owned()));
        } else if target.starts_with("cf:") {
            let Some((id, "")) = element_target(&target)
                .filter(|(id, _)| visible.is_none_or(|ids| ids.contains(*id)))
            else {
                edits.push((span.clone(), HIDDEN.to_owned()));
                continue;
            };
            if matches!(
                kind,
                LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
            ) {
                let raw = &body[span.clone()];
                let end = if *kind == LinkType::Shortcut {
                    raw.len()
                } else {
                    let Some(bracket) = raw.rfind("][") else {
                        return (String::new(), false);
                    };
                    bracket + 1
                };
                edits.push((span.start + end..span.end, format!("(cf://element/{id})")));
            }
        }
    }

    edits.sort_by_key(|(span, _)| span.start);
    let mut out = String::new();
    let mut cursor = source.start;
    for (span, replacement) in edits {
        if span.start < cursor {
            // An image in a hidden link has already been removed.
            continue;
        }
        out.push_str(&body[cursor..span.start]);
        out.push_str(&replacement);
        cursor = span.end;
    }
    out.push_str(&body[cursor..source.end]);
    // Malformed links and duplicate reference definitions can survive as
    // raw source. Withhold an unresolved target rather than exposing its
    // surrounding label or identifier in the Markdown sent over the wire.
    if unresolved(&out, visible) {
        return (String::new(), false);
    }
    if parsed.whole_body() {
        (out, false)
    } else {
        // Preserve leading indentation, including code and nested lists.
        (
            out.trim_start_matches(['\r', '\n']).trim_end().to_owned(),
            true,
        )
    }
}

fn is_players_heading(text: &str) -> bool {
    let t = text
        .trim()
        .trim_end_matches([':', '.'])
        .to_ascii_lowercase();
    matches!(
        t.as_str(),
        "players know"
            | "what players know"
            | "what the players know"
            | "player-facing"
            | "player facing"
    )
}

fn public_heading(label: &str) -> bool {
    is_players_heading(&label.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// A marker inside an example is not a real heading. If it is the only
/// marker, do not mistake the document for one intended to share in full.
/// This check only vetoes whole-body sharing. It never selects a section.
fn ambiguous_marker(body: &str) -> bool {
    // A Setext heading can split any of the four words in "What the
    // players know" onto separate lines. Check each suffix before the rule.
    let mut preceding = std::collections::VecDeque::with_capacity(4);
    for line in body.lines() {
        let line = line.trim().trim_start_matches('>').trim_start();
        if line.is_empty() {
            preceding.clear();
            continue;
        }
        if line.bytes().all(|b| b == b'-') || line.bytes().all(|b| b == b'=') {
            let mut label = String::new();
            for part in preceding.iter().rev() {
                label = format!("{part} {label}");
                if public_heading(&label) {
                    return true;
                }
            }
            preceding.clear();
            continue;
        }
        // Code examples keep entity spellings verbatim. Reuse Markdown's
        // decoding for candidate labels so e.g. &colon; behaves as in a
        // real heading, including in an underlined example.
        let mut decoded = String::new();
        if line.contains('&') {
            for event in Parser::new(line) {
                if let Event::Text(text) | Event::Code(text) = event {
                    decoded.push_str(&text);
                }
            }
        }
        let label = if decoded.is_empty() { line } else { &decoded };
        let normalized = label
            .replace(['*', '_', '`', '\\', '\u{feff}'], "")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase();
        if line.starts_with('#') {
            let label = normalized.trim_matches(['#', ' ']);
            if is_players_heading(label)
                || line
                    .split(['\u{2028}', '\u{2029}'])
                    .any(|s| public_heading(s.trim_matches('#')))
            {
                return true;
            }
        }
        if line.starts_with('<')
            && ["players know", "player facing", "player-facing"]
                .iter()
                .any(|&s| normalized.contains(s))
        {
            return true;
        }
        if preceding.len() == 4 {
            preceding.pop_front();
        }
        preceding.push_back(normalized);
    }
    false
}

/// An empty range is a deliberate empty section. Only a missing range
/// permits the whole body, with the GM's warning.
fn section(
    events: &[Event<'_>],
    spans: &[Range<usize>],
    body: &str,
) -> Result<Option<Range<usize>>, String> {
    let mut start = None;
    let mut end = events.len();
    let mut depth = 0;
    let mut heading = 0;
    let mut opaque = false;
    for (i, event) in events.iter().enumerate() {
        match event {
            Event::Start(Tag::BlockQuote(_) | Tag::List(_)) => depth += 1,
            Event::End(TagEnd::BlockQuote(_) | TagEnd::List(_)) => depth -= 1,
            // A closing heading swallowed by an indented example, HTML
            // or metadata block could accidentally extend a public section.
            Event::Start(
                Tag::CodeBlock(CodeBlockKind::Indented) | Tag::HtmlBlock | Tag::MetadataBlock(_),
            ) => opaque = true,
            // A fence without a closing delimiter has consumed the rest of
            // the source. A real closing fence ends after its final text.
            Event::End(TagEnd::CodeBlock)
                if !opaque
                    && start.is_some()
                    && end == events.len()
                    && matches!(events[i - 1], Event::Text(_))
                    && spans[i - 1].end == spans[i].end =>
            {
                return Err(AMBIGUOUS.into());
            }
            Event::End(TagEnd::CodeBlock | TagEnd::HtmlBlock | TagEnd::MetadataBlock(_)) => {
                opaque = false
            }
            // Four spaces after a paragraph continue that paragraph instead
            // of starting a code block. A closing heading here is ambiguous.
            Event::Text(value)
                if start.is_some()
                    && end == events.len()
                    && matches!(events[i - 1], Event::SoftBreak | Event::HardBreak)
                    && value.starts_with('#')
                    && value.trim_start_matches('#').starts_with([' ', '\t']) =>
            {
                return Err(AMBIGUOUS.into());
            }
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
    if start.is_none() && ambiguous_marker(body) {
        return Err(AMBIGUOUS.into());
    }
    Ok(start.map(|(from, _)| from..end))
}

/// Where private lines the GM sorts into a page are gathered.
const CAPTURED: &str = "Captured";
const NOT_PLACED: &str =
    "There is no safe place for this line on the page. Edit the page yourself.";

pub(crate) struct Placed {
    pub body: String,
    /// Nothing marks off a player section, so sharing the page shares it all.
    pub whole_body: bool,
}

struct Heading {
    event: usize,
    level: HeadingLevel,
    /// Start of its line in the source.
    start: usize,
    label: String,
}

impl Parsed<'_> {
    /// The public section as written, before any link is redacted.
    fn section_source(&self, len: usize) -> Option<Range<usize>> {
        let range = self.section.as_ref()?;
        let end = self.spans.get(range.end).map_or(len, |next| next.start);
        Some(self.spans[range.start - 1].end..end)
    }

    /// Headings outside lists and quotes, in order.
    fn headings(&self, body: &str) -> Vec<Heading> {
        let mut out: Vec<Heading> = Vec::new();
        let mut depth = 0;
        let mut inside = false;
        for (i, event) in self.events.iter().enumerate() {
            match event {
                Event::Start(Tag::BlockQuote(_) | Tag::List(_)) => depth += 1,
                Event::End(TagEnd::BlockQuote(_) | TagEnd::List(_)) => depth -= 1,
                Event::Start(Tag::Heading { level, .. }) if depth == 0 => {
                    inside = true;
                    let at = self.spans[i].start;
                    out.push(Heading {
                        event: i,
                        level: *level,
                        start: body[..at].rfind('\n').map_or(0, |n| n + 1),
                        label: String::new(),
                    });
                }
                Event::End(TagEnd::Heading(_)) => inside = false,
                Event::Text(text) if inside => {
                    if let Some(heading) = out.last_mut() {
                        heading.label.push_str(text);
                    }
                }
                _ => {}
            }
        }
        out
    }
}

/// Adds list items to a page's "Captured" section, making one if needed. It
/// never goes in or after the start of "Players know", and the result is
/// parsed again: if a single character a player could read would differ, or
/// an item would not be a list item, the page is refused.
pub(crate) fn place_captured(body: &str, items: &[String]) -> Result<Placed, String> {
    let before = parse(body)?;
    let whole_body = before.whole_body();
    let nl = if body.contains("\r\n") { "\r\n" } else { "\n" };
    let headings = before.headings(body);
    // The player heading, and the events that belong to its section.
    let public = before.section.as_ref().and_then(|section| {
        let at = headings.iter().rposition(|h| h.event < section.start)?;
        Some((at, section.end))
    });
    let existing = headings.iter().position(|h| {
        h.level == HeadingLevel::H2
            && h.label.trim().eq_ignore_ascii_case(CAPTURED)
            && public.is_none_or(|(at, end)| h.event < headings[at].event || h.event >= end)
    });

    let mut added = String::new();
    let at;
    if let Some(found) = existing {
        let end = headings
            .iter()
            .enumerate()
            .skip(found + 1)
            .find(|(i, h)| h.level <= HeadingLevel::H2 || public.is_some_and(|(p, _)| p == *i))
            .map_or(body.len(), |(_, h)| h.start);
        at = body[..end].trim_end().len();
        let last = body[..at].rsplit('\n').next().unwrap_or_default();
        added.push_str(nl);
        if !last.starts_with("- ") {
            added.push_str(nl);
        }
    } else {
        // A nested player heading keeps its parent: go before that instead.
        at = public.map_or(body.len(), |(p, _)| {
            headings[..=p]
                .iter()
                .rfind(|h| h.level <= HeadingLevel::H2)
                .filter(|h| h.level == HeadingLevel::H2)
                .unwrap_or(&headings[p])
                .start
        });
        let head = &body[..at];
        if !head.trim().is_empty() {
            if !head.ends_with('\n') {
                added.push_str(nl);
            }
            let blank = head.trim_end_matches([' ', '\t']);
            let blank = blank.strip_suffix(nl).unwrap_or(blank);
            if !blank.trim_end_matches([' ', '\t']).ends_with('\n') {
                added.push_str(nl);
            }
        }
        added.push_str(&format!("## {CAPTURED}{nl}{nl}"));
    }
    let mut starts = Vec::with_capacity(items.len());
    for item in items {
        starts.push(at + added.len());
        added.push_str(item);
        added.push_str(nl);
    }
    let rest = &body[at..];
    if existing.is_none() {
        if !rest.trim().is_empty() {
            added.push_str(nl);
        }
    } else if rest.starts_with(&nl.repeat(2)) || (rest.trim().is_empty() && rest.starts_with(nl)) {
        // The text after already starts with this line's ending.
        added.truncate(added.len() - nl.len());
    }
    let placed = [&body[..at], &added, rest].concat();

    let after = parse(&placed)?;
    let same_public = match (
        before.section_source(body.len()),
        after.section_source(placed.len()),
    ) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            body[a] == placed[b.clone()]
                && project(body, None) == project(&placed, None)
                && starts.iter().all(|at| !b.contains(at))
        }
        _ => false,
    };
    let listed = starts.iter().all(|at| {
        after
            .events
            .iter()
            .zip(&after.spans)
            .any(|(event, span)| matches!(event, Event::Start(Tag::Item)) && span.start == *at)
    });
    if !same_public || !listed {
        return Err(NOT_PLACED.into());
    }
    Ok(Placed {
        body: placed,
        whole_body,
    })
}

#[cfg(test)]
mod tests;
