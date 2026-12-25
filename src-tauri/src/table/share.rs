//! What players may see. The single implementation of the sharing rules,
//! used both by the GM's "preview as player" and by the table server, so the
//! preview can never differ from what players actually receive.
//!
//! Rules:
//! - GMs can select a scene layer independently of player access. Showing
//!   it grants no access to the underlying page or its original files.
//! - Player access requires `shared: true`. Protected maps require a
//!   verified published mask with legacy sharing disabled. For either,
//!   when the page lists an `audience` of player ids, show it only to those
//!   players. A viewer with no player id (a browser, or the GM previewing as
//!   anyone) sees elements with no audience. A malformed audience never
//!   grants access, even when part of the list looks valid.
//! - Hidden mentions, including their labels, are withheld from readers.
//!   A note's author still receives their own full Markdown for editing.
//! - Map details require a public sharing flag and a valid audience.
//!   Ordinary player maps strip inaccessible links. Protected maps and
//!   screens withhold the whole detail for an inaccessible link.
//! - Sessions lose their prep `beats`; an `arc` link is dropped unless visible.
//! - Journal entries scoped to a private arc or session fall back to the
//!   campaign scope.
//! - Encounters keep their turn order (names, initiative, conditions, who is
//!   down), but each combatant loses the GM's `notes`, its hit points and
//!   AC, and its `element` link is dropped unless visible.
//! - A body may contain a `## Players know` heading. When it does, players
//!   receive only that section (up to the next heading of the same or a
//!   higher level); the rest of the body is GM-only. Without the heading the
//!   whole body is shared, as before.
//! - A `note` written by a player at the table names them as `author`. The
//!   author always receives their own notes, whole, shared or not, and is
//!   the only player who may change or delete them; sharing one sends it
//!   to everyone like any other element. The GM sees every note.
//! - Pages for secrets and player theories are the GM's, by kind or by
//!   frontmatter key, whatever their sharing says. Those keys, `relations`
//!   and a `status` that isn't part of play never reach a player. No
//!   feature writes these yet: hosts must know the rule a release earlier.
//! - Who is at the table ([`roster`]) is public to everyone there: display
//!   names (cleaned and cut short), roles and here/away. Never tokens,
//!   connection ids, devices or timestamps.
//! - Plugins ([`plugins`]) reach a player only when the GM switched them on
//!   for everyone or for players. GM-only, off, unknown and malformed
//!   entries are never mentioned to a player's device.
//! - The table's messages ([`chat`]) reach only the people the Chat plugin
//!   is on for: everyone, the GMs among themselves, the players among
//!   themselves, or nobody. The host checks it on every send and every
//!   frame, and again when the GM changes the setting.

use std::collections::{BTreeMap, HashMap, HashSet};

pub mod battle;
pub mod chat;
mod drawing;
pub(crate) mod fog;
mod handout;
mod map;
mod markdown;
pub mod plugins;
pub mod roster;
pub(crate) mod scene;

/// A display receives one verified prepared fragment, never an original,
/// path or a disk offset selected by the receiver.
pub(crate) fn playback_segment(
    state: &crate::storage::AppState,
    stream: &crate::storage::scenes::clips::Stream,
    index: usize,
) -> Result<Vec<u8>, String> {
    if index > stream.times.len() {
        return Err("Unknown media segment.".into());
    }
    let bytes = stream.segment(state, index)?;
    if bytes.is_empty() || bytes.len() > 2 * 1024 * 1024 {
        return Err("Invalid prepared media segment.".into());
    }
    Ok(bytes)
}
pub use roster::{RosterEntry, RosterHost, RosterSeat, build_roster};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::storage::{
    AppState, Element, ElementSummary, Extra, SaveElementInput, StorageError, extract_links,
};

/// The kind of a note: a page anyone at the table may write.
pub const NOTE_KIND: &str = "note";

/// What a note is called when its author gives it no title.
const UNTITLED_NOTE: &str = "Untitled note";

pub fn is_shared(extra: &Extra) -> bool {
    extra.get("shared") == Some(&Value::Bool(true))
}

/// Who is looking: the table name they joined with and, once their device
/// is paired, their player id. `None` means "anyone".
#[derive(Debug, Clone, Copy)]
pub struct Viewer<'a> {
    pub name: &'a str,
    pub player_id: Option<&'a str>,
}

/// Shared, and either for everyone or for this viewer's player.
pub fn visible_to(extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    is_shared(extra) && !scene::protected(extra) && audience_matches(extra, viewer)
}

/// Kinds, and the frontmatter keys of the same names, that ordinary sharing
/// must never send.
const GM_ONLY: [&str; 2] = ["secret", "theory"];

/// A page ordinary sharing refuses, whatever `shared` and `audience` say.
fn gm_only(kind: &str, extra: &Extra) -> bool {
    GM_ONLY
        .iter()
        .any(|name| kind.trim().eq_ignore_ascii_case(name) || extra.contains_key(*name))
}

/// [`visible_to`] for a whole page. Map details have no kind and use
/// `visible_to` directly.
fn page_visible_to(kind: &str, extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    !gm_only(kind, extra) && visible_to(extra, viewer)
}

/// Players see how far an arc, session or encounter has got. On any other
/// page, `status` is the GM's own record.
fn has_public_status(kind: &str) -> bool {
    matches!(kind, "arc" | "session" | "encounter")
}

fn audience_matches(extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    // Only a missing field or an explicitly empty list means everyone.
    // Filtering malformed entries could turn a restriction into a broadcast.
    let Some(value) = extra.get("audience") else {
        return true;
    };
    let Some(audience) = value.as_array() else {
        return false;
    };
    if audience.is_empty() {
        return true;
    }
    let Some(player) = viewer.and_then(|v| v.player_id) else {
        return false;
    };
    let mut included = false;
    for entry in audience {
        let Some(id) = entry.as_str() else {
            return false;
        };
        if id.is_empty() || id.contains(char::is_whitespace) || id.contains(char::is_control) {
            return false;
        }
        included |= id == player;
    }
    included
}

/// Whether `extra` names the viewer as its `author`: their player id since
/// pairing, or the table name they joined with before that.
fn is_author(extra: &Extra, viewer: &Viewer<'_>) -> bool {
    extra
        .get("author")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|author| {
            !author.is_empty()
                && (viewer.player_id == Some(author)
                    || author.eq_ignore_ascii_case(viewer.name.trim()))
        })
}

/// A note this viewer wrote: theirs to read, change and delete.
pub fn is_own_note(kind: &str, extra: &Extra, viewer: &Viewer<'_>) -> bool {
    kind == NOTE_KIND && is_author(extra, viewer)
}

/// Shared with this viewer, or a note of their own.
fn can_see(kind: &str, extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    page_visible_to(kind, extra, viewer)
        || (!scene::protected(extra) && viewer.is_some_and(|v| is_own_note(kind, extra, v)))
}

/// Ids of every element the viewer may see in the open campaign.
fn shared_ids(all: &[ElementSummary], viewer: Option<&Viewer<'_>>) -> HashSet<String> {
    all.iter()
        .filter(|e| can_see(&e.meta.kind, &e.meta.extra, viewer))
        .map(|e| e.meta.id.clone())
        .collect()
}

/// Summaries of all shared elements, sanitised.
pub fn shared_summaries(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
) -> Result<Vec<ElementSummary>, StorageError> {
    shared_summaries_for(state, viewer, true)
}

pub(super) fn shared_summaries_for(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Vec<ElementSummary>, StorageError> {
    state.refresh_table()?;
    Ok(shared_versions(state, viewer, capable)?
        .into_iter()
        .map(|(summary, _)| summary)
        .collect())
}

pub(super) fn shared_versions(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Vec<(ElementSummary, String)>, StorageError> {
    let entries = state.table_entries()?;
    let boards = battle::boards(&entries);
    let mut originals = fog::Originals::default();
    let mut masks = HashMap::new();
    let mut visible = HashSet::new();
    for entry in &entries {
        originals.add(&entry.summary.meta.extra, entry.image_digest.as_deref());
        if entry.duplicate {
            continue;
        }
        let meta = &entry.summary.meta;
        if can_see(&meta.kind, &meta.extra, viewer) {
            visible.insert(meta.id.clone());
        } else if capable
            && let Some(mask) =
                fog::published(state, meta, || entry.image_digest.as_deref(), viewer)
        {
            visible.insert(meta.id.clone());
            masks.insert(meta.id.clone(), mask);
        }
    }
    if entries.iter().any(|entry| entry.duplicate) {
        // The editor index has one entry per ID. Inspect conflict copies too.
        state.visit_live_elements(|page| {
            let extra = &page.meta.extra;
            if extra.contains_key("fog") {
                let current = extra
                    .get("image")
                    .and_then(Value::as_str)
                    .and_then(|path| {
                        crate::storage::scenes::asset_digest(state, path, &[])
                            .ok()
                            .flatten()
                    })
                    .map(|hash| crate::storage::scenes::hex_digest(&hash));
                originals.add(extra, current.as_deref());
            }
        })?;
    }
    let mut summaries = Vec::new();
    for mut entry in entries {
        if !visible.contains(&entry.summary.meta.id) {
            continue;
        }
        if let Some(mask) = masks.get(&entry.summary.meta.id) {
            fog::project(&mut entry, mask, &visible);
        } else {
            originals.strip(state, &mut entry.summary.meta.extra);
        }
        let mut summary = entry.summary;
        if !viewer.is_some_and(|v| is_own_note(&summary.meta.kind, &summary.meta.extra, v)) {
            summary.links = entry.player_links;
        }
        let played_on = battle::map_of(&summary.meta.kind, &summary.meta.extra);
        let mut summary = sanitize_summary(summary, &visible);
        battle::project(&mut summary.meta.extra, played_on.as_deref(), &boards);
        summaries.push((summary, entry.version));
    }
    summaries.sort_by(|(a, _), (b, _)| {
        (&a.meta.kind, &a.meta.name, &a.meta.id).cmp(&(&b.meta.kind, &b.meta.name, &b.meta.id))
    });
    Ok(summaries)
}

/// One shared element with its body, or `None` when it is not shared.
pub fn shared_element(
    state: &AppState,
    id: &str,
    viewer: Option<&Viewer<'_>>,
) -> Result<Option<Element>, StorageError> {
    shared_element_for(state, id, viewer, true)
}

pub(super) fn shared_element_for(
    state: &AppState,
    id: &str,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Option<Element>, StorageError> {
    state.refresh_table()?;
    let all = shared_versions(state, viewer, capable)?;
    let visible = all
        .iter()
        .map(|(summary, _)| summary.meta.id.clone())
        .collect::<HashSet<_>>();
    let Some((summary, version)) = all.into_iter().find(|(s, _)| s.meta.id == id) else {
        return Ok(None);
    };
    let mut element = state.read_element(id)?;
    if element.meta.id != id || element.version != version {
        return Ok(None);
    }
    let own = viewer.is_some_and(|v| is_own_note(&element.meta.kind, &element.meta.extra, v));
    element.meta = summary.meta;
    Ok(Some(sanitize_element(element, &visible, own)))
}

/// Only title and text may go to the display. The warning and approval
/// fingerprint stay on the GM side.
pub(crate) struct ScreenHandout {
    pub title: String,
    pub text: String,
    pub whole_body: bool,
    pub fingerprint: String,
}

/// A single text layer can also be sent to a display that only accepts pages.
/// Apply the same plain-text rules as the scene renderer.
pub(crate) fn screen_message(message: &str) -> Result<&str, String> {
    if message.trim().is_empty() || message.chars().count() > 2000 {
        return Err("Use between 1 and 2,000 characters for paged text.".into());
    }
    if !handout::plain(message) {
        return Err("Use plain text without file paths or links in the scene.".into());
    }
    Ok(message.trim())
}

/// Build a public handout directly from disk, even with the listener stopped.
/// The player API has already stripped the targeting information we need.
pub(crate) fn screen_handout(state: &AppState, id: &str) -> Result<ScreenHandout, String> {
    const DUPLICATE: &str = "Reconcile duplicate copies of this page or its references first.";
    let mut source = None;
    let mut pages = HashMap::new();
    let campaign = state
        .visit_live_elements(|element| {
            let public = page_visible_to(&element.meta.kind, &element.meta.extra, None);
            pages
                .entry(element.meta.id.to_ascii_lowercase())
                .and_modify(|entry| *entry = None)
                .or_insert_with(|| Some((element.version.clone(), public)));
            if element.meta.id == id && !scene::protected(&element.meta.extra) {
                source = Some(element);
            }
        })
        .map_err(|_| "Could not verify the campaign files. Check the folder and try again.")?;
    if matches!(pages.get(&id.to_ascii_lowercase()), Some(None)) {
        return Err(DUPLICATE.into());
    }
    let source = source.ok_or("Choose an existing handout without fog of war.")?;
    project_handout(&(campaign.id, campaign.path), &source, &pages)
}

/// Scene layers share one live scan. Use the identical redactions, link
/// visibility rules and proof as a standalone handout.
fn project_handout(
    campaign: &(String, String),
    source: &Element,
    pages: &HashMap<String, Option<(String, bool)>>,
) -> Result<ScreenHandout, String> {
    const DUPLICATE: &str = "Reconcile duplicate copies of this page or its references first.";
    let title = source.meta.name.clone();
    if title.chars().count() > 160 {
        return Err("Choose a page with a title of 160 characters or fewer.".into());
    }
    if title.trim().is_empty() || title.contains(char::is_control) || !handout::plain(&title) {
        return Err("Choose a page with a plain text title.".into());
    }
    let mut references = BTreeMap::new();
    let (text, whole_body) = handout::render(&source.body, |target| {
        let page = match pages.get(target) {
            Some(None) => return Err(DUPLICATE.into()),
            Some(Some(page)) => Some(page),
            None => None,
        };
        // A redacted label stays the same when a private target changes
        // audience. Only visible links depend on the target's version.
        let visible = page.filter(|(_, public)| *public);
        references.insert(target.to_owned(), visible);
        Ok(visible.is_some())
    })?;
    if title.len() + text.len() > 64 * 1024 {
        return Err("Choose a shorter handout. Screen text is limited to 64 KiB.".into());
    }

    // The GM picked this page directly. Its links still use the audience
    // of each referenced page to decide which labels the TV may show.
    let approval = serde_json::to_vec(&(
        &campaign.0,
        &campaign.1,
        &source.meta.id,
        scene::scene_revision(source)?,
        references,
        &title,
        &text,
        whole_body,
    ))
    .map_err(|_| "Could not verify this handout.")?;
    Ok(ScreenHandout {
        title,
        text,
        whole_body,
        fingerprint: format!("{:x}", Sha256::digest(approval)),
    })
}

/// What a player sends to create or change a note of their own.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInput {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub body: String,
    /// Share the note with everyone at the table, or take it back. Absent
    /// leaves it as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared: Option<bool>,
    /// The `version` the edit started from; absent overwrites.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_version: Option<String>,
}

/// Creates a note by this viewer as a file in the campaign folder, private
/// to its author and the GM until the author shares it.
pub fn create_note(
    state: &AppState,
    viewer: &Viewer<'_>,
    input: NoteInput,
) -> Result<Element, StorageError> {
    let name = input.name.trim();
    let name = if name.is_empty() { UNTITLED_NOTE } else { name };
    let author = viewer.player_id.unwrap_or(viewer.name).trim();
    if author.is_empty() {
        return Err(StorageError::InvalidInput("a note needs an author".into()));
    }
    let mut extra = Extra::new();
    extra.insert("author".to_owned(), Value::String(author.to_owned()));
    extra.insert(
        "authorName".to_owned(),
        Value::String(viewer.name.trim().to_owned()),
    );
    extra.insert("shared".to_owned(), Value::Bool(input.shared == Some(true)));
    let created = state.create_element(NOTE_KIND, name, Some(extra))?;
    // A new file opens with its name as a heading; a note's title is its
    // name already, so the body is what the author wrote and nothing else.
    let saved = state.save_element_unseen(SaveElementInput {
        id: created.meta.id.clone(),
        name: created.meta.name.clone(),
        tags: Vec::new(),
        body: input.body,
        extra: Some(created.meta.extra.clone()),
        base_version: Some(created.version.clone()),
    })?;
    let all = state.list_elements()?;
    let visible = shared_ids(&all, Some(viewer));
    Ok(sanitize_element(saved, &visible, true))
}

/// Replaces the title, body and sharing of a note the viewer wrote. `None`
/// when there is no such note or it is not theirs.
pub fn update_note(
    state: &AppState,
    id: &str,
    viewer: &Viewer<'_>,
    input: NoteInput,
) -> Result<Option<Element>, StorageError> {
    let element = match state.read_element(id) {
        Ok(e) => e,
        Err(StorageError::ElementNotFound(_)) => return Ok(None),
        Err(e) => return Err(e),
    };
    if !is_own_note(&element.meta.kind, &element.meta.extra, viewer) {
        return Ok(None);
    }
    let name = input.name.trim();
    let name = if name.is_empty() {
        element.meta.name.clone()
    } else {
        name.to_owned()
    };
    let mut extra = element.meta.extra.clone();
    if let Some(shared) = input.shared {
        extra.insert("shared".to_owned(), Value::Bool(shared));
    }
    let saved = state.save_element_unseen(SaveElementInput {
        id: element.meta.id.clone(),
        name,
        tags: element.meta.tags.clone(),
        body: input.body,
        extra: Some(extra),
        base_version: input.base_version,
    })?;
    let all = state.list_elements()?;
    let visible = shared_ids(&all, Some(viewer));
    Ok(Some(sanitize_element(saved, &visible, true)))
}

/// Deletes a note the viewer wrote, file and all. `false` when there is no
/// such note or it is not theirs.
pub fn delete_note(state: &AppState, id: &str, viewer: &Viewer<'_>) -> Result<bool, StorageError> {
    let element = match state.read_element(id) {
        Ok(e) => e,
        Err(StorageError::ElementNotFound(_)) => return Ok(false),
        Err(e) => return Err(e),
    };
    if !is_own_note(&element.meta.kind, &element.meta.extra, viewer) {
        return Ok(false);
    }
    state.delete_element(id)?;
    Ok(true)
}

/// Whether a player may edit a character's sheet: the element is shared,
/// is a character, and its sheet names them as `owner`.
pub fn can_edit_sheet(e: &Element, viewer: &Viewer<'_>) -> bool {
    if e.meta.kind != "character" || !page_visible_to(&e.meta.kind, &e.meta.extra, Some(viewer)) {
        return false;
    }
    sheet_owner(&e.meta.extra).is_some_and(|o| {
        let o = o.trim();
        // A paired player's stable identifier is never a guest name.
        !o.is_empty()
            && (viewer.player_id == Some(o)
                || (!crate::storage::looks_like_uuid(o)
                    && o.eq_ignore_ascii_case(viewer.name.trim())))
    })
}

fn sheet_owner(extra: &Extra) -> Option<&str> {
    extra
        .get("sheet")
        .and_then(Value::as_object)
        .and_then(|s| s.get("owner"))
        .and_then(Value::as_str)
}

/// Only the owner of a visible sheet can submit edits. The check and the
/// write both run under the campaign lock. Respond with the player projection.
pub fn update_sheet(
    state: &AppState,
    id: &str,
    viewer: &Viewer<'_>,
    sheet: Value,
    base_version: &str,
    patch: bool,
) -> Result<Option<Element>, StorageError> {
    let Some(saved) = state.save_player_sheet(id, viewer, sheet, base_version, patch)? else {
        return Ok(None);
    };
    let all = state.list_elements()?;
    let visible = shared_ids(&all, Some(viewer));
    Ok(Some(sanitize_element(saved, &visible, false)))
}

/// Checks a player's token move and prepares the save that makes it. Only
/// the token's place changes; the rest of the encounter stays exactly as the
/// GM has it. The caller saves the result the way a GM edit is saved, so a
/// screen showing this encounter is redrawn instead of withdrawn.
pub fn token_move(
    state: &AppState,
    id: &str,
    viewer: &Viewer<'_>,
    combatant: &str,
    cell: [i64; 2],
) -> Result<Result<SaveElementInput, battle::Refusal>, StorageError> {
    state.refresh_table()?;
    // The player's own copy says whether they can see the encounter at all
    // and which board, if any, they are playing on.
    let Some((shared, version)) = shared_versions(state, Some(viewer), true)?
        .into_iter()
        .find(|(summary, _)| summary.meta.id == id && summary.meta.kind == "encounter")
    else {
        return Ok(Err(battle::Refusal::NotShared));
    };
    let element = match state.read_element(id) {
        Ok(e) if e.meta.id == id && e.version == version => e,
        Ok(_) | Err(StorageError::ElementNotFound(_)) => {
            return Ok(Err(battle::Refusal::NotShared));
        }
        Err(e) => return Err(e),
    };
    let owns = |page: &str| {
        state
            .read_element(page)
            .is_ok_and(|e| e.meta.id == page && can_edit_sheet(&e, viewer))
    };
    let index = match battle::check_move(
        &element.meta.extra,
        shared.meta.extra.get(battle::BOARD),
        combatant,
        cell,
        owns,
    ) {
        Ok(index) => index,
        Err(refusal) => return Ok(Err(refusal)),
    };
    let mut extra = element.meta.extra.clone();
    if let Some(row) = extra
        .get_mut("combatants")
        .and_then(Value::as_array_mut)
        .and_then(|rows| rows.get_mut(index))
        .and_then(Value::as_object_mut)
    {
        row.insert("pos".to_owned(), json!(cell));
    }
    // The version read above is the base: a GM edit in between wins and the
    // player's client reports the conflict.
    Ok(Ok(SaveElementInput {
        id: element.meta.id,
        name: element.meta.name,
        tags: element.meta.tags,
        body: element.body,
        extra: Some(extra),
        base_version: Some(element.version),
    }))
}

/// Relative asset paths players may fetch: the images of shared maps, the
/// portraits of shared elements and the PDFs of shared documents.
pub fn shared_asset_paths(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
) -> Result<HashSet<String>, StorageError> {
    let mut out = HashSet::new();
    for e in shared_summaries(state, viewer)? {
        if e.meta.kind == "map"
            && let Some(image) = e.meta.extra.get("image").and_then(Value::as_str)
        {
            out.insert(image.to_owned());
        }
        if let Some(portrait) = e.meta.extra.get("portrait").and_then(Value::as_str) {
            out.insert(portrait.to_owned());
        }
        if e.meta.kind == "document"
            && let Some(file) = e.meta.extra.get("file").and_then(Value::as_str)
        {
            out.insert(file.to_owned());
        }
        if let Some(board) = battle::image(&e.meta.kind, &e.meta.extra) {
            out.insert(board.to_owned());
        }
    }
    Ok(out)
}

fn sanitize_summary(mut e: ElementSummary, visible: &HashSet<String>) -> ElementSummary {
    e.links.retain(|id| visible.contains(id));
    sanitize_extra(&e.meta.kind, &mut e.meta.extra, visible);
    e
}

fn sanitize_element(mut e: Element, visible: &HashSet<String>, own_note: bool) -> Element {
    sanitize_extra(&e.meta.kind, &mut e.meta.extra, visible);
    // An editor will write its input back on the next edit. A redacted draft
    // would permanently replace the author's note, even on a title change.
    if !own_note {
        e.body = markdown::project(&e.body, Some(visible)).0;
    }
    e.links = extract_links(&e.body);
    e.links.retain(|id| visible.contains(id));
    e
}

/// Public-section Markdown for the backlink index, before audience filtering.
pub fn player_body(body: &str) -> (String, bool) {
    markdown::project(body, None)
}

// Only the explicitly named labels on these rows are eligible on TVs.
// The regular player order retains its public names and conditions.
fn public_combatant(row: &Value) -> bool {
    row.is_object()
        && row.get("hidden").is_none_or(|v| v == false)
        && row.get("shared").is_none_or(|v| v == true)
        && row
            .get("audience")
            .is_none_or(|v| v.as_array().is_some_and(Vec::is_empty))
}

fn player_order(extra: &mut Extra, visible: &HashSet<String>) {
    let Some(value) = extra.remove("combatants") else {
        return;
    };
    let Value::Array(items) = value else {
        return;
    };
    let turn = extra.get("turn").and_then(Value::as_u64).unwrap_or(0);
    let mut public = Vec::with_capacity(items.len());
    let mut next_turn = None;
    let count = items.len();
    for (i, mut row) in items.into_iter().enumerate() {
        if !public_combatant(&row) {
            continue;
        }
        if i as u64 == turn {
            next_turn = Some(public.len());
        }
        if let Some(obj) = row.as_object_mut() {
            for key in [
                "notes",
                "hp",
                "hpMax",
                "ac",
                "showOnScreen",
                "screenName",
                "audience",
                "hidden",
                "shared",
            ] {
                obj.remove(key);
            }
            drop_private_ref(obj, "element", visible);
        }
        public.push(row);
    }
    if public.len() != count {
        extra.insert("turn".into(), json!(next_turn));
    }
    extra.insert("combatants".into(), Value::Array(public));
}

fn sanitize_extra(kind: &str, extra: &mut Extra, visible: &HashSet<String>) {
    // Kind changes retain the private frontmatter on disk.
    extra.remove("beats");
    // The map a fight is played on is the GM's reference. Players are given
    // a board instead (`battle::project`).
    extra.remove("battle");
    extra.remove("relations");
    for key in GM_ONLY {
        extra.remove(key);
    }
    if !has_public_status(kind) {
        extra.remove("status");
    }
    if kind != "encounter" {
        extra.remove("combatants");
    }
    if kind != "map" {
        for key in ["image", "pins", "routes", "territories", drawing::KEY] {
            extra.remove(key);
        }
    }
    if kind != "document" {
        extra.remove("file");
    }
    for key in ["file", "image", "portrait"] {
        if extra.get(key).and_then(Value::as_str).is_some_and(|path| {
            path.replace('\\', "/")
                .to_ascii_lowercase()
                .starts_with("assets/screen/")
        }) {
            extra.remove(key);
        }
    }
    match kind {
        "map" => map::sanitize(extra, visible),
        "session" => drop_private_ref(extra, "arc", visible),
        "encounter" => player_order(extra, visible),
        "journal" => {
            let private_scope = extra
                .get("scope")
                .and_then(Value::as_object)
                .and_then(|scope| scope.get("id"))
                .and_then(Value::as_str)
                .is_some_and(|id| !visible.contains(id));
            if private_scope {
                extra.insert("scope".to_owned(), json!({ "type": "campaign" }));
            }
        }
        _ => {}
    }
}

/// Removes `key` from `obj` when it names an element that is not visible.
fn drop_private_ref(obj: &mut Map<String, Value>, key: &str, visible: &HashSet<String>) {
    let private = obj
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|id| !visible.contains(id));
    if private {
        obj.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "11111111-2222-3333-4444-555555555555";
    const B: &str = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

    fn project(body: &str, visible: &HashSet<String>) -> String {
        markdown::project(body, Some(visible)).0
    }

    fn visible(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn only_a_missing_or_empty_audience_shares_with_everyone() {
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let tam = Viewer {
            name: "Tam",
            player_id: Some(B),
        };
        let guest = Viewer {
            name: "Mira",
            player_id: None,
        };
        let mut extra = Extra::new();
        extra.insert("shared".into(), json!(true));
        assert!(visible_to(&extra, None));
        extra.insert("audience".into(), json!([]));
        assert!(visible_to(&extra, Some(&guest)));
        extra.insert("audience".into(), json!([A]));
        assert!(visible_to(&extra, Some(&mira)));
        assert!(!visible_to(&extra, Some(&tam)));
        assert!(!visible_to(&extra, Some(&guest)));
        assert!(!visible_to(&extra, None));
        extra.insert("audience".into(), json!([A, B]));
        assert!(visible_to(&extra, Some(&tam)));

        for invalid in [
            json!(null),
            json!(A),
            json!({"id": A}),
            json!([false]),
            json!([A, null]),
            json!([A, 3]),
            json!([A, ""]),
            json!([" ", A]),
            json!([A, "two words"]),
        ] {
            extra.insert("audience".into(), invalid);
            for viewer in [None, Some(&guest), Some(&mira), Some(&tam)] {
                assert!(!visible_to(&extra, viewer), "{extra:?} {viewer:?}");
            }
        }
    }

    #[test]
    fn a_malformed_restriction_withdraws_the_handout_and_its_pdf() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        let file = "assets/docs/letter.pdf";
        let extra = json!({"shared": true, "audience": [A], "file": file});
        let fields = serde_json::from_value(extra).unwrap();
        let page = state
            .create_element("document", "Letter", Some(fields))
            .unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let viewer = Some(&mira);
        assert!(shared_asset_paths(&state, viewer).unwrap().contains(file));
        assert!(shared_asset_paths(&state, None).unwrap().is_empty());

        // Simulate a hand edit before the watcher has sent a notification.
        let path = folder.path().join(&page.meta.path);
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, text.replace(A, "null")).unwrap();
        let edited = state.read_element(&page.meta.id).unwrap();
        assert_eq!(edited.meta.extra["audience"], json!([null]));
        assert!(shared_asset_paths(&state, viewer).unwrap().is_empty());
        assert!(shared_summaries(&state, viewer).unwrap().is_empty());
        let body = shared_element(&state, &page.meta.id, viewer).unwrap();
        assert!(body.is_none());
    }

    #[test]
    fn link_index_and_table_share_the_same_uuid_rules() {
        let body = format!("🧙 [旅館](cf://element/{}) — café", B.to_uppercase());
        assert_eq!(extract_links(&body), vec![B]);
        assert_eq!(project(&body, &visible(&[B])), body);
        assert_eq!(project(&body, &visible(&[])), "🧙 (hidden) — café");
        let malformed = format!("[?](cf://element/{}🧙)", &B[..35]);
        assert!(extract_links(&malformed).is_empty());
        assert_eq!(project(&malformed, &visible(&[])), "(hidden)");
    }

    #[test]
    fn private_and_unresolved_labels_are_hidden_without_flattening_public_markdown() {
        let body = format!(
            "[**Bob**](cf://element/{A}) at [the **inn**](cf://element/{B} \"Secret\"). \
             See [docs](https://example.com), [Secret](cf://element/nope), \
             [Secret][missing] and ![Secret](CF://element/{B})."
        );
        assert_eq!(
            project(&body, &visible(&[A])),
            format!(
                "[**Bob**](cf://element/{A}) at (hidden). See [docs](https://example.com), (hidden), (hidden) and (hidden)."
            )
        );
    }

    #[test]
    fn nested_labels_are_redacted_and_incomplete_targets_are_withheld() {
        let body = format!("[Dara [NPC]](cf://element/{A})");
        assert_eq!(project(&body, &visible(&[])), "(hidden)");
        assert_eq!(project(&body, &visible(&[A])), body);
        for body in [
            format!("[A](cf://element/{A})](cf://element/{B})"),
            format!("[Secret](cf://element/{A}"),
            format!("[Secret][a]\n\n[a]: cf://element/{A}\n[a]: cf://element/{B}"),
        ] {
            assert!(project(&body, &visible(&[])).is_empty());
        }
    }

    #[test]
    fn private_and_incomplete_code_examples_do_not_erase_other_public_text() {
        let body = format!(
            "[Inn](cf://element/{A}) and `[Secret](cf://element/nope)`.\n\n~~~md\n[Secret](cf://element/{B})\n~~~\n\nThe bell rings."
        );
        let projected = project(&body, &visible(&[A]));
        assert_eq!(
            projected,
            format!("[Inn](cf://element/{A}) and (hidden).\n\n(hidden)\n\nThe bell rings.")
        );
        assert_eq!(extract_links(&player_body(&body).0), [A, B]);
        let public = format!("See `[Inn](cf://element/{A})`.");
        assert_eq!(project(&public, &visible(&[A])), public);
    }

    #[test]
    fn reference_targets_are_resolved_before_slicing_and_do_not_leak_definitions() {
        let body = format!(
            "## Players know\n[Inn][place] and [**Secret**][private].\n\n\
             [private]: cf://element/{B} \"Secret\"\n\n## GM\nSecret\n\n\
             [place]: cf://element/{A} \"Secret\""
        );
        assert_eq!(
            project(&body, &visible(&[A])),
            format!("[Inn](cf://element/{A}) and (hidden).")
        );
        assert_eq!(extract_links(&player_body(&body).0), [A, B]);
        assert_eq!(project(&body, &visible(&[])), "(hidden) and (hidden).");
    }

    #[test]
    fn player_body_uses_the_same_boundaries_as_the_handout() {
        let public = "A **bell**.\n\n### Rumours\n- [x] Twice.\n\n~~~md\n## Example\n~~~";
        let body = format!(
            "Secret\n\n~~~md\n## Players know\nDecoy\n~~~\nSecret too\n\n  ## What the players know: ##\n\n{public}\n\n   ## GM\nHidden"
        );
        assert_eq!(player_body(&body), (public.into(), true));
        assert_eq!(
            player_body("Players\nknow\n----\n\n    code\n\nGM\n----\nSecret"),
            ("    code".into(), true)
        );
        for body in [
            "Secret\r\n## Players know\r\n   ## GM\r\nSecret",
            "## Players know\n\n# GM\nSecret",
            "## Players know\n",
        ] {
            assert_eq!(player_body(body), (String::new(), true), "{body}");
        }
        for body in [
            "~~~md\n## Players know\n~~~\nSecret",
            "## Players know\nOpen\n## Player-facing\nSecret",
            "> ## Players know\nSecret",
            "## Players know\nOpen\n\n    ## GM\n\nSecret",
            "## Players know\nOpen\n    ## GM\nSecret",
            "## Players know\nOpen\n~~~md\n## GM\nSecret",
            "Secret\r## Players know\nOpen",
        ] {
            assert!(player_body(body).0.is_empty(), "{body}");
        }
    }

    #[test]
    fn author_edits_original_markdown_while_others_receive_the_public_projection() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let author = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let other = Viewer {
            name: "Tam",
            player_id: Some(B),
        };
        let body =
            format!("Draft\n## Players know\nMeet [Secret](cf://element/{B}).\n  ## GM\nPrivate");
        let saved = create_note(
            &state,
            &author,
            NoteInput {
                name: "Note".into(),
                body: body.clone(),
                shared: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        let id = &saved.meta.id;
        let read = |viewer| shared_element(&state, id, Some(viewer)).unwrap().unwrap();
        assert_eq!(saved.body.trim(), body);
        let original = read(&author);
        assert_eq!(original.body.trim(), body);
        assert!(original.links.is_empty());
        assert_eq!(read(&other).body, "Meet (hidden).");
        let renamed = update_note(
            &state,
            id,
            &author,
            NoteInput {
                name: "Renamed".into(),
                body: original.body,
                base_version: Some(original.version),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(renamed.body.trim(), body);
        assert_eq!(state.read_element(id).unwrap().body.trim(), body);
        assert_eq!(read(&other).body, "Meet (hidden).");
    }

    #[test]
    fn whole_body_without_a_players_section() {
        let (body, found) = player_body("# Villain\n\nSecret plans.");
        assert!(!found);
        assert_eq!(body, "# Villain\n\nSecret plans.");
    }

    #[test]
    fn only_the_players_section_is_kept() {
        let body = "Secret plans here.\n\n## Players know\n\nA kindly merchant.\n\n### Rumours\n\nHe travels a lot.\n\n## GM notes\n\nHe is the lich.\n";
        let (out, found) = player_body(body);
        assert!(found);
        assert_eq!(
            out,
            "A kindly merchant.\n\n### Rumours\n\nHe travels a lot."
        );
    }

    #[test]
    fn players_heading_variants_and_levels() {
        let (out, found) = player_body("# What the players know:\nSeen once.\n# Truth\nNo.");
        assert!(found);
        assert_eq!(out, "Seen once.");
        assert!(!player_body("## Players knowledge\nx").1);
        assert!(!player_body("#NotAHeading players know\nx").1);
    }

    #[test]
    fn maps_keep_only_shared_items_and_visible_links() {
        let mut extra: Extra = serde_json::from_value(json!({
            "pins": [
                { "id": "p1", "shared": true, "element": A, "x":"hidden coordinate", "y":1 },
                { "id": "p2", "shared": true, "element": B, "label":"Crossing", "notes":"hidden notes" },
                { "id": "p3", "element": A }
            ],
            "routes": [
                { "id": "r1" },
                { "id": "r2", "shared": true, "points":[{"x":20,"y":10,"gm":"hidden"},{"x":"hidden point","y":7}] },
                { "id": "r3", "shared": true, "audience": ["mira"] },
                { "id": "r4", "shared": true, "audience": null }
            ],
            "territories": [{ "id": "t1", "shared": false }]
        }))
        .unwrap();
        sanitize_extra("map", &mut extra, &visible(&[A]));
        let pins = extra["pins"].as_array().unwrap();
        assert_eq!(pins.len(), 2);
        assert_eq!(pins[0]["element"], json!(A));
        assert!(pins[1].get("element").is_none());
        assert_eq!(pins[1]["label"], "Crossing");
        assert_eq!(extra["routes"][0]["color"], "#7dd3fc");
        assert_eq!(extra["routes"][0]["points"], json!([{"x":20,"y":10}]));
        assert!(!json!(extra).to_string().contains("hidden"));
        assert_eq!(extra["routes"].as_array().unwrap().len(), 1);
        assert!(extra["territories"].as_array().unwrap().is_empty());
    }

    #[test]
    fn a_shared_map_shows_its_drawings_except_hidden_ones_and_other_pages_show_none() {
        let page = json!({
            "drawings": [
                { "id": "w", "kind": "wall", "points": "0,0 70,0", "gm": "hidden note" },
                { "id": "s", "kind": "wall", "points": "0,0 0,70", "hidden": true }
            ]
        });
        let mut map: Extra = serde_json::from_value(page.clone()).unwrap();
        sanitize_extra("map", &mut map, &visible(&[]));
        assert_eq!(
            map["drawings"],
            json!([{ "id": "w", "kind": "wall", "points": "0,0 70,0",
                     "color": "#2b2b2b", "width": 4.0 }])
        );
        let mut location: Extra = serde_json::from_value(page).unwrap();
        sanitize_extra("location", &mut location, &visible(&[]));
        assert!(!location.contains_key("drawings"));
    }

    #[test]
    fn private_fields_are_removed_from_every_kind_of_page() {
        for kind in [
            "arc",
            "session",
            "encounter",
            "journal",
            "note",
            "random-table",
            "character",
            "creature",
            "faction",
            "location",
            "map",
            "item",
            "document",
            "quest",
            "event",
            "lore",
            "custom",
        ] {
            let mut extra: Extra = serde_json::from_value(json!({
                "status": "active", "custom": "kept",
                "relations": [{ "id": "r1", "element": B, "label": "secretly serves" }],
                "secret": { "learned": [] }, "theory": { "pins": [] }
            }))
            .unwrap();
            sanitize_extra(kind, &mut extra, &visible(&[A, B]));
            for key in ["relations", "secret", "theory"] {
                assert!(!extra.contains_key(key), "{kind} sent {key}");
            }
            // A quest changed to lore must not start sending its status.
            let play = matches!(kind, "arc" | "session" | "encounter");
            assert_eq!(extra.contains_key("status"), play, "{kind}");
            assert_eq!(extra["custom"], "kept");
        }
    }

    #[test]
    fn relations_stay_on_disk_and_out_of_every_player_response() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let relations = json!([{
            "id": "row-1", "element": B, "label": "secretly serves", "inverse": "served by"
        }]);
        let clean = |response: Value| {
            let raw = response.to_string();
            for private in ["relations", "row-1", B, "secretly serves", "served by"] {
                assert!(!raw.contains(private), "{private} in {raw}");
            }
        };
        let fields = |value: Value| Some(serde_json::from_value::<Extra>(value).unwrap());

        let ivel = state
            .create_element(
                "character",
                "Ivel",
                fields(json!({
                    "shared": true, "relations": relations.clone(),
                    "sheet": { "owner": A, "hp": { "max": 10, "current": 10 } }
                })),
            )
            .unwrap();
        for viewer in [None, Some(&mira)] {
            let list = shared_summaries(&state, viewer).unwrap();
            assert_eq!(list.len(), 1);
            clean(json!(list));
            clean(json!(
                shared_element(&state, &ivel.meta.id, viewer)
                    .unwrap()
                    .unwrap()
            ));
        }
        let saved = update_sheet(
            &state,
            &ivel.meta.id,
            &mira,
            json!({ "version": 1, "changes": [{ "path": ["hp", "current"], "value": 4 }] }),
            &ivel.version,
            true,
        )
        .unwrap()
        .unwrap();
        assert_eq!(saved.meta.extra["sheet"]["hp"]["current"], 4);
        clean(json!(saved));

        let note = state
            .create_element(
                NOTE_KIND,
                "Ledger",
                fields(json!({ "author": A, "relations": relations.clone() })),
            )
            .unwrap();
        let input = NoteInput {
            body: "Paid twice.".into(),
            ..Default::default()
        };
        let saved = update_note(&state, &note.meta.id, &mira, input)
            .unwrap()
            .unwrap();
        clean(json!(saved));

        // A player's save must not delete what they were not shown.
        for id in [&ivel.meta.id, &note.meta.id] {
            let page = state.read_element(id).unwrap();
            assert_eq!(page.meta.extra["relations"], relations);
        }
    }

    #[test]
    fn secret_and_theory_pages_cannot_be_shared() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let mut ids = Vec::new();
        for (kind, extra) in [
            ("secret", json!({ "shared": true })),
            ("theory", json!({ "shared": true, "audience": [A] })),
            // Another kind keeps the old frontmatter, however it is written.
            (
                "lore",
                json!({ "shared": true, "secret": { "learned": [] } }),
            ),
            ("location", json!({ "shared": true, "theory": null })),
            (
                "character",
                json!({ "shared": true, "secret": {}, "sheet": { "owner": A } }),
            ),
        ] {
            let fields = serde_json::from_value(extra).unwrap();
            let page = state.create_element(kind, "Hidden", Some(fields)).unwrap();
            assert!(!can_edit_sheet(&page, &mira));
            ids.push(page.meta.id);
        }
        let links = ids
            .iter()
            .map(|id| format!("[Name](cf://element/{id})"))
            .collect::<Vec<_>>()
            .join(" ");
        let fields = serde_json::from_value(json!({ "shared": true })).unwrap();
        let open = state.create_element("lore", "Open", Some(fields)).unwrap();
        state
            .save_element_unseen(SaveElementInput {
                id: open.meta.id.clone(),
                name: open.meta.name.clone(),
                tags: Vec::new(),
                body: links,
                extra: None,
                base_version: None,
            })
            .unwrap();
        for viewer in [None, Some(&mira)] {
            let list = shared_summaries(&state, viewer).unwrap();
            assert_eq!(list.len(), 1, "{list:?}");
            assert_eq!(list[0].meta.id, open.meta.id);
            assert!(list[0].links.is_empty());
            for id in &ids {
                assert!(shared_element(&state, id, viewer).unwrap().is_none());
            }
            let page = shared_element(&state, &open.meta.id, viewer)
                .unwrap()
                .unwrap();
            assert!(!page.body.contains("Name"), "{}", page.body);
        }
        // A TV shows the same text as players, without the hidden names.
        let handout = screen_handout(&state, &open.meta.id).unwrap();
        assert!(!handout.text.contains("Name"), "{}", handout.text);
    }

    #[test]
    fn a_shared_random_table_reveals_nothing_until_the_gm_writes_for_players() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let shared = || Some(serde_json::from_value::<Extra>(json!({ "shared": true })).unwrap());
        // The linked page is shared too, so only the section keeps its label out.
        let inn = state.create_element("location", "Inn", shared()).unwrap();
        let page = state
            .create_element("random-table", "Dockside rumours", shared())
            .unwrap();
        let body = format!(
            "| d6  | Rumour |\n| --- | --- |\n| 1-3 | Smugglers land `2d6` crates |\n\
             | 4-6 | Ask at [the back door](cf://element/{}) |\n\n\
             ## Notes\n\nThe captain lies.\n\n## Players know\n\n",
            inn.meta.id
        );
        let saved = state
            .save_element_unseen(SaveElementInput {
                id: page.meta.id.clone(),
                name: page.meta.name.clone(),
                tags: vec!["harbour".into()],
                body: body.clone(),
                extra: None,
                base_version: None,
            })
            .unwrap();
        assert_eq!(saved.body.trim_end(), body.trim_end());
        for viewer in [None, Some(&mira)] {
            let list = shared_summaries(&state, viewer).unwrap();
            let summary = list.iter().find(|e| e.meta.id == page.meta.id).unwrap();
            assert_eq!(summary.meta.name, "Dockside rumours");
            assert!(summary.links.is_empty());
            let open = shared_element(&state, &page.meta.id, viewer)
                .unwrap()
                .unwrap();
            assert!(open.body.trim().is_empty(), "{}", open.body);
            assert!(open.links.is_empty());
            let raw = json!([list, open]).to_string();
            // Not a bare "d6", which a random ID can hold.
            for private in ["Rumour", "| d6", "Smugglers", "back door", "captain"] {
                assert!(!raw.contains(private), "{private} in {raw}");
            }
        }
        let handout = screen_handout(&state, &page.meta.id);
        assert!(!handout.is_ok_and(|h| h.text.contains("Rumour") || h.text.contains("back door")));
    }

    #[test]
    fn a_shared_improvised_npc_reveals_only_its_name() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let extra = |fields| Some(serde_json::from_value::<Extra>(fields).unwrap());
        let friend = state
            .create_element("character", "Ivel", extra(json!({ "shared": true })))
            .unwrap();
        let npc = state
            .create_element("character", "Tamsel Ketch", extra(json!({ "role": "npc" })))
            .unwrap();
        let save = |fields| {
            state
                .save_element_unseen(SaveElementInput {
                    id: npc.meta.id.clone(),
                    name: npc.meta.name.clone(),
                    tags: vec![],
                    body: format!(
                        "## At a glance\n\n- **Want:** Get even with [the harbourmaster](cf://element/{}).\n\
                         - **Quirk:** Counts coins aloud.\n\n## Notes\n\n\n## Players know\n\n",
                        friend.meta.id
                    ),
                    extra: extra(fields),
                    base_version: None,
                })
                .unwrap()
        };
        save(json!({ "role": "npc" }));
        assert!(
            shared_element(&state, &npc.meta.id, Some(&mira))
                .unwrap()
                .is_none()
        );

        save(json!({ "role": "npc", "shared": true }));
        let list = shared_summaries(&state, Some(&mira)).unwrap();
        let summary = list.iter().find(|e| e.meta.id == npc.meta.id).unwrap();
        let open = shared_element(&state, &npc.meta.id, Some(&mira))
            .unwrap()
            .unwrap();
        let raw = json!([summary, open]).to_string();
        assert!(raw.contains("Tamsel Ketch"));
        for private in [
            "glance",
            "Want",
            "harbourmaster",
            "Quirk",
            "coins",
            "mprovise",
        ] {
            assert!(!raw.contains(private), "{private} in {raw}");
        }
        assert!(!raw.contains(&friend.meta.id), "{raw}");
    }

    #[test]
    fn a_players_own_note_stays_theirs_without_its_private_fields() {
        let extra: Extra =
            serde_json::from_value(json!({ "author": A, "shared": true, "secret": {} })).unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        assert!(can_see(NOTE_KIND, &extra, Some(&mira)));
        assert!(!can_see(NOTE_KIND, &extra, None));
    }

    #[test]
    fn private_records_do_not_change_an_approved_page() {
        let page = |kind: &str, extra: Value| Element {
            meta: serde_json::from_value(json!({
                "id": A, "type": kind, "name": "Page", "createdAt": "", "updatedAt": ""
            }))
            .map(|mut meta: crate::storage::ElementMeta| {
                meta.extra = serde_json::from_value(extra).unwrap();
                meta
            })
            .unwrap(),
            links: Vec::new(),
            body: "Text".into(),
            version: "1".into(),
        };
        let revision = |kind, extra| scene::scene_revision(&page(kind, extra)).unwrap();
        let plain = revision("quest", json!({}));
        assert_eq!(
            plain,
            revision("quest", json!({ "relations": [{ "id": "r" }] }))
        );
        assert_eq!(plain, revision("quest", json!({ "status": "dropped" })));
        assert_ne!(plain, revision("quest", json!({ "other": 1 })));
        // An encounter's status is on screen, so it still counts.
        assert_ne!(
            revision("encounter", json!({ "status": "planned" })),
            revision("encounter", json!({ "status": "running" }))
        );
    }

    #[test]
    fn sessions_lose_beats_and_private_arcs() {
        let mut extra: Extra = serde_json::from_value(json!({
            "number": 3, "beats": [{ "id": "b" }], "arc": B
        }))
        .unwrap();
        sanitize_extra("session", &mut extra, &visible(&[A]));
        assert!(extra.get("beats").is_none());
        assert!(extra.get("arc").is_none());
        assert_eq!(extra["number"], json!(3));
    }

    #[test]
    fn players_do_not_receive_private_turns_or_beat_links_from_reclassified_pages() {
        let original: Extra = serde_json::from_value(json!({
          "turn":3,"status":"running","beats":[{"id":"secret"}],
          "combatants":[{"name":"first","screenName":"A","showOnScreen":true,"hp":10},
            {"name":"private","hidden":true},{"name":"limited","audience":[A]},
            {"name":"last","element":A,"notes":"private note"},{"name":"broken","shared":null}]
        }))
        .unwrap();
        let mut page = original.clone();
        sanitize_extra("encounter", &mut page, &visible(&[A]));
        assert_eq!(
            page["combatants"],
            json!([{"name":"first"},{"name":"last","element":A}])
        );
        assert_eq!(page["turn"], 1);
        assert!(!page.contains_key("beats"));
        let mut hidden = original.clone();
        hidden.insert("turn".into(), json!(1));
        sanitize_extra("encounter", &mut hidden, &visible(&[A]));
        assert!(hidden["turn"].is_null());
        let mut changed = original;
        sanitize_extra("location", &mut changed, &visible(&[A]));
        assert!(!changed.contains_key("beats") && !changed.contains_key("combatants"));
    }

    #[test]
    fn encounters_lose_combatant_notes_and_private_links() {
        let mut extra: Extra = serde_json::from_value(json!({
            "status": "running", "round": 2, "turn": 1,
            "combatants": [
                { "id": "c1", "element": A, "name": "Ivel", "hp": 12, "notes": "secretly the lich" },
                { "id": "c2", "element": B, "name": "Goblin", "hp": 7, "notes": "flees at half" },
                { "id": "c3", "name": "Guard", "hp": 11 }
            ]
        }))
        .unwrap();
        sanitize_extra("encounter", &mut extra, &visible(&[A]));
        let combatants = extra["combatants"].as_array().unwrap();
        assert_eq!(combatants.len(), 3);
        assert_eq!(combatants[0]["element"], json!(A));
        assert!(combatants[1].get("element").is_none());
        assert!(combatants.iter().all(|c| c.get("notes").is_none()));
        assert!(combatants.iter().all(|c| c.get("hp").is_none()));
        assert_eq!(combatants[1]["name"], json!("Goblin"));
        assert_eq!(extra["round"], json!(2));
    }

    #[test]
    fn notes_reach_their_author_shared_or_not() {
        let private: Extra =
            serde_json::from_value(json!({ "author": A, "authorName": "Mira" })).unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let tam = Viewer {
            name: "Tam",
            player_id: Some(B),
        };
        assert!(can_see("note", &private, Some(&mira)));
        assert!(!can_see("note", &private, Some(&tam)));
        assert!(!can_see("note", &private, None));
        // The author rule is for notes only: a character naming them is not theirs.
        assert!(!can_see("character", &private, Some(&mira)));

        let shared: Extra = serde_json::from_value(json!({ "author": A, "shared": true })).unwrap();
        assert!(can_see("note", &shared, Some(&tam)));
        assert!(can_see("note", &shared, None));
    }

    #[test]
    fn notes_from_before_pairing_match_the_table_name() {
        let extra: Extra = serde_json::from_value(json!({ "author": "Mira" })).unwrap();
        let unpaired = Viewer {
            name: " mira ",
            player_id: None,
        };
        let other = Viewer {
            name: "Tam",
            player_id: Some(A),
        };
        assert!(is_own_note("note", &extra, &unpaired));
        assert!(!is_own_note("note", &extra, &other));
        let blank: Extra = serde_json::from_value(json!({ "author": "  " })).unwrap();
        assert!(!is_own_note("note", &blank, &unpaired));
    }

    #[test]
    fn journal_scope_falls_back_to_campaign() {
        let mut extra: Extra =
            serde_json::from_value(json!({ "scope": { "type": "session", "id": B } })).unwrap();
        sanitize_extra("journal", &mut extra, &visible(&[A]));
        assert_eq!(extra["scope"], json!({ "type": "campaign" }));
    }
}
