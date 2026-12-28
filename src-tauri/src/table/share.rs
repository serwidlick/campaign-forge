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
//! - A page's file path stays with the GM: a renamed page keeps its old file
//!   name, which can give away what it was called before.
//! - The time a page was last changed is the last time players could see it
//!   change ([`last_public_change`]), so it does not reveal a private edit.
//!   The `version` they get covers only what they were sent
//!   ([`player_version`]); [`save_base`] turns it back into the file's own,
//!   and refuses a save only when what it would overwrite has changed.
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
//!   frontmatter key, whatever their sharing says. Those keys and a
//!   `status` that isn't part of play, such as a quest's, never reach a
//!   player. Hosts must know the rule a release before a feature writes the
//!   key: a remote GM only sets a quest's status on one that reports
//!   `questStatusV1`.
//! - A relation ([`relations`]) needs its own `shared: true`, no audience,
//!   valid wording, and a viewer who can see the pages at both ends. Only
//!   its target and its two wordings are sent, never that one was withheld.
//! - A secret reaches the players the GM has sent it to as a page of its
//!   own making ([`secrets`]). For links on any other page it stays hidden:
//!   what a viewer may open and what they may be told about elsewhere are
//!   two sets, and [`shared_ids`] is the second.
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
//! - The theory board ([`theories`]) reaches players through its own view and
//!   never as a page: each player gets the cards they could know of, and no
//!   sign of the rest. Nobody can put it on a shared screen.
//! - The party stash ([`stash`]) reaches a player only while its plugin is
//!   on for them, and then only what the GM offers: a public name, amounts,
//!   weight and public notes. Its Item page is named only to someone who can
//!   open that page. Prepared entries, the GM's notes, whose character took
//!   something and every other claim's ID stay with the GM.
//! - A pause ([`safety`]) reaches every device in the same words, and never
//!   says who asked for it: nothing here knows. The agreed list goes to
//!   paired players and people who entered the join code, as text without
//!   ids; other guests are told they don't get it.
//! - A roll request ([`rolls`]) reaches whoever was asked, without the
//!   encounter, the others asked or the number the GM hopes for. A result
//!   goes to them, to everyone or to the GM alone, as the GM chose.

use std::collections::{BTreeMap, HashMap, HashSet};

pub mod battle;
pub mod chat;
mod drawing;
pub(crate) mod fog;
mod handout;
mod map;
mod markdown;
pub mod plugins;
mod relations;
pub mod rolls;
pub mod roster;
pub mod safety;
pub(crate) mod scene;
pub mod search;
pub mod secrets;
pub mod stash;
pub(crate) mod theories;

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
pub(crate) use markdown::place_captured;
pub use roster::{RosterEntry, RosterHost, RosterSeat, build_roster};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::storage::{
    AppState, Element, ElementMeta, ElementSummary, Extra, SaveElementInput, StorageError,
    TableEntry, extract_links,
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

/// The one place a caller is matched against an identity a file names: a
/// note's `author`, a sheet's `owner`, who took from the stash. Every
/// "is this theirs" check goes through here, so the rules cannot drift
/// apart.
impl Viewer<'_> {
    /// Whether `stored` names this viewer: their player id once paired, or
    /// else the table name they sit under.
    pub(crate) fn is(&self, stored: &str) -> bool {
        let stored = stored.trim();
        !stored.is_empty() && (self.player_id == Some(stored) || self.is_named(stored))
    }

    /// Whether `stored` is this viewer's table name. A guest's name is
    /// whatever they typed, so anything shaped like an id is never matched
    /// as one: a paired player's id belongs to their device alone.
    pub(crate) fn is_named(&self, stored: &str) -> bool {
        let stored = stored.trim();
        !stored.is_empty()
            && !crate::storage::looks_like_uuid(stored)
            && stored.eq_ignore_ascii_case(self.name.trim())
    }
}

/// Shared, and either for everyone or for this viewer's player.
pub fn visible_to(extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    is_shared(extra) && !scene::protected(extra) && audience_matches(extra, viewer)
}

/// Frontmatter a player may be sent, besides what every shared page has. A
/// key that is not named stays with the GM: one that another program or a
/// later version of the app wrote is private until somebody decides otherwise.
pub(crate) fn player_fields(kind: &str) -> &'static [&'static str] {
    match kind {
        "arc" => &["status"],
        "character" => &["role", "sheet"],
        "creature" => &["statblock"],
        "document" => &["file", "fileName", "fileBytes"],
        // The map a fight is played on is the GM's reference. Players are
        // given a board instead (`battle::project`).
        "encounter" => &["status", "round", "turn", "combatants", battle::BOARD],
        "event" => &["when", "until"],
        "journal" => &["date", "worldDate", "scope"],
        "map" => &[
            "image",
            "width",
            "height",
            "fit",
            "scale",
            "grid",
            "pins",
            "routes",
            "territories",
            drawing::KEY,
        ],
        NOTE_KIND => &["author", "authorName"],
        "session" => &["arc", "number", "date", "worldDate", "status"],
        _ => &[],
    }
}

/// What every shared page may send.
const PAGE_FIELDS: [&str; 3] = ["shared", "audience", "portrait"];

/// What the turn order players see says about each combatant.
pub(crate) const COMBATANT_FIELDS: [&str; 7] = [
    "id",
    "element",
    "name",
    "initiative",
    "conditions",
    "down",
    "pos",
];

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

/// A quest turned into an arc, session or encounter keeps its `status`. Send
/// only the words that kind uses; the apps read any other as not started.
fn is_public_status(kind: &str, status: &Value) -> bool {
    let known: &[&str] = match kind {
        "arc" => &["active", "complete"],
        "session" => &["planned", "played"],
        "encounter" => &["planned", "running", "done"],
        _ => &[],
    };
    status.as_str().is_some_and(|word| known.contains(&word))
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

/// Who, besides the GM, reads the place on a page a captured line goes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Readers {
    /// Everyone at the table; `players` is empty then.
    pub everyone: bool,
    /// Their names, for the GM to confirm.
    pub players: Vec<String>,
}

/// The players who would read a captured line put on this page outside its
/// player section, or `None` when only the GM would. A page without that
/// section is public in full once shared, and a note is always whole to the
/// player who wrote it.
pub(crate) fn readers_of_capture(
    meta: &ElementMeta,
    whole_body: bool,
    players: &[super::players::PlayerRecord],
) -> Option<Readers> {
    let extra = &meta.extra;
    let name = |id: &str| {
        players
            .iter()
            .find(|p| p.id == id)
            .map_or_else(|| id.to_owned(), |p| p.name.clone())
    };
    let mut names = Vec::new();
    if meta.kind == NOTE_KIND
        && let Some(author) = extra.get("author").and_then(Value::as_str)
        && !author.trim().is_empty()
    {
        names.push(name(author.trim()));
    }
    let published = extra.get("fog").and_then(|fog| fog.get("published")) == Some(&json!(true));
    if whole_body && !gm_only(&meta.kind, extra) && (is_shared(extra) || published) {
        let ids = extra.get("audience").and_then(Value::as_array);
        match ids {
            // A broken list blocks sharing for now. Mending it would not ask
            // about this line again, so ask as if it were open to all.
            Some(ids) if !ids.is_empty() && ids.iter().all(Value::is_string) => {
                names.extend(ids.iter().filter_map(Value::as_str).map(name));
            }
            _ => {
                return Some(Readers {
                    everyone: true,
                    players: Vec::new(),
                });
            }
        }
    }
    names.dedup();
    (!names.is_empty()).then_some(Readers {
        everyone: false,
        players: names,
    })
}

/// Whether `extra` names the viewer as its `author`: their player id since
/// pairing, or the table name they joined with before that.
fn is_author(extra: &Extra, viewer: &Viewer<'_>) -> bool {
    extra
        .get("author")
        .and_then(Value::as_str)
        .is_some_and(|author| viewer.is(author))
}

/// A note this viewer wrote: theirs to read, change and delete.
pub fn is_own_note(kind: &str, extra: &Extra, viewer: &Viewer<'_>) -> bool {
    kind == NOTE_KIND && is_author(extra, viewer)
}

/// Shared with this viewer, or a note of their own.
fn can_see(kind: &str, extra: &Extra, viewer: Option<&Viewer<'_>>) -> bool {
    page_visible_to(kind, extra, viewer)
        || (!extra.contains_key("fog") && viewer.is_some_and(|v| is_own_note(kind, extra, v)))
}

/// Ids of every element a page sent to the viewer may point at.
pub(super) fn shared_ids(all: &[Shared]) -> HashSet<String> {
    all.iter()
        .filter(|s| s.linkable)
        .map(|s| s.summary.meta.id.clone())
        .collect()
}

/// A page as one viewer may see it.
pub(super) struct Shared {
    pub summary: ElementSummary,
    /// The file's own version. Never sent to a player.
    pub version: String,
    /// The whole text, before anything is withheld. Of a secret, only its
    /// part for players.
    body: std::sync::Arc<str>,
    own_note: bool,
    /// Whether other pages may point at this one.
    linkable: bool,
}

impl Shared {
    /// Changes whenever this viewer would read something different.
    pub fn player_version(&self, visible: &HashSet<String>) -> String {
        let body = player_text(&self.body, visible, self.own_note);
        player_version(&self.summary.meta, &body)
    }
}

/// How [`player_version`] values are made, sent along with them. Devices
/// remember the value of each page they opened, and compare only values of
/// one scheme: after an upgrade that raises it they take every page as it is
/// then, instead of marking all of them as updated.
pub(super) const VERSION_SCHEME: u32 = 1;

/// A fingerprint of what a player receives of a page, sent to them in place
/// of the file's version. That one changes with every private edit.
///
/// Players use it to mark a page as updated, so it leaves out `audience`:
/// sharing a page with one more player changes nothing for the rest. When a
/// release gives unchanged pages another value, raise [`VERSION_SCHEME`].
///
/// On a character or a note, a second part after a `-` covers only what the
/// player's own save replaces. Clients send the whole back unread.
fn player_version(meta: &ElementMeta, body: &str) -> String {
    let extra: BTreeMap<_, _> = (meta.extra.iter())
        .filter(|(key, _)| *key != "audience")
        .collect();
    // Writing a page can add a line end to its text.
    let body = body.trim();
    let seen = json!([meta.id, meta.kind, meta.name, meta.tags, extra, body]);
    let page = crate::storage::version_of(&seen.to_string());
    let own = match meta.kind.as_str() {
        "character" => json!(meta.extra.get("sheet")),
        NOTE_KIND => json!([meta.name, is_shared(&meta.extra), body]),
        _ => return page,
    };
    format!("{page}-{}", crate::storage::version_of(&own.to_string()))
}

/// The part of a [`player_version`] a save is checked against.
fn save_part(version: &str) -> Option<&str> {
    version.split_once('-').map(|(_, own)| own)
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
        .map(|shared| shared.summary)
        .collect())
}

/// The pages shared with a viewer, with the masks of covered maps. Secrets
/// are never among them.
fn visible_pages(
    state: &AppState,
    entries: &[TableEntry],
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> (HashSet<String>, HashMap<String, crate::storage::fog::Mask>) {
    let mut masks = HashMap::new();
    let mut visible = HashSet::new();
    for entry in entries {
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
    (visible, masks)
}

pub(super) fn shared_versions(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Vec<Shared>, StorageError> {
    let entries = state.table_entries()?;
    let boards = battle::boards(&entries);
    let mut originals = fog::Originals::default();
    for entry in &entries {
        originals.add(&entry.summary.meta.extra, entry.image_digest.as_deref());
    }
    let (visible, masks) = visible_pages(state, &entries, viewer, capable);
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
            summaries.extend(secrets::learned(&entry, viewer, &visible));
            continue;
        }
        if let Some(mask) = masks.get(&entry.summary.meta.id) {
            fog::project(&mut entry, mask, &visible);
        } else {
            originals.strip(state, &mut entry.summary.meta.extra);
        }
        let mut summary = entry.summary;
        let own_note =
            viewer.is_some_and(|v| is_own_note(&summary.meta.kind, &summary.meta.extra, v));
        if !own_note {
            summary.links = entry.player_links;
        }
        let played_on = battle::map_of(&summary.meta.kind, &summary.meta.extra);
        let related = relations::project(&summary.meta, &visible);
        let mut summary = sanitize_summary(summary, &visible);
        relations::insert(&mut summary.meta.extra, related);
        battle::project(&mut summary.meta.extra, played_on.as_deref(), &boards);
        summaries.push(Shared {
            summary,
            version: entry.version,
            body: entry.body,
            own_note,
            linkable: true,
        });
    }
    summaries.sort_by(|Shared { summary: a, .. }, Shared { summary: b, .. }| {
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
    Ok(read_shared(state, id, viewer, capable)?.map(|(element, _)| element))
}

/// One shared element as the viewer receives it, with its file's version.
fn read_shared(
    state: &AppState,
    id: &str,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Option<(Element, String)>, StorageError> {
    state.refresh_table()?;
    let all = shared_versions(state, viewer, capable)?;
    let Some(shared) = all.iter().find(|s| s.summary.meta.id == id) else {
        return Ok(None);
    };
    if !shared.linkable {
        // Made from what the table already holds, never from the file.
        let body = player_text(&shared.body, &shared_ids(&all), false);
        let element = Element {
            meta: shared.summary.meta.clone(),
            links: shared.summary.links.clone(),
            version: player_version(&shared.summary.meta, &body),
            body,
        };
        return Ok(Some((element, shared.version.clone())));
    }
    let element = state.read_element(id)?;
    if element.meta.id != id || element.version != shared.version {
        return Ok(None);
    }
    let version = element.version.clone();
    Ok(Some((project_element(&all, element, viewer), version)))
}

/// The viewer's copy of `element`, given everything they may see.
fn project_element(all: &[Shared], mut element: Element, viewer: Option<&Viewer<'_>>) -> Element {
    let own = viewer.is_some_and(|v| is_own_note(&element.meta.kind, &element.meta.extra, v));
    // Already cut down to what this viewer may have in `shared_versions`.
    let mut related = None;
    if let Some(shared) = all
        .iter()
        .find(|s| s.summary.meta.id == element.meta.id && s.version == element.version)
    {
        element.meta = shared.summary.meta.clone();
        related = element.meta.extra.remove("relations");
    }
    let mut element = sanitize_element(element, &shared_ids(all), own);
    if related.is_some() {
        relations::insert(&mut element.meta.extra, related);
        element.version = player_version(&element.meta, &element.body);
    }
    element
}

/// The answer to a player's save: the same copy, with the same version, as
/// the next read of the page gives them.
fn saved_copy(
    state: &AppState,
    saved: Element,
    viewer: &Viewer<'_>,
    capable: bool,
) -> Result<Element, StorageError> {
    state.refresh_table()?;
    let all = shared_versions(state, Some(viewer), capable)?;
    Ok(project_element(&all, saved, Some(viewer)))
}

/// The file version a player's save starts from. While what the save would
/// replace is as they last saw it, that is the current one, whatever else on
/// the page has changed: the save keeps the rest as it is in the file.
/// Otherwise their own is kept, and the save is a conflict.
/// Read the page to change after this, never before: the save then fails if
/// the file changes at any point in between.
fn save_base(
    state: &AppState,
    id: &str,
    viewer: &Viewer<'_>,
    capable: bool,
    base: &str,
) -> Result<String, StorageError> {
    Ok(match read_shared(state, id, Some(viewer), capable)? {
        Some((seen, version))
            if save_part(base).is_some_and(|own| save_part(&seen.version) == Some(own)) =>
        {
            version
        }
        _ => base.to_owned(),
    })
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
            // A private record on a linked page, such as a quest's status,
            // must not take the handout off the screen.
            let version = public
                .then(|| scene::scene_revision(&element).ok())
                .flatten()
                .unwrap_or_else(|| element.version.clone());
            pages
                .entry(element.meta.id.to_ascii_lowercase())
                .and_modify(|entry| *entry = None)
                .or_insert_with(|| Some((version, public)));
            if element.meta.id == id && !scene::withheld(&element.meta) {
                source = Some(element);
            }
        })
        .map_err(|_| "Could not verify the campaign files. Check the folder and try again.")?;
    if matches!(pages.get(&id.to_ascii_lowercase()), Some(None)) {
        return Err(DUPLICATE.into());
    }
    let source =
        source.ok_or("Choose an existing handout that is not a secret and has no fog of war.")?;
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
    capable: bool,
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
    saved_copy(state, saved, viewer, capable)
}

/// Replaces the title, body and sharing of a note the viewer wrote. `None`
/// when there is no such note or it is not theirs.
pub fn update_note(
    state: &AppState,
    id: &str,
    viewer: &Viewer<'_>,
    capable: bool,
    input: NoteInput,
) -> Result<Option<Element>, StorageError> {
    let base_version = match &input.base_version {
        Some(base) => Some(save_base(state, id, viewer, capable, base)?),
        None => None,
    };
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
        base_version,
    })?;
    saved_copy(state, saved, viewer, capable).map(Some)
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
    owns_character(&e.meta, viewer)
}

/// [`can_edit_sheet`], for a page known only by its summary.
pub(crate) fn owns_character(meta: &ElementMeta, viewer: &Viewer<'_>) -> bool {
    if meta.kind != "character" || !page_visible_to(&meta.kind, &meta.extra, Some(viewer)) {
        return false;
    }
    sheet_owner(&meta.extra).is_some_and(|owner| viewer.is(owner))
}

pub(crate) fn sheet_owner(extra: &Extra) -> Option<&str> {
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
    capable: bool,
    sheet: Value,
    base_version: &str,
    patch: bool,
) -> Result<Option<Element>, StorageError> {
    let base = save_base(state, id, viewer, capable, base_version)?;
    let Some(saved) = state.save_player_sheet(id, viewer, sheet, &base, patch)? else {
        return Ok(None);
    };
    // `save_base` has just read every page, and the save updated this one.
    let all = shared_versions(state, Some(viewer), capable)?;
    Ok(Some(project_element(&all, saved, Some(viewer))))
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
    let Some(Shared {
        summary: shared,
        version,
        ..
    }) = shared_versions(state, Some(viewer), true)?
        .into_iter()
        .find(|s| s.summary.meta.id == id && s.summary.meta.kind == "encounter")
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

/// Ids of the pages every player can see.
pub(crate) fn public_ids<'a>(entries: impl IntoIterator<Item = &'a TableEntry>) -> HashSet<String> {
    entries
        .into_iter()
        .filter(|entry| !entry.duplicate)
        .map(|entry| &entry.summary.meta)
        .filter(|meta| page_visible_to(&meta.kind, &meta.extra, None))
        .map(|meta| meta.id.clone())
        .collect()
}

/// What a save should store as `playerUpdatedAt`: the time players last saw
/// this page change, or `None` when that is the save itself or when no player
/// can see the page. `public` holds the ids every player can see. A link only
/// some players can see counts as hidden, so a doubtful change stays private.
///
/// The save's own `updatedAt` follows after a `/`. App versions that do not
/// know the key keep it but move `updatedAt` on, which [`player_time`] spots.
pub(crate) fn last_public_change(
    before: &Element,
    meta: &ElementMeta,
    body: &str,
    public: &HashSet<String>,
) -> Option<String> {
    let after = public_view(meta, body, public)?;
    if public_view(&before.meta, &before.body, public)? != after {
        return None;
    }
    let seen = player_time(&before.meta).unwrap_or(&before.meta.updated_at);
    Some(format!("{seen}/{}", meta.updated_at))
}

/// The time stored by [`last_public_change`], unless the page has been saved
/// since without it. Players then get the newer time.
fn player_time(meta: &ElementMeta) -> Option<&str> {
    let (seen, saved) = meta.player_updated_at.as_deref()?.split_once('/')?;
    (saved == meta.updated_at).then_some(seen)
}

type PublicView<'a> = (
    &'a str,
    &'a str,
    &'a [String],
    Extra,
    Option<String>,
    String,
);

/// Everything players can be shown of a page, or `None` when none can see it.
fn public_view<'a>(
    meta: &'a ElementMeta,
    body: &str,
    public: &HashSet<String>,
) -> Option<PublicView<'a>> {
    let mut picture = None;
    let mut extra = if meta.extra.contains_key("fog") {
        let mask = crate::storage::fog::Mask::read(&meta.extra)
            .ok()
            .filter(|mask| mask.published)?;
        let mut fields = fog::public_fields(&meta.extra, &mask, public);
        picture = Some(fog::reference(meta, &mask));
        if let Some(audience) = meta.extra.get("audience") {
            fields.insert("audience".into(), audience.clone());
        }
        fields
    } else {
        let withheld = gm_only(&meta.kind, &meta.extra);
        // A note's author can read it even when nobody else may.
        if meta.kind != NOTE_KIND && (withheld || !is_shared(&meta.extra)) {
            return None;
        }
        let mut fields = meta.extra.clone();
        if withheld {
            fields.insert("shared".into(), json!(false));
        }
        fields
    };
    sanitize_extra(&meta.kind, &mut extra, public);
    relations::insert(&mut extra, relations::project(meta, public));
    let body = markdown::project(body, Some(public)).0.trim().to_owned();
    Some((&meta.kind, &meta.name, &meta.tags, extra, picture, body))
}

/// The file's name and the time of a private edit stay with the GM.
fn drop_file_details(meta: &mut ElementMeta) {
    meta.path.clear();
    if let Some(seen) = player_time(meta).map(str::to_owned) {
        meta.updated_at = seen;
    }
    meta.player_updated_at = None;
}

fn sanitize_summary(mut e: ElementSummary, visible: &HashSet<String>) -> ElementSummary {
    e.links.retain(|id| visible.contains(id));
    drop_file_details(&mut e.meta);
    sanitize_extra(&e.meta.kind, &mut e.meta.extra, visible);
    e
}

fn sanitize_element(mut e: Element, visible: &HashSet<String>, own_note: bool) -> Element {
    drop_file_details(&mut e.meta);
    sanitize_extra(&e.meta.kind, &mut e.meta.extra, visible);
    e.body = player_text(&e.body, visible, own_note);
    e.links = extract_links(&e.body);
    e.links.retain(|id| visible.contains(id));
    e.version = player_version(&e.meta, &e.body);
    e
}

fn player_text(body: &str, visible: &HashSet<String>, own_note: bool) -> String {
    // An editor will write its input back on the next edit. A redacted draft
    // would permanently replace the author's note, even on a title change.
    if own_note {
        body.to_owned()
    } else {
        markdown::project(body, Some(visible)).0
    }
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
            obj.retain(|key, _| COMBATANT_FIELDS.contains(&key.as_str()));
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
    // A page that changed kind keeps its old fields on disk, so what may go
    // depends on the kind it has now.
    let fields = player_fields(kind);
    extra.retain(|key, _| PAGE_FIELDS.contains(&key.as_str()) || fields.contains(&key.as_str()));
    if extra
        .get("status")
        .is_some_and(|status| !is_public_status(kind, status))
    {
        extra.remove("status");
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
    fn a_renamed_page_never_sends_its_old_file_name() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let private = |response: Value| {
            let text = response.to_string();
            assert!(response.get("path").is_none(), "{text}");
            assert!(!text.contains("varro"), "{text}");
        };

        let extra = json!({"shared": true, "sheet": {"owner": A, "level": 1}});
        let page = state
            .create_element(
                "character",
                "Count Varro",
                Some(serde_json::from_value(extra).unwrap()),
            )
            .unwrap();
        let id = page.meta.id.clone();
        let renamed = state
            .save_element(SaveElementInput {
                id: id.clone(),
                name: "Masked stranger".into(),
                tags: Vec::new(),
                body: "A stranger in a mask.".into(),
                extra: None,
                base_version: Some(page.version),
            })
            .unwrap();
        // The GM's own copy still names the file.
        assert_eq!(renamed.meta.path, "elements/character/count-varro.md");

        // `None` is the GM's preview as anyone.
        for viewer in [None, Some(&mira)] {
            let list = shared_summaries(&state, viewer).unwrap();
            assert_eq!(list.len(), 1);
            private(serde_json::to_value(&list[0]).unwrap());
            let one = shared_element(&state, &id, viewer).unwrap().unwrap();
            private(serde_json::to_value(one).unwrap());
        }
        let sheet = json!({"owner": A, "level": 2});
        let saved = update_sheet(&state, &id, &mira, true, sheet, &renamed.version, false)
            .unwrap()
            .unwrap();
        private(serde_json::to_value(saved).unwrap());

        let input = |name: &str| NoteInput {
            name: name.into(),
            ..NoteInput::default()
        };
        let note = create_note(&state, &mira, true, input("About varro")).unwrap();
        assert!(note.meta.path.is_empty());
        let note = update_note(&state, &note.meta.id, &mira, true, input("About him"))
            .unwrap()
            .unwrap();
        private(serde_json::to_value(note).unwrap());
    }

    const OLD: &str = "2020-01-01T00:00:00Z";

    /// A campaign whose pages all say they were last changed long ago, as
    /// files from before `playerUpdatedAt` do.
    fn aged(pages: &[(&str, &str, Value)]) -> (tempfile::TempDir, AppState, Vec<String>) {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        let mut ids = Vec::new();
        for (kind, name, extra) in pages {
            let extra = serde_json::from_value(extra.clone()).unwrap();
            let page = state.create_element(kind, name, Some(extra)).unwrap();
            let path = folder.path().join(&page.meta.path);
            let text = std::fs::read_to_string(&path).unwrap();
            let mut text = text.replace(&page.meta.updated_at, OLD);
            if *kind == "secret" {
                // The app itself never shares one.
                text = text.replacen("---\n", "---\nshared: true\n", 1);
            }
            std::fs::write(&path, text).unwrap();
            ids.push(page.meta.id);
        }
        state.refresh_table().unwrap();
        (folder, state, ids)
    }

    fn edit(state: &AppState, id: &str, change: impl FnOnce(&mut Element)) -> Element {
        let mut page = state.read_element(id).unwrap();
        change(&mut page);
        state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap()
    }

    #[test]
    fn a_private_edit_changes_nothing_in_the_page_list() {
        let (folder, state, ids) = aged(&[
            ("session", "The ball", json!({"shared": true})),
            (
                "encounter",
                "Ambush",
                json!({"shared": true, "combatants": [{"name": "Ogre", "hp": 30}]}),
            ),
            ("character", "Varro", json!({})),
            ("character", "Dara", json!({})),
            // Sharing refuses this one, so a link to it is hidden as well.
            ("secret", "The heir", json!({"shared": true})),
        ]);
        let list = || serde_json::to_value(shared_summaries(&state, None).unwrap()).unwrap();
        let link = |id: &str| format!("Secret\n\n## Players know\n\n[X](cf://element/{id})");
        let path = state.read_element(&ids[0]).unwrap().meta.path;
        let file = folder.path().join(path);
        let text = std::fs::read_to_string(&file).unwrap();
        let start = text.find("# The ball").unwrap();
        std::fs::write(&file, format!("{}{}", &text[..start], link(&ids[2]))).unwrap();
        let before = list();
        assert_eq!(before[1]["updatedAt"], OLD);

        // Prep, text outside the public section, and which hidden page a
        // redacted link points at. Twice, so the kept time is kept again.
        for (beat, target) in [("Varro arrives", &ids[3]), ("Varro unmasks", &ids[4])] {
            let saved = edit(&state, &ids[0], |page| {
                page.meta
                    .extra
                    .insert("beats".into(), json!([{"text": beat}]));
                page.body = link(target).replace("Secret", beat);
            });
            assert_eq!(player_time(&saved.meta), Some(OLD));
            assert_ne!(saved.meta.updated_at, OLD);
            assert_eq!(list(), before);
        }
        edit(&state, &ids[1], |page| {
            page.meta.extra["combatants"][0]["hp"] = json!(4);
        });
        assert_eq!(list(), before);
        let one = shared_element(&state, &ids[0], None).unwrap().unwrap();
        let one = serde_json::to_value(one).unwrap();
        assert_eq!(one["updatedAt"], OLD);
        assert!(one.get("playerUpdatedAt").is_none());

        // A change players can see moves the time on.
        let saved = edit(&state, &ids[0], |page| page.body += " danced.");
        assert!(saved.meta.player_updated_at.is_none());
        assert_eq!(list()[1]["updatedAt"], json!(saved.meta.updated_at));
    }

    /// Players' devices keep these values. If this fails and the pages below
    /// are meant to read the same as before, raise `VERSION_SCHEME` with it,
    /// or every page anyone has opened is marked as updated.
    #[test]
    fn versions_stay_the_same_from_one_release_to_the_next() {
        let version = |kind: &str, fields: Value, body: &str| {
            let mut page = json!({
                "id": A, "type": kind, "name": "Page", "tags": ["old"], "createdAt": OLD,
                "updatedAt": OLD, "path": "", "links": [], "version": "file", "body": body,
                "shared": true, "audience": [B], "status": "done", "beats": [],
            });
            let fields = fields.as_object().unwrap().clone();
            page.as_object_mut().unwrap().extend(fields);
            sanitize_element(serde_json::from_value(page).unwrap(), &visible(&[B]), false).version
        };
        let linked = format!(
            "GM\n\n## Players know\n\n[Inn](cf://element/{B}) and [Vex](cf://element/{A})."
        );
        let pin = |shared: bool| json!({"x": 1, "y": 2, "label": "Quay", "shared": shared});
        let made = [
            version("location", json!({}), &linked),
            version(
                "session",
                json!({"number": 3, "arc": A, "status": "played"}),
                "Text",
            ),
            version(
                "map",
                json!({"image": "assets/a.png", "pins": [pin(true), pin(false)]}),
                "",
            ),
            version(
                "character",
                json!({"sheet": {"owner": B, "level": 2}}),
                "Text",
            ),
            version("note", json!({"author": B}), "Text"),
        ];
        assert_eq!(VERSION_SCHEME, 1);
        assert_eq!(
            made,
            [
                "c4eb0621c2da0fb98c165105",
                "39d57003b6a6f4d203707949",
                "1d5364e8b4a0731848cad230",
                "7cb7da0e4ff41e5654d480a5-3b2993a8fcbebc0de221dd71",
                "35f5fbaa79c1d10e4745dfe3-1771af9e1345512d5927564e"
            ]
        );
    }

    #[test]
    fn a_quest_status_changes_nothing_players_can_see() {
        let portrait = "assets/images/ledger.png";
        let (folder, state, ids) = aged(&[(
            "quest",
            "The ledger",
            json!({"shared": true, "portrait": portrait, "someday": {"x": [1]}}),
        )]);
        let id = &ids[0];
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        // `None` is the GM's player preview as anyone.
        let seen = || {
            [None, Some(&mira)].map(|viewer| {
                let list = json!(shared_summaries(&state, viewer).unwrap());
                let page = json!(shared_element(&state, id, viewer).unwrap().unwrap());
                (list, page)
            })
        };
        let set = |status: Value| {
            edit(&state, id, |page| {
                page.meta.extra.insert("status".into(), status);
            })
        };
        let before = seen();
        assert_eq!(before[0].1["updatedAt"], OLD);
        for status in ["active", "complete", "dropped", "on hold", "played"] {
            let saved = set(json!(status));
            assert_eq!(saved.meta.extra["status"], status);
            // The rest of the file is as it was.
            assert_eq!(saved.meta.extra["someday"], json!({"x": [1]}));
            // Equal responses, so versions and times are the same too.
            assert_eq!(seen(), before);
        }
        // Handed out from a screen, its approval still holds.
        let approved = || screen_handout(&state, id).unwrap().fingerprint;
        let handout = approved();
        let saved = set(json!("dropped"));
        assert_eq!(approved(), handout);

        // Neither another kind nor one with a status of its own sends it.
        let mut version = saved.version;
        for kind in ["lore", "session", "arc", "encounter", "custom"] {
            let page = state.change_element_kind(id, kind, &version).unwrap();
            version = page.version;
            assert_eq!(page.meta.extra["status"], "dropped");
            for (list, page) in seen() {
                for raw in [list.to_string(), page.to_string()] {
                    assert!(!raw.contains("dropped"), "{kind}: {raw}");
                    assert!(!raw.contains("\"status\""), "{kind}: {raw}");
                }
            }
        }
        // Its own file still has it.
        let path = state.read_element(id).unwrap().meta.path;
        let text = std::fs::read_to_string(folder.path().join(path)).unwrap();
        assert!(text.contains("status: dropped"), "{text}");
    }

    #[test]
    fn a_linked_quests_status_leaves_a_handout_approved() {
        let (_folder, state, ids) = aged(&[
            ("lore", "Notice", json!({"shared": true})),
            ("quest", "The ledger", json!({"shared": true})),
        ]);
        edit(&state, &ids[0], |page| {
            page.body = format!("See [The ledger](cf://element/{}).", ids[1]);
        });
        let approved = || screen_handout(&state, &ids[0]).unwrap().fingerprint;
        let before = approved();
        edit(&state, &ids[1], |page| {
            page.meta.extra.insert("status".into(), json!("complete"));
        });
        assert_eq!(approved(), before);
        edit(&state, &ids[1], |page| page.body = "Changed".into());
        assert_ne!(approved(), before);
    }

    #[test]
    fn a_player_can_save_after_a_private_edit_but_not_over_a_visible_one() {
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let sheet = json!({"owner": A, "level": 1});
        let (_folder, state, ids) =
            aged(&[("character", "Ash", json!({"shared": true, "sheet": sheet}))]);
        let id = &ids[0];
        edit(&state, id, |page| {
            page.body = "Secret\n\n## Players know\n\nA ranger.".into();
        });
        let read = || shared_element(&state, id, Some(&mira)).unwrap().unwrap();
        let level = |n: u32, base: &str| {
            let sheet = json!({"owner": A, "level": n});
            update_sheet(&state, id, &mira, true, sheet, base, false)
        };

        let first = read();
        assert_ne!(first.version, state.read_element(id).unwrap().version);
        edit(&state, id, |page| {
            page.body = page.body.replace("Secret", "Spy")
        });
        assert_eq!(read().version, first.version);
        let saved = level(2, &first.version).unwrap().unwrap();
        // The next read agrees with the answer to the save.
        assert_eq!(saved.version, read().version);
        assert_ne!(saved.version, first.version);
        // The GM's private edit is still there.
        assert!(state.read_element(id).unwrap().body.contains("Spy"));

        edit(&state, id, |page| {
            page.meta.extra["sheet"]["level"] = json!(9);
        });
        let late = level(3, &saved.version);
        assert!(matches!(late, Err(StorageError::Conflict(_))));

        // An author's note works the same way, and a stale one is refused.
        let input = |body: &str, base: Option<&str>| NoteInput {
            name: "Clues".into(),
            body: body.into(),
            base_version: base.map(str::to_owned),
            ..NoteInput::default()
        };
        let note = create_note(&state, &mira, true, input("One", None)).unwrap();
        let note_id = &note.meta.id;
        let again = shared_element(&state, note_id, Some(&mira)).unwrap();
        assert_eq!(again.unwrap().version, note.version);
        let update =
            |body, base: &str| update_note(&state, note_id, &mira, true, input(body, Some(base)));
        let second = update("Two", &note.version).unwrap().unwrap();
        assert!(matches!(
            update("Three", &note.version),
            Err(StorageError::Conflict(_))
        ));
        assert!(update("Three", &second.version).unwrap().is_some());
    }

    #[test]
    fn a_player_save_only_conflicts_over_what_it_replaces() {
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        let sheet = json!({"owner": A, "level": 1});
        let note = json!({"author": A, "shared": true});
        let (_folder, state, ids) = aged(&[
            ("character", "Ash", json!({"shared": true, "sheet": sheet})),
            ("location", "Harbor", json!({})),
            (NOTE_KIND, "Clues", note),
        ]);
        let (id, note_id) = (&ids[0], &ids[2]);
        edit(&state, id, |page| {
            page.body = format!("From [Harbor](cf://element/{}).", ids[1]);
        });
        let read = |id: &str| shared_element(&state, id, Some(&mira)).unwrap().unwrap();
        let level = |n: u32, base: &str| {
            let sheet = json!({"owner": A, "level": n});
            update_sheet(&state, id, &mira, true, sheet, base, false)
        };

        // The character reads differently, but the sheet is untouched.
        let loaded = read(id);
        edit(&state, &ids[1], |page| {
            page.meta.extra.insert("shared".into(), json!(true));
        });
        assert!(read(id).body.contains("Harbor"));
        assert_ne!(read(id).version, loaded.version);
        assert!(level(2, &loaded.version).unwrap().is_some());
        // So is a visible edit next to the sheet, which the save keeps.
        let loaded = read(id);
        edit(&state, id, |page| page.body = "A ranger.".into());
        let saved = level(3, &loaded.version).unwrap().unwrap();
        assert!(saved.body.contains("A ranger."));
        edit(&state, id, |page| {
            page.meta.extra["sheet"]["level"] = json!(9);
        });
        let late = level(4, &saved.version);
        assert!(matches!(late, Err(StorageError::Conflict(_))));

        // A note's save replaces its title, text and sharing, not its tags.
        let update = |base: &str| {
            let input = NoteInput {
                body: "Mine".into(),
                base_version: Some(base.into()),
                ..NoteInput::default()
            };
            update_note(&state, note_id, &mira, true, input)
        };
        let loaded = read(note_id);
        edit(&state, note_id, |page| page.meta.tags = vec!["clue".into()]);
        assert_ne!(read(note_id).version, loaded.version);
        let saved = update(&loaded.version).unwrap().unwrap();
        assert_eq!(saved.meta.tags, ["clue"]);
        let changes: [fn(&mut Element); 3] = [
            |page| page.meta.name = "Old clues".into(),
            |page| page.body = "Theirs".into(),
            |page| page.meta.extra["shared"] = json!(false),
        ];
        for change in changes {
            let loaded = read(note_id);
            edit(&state, note_id, change);
            let late = update(&loaded.version);
            assert!(matches!(late, Err(StorageError::Conflict(_))));
        }
    }

    #[test]
    fn a_kept_time_is_dropped_once_an_older_app_saves_the_page() {
        let (folder, state, ids) = aged(&[("location", "Harbor", json!({"shared": true}))]);
        let id = &ids[0];
        edit(&state, id, |page| {
            page.body = "## Players know\n\nDocks".into()
        });
        let private = |text: &str| {
            edit(&state, id, |page| {
                page.body = format!("{text}\n\n## Players know\n\nDocks");
            })
        };
        let time = || {
            let list = shared_summaries(&state, None).unwrap();
            list[0].meta.updated_at.clone()
        };
        let saved = private("Smugglers");
        assert!(player_time(&saved.meta).is_some());

        // Version 0.7.4 keeps the key it does not know and stamps the page.
        let later = "2099-01-01T00:00:00Z";
        let path = folder.path().join(&saved.meta.path);
        let text = std::fs::read_to_string(&path).unwrap();
        let stamp = format!("updatedAt: {}", saved.meta.updated_at);
        let text = text
            .lines()
            .map(|line| match line {
                line if line.replace(['"', '\''], "") == stamp => format!("updatedAt: {later}\n"),
                line => line.replace("Docks", "Old docks") + "\n",
            })
            .collect::<String>();
        assert!(text.contains(later) && text.contains("playerUpdatedAt"));
        std::fs::write(&path, text).unwrap();
        assert_eq!(time(), later);

        // The next private edit here keeps that time, not the stale one.
        let saved = edit(&state, id, |page| {
            page.body = page.body.replace("Smugglers", "Pirates");
        });
        assert_ne!(saved.meta.updated_at, later);
        assert_eq!(time(), later);
    }

    #[test]
    fn sharing_a_page_counts_as_a_public_change() {
        let (_folder, state, ids) = aged(&[("location", "Harbor", json!({}))]);
        // Nobody can see it, so there is no time to keep.
        let private = edit(&state, &ids[0], |page| page.body = "Smugglers".into());
        assert!(private.meta.player_updated_at.is_none());
        let shared = edit(&state, &ids[0], |page| {
            page.meta.extra.insert("shared".into(), json!(true));
        });
        assert!(shared.meta.player_updated_at.is_none());
        // Text without a public section is all public.
        let edited = edit(&state, &ids[0], |page| page.body = "Docks".into());
        assert!(edited.meta.player_updated_at.is_none());
    }

    #[test]
    fn a_covered_map_only_moves_on_when_its_public_part_changes() {
        let page = |change: &dyn Fn(&mut Value)| {
            let mut value = json!({
                "id": A, "type": "map", "name": "Keep", "createdAt": OLD, "updatedAt": OLD,
                "body": "", "shared": false, "image": "assets/keep.png",
                "width": 100, "height": 100, "pins": [],
                "fog": {"version": 1, "published": true, "imageDigest": "a".repeat(64), "revealed": []},
            });
            change(&mut value);
            serde_json::from_value::<Element>(value).unwrap()
        };
        let before = page(&|_| {});
        let kept = |after: Element| last_public_change(&before, &after.meta, "", &visible(&[]));
        let covered =
            page(&|v| v["pins"] = json!([{"x": 5, "y": 5, "label": "Trap", "shared": true}]));
        let same = Some(format!("{OLD}/{OLD}"));
        assert_eq!(kept(covered), same);
        assert_eq!(kept(page(&|v| v["notes"] = json!("x"))), same);
        assert!(kept(page(&|v| v["name"] = json!("Old keep"))).is_none());
        assert!(kept(page(&|v| v["fog"]["published"] = json!(false))).is_none());

        // The picture's address follows what shows in the picture.
        let open =
            json!([{"outer": [[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], "holes": []}]);
        let address = |change: &dyn Fn(&mut Value)| {
            let map = page(&|v| {
                v["fog"]["revealed"] = open.clone();
                change(v);
            });
            let mask = crate::storage::fog::Mask::read(&map.meta.extra).unwrap();
            fog::reference(&map.meta, &mask)
        };
        let wall = |points: &str| json!([{"kind": "wall", "points": points, "width": 2}]);
        let plain = address(&|_| {});
        assert_eq!(address(&|v| v["notes"] = json!("x")), plain);
        assert_eq!(address(&|v| v["drawings"] = wall("60,60 90,90")), plain);
        assert_ne!(address(&|v| v["drawings"] = wall("5,5 90,90")), plain);
        assert_ne!(address(&|v| v["fog"]["revealed"] = json!([])), plain);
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
            true,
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
            true,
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

    /// A sync tool can damage a page and leave an older copy beside it, from
    /// when the page was still shared. Skipping the damaged file must not
    /// turn that copy into the page players get.
    #[test]
    fn a_copy_beside_an_unreadable_page_stays_hidden() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        let shared = |text: &str| text.replacen("---\n", "---\nshared: true\n", 1);
        let page = state.create_element("npc", "Mayor", None).unwrap();
        let main = folder.path().join(&page.meta.path);
        let private = std::fs::read_to_string(&main).unwrap();
        let copy = main.with_file_name("mayor (conflicted copy).md");
        std::fs::write(&copy, shared(&private)).unwrap();
        // Another page whose name merely starts the same way.
        let other = state.create_element("npc", "Mayoress", None).unwrap();
        let other_path = folder.path().join(&other.meta.path);
        let text = std::fs::read_to_string(&other_path).unwrap();
        std::fs::write(&other_path, shared(&text)).unwrap();

        let seen = || -> Vec<String> {
            let pages = shared_summaries(&state, None).unwrap();
            pages.into_iter().map(|page| page.meta.name).collect()
        };
        assert_eq!(seen(), ["Mayoress"]);

        let latin = [private.as_bytes(), b"Caf\xe9\n"].concat();
        let header = private.replacen("---\n", "---\ntags: [unclosed\n", 1);
        let utf16: Vec<u8> = "\u{feff}"
            .encode_utf16()
            .chain(private.encode_utf16())
            .flat_map(u16::to_le_bytes)
            .collect();
        for (what, bytes) in [
            ("not UTF-8", latin),
            ("a broken header", header.into_bytes()),
            ("no ID to be read", utf16),
        ] {
            std::fs::write(&main, bytes).unwrap();
            assert_eq!(seen(), ["Mayoress"], "{what}");
            assert_eq!(state.skipped_files().unwrap().len(), 1, "{what}");
            let read = shared_element(&state, &page.meta.id, None).unwrap();
            assert!(read.is_none(), "{what}");
            // Nor can it be put on a TV by its ID.
            assert!(screen_handout(&state, &page.meta.id).is_err(), "{what}");
            assert!(screen_handout(&state, &other.meta.id).is_ok(), "{what}");
        }

        // Once the GM has removed the damaged file, the copy is the page.
        std::fs::remove_file(&main).unwrap();
        assert_eq!(seen(), ["Mayor", "Mayoress"]);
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
            // A quest changed to another kind must not start sending its own.
            for (status, sent_by) in [
                ("active", &["arc"][..]),
                ("complete", &["arc"]),
                ("dropped", &[]),
                ("played", &["session"]),
                ("planned", &["session", "encounter"]),
                ("running", &["encounter"]),
            ] {
                let mut extra: Extra = serde_json::from_value(json!({ "status": status })).unwrap();
                sanitize_extra(kind, &mut extra, &visible(&[]));
                let sent = extra.contains_key("status");
                assert_eq!(sent, sent_by.contains(&kind), "{kind} {status}");
            }
            let mut extra: Extra = serde_json::from_value(json!({
                "shared": true, "audience": [], "portrait": "assets/images/a.png",
                "relations": [{ "id": "r1", "element": B, "label": "secretly serves" }],
                "secret": { "learned": [] }, "theory": { "pins": [] },
                // Another program's, or a later version's.
                "plans": "betrays them in session nine"
            }))
            .unwrap();
            sanitize_extra(kind, &mut extra, &visible(&[A, B]));
            let sent: Vec<&str> = extra.keys().map(String::as_str).collect();
            assert_eq!(sent, ["audience", "portrait", "shared"], "{kind}");
        }
    }

    #[test]
    fn a_field_nobody_has_named_reaches_no_player_and_hides_its_edits() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let fields = |plans: &str| -> Extra {
            serde_json::from_value(json!({
                "shared": true, "status": "running", "round": 1, "turn": 0, "plans": plans,
                "combatants": [{
                    "id": "c1", "name": "Goblin", "initiative": 12, "conditions": ["prone"],
                    "down": false, "pos": [1, 2], "initiativeBonus": 3, "plans": plans
                }]
            }))
            .unwrap()
        };
        let page = state
            .create_element("encounter", "Ambush", Some(fields("flees")))
            .unwrap();
        let id = page.meta.id.clone();
        let read = || shared_element(&state, &id, None).unwrap().unwrap();
        let before = read();
        assert_eq!(before.meta.extra["status"], "running");
        assert_eq!(
            before.meta.extra["combatants"],
            json!([{
                "id": "c1", "name": "Goblin", "initiative": 12, "conditions": ["prone"],
                "down": false, "pos": [1, 2]
            }])
        );
        assert!(!before.meta.extra.contains_key("plans"));
        let listed = shared_summaries(&state, None).unwrap();
        assert_eq!(listed[0].meta.extra, before.meta.extra);

        state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(fields("fights on")),
                base_version: Some(page.version),
            })
            .unwrap();
        let after = read();
        assert_eq!(after.version, before.version);
        assert_eq!(after.meta.updated_at, before.meta.updated_at);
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
            true,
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
        let saved = update_note(&state, &note.meta.id, &mira, true, input)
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
            // Written by hand: the app refuses to make some of these.
            let page = state.create_element("lore", "Hidden", None).unwrap();
            let path = folder.path().join(&page.meta.path);
            let mut text = std::fs::read_to_string(&path)
                .unwrap()
                .replace("type: lore", &format!("type: {kind}"));
            for (key, value) in extra.as_object().unwrap() {
                text = text.replacen("---\n", &format!("---\n{key}: {value}\n"), 1);
            }
            std::fs::write(&path, text).unwrap();
            state.refresh_table().unwrap();
            let page = state.read_element(&page.meta.id).unwrap();
            assert_eq!(json!(page.meta.extra), extra);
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
        for id in &ids {
            assert!(screen_handout(&state, id).is_err());
        }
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

    /// A guest's name is whatever they typed. Typing a paired player's id
    /// must not make them that player, for notes, sheets or the stash.
    #[test]
    fn a_guest_named_after_a_player_id_owns_nothing_of_that_player() {
        for name in [A.to_owned(), A.to_uppercase(), format!("  {A} ")] {
            let guest = Viewer {
                name: &name,
                player_id: None,
            };
            let note: Extra =
                serde_json::from_value(json!({ "author": A, "authorName": "Mira" })).unwrap();
            assert!(!is_own_note("note", &note, &guest), "{name}");
            assert!(!can_see("note", &note, Some(&guest)), "{name}");
            assert!(!guest.is(A), "{name}");
            assert!(!guest.is_named(A), "{name}");
            // Nor does a paired player become another by being called their id.
            let tam = Viewer {
                name: &name,
                player_id: Some(B),
            };
            assert!(!is_own_note("note", &note, &tam), "{name}");
            assert!(tam.is(B) && !tam.is(A), "{name}");
        }
        let mira = Viewer {
            name: "Someone else",
            player_id: Some(A),
        };
        assert!(mira.is(A) && mira.is(&format!(" {A} ")) && !mira.is_named(A));
        assert!(!mira.is("") && !mira.is("  "));
    }

    #[test]
    fn a_guest_named_after_a_player_id_edits_no_sheet_of_theirs() {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        let extra = json!({ "shared": true, "sheet": { "owner": A } });
        let page = state
            .create_element(
                "character",
                "Ash",
                Some(serde_json::from_value(extra).unwrap()),
            )
            .unwrap();
        let guest = Viewer {
            name: A,
            player_id: None,
        };
        let mira = Viewer {
            name: "Mira",
            player_id: Some(A),
        };
        assert!(!can_edit_sheet(&page, &guest));
        assert!(can_edit_sheet(&page, &mira));
    }

    #[test]
    fn journal_scope_falls_back_to_campaign() {
        let mut extra: Extra =
            serde_json::from_value(json!({ "scope": { "type": "session", "id": B } })).unwrap();
        sanitize_extra("journal", &mut extra, &visible(&[A]));
        assert_eq!(extra["scope"], json!({ "type": "campaign" }));
    }
}
