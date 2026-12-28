//! Turns one note's links into campaign links. Only link and embed spans
//! change. Code, comments, maths, raw HTML and every other byte are copied.

use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};

/// Tags kept per page. A hostile note must not fill the frontmatter.
const MAX_TAGS: usize = 200;

/// One link or embed in a note, as written.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Reference {
    pub span: Range<usize>,
    /// The note or file named, decoded, without its heading.
    pub target: String,
    /// The headings or block after `#`, outermost first.
    pub place: Vec<String>,
    pub label: Option<String>,
    pub embed: bool,
    /// The destination's bytes in an ordinary Markdown link. Its label and
    /// title stay as they are.
    destination: Option<Range<usize>>,
}

impl Reference {
    pub fn raw<'a>(&self, body: &'a str) -> &'a str {
        &body[self.span.clone()]
    }

    /// The last part of the target, as a label for a link without one.
    fn shown(&self) -> &str {
        let last = self.target.rsplit('/').next().unwrap_or(&self.target);
        super::without_note_extension(last)
    }
}

#[derive(Debug, Default)]
pub(super) struct Scan {
    pub references: Vec<Reference>,
    /// `#tags` written in the text, without `#`.
    pub tags: Vec<String>,
    /// Text Obsidian hides, which a shared page would send to players.
    pub comments: bool,
    /// `[label][ref]` links to local files, which stay as written.
    pub reference_links: Vec<String>,
}

/// What a reference becomes.
pub(super) enum Output {
    /// A page's ID.
    Page(String),
    /// A path under `assets/`.
    Picture(String),
}

fn is_external(target: &str) -> bool {
    if target.starts_with("//") {
        return true;
    }
    target.split_once(':').is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    })
}

pub(in crate::storage::import) fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let hex = |b: Option<&u8>| b.and_then(|b| (*b as char).to_digit(16));
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let (Some(high), Some(low)) = (hex(bytes.get(i + 1)), hex(bytes.get(i + 2)))
        {
            out.push((high * 16 + low) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

pub(in crate::storage::import) fn merged(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.sort_by_key(|r| r.start);
    let mut out: Vec<Range<usize>> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match out.last_mut() {
            Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
            _ => out.push(range),
        }
    }
    out
}

/// The merged range holding `at`, if any.
fn covering(ranges: &[Range<usize>], at: usize) -> Option<&Range<usize>> {
    let next = ranges.partition_point(|r| r.start <= at);
    ranges[..next].last().filter(|r| at < r.end)
}

/// `%%` pairs outside code. A block opened at the start of a line and never
/// closed hides the rest of the note.
fn comments(body: &str, code: &[Range<usize>]) -> Vec<Range<usize>> {
    let mut marks = Vec::new();
    let mut from = 0;
    while let Some(found) = body[from..].find("%%") {
        let at = from + found;
        match covering(code, at) {
            Some(range) => from = range.end,
            None => {
                marks.push(at);
                from = at + 2;
            }
        }
    }
    marks
        .chunks(2)
        .filter_map(|pair| match pair {
            [open, close] => Some(*open..close + 2),
            [open] if body[..*open].is_empty() || body[..*open].ends_with('\n') => {
                Some(*open..body.len())
            }
            _ => None,
        })
        .collect()
}

/// The destination of an inline link, given where its label ends.
pub(in crate::storage::import) fn destination(
    body: &str,
    label_end: usize,
    end: usize,
) -> Option<Range<usize>> {
    let rest = body.get(label_end..end)?;
    let open = label_end + rest.find("](")? + 2;
    let bytes = body.as_bytes();
    let mut start = open;
    let mut line = false;
    while start < end {
        match bytes[start] {
            b'\n' | b'\r' => line = true,
            // In a quote, the next line starts with the quote's own mark.
            b'>' if line => {}
            b if b.is_ascii_whitespace() => {}
            _ => break,
        }
        start += 1;
    }
    let angled = bytes.get(start) == Some(&b'<');
    let mut depth = 0usize;
    let mut i = start + usize::from(angled);
    while i < end {
        match bytes[i] {
            b'\\' => i += 1,
            b'>' if angled => return Some(start..i + 1),
            _ if angled => {}
            b'(' => depth += 1,
            b')' if depth == 0 => return Some(start..i),
            b')' => depth -= 1,
            b if b.is_ascii_whitespace() => return Some(start..i),
            _ => {}
        }
        i += 1;
    }
    None
}

struct Open {
    span: Range<usize>,
    link_type: LinkType,
    dest: String,
    image: bool,
    label_end: usize,
}

fn wikilink(body: &str, open: usize) -> Option<Range<usize>> {
    let inner = open + 2;
    let stop = body[inner..].find(['[', ']', '\n', '\r'])? + inner;
    (stop > inner && body[stop..].starts_with("]]")).then_some(inner..stop)
}

fn split_place(target: &str) -> (String, Vec<String>) {
    let (target, place) = target.split_once('#').unwrap_or((target, ""));
    let place = place
        .split('#')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect();
    (target.trim().to_owned(), place)
}

fn is_tag_char(c: char) -> bool {
    c.is_alphanumeric()
        || matches!(c, '_' | '-' | '/')
        // Emoji and other symbols are allowed, punctuation and spaces are not.
        || (!c.is_ascii()
            && !c.is_whitespace()
            && !c.is_control()
            && !matches!(c, '\u{80}'..='\u{bf}' | '\u{2000}'..='\u{206f}' | '\u{3000}'..='\u{303f}' | '\u{ff00}'..='\u{ff0f}'))
}

/// A tag's stored form, or `None` when it is empty or only digits.
pub(super) fn clean_tag(tag: &str) -> Option<String> {
    let tag: String = tag
        .trim()
        .trim_start_matches('#')
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(100)
        .collect();
    let tag = tag.trim().trim_end_matches('/').trim();
    (!tag.is_empty() && !tag.chars().all(|c| c.is_ascii_digit())).then(|| tag.to_owned())
}

/// Adds tags not already present, comparing without case.
pub(super) fn add_tags(into: &mut Vec<String>, more: impl IntoIterator<Item = String>) {
    let mut seen: std::collections::HashSet<String> =
        into.iter().map(|t| t.to_lowercase()).collect();
    for tag in more {
        if into.len() >= MAX_TAGS {
            return;
        }
        if seen.insert(tag.to_lowercase()) {
            into.push(tag);
        }
    }
}

pub(super) fn scan(body: &str) -> Scan {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_MATH
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS;
    let mut out = Scan::default();
    let mut code = Vec::new();
    let mut links: Vec<Open> = Vec::new();
    let mut inline: Vec<(Open, Range<usize>)> = Vec::new();
    for (event, span) in Parser::new_ext(body, options).into_offset_iter() {
        match event {
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                ..
            }) => links.push(Open {
                label_end: span.start + 1,
                span,
                link_type,
                dest: dest_url.into_string(),
                image: false,
            }),
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                ..
            }) => links.push(Open {
                label_end: span.start + 2,
                span,
                link_type,
                dest: dest_url.into_string(),
                image: true,
            }),
            Event::End(TagEnd::Link | TagEnd::Image) => {
                let Some(link) = links.pop() else { continue };
                if let Some(parent) = links.last_mut() {
                    parent.label_end = parent.label_end.max(link.span.end);
                }
                let local = !link.dest.is_empty()
                    && !link.dest.starts_with('#')
                    && !is_external(&link.dest);
                match link.link_type {
                    LinkType::Inline => {
                        if let Some(dest) = destination(body, link.label_end, link.span.end) {
                            inline.push((link, dest));
                        }
                    }
                    LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut if local => {
                        out.reference_links.push(body[link.span].to_owned());
                    }
                    _ => {}
                }
            }
            other => {
                if matches!(
                    other,
                    Event::Code(_)
                        | Event::Html(_)
                        | Event::InlineHtml(_)
                        | Event::InlineMath(_)
                        | Event::DisplayMath(_)
                        | Event::Start(Tag::CodeBlock(_) | Tag::HtmlBlock)
                ) {
                    code.push(span.clone());
                }
                if matches!(other, Event::Html(_) | Event::InlineHtml(_))
                    && body[span.clone()].contains("<!--")
                {
                    out.comments = true;
                }
                if let Some(link) = links.last_mut() {
                    link.label_end = link.label_end.max(span.end);
                }
            }
        }
    }
    let mut protected = merged(code);
    let hidden = comments(body, &protected);
    out.comments |= !hidden.is_empty();
    protected = merged(protected.into_iter().chain(hidden).collect());

    // Ordinary links first, so that a wikilink inside a label or a
    // destination is not converted into a link within a link.
    let mut taken = Vec::new();
    for (link, dest) in inline {
        // Obsidian reads `[[Ivel]](dead)` as a wikilink and some text.
        if covering(&protected, link.span.start).is_some()
            || (!link.image && wikilink(body, link.span.start).is_some())
        {
            continue;
        }
        if link.image {
            taken.push(link.span.clone());
        } else {
            taken.push(link.span.start..link.span.start + 1);
            taken.push(dest.start..link.span.end);
        }
        if is_external(&link.dest) || link.dest.starts_with('#') || link.dest.is_empty() {
            continue;
        }
        let (target, place) = link.dest.split_once('#').unwrap_or((&link.dest, ""));
        let (target, place) = (percent_decode(target), percent_decode(place));
        if target.trim().is_empty() {
            continue;
        }
        out.references.push(Reference {
            target: target.trim().to_owned(),
            place: split_place(&format!("#{place}")).1,
            label: None,
            embed: link.image,
            destination: Some(dest),
            span: link.span,
        });
    }
    let labels: Vec<Range<usize>> = merged(
        out.references
            .iter()
            .filter(|r| !r.embed)
            .map(|r| r.span.clone())
            .collect(),
    );
    let mut taken = merged(taken);

    let mut from = 0;
    let mut wiki = Vec::new();
    while let Some(found) = body[from..].find("[[") {
        let at = from + found;
        if let Some(range) = covering(&protected, at).or_else(|| covering(&taken, at)) {
            from = range.end.max(at + 1);
            continue;
        }
        let slashes = body[..at].bytes().rev().take_while(|b| *b == b'\\').count();
        let Some(inner) = wikilink(body, at).filter(|_| slashes % 2 == 0) else {
            from = at + 1;
            continue;
        };
        from = inner.end + 2;
        let bang = body[..at].ends_with('!')
            && body[..at - 1]
                .bytes()
                .rev()
                .take_while(|b| *b == b'\\')
                .count()
                % 2
                == 0;
        let start = at - usize::from(bang);
        let span = start..from;
        wiki.push(span.clone());
        if !bang && covering(&labels, at).is_some() {
            continue;
        }
        let text = &body[inner];
        let (target, label) = match text.split_once('|') {
            Some((target, label)) => (target.strip_suffix('\\').unwrap_or(target), Some(label)),
            None => (text, None),
        };
        let (target, place) = split_place(target);
        // `[[#Heading]]` stays: the app has no links within a page.
        if target.is_empty() {
            continue;
        }
        out.references.push(Reference {
            span,
            target,
            place,
            label: label.map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()),
            embed: bang,
            destination: None,
        });
    }
    out.references.sort_by_key(|r| r.span.start);

    taken = merged(taken.into_iter().chain(protected).chain(wiki).collect());
    let mut tags = Vec::new();
    let mut at = 0;
    while let Some(found) = body[at..].find('#') {
        let hash = at + found;
        at = hash + 1;
        if let Some(range) = covering(&taken, hash) {
            at = range.end;
            continue;
        }
        if !body[..hash]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || c == '(')
        {
            continue;
        }
        let rest = &body[at..];
        let len = rest.find(|c| !is_tag_char(c)).unwrap_or(rest.len());
        tags.extend(clean_tag(&rest[..len]));
        at += len;
    }
    add_tags(&mut out.tags, tags);
    out
}

fn escape_label(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            // Inside a table the pipe is already escaped.
            '\\' if chars.peek() == Some(&'|') => out.push('\\'),
            '\\' | '[' | ']' | '`' | '*' | '_' | '~' | '<' => {
                out.push('\\');
                out.push(c);
            }
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// `page=3` reads better as `page 3`.
fn place_label(place: &str) -> String {
    match place.strip_prefix("page=") {
        Some(page) => format!("page {page}"),
        None => place.to_owned(),
    }
}

fn written(body: &str, reference: &Reference, output: Output) -> (Range<usize>, String) {
    let (target, picture) = match output {
        Output::Page(id) => (format!("{}{id}", crate::storage::links::LINK_PREFIX), false),
        Output::Picture(path) => (path, reference.embed),
    };
    if let Some(dest) = &reference.destination {
        // An embedded PDF or note becomes an ordinary link: drop the `!`.
        return if reference.embed && !picture {
            let label = &body[reference.span.start + 1..dest.start];
            (reference.span.start..dest.end, format!("{label}{target}"))
        } else {
            (dest.clone(), target)
        };
    }
    let label = if picture {
        // Keep the size with the name: `ivel.png|300`.
        let raw = &body[reference.span.start + 3..reference.span.end - 2];
        let cut = raw.find('|').unwrap_or(raw.len());
        let name = raw[..cut].rfind('/').map_or(0, |i| i + 1);
        escape_label(&raw[name..])
    } else {
        let mut label = reference
            .label
            .clone()
            .unwrap_or_else(|| reference.shown().to_owned());
        if reference.label.is_none() {
            for place in &reference.place {
                label.push_str(" › ");
                label.push_str(&place_label(place));
            }
        }
        escape_label(&label)
    };
    let mark = if picture { "!" } else { "" };
    (reference.span.clone(), format!("{mark}[{label}]({target})"))
}

/// The body with each reference replaced by what `output` says, or left as
/// written when it returns `None`.
pub(super) fn convert(
    body: &str,
    scan: &Scan,
    mut output: impl FnMut(&Reference) -> Option<Output>,
) -> String {
    let mut out = String::with_capacity(body.len());
    let mut edits: Vec<_> = scan
        .references
        .iter()
        .filter_map(|r| output(r).map(|to| written(body, r, to)))
        .collect();
    edits.sort_by_key(|(range, _)| range.start);
    let mut at = 0;
    for (range, text) in edits {
        if range.start < at {
            continue;
        }
        out.push_str(&body[at..range.start]);
        out.push_str(&text);
        at = range.end;
    }
    out.push_str(&body[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "11111111-2222-3333-4444-555555555555";

    fn run(body: &str) -> String {
        let found = scan(body);
        convert(body, &found, |r| {
            if r.target.ends_with(".png") {
                Some(Output::Picture("assets/images/ivel.png".into()))
            } else if r.target.contains("Missing") {
                None
            } else {
                Some(Output::Page(ID.into()))
            }
        })
    }

    #[test]
    fn every_row_of_the_conversion_table() {
        let link = |label: &str| format!("[{label}](cf://element/{ID})");
        for (from, to) in [
            ("[[Ivel]]", link("Ivel")),
            ("[[NPCs/Ivel.md]]", link("Ivel")),
            ("[[Ivel|the harbourmaster]]", link("the harbourmaster")),
            ("[Ivel](NPCs/Ivel.md)", link("Ivel")),
            ("[Ivel](NPCs/Old%20Ivel.md)", link("Ivel")),
            ("[Ivel](<NPCs/Old Ivel.md>)", link("Ivel")),
            ("[Ivel](NPCs/Ivel.md#Debts)", link("Ivel")),
            ("[[Ivel#Debts]]", link("Ivel › Debts")),
            ("[[Ivel#^debt]]", link("Ivel › ^debt")),
            ("[[Ivel#Debts|owed]]", link("owed")),
            ("![[Ivel]]", link("Ivel")),
            ("![[Ivel#Debts]]", link("Ivel › Debts")),
            (
                "![[art/ivel.png|300]]",
                "![ivel.png|300](assets/images/ivel.png)".into(),
            ),
            (
                "![a face](art/ivel.png)",
                "![a face](assets/images/ivel.png)".into(),
            ),
            ("![[Handbook.pdf#page=3]]", link("Handbook.pdf › page 3")),
            ("![Rules](Handbook.pdf)", link("Rules")),
            ("[[Дара]]", link("Дара")),
            ("[[宿屋|宿]]", link("宿")),
            ("[[a_b [c]]", "[[a_b [c]]".into()),
            ("[[a_b*c]]", link("a\\_b\\*c")),
        ] {
            assert_eq!(run(from), to, "{from}");
        }
    }

    #[test]
    fn everything_else_is_copied_exactly() {
        for body in [
            "[[#Heading]] and [[#^block]]",
            "[[Missing]] ![[Missing.canvas]]",
            "`[[Ivel]]` and ``[x](Ivel.md)``",
            "```\n[[Ivel]] #tag\n```",
            "    [[Ivel]]",
            "%%[[Ivel]] #secret%%",
            "%%\n[[Ivel]]\n\nnever closed",
            "<!-- [[Ivel]] -->",
            "<div>\n[[Ivel]]\n</div>",
            "$$\n[[Ivel]]\n$$ and $x[[Ivel]]y$",
            "\\[[Ivel]]",
            "[web](https://example.com/a.md) [mail](mailto:a@b.c) [here](#there)",
            "![far](https://example.com/a.png) <https://example.com>",
            "> [!warning] Beware\n> ==glow== note[^1] ^block-id\n\n[^1]: A footnote.",
            "[[]] [[ ]] [[unfinished\n]]",
            "[C](C:\\Windows\\win.ini) [n](//host/share.md)",
        ] {
            assert_eq!(run(body), body, "{body}");
        }
    }

    #[test]
    fn links_in_context_keep_the_bytes_around_them() {
        let link = |label: &str| format!("[{label}](cf://element/{ID})");
        for (from, to) in [
            (
                "| a | b |\r\n|---|---|\r\n| [[Ivel\\|her]] | ![[ivel.png\\|40]] |\r\n",
                format!(
                    "| a | b |\r\n|---|---|\r\n| {} | ![ivel.png\\|40](assets/images/ivel.png) |\r\n",
                    link("her")
                ),
            ),
            (
                "Costs $5, [[Ivel]] owes $6\u{3000}[[Ivel]]",
                format!("Costs $5, {} owes $6\u{3000}{}", link("Ivel"), link("Ivel")),
            ),
            (
                "[Ivel](Ivel.md \"her title\")",
                format!("[Ivel](cf://element/{ID} \"her title\")"),
            ),
            ("[[Ivel]](dead)", format!("{}(dead)", link("Ivel"))),
            (
                "[![[ivel.png]]](Ivel.md)",
                format!("[![ivel.png](assets/images/ivel.png)](cf://element/{ID})"),
            ),
            (
                "[see `](` this](Ivel.md)",
                format!("[see `](` this](cf://element/{ID})"),
            ),
            ("[[[Ivel]]]", format!("[{}]", link("Ivel"))),
            ("\\![[Ivel]]", format!("\\!{}", link("Ivel"))),
            (
                "> [her\n> name](Ivel.md)",
                format!("> [her\n> name](cf://element/{ID})"),
            ),
            (
                "> > [her name](\r\n> > Ivel.md\r\n> > \"title\") x",
                format!("> > [her name](\r\n> > cf://element/{ID}\r\n> > \"title\") x"),
            ),
        ] {
            assert_eq!(run(from), to, "{from}");
        }
    }

    #[test]
    fn tags_come_from_visible_text_only() {
        let tags = |body: &str| scan(body).tags;
        assert_eq!(
            tags(
                "#harbour text #npc/dock (#port) #Harbour\n# Heading\n#1984 #y1984 #порт #🐉 a#b #end."
            ),
            ["harbour", "npc/dock", "port", "y1984", "порт", "🐉", "end"]
        );
        assert!(tags("`#a` %%#traitor%% <!-- #b --> [[Ivel#Debts]] [x](y.md#z) &#35;x").is_empty());
        let many: String = (0..5000).map(|i| format!("#t{i} ")).collect();
        assert_eq!(tags(&many).len(), MAX_TAGS);
    }

    #[test]
    fn hidden_text_is_noticed_and_hostile_input_stays_linear() {
        for hidden in ["%%x%%", "a <!-- x --> b", "%%\nrest"] {
            assert!(scan(hidden).comments, "{hidden}");
        }
        for visible in ["100%% sure", "`%%x%%`", "plain"] {
            assert!(!scan(visible).comments, "{visible}");
        }
        assert_eq!(scan("[a][b]\n\n[b]: Ivel.md").reference_links, ["[a][b]"]);
        for body in [
            "[[".repeat(200_000),
            "[[a]]".repeat(50_000),
            "%%".repeat(100_001),
            "](".repeat(100_000),
            "#".repeat(200_000),
            ">".repeat(20_000),
        ] {
            run(&body);
        }
    }
}
