//! Roll20 keeps handout and bio text as HTML. Campaign bodies are Markdown,
//! so this turns the small set of tags Roll20's editor writes into the
//! Markdown the app's editor round-trips. Anything it does not know is
//! unwrapped to its text instead of dropped.

/// What a link in the source becomes.
pub(super) enum Link {
    /// Keep the link, pointing here.
    To(String),
    /// Keep only the link's text (a dice macro, a dead journal reference).
    TextOnly,
}

enum Node {
    Text(String),
    Element {
        name: String,
        attrs: Vec<(String, String)>,
        children: Vec<Node>,
    },
}

const VOID: [&str; 8] = ["br", "hr", "img", "input", "meta", "link", "col", "wbr"];
const SKIPPED: [&str; 3] = ["script", "style", "head"];
const BLOCKS: [&str; 21] = [
    "p",
    "div",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "blockquote",
    "pre",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "hr",
    "section",
    "article",
];

/// Converts an HTML fragment to Markdown. `link` decides what each `href`
/// becomes. The result has no trailing newline and is empty for empty input.
pub(super) fn to_markdown(html: &str, link: &dyn Fn(&str) -> Link) -> String {
    let nodes = parse(html);
    let mut blocks = Vec::new();
    render_blocks(&nodes, link, &mut blocks);
    blocks.join("\n\n")
}

// ---- Parsing ------------------------------------------------------------------

fn parse(html: &str) -> Vec<Node> {
    // An open-element stack; the root is a nameless frame.
    let mut stack: Stack = vec![(String::new(), Vec::new(), Vec::new())];
    let mut rest = html;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            push_text(&mut stack, rest);
            break;
        };
        push_text(&mut stack, &rest[..lt]);
        rest = &rest[lt..];
        if let Some(after) = rest.strip_prefix("<!--") {
            rest = after.find("-->").map_or("", |end| &after[end + 3..]);
            continue;
        }
        let Some(gt) = tag_end(rest) else {
            // A stray "<" in running text.
            push_text(&mut stack, "<");
            rest = &rest[1..];
            continue;
        };
        let inner = &rest[1..gt];
        rest = &rest[gt + 1..];
        if let Some(name) = inner.strip_prefix('/') {
            close(&mut stack, &name.trim().to_ascii_lowercase());
            continue;
        }
        if inner.starts_with(['!', '?']) {
            continue;
        }
        let (name, attrs) = tag(inner.trim_end_matches('/'));
        if SKIPPED.contains(&name.as_str()) {
            let end = format!("</{name}");
            let lower = rest.to_ascii_lowercase();
            rest = match lower.find(&end) {
                Some(at) => rest[at..].find('>').map_or("", |gt| &rest[at + gt + 1..]),
                None => "",
            };
            continue;
        }
        // A new block ends an open paragraph; a new item ends the last one.
        if BLOCKS.contains(&name.as_str()) {
            close_if_open(&mut stack, "p");
        }
        if name == "li" {
            close_within(&mut stack, "li", &["ul", "ol"]);
        }
        if name == "tr" {
            close_within(&mut stack, "tr", &["table"]);
        }
        if name == "td" || name == "th" {
            close_within(&mut stack, "td", &["tr", "table"]);
            close_within(&mut stack, "th", &["tr", "table"]);
        }
        if VOID.contains(&name.as_str()) || inner.ends_with('/') {
            let node = Node::Element {
                name,
                attrs,
                children: Vec::new(),
            };
            stack.last_mut().expect("root frame").2.push(node);
        } else {
            stack.push((name, attrs, Vec::new()));
        }
    }
    while stack.len() > 1 {
        pop(&mut stack);
    }
    stack.pop().expect("root frame").2
}

/// Index of the `>` that ends the tag starting at `s[0] == '<'`, or `None`
/// when this is not a tag. Quoted attribute values may contain `>`.
fn tag_end(s: &str) -> Option<usize> {
    let next = s[1..].chars().next()?;
    if !(next.is_ascii_alphabetic() || next == '/' || next == '!' || next == '?') {
        return None;
    }
    let mut quote: Option<char> = None;
    for (i, ch) in s.char_indices().skip(1) {
        match (quote, ch) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(ch),
            (None, '>') => return Some(i),
            (None, '<') => return None,
            (None, _) => {}
        }
    }
    None
}

fn tag(inner: &str) -> (String, Vec<(String, String)>) {
    let inner = inner.trim();
    let split = inner
        .find(|c: char| c.is_whitespace())
        .unwrap_or(inner.len());
    let name = inner[..split].to_ascii_lowercase();
    let mut attrs = Vec::new();
    let mut rest = inner[split..].trim_start();
    while !rest.is_empty() {
        let key_end = rest
            .find(|c: char| c == '=' || c.is_whitespace())
            .unwrap_or(rest.len());
        let key = rest[..key_end].to_ascii_lowercase();
        rest = rest[key_end..].trim_start();
        let mut value = String::new();
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            match after.chars().next() {
                Some(q @ ('"' | '\'')) => {
                    let body = &after[1..];
                    let end = body.find(q).unwrap_or(body.len());
                    value = decode_entities(&body[..end]);
                    rest = body.get(end + 1..).unwrap_or("");
                }
                _ => {
                    let end = after
                        .find(|c: char| c.is_whitespace())
                        .unwrap_or(after.len());
                    value = decode_entities(&after[..end]);
                    rest = &after[end..];
                }
            }
        }
        if !key.is_empty() {
            attrs.push((key, value));
        }
        rest = rest.trim_start();
    }
    (name, attrs)
}

/// Open elements, innermost last: name, attributes, children so far.
type Stack = Vec<(String, Vec<(String, String)>, Vec<Node>)>;

fn push_text(stack: &mut Stack, raw: &str) {
    if raw.is_empty() {
        return;
    }
    let text = decode_entities(raw);
    stack
        .last_mut()
        .expect("root frame")
        .2
        .push(Node::Text(text));
}

fn pop(stack: &mut Stack) {
    if stack.len() < 2 {
        return;
    }
    let (name, attrs, children) = stack.pop().expect("checked length");
    stack
        .last_mut()
        .expect("parent frame")
        .2
        .push(Node::Element {
            name,
            attrs,
            children,
        });
}

/// Closes the nearest open `name`, and everything opened inside it. A close
/// tag with no matching open tag is ignored.
fn close(stack: &mut Stack, name: &str) {
    if let Some(at) = stack.iter().rposition(|frame| frame.0 == name) {
        while stack.len() > at {
            pop(stack);
        }
    }
}

fn close_if_open(stack: &mut Stack, name: &str) {
    if stack.last().is_some_and(|frame| frame.0 == name) {
        pop(stack);
    }
}

/// Closes an open `name` unless one of `barriers` was opened after it.
fn close_within(stack: &mut Stack, name: &str, barriers: &[&str]) {
    for at in (1..stack.len()).rev() {
        if barriers.contains(&stack[at].0.as_str()) {
            return;
        }
        if stack[at].0 == name {
            while stack.len() > at {
                pop(stack);
            }
            return;
        }
    }
}

fn decode_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_owned();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let end = rest[1..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '#'))
            .map(|i| i + 1);
        let decoded = match end {
            Some(end) if rest[end..].starts_with(';') => {
                entity(&rest[1..end]).map(|c| (c, end + 1))
            }
            _ => None,
        };
        match decoded {
            Some((text, used)) => {
                out.push_str(&text);
                rest = &rest[used..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn entity(name: &str) -> Option<String> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(code)
            .filter(|c| *c != '\0')
            .map(String::from);
    }
    let text = match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => "\u{a0}",
        "mdash" => "—",
        "ndash" => "–",
        "hellip" => "…",
        "lsquo" => "‘",
        "rsquo" => "’",
        "ldquo" => "“",
        "rdquo" => "”",
        "bull" => "•",
        "middot" => "·",
        "times" => "×",
        "divide" => "÷",
        "minus" => "−",
        "deg" => "°",
        "frac12" => "½",
        "frac14" => "¼",
        "frac34" => "¾",
        "copy" => "©",
        "reg" => "®",
        "trade" => "™",
        "eacute" => "é",
        "egrave" => "è",
        "aacute" => "á",
        "agrave" => "à",
        "ouml" => "ö",
        "uuml" => "ü",
        "auml" => "ä",
        "ntilde" => "ñ",
        "ccedil" => "ç",
        "shy" => "",
        _ => return None,
    };
    Some(text.to_owned())
}

// ---- Rendering ----------------------------------------------------------------

fn is_block(node: &Node) -> bool {
    matches!(node, Node::Element { name, .. } if BLOCKS.contains(&name.as_str()))
}

fn render_blocks(nodes: &[Node], link: &dyn Fn(&str) -> Link, out: &mut Vec<String>) {
    let mut run: Vec<&Node> = Vec::new();
    for node in nodes {
        if is_block(node) {
            flush_run(&mut run, link, out);
            block(node, link, out);
        } else if contains_block(node) {
            // A span or link wrapped around paragraphs: keep the paragraphs.
            flush_run(&mut run, link, out);
            if let Node::Element { children, .. } = node {
                render_blocks(children, link, out);
            }
        } else {
            run.push(node);
        }
    }
    flush_run(&mut run, link, out);
}

fn contains_block(node: &Node) -> bool {
    match node {
        Node::Text(_) => false,
        Node::Element { children, .. } => children.iter().any(|c| is_block(c) || contains_block(c)),
    }
}

fn flush_run(run: &mut Vec<&Node>, link: &dyn Fn(&str) -> Link, out: &mut Vec<String>) {
    let mut text = String::new();
    for node in run.drain(..) {
        inline(node, link, Marks::default(), &mut text);
    }
    paragraphs(&text, out);
}

/// Inline text uses `\n` only for a `<br>`. Two in a row end the paragraph;
/// one becomes a hard break.
fn paragraphs(text: &str, out: &mut Vec<String>) {
    for part in tidy_breaks(text).split("\n\n") {
        let lines: Vec<String> = part
            .split('\n')
            .map(|line| guard_line_start(line.trim()))
            .filter(|line| !line.is_empty())
            .collect();
        if !lines.is_empty() {
            out.push(lines.join("\\\n"));
        }
    }
}

/// Collapses runs of breaks (ignoring the spaces between them) to at most
/// a paragraph break.
fn tidy_breaks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut breaks = 0;
    let mut pending_space = false;
    for ch in text.chars() {
        match ch {
            '\n' => breaks += 1,
            ' ' if breaks > 0 => {}
            ' ' => pending_space = true,
            _ => {
                if breaks > 0 {
                    out.push_str(if breaks > 1 { "\n\n" } else { "\n" });
                } else if pending_space {
                    out.push(' ');
                }
                breaks = 0;
                pending_space = false;
                out.push(ch);
            }
        }
    }
    out
}

/// Text that would start a heading, list, quote or rule is escaped so it
/// stays a paragraph.
fn guard_line_start(line: &str) -> String {
    let first = line.chars().next();
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    let ordered = digits > 0
        && digits < 10
        && matches!(line[digits..].chars().next(), Some('.' | ')'))
        && line[digits + 1..].starts_with([' ', '\t']);
    let marker = matches!(first, Some('#' | '>'))
        || (matches!(first, Some('-' | '+')) && line[1..].starts_with([' ', '\t']))
        || line == "-"
        || line == "+"
        || is_rule(line)
        || line.starts_with('=');
    if ordered {
        format!("{}\\{}", &line[..digits], &line[digits..])
    } else if marker {
        format!("\\{line}")
    } else {
        line.to_owned()
    }
}

fn is_rule(line: &str) -> bool {
    let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    compact.len() >= 3 && (compact.chars().all(|c| c == '-') || compact.chars().all(|c| c == '_'))
}

fn block(node: &Node, link: &dyn Fn(&str) -> Link, out: &mut Vec<String>) {
    let Node::Element { name, children, .. } = node else {
        return;
    };
    match name.as_str() {
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            let text = one_line(children, link);
            if text.is_empty() {
                return;
            }
            // A Roll20 title must not open the section players are sent.
            if is_reserved_heading(&text) {
                out.push(format!("**{text}**"));
                return;
            }
            // The element's own name is the page title; start below it.
            let level = name[1..].parse::<usize>().unwrap_or(2).max(2);
            out.push(format!("{} {text}", "#".repeat(level)));
        }
        "hr" => out.push("---".into()),
        "blockquote" => {
            let mut inner = Vec::new();
            render_blocks(children, link, &mut inner);
            if !inner.is_empty() {
                let quoted: Vec<String> = inner
                    .join("\n\n")
                    .lines()
                    .map(|line| {
                        if line.is_empty() {
                            ">".to_owned()
                        } else {
                            format!("> {line}")
                        }
                    })
                    .collect();
                out.push(quoted.join("\n"));
            }
        }
        "ul" | "ol" => {
            let mut items = Vec::new();
            let mut number = 0;
            for child in children {
                let Node::Element {
                    name: tag,
                    children: content,
                    ..
                } = child
                else {
                    continue;
                };
                let mut inner = Vec::new();
                if tag == "li" {
                    render_blocks(content, link, &mut inner);
                } else {
                    // A nested list written straight into the list.
                    render_blocks(std::slice::from_ref(child), link, &mut inner);
                }
                if inner.is_empty() {
                    continue;
                }
                number += 1;
                let marker = if name == "ol" {
                    format!("{number}. ")
                } else {
                    "- ".to_owned()
                };
                let indent = " ".repeat(marker.len());
                let text = inner.join("\n\n");
                let mut lines = text.lines();
                let mut item = format!("{marker}{}", lines.next().unwrap_or_default());
                for line in lines {
                    item.push('\n');
                    if !line.is_empty() {
                        item.push_str(&indent);
                        item.push_str(line);
                    }
                }
                items.push(item);
            }
            if !items.is_empty() {
                out.push(items.join("\n"));
            }
        }
        "pre" => {
            let mut text = String::new();
            raw_text(children, &mut text);
            let text = text.trim_matches('\n');
            if !text.trim().is_empty() {
                let fence = if text.contains("```") { "~~~~" } else { "```" };
                out.push(format!("{fence}\n{text}\n{fence}"));
            }
        }
        "table" => table(children, link, out),
        // Rows met outside a table, and plain containers.
        _ => render_blocks(children, link, out),
    }
}

fn is_reserved_heading(text: &str) -> bool {
    let plain: String = text
        .chars()
        .filter(|c| !matches!(c, '*' | '_' | '\\'))
        .collect();
    let t = plain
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

fn table(children: &[Node], link: &dyn Fn(&str) -> Link, out: &mut Vec<String>) {
    let mut rows: Vec<(bool, Vec<String>)> = Vec::new();
    collect_rows(children, link, false, &mut rows);
    rows.retain(|(_, cells)| cells.iter().any(|c| !c.is_empty()));
    let width = rows.iter().map(|(_, cells)| cells.len()).max().unwrap_or(0);
    if width == 0 {
        return;
    }
    let line = |cells: &[String]| {
        let mut padded: Vec<&str> = cells.iter().map(String::as_str).collect();
        padded.resize(width, "");
        format!("| {} |", padded.join(" | "))
    };
    let mut lines = Vec::new();
    // GitHub tables need a header row; without one the first row stands in.
    let body = if rows[0].0 || rows.len() > 1 {
        lines.push(line(&rows[0].1));
        &rows[1..]
    } else {
        lines.push(line(&[]));
        &rows[..]
    };
    lines.push(format!("|{}", " --- |".repeat(width)));
    for (_, cells) in body {
        lines.push(line(cells));
    }
    out.push(lines.join("\n"));
}

fn collect_rows(
    nodes: &[Node],
    link: &dyn Fn(&str) -> Link,
    in_head: bool,
    rows: &mut Vec<(bool, Vec<String>)>,
) {
    for node in nodes {
        let Node::Element { name, children, .. } = node else {
            continue;
        };
        match name.as_str() {
            "thead" => collect_rows(children, link, true, rows),
            "tbody" | "tfoot" => collect_rows(children, link, false, rows),
            "tr" => {
                let mut header = in_head;
                let mut cells = Vec::new();
                for cell in children {
                    let Node::Element {
                        name: tag,
                        children: content,
                        ..
                    } = cell
                    else {
                        continue;
                    };
                    if tag != "td" && tag != "th" {
                        continue;
                    }
                    header |= tag == "th";
                    cells.push(one_line(content, link).replace('|', "\\|"));
                }
                rows.push((header, cells));
            }
            _ => {}
        }
    }
}

/// Everything under `nodes` as one line of inline Markdown.
fn one_line(nodes: &[Node], link: &dyn Fn(&str) -> Link) -> String {
    let mut text = String::new();
    for node in nodes {
        inline(node, link, Marks::default(), &mut text);
    }
    tidy_breaks(&text)
        .split('\n')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn raw_text(nodes: &[Node], out: &mut String) {
    for node in nodes {
        match node {
            Node::Text(text) => out.push_str(text),
            Node::Element { name, children, .. } => {
                if name == "br" {
                    out.push('\n');
                }
                raw_text(children, out);
            }
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Marks {
    bold: bool,
    italic: bool,
}

fn inline(node: &Node, link: &dyn Fn(&str) -> Link, marks: Marks, out: &mut String) {
    match node {
        Node::Text(text) => push_inline_text(text, out),
        Node::Element {
            name,
            attrs,
            children,
        } => {
            let attr = |key: &str| {
                attrs
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.as_str())
            };
            let nested = |marks: Marks| {
                let mut inner = String::new();
                for child in children {
                    inline(child, link, marks, &mut inner);
                }
                inner
            };
            match name.as_str() {
                "br" => out.push('\n'),
                "strong" | "b" if !marks.bold => wrap(
                    &nested(Marks {
                        bold: true,
                        ..marks
                    }),
                    "**",
                    out,
                ),
                "em" | "i" if !marks.italic => wrap(
                    &nested(Marks {
                        italic: true,
                        ..marks
                    }),
                    "*",
                    out,
                ),
                "code" | "kbd" | "samp" => {
                    let mut text = String::new();
                    raw_text(children, &mut text);
                    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                    if !text.is_empty() {
                        push_gap(out);
                        if text.contains('`') {
                            out.push_str(&format!("`` {text} ``"));
                        } else {
                            out.push_str(&format!("`{text}`"));
                        }
                    }
                }
                "a" => {
                    let inner = nested(marks);
                    let label = inner.trim_matches([' ', '\n']);
                    if label.is_empty() {
                        return;
                    }
                    if inner.starts_with([' ', '\n']) {
                        push_gap(out);
                    }
                    match attr("href").map(|href| link(href.trim())) {
                        Some(Link::To(target)) if !label.contains('\n') => {
                            out.push_str(&format!("[{label}]({})", safe_url(&target)));
                        }
                        _ => out.push_str(label),
                    }
                    if inner.ends_with([' ', '\n']) {
                        out.push(' ');
                    }
                }
                "img" => {
                    // The editor has no inline pictures; keep a way to reach it.
                    if let Some(src) = attr("src").filter(|src| src.starts_with("http")) {
                        let alt = attr("alt").map(str::trim).filter(|alt| !alt.is_empty());
                        let mut label = String::new();
                        push_inline_text(alt.unwrap_or("image"), &mut label);
                        out.push_str(&format!("[{label}]({})", safe_url(src)));
                    }
                }
                _ => out.push_str(&nested(marks)),
            }
        }
    }
}

/// Markdown emphasis cannot start or end with a space, so the spaces move
/// outside the markers. A break inside stays a break.
fn wrap(inner: &str, mark: &str, out: &mut String) {
    for (i, line) in inner.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        let core = line.trim_matches(' ');
        if core.is_empty() {
            if !line.is_empty() {
                push_gap(out);
            }
            continue;
        }
        if line.starts_with(' ') {
            push_gap(out);
        }
        out.push_str(mark);
        out.push_str(core);
        out.push_str(mark);
        if line.ends_with(' ') {
            out.push(' ');
        }
    }
}

fn push_gap(out: &mut String) {
    if !out.is_empty() && !out.ends_with([' ', '\n']) {
        out.push(' ');
    }
}

/// Collapses whitespace and escapes the characters Markdown would read as
/// syntax. Only escapes the editor restores are used.
fn push_inline_text(text: &str, out: &mut String) {
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            // Roll20 seeds its text with invisible joiners.
            '\u{2060}' | '\u{200b}' | '\u{feff}' => {}
            c if c.is_whitespace() || c == '\u{a0}' => {
                if !out.is_empty() && !out.ends_with([' ', '\n']) {
                    out.push(' ');
                } else if out.is_empty() {
                    // Keep a leading space so emphasis can tell it was there.
                    out.push(' ');
                }
            }
            '\\' | '`' | '*' | '_' | '[' | ']' | '~' => {
                out.push('\\');
                out.push(ch);
            }
            '<' => out.push_str("&lt;"),
            '&' => {
                // Only a real reference needs encoding.
                let ahead: String = chars.clone().take(12).collect();
                let closed = ahead.find(';').is_some_and(|end| {
                    end > 0
                        && ahead[..end]
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '#')
                });
                out.push_str(if closed { "&amp;" } else { "&" });
            }
            _ => out.push(ch),
        }
    }
}

/// A link destination the editor writes back unchanged.
fn safe_url(url: &str) -> String {
    let mut out = String::with_capacity(url.len());
    for ch in url.chars() {
        match ch {
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '<' => out.push_str("%3C"),
            '>' => out.push_str("%3E"),
            '\\' => out.push_str("%5C"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{Link, to_markdown};

    fn md(html: &str) -> String {
        to_markdown(html, &|href| {
            if href.starts_with("http") {
                Link::To(href.to_owned())
            } else {
                Link::TextOnly
            }
        })
    }

    #[test]
    fn paragraphs_headings_and_emphasis() {
        assert_eq!(
            md(
                "<h2>Areas</h2><p>The <strong>old </strong>mill is <em>haunted</em>.</p><p>Second.</p>"
            ),
            "## Areas\n\nThe **old** mill is *haunted*.\n\nSecond."
        );
        // A top-level title sits under the element's own name.
        assert_eq!(md("<h1>Title</h1>"), "## Title");
    }

    #[test]
    fn whitespace_from_the_editor_collapses() {
        assert_eq!(md("<p>\n\t\t\t\n\t\tText&nbsp;here\n\t</p>"), "Text here");
        assert_eq!(md("<p> </p><p></p>"), "");
        assert_eq!(md("<p>sp\u{2060}ecial</p>"), "special");
    }

    #[test]
    fn breaks_become_hard_breaks_or_paragraphs() {
        assert_eq!(md("<p>one<br>two</p>"), "one\\\ntwo");
        assert_eq!(md("<p>one<br><br>two<br></p>"), "one\n\ntwo");
    }

    #[test]
    fn lists_nest_and_number() {
        assert_eq!(
            md("<ul><li>One</li><li>Two<ul><li>Inner</li></ul></li></ul>"),
            "- One\n- Two\n\n  - Inner"
        );
        assert_eq!(md("<ol><li>First<li>Second</ol>"), "1. First\n2. Second");
    }

    #[test]
    fn quotes_rules_and_code() {
        assert_eq!(
            md("<blockquote><p>Read aloud.</p><p>More.</p></blockquote><hr>"),
            "> Read aloud.\n>\n> More.\n\n---"
        );
        assert_eq!(md("<pre>a\n  b</pre>"), "```\na\n  b\n```");
    }

    #[test]
    fn tables_become_pipe_tables() {
        assert_eq!(
            md(
                "<table><thead><tr><th>d20</th><th>Result</th></tr></thead><tbody><tr><td>1</td><td>A|B</td></tr></tbody></table>"
            ),
            "| d20 | Result |\n| --- | --- |\n| 1 | A\\|B |"
        );
    }

    #[test]
    fn links_are_resolved_or_unwrapped() {
        assert_eq!(
            md(
                r#"<p>See <a href="https://example.com/a b">the (old) map</a> and <a href="`/gmroll 1d6">1d6</a>.</p>"#
            ),
            "See [the (old) map](https://example.com/a%20b) and 1d6."
        );
    }

    #[test]
    fn syntax_in_text_is_escaped() {
        assert_eq!(md("<p>2 * 3 [x] a_b</p>"), "2 \\* 3 \\[x\\] a\\_b");
        assert_eq!(md("<p># not a heading</p>"), "\\# not a heading");
        assert_eq!(md("<p>1. not a list</p>"), "1\\. not a list");
        assert_eq!(
            md("<p>a &lt; b &amp; c &amp;amp;</p>"),
            "a &lt; b & c &amp;amp;"
        );
    }

    #[test]
    fn a_players_heading_in_the_source_is_not_a_heading() {
        assert_eq!(md("<h3>Players Know</h3><p>x</p>"), "**Players Know**\n\nx");
    }

    #[test]
    fn unknown_and_unclosed_tags_keep_their_text() {
        assert_eq!(
            md(r#"<div><span style="color: red">Red</span> <font>text</font></div><p>open"#),
            "Red text\n\nopen"
        );
        assert_eq!(md("a < b"), "a &lt; b");
        assert_eq!(md("<script>alert(1)</script>after"), "after");
    }
}
