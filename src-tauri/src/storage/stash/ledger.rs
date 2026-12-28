//! Moving something between the stash and a character sheet.
//!
//! That takes two files, and the app can stop between any two writes. So:
//!
//! 1. The claim goes into the stash as `writing`, with the sheet's version
//!    before and after, and is on disk before anything else happens. From
//!    here on the stash counts it as taken.
//! 2. The sheet is replaced, only if it is still the version from before.
//! 3. The claim becomes `done`.
//!
//! Stopped after 1 or 2, the claim is still `writing` when the campaign is
//! next opened. If the sheet is exactly what step 2 would have written, step
//! 3 is all that was missing. Anything else is for the GM to look at: the
//! claim stays reserved and no sheet is changed on a guess. Giving something
//! back runs the same way through `returning` to `returned`.

use super::file::{MAX_CLAIMS, valid_id};
use super::*;
use crate::storage::sheets::carry;

/// Points where the app could stop, for the tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    /// The claim is in the stash, the sheet is untouched.
    Reserved,
    /// The sheet is written, the stash still says `writing` or `returning`.
    Placed,
}

#[cfg(test)]
thread_local! {
    pub(super) static AT_STEP: std::cell::RefCell<Option<Box<dyn FnMut(Step) -> bool>>> =
        const { std::cell::RefCell::new(None) };
}

/// Lets a test stop the app here, or change a file as another program would.
fn reached(step: Step) -> Result<(), StashError> {
    #[cfg(test)]
    if AT_STEP.with_borrow_mut(|hook| hook.as_mut().is_some_and(|hook| hook(step))) {
        return Err(refused("The app stopped here."));
    }
    let _ = step;
    Ok(())
}

const UNFINISHED: &str = "This was interrupted. The GM can finish it or put it back.";
const ID_USED: &str = "That claim was already used for something else.";

struct Taking {
    id: String,
    entry: String,
    amount: Amount,
    character: Option<String>,
    by: Option<String>,
    by_name: String,
    given: bool,
}

impl Taking {
    fn is(&self, claim: &Claim) -> bool {
        claim.entry == self.entry
            && claim.amount == self.amount
            && claim.character == self.character
            && claim.by == self.by
            && claim.given == self.given
            && (claim.by.is_some() || claim.by_name.eq_ignore_ascii_case(&self.by_name))
    }

    fn yaml(&self, state: ClaimState) -> Mapping {
        let mut claim = Mapping::new();
        let mut put = |key: &str, value: Option<Yaml>| {
            if let Some(value) = value {
                claim.insert(key.into(), value);
            }
        };
        put("id", Some(self.id.as_str().into()));
        put("entry", Some(self.entry.as_str().into()));
        put("character", self.character.as_deref().map(Yaml::from));
        put("by", self.by.as_deref().map(Yaml::from));
        put("byName", Some(self.by_name.as_str().into()));
        put("given", self.given.then(|| true.into()));
        put("qty", self.amount.qty().map(Yaml::from));
        put(
            "coins",
            self.amount.coins().map(|coins| {
                Yaml::Mapping(
                    coins
                        .iter()
                        .filter(|(_, n)| **n > 0)
                        .map(|(unit, n)| (unit.as_str().into(), (*n).into()))
                        .collect(),
                )
            }),
        );
        put("state", Some(state.as_str().into()));
        put("at", Some(model::now_rfc3339().into()));
        claim
    }
}

/// The one live file of a character.
struct Sheet {
    path: PathBuf,
    page: Element,
}

fn new_row_id(sheet: &Extra, stash: &Stash) -> String {
    let taken = serde_json::to_string(&sheet.get("sheet")).unwrap_or_default();
    loop {
        let id = model::new_id()[..8].to_owned();
        if !taken.contains(&id) && !stash.claims.iter().any(|c| c.row.as_ref() == Some(&id)) {
            debug_assert!(valid_id(&id));
            return id;
        }
    }
}

/// Coins with a zero amount say nothing. Without them, two ways of asking
/// for the same thing compare equal.
fn chosen(qty: Option<u64>, coins: Option<Coins>) -> Result<Amount, StashError> {
    let coins = coins.map(|coins| coins.into_iter().filter(|(_, n)| *n > 0).collect());
    Amount::new(qty, coins).map_err(refused)
}

fn claim_id(id: &str) -> Result<String, StashError> {
    if !looks_like_uuid(id) {
        return Err(refused("A claim needs a stable ID."));
    }
    Ok(id.to_ascii_lowercase())
}

impl Change<'_> {
    // ---- What a player can do ----------------------------------------------

    pub(super) fn claim(
        &mut self,
        viewer: &Viewer<'_>,
        claim: PlayerClaim,
    ) -> Result<ClaimState, StashError> {
        // Checked first, and answered the same whatever the stash holds.
        let (by, by_name) = if self.without_sheets {
            if claim.character.is_some() {
                return Err(refused("This campaign has no character sheets."));
            }
            let player = viewer
                .player_id
                .and_then(|id| players::find_by_id(&self.players, id))
                .ok_or(StashError::NotYours)?;
            (Some(player.id.clone()), player.name.clone())
        } else {
            let sheet = claim
                .character
                .as_deref()
                .and_then(|id| self.sheet(id).ok())
                .ok_or(StashError::NotYours)?;
            if !share::can_edit_sheet(&sheet.page, viewer) {
                return Err(StashError::NotYours);
            }
            (viewer.player_id.map(str::to_owned), viewer.name.to_owned())
        };
        let taking = Taking {
            id: claim_id(&claim.id)?,
            entry: claim.entry,
            amount: chosen(claim.qty, claim.coins)?,
            character: claim.character,
            by,
            by_name,
            given: false,
        };
        let stash = self.doc.parse();
        if let Some(state) = already(&stash, &taking)? {
            return Ok(state);
        }
        let entry = stash
            .entry(&taking.entry)
            .filter(|entry| entry.offered && entry.problem.is_none())
            .ok_or(StashError::Gone)?;
        covers(entry, &taking.amount)?;
        if !stash.approval {
            self.take(taking)?;
            return Ok(ClaimState::Done);
        }
        if stash.claims.iter().any(|c| {
            c.state == ClaimState::Asked
                && c.entry == taking.entry
                && c.by == taking.by
                && (c.by.is_some() || c.by_name.eq_ignore_ascii_case(&taking.by_name))
        }) {
            return Err(refused("You have already asked for some of this."));
        }
        self.make_room()?;
        self.doc
            .put_claim(&taking.id, taking.yaml(ClaimState::Asked));
        self.save()?;
        Ok(ClaimState::Asked)
    }

    pub(super) fn give_back(
        &mut self,
        viewer: &Viewer<'_>,
        id: &str,
    ) -> Result<ClaimState, StashError> {
        let stash = self.doc.parse();
        let claim = stash
            .claim(&id.to_ascii_lowercase())
            .filter(|claim| share::stash::is_theirs(claim, viewer))
            .filter(|claim| {
                stash
                    .entry(&claim.entry)
                    .is_some_and(|entry| entry.offered && entry.problem.is_none())
            })
            .ok_or(StashError::Gone)?;
        if let Some(character) = &claim.character {
            let sheet = self.sheet(character).map_err(|_| StashError::NotYours)?;
            if !share::can_edit_sheet(&sheet.page, viewer) {
                return Err(StashError::NotYours);
            }
        }
        match claim.state {
            ClaimState::Returned | ClaimState::Refused => Ok(claim.state),
            ClaimState::Asked => {
                self.mark(&claim.id, ClaimState::Returned)?;
                Ok(ClaimState::Returned)
            }
            ClaimState::Done => {
                self.undo(claim)?;
                Ok(ClaimState::Returned)
            }
            ClaimState::Writing | ClaimState::Returning => {
                Err(StashError::Taken(UNFINISHED.into()))
            }
        }
    }

    // ---- What the GM can do ------------------------------------------------

    pub(super) fn give(&mut self, give: &Give) -> Result<(), StashError> {
        let holder = if self.without_sheets {
            if give.character.is_some() {
                return Err(refused("This campaign has no character sheets."));
            }
            give.player
                .as_deref()
                .and_then(|id| players::find_by_id(&self.players, id))
                .cloned()
                .map(|player| (Some(player.id), player.name))
                .ok_or_else(|| refused("Choose one of your players."))?
        } else {
            let id = give
                .character
                .as_deref()
                .filter(|_| give.player.is_none())
                .ok_or_else(|| refused("Choose a character."))?;
            self.owner(&self.sheet(id)?.page)
        };
        let taking = Taking {
            id: claim_id(&give.id)?,
            entry: give.entry.clone(),
            amount: chosen(give.qty, give.coins.clone())?,
            character: give.character.clone(),
            by: holder.0,
            by_name: holder.1,
            given: true,
        };
        let stash = self.doc.parse();
        if already(&stash, &taking)?.is_some() {
            return Ok(());
        }
        self.take(taking)
    }

    pub(super) fn settle_claim(
        &mut self,
        id: &str,
        action: SettleAction,
    ) -> Result<(), StashError> {
        let stash = self.doc.parse();
        let claim = stash.claim(id).ok_or(StashError::Gone)?;
        use ClaimState::*;
        use SettleAction::*;
        match (action, claim.state) {
            (Approve, Asked) => self.approve(claim),
            (Approve, Done) => Ok(()),
            (Refuse, Asked) => self.mark(id, ClaimState::Refused),
            (Refuse, ClaimState::Refused) => Ok(()),
            (Undo, Done) => self.undo(claim),
            (Undo | ReturnOnly, Returned) => Ok(()),
            (ReturnOnly, Done) => self.mark(id, Returned),
            (Finish, Writing) => self.mark(id, Done),
            (Finish, Returning) => self.mark(id, Returned),
            // Nothing reached the sheet, so as if it never was.
            (PutBack, Writing) => self.mark(id, Returned),
            // It never left the sheet, so it is still claimed.
            (PutBack, Returning) => self.mark(id, Done),
            _ => Err(changed_elsewhere()),
        }
    }

    /// The claimant asked some time ago. Everything is checked again.
    fn approve(&mut self, claim: &Claim) -> Result<(), StashError> {
        let stash = self.doc.parse();
        if !stash.entry(&claim.entry).is_some_and(|entry| entry.offered) {
            return Err(refused("Offer it first. It isn't open to players now."));
        }
        if self.without_sheets != claim.character.is_none() {
            return Err(refused(
                "The campaign's rules have changed since. Refuse this and ask them to claim again.",
            ));
        }
        let theirs = match &claim.character {
            Some(id) => share::can_edit_sheet(
                &self.sheet(id)?.page,
                &Viewer {
                    name: &claim.by_name,
                    player_id: claim.by.as_deref(),
                },
            ),
            None => claim
                .by
                .as_deref()
                .is_some_and(|id| players::find_by_id(&self.players, id).is_some()),
        };
        if !theirs {
            return Err(refused(format!(
                "{} no longer has this character.",
                claim.by_name
            )));
        }
        self.take(Taking {
            id: claim.id.clone(),
            entry: claim.entry.clone(),
            amount: claim.amount.clone(),
            character: claim.character.clone(),
            by: claim.by.clone(),
            by_name: claim.by_name.clone(),
            given: false,
        })
    }

    // ---- The moves themselves ----------------------------------------------

    fn take(&mut self, taking: Taking) -> Result<(), StashError> {
        let stash = self.doc.parse();
        let entry = stash.entry(&taking.entry).ok_or(StashError::Gone)?;
        if let Some(problem) = &entry.problem {
            return Err(refused(problem.clone()));
        }
        covers(entry, &taking.amount)?;
        self.make_room()?;
        let Some(character) = &taking.character else {
            self.doc
                .put_claim(&taking.id, taking.yaml(ClaimState::Done));
            return self.save();
        };
        let sheet = self.sheet(character)?;
        let mut fields = sheet.page.meta.extra.clone();
        let mut claim = taking.yaml(ClaimState::Writing);
        match &taking.amount {
            Amount::Qty(qty) => {
                let row = new_row_id(&fields, &stash);
                carry::put_row(
                    &mut fields,
                    &carry::Row {
                        id: &row,
                        name: &self.public_name(entry),
                        qty: *qty,
                        weight: &entry.weight,
                        notes: &entry.notes,
                    },
                )
                .map_err(refused)?;
                claim.insert("row".into(), row.into());
            }
            Amount::Coins(coins) => carry::put_coins(&mut fields, coins).map_err(refused)?,
        }
        self.move_over(&taking.id, claim, sheet, fields, ClaimState::Done)
    }

    fn undo(&mut self, claim: &Claim) -> Result<(), StashError> {
        let Some(character) = &claim.character else {
            return self.mark(&claim.id, ClaimState::Returned);
        };
        let sheet = self.sheet(character)?;
        let mut fields = sheet.page.meta.extra.clone();
        match (&claim.amount, &claim.row) {
            (Amount::Qty(qty), Some(row)) => carry::take_row(&mut fields, row, *qty),
            (Amount::Coins(coins), _) => carry::take_coins(&mut fields, coins),
            (Amount::Qty(_), None) => Err("The claim doesn't say which row it is.".into()),
        }
        .map_err(refused)?;
        let mut pending = self
            .doc
            .claim_mut(&claim.id)
            .ok_or(StashError::Gone)?
            .clone();
        pending.insert("state".into(), ClaimState::Returning.as_str().into());
        self.move_over(&claim.id, pending, sheet, fields, ClaimState::Returned)
    }

    /// The three steps at the top of this file.
    fn move_over(
        &mut self,
        id: &str,
        mut pending: Mapping,
        sheet: Sheet,
        fields: Extra,
        settled: ClaimState,
    ) -> Result<(), StashError> {
        let Sheet { path, page } = sheet;
        let (text, after) = elements::prepare_fields(&page, fields, &self.open.public_ids())?;
        let previous = self.doc.claim_mut(id).cloned();
        pending.insert("before".into(), page.version.as_str().into());
        pending.insert("after".into(), after.as_str().into());
        self.doc.put_claim(id, pending.clone());
        self.save()?;
        reached(Step::Reserved)?;

        if let Err(failed) = elements::commit_fields(&self.open.root, &path, &page, &text, true) {
            // An error from the disk itself can come after the file was
            // replaced, so look at what is there.
            let now = if failed.replacing {
                elements::read(&self.open.root, &path)
                    .ok()
                    .map(|page| page.version)
            } else {
                Some(page.version.clone())
            };
            if now.as_ref() == Some(&page.version) {
                // Should this fail too, the claim stays for recovery.
                self.settle(|doc| match &previous {
                    Some(claim) => doc.put_claim(id, claim.clone()),
                    None => doc.drop_claim(id),
                })?;
                return Err(failed.error.into());
            }
            if now.as_ref() != Some(&after) {
                return Err(StashError::Taken(UNFINISHED.into()));
            }
        }
        // No window made this edit to the page. The watcher tells the host's.
        self.open.seen.remove(&path);
        if let Ok(saved) = elements::parse(&self.open.root, &path, &text) {
            self.open.table_index.insert(
                page.meta.id.clone(),
                TableEntry::at(&self.open.root, &saved),
            );
        }
        self.note
            .merge(&DiskChanges::element(&page.meta.id, &after));
        reached(Step::Placed)?;

        self.settle(|doc| {
            // An older copy of the stash may have been synced in meanwhile.
            // The sheet has the item, so the claim has to be there.
            if doc.claim_mut(id).is_none() {
                doc.put_claim(id, pending.clone());
            }
            mark_claim(doc, id, settled);
        })
    }

    /// Repeats a change on the newest file if another program writes to it
    /// at the same time, or holds it open for a moment.
    fn settle(&mut self, change: impl Fn(&mut Doc)) -> Result<(), StashError> {
        let mut attempt = 0;
        loop {
            change(&mut self.doc);
            let Err(error) = self.save() else {
                return Ok(());
            };
            attempt += 1;
            if attempt == 5 {
                return Err(error);
            }
            if !matches!(error, StashError::Storage(StorageError::Conflict(_))) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            self.doc = Doc::load(&self.open.root)?;
            if self.doc.read_only() {
                return Err(error);
            }
        }
    }

    fn mark(&mut self, id: &str, state: ClaimState) -> Result<(), StashError> {
        mark_claim(&mut self.doc, id, state);
        self.save()
    }

    /// Settles interrupted claims whose sheet is exactly what the app was
    /// about to write. Never touches a sheet.
    pub(super) fn recover(&mut self) -> Result<(), StashError> {
        let finished: Vec<_> = self
            .doc
            .parse()
            .claims
            .into_iter()
            .filter(|claim| claim.state.unfinished())
            .filter(|claim| {
                claim.after.is_some()
                    && claim
                        .character
                        .as_deref()
                        .and_then(|id| self.sheet(id).ok())
                        .map(|sheet| sheet.page.version)
                        == claim.after
            })
            .collect();
        if finished.is_empty() {
            return Ok(());
        }
        for claim in finished {
            let state = match claim.state {
                ClaimState::Writing => ClaimState::Done,
                _ => ClaimState::Returned,
            };
            mark_claim(&mut self.doc, &claim.id, state);
        }
        self.save()
    }

    fn sheet(&self, id: &str) -> Result<Sheet, StashError> {
        let missing = || refused("That character page is missing.");
        let path = self.open.index.get(id).ok_or_else(missing)?.clone();
        let page = elements::read(&self.open.root, &path).map_err(|_| missing())?;
        if page.meta.id != id || page.meta.kind != "character" {
            return Err(missing());
        }
        elements::check_unique(&self.open.root, id, Some(&path)).map_err(|_| {
            refused("Two files have this character's ID. Reconcile the copies first.")
        })?;
        Ok(Sheet { path, page })
    }

    /// Whose character this is, as far as the campaign knows.
    fn owner(&self, page: &Element) -> (Option<String>, String) {
        let owner = share::sheet_owner(&page.meta.extra).unwrap_or("").trim();
        match players::find_by_id(&self.players, owner) {
            Some(player) => (Some(player.id.clone()), player.name.clone()),
            None if looks_like_uuid(owner) => (None, String::new()),
            None => (None, owner.to_owned()),
        }
    }

    /// Claims that came to nothing make way for new ones, oldest first.
    fn make_room(&mut self) -> Result<(), StashError> {
        while self.doc.claims_mut().len() >= MAX_CLAIMS {
            let list = self.doc.claims_mut();
            let old = list
                .iter()
                .position(|claim| {
                    matches!(file::text(claim, "state"), Some("returned" | "refused"))
                })
                .ok_or_else(|| {
                    refused("The stash has no room for more claims. Remove an old entry.")
                })?;
            list.remove(old);
        }
        Ok(())
    }
}

fn mark_claim(doc: &mut Doc, id: &str, state: ClaimState) {
    if let Some(claim) = doc.claim_mut(id) {
        claim.insert("state".into(), state.as_str().into());
        claim.shift_remove("before");
        claim.shift_remove("after");
    }
}

/// What became of a claim with this ID, if there is one.
fn already(stash: &Stash, taking: &Taking) -> Result<Option<ClaimState>, StashError> {
    match stash.claim(&taking.id) {
        None => Ok(None),
        Some(claim) if !taking.is(claim) => Err(StashError::Taken(ID_USED.into())),
        Some(claim) if claim.state.unfinished() => Err(StashError::Taken(UNFINISHED.into())),
        Some(claim) => Ok(Some(claim.state)),
    }
}

fn covers(entry: &Entry, amount: &Amount) -> Result<(), StashError> {
    if entry.amount.qty().is_some() != amount.qty().is_some() {
        return Err(refused("Choose an amount of what the entry holds."));
    }
    if entry.remaining.less(amount).is_some() {
        return Ok(());
    }
    Err(StashError::Taken(if entry.remaining.is_empty() {
        "Already claimed.".into()
    } else {
        "There isn't that much left.".into()
    }))
}
