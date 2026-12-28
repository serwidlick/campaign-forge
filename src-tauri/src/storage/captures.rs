//! Lines the GM captured mid-session: `captures/<date>.md`, one file a day.
//!
//! ```text
//! - [ ] 20:14:32+01:00 Ivel's sister is Maren ^3f2a91bc
//! - [x] 20:31:05+01:00 The ledger is in the lighthouse ^a07c44de
//!   - Sorted to [The missing ledger](cf://element/5b1f...)
//! ```
//!
//! `[ ]` is waiting and `[x]` is settled. A line is matched only when its
//! box, time and ID are all valid. Everything else in the file belongs to
//! whoever wrote it and is kept byte for byte.
//!
//! Captures are GM-only. They are not elements, so nothing indexes, searches
//! or shares them, and they never touch the campaign's change counter, which
//! players receive. GM devices hear of them on a counter of their own. Never
//! put a line's text in an error or a log.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{ErrorKind, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use chrono::{DateTime, FixedOffset, NaiveDate};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use super::elements::version_of;
use super::error::StorageError;
use super::model::new_id;
use super::{AppState, OpenCampaign, elements, frontmatter, links};
use crate::table::players::PlayerRecord;
use crate::table::share::{self, Readers};

pub const CAPTURES_DIR: &str = "captures";
const MAX_CHARS: usize = 2000;
/// How often a write starts over because the file changed underneath it.
const ATTEMPTS: usize = 5;

/// The frontend recognises these two messages.
const ID_TAKEN: &str = "that capture ID is already used";
const OTHER_CAMPAIGN: &str = "the open campaign changed";
const CHANGED: &str = "This line changed elsewhere. Check it and try again.";

/// A line as the GM's device sends it.
#[derive(Debug, Clone, Deserialize)]
pub struct NewCapture {
    /// Eight lower-case hex digits, chosen by the device so that a retry is
    /// recognised as the same line.
    pub id: String,
    /// When Enter was pressed, RFC 3339 with that device's own offset.
    pub time: String,
    pub text: String,
}

/// Names a line, with the text the GM was looking at.
#[derive(Debug, Clone, Deserialize)]
pub struct CaptureRef {
    pub date: String,
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Outcome {
    Sorted { id: String, name: String },
    Discarded,
}

/// What to do with some lines.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Settle {
    /// They are on this page now.
    Sorted {
        id: String,
    },
    Discarded,
    /// Put back: waiting again. The page they went to is not touched.
    Waiting,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub id: String,
    /// The day of the file, or its name when that says no day.
    pub date: String,
    pub time: String,
    pub text: String,
    pub settled: bool,
    /// Also set on a waiting line when another copy of it was settled.
    pub outcome: Option<Outcome>,
    /// How many times this line was found; more than one is a sync client's
    /// conflict copy, or a line pasted twice.
    pub copies: usize,
    /// What the other copies say, where that differs.
    pub other_texts: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureList {
    /// Oldest first.
    pub lines: Vec<Capture>,
    /// Lines in the files that are not captures. They are kept.
    pub unrecognised: usize,
    /// Files that could not be read at all.
    pub unreadable: Vec<String>,
}

/// A page's text with the lines added, for the page's own save to write.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedSort {
    /// Absent until the GM has confirmed who will read the lines.
    pub body: Option<String>,
    pub base_version: String,
    /// Lines the text adds; none when they are all on the page already.
    pub added: usize,
    /// Who else can read the place the lines go.
    pub readers: Option<Readers>,
}

struct Entry {
    /// The line, without its line ending.
    span: Range<usize>,
    settled: bool,
    time: String,
    text: String,
    id: String,
    /// The line below that says what happened, with its line ending.
    outcome: Option<(Outcome, Range<usize>)>,
}

struct DayFile {
    path: PathBuf,
    text: String,
    date: String,
    entries: Vec<Entry>,
    unrecognised: usize,
}

fn invalid(message: &str) -> StorageError {
    StorageError::InvalidInput(message.into())
}

fn iso_date(text: &str) -> Option<&str> {
    let date = text.get(..10)?;
    NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    Some(date)
}

fn is_line_id(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The moment a line was captured. Any date will do to check a time alone.
fn instant(date: &str, time: &str) -> Option<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(&format!("{date}T{time}")).ok()
}

/// One line of plain text: whatever would break the line becomes a space.
fn clean(text: &str) -> Result<String, StorageError> {
    let text: String = text
        .replace("\r\n", " ")
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let text = text.trim();
    if text.is_empty() {
        return Err(invalid("a captured line needs some text"));
    }
    if text.chars().count() > MAX_CHARS {
        return Err(invalid("a captured line can hold 2,000 characters"));
    }
    Ok(text.to_owned())
}

fn render(settled: bool, time: &str, text: &str, id: &str) -> String {
    let mark = if settled { 'x' } else { ' ' };
    format!("- [{mark}] {time} {text} ^{id}")
}

fn parse_line(line: &str) -> Option<(bool, &str, &str, &str)> {
    let rest = line.strip_prefix("- [")?;
    let (settled, rest) = if let Some(rest) = rest.strip_prefix(' ') {
        (false, rest)
    } else {
        (true, rest.strip_prefix(['x', 'X'])?)
    };
    let (time, rest) = rest.strip_prefix("] ")?.split_once(' ')?;
    instant("2000-01-01", time)?;
    // The last marker is the ID; the text may end in one of its own.
    let (text, id) = rest.trim_end().rsplit_once(" ^")?;
    (is_line_id(id) && !text.trim().is_empty()).then_some((settled, time, text, id))
}

fn render_outcome(outcome: &Outcome) -> String {
    match outcome {
        Outcome::Discarded => "  - Discarded".into(),
        Outcome::Sorted { id, name } => {
            let mut label = String::new();
            for c in name.chars() {
                if matches!(c, '[' | ']' | '\\') {
                    label.push('\\');
                }
                label.push(if c.is_control() { ' ' } else { c });
            }
            format!("  - Sorted to [{label}]({}{id})", links::LINK_PREFIX)
        }
    }
}

fn parse_outcome(line: &str) -> Option<Outcome> {
    let rest = line.trim_start_matches([' ', '\t']);
    if rest.len() == line.len() {
        return None;
    }
    let rest = rest.trim_end();
    if rest == "- Discarded" {
        return Some(Outcome::Discarded);
    }
    let rest = rest.strip_prefix("- Sorted to [")?;
    let (label, target) = rest.rsplit_once("](")?;
    let (id, ")") = links::element_target(target)? else {
        return None;
    };
    let mut name = String::new();
    let mut chars = label.chars();
    while let Some(c) = chars.next() {
        name.push(if c == '\\' { chars.next()? } else { c });
    }
    Some(Outcome::Sorted {
        id: id.to_owned(),
        name,
    })
}

impl DayFile {
    fn parse(path: PathBuf, text: String) -> Self {
        let split = frontmatter::split(&text);
        let start = split.map_or(0, |(_, body)| text.len() - body.len());
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let date = split
            .and_then(|(yaml, _)| serde_yaml_ng::from_str::<serde_json::Value>(yaml).ok())
            .and_then(|meta| {
                let date = meta.get("date")?.as_str()?;
                iso_date(date).filter(|d| *d == date).map(str::to_owned)
            })
            .or_else(|| iso_date(&stem).map(str::to_owned))
            .unwrap_or(stem);
        let mut entries: Vec<Entry> = Vec::new();
        let mut unrecognised = 0;
        let mut offset = start;
        // Whether the line above is a capture still without an outcome.
        let mut open = false;
        for raw in text[start..].split_inclusive('\n') {
            let line = raw.trim_end_matches(['\r', '\n']);
            let full = offset..offset + raw.len();
            offset = full.end;
            if let Some((settled, time, words, id)) = parse_line(line) {
                entries.push(Entry {
                    span: full.start..full.start + line.len(),
                    settled,
                    time: time.to_owned(),
                    text: words.to_owned(),
                    id: id.to_owned(),
                    outcome: None,
                });
                open = true;
                continue;
            }
            let outcome = open.then(|| parse_outcome(line)).flatten();
            open = false;
            if let (Some(outcome), Some(entry)) = (outcome, entries.last_mut()) {
                entry.outcome = Some((outcome, full));
            } else if !line.trim().is_empty() {
                unrecognised += 1;
            }
        }
        DayFile {
            path,
            text,
            date,
            entries,
            unrecognised,
        }
    }

    fn newline(&self) -> &'static str {
        if self.text.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        }
    }

    /// The file with some of its lines rewritten, or `None` if none change.
    fn rewrite(&self, change: impl Fn(&Entry) -> Option<Rewrite>) -> Option<String> {
        let mut out = self.text.clone();
        let mut touched = false;
        for entry in self.entries.iter().rev() {
            let Some(next) = change(entry) else { continue };
            touched = true;
            let below = match &entry.outcome {
                Some((_, span)) => span.clone(),
                None => {
                    let rest = &self.text[entry.span.end..];
                    let ending = rest.len() - rest.trim_start_matches(['\r', '\n']).len();
                    // Only this line's own ending, not blank lines below it.
                    let ending = rest[..ending].find('\n').map_or(0, |i| i + 1);
                    let at = entry.span.end + ending;
                    at..at
                }
            };
            if let Some(outcome) = &next.outcome {
                let mut line = String::new();
                if !self.text[..below.start].ends_with('\n') {
                    line.push_str(self.newline());
                }
                line.push_str(&render_outcome(outcome));
                line.push_str(self.newline());
                out.replace_range(below, &line);
            } else {
                out.replace_range(below, "");
            }
            out.replace_range(
                entry.span.clone(),
                &render(next.settled, &entry.time, &next.text, &entry.id),
            );
        }
        touched.then_some(out)
    }
}

struct Rewrite {
    settled: bool,
    text: String,
    outcome: Option<Outcome>,
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Every Markdown file in the folder, plainest name first, so a day's own
/// file comes before a sync client's copy of it.
fn paths(root: &Path) -> Result<Vec<PathBuf>, StorageError> {
    let dir = root.join(CAPTURES_DIR);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(StorageError::io(&dir, e)),
    };
    let mut out = Vec::new();
    for entry in entries {
        let path = entry.map_err(|e| StorageError::io(&dir, e))?.path();
        if is_capture_file(&path) && path.is_file() {
            out.push(path);
        }
    }
    out.sort_by_key(|path| {
        let name = file_name(path);
        (name.len(), name)
    });
    Ok(out)
}

fn is_capture_file(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn read_all(root: &Path) -> Result<(Vec<DayFile>, Vec<String>), StorageError> {
    let mut files = Vec::new();
    let mut unreadable = Vec::new();
    for path in paths(root)? {
        match fs::read_to_string(&path) {
            Ok(text) => files.push(DayFile::parse(path, text)),
            Err(_) => unreadable.push(file_name(&path)),
        }
    }
    Ok((files, unreadable))
}

/// One entry for each date and ID, however many copies there are. A line is
/// settled only when every copy is: showing one twice costs a glance, and
/// hiding one could lose it.
fn merge(files: &[DayFile]) -> Vec<Capture> {
    let mut lines: Vec<Capture> = Vec::new();
    let mut known = HashMap::new();
    for file in files {
        for entry in &file.entries {
            let outcome = entry.outcome.as_ref().map(|(outcome, _)| outcome.clone());
            let key = (file.date.clone(), entry.id.clone());
            if let Some(&at) = known.get(&key) {
                let line: &mut Capture = &mut lines[at];
                line.copies += 1;
                line.settled &= entry.settled;
                line.outcome = line.outcome.take().or(outcome);
                if line.text != entry.text && !line.other_texts.contains(&entry.text) {
                    line.other_texts.push(entry.text.clone());
                }
                continue;
            }
            known.insert(key, lines.len());
            lines.push(Capture {
                id: entry.id.clone(),
                date: file.date.clone(),
                time: entry.time.clone(),
                text: entry.text.clone(),
                settled: entry.settled,
                outcome,
                copies: 1,
                other_texts: Vec::new(),
            });
        }
    }
    lines.sort_by_cached_key(|line| {
        // The offset matters on the night the clocks go back.
        (line.date.clone(), instant(&line.date, &line.time))
    });
    lines
}

fn list(root: &Path) -> Result<CaptureList, StorageError> {
    let (files, unreadable) = read_all(root)?;
    Ok(CaptureList {
        lines: merge(&files),
        unrecognised: files.iter().map(|f| f.unrecognised).sum(),
        unreadable,
    })
}

fn read_optional(path: &Path) -> Result<Option<String>, StorageError> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(StorageError::io(path, e)),
    }
}

/// Replaces a file that still says `before` (`None`: is still absent).
/// False when something else wrote to it first; nothing is written then.
fn replace(path: &Path, before: Option<&str>, after: &str) -> Result<bool, StorageError> {
    let io = |e| StorageError::io(path, e);
    let dir = path.parent().unwrap_or(path);
    let mut builder = tempfile::Builder::new();
    builder.prefix(".capture-").suffix(".tmp");
    #[cfg(unix)]
    {
        // As any other file in the folder, not the private temporary default.
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut temp = builder.tempfile_in(dir).map_err(io)?;
    temp.write_all(after.as_bytes()).map_err(io)?;
    // "Saved" is a promise, so the line has to survive a power cut too.
    temp.as_file().sync_all().map_err(io)?;
    if read_optional(path)?.as_deref() != before {
        return Ok(false);
    }
    if before.is_some() {
        temp.persist(path).map_err(|e| io(e.error))?;
        return Ok(true);
    }
    match temp.persist_noclobber(path) {
        Ok(_) => Ok(true),
        Err(e) if e.error.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(io(e.error)),
    }
}

fn contended(path: &Path) -> StorageError {
    StorageError::io(
        path,
        std::io::Error::other("another program keeps changing this file"),
    )
}

type Written = Vec<(PathBuf, String)>;

/// Adds a line to its day's file. The same line sent again is found rather
/// than added, whatever has happened to it since.
fn append(root: &Path, input: &NewCapture) -> Result<(Capture, Written), StorageError> {
    if !is_line_id(&input.id) {
        return Err(invalid("a capture ID is eight hex digits"));
    }
    let at = DateTime::parse_from_rfc3339(&input.time)
        .map_err(|_| invalid("a captured line needs the time it was written"))?;
    let date = at.format("%Y-%m-%d").to_string();
    let time = at.format("%H:%M:%S%:z").to_string();
    let text = clean(&input.text)?;
    let dir = root.join(CAPTURES_DIR);
    fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
    let path = dir.join(format!("{date}.md"));
    let line = render(false, &time, &text, &input.id);

    for _ in 0..ATTEMPTS {
        // A sync client may have moved the first copy to a file of its own.
        let mut files = Vec::new();
        for other in paths(root)? {
            if !file_name(&other).starts_with(&date) || other == path {
                continue;
            }
            if let Ok(text) = fs::read_to_string(&other) {
                files.push(DayFile::parse(other, text));
            }
        }
        let before = read_optional(&path)?;
        if let Some(text) = &before {
            files.insert(0, DayFile::parse(path.clone(), text.clone()));
        }
        if let Some(found) = merge(&files).into_iter().find(|l| l.id == input.id) {
            // Two devices drawing the same ID must not cost either its line.
            return if found.time == time || found.text == text {
                Ok((found, Vec::new()))
            } else {
                Err(invalid(ID_TAKEN))
            };
        }
        let after = match &before {
            Some(old) if !old.trim().is_empty() => {
                let nl = files[0].newline();
                let mut out = old.clone();
                if !out.ends_with('\n') {
                    out.push_str(nl);
                }
                let last = old.lines().rfind(|l| !l.trim().is_empty());
                let in_list = last.is_some_and(|l| l.trim_start().starts_with("- "));
                if !in_list && !out.ends_with(&format!("{nl}{nl}")) {
                    out.push_str(nl);
                }
                out + &line + nl
            }
            _ => format!(
                "---\nid: {}\ntype: captures\ndate: {date}\n---\n\n{line}\n",
                new_id()
            ),
        };
        if replace(&path, before.as_deref(), &after)? {
            let saved = Capture {
                id: input.id.clone(),
                date,
                time,
                text,
                settled: false,
                outcome: None,
                copies: 1,
                other_texts: Vec::new(),
            };
            return Ok((saved, vec![(path, version_of(&after))]));
        }
    }
    Err(contended(&path))
}

/// Applies `change` to every copy of the lines `check` approves.
fn rewrite_all(
    root: &Path,
    written: &mut Written,
    check: impl Fn(&[Capture]) -> Result<(), StorageError>,
    change: impl Fn(&str, &Entry) -> Option<Rewrite>,
) -> Result<(), StorageError> {
    let mut last = root.join(CAPTURES_DIR);
    'again: for _ in 0..ATTEMPTS {
        let (files, _) = read_all(root)?;
        check(&merge(&files))?;
        for file in files {
            let Some(after) = file.rewrite(|entry| change(&file.date, entry)) else {
                continue;
            };
            if !replace(&file.path, Some(&file.text), &after)? {
                last = file.path;
                continue 'again;
            }
            written.push((file.path, version_of(&after)));
        }
        return Ok(());
    }
    Err(contended(&last))
}

fn find<'a>(lines: &'a [Capture], wanted: &CaptureRef) -> Result<&'a Capture, StorageError> {
    lines
        .iter()
        .find(|l| l.date == wanted.date && l.id == wanted.id)
        .ok_or_else(|| invalid("This line is no longer in the captures folder."))
}

fn edit(
    root: &Path,
    line: &CaptureRef,
    text: &str,
    written: &mut Written,
) -> Result<(), StorageError> {
    let text = clean(text)?;
    let done = |l: &Capture| l.text == text && l.other_texts.is_empty();
    rewrite_all(
        root,
        written,
        |lines| {
            let found = find(lines, line)?;
            if !found.settled && (found.text == line.text || done(found)) {
                Ok(())
            } else {
                Err(invalid(CHANGED))
            }
        },
        |date, entry| {
            (date == line.date && entry.id == line.id && entry.text != text).then(|| Rewrite {
                settled: entry.settled,
                text: text.clone(),
                outcome: entry.outcome.as_ref().map(|(o, _)| o.clone()),
            })
        },
    )
}

/// Marks lines, or puts them back. All of them are checked before any file
/// is written, and asking for what is already so changes nothing.
fn settle(
    root: &Path,
    wanted: &[CaptureRef],
    outcome: Option<&Outcome>,
    written: &mut Written,
) -> Result<(), StorageError> {
    // A page's name can change between a request and its retry.
    let same = |found: Option<&Outcome>| match (found, outcome) {
        (Some(Outcome::Sorted { id: a, .. }), Some(Outcome::Sorted { id: b, .. })) => a == b,
        (a, b) => a == b,
    };
    rewrite_all(
        root,
        written,
        |lines| {
            for line in wanted {
                let found = find(lines, line)?;
                let ready = match outcome {
                    None => true,
                    Some(_) if found.settled => same(found.outcome.as_ref()),
                    Some(_) => found.text == line.text,
                };
                if !ready {
                    return Err(invalid(CHANGED));
                }
            }
            Ok(())
        },
        |date, entry| {
            let named = wanted.iter().any(|w| w.date == date && w.id == entry.id);
            let current = entry.outcome.as_ref().map(|(o, _)| o);
            if !named || (entry.settled == outcome.is_some() && same(current)) {
                return None;
            }
            Some(Rewrite {
                settled: outcome.is_some(),
                text: entry.text.clone(),
                outcome: outcome.cloned(),
            })
        },
    )
}

/// Works out whether the watcher saw something other than our own write.
/// `None` when the path is not under `captures/`.
pub(super) fn file_changed(open: &mut OpenCampaign, path: &Path) -> Option<bool> {
    let dir = open.root.join(CAPTURES_DIR);
    if path == dir {
        // The folder itself: its files are reported one by one, unless it
        // has gone.
        return Some(!dir.is_dir());
    }
    if !path.starts_with(&dir) {
        return None;
    }
    if !is_capture_file(path) {
        return Some(false);
    }
    let Ok(text) = fs::read_to_string(path) else {
        open.seen.remove(path);
        return Some(true);
    };
    let version = version_of(&text);
    Some(open.seen.insert(path.to_path_buf(), version.clone()) != Some(version))
}

/// The list item a line becomes on a page.
fn page_item(line: &Capture) -> String {
    let mut text = String::new();
    for c in line.text.chars() {
        // A bare `<` can start a tag, which hides the words after it.
        if c == '<' && !text.ends_with('\\') {
            text.push('\\');
        }
        text.push(c);
    }
    format!("- {} {text}", line.time.get(..5).unwrap_or(&line.time))
}

/// The campaign, if it is still the one the GM's window is showing.
fn current<'a>(
    open: &'a mut Option<OpenCampaign>,
    campaign_id: &str,
) -> Result<&'a mut OpenCampaign, StorageError> {
    let open = open.as_mut().ok_or(StorageError::NoCampaignOpen)?;
    if open.meta.id != campaign_id {
        return Err(invalid(OTHER_CAMPAIGN));
    }
    Ok(open)
}

impl AppState {
    /// Wakes when a capture is written or its file changes. For GMs only.
    pub(crate) fn capture_changes(&self) -> watch::Receiver<u64> {
        self.captures.subscribe()
    }

    pub(super) fn captures_changed(&self) {
        self.captures.send_modify(|n| *n += 1);
    }

    pub fn list_captures(&self, campaign_id: &str) -> Result<CaptureList, StorageError> {
        let mut guard = self.lock()?;
        list(&current(&mut guard, campaign_id)?.root)
    }

    pub fn append_capture(
        &self,
        campaign_id: &str,
        input: &NewCapture,
    ) -> Result<Capture, StorageError> {
        self.write_captures(campaign_id, |root, written| {
            let (line, files) = append(root, input)?;
            written.extend(files);
            Ok(line)
        })
    }

    pub fn edit_capture(
        &self,
        campaign_id: &str,
        line: &CaptureRef,
        text: &str,
    ) -> Result<CaptureList, StorageError> {
        self.write_captures(campaign_id, |root, written| {
            edit(root, line, text, written)?;
            list(root)
        })
    }

    pub fn settle_capture(
        &self,
        campaign_id: &str,
        lines: &[CaptureRef],
        outcome: Settle,
    ) -> Result<CaptureList, StorageError> {
        let outcome = match outcome {
            Settle::Waiting => None,
            Settle::Discarded => Some(Outcome::Discarded),
            Settle::Sorted { id } => Some(Outcome::Sorted {
                name: self.read_element(&id)?.meta.name,
                id,
            }),
        };
        self.write_captures(campaign_id, |root, written| {
            settle(root, lines, outcome.as_ref(), written)?;
            list(root)
        })
    }

    /// Works out a page's text with some waiting lines added, and who would
    /// read them. It writes nothing. `confirmed` is the audience the GM has
    /// agreed to; the text is held back until it matches.
    pub fn prepare_capture_sort(
        &self,
        campaign_id: &str,
        target: &str,
        wanted: &[CaptureRef],
        confirmed: Option<&Readers>,
    ) -> Result<PreparedSort, StorageError> {
        let mut guard = self.lock()?;
        let open = current(&mut guard, campaign_id)?;
        let lines = list(&open.root)?.lines;
        let path = open
            .index
            .get(target)
            .ok_or_else(|| StorageError::ElementNotFound(target.to_owned()))?;
        let page = elements::read(&open.root, path)?;
        if page.meta.id != target {
            return Err(StorageError::Conflict(target.to_owned()));
        }
        // A line can be on the page while still waiting, if the app stopped
        // between the two writes. Adding it again would double it. Another
        // line can read just the same, so those marked as sorted here account
        // for their own copies first.
        let unmarked = |item: &str| {
            let on_page = page.body.lines().filter(|l| l.trim_end() == item);
            let marked = lines.iter().filter(|l| {
                l.settled
                    && matches!(&l.outcome, Some(Outcome::Sorted { id, .. }) if id == target)
                    && page_item(l) == item
            });
            on_page.count().saturating_sub(marked.count())
        };
        let mut left: HashMap<String, usize> = HashMap::new();
        let mut seen = HashSet::new();
        let mut items: Vec<String> = Vec::new();
        for line in wanted {
            let found = find(&lines, line)?;
            if found.settled || found.text != line.text {
                return Err(invalid(CHANGED));
            }
            if !seen.insert((&line.date, &line.id)) {
                continue;
            }
            let item = page_item(found);
            match left.entry(item.clone()).or_insert_with(|| unmarked(&item)) {
                0 => items.push(item),
                n => *n -= 1,
            }
        }
        if items.is_empty() {
            return Ok(PreparedSort {
                body: Some(page.body),
                base_version: page.version,
                added: 0,
                readers: None,
            });
        }
        let placed =
            share::place_captured(&page.body, &items).map_err(StorageError::InvalidInput)?;
        let players: Vec<PlayerRecord> = open
            .meta
            .extra
            .get("players")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let readers = share::readers_of_capture(&page.meta, placed.whole_body, &players);
        let agreed = readers.is_none() || readers.as_ref() == confirmed;
        Ok(PreparedSort {
            body: agreed.then_some(placed.body),
            base_version: page.version,
            added: items.len(),
            readers,
        })
    }

    /// Runs one change to the captures under the campaign lock, and tells
    /// the watcher and the other GMs about whatever it wrote, even when a
    /// later file of the same change failed.
    fn write_captures<T>(
        &self,
        campaign_id: &str,
        run: impl FnOnce(&Path, &mut Written) -> Result<T, StorageError>,
    ) -> Result<T, StorageError> {
        let mut guard = self.lock()?;
        let open = current(&mut guard, campaign_id)?;
        let mut written = Vec::new();
        let result = run(&open.root, &mut written);
        let changed = !written.is_empty();
        open.seen.extend(written);
        drop(guard);
        if changed {
            self.captures_changed();
        }
        result
    }
}

#[cfg(test)]
mod tests;
