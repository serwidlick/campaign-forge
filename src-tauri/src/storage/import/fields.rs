//! What an adventure pack may carry from a page's frontmatter, for each kind
//! of page. Export and import use the same list, so a key that is not here
//! can neither leave a campaign nor enter one. A new page kind needs an
//! entry: a test compares this with `ELEMENT_KINDS` in `types.ts`.

use std::collections::{BTreeSet, HashMap};

use serde_json::{Map, Value};

use super::markdown;
use crate::storage::Extra;

pub(in crate::storage) enum Shape {
    /// Free text. Links and pictures inside it are rewritten.
    Text,
    Number,
    Flag,
    Choice(&'static [&'static str]),
    /// The ID of another page.
    Page,
    /// A file under `assets/<group>/`.
    Asset(&'static str),
    List(&'static Shape),
    Map(&'static [Field]),
}

type Field = (&'static str, Shape);

use Shape::{Asset, Choice, Flag, List, Number, Page, Text};

pub(in crate::storage) struct Kind {
    pub id: &'static str,
    /// Why pages of this kind always stay in the campaign.
    pub private: Option<&'static str>,
    pub fields: &'static [Field],
}

const DATE: Shape = Shape::Map(&[("year", Number), ("month", Number), ("day", Number)]);
const ABILITIES: Shape = Shape::Map(&[
    ("str", Number),
    ("dex", Number),
    ("con", Number),
    ("int", Number),
    ("wis", Number),
    ("cha", Number),
]);
const ENTRIES: Shape = List(&Shape::Map(&[("id", Text), ("name", Text), ("text", Text)]));
const TEXTS: Shape = List(&Text);
const POINTS: Shape = List(&Shape::Map(&[("x", Number), ("y", Number)]));
const USES: Shape = Shape::Map(&[("max", Number), ("used", Number)]);

const STATBLOCK: Shape = Shape::Map(&[
    ("size", Text),
    ("type", Text),
    ("alignment", Text),
    ("ac", Number),
    ("acNote", Text),
    ("hp", Number),
    ("hpFormula", Text),
    ("speed", Text),
    ("abilities", ABILITIES),
    ("saves", Text),
    ("skills", Text),
    ("vulnerabilities", Text),
    ("resistances", Text),
    ("immunities", Text),
    ("conditionImmunities", Text),
    ("senses", Text),
    ("languages", Text),
    ("cr", Text),
    ("traits", ENTRIES),
    ("actions", ENTRIES),
    ("bonusActions", ENTRIES),
    ("reactions", ENTRIES),
    ("legendary", ENTRIES),
]);

/// `owner` is a player's table name, so it is not here.
const SHEET: Shape = Shape::Map(&[
    (
        "classes",
        List(&Shape::Map(&[
            ("name", Text),
            ("subclass", Text),
            ("level", Number),
        ])),
    ),
    ("class", Text),
    ("subclass", Text),
    ("level", Number),
    ("species", Text),
    ("background", Text),
    ("alignment", Text),
    ("abilities", ABILITIES),
    ("abilitiesFinal", Flag),
    ("ac", Number),
    (
        "hp",
        Shape::Map(&[("max", Number), ("current", Number), ("temp", Number)]),
    ),
    ("speed", Text),
    ("saves", TEXTS),
    ("skills", TEXTS),
    ("expertise", TEXTS),
    ("asiFrom", Text),
    ("asiChosen", ABILITIES),
    ("senses", Text),
    ("languages", Text),
    (
        "proficiencies",
        Shape::Map(&[("armor", TEXTS), ("weapons", TEXTS), ("tools", TEXTS)]),
    ),
    (
        "resources",
        List(&Shape::Map(&[
            ("id", Text),
            ("name", Text),
            ("max", Number),
            ("used", Number),
            ("recovery", Choice(&["manual", "short", "long"])),
        ])),
    ),
    (
        "actions",
        List(&Shape::Map(&[
            ("id", Text),
            ("spellId", Text),
            ("itemId", Text),
            ("name", Text),
            ("resolution", Choice(&["save", "direct", "info"])),
            ("saveAbility", Text),
            ("dc", Number),
            ("effect", Text),
            ("formula", Text),
            ("notes", Text),
        ])),
    ),
    (
        "attacks",
        List(&Shape::Map(&[
            ("id", Text),
            ("spellId", Text),
            ("itemId", Text),
            ("bonusMode", Choice(&["extra", "total"])),
            ("name", Text),
            ("bonus", Text),
            ("damage", Text),
            ("notes", Text),
            ("kind", Text),
        ])),
    ),
    (
        "features",
        List(&Shape::Map(&[
            ("id", Text),
            ("name", Text),
            ("source", Text),
            ("notes", Text),
        ])),
    ),
    (
        "spellcasting",
        Shape::Map(&[
            ("ability", Text),
            ("slotsAuto", Flag),
            (
                "slots",
                Shape::Map(&[
                    ("1", USES),
                    ("2", USES),
                    ("3", USES),
                    ("4", USES),
                    ("5", USES),
                    ("6", USES),
                    ("7", USES),
                    ("8", USES),
                    ("9", USES),
                ]),
            ),
            (
                "pact",
                Shape::Map(&[("level", Number), ("max", Number), ("used", Number)]),
            ),
            (
                "spells",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("name", Text),
                    ("level", Number),
                    ("prepared", Flag),
                    ("notes", Text),
                ])),
            ),
        ]),
    ),
    (
        "inventory",
        List(&Shape::Map(&[
            ("id", Text),
            ("name", Text),
            ("qty", Number),
            ("weight", Text),
            ("notes", Text),
        ])),
    ),
    (
        "currency",
        Shape::Map(&[
            ("cp", Number),
            ("sp", Number),
            ("ep", Number),
            ("gp", Number),
            ("pp", Number),
        ]),
    ),
    (
        "personality",
        Shape::Map(&[
            ("traits", Text),
            ("ideals", Text),
            ("bonds", Text),
            ("flaws", Text),
        ]),
    ),
    (
        "status",
        Shape::Map(&[
            ("inspiration", Flag),
            (
                "deathSaves",
                Shape::Map(&[("successes", Number), ("failures", Number)]),
            ),
            ("conditions", TEXTS),
            ("exhaustion", Number),
            ("hitDiceUsed", Number),
        ]),
    ),
]);

const fn plain(id: &'static str) -> Kind {
    Kind {
        id,
        private: None,
        fields: &[],
    }
}

const fn private(id: &'static str, why: &'static str) -> Kind {
    Kind {
        id,
        private: Some(why),
        fields: &[],
    }
}

/// A quest's `status`, `relations`, `secret` and `theory` stay in the
/// campaign and are deliberately absent.
pub(in crate::storage) const KINDS: &[Kind] = &[
    Kind {
        id: "arc",
        private: None,
        fields: &[("status", Choice(&["active", "complete"]))],
    },
    Kind {
        id: "session",
        private: None,
        fields: &[
            ("arc", Page),
            ("number", Number),
            ("date", Text),
            ("worldDate", DATE),
            ("status", Choice(&["planned", "played"])),
            (
                "beats",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("title", Text),
                    ("notes", Text),
                    ("role", Choice(&["beat", "encounter", "cliffhanger"])),
                    ("done", Flag),
                    ("encounterId", Page),
                ])),
            ),
        ],
    },
    private("journal", "Journal entries stay in the campaign."),
    Kind {
        id: "encounter",
        private: None,
        fields: &[
            ("status", Choice(&["planned", "running", "done"])),
            ("round", Number),
            ("turn", Number),
            ("battle", Shape::Map(&[("map", Page)])),
            (
                "combatants",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("element", Page),
                    ("name", Text),
                    ("screenName", Text),
                    ("hidden", Flag),
                    ("initiative", Number),
                    ("initiativeBonus", Number),
                    ("hp", Number),
                    ("hpMax", Number),
                    ("ac", Number),
                    ("conditions", TEXTS),
                    ("notes", Text),
                    ("down", Flag),
                    ("pos", List(&Number)),
                ])),
            ),
        ],
    },
    private(
        "note",
        "Notes stay in the campaign: players can write them.",
    ),
    Kind {
        id: "character",
        private: None,
        fields: &[("role", Choice(&["pc", "npc"])), ("sheet", SHEET)],
    },
    plain("faction"),
    Kind {
        id: "creature",
        private: None,
        fields: &[("statblock", STATBLOCK)],
    },
    plain("location"),
    Kind {
        id: "map",
        private: None,
        fields: &[
            ("image", Asset("maps")),
            ("width", Number),
            ("height", Number),
            (
                "fit",
                Choice(&["contain", "cover", "width", "height", "actual"]),
            ),
            (
                "scale",
                Shape::Map(&[("pixels", Number), ("distance", Number), ("unit", Text)]),
            ),
            (
                "grid",
                Shape::Map(&[
                    ("size", Number),
                    ("offsetX", Number),
                    ("offsetY", Number),
                    ("color", Text),
                ]),
            ),
            (
                "pins",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("x", Number),
                    ("y", Number),
                    ("label", Text),
                    ("element", Page),
                    ("icon", Text),
                    ("color", Text),
                ])),
            ),
            (
                "routes",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("name", Text),
                    ("color", Text),
                    ("points", POINTS),
                ])),
            ),
            (
                "territories",
                List(&Shape::Map(&[
                    ("id", Text),
                    ("name", Text),
                    ("color", Text),
                    ("element", Page),
                    ("points", POINTS),
                ])),
            ),
            (
                "drawings",
                List(&Shape::Map(&[
                    ("id", Text),
                    (
                        "kind",
                        Choice(&["wall", "stroke", "rect", "ellipse", "area"]),
                    ),
                    ("points", Text),
                    ("color", Text),
                    ("width", Number),
                    ("fill", Flag),
                    ("hidden", Flag),
                ])),
            ),
        ],
    },
    plain("item"),
    Kind {
        id: "document",
        private: None,
        fields: &[
            ("file", Asset("docs")),
            ("fileName", Text),
            ("fileBytes", Number),
        ],
    },
    plain("quest"),
    Kind {
        id: "event",
        private: None,
        fields: &[("when", DATE), ("until", DATE)],
    },
    plain("lore"),
    private("secret", "Secrets stay in the campaign."),
    private("theory", "The players' theory board stays in the campaign."),
    // Its rows are a Markdown table in the page's text, cleaned as any other.
    plain("random-table"),
];

/// Any page can have a picture.
const PORTRAIT: Shape = Asset("images");

/// Sharing settings the app itself writes. Leaving them out needs no notice.
const SHARING: [&str; 3] = ["shared", "showOnScreen", "owner"];

pub(in crate::storage) fn kind(id: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.id == id)
}

/// Finds or places a file: `(group, path)` to its new path.
pub(in crate::storage) type Files<'a> = dyn FnMut(&str, &str) -> Option<String> + 'a;

/// Rewrites one page's references, for an export or an import, and collects
/// what the GM should know about it.
pub(in crate::storage) struct Rewrite<'a> {
    /// By lowercase ID: the new ID, or `None` for a page that is left out.
    pub pages: &'a HashMap<String, Option<String>>,
    pub files: &'a mut Files<'a>,
    /// An import refuses unknown references and never fetches a picture. An
    /// export takes paths on this computer out of the text.
    pub import: bool,
    pub notes: BTreeSet<String>,
    /// References to things the pack does not hold.
    pub missing: BTreeSet<String>,
}

impl<'a> Rewrite<'a> {
    pub fn new(
        pages: &'a HashMap<String, Option<String>>,
        files: &'a mut Files<'a>,
        import: bool,
    ) -> Self {
        Self {
            pages,
            files,
            import,
            notes: BTreeSet::new(),
            missing: BTreeSet::new(),
        }
    }

    pub fn note(&mut self, text: impl Into<String>) {
        self.notes.insert(text.into());
    }

    pub fn page(&mut self, id: &str) -> Option<String> {
        match self.pages.get(&id.to_ascii_lowercase()) {
            Some(target) => target.clone(),
            None => {
                self.missing.insert(format!("page {id}"));
                None
            }
        }
    }

    pub fn text(&mut self, text: &str) -> String {
        markdown::rewrite(text, self)
    }

    fn value(&mut self, shape: &Shape, value: &Value, at: &str) -> Option<Value> {
        match (shape, value) {
            (_, Value::Null) => None,
            (Text, Value::String(text)) => Some(self.text(text).into()),
            // Files written by hand often leave numbers unquoted, or quote them.
            (Text, Value::Number(n)) => Some(n.to_string().into()),
            (Number, Value::Number(_)) | (Flag, Value::Bool(_)) => Some(value.clone()),
            (Number, Value::String(text)) => {
                let n: f64 = text.trim().parse().ok()?;
                serde_json::Number::from_f64(n).map(|n| {
                    match n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 1e15) {
                        Some(whole) => (whole as i64).into(),
                        None => Value::Number(n),
                    }
                })
            }
            (Choice(all), Value::String(text)) => {
                all.contains(&text.as_str()).then(|| value.clone())
            }
            (Page, Value::String(id)) => {
                if id.trim().is_empty() {
                    return None;
                }
                self.page(id.trim()).map(Value::String)
            }
            (Asset(group), Value::String(path)) => {
                if path.trim().is_empty() {
                    return None;
                }
                let found = (self.files)(group, path).map(Value::String);
                if found.is_none() && self.import {
                    self.missing.insert(format!("file {path}"));
                }
                found
            }
            (List(shape), Value::Array(rows)) => Some(Value::Array(
                rows.iter()
                    .filter_map(|row| self.value(shape, row, at))
                    .collect(),
            )),
            (Shape::Map(fields), Value::Object(map)) => Some(self.map(fields, map, at).into()),
            _ => {
                self.note(format!("Left out a value this app can't read: {at}."));
                None
            }
        }
    }

    fn map(&mut self, fields: &[Field], map: &Map<String, Value>, at: &str) -> Extra {
        let mut out = Extra::new();
        for (key, value) in map {
            let at = if at.is_empty() {
                key.clone()
            } else {
                format!("{at}.{key}")
            };
            match fields.iter().find(|(name, _)| name == key) {
                Some((_, shape)) => {
                    if let Some(value) = self.value(shape, value, &at) {
                        out.insert(key.clone(), value);
                    }
                }
                None if SHARING.contains(&key.as_str()) => {}
                None => self.note(format!("Left out private or unknown data: {at}.")),
            }
        }
        out
    }

    /// The frontmatter a page may take along.
    pub fn extra(&mut self, kind: &Kind, extra: &Extra) -> Extra {
        let mut extra = extra.clone();
        let portrait = extra
            .remove("portrait")
            .and_then(|value| self.value(&PORTRAIT, &value, "portrait"));
        let mut out = self.map(kind.fields, &extra, "");
        if let Some(path) = portrait {
            out.insert("portrait".into(), path);
        }
        out
    }
}

pub(in crate::storage) fn rows<'a>(
    extra: &'a mut Extra,
    key: &str,
) -> impl Iterator<Item = &'a mut Extra> {
    extra
        .get_mut(key)
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
}

/// The IDs a page's frontmatter names, with the field each came from.
pub(in crate::storage) fn references(kind: &Kind, extra: &Extra) -> Vec<(String, String)> {
    fn walk(shape: &Shape, value: &Value, at: &str, out: &mut Vec<(String, String)>) {
        match (shape, value) {
            (Page, Value::String(id)) if !id.trim().is_empty() => {
                out.push((at.to_owned(), id.trim().to_ascii_lowercase()));
            }
            (List(shape), Value::Array(rows)) => {
                rows.iter().for_each(|row| walk(shape, row, at, out));
            }
            (Shape::Map(fields), Value::Object(map)) => {
                for (key, shape) in *fields {
                    if let Some(value) = map.get(*key) {
                        walk(shape, value, &format!("{at}.{key}"), out);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for (key, shape) in kind.fields {
        if let Some(value) = extra.get(*key) {
            walk(shape, value, key, &mut out);
        }
    }
    out
}

/// Puts a prepared page back to before it was played.
pub(in crate::storage) fn reset(kind: &str, extra: &mut Extra) {
    match kind {
        "arc" => {
            extra.insert("status".into(), "active".into());
        }
        "session" => {
            extra.insert("status".into(), "planned".into());
            extra.remove("date");
            for beat in rows(extra, "beats") {
                beat.insert("done".into(), false.into());
            }
        }
        "encounter" => {
            extra.insert("status".into(), "planned".into());
            extra.insert("round".into(), 0.into());
            extra.insert("turn".into(), 0.into());
            for row in rows(extra, "combatants") {
                row.remove("initiative");
                row.remove("pos");
                row.insert("conditions".into(), Value::Array(Vec::new()));
                row.insert("down".into(), false.into());
                if let Some(max) = row.get("hpMax").cloned() {
                    row.insert("hp".into(), max);
                }
            }
        }
        "character" => {
            let Some(sheet) = extra.get_mut("sheet").and_then(Value::as_object_mut) else {
                return;
            };
            sheet.remove("status");
            for row in rows(sheet, "resources") {
                row.insert("used".into(), 0.into());
            }
            if let Some(hp) = sheet.get_mut("hp").and_then(Value::as_object_mut) {
                hp.remove("temp");
                if let Some(max) = hp.get("max").cloned() {
                    hp.insert("current".into(), max);
                }
            }
            let spells = sheet.get_mut("spellcasting").and_then(Value::as_object_mut);
            if let Some(spells) = spells {
                let slots = spells.get_mut("slots").and_then(Value::as_object_mut);
                let pools = slots.into_iter().flat_map(|slots| slots.values_mut());
                for pool in pools.filter_map(Value::as_object_mut) {
                    pool.insert("used".into(), 0.into());
                }
                if let Some(pact) = spells.get_mut("pact").and_then(Value::as_object_mut) {
                    pact.insert("used".into(), 0.into());
                }
            }
        }
        _ => {}
    }
}

/// An imported page and everything on it starts hidden from players. The
/// marks are written out, because older rules read a missing one as consent.
pub(in crate::storage) fn make_private(extra: &mut Extra) {
    extra.insert("shared".into(), false.into());
    for list in ["pins", "routes", "territories"] {
        for row in rows(extra, list) {
            row.insert("shared".into(), false.into());
        }
    }
    for row in rows(extra, "combatants") {
        row.insert("showOnScreen".into(), false.into());
    }
}

/// Whether a character belongs to a player: the same rule as
/// `characterRoleOf` in `types.ts`, or a sheet that names its player.
pub(in crate::storage) fn player_character(kind: &str, extra: &Extra) -> bool {
    let sheet = extra.get("sheet").and_then(Value::as_object);
    let role = |value: Option<&Value>| match value.and_then(Value::as_str) {
        Some("pc") => Some(true),
        Some("npc") => Some(false),
        _ => None,
    };
    let owner = sheet
        .and_then(|s| s.get("owner"))
        .and_then(Value::as_str)
        .is_some_and(|name| !name.trim().is_empty());
    kind == "character"
        && (owner
            || role(extra.get("role"))
                .or_else(|| role(sheet.and_then(|s| s.get("role"))))
                .unwrap_or(false))
}

#[test]
fn every_page_kind_in_the_app_has_an_entry() {
    let source = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/types.ts"));
    let list = source
        .split_once("export const ELEMENT_KINDS")
        .and_then(|(_, rest)| rest.split_once("];"))
        .unwrap()
        .0;
    let known: BTreeSet<&str> = list
        .split(" id: ")
        .skip(1)
        .map(|part| {
            // Some kinds are written as a constant from the same file.
            let id = part.split(',').next().unwrap();
            let quoted = id.starts_with('"').then_some(id).or_else(|| {
                let (_, rest) = source.split_once(&format!("export const {id} = "))?;
                rest.split(';').next()
            });
            quoted
                .expect("a page kind with a readable id")
                .trim_matches('"')
        })
        .collect();
    let here: BTreeSet<&str> = KINDS.iter().map(|k| k.id).collect();
    assert!(known.len() > 10);
    assert_eq!(known, here, "add new page kinds to fields.rs");
    for kind in KINDS {
        for (key, _) in kind.fields {
            assert!(
                ![
                    "relations",
                    "secret",
                    "theory",
                    "shared",
                    "audience",
                    "author",
                    "fog"
                ]
                .contains(key)
            );
        }
    }
    assert!(kind("quest").unwrap().fields.is_empty());
}

/// Whoever adds a field has to say whether players get it: name it in
/// `share.rs`, or here.
#[test]
fn every_field_is_either_sent_to_players_or_named_as_the_gms() {
    use crate::table::share::{COMBATANT_FIELDS, player_fields};
    let gms = [("session", "beats"), ("encounter", "battle")];
    let gms_rows = [
        "screenName",
        "hidden",
        "initiativeBonus",
        "hp",
        "hpMax",
        "ac",
        "notes",
    ];
    for kind in KINDS {
        for (key, shape) in kind.fields {
            assert_ne!(
                player_fields(kind.id).contains(key),
                gms.contains(&(kind.id, *key)),
                "{} {key}",
                kind.id
            );
            if let ("combatants", List(Shape::Map(row))) = (*key, shape) {
                for (key, _) in *row {
                    assert_ne!(
                        COMBATANT_FIELDS.contains(key),
                        gms_rows.contains(key),
                        "combatant {key}"
                    );
                }
            }
        }
    }
}
