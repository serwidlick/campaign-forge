//! Board dimensions are in units of the name font. Choose the largest
//! legible grid for the frame, including narrow rails and shallow banners.
//! The GM uses the same stylesheet and the host's measured cell width.
use std::sync::LazyLock;

use serde::Deserialize;
use tiny_skia::{FillRule, Paint, Pixmap, Transform};

use super::{
    initiative::Roster,
    raster,
    text::{self, Layout, Style},
};
use crate::storage::scenes::FrameStyle;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Theme {
    max_size: f32,
    heading: f32,
    title_space: f32,
    row: f32,
    gap: f32,
    gutter: f32,
    inset: f32,
    radius: f32,
    accent: [u8; 3],
    surface: [u8; 3],
    muted: [u8; 3],
    ink: [u8; 3],
    paper: [u8; 3],
}

static THEME: LazyLock<Theme> = LazyLock::new(|| {
    serde_json::from_str(include_str!("board-style.json")).expect("bundled scene board styles")
});

pub(super) fn cell_width(roster: &Roster<'_>) -> f32 {
    let longest = roster
        .names
        .iter()
        .map(|name| text::measure(name, 1.))
        .fold(0., f32::max);
    (longest + THEME.gutter + THEME.inset).max(6.4)
}

struct Grid {
    size: f32,
    cols: usize,
    width: f32,
    height: f32,
}

fn grid(count: usize, cell: f32, w: f32, h: f32) -> Grid {
    let t = &*THEME;
    let mut best = Grid {
        size: 0.,
        cols: 1,
        width: 0.,
        height: 0.,
    };
    for cols in 1..=count {
        let width = cols as f32 * (cell + t.gap) - t.gap;
        let height = t.heading + count.div_ceil(cols) as f32 * (t.row + t.gap);
        let size = t
            .max_size
            .min(w / (width + 2. * t.gap))
            .min(h / (height + 2. * t.gap));
        if size > best.size {
            best = Grid {
                size,
                cols,
                width: width * size,
                height: height * size,
            };
        }
    }
    best
}

fn panel(tile: &mut Pixmap, rect: [f32; 4], radius: f32, [r, g, b]: [u8; 3]) {
    let [x, y, w, h] = rect;
    if let Some(path) = raster::rounded_rect(x, y, w, h, radius) {
        let mut paint = Paint::default();
        paint.set_color_rgba8(r, g, b, 255);
        tile.fill_path(
            &path,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
}

/// Where the rows of a board go in a frame.
struct Place {
    grid: Grid,
    cell: f32,
    left: f32,
    top: f32,
}

impl Place {
    fn of(roster: &Roster<'_>, style: Option<&FrameStyle>, [w, h]: [f32; 2]) -> Self {
        let t = &*THEME;
        let cell = cell_width(roster);
        let grid = grid(roster.names.len().max(1), cell, w, h);
        Self {
            cell,
            left: (w - grid.width) / 2.,
            top: match style.map(|v| v.placement.as_str()) {
                Some("top") => t.gap * grid.size,
                Some("bottom") => h - grid.height - t.gap * grid.size,
                _ => (h - grid.height) / 2.,
            },
            grid,
        }
    }

    /// The left, top, width and height of a row.
    fn cell(&self, i: usize) -> [f32; 4] {
        let t = &*THEME;
        let (s, cols) = (self.grid.size, self.grid.cols);
        [
            self.left + (i % cols) as f32 * (self.cell + t.gap) * s,
            self.top + (t.heading + t.gap + (i / cols) as f32 * (t.row + t.gap)) * s,
            self.cell * s,
            t.row * s,
        ]
    }

    /// Draw one row on an image whose corner is at `from` in the frame.
    fn row(
        &self,
        tile: &mut Pixmap,
        roster: &Roster<'_>,
        style: Option<&FrameStyle>,
        i: usize,
        active: bool,
        from: [f32; 2],
    ) {
        let t = &*THEME;
        let (s, cell) = (self.grid.size, self.cell);
        let [x, y, width, height] = self.cell(i);
        let (x, y) = (x - from[0], y - from[1]);
        let name = roster.names[i];
        panel(
            tile,
            [x, y, width, height],
            s * t.radius,
            if active { t.accent } else { t.surface },
        );
        let (mark, color) = if active {
            ("NOW".into(), t.ink)
        } else {
            (format!("{:02}", i + 1), t.muted)
        };
        let badge = 0.6 * s;
        let divider = (t.gutter - 0.3) * s;
        let mid = y + height / 2.;
        text::line(
            tile,
            &mark,
            badge,
            x + (divider - text::measure(&mark, badge)) / 2.,
            mid - badge / 2.,
            Style::Label(color),
        );
        panel(
            tile,
            [x + divider, mid - 0.37 * s, 0.025 * s, 0.74 * s],
            0.,
            color,
        );
        let extra = (cell - t.gutter - t.inset) * s - text::measure(name, s);
        let align = match style.map(|v| v.align.as_str()) {
            Some("center") => extra / 2.,
            Some("right") => extra,
            _ => 0.,
        };
        text::line(
            tile,
            name,
            s,
            x + t.gutter * s + align,
            mid - s / 2.,
            Style::Label(if active { t.ink } else { t.paper }),
        );
    }
}

/// Each row as it looks on its own turn, and where it goes in the frame. It
/// is drawn over the same row of a board without a turn.
pub(super) fn active_rows(
    roster: &Roster<'_>,
    style: Option<&FrameStyle>,
    size: [u32; 2],
) -> Vec<Option<(Pixmap, [i32; 2])>> {
    let place = Place::of(roster, style, size.map(|n| n as f32));
    (0..roster.names.len())
        .map(|i| {
            let [x, y, w, h] = place.cell(i);
            let from = [x.floor(), y.floor()];
            let mut image = Pixmap::new(
                (x + w - from[0]).ceil().max(1.) as u32 + 1,
                (y + h - from[1]).ceil().max(1.) as u32 + 1,
            )?;
            place.row(&mut image, roster, style, i, true, from);
            Some((image, from.map(|n| n as i32)))
        })
        .collect()
}

pub(super) fn draw(
    tile: &mut Pixmap,
    roster: &Roster<'_>,
    style: Option<&FrameStyle>,
) -> Result<Layout, String> {
    // An existing live board can lose every row. Keep the original
    // heading where it fits, and the rest of the scene even in tiny tiles.
    if roster.names.is_empty()
        && let Ok(layout) = text::draw(tile, "Turn order", style, false)
    {
        return Ok(layout);
    }
    let t = &*THEME;
    let (w, h) = (tile.width() as f32, tile.height() as f32);
    let place = Place::of(roster, style, [w, h]);
    let Place {
        grid:
            Grid {
                size: s,
                cols,
                width,
                ..
            },
        left,
        top,
        ..
    } = place;
    let radius = s * t.radius;
    panel(tile, [left, top, width, t.heading * s], radius, t.surface);
    let heading = "TURN ORDER";
    let title_size = 0.7 * s;
    let title_width = text::measure(heading, title_size);
    let title_y = top + t.heading * s / 2.;
    text::line(
        tile,
        heading,
        title_size,
        (w - title_width) / 2.,
        title_y - title_size / 2.,
        Style::Label(t.accent),
    );
    let rule = (width - t.title_space * s) / 2. - 2. * t.inset * s;
    if rule > 0. {
        for x in [left + t.inset * s, left + width - t.inset * s - rule] {
            panel(tile, [x, title_y, rule, 0.025 * s], 0., t.accent);
        }
    }

    for i in 0..roster.names.len() {
        place.row(tile, roster, style, i, roster.current == Some(i), [0.; 2]);
    }
    Ok(Layout {
        size: s,
        lines: vec![cols],
    })
}

pub(super) fn accent() -> [u8; 3] {
    THEME.accent
}
