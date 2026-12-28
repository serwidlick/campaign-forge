//! One decision in a world review: tick a clock and write its event, or
//! count its days as passed.
//!
//! `campaign.json` holds the clocks (`clocks`) and what is left of a review
//! (`worldReview`). A tick and the event it owes are written there together,
//! before the event's own file, so stopping at any point leaves either
//! nothing done or an event that [`AppState::finish_recording`] can still
//! write under the same id. Days are counted by the frontend, which knows
//! the calendar; this only accepts a decision about exactly the clock and
//! the calendar the GM was looking at.
//!
//! Everything here is private to GMs. Players get neither key, and a new
//! event starts private like any other page.
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::campaign;
use super::elements;
use super::links::looks_like_uuid;
use super::model::{CampaignMeta, Element, Extra};
use super::trash;
use super::{AppState, DiskChanges, OpenCampaign, StorageError, TableEntry};

pub(crate) const CLOCKS: &str = "clocks";
pub(crate) const REVIEW: &str = "worldReview";

const MAX_SEGMENTS: u64 = 99;
const MAX_NAME: usize = 300;
const MAX_BODY: usize = 64 * 1024;
const MAX_YEAR: i64 = 1_000_000_000;

/// Month lengths when the campaign has no calendar of its own. The same as
/// `DEFAULT_CALENDAR` in `calendar-model.ts`.
const DEFAULT_MONTHS: [u64; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct WorldDate {
    year: i64,
    month: u64,
    day: u64,
}

/// An event the GM approved, as `worldReview.recording` keeps it until its
/// file exists.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recording {
    /// The id the page will have, chosen by the caller so a retry after a
    /// lost reply is recognised.
    event: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    when: Option<WorldDate>,
    body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClockDecision {
    campaign_id: String,
    clock: String,
    /// The clock and the calendar exactly as the GM reviewed them.
    expected: Value,
    calendar: Value,
    /// Filled segments after the decision.
    value: u64,
    /// The date the clock is counted through after it, when it has an interval.
    through: Option<WorldDate>,
    /// The date it filled, if this fills it.
    completed: Option<WorldDate>,
    /// Absent when the days pass without progress.
    event: Option<Recording>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockOutcome {
    pub campaign: CampaignMeta,
    pub event: Option<Element>,
    /// This decision had already been saved. Nothing was applied again, and
    /// the wording of the first approval stands.
    pub repeated: bool,
    /// The tick is saved but its event is not, and why. The event waits in
    /// `worldReview.recording`.
    pub pending: Option<String>,
}

fn invalid(message: &str) -> StorageError {
    StorageError::InvalidInput(message.into())
}

/// Lets go of the lock before announcing what changed.
struct Written {
    outcome: ClockOutcome,
    note: DiskChanges,
}

impl AppState {
    pub fn resolve_clock(&self, input: ClockDecision) -> Result<ClockOutcome, StorageError> {
        self.with_settings(&input.campaign_id, |open, current| {
            decide(open, current, &input)
        })
    }

    /// Writes the event an interrupted approval still owes. Safe to repeat.
    pub fn finish_recording(
        &self,
        campaign_id: &str,
        event: &str,
    ) -> Result<ClockOutcome, StorageError> {
        self.with_settings(campaign_id, |open, current| {
            let waiting = review_of(&current)?
                .get("recording")
                .filter(|v| !v.is_null())
                .cloned();
            match waiting {
                Some(waiting) if waiting["event"] == event => {
                    finish(open, current, DiskChanges::default())
                }
                Some(_) => Err(StorageError::Conflict(event.to_owned())),
                None => repeated(open, current, Some(event)),
            }
        })
    }

    /// Runs a read-modify-write of `campaign.json` and any event file under
    /// one lock, starting from the file on disk like `edit_campaign`.
    fn with_settings(
        &self,
        campaign_id: &str,
        edit: impl FnOnce(&mut OpenCampaign, CampaignMeta) -> Result<Written, StorageError>,
    ) -> Result<ClockOutcome, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let current = campaign::open(&open.root)?;
        if current.id != open.meta.id || current.id != campaign_id {
            return Err(invalid("the open campaign changed"));
        }
        let Written { outcome, note } = edit(open, current)?;
        drop(guard);
        if !note.is_empty() {
            self.bump_with(note);
        }
        Ok(outcome)
    }
}

fn decide(
    open: &mut OpenCampaign,
    current: CampaignMeta,
    input: &ClockDecision,
) -> Result<Written, StorageError> {
    let mut review = review_of(&current)?;
    if let Some(event) = &input.event {
        // The first try may have been saved although its reply was lost.
        if review
            .get("recording")
            .is_some_and(|r| r["event"] == event.event)
        {
            let mut written = finish(open, current, DiskChanges::default())?;
            written.outcome.repeated = true;
            return Ok(written);
        }
        if was_recorded(&review, &event.event) || find_event(open, &event.event)?.is_some() {
            return repeated(open, current, Some(&event.event));
        }
    }

    let mut clocks = match current.extra.get(CLOCKS) {
        Some(Value::Array(clocks)) => clocks.clone(),
        _ => return Err(StorageError::Conflict(input.clock.clone())),
    };
    let mut places = (0..clocks.len()).filter(|i| clocks[*i]["id"] == input.clock);
    let place = places
        .next()
        .ok_or_else(|| StorageError::Conflict(input.clock.clone()))?;
    if places.next().is_some() {
        return Err(invalid(
            "Two clocks in campaign.json have the same id. Give one of them a new id.",
        ));
    }
    let before = clocks[place].clone();
    let calendar = current.extra.get("calendar").unwrap_or(&Value::Null);
    if before != input.expected || *calendar != input.calendar {
        // A skip whose reply was lost has left the clock just as it asks.
        if input.event.is_none() && apply(&before, calendar, input).is_ok_and(|a| a == before) {
            return repeated(open, current, None);
        }
        return Err(StorageError::Conflict(input.clock.clone()));
    }
    let after = apply(&before, calendar, input)?;

    let mut extra = Extra::new();
    if let Some(event) = &input.event {
        if review.get("recording").is_some_and(|r| !r.is_null()) {
            return Err(invalid(
                "Finish recording the earlier event before approving another.",
            ));
        }
        let seen = review.entry("seen").or_insert_with(|| json!([]));
        let Value::Array(seen) = seen else {
            return Err(damaged());
        };
        // With no date beside it, the event never comes due in a review.
        seen.push(json!({ "event": event.event }));
        review.insert("recording".into(), serde_json::to_value(event)?);
        extra.insert(REVIEW.into(), Value::Object(review));
    }
    clocks[place] = after;
    extra.insert(CLOCKS.into(), Value::Array(clocks));
    let saved = write_settings(open, &current, extra)?;
    if input.event.is_some() {
        return finish(open, saved, DiskChanges::campaign());
    }
    Ok(Written {
        outcome: ClockOutcome {
            campaign: saved,
            event: None,
            repeated: false,
            pending: None,
        },
        note: DiskChanges::campaign(),
    })
}

/// The clock after the decision. Keys this version does not know stay.
fn apply(before: &Value, calendar: &Value, input: &ClockDecision) -> Result<Value, StorageError> {
    let unreadable = || invalid("This clock cannot be read. Check it in campaign.json.");
    let mut after = before.as_object().ok_or_else(unreadable)?.clone();
    let number = |key: &str| before[key].as_u64().ok_or_else(unreadable);
    let (size, value) = (number("size")?, number("value")?);
    if !(1..=MAX_SEGMENTS).contains(&size) || value > size {
        return Err(unreadable());
    }
    if input.value < value || input.value > size {
        return Err(invalid(
            "A review can only add segments the clock has left.",
        ));
    }
    let ticks = input.value - value;
    let fills = ticks > 0 && input.value == size;
    match &input.event {
        // An already full clock can still have its filling written down once.
        Some(_) if ticks == 0 && (value < size || before.get("event").is_some()) => {
            return Err(StorageError::Conflict(input.clock.clone()));
        }
        Some(event) => check_event(event, calendar)?,
        None if ticks > 0 => return Err(invalid("An approved tick needs its event.")),
        None if input.through.is_none() => {
            return Err(invalid("Nothing was decided about this clock."));
        }
        None => {}
    }
    if input.completed.is_some() && input.value < size {
        return Err(invalid("Only a full clock has a completion date."));
    }
    if let Some(date) = &input.completed {
        check_date(date, calendar)?;
    }

    after.insert("value".into(), json!(input.value));
    if let Some(through) = &input.through {
        check_date(through, calendar)?;
        let today = serde_json::from_value::<WorldDate>(calendar["today"].clone()).ok();
        if !before["every"].is_u64() || today.is_none_or(|today| *through > today) {
            return Err(invalid("A clock cannot be counted past the campaign date."));
        }
        after.insert("through".into(), serde_json::to_value(through)?);
    }
    if fills || (input.event.is_some() && input.value == size) {
        if let Some(date) = &input.completed {
            after.insert("completed".into(), serde_json::to_value(date)?);
        }
        if let Some(event) = &input.event {
            after.insert("event".into(), json!(event.event));
        }
    }
    Ok(Value::Object(after))
}

fn check_event(event: &Recording, calendar: &Value) -> Result<(), StorageError> {
    let name = event.name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.contains(char::is_control) {
        return Err(invalid("Give the event a name on one line."));
    }
    if !looks_like_uuid(&event.event) {
        return Err(invalid("The event has no usable id."));
    }
    if event.body.len() > MAX_BODY {
        return Err(invalid("The event text is too long."));
    }
    // A page with no "Players know" section is shared whole. An unreadable
    // one, after an unfinished code block for example, shares no text.
    let (public, has_section) = crate::table::share::player_body(&event.body);
    if !has_section && !public.is_empty() {
        return Err(invalid(
            "The event text needs its Players know section, or sharing the page would show all of it.",
        ));
    }
    event
        .when
        .as_ref()
        .map_or(Ok(()), |when| check_date(when, calendar))
}

fn check_date(date: &WorldDate, calendar: &Value) -> Result<(), StorageError> {
    let mut months: Vec<u64> = calendar["months"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| {
            m["name"]
                .as_str()
                .is_some_and(|name| !name.trim().is_empty())
        })
        .filter_map(|m| m["days"].as_u64().filter(|days| *days > 0))
        .collect();
    if months.is_empty() {
        months = DEFAULT_MONTHS.to_vec();
    }
    let days = date
        .month
        .checked_sub(1)
        .and_then(|i| months.get(usize::try_from(i).ok()?));
    if date.year.abs() > MAX_YEAR || days.is_none_or(|days| !(1..=*days).contains(&date.day)) {
        return Err(invalid("That date is not in the campaign calendar."));
    }
    Ok(())
}

fn damaged() -> StorageError {
    invalid("worldReview in campaign.json cannot be read. Repair or remove it first.")
}

fn review_of(meta: &CampaignMeta) -> Result<Map<String, Value>, StorageError> {
    match meta.extra.get(REVIEW) {
        None | Some(Value::Null) => Ok(Map::new()),
        Some(Value::Object(review)) => Ok(review.clone()),
        Some(_) => Err(damaged()),
    }
}

fn was_recorded(review: &Map<String, Value>, event: &str) -> bool {
    review
        .get("seen")
        .and_then(Value::as_array)
        .is_some_and(|seen| seen.iter().any(|entry| entry["event"] == event))
}

fn write_settings(
    open: &mut OpenCampaign,
    current: &CampaignMeta,
    extra: Extra,
) -> Result<CampaignMeta, StorageError> {
    let saved = campaign::update(&open.root, current, None, None, extra)?;
    open.devices = crate::table::players::DeviceRegistry::from_meta(&saved);
    open.meta = saved.clone();
    Ok(saved)
}

enum Found {
    Live(Box<Element>),
    Deleted,
}

/// Looks on disk, not in the index: a page moved or restored elsewhere may
/// not have reached it yet.
fn find_event(open: &OpenCampaign, id: &str) -> Result<Option<Found>, StorageError> {
    let mut live = None;
    elements::visit(&open.root, |_, element| {
        if live.is_none() && element.meta.id.eq_ignore_ascii_case(id) {
            live = Some(Found::Live(Box::new(element)));
        }
        Ok(())
    })?;
    if live.is_some() {
        return Ok(live);
    }
    Ok(trash::list(&open.root)?
        .iter()
        .any(|page| page.summary.meta.id.eq_ignore_ascii_case(id))
        .then_some(Found::Deleted))
}

fn repeated(
    open: &OpenCampaign,
    campaign: CampaignMeta,
    event: Option<&str>,
) -> Result<Written, StorageError> {
    let event = match event.map(|id| find_event(open, id)).transpose()?.flatten() {
        Some(Found::Live(event)) => Some(*event),
        _ => None,
    };
    Ok(Written {
        outcome: ClockOutcome {
            campaign,
            event,
            repeated: true,
            pending: None,
        },
        note: DiskChanges::default(),
    })
}

/// Writes the waiting event unless its page already exists, then clears it.
/// The tick is already saved, so a failure is reported with the outcome
/// instead of looking as if nothing had happened.
fn finish(
    open: &mut OpenCampaign,
    current: CampaignMeta,
    mut note: DiskChanges,
) -> Result<Written, StorageError> {
    let mut event = None;
    let done = write_event(open, &current, &mut note).and_then(|page| {
        event = page;
        let mut review = review_of(&current)?;
        review.remove("recording");
        let mut extra = Extra::new();
        extra.insert(REVIEW.into(), Value::Object(review));
        write_settings(open, &current, extra)
    });
    let (campaign, pending) = match done {
        Ok(saved) => {
            note.merge(&DiskChanges::campaign());
            (saved, None)
        }
        Err(problem) => (current, Some(problem.to_string())),
    };
    Ok(Written {
        outcome: ClockOutcome {
            campaign,
            event,
            repeated: false,
            pending,
        },
        note,
    })
}

fn write_event(
    open: &mut OpenCampaign,
    current: &CampaignMeta,
    note: &mut DiskChanges,
) -> Result<Option<Element>, StorageError> {
    let recording = current
        .extra
        .get(REVIEW)
        .and_then(|review| review.get("recording"))
        .and_then(|recording| serde_json::from_value::<Recording>(recording.clone()).ok())
        .ok_or_else(damaged)?;
    // The file may have been edited since the approval.
    check_event(
        &recording,
        current.extra.get("calendar").unwrap_or(&Value::Null),
    )?;
    match find_event(open, &recording.event)? {
        Some(Found::Live(page)) => return Ok(Some(*page)),
        Some(Found::Deleted) => return Ok(None),
        None => {}
    }
    let mut fields = Extra::new();
    if let Some(when) = &recording.when {
        fields.insert("when".into(), serde_json::to_value(when)?);
    }
    let page = elements::create_as(
        &open.root,
        &recording.event,
        "event",
        &recording.name,
        &recording.body,
        Some(fields),
    )?;
    let path = open.root.join(&page.meta.path);
    open.seen.insert(path.clone(), page.version.clone());
    open.index.insert(page.meta.id.clone(), path);
    open.table_index
        .insert(page.meta.id.clone(), TableEntry::at(&open.root, &page));
    let mut created = DiskChanges::element(&page.meta.id, &page.version);
    created.list_changed = true;
    note.merge(&created);
    Ok(Some(page))
}
