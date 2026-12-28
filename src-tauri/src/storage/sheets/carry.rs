//! Putting one thing on a sheet, or taking it off, for the party stash.
//!
//! Only that one row or those coins change. A row without an ID, a key this
//! version does not know and every other row stay exactly as they are. A
//! sheet that can't take the change is refused whole.
use super::super::{Extra, stash};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const MAX_ROWS: usize = 2048;
const MAX_COINS: u64 = 1_000_000_000;

pub(in crate::storage) struct Row<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub qty: u64,
    pub weight: &'a str,
    pub notes: &'a str,
}

fn sheet(fields: &mut Extra) -> Result<&mut Map<String, Value>, String> {
    fields
        .get_mut("sheet")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| "This character has no sheet yet.".into())
}

pub(in crate::storage) fn put_row(fields: &mut Extra, row: &Row<'_>) -> Result<(), String> {
    let rows = sheet(fields)?
        .entry("inventory")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .filter(|rows| rows.iter().all(Value::is_object))
        .ok_or("The inventory on this sheet can't be read.")?;
    if rows.len() >= MAX_ROWS {
        return Err("The inventory on this sheet is full.".into());
    }
    rows.push(json!({
        "id": row.id,
        "name": row.name,
        "qty": row.qty,
        "weight": row.weight,
        "notes": row.notes,
    }));
    Ok(())
}

pub(in crate::storage) fn take_row(fields: &mut Extra, id: &str, qty: u64) -> Result<(), String> {
    let sheet = sheet(fields)?;
    let rows = sheet
        .get("inventory")
        .and_then(Value::as_array)
        .ok_or("The inventory on this sheet can't be read.")?;
    let mut found = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row["id"].as_str() == Some(id));
    let (index, row) = found
        .next()
        .ok_or("The item is no longer on the sheet. The GM can return it to the stash only.")?;
    if found.next().is_some() {
        return Err("Two rows on the sheet have the item's ID.".into());
    }
    let left = row["qty"]
        .as_u64()
        .and_then(|have| have.checked_sub(qty))
        .ok_or("The sheet has fewer of these than were claimed.")?;
    if left == 0
        && ["attacks", "actions"].into_iter().any(|list| {
            sheet
                .get(list)
                .and_then(Value::as_array)
                .is_some_and(|rows| rows.iter().any(|row| row["itemId"].as_str() == Some(id)))
        })
    {
        return Err("An attack or action uses this item. Remove that link first.".into());
    }
    let rows = sheet["inventory"].as_array_mut().expect("read above");
    if left == 0 {
        rows.remove(index);
    } else {
        rows[index]["qty"] = left.into();
    }
    Ok(())
}

/// The balance of each coin named, after `change`.
fn coins(
    fields: &mut Extra,
    amounts: &BTreeMap<String, u64>,
    change: impl Fn(u64, u64) -> Result<u64, String>,
) -> Result<(), String> {
    let purse = sheet(fields)?
        .entry("currency")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("The coins on this sheet can't be read.")?;
    for (unit, amount) in amounts {
        if !stash::SHEET_COINS.contains(&unit.as_str()) {
            return Err(format!(
                "A sheet has no place for {unit}. Enter it as cp, sp, ep, gp or pp first."
            ));
        }
        let have = match purse.get(unit) {
            None | Some(Value::Null) => 0,
            Some(have) => have
                .as_u64()
                .ok_or("The coins on this sheet can't be read.")?,
        };
        purse.insert(unit.clone(), change(have, *amount)?.into());
    }
    Ok(())
}

pub(in crate::storage) fn put_coins(
    fields: &mut Extra,
    amounts: &BTreeMap<String, u64>,
) -> Result<(), String> {
    coins(fields, amounts, |have, more| {
        have.checked_add(more)
            .filter(|total| *total <= MAX_COINS)
            .ok_or_else(|| "The sheet can't hold that many coins.".into())
    })
}

pub(in crate::storage) fn take_coins(
    fields: &mut Extra,
    amounts: &BTreeMap<String, u64>,
) -> Result<(), String> {
    coins(fields, amounts, |have, less| {
        have.checked_sub(less)
            .ok_or_else(|| "The sheet no longer has that many coins.".into())
    })
}
