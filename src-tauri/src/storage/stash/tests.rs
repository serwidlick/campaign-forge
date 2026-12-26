use super::ledger::{AT_STEP, Step};
use super::*;
use serde_json::json;

const RING: &str = "1f9c02ab";
const ARROWS: &str = "2f9c02ab";
const HOARD: &str = "3f9c02ab";
const MIRA: &str = "2c7702b4-9f0e-4a35-8a0b-5b1f6f0a9e10";
const TOBIN: &str = "2c7702b4-9f0e-4a35-8a0b-5b1f6f0a9e11";

fn uuid(n: u32) -> String {
    format!("0b5e2f64-3c0e-4a6d-8f51-6a0f{n:08x}")
}

struct Table {
    root: tempfile::TempDir,
    state: AppState,
    campaign: String,
    mira: String,
    tobin: String,
}

const PLAYER_MIRA: Viewer<'static> = Viewer {
    name: "Mira",
    player_id: Some(MIRA),
};
const PLAYER_TOBIN: Viewer<'static> = Viewer {
    name: "Tobin",
    player_id: Some(TOBIN),
};

/// Stops the app at a step (`true`), or lets a test change files there.
fn at_step(hook: impl FnMut(Step) -> bool + 'static) {
    AT_STEP.set(Some(Box::new(hook)));
}

fn stop_at(step: Step) {
    at_step(move |now| now == step);
}

fn carry_on() {
    AT_STEP.set(None);
}

impl Table {
    /// Two players with a character each, and a stash open to everyone.
    fn new() -> Self {
        carry_on();
        let root = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let meta = state
            .create_campaign(
                root.path().to_string_lossy().into_owned(),
                "Test".into(),
                None,
            )
            .unwrap();
        state
            .update_campaign(
                None,
                None,
                Some(
                    serde_json::from_value(json!({"players": [
                        {"id": MIRA, "name": "Mira"}, {"id": TOBIN, "name": "Tobin"}
                    ]}))
                    .unwrap(),
                ),
            )
            .unwrap();
        state
            .set_plugin_audience(&meta.id, PARTY_STASH, Audience::Everyone)
            .unwrap();
        let character = |name: &str, owner: &str| {
            state
                .create_element(
                    "character",
                    name,
                    Some(
                        serde_json::from_value(json!({
                            "shared": true, "custom": {"kept": true},
                            "sheet": {
                                "owner": owner,
                                "currency": {"gp": 10, "odd": "kept"},
                                "inventory": [
                                    {"name": "Rope", "qty": 1, "custom": "no ID"},
                                    {"id": "aaaaaaaa", "name": "Kit", "qty": 2}
                                ]
                            }
                        }))
                        .unwrap(),
                    ),
                )
                .unwrap()
                .meta
                .id
        };
        let table = Self {
            mira: character("Ash", MIRA),
            tobin: character("Bram", TOBIN),
            root,
            campaign: meta.id,
            state,
        };
        table.add(RING, json!({"state":"offered","name":"Tarnished ring","qty":1,"weight":"1 lb","notes":"Warm.","gmNotes":"Cursed."}));
        table.add(ARROWS, json!({"state":"offered","name":"Arrows","qty":20}));
        table.add(HOARD, json!({"state":"offered","coins":{"gp":120,"sp":45}}));
        table
    }

    fn try_edit(&self, change: Value) -> Result<StashView, StashError> {
        self.state.edit_stash(
            serde_json::from_value(json!({"campaignId": self.campaign, "change": change})).unwrap(),
        )
    }

    fn edit(&self, change: Value) -> StashView {
        self.try_edit(change).unwrap()
    }

    fn add(&self, id: &str, fields: Value) -> StashView {
        self.edit(json!({"kind":"add","id":id,"fields":fields}))
    }

    fn settle(&self, claim: &str, action: &str) -> Result<StashView, StashError> {
        self.state.settle_stash(
            serde_json::from_value(
                json!({"campaignId": self.campaign, "claim": claim, "action": action}),
            )
            .unwrap(),
        )
    }

    fn give(&self, claim: Value) -> Result<StashView, StashError> {
        let mut claim = claim;
        claim["campaignId"] = json!(self.campaign);
        self.state
            .give_stash(serde_json::from_value(claim).unwrap())
    }

    fn claim(&self, viewer: &Viewer<'_>, claim: Value) -> Result<ClaimState, StashError> {
        self.state
            .claim_stash(viewer, serde_json::from_value(claim).unwrap())
    }

    fn mira_takes(&self, id: &str, entry: &str, qty: u64) -> Result<ClaimState, StashError> {
        self.claim(
            &PLAYER_MIRA,
            json!({"id": id, "entry": entry, "character": self.mira, "qty": qty}),
        )
    }

    fn tobin_takes(&self, id: &str, entry: &str, qty: u64) -> Result<ClaimState, StashError> {
        self.claim(
            &PLAYER_TOBIN,
            json!({"id": id, "entry": entry, "character": self.tobin, "qty": qty}),
        )
    }

    fn sheet(&self, id: &str) -> Value {
        self.state.read_element(id).unwrap().meta.extra["sheet"].clone()
    }

    fn rows(&self, id: &str, name: &str) -> Vec<Value> {
        self.sheet(id)["inventory"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["name"] == name)
            .cloned()
            .collect()
    }

    fn left(&self, entry: &str) -> u64 {
        let view = self.state.read_stash().unwrap();
        let entry = view.entries.iter().find(|e| e.id == entry).unwrap();
        entry.remaining_qty.unwrap()
    }

    fn state_of(&self, claim: &str) -> Option<ClaimState> {
        let view = self.state.read_stash().unwrap();
        view.claims.iter().find(|c| c.id == claim).map(|c| c.state)
    }

    fn page_path(&self, id: &str) -> PathBuf {
        let page = self.state.read_element(id).unwrap();
        self.root.path().join(page.meta.path)
    }

    fn stash_path(&self) -> PathBuf {
        file::path(self.root.path())
    }

    fn stash_text(&self) -> String {
        std::fs::read_to_string(self.stash_path()).unwrap()
    }

    /// The app is started again after it stopped somewhere.
    fn reopen(&mut self) {
        carry_on();
        self.state = AppState::default();
        self.state
            .open_campaign(self.root.path().to_string_lossy().into_owned())
            .unwrap();
    }
}

fn replace(path: &Path, from: &str, to: &str) {
    let text = std::fs::read_to_string(path).unwrap();
    assert!(text.contains(from), "{from} is not in {text}");
    std::fs::write(path, text.replacen(from, to, 1)).unwrap();
}

#[test]
fn a_claim_adds_one_row_and_leaves_the_rest_of_the_page_alone() {
    let t = Table::new();
    let path = t.page_path(&t.mira);
    let text = std::fs::read_to_string(&path).unwrap();
    let body = "\r\n\n# Ash\n\nno newline at the end";
    std::fs::write(
        &path,
        format!("---\n{}---\n{body}", frontmatter::split(&text).unwrap().0),
    )
    .unwrap();
    let before = t.sheet(&t.mira);
    assert_eq!(t.mira_takes(&uuid(1), RING, 1).unwrap(), ClaimState::Done);
    let after = t.sheet(&t.mira);
    let rows = after["inventory"].as_array().unwrap();
    // The legacy row still has no ID.
    assert_eq!(rows[..2], before["inventory"].as_array().unwrap()[..]);
    let mut row = rows[2].clone();
    let id = row.as_object_mut().unwrap().remove("id").unwrap();
    assert!(file::valid_id(id.as_str().unwrap()));
    assert_eq!(
        row,
        json!({"name":"Tarnished ring","qty":1,"weight":"1 lb","notes":"Warm."})
    );
    assert_eq!(after["currency"], before["currency"]);
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.ends_with(&format!("\n---\n{body}")));
    for private in ["Cursed", &uuid(1), RING] {
        assert!(!text.contains(private));
    }
    let view = t.state.read_stash().unwrap();
    assert_eq!(view.claims[0].row.as_deref(), id.as_str());
    assert_eq!(view.claims[0].by_name, "Mira");
    assert!(!t.stash_text().contains("before:") && !t.stash_text().contains("after:"));
}

#[test]
fn coins_add_to_the_balance_and_come_off_it_again() {
    let t = Table::new();
    let claim =
        json!({"id":uuid(1),"entry":HOARD,"character":t.mira,"coins":{"gp":20,"sp":5,"cp":0}});
    t.claim(&PLAYER_MIRA, claim).unwrap();
    assert_eq!(
        t.sheet(&t.mira)["currency"],
        json!({"gp":30,"odd":"kept","sp":5})
    );
    let view = t.state.read_stash().unwrap();
    assert_eq!(
        serde_json::to_value(&view.entries[2].remaining_coins).unwrap(),
        json!({"gp":100,"sp":40})
    );
    // More of one coin than is left refuses the whole claim.
    let greedy = json!({"id":uuid(2),"entry":HOARD,"character":t.mira,"coins":{"gp":1,"sp":41}});
    assert!(matches!(
        t.claim(&PLAYER_MIRA, greedy),
        Err(StashError::Taken(_))
    ));
    t.state.return_stash(&PLAYER_MIRA, &uuid(1)).unwrap();
    assert_eq!(t.sheet(&t.mira)["currency"]["gp"], 10);
    assert_eq!(t.sheet(&t.mira)["currency"]["sp"], 0);
}

#[test]
fn a_retry_answers_with_the_first_claim_and_never_adds_a_second() {
    let mut t = Table::new();
    t.mira_takes(&uuid(1), ARROWS, 5).unwrap();
    // The reply was lost. The client repeats itself, also after a restart
    // and after the GM withdrew the entry.
    assert_eq!(t.mira_takes(&uuid(1), ARROWS, 5).unwrap(), ClaimState::Done);
    t.reopen();
    t.edit(json!({"kind":"update","id":ARROWS,"expected":{"state":"offered"},"fields":{"state":"prepared"}}));
    assert_eq!(t.mira_takes(&uuid(1), ARROWS, 5).unwrap(), ClaimState::Done);
    assert_eq!(t.rows(&t.mira, "Arrows").len(), 1);
    assert_eq!(t.left(ARROWS), 15);
    // The same ID for anything else, or by anyone else, is refused.
    assert!(matches!(
        t.mira_takes(&uuid(1), ARROWS, 6),
        Err(StashError::Taken(_))
    ));
    assert!(matches!(
        t.tobin_takes(&uuid(1), ARROWS, 5),
        Err(StashError::Taken(_))
    ));
    // As is a case variant, which would make the file ambiguous.
    assert_eq!(
        t.mira_takes(&uuid(1).to_uppercase(), ARROWS, 5).unwrap(),
        ClaimState::Done
    );
    assert_eq!(t.left(ARROWS), 15);
}

#[test]
fn two_players_racing_for_the_last_one_get_one_between_them() {
    for _ in 0..8 {
        let t = Table::new();
        let start = std::sync::Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let mira = scope.spawn(|| {
                start.wait();
                t.mira_takes(&uuid(1), RING, 1)
            });
            let tobin = scope.spawn(|| {
                start.wait();
                t.tobin_takes(&uuid(2), RING, 1)
            });
            [mira.join().unwrap(), tobin.join().unwrap()]
        });
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(results.iter().any(|r| matches!(
            r,
            Err(StashError::Taken(message)) if message == "Already claimed."
        )));
        let rows =
            t.rows(&t.mira, "Tarnished ring").len() + t.rows(&t.tobin, "Tarnished ring").len();
        assert_eq!(rows, 1);
        assert_eq!(t.left(RING), 0);
    }
}

#[test]
fn partial_claims_share_a_pile() {
    let t = Table::new();
    t.mira_takes(&uuid(1), ARROWS, 5).unwrap();
    t.tobin_takes(&uuid(2), ARROWS, 10).unwrap();
    assert_eq!(t.left(ARROWS), 5);
    assert!(matches!(
        t.tobin_takes(&uuid(3), ARROWS, 6),
        Err(StashError::Taken(_))
    ));
    for amount in [
        json!({"qty":0}),
        json!({"coins":{"gp":1}}),
        json!({}),
        json!({"qty":1,"coins":{"gp":1}}),
    ] {
        let mut claim = json!({"id":uuid(4),"entry":ARROWS,"character":t.mira});
        claim
            .as_object_mut()
            .unwrap()
            .extend(amount.as_object().unwrap().clone());
        assert!(matches!(
            t.claim(&PLAYER_MIRA, claim),
            Err(StashError::Refused(_))
        ));
    }
    // Quantity can't drop below what is claimed.
    let shrink = |qty: u64| {
        t.try_edit(json!({"kind":"update","id":ARROWS,"expected":{"qty":20},"fields":{"qty":qty}}))
    };
    assert!(shrink(14).is_err());
    assert_eq!(t.left(ARROWS), 5);
    shrink(15).unwrap();
    assert_eq!(t.left(ARROWS), 0);
}

#[test]
fn stopping_after_the_first_write_reserves_the_item_until_the_gm_decides() {
    let mut t = Table::new();
    stop_at(Step::Reserved);
    assert!(t.mira_takes(&uuid(1), RING, 1).is_err());
    t.reopen();
    // Not on the sheet, not free for anyone else, and nothing was guessed.
    assert!(t.rows(&t.mira, "Tarnished ring").is_empty());
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Writing));
    assert_eq!(
        t.state.read_stash().unwrap().claims[0].on_sheet,
        Some(false)
    );
    assert_eq!(t.left(RING), 0);
    for retry in [
        t.mira_takes(&uuid(1), RING, 1),
        t.tobin_takes(&uuid(2), RING, 1),
    ] {
        assert!(matches!(retry, Err(StashError::Taken(_))));
    }
    // It can't be removed while in doubt either.
    assert!(
        t.try_edit(json!({"kind":"remove","id":RING,"expected":{}}))
            .is_err()
    );
    t.settle(&uuid(1), "putBack").unwrap();
    assert_eq!(t.left(RING), 1);
    t.tobin_takes(&uuid(2), RING, 1).unwrap();
    assert_eq!(t.rows(&t.tobin, "Tarnished ring").len(), 1);
}

#[test]
fn stopping_after_the_second_write_is_completed_on_opening() {
    let mut t = Table::new();
    stop_at(Step::Placed);
    assert!(t.mira_takes(&uuid(1), RING, 1).is_err());
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Writing));
    t.reopen();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
    assert_eq!(t.mira_takes(&uuid(1), RING, 1).unwrap(), ClaimState::Done);
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
    assert_eq!(t.left(RING), 0);
}

#[test]
fn an_unfinished_claim_is_completed_before_the_next_change_too() {
    let t = Table::new();
    stop_at(Step::Placed);
    assert!(t.mira_takes(&uuid(1), RING, 1).is_err());
    carry_on();
    assert_eq!(t.mira_takes(&uuid(1), RING, 1).unwrap(), ClaimState::Done);
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
}

#[test]
fn a_sheet_edited_after_a_stop_is_left_to_the_gm() {
    let mut t = Table::new();
    stop_at(Step::Placed);
    assert!(t.mira_takes(&uuid(1), RING, 1).is_err());
    replace(&t.page_path(&t.mira), "name: Kit", "name: Mess kit");
    t.reopen();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Writing));
    assert_eq!(t.state.read_stash().unwrap().claims[0].on_sheet, Some(true));
    assert_eq!(t.left(RING), 0);
    t.settle(&uuid(1), "finish").unwrap();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
    assert_eq!(t.rows(&t.mira, "Mess kit").len(), 1);
}

#[test]
fn a_deleted_character_leaves_an_interrupted_claim_reserved() {
    let mut t = Table::new();
    stop_at(Step::Placed);
    assert!(t.mira_takes(&uuid(1), RING, 1).is_err());
    std::fs::remove_file(t.page_path(&t.mira)).unwrap();
    t.reopen();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Writing));
    assert_eq!(t.left(RING), 0);
}

#[test]
fn undo_survives_a_stop_after_each_write() {
    let mut t = Table::new();
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    stop_at(Step::Reserved);
    assert!(t.settle(&uuid(1), "undo").is_err());
    t.reopen();
    // Still on the sheet, so still claimed.
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Returning));
    assert_eq!(
        (t.left(RING), t.rows(&t.mira, "Tarnished ring").len()),
        (0, 1)
    );
    t.settle(&uuid(1), "putBack").unwrap();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));

    stop_at(Step::Placed);
    assert!(t.settle(&uuid(1), "undo").is_err());
    assert_eq!(
        (t.left(RING), t.rows(&t.mira, "Tarnished ring").len()),
        (0, 0)
    );
    t.reopen();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Returned));
    assert_eq!(
        (t.left(RING), t.rows(&t.mira, "Tarnished ring").len()),
        (1, 0)
    );
    // Undoing again changes nothing.
    t.settle(&uuid(1), "undo").unwrap();
    assert_eq!(t.left(RING), 1);
}

#[test]
fn a_sheet_edited_during_a_claim_wins_and_the_item_stays_in_the_stash() {
    let t = Table::new();
    let path = t.page_path(&t.mira);
    at_step(move |step| {
        if step == Step::Reserved {
            replace(&path, "name: Kit", "name: Mess kit");
        }
        false
    });
    assert!(matches!(
        t.mira_takes(&uuid(1), RING, 1),
        Err(StashError::Storage(StorageError::Conflict(_)))
    ));
    carry_on();
    assert_eq!(t.state_of(&uuid(1)), None);
    assert_eq!(t.left(RING), 1);
    assert_eq!(t.rows(&t.mira, "Mess kit").len(), 1);
    // Trying again with the same ID now works, on top of that edit.
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    assert_eq!(t.rows(&t.mira, "Mess kit").len(), 1);
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);

    // The same for an undo: it goes back to being claimed.
    let path = t.page_path(&t.mira);
    at_step(move |step| {
        if step == Step::Reserved {
            replace(&path, "name: Mess kit", "name: Kit");
        }
        false
    });
    assert!(t.settle(&uuid(1), "undo").is_err());
    carry_on();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert_eq!(
        (t.left(RING), t.rows(&t.mira, "Tarnished ring").len()),
        (0, 1)
    );
}

#[test]
fn a_stash_edited_during_a_claim_keeps_both_changes() {
    let t = Table::new();
    let path = t.stash_path();
    at_step(move |step| {
        if step == Step::Placed {
            replace(&path, "name: Arrows", "name: Silver arrows");
        }
        false
    });
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    carry_on();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert!(t.stash_text().contains("Silver arrows"));
    assert_eq!(t.left(RING), 0);
}

#[test]
fn an_older_copy_synced_in_during_a_claim_can_not_bring_the_item_back() {
    let t = Table::new();
    let path = t.stash_path();
    let old = t.stash_text();
    at_step(move |step| {
        if step == Step::Placed {
            std::fs::write(&path, &old).unwrap();
        }
        false
    });
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    carry_on();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert_eq!(t.left(RING), 0);
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
}

#[test]
fn undo_refuses_when_the_sheet_no_longer_has_it_all() {
    let t = Table::new();
    t.mira_takes(&uuid(1), ARROWS, 5).unwrap();
    let path = t.page_path(&t.mira);
    let stash = t.stash_text();
    replace(&path, "qty: 5", "qty: 4");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(matches!(
        t.settle(&uuid(1), "undo"),
        Err(StashError::Refused(_))
    ));
    assert!(t.state.return_stash(&PLAYER_MIRA, &uuid(1)).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    assert_eq!(t.stash_text(), stash);
    // More than was claimed: only the claimed part leaves.
    replace(&path, "qty: 4", "qty: 7");
    t.settle(&uuid(1), "undo").unwrap();
    assert_eq!(t.rows(&t.mira, "Arrows")[0]["qty"], 2);
    assert_eq!(t.left(ARROWS), 20);

    // Coins that were spent.
    let coins = json!({"id":uuid(2),"entry":HOARD,"character":t.mira,"coins":{"gp":100}});
    t.claim(&PLAYER_MIRA, coins).unwrap();
    replace(&path, "gp: 110", "gp: 99");
    assert!(t.settle(&uuid(2), "undo").is_err());
    // The GM sorted the sheet out by hand.
    t.settle(&uuid(2), "returnOnly").unwrap();
    assert_eq!(t.sheet(&t.mira)["currency"]["gp"], 99);
    assert_eq!(t.state_of(&uuid(2)), Some(ClaimState::Returned));
}

#[test]
fn undo_asks_for_an_attack_link_to_be_removed_first() {
    let t = Table::new();
    let view = t
        .give(json!({"id":uuid(1),"entry":RING,"character":t.mira,"qty":1}))
        .unwrap();
    let row = view.claims[0].row.clone().unwrap();
    let mut page = t.state.read_element(&t.mira).unwrap();
    page.meta.extra["sheet"]["attacks"] = json!([{"id":"bbbbbbbb","name":"Ring","itemId":row}]);
    t.state
        .save_element(SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: Vec::new(),
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        })
        .unwrap();
    let error = t.settle(&uuid(1), "undo").unwrap_err().to_string();
    assert!(error.contains("Remove that link first"), "{error}");
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
}

#[test]
fn a_sheet_that_can_not_take_it_is_refused_before_anything_is_written() {
    let t = Table::new();
    let bad = |sheet: Value| {
        t.state
            .create_element(
                "character",
                "Odd",
                Some(serde_json::from_value(json!({"shared":true,"sheet":sheet})).unwrap()),
            )
            .unwrap()
            .meta
            .id
    };
    let row = |id: usize| json!({"id":format!("{id:08x}"),"name":"x","qty":1});
    let stash = t.stash_text();
    for (sheet, amount) in [
        (json!(null), json!({"entry":RING,"qty":1})),
        (json!({"inventory":"none"}), json!({"entry":RING,"qty":1})),
        (json!({"inventory":["none"]}), json!({"entry":RING,"qty":1})),
        (
            json!({"inventory":(0..2048).map(row).collect::<Vec<_>>()}),
            json!({"entry":RING,"qty":1}),
        ),
        (
            json!({"currency":[]}),
            json!({"entry":HOARD,"coins":{"gp":1}}),
        ),
        (
            json!({"currency":{"gp":"ten"}}),
            json!({"entry":HOARD,"coins":{"gp":1}}),
        ),
        (
            json!({"currency":{"gp":1_000_000_000}}),
            json!({"entry":HOARD,"coins":{"gp":1}}),
        ),
    ] {
        let id = bad(sheet);
        let before = t.state.read_element(&id).unwrap().version;
        let mut give = amount;
        give["id"] = json!(uuid(9));
        give["character"] = json!(id);
        assert!(matches!(t.give(give), Err(StashError::Refused(_))));
        assert_eq!(t.state.read_element(&id).unwrap().version, before);
        assert_eq!(t.stash_text(), stash);
    }
    // A sheet that simply has no list yet gets one.
    let id = bad(json!({"owner":""}));
    t.give(json!({"id":uuid(9),"entry":RING,"character":id,"qty":1}))
        .unwrap();
    assert_eq!(t.rows(&id, "Tarnished ring").len(), 1);
}

#[test]
fn a_character_with_two_files_takes_nothing() {
    let t = Table::new();
    let path = t.page_path(&t.mira);
    std::fs::copy(&path, path.with_file_name("ash copy.md")).unwrap();
    assert!(matches!(
        t.mira_takes(&uuid(1), RING, 1),
        Err(StashError::NotYours)
    ));
    assert_eq!(t.left(RING), 1);
}

#[test]
fn only_the_owner_of_a_character_can_claim_for_it() {
    let t = Table::new();
    let claim = |character: &str| json!({"id":uuid(1),"entry":RING,"character":character,"qty":1});
    let guest = Viewer {
        name: MIRA,
        player_id: None,
    };
    let private = t
        .state
        .create_element(
            "character",
            "Hidden",
            Some(serde_json::from_value(json!({"sheet":{"owner":MIRA}})).unwrap()),
        )
        .unwrap()
        .meta
        .id;
    let mut answers = HashSet::new();
    for (viewer, character) in [
        (&PLAYER_MIRA, t.tobin.as_str()),
        (&PLAYER_MIRA, private.as_str()),
        (&PLAYER_MIRA, "no-such-character"),
        (&guest, t.mira.as_str()),
    ] {
        let error = t.claim(viewer, claim(character)).unwrap_err();
        assert!(matches!(error, StashError::NotYours));
        answers.insert(error.to_string());
    }
    assert_eq!(answers.len(), 1);
    let mut none = claim("");
    none.as_object_mut().unwrap().remove("character");
    assert!(matches!(
        t.claim(&PLAYER_MIRA, none),
        Err(StashError::NotYours)
    ));
    // Nothing about the item can come from the player.
    for extra in [
        "name",
        "notes",
        "weight",
        "item",
        "row",
        "byName",
        "campaignId",
    ] {
        let mut sent = claim(&t.mira);
        sent[extra] = json!("mine");
        assert!(serde_json::from_value::<PlayerClaim>(sent).is_err());
    }
    assert_eq!(t.left(RING), 1);
    // Someone else's claim can't be put back.
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    assert!(matches!(
        t.state.return_stash(&PLAYER_TOBIN, &uuid(1)),
        Err(StashError::Gone)
    ));
    // Nor can what the GM handed out.
    t.give(json!({"id":uuid(2),"entry":ARROWS,"character":t.mira,"qty":1}))
        .unwrap();
    assert!(matches!(
        t.state.return_stash(&PLAYER_MIRA, &uuid(2)),
        Err(StashError::Gone)
    ));
}

#[test]
fn prepared_withdrawn_and_closed_all_refuse_without_a_hint() {
    let t = Table::new();
    t.add("4f9c02ab", json!({"name":"Secret crown"}));
    let mut answers = HashSet::new();
    for entry in ["4f9c02ab", "ffffffff"] {
        answers.insert(t.mira_takes(&uuid(1), entry, 1).unwrap_err().to_string());
    }
    assert_eq!(answers.len(), 1);
    for audience in [Audience::Off, Audience::Gm] {
        t.state
            .set_plugin_audience(&t.campaign, PARTY_STASH, audience)
            .unwrap();
        assert!(matches!(
            t.mira_takes(&uuid(1), RING, 1),
            Err(StashError::Closed)
        ));
        assert!(matches!(
            t.state.return_stash(&PLAYER_MIRA, &uuid(1)),
            Err(StashError::Closed)
        ));
        assert!(t.state.stash_for_players().unwrap().is_none());
    }
    assert_eq!(t.left(RING), 1);
}

#[test]
fn asking_first_holds_nothing_and_is_checked_again() {
    let t = Table::new();
    t.edit(json!({"kind":"settings","expected":{"approval":false},"fields":{"approval":true}}));
    assert_eq!(t.mira_takes(&uuid(1), RING, 1).unwrap(), ClaimState::Asked);
    assert_eq!(t.tobin_takes(&uuid(2), RING, 1).unwrap(), ClaimState::Asked);
    assert_eq!(t.mira_takes(&uuid(1), RING, 1).unwrap(), ClaimState::Asked);
    assert!(t.mira_takes(&uuid(3), RING, 1).is_err());
    assert_eq!(t.left(RING), 1);
    assert!(t.rows(&t.mira, "Tarnished ring").is_empty());
    t.settle(&uuid(1), "approve").unwrap();
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
    t.settle(&uuid(1), "approve").unwrap();
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
    // Someone else's was approved first.
    assert!(matches!(
        t.settle(&uuid(2), "approve"),
        Err(StashError::Taken(_))
    ));
    assert_eq!(t.state_of(&uuid(2)), Some(ClaimState::Asked));
    t.settle(&uuid(2), "refuse").unwrap();
    assert_eq!(
        t.tobin_takes(&uuid(2), RING, 1).unwrap(),
        ClaimState::Refused
    );
    // The character went to another player between asking and approving.
    t.tobin_takes(&uuid(4), ARROWS, 1).unwrap();
    replace(&t.page_path(&t.tobin), TOBIN, MIRA);
    assert!(t.settle(&uuid(4), "approve").is_err());
    assert_eq!(t.left(ARROWS), 20);
    // A request can be withdrawn.
    t.mira_takes(&uuid(5), ARROWS, 1).unwrap();
    t.state.return_stash(&PLAYER_MIRA, &uuid(5)).unwrap();
    assert!(t.settle(&uuid(5), "approve").is_err());
}

#[test]
fn stopping_during_an_approval_neither_loses_nor_repeats_it() {
    let mut t = Table::new();
    t.edit(json!({"kind":"settings","expected":{"approval":false},"fields":{"approval":true}}));
    t.mira_takes(&uuid(1), RING, 1).unwrap();
    stop_at(Step::Placed);
    assert!(t.settle(&uuid(1), "approve").is_err());
    t.reopen();
    assert_eq!(t.state_of(&uuid(1)), Some(ClaimState::Done));
    assert_eq!(t.rows(&t.mira, "Tarnished ring").len(), 1);
}

#[test]
fn without_sheets_the_stash_says_who_holds_what() {
    let t = Table::new();
    let page = std::fs::read(t.page_path(&t.mira)).unwrap();
    t.state
        .update_campaign(
            None,
            None,
            Some(serde_json::from_value(json!({"rules":"generic"})).unwrap()),
        )
        .unwrap();
    t.edit(json!({"kind":"settings","expected":{"units":["cp","sp","ep","gp","pp"]},"fields":{"units":["crowns"]}}));
    t.add(
        "4f9c02ab",
        json!({"state":"offered","coins":{"crowns":100}}),
    );
    let claim = json!({"id":uuid(1),"entry":"4f9c02ab","coins":{"crowns":30}});
    let guest = Viewer {
        name: "Mira",
        player_id: None,
    };
    assert!(matches!(
        t.claim(&guest, claim.clone()),
        Err(StashError::NotYours)
    ));
    assert_eq!(t.claim(&PLAYER_MIRA, claim).unwrap(), ClaimState::Done);
    let view = t
        .give(json!({"id":uuid(2),"entry":"4f9c02ab","player":TOBIN,"coins":{"crowns":20}}))
        .unwrap();
    assert_eq!(view.claims[0].by_name, "Mira");
    assert_eq!(view.claims[1].by_name, "Tobin");
    assert!(view.claims.iter().all(|c| c.character.is_none()));
    assert_eq!(
        view.entries[3].remaining_coins.as_ref().unwrap()["crowns"],
        50
    );
    assert_eq!(std::fs::read(t.page_path(&t.mira)).unwrap(), page);
    t.state.return_stash(&PLAYER_MIRA, &uuid(1)).unwrap();
    // Back to sheets: the crowns are still there, but fit on no sheet.
    t.state
        .update_campaign(
            None,
            None,
            Some(serde_json::from_value(json!({"rules":null})).unwrap()),
        )
        .unwrap();
    let error = t
        .give(json!({"id":uuid(3),"entry":"4f9c02ab","character":t.mira,"coins":{"crowns":1}}))
        .unwrap_err();
    assert!(error.to_string().contains("no place for crowns"));
    assert_eq!(t.state_of(&uuid(3)), None);
}

#[test]
fn the_file_keeps_what_this_version_does_not_know() {
    let t = Table::new();
    let path = t.stash_path();
    replace(
        &path,
        "approval: false",
        "approval: false\nfuture:\n  deep: [1, two]",
    );
    replace(&path, "name: Arrows", "name: Arrows\n  colour: blue");
    let body = "\n\r\nPrivate notes about the hoard.\r\n\nno newline";
    let text = t.stash_text() + body;
    std::fs::write(&path, text).unwrap();
    t.mira_takes(&uuid(1), ARROWS, 1).unwrap();
    t.edit(
        json!({"kind":"update","id":ARROWS,"expected":{"notes":null},"fields":{"notes":"Sharp"}}),
    );
    let text = t.stash_text();
    assert!(text.ends_with(&format!("---\n{body}")), "{text}");
    let yaml: Value = serde_yaml_ng::from_str(frontmatter::split(&text).unwrap().0).unwrap();
    assert_eq!(yaml["future"], json!({"deep":[1,"two"]}));
    assert_eq!(yaml["entries"][1]["colour"], "blue");
    assert_eq!(yaml["type"], "party-stash");
    // No name, so nothing can take it for a page.
    assert!(yaml.get("name").is_none());
    assert!(
        t.state
            .list_elements()
            .unwrap()
            .iter()
            .all(|e| !e.meta.path.contains("stash"))
    );
    assert!(t.state.search_elements("hoard", 10).unwrap().is_empty());
}

#[test]
fn edits_from_two_windows_never_overwrite_each_other() {
    let t = Table::new();
    let rename = |from: &str, to: &str| {
        t.try_edit(
            json!({"kind":"update","id":ARROWS,"expected":{"name":from},"fields":{"name":to}}),
        )
    };
    rename("Arrows", "Bolts").unwrap();
    assert!(matches!(
        rename("Arrows", "Darts"),
        Err(StashError::Taken(_))
    ));
    assert!(
        t.try_edit(json!({"kind":"update","id":ARROWS,"expected":{},"fields":{"name":"Darts"}}))
            .is_err()
    );
    assert!(
        t.try_edit(json!({"kind":"remove","id":ARROWS,"expected":{"name":"Arrows"}}))
            .is_err()
    );
    assert!(
        t.try_edit(json!({"kind":"notes","expected":"old","text":"new"}))
            .is_err()
    );
    t.edit(json!({"kind":"notes","expected":"","text":"The hoard"}));
    // Adding twice after a lost answer adds once.
    t.add("4f9c02ab", json!({"name":"Crown"}));
    t.add("4f9c02ab", json!({"name":"Crown"}));
    let view = t.state.read_stash().unwrap();
    assert_eq!(view.entries.len(), 4);
    assert_eq!(view.entries[3].state, "prepared");
    assert!(
        t.try_edit(json!({"kind":"add","id":"5f9c02ab","fields":{}}))
            .is_err()
    );
    assert!(
        t.try_edit(json!({"kind":"add","id":"5f9c02ab","fields":{"name":"x","row":"1"}}))
            .is_err()
    );
    assert!(
        t.try_edit(json!({"kind":"add","id":"5f9c02ab","fields":{"item":uuid(1)}}))
            .is_err()
    );
}

#[test]
fn removing_an_entry_takes_its_claims_and_leaves_the_sheet() {
    let t = Table::new();
    t.mira_takes(&uuid(1), ARROWS, 5).unwrap();
    let view = t.edit(json!({"kind":"remove","id":ARROWS,"expected":{"name":"Arrows"}}));
    assert!(view.claims.is_empty());
    assert_eq!(view.entries.len(), 2);
    assert_eq!(t.rows(&t.mira, "Arrows").len(), 1);
}

#[test]
fn a_damaged_file_withholds_rather_than_hands_out_twice() {
    let t = Table::new();
    t.mira_takes(&uuid(1), ARROWS, 5).unwrap();
    let path = t.stash_path();
    let good = t.stash_text();
    // A claim that can't be read may hold any part of its entry.
    replace(&path, "state: done", "state: finished");
    assert!(matches!(
        t.tobin_takes(&uuid(2), ARROWS, 1),
        Err(StashError::Gone)
    ));
    t.tobin_takes(&uuid(2), RING, 1).unwrap();
    // One that doesn't even name an entry blocks all of them.
    std::fs::write(&path, &good).unwrap();
    replace(&path, &format!("entry: {ARROWS}"), "entry: null");
    assert!(t.tobin_takes(&uuid(3), HOARD, 1).is_err());
    assert!(!t.state.read_stash().unwrap().problems.is_empty());
    // Two entries with one ID, and an entry with a broken amount.
    std::fs::write(&path, &good).unwrap();
    replace(&path, HOARD, RING);
    replace(&path, "qty: 20", "qty: lots");
    let view = t.state.read_stash().unwrap();
    assert!(view.entries.is_empty());
    assert_eq!(view.problems.len(), 3);
    // A newer format is read-only, and closed to players.
    std::fs::write(&path, &good).unwrap();
    replace(&path, "version: 1", "version: 2");
    assert!(t.state.read_stash().unwrap().read_only);
    assert!(
        t.try_edit(json!({"kind":"notes","expected":"","text":"x"}))
            .is_err()
    );
    assert!(
        t.state
            .stash_for_players()
            .unwrap()
            .unwrap()
            .entries
            .is_empty()
    );
    // A file that is no stash at all is never replaced.
    std::fs::write(&path, "just notes").unwrap();
    assert!(t.state.read_stash().is_err());
    assert!(
        t.try_edit(json!({"kind":"add","id":"5f9c02ab","fields":{"name":"x"}}))
            .is_err()
    );
    assert_eq!(t.stash_text(), "just notes");
}

#[test]
fn an_outside_edit_reaches_gm_windows_and_the_next_claim() {
    let t = Table::new();
    let path = t.stash_path();
    let before = t.state.version();
    replace(&path, "qty: 20", "qty: 3");
    let changes = t
        .state
        .apply_disk_changes(&[path.clone(), path.with_file_name(".stash-x.tmp")])
        .unwrap();
    assert!(changes.stash_changed && !changes.list_changed && !changes.scenes_changed);
    assert!(t.state.changes_since(before).stash_changed);
    assert!(matches!(
        t.mira_takes(&uuid(1), ARROWS, 4),
        Err(StashError::Taken(_))
    ));
    std::fs::copy(&path, path.with_file_name("party (conflicted copy).md")).unwrap();
    assert_eq!(
        t.state.read_stash().unwrap().copies,
        ["party (conflicted copy).md"]
    );
    // The host's window did not make the player's edit, so it hears of it.
    t.mira_takes(&uuid(2), ARROWS, 1).unwrap();
    let changes = t.state.apply_disk_changes(&[t.page_path(&t.mira)]).unwrap();
    assert_eq!(changes.element_ids, [t.mira.clone()]);
}

#[test]
fn old_requests_make_room_but_claims_that_count_do_not() {
    let t = Table::new();
    let path = t.stash_path();
    let mut doc = Doc::load(t.root.path()).unwrap();
    for n in 0..file::MAX_CLAIMS as u32 {
        let state = if n < 2 { "returned" } else { "done" };
        let claim = format!(
            "id: {}\nentry: ffffffff\nqty: 1\nbyName: Mira\nstate: {state}",
            uuid(n + 100)
        );
        doc.claims_mut()
            .push(serde_yaml_ng::from_str(&claim).unwrap());
    }
    doc.save(t.root.path()).unwrap();
    assert!(path.is_file());
    t.mira_takes(&uuid(1), ARROWS, 1).unwrap();
    t.mira_takes(&uuid(2), ARROWS, 1).unwrap();
    assert!(matches!(
        t.mira_takes(&uuid(3), ARROWS, 1),
        Err(StashError::Refused(_))
    ));
    assert_eq!(t.left(ARROWS), 18);
}

#[test]
fn public_names_do_not_give_a_private_page_away() {
    let t = Table::new();
    let item = |name: &str, extra: Value| {
        t.state
            .create_element("item", name, Some(serde_json::from_value(extra).unwrap()))
            .unwrap()
            .meta
            .id
    };
    let mut n = 0;
    let mut named = |item: &str, name: Value| {
        n += 1;
        let id = format!("4f9c{n:04x}");
        let view = t.add(&id, json!({"state":"offered","item":item,"name":name}));
        view.entries.last().unwrap().public_name.clone()
    };
    let open = item("Rope of Climbing", json!({"shared":true}));
    assert_eq!(named(&open, json!(null)), "Rope of Climbing");
    assert_eq!(named(&open, json!("Odd rope")), "Odd rope");
    for private in [
        json!({}),
        json!({"shared":true,"audience":[MIRA]}),
        json!({"shared":true,"audience":"Mira"}),
    ] {
        let id = item("Ring of Doom", private);
        assert_eq!(named(&id, json!(null)), "Unidentified item");
    }
    // The app adds no such key to an Item, but a file can have one.
    let id = item("Ring of Doom", json!({"shared":true}));
    let path = t.state.read_element(&id).unwrap().meta.path;
    let path = t.root.path().join(path);
    let text = std::fs::read_to_string(&path).unwrap();
    let marked = text.replacen("shared: true", "shared: true\nsecret: true", 1);
    assert_ne!(text, marked);
    std::fs::write(&path, marked).unwrap();
    t.state.refresh_table().unwrap();
    assert_eq!(named(&id, json!(null)), "Unidentified item");
    t.state.delete_element(&open).unwrap();
    let view = t.state.read_stash().unwrap();
    let entry = view
        .entries
        .iter()
        .find(|e| e.item.as_deref() == Some(&open));
    assert_eq!(entry.unwrap().public_name, "Unidentified item");
}
