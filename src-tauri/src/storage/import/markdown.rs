//! Rewrites the links and pictures in a pack's text. Everything else keeps
//! its bytes, so Markdown the editor can't show still survives.

use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};

use super::fields::Rewrite;
use super::vault::convert::{destination, merged, percent_decode};
use crate::storage::links::{LINK_PREFIX, looks_like_uuid};

/// The most characters of a link's words that a note repeats.
const LABEL: usize = 80;

enum Target {
    Keep,
    To(String),
    /// Only the words stay.
    Words,
    /// A picture on the internet becomes an ordinary link to it.
    Link,
}

struct Open {
    span: Range<usize>,
    kind: LinkType,
    dest: String,
    image: bool,
    /// Where the last thing inside the label ends.
    inner: usize,
}

fn starts_with(text: &str, prefix: &str) -> bool {
    text.get(..prefix.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
}

/// The start of a link's words, enough to recognise it by. Links can sit
/// inside each other, so a pack could make every label nearly the whole text.
fn brief(words: &str) -> String {
    match words.char_indices().nth(LABEL) {
        Some((end, _)) => format!("{}…", &words[..end]),
        None => words.to_owned(),
    }
}

fn target(dest: &str, image: bool, words: &str, to: &mut Rewrite<'_>) -> Target {
    if starts_with(dest, "cf://") {
        let id = dest.get(LINK_PREFIX.len()..).unwrap_or_default();
        if !starts_with(dest, LINK_PREFIX) || !looks_like_uuid(id) {
            return Target::Words;
        }
        return match to.page(id) {
            Some(id) => Target::To(format!("{LINK_PREFIX}{id}")),
            None => {
                to.note(format!(
                    "The words “{}” stay as plain text: the page they link to is left out.",
                    brief(words)
                ));
                Target::Words
            }
        };
    }
    if starts_with(dest, "https://") || starts_with(dest, "http://") {
        if image && to.import {
            to.note(format!("A picture on the internet became a link: {dest}"));
            return Target::Link;
        }
        return Target::Keep;
    }
    if dest.is_empty() || dest.starts_with('#') || starts_with(dest, "mailto:") {
        return Target::Keep;
    }
    let path = percent_decode(dest);
    if let Some(rest) = path.strip_prefix("assets/") {
        let group = rest.split('/').next().unwrap_or_default();
        if let Some(new) = (to.files)(group, &path) {
            return Target::To(new);
        }
        if to.import {
            to.missing.insert(format!("file {path}"));
        }
    }
    to.note(format!(
        "A link to a file outside the pack became plain text: “{}”.",
        brief(words)
    ));
    Target::Words
}

/// Text that names a place on somebody's computer or network.
fn device_paths(text: &str) -> Vec<Range<usize>> {
    let bytes = text.as_bytes();
    let mut out: Vec<Range<usize>> = Vec::new();
    for (at, _) in text.char_indices() {
        if out.last().is_some_and(|last| at < last.end)
            || at > 0 && (bytes[at - 1].is_ascii_alphanumeric() || b"/\\".contains(&bytes[at - 1]))
        {
            continue;
        }
        let rest = &text[at..];
        let b = rest.as_bytes();
        let found = starts_with(rest, "file:/")
            || b.len() > 2
                && b[0].is_ascii_alphabetic()
                && b[1] == b':'
                && matches!(b[2], b'\\' | b'/')
            || rest.strip_prefix("\\\\").is_some_and(|share| {
                share.split_once('\\').is_some_and(|(host, name)| {
                    !host.is_empty()
                        && host
                            .chars()
                            .all(|c| c.is_alphanumeric() || "-_.".contains(c))
                        && name.starts_with(|c: char| c.is_alphanumeric())
                })
            })
            || ["/Users/", "/home/", "/Volumes/", "/mnt/", "/media/"]
                .iter()
                .any(|p| {
                    rest.strip_prefix(p)
                        .is_some_and(|r| r.starts_with(|c: char| c.is_alphanumeric()))
                });
        if found {
            // Folder names have spaces, so only a line end or a closing mark
            // is sure to end the path.
            let len = rest
                .find(['"', '<', '>', '|', '`', ')', ']', '\n', '\r'])
                .unwrap_or(rest.len());
            // In a table, the backslash before a line keeps it in its cell.
            let len = match &rest[..len] {
                path if rest[len..].starts_with('|') => path.trim_end_matches('\\').len(),
                _ => len,
            };
            out.push(at..at + len);
        }
    }
    out
}

/// Whether a span touches none of these, which are in order and apart.
fn free(span: &Range<usize>, taken: &[Range<usize>]) -> bool {
    let next = taken.partition_point(|other| other.end <= span.start);
    taken.get(next).is_none_or(|other| span.end <= other.start)
}

pub(super) fn rewrite(text: &str, to: &mut Rewrite<'_>) -> String {
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    if text.contains(['[', '<', ':']) {
        links(text, to, &mut edits);
    }
    let spans = |edits: &[(Range<usize>, String)]| {
        merged(edits.iter().map(|(span, _)| span.clone()).collect())
    };
    let taken = spans(&edits);

    // Links in code, HTML or broken Markdown still hold an ID.
    let lower = text.to_ascii_lowercase();
    let mut word_end = 0;
    for (at, _) in lower.match_indices("cf://") {
        let id = text
            .get(at + LINK_PREFIX.len()..at + LINK_PREFIX.len() + 36)
            .filter(|id| lower[at..].starts_with(LINK_PREFIX) && looks_like_uuid(id));
        let end = match id {
            Some(_) => at + LINK_PREFIX.len() + 36,
            None => {
                // One word can hold many of these. They all end where it does.
                if at >= word_end {
                    word_end = text[at..]
                        .find(|c: char| c.is_whitespace() || "\"'<>)]`".contains(c))
                        .map_or(text.len(), |len| at + len);
                }
                word_end
            }
        };
        if !free(&(at..end), &taken) {
            continue;
        }
        let new = id
            .and_then(|id| to.page(id))
            .map_or_else(|| "#".to_owned(), |id| format!("{LINK_PREFIX}{id}"));
        edits.push((at..end, new));
    }
    if !to.import {
        let taken = spans(&edits);
        for span in device_paths(text) {
            if free(&span, &taken) {
                edits.push((span, "(file path removed)".into()));
                to.note("Removed a file path on this computer from the text.");
            }
        }
    }
    edits.sort_by_key(|(span, _)| (span.start, span.end));

    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for (span, new) in edits {
        if span.start < from {
            continue;
        }
        out.push_str(&text[from..span.start]);
        out.push_str(&new);
        from = span.end;
    }
    out.push_str(&text[from..]);
    out
}

fn links(text: &str, to: &mut Rewrite<'_>, edits: &mut Vec<(Range<usize>, String)>) {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS;
    let parser = Parser::new_ext(text, options);
    let definitions: Vec<(String, Range<usize>)> = parser
        .reference_definitions()
        .iter()
        .map(|(_, def)| (def.dest.to_string(), def.span.clone()))
        .collect();
    for (dest, span) in definitions {
        let at = text[span.clone()].find(&dest).map(|n| span.start + n);
        match (target(&dest, false, &dest, to), at) {
            (Target::Keep | Target::Link, _) => {}
            (Target::To(new), Some(at)) => edits.push((at..at + dest.len(), new)),
            _ => edits.push((span, String::new())),
        }
    }
    let mut open: Vec<Open> = Vec::new();
    for (event, span) in parser.into_offset_iter() {
        match event {
            Event::Start(
                ref tag @ (Tag::Link {
                    link_type,
                    ref dest_url,
                    ..
                }
                | Tag::Image {
                    link_type,
                    ref dest_url,
                    ..
                }),
            ) => {
                let image = matches!(tag, Tag::Image { .. });
                open.push(Open {
                    inner: span.start + 1 + usize::from(image),
                    span,
                    kind: link_type,
                    dest: dest_url.to_string(),
                    image,
                });
            }
            Event::End(TagEnd::Link | TagEnd::Image) => {
                let Some(link) = open.pop() else { continue };
                if let Some(parent) = open.last_mut() {
                    parent.inner = parent.inner.max(link.span.end);
                }
                finish(text, link, to, edits);
            }
            _ => {
                if let Some(link) = open.last_mut() {
                    link.inner = link.inner.max(span.end);
                }
            }
        }
    }
}

fn finish(text: &str, link: Open, to: &mut Rewrite<'_>, edits: &mut Vec<(Range<usize>, String)>) {
    let Open {
        span,
        kind,
        dest,
        image,
        inner,
    } = link;
    if kind != LinkType::Inline {
        // Definitions were handled above. Only a remote picture is left.
        let reference = matches!(
            kind,
            LinkType::Reference | LinkType::Collapsed | LinkType::Shortcut
        );
        if reference && image && matches!(target(&dest, true, &dest, to), Target::Link) {
            edits.push((span.start..span.start + 1, String::new()));
        }
        return;
    }
    let label = span.start + 1 + usize::from(image);
    let Some(place) = destination(text, inner, span.end) else {
        return;
    };
    let close = inner + text[inner..span.end].find("](").unwrap_or(0);
    let words = text.get(label..close).unwrap_or_default();
    match target(&dest, image, words, to) {
        Target::Keep => {}
        Target::To(new) => edits.push((place, new)),
        Target::Words => {
            edits.push((span.start..label, String::new()));
            edits.push((close..span.end, String::new()));
        }
        Target::Link => {
            // A link needs words to click.
            let start = if words.trim().is_empty() {
                format!("[{}", dest.replace(['[', ']'], ""))
            } else {
                "[".to_owned()
            };
            edits.push((span.start..label, start));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const A: &str = "11111111-2222-3333-4444-555555555555";
    const B: &str = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const OUT: &str = "99999999-2222-3333-4444-555555555555";

    fn run(text: &str, import: bool) -> (String, Vec<String>, Vec<String>) {
        let pages = HashMap::from([(A.to_owned(), Some(B.to_owned())), (OUT.to_owned(), None)]);
        let mut files = |_: &str, path: &str| {
            (path == "assets/images/old name.png").then(|| "assets/images/new.png".to_owned())
        };
        let mut to = Rewrite::new(&pages, &mut files, import);
        let out = rewrite(text, &mut to);
        (
            out,
            to.notes.into_iter().collect(),
            to.missing.into_iter().collect(),
        )
    }

    #[test]
    fn links_follow_their_page_or_become_words() {
        for (from, to) in [
            (
                format!("See [Dara [x]](cf://element/{A}) now"),
                format!("See [Dara [x]](cf://element/{B}) now"),
            ),
            (
                format!("[Dara](CF://element/{})", A.to_uppercase()),
                format!("[Dara](cf://element/{B})"),
            ),
            (
                format!("a [**Bold** one](cf://element/{OUT} \"t\") b"),
                "a **Bold** one b".into(),
            ),
            (
                format!("`cf://element/{OUT}` <cf://element/{A}>"),
                format!("`#` <cf://element/{B}>"),
            ),
            (
                format!("[x][y]\n\n[y]: cf://element/{A}\n"),
                format!("[x][y]\n\n[y]: cf://element/{B}\n"),
            ),
            (
                format!("> the [old\n> inn](\n> cf://element/{A}) x"),
                format!("> the [old\n> inn](\n> cf://element/{B}) x"),
            ),
            (
                format!("> - [old inn](\n>   <cf://element/{A}>\n>   \"t\") x"),
                format!("> - [old inn](\n>   cf://element/{B}\n>   \"t\") x"),
            ),
            (
                format!("> the [old\n> inn](\n> cf://element/{OUT}) x"),
                "> the old\n> inn x".into(),
            ),
            (
                "![p](<assets/images/old name.png>) ![p](assets/images/old%20name.png)".into(),
                "![p](assets/images/new.png) ![p](assets/images/new.png)".into(),
            ),
            ("| a |\n|---|\n| [w](https://x.y) |".into(), String::new()),
            (
                "%%hidden%% ==kept== [[Wiki]] $x$ \\[no\\]\r\n".into(),
                String::new(),
            ),
        ] {
            let want = if to.is_empty() { from.clone() } else { to };
            assert_eq!(run(&from, false).0, want);
        }
    }

    #[test]
    fn an_export_removes_paths_on_this_computer() {
        for text in [
            "Notes in C:\\Users\\Sam Smith\\secret.txt",
            "[map](file:///C:/Users/Sam/map.png)",
            "![x](../Sam/map.png)",
            "<img src=\"/home/Sam/x.png\">",
            "\\\\nas\\Sam\\x",
            "[a]\n\n[a]: /Users/Sam/x\n",
        ] {
            let (out, notes, _) = run(text, false);
            assert!(!out.contains("Sam"), "{out}");
            assert!(!notes.is_empty(), "{text}");
        }
        let kept = "1:/2 either/or https://site.example/home/x a\\b 10:30";
        assert_eq!(run(kept, false).0, kept);
    }

    #[test]
    fn a_table_keeps_its_rows_and_cells() {
        let table = format!(
            "| d6 | Result |\n|---|---|\n| 1-3 | [Dara \\| Vex](cf://element/{A}) finds `2d4` |\n\
             | 4 | [Gone \\| away](cf://element/{OUT}) |\n\
             | 5-6 | C:\\Users\\Sam\\x \\| kept |\n| 7 | C:\\Users\\Sam\\y\\| kept |\n"
        );
        assert_eq!(
            run(&table, false).0,
            format!(
                "| d6 | Result |\n|---|---|\n| 1-3 | [Dara \\| Vex](cf://element/{B}) finds `2d4` |\n\
                 | 4 | Gone \\| away |\n\
                 | 5-6 | (file path removed)\\| kept |\n| 7 | (file path removed)\\| kept |\n"
            )
        );
    }

    /// Each label holds all the ones inside it. Kept whole, they need memory
    /// for the square of the depth: 48 MB for this text, 90 GB for a full page.
    #[test]
    fn pictures_inside_pictures_stay_small_in_the_notes() {
        let deep = 4000;
        let text = format!("{}{}", "![é".repeat(deep), "](x)".repeat(deep));
        for import in [true, false] {
            let (out, notes, _) = run(&text, import);
            assert_eq!(out, "é".repeat(deep));
            assert!(notes.iter().map(String::len).sum::<usize>() < 100_000);
            assert!(notes.iter().any(|note| note.contains("…”")));
        }
        let (_, notes, _) = run("[Notes for the GM](file:///C:/notes.txt)", true);
        assert!(notes[0].contains("“Notes for the GM”"), "{notes:?}");
    }

    /// A pack page holds up to 1 MiB of these. Comparing each with all the
    /// others, or reading each to the end of the text, takes minutes.
    #[test]
    fn a_page_full_of_loose_links_is_checked_quickly() {
        let (n, start) = (100_000, std::time::Instant::now());
        assert_eq!(run(&"cf://x ".repeat(n), true).0, "# ".repeat(n));
        assert_eq!(run(&"cf://x".repeat(n), true).0, "#");
        // One address holds them all, so none of them is loose.
        let address = format!("[a]: {}\n\n[a]", "cf://x".repeat(n));
        assert_eq!(run(&address, true).0.trim(), "[a]");
        let paths = "C:\\a\n".repeat(n);
        assert_eq!(run(&paths, false).0, "(file path removed)\n".repeat(n));
        assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    }

    #[test]
    fn an_import_fetches_nothing_and_reports_what_is_missing() {
        let (out, notes, missing) = run(
            "![](https://e.example/a.png) ![b](http://e.example/b)",
            true,
        );
        assert_eq!(
            out,
            "[https://e.example/a.png](https://e.example/a.png) [b](http://e.example/b)"
        );
        assert_eq!((notes.len(), missing.len()), (2, 0));
        let (out, _, missing) = run(
            &format!("[x](cf://element/{B}) ![y](assets/images/z.png) [z](javascript:x)"),
            true,
        );
        assert_eq!(out, "x y z");
        assert_eq!(missing.len(), 2);
    }
}
