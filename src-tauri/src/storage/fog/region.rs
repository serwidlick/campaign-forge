//! Mask coordinates are pixels from the image's top left. A point on a
//! boundary is private. Whole annotations must fit in one revealed region.
use serde::{Deserialize, Serialize};

pub(crate) type Point = [f64; 2];
type Edge = (Point, Point);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Region {
    pub outer: Vec<Point>,
    #[serde(default)]
    pub holes: Vec<Vec<Point>>,
}

fn edges(ring: &[Point]) -> impl Iterator<Item = Edge> + '_ {
    ring.iter()
        .copied()
        .zip(ring.iter().copied().cycle().skip(1))
}

fn turn([x, y]: Point, [u, v]: Point, [a, b]: Point) -> f64 {
    (u - x) * (b - y) - (v - y) * (a - x)
}

fn contains_segment(a: Point, b: Point, p: Point) -> bool {
    (0..2).all(|i| p[i] >= a[i].min(b[i]) && p[i] <= a[i].max(b[i]))
}

fn touches((a, b): Edge, (c, d): Edge) -> bool {
    if (0..2).any(|i| a[i].max(b[i]) < c[i].min(d[i]) || c[i].max(d[i]) < a[i].min(b[i])) {
        return false;
    }
    turn(a, b, c) * turn(a, b, d) <= 0. && turn(c, d, a) * turn(c, d, b) <= 0.
}

fn inside(ring: &[Point], p: Point) -> bool {
    let mut in_ring = false;
    for (a, b) in edges(ring) {
        if turn(a, b, p).abs() < 1e-7 && contains_segment(a, b, p) {
            return false;
        }
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            in_ring = !in_ring;
        }
    }
    in_ring
}

fn simple(ring: &[Point], w: f64, h: f64) -> bool {
    if ring.len() < 3
        || ring
            .iter()
            .any(|[x, y]| !(0.0..=w).contains(x) || !(0.0..=h).contains(y))
    {
        return false;
    }
    let mut area = 0.;
    let mut sides = Vec::new();
    for (i, (a, b)) in edges(ring).enumerate() {
        let c = ring[(i + 2) % ring.len()];
        if a == b
            || (turn(a, b, c) == 0. && (contains_segment(a, b, c) || contains_segment(b, c, a)))
        {
            return false;
        }
        area += a[0] * b[1] - a[1] * b[0];
        for (j, side) in sides.iter().enumerate() {
            if i != j + 1 && !(j == 0 && i + 1 == ring.len()) && touches(*side, (a, b)) {
                return false;
            }
        }
        sides.push((a, b));
    }
    area.abs() > 1e-6
}

fn intersects(ring: &[Point], other: &[Point]) -> bool {
    edges(ring).any(|edge| edges(other).any(|segment| touches(edge, segment)))
}

impl Region {
    pub(super) fn valid(&self, w: f64, h: f64) -> bool {
        if !simple(&self.outer, w, h) {
            return false;
        }
        for (i, hole) in self.holes.iter().enumerate() {
            if !simple(hole, w, h) || !inside(&self.outer, hole[0]) || intersects(&self.outer, hole)
            {
                return false;
            }
            // Overlapping holes can invert an even-odd fill and reveal a
            // secret island. Reject them before constructing a raster path.
            if self.holes[..i].iter().any(|other| {
                inside(other, hole[0]) || inside(hole, other[0]) || intersects(other, hole)
            }) {
                return false;
            }
        }
        true
    }

    pub(crate) fn covers(&self, points: &[Point], closed: bool) -> bool {
        if points.is_empty() || points.iter().any(|p| !inside(&self.outer, *p)) {
            return false;
        }
        let segments = || {
            edges(points).take(if closed {
                points.len()
            } else {
                points.len() - 1
            })
        };
        let hits =
            |ring: &[Point]| segments().any(|line| edges(ring).any(|side| touches(line, side)));
        if hits(&self.outer) {
            return false;
        }
        !self.holes.iter().any(|hole| {
            hits(hole)
                || points.iter().any(|p| {
                    inside(hole, *p)
                        || edges(hole)
                            .any(|(a, b)| turn(a, b, *p).abs() < 1e-7 && contains_segment(a, b, *p))
                })
                || (closed && hole.first().is_some_and(|p| inside(points, *p)))
        })
    }
}
