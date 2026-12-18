//! Only public output crosses the raster boundary. Campaign calendar data and
//! event records are read again before every display renewal.
use super::*;
use serde::Deserialize;

#[derive(Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Date {
    year: i32,
    month: usize,
    day: u32,
}
#[derive(Deserialize)]
struct Month {
    name: String,
    days: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Era {
    name: String,
    #[serde(default)]
    abbreviation: String,
    start_year: i32,
}
#[derive(Deserialize)]
struct Calendar {
    months: Vec<Month>,
    today: Date,
    #[serde(default)]
    eras: Vec<Era>,
}

const INVALID: &str = "Set a valid current date and months in Calendar settings.";

impl Calendar {
    fn index(&self, date: &Date) -> Option<i128> {
        let m = date.month.checked_sub(1)?;
        if !(1..=self.months.get(m)?.days).contains(&date.day) {
            return None;
        }
        let days = |months: &[Month]| months.iter().map(|m| i128::from(m.days)).sum::<i128>();
        Some(
            (i128::from(date.year) - 1) * days(&self.months)
                + days(&self.months[..m])
                + i128::from(date.day)
                - 1,
        )
    }

    fn display(&self, event: Option<(&str, &Value)>) -> Result<String, String> {
        if self
            .months
            .iter()
            .any(|m| m.days == 0 || m.name.trim().is_empty())
        {
            return Err(INVALID.into());
        }
        let date = &self.today;
        let today = self.index(date).ok_or(INVALID)?;
        if let Some((name, when)) = event {
            let day = Date::deserialize(when)
                .ok()
                .and_then(|d| self.index(&d))
                .ok_or("Set a valid start date for this event in Timeline.")?;
            if !text::valid_caption(name) {
                return Err("Give the event a short, plain public name.".into());
            }
            let remaining = day - today;
            let unit = if remaining.abs() == 1 { "day" } else { "days" };
            let label = match remaining.cmp(&0) {
                std::cmp::Ordering::Equal => "Today".into(),
                std::cmp::Ordering::Greater => format!("In {remaining} {unit}"),
                std::cmp::Ordering::Less => format!("{} {unit} ago", -remaining),
            };
            return Ok(format!("{name}\n{label}"));
        }
        let mut year = date.year.to_string();
        if let Some(era) = self
            .eras
            .iter()
            .filter(|e| e.start_year <= date.year)
            .max_by_key(|e| e.start_year)
        {
            let name = if era.abbreviation.trim().is_empty() {
                &era.name
            } else {
                &era.abbreviation
            };
            if !text::valid_caption(name) {
                return Err(INVALID.into());
            }
            year = format!(
                "{} {name}",
                i64::from(date.year) - i64::from(era.start_year) + 1
            );
        }
        let month = &self.months[date.month - 1].name;
        if !text::valid_caption(month) {
            return Err(INVALID.into());
        }
        Ok(format!("{} {month} {year}", date.day))
    }
}

impl Sources {
    pub(super) fn next_day(&self, today: Option<Date>) -> Option<Date> {
        let calendar = Calendar::deserialize(self.calendar.as_ref()?).ok()?;
        let mut next = today.unwrap_or(calendar.today);
        calendar.index(&next)?;
        if next.day < calendar.months[next.month - 1].days {
            next.day += 1;
        } else {
            next.day = 1;
            if next.month == calendar.months.len() {
                next.month = 1;
                next.year = next.year.checked_add(1)?;
            } else {
                next.month += 1;
            }
        }
        calendar.index(&next)?;
        Some(next)
    }

    pub(super) fn counter(&self, item: &SceneItem) -> Result<String, String> {
        self.counter_at(item, None)
    }

    pub(super) fn counter_at(
        &self,
        item: &SceneItem,
        today: Option<Date>,
    ) -> Result<String, String> {
        match item.kind.as_str() {
            "progress" => {
                let label = item.text.as_deref().unwrap_or_default().trim();
                if !label.is_empty() && !text::valid_caption(label) {
                    return Err("Use a short, plain public label without links or paths.".into());
                }
                let label = if label.is_empty() { "Progress" } else { label };
                let (value, total) = item
                    .progress
                    .as_ref()
                    .map_or((0, 6), |p| (p.value, p.total));
                Ok(format!("{label}\n{value} / {total}"))
            }
            "dice" => {
                let Some(dice) = &item.dice else {
                    return Ok("Ready to roll".into());
                };
                let total: u32 = dice.values.iter().copied().map(u32::from).sum();
                Ok(format!("{}d{}\n{total}", dice.values.len(), dice.sides))
            }
            "date" => {
                let mut calendar = Calendar::deserialize(self.calendar.as_ref().ok_or(INVALID)?)
                    .map_err(|_| INVALID)?;
                if let Some(day) = today {
                    calendar.today = day;
                }
                let event = if let Some(id) = item.source_id.as_deref() {
                    let event = self.scene_page(id)?;
                    if event.meta.kind != "event" {
                        return Err("Select a timeline event.".into());
                    }
                    Some((
                        event.meta.name.as_str(),
                        event
                            .meta
                            .extra
                            .get("when")
                            .ok_or("Choose a dated event.")?,
                    ))
                } else {
                    None
                };
                calendar.display(event)
            }
            _ => Err("Choose a supported layer.".into()),
        }
    }
}
