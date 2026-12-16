//! Map coordinates are image pixels. Keep one continuous outline for
//! ordinary shapes. Clip paths crossing the artwork edge once in source
//! space, identically for the GM's SVG overlay and the public raster.
use super::{Point, map::Reason};

pub(super) struct Shape {
    // Visible extent for focus, also the fill ring for territories.
    pub points: Vec<Point>,
    // Only needed when a shape is clipped. Never stroke an artificial
    // closing edge, or join separate visits to the map with a new road.
    pub strokes: Option<Vec<Vec<Point>>>,
}

fn inside([x, y]: Point, [w, h]: Point) -> bool {
    (0.0..=w).contains(&x) && (0.0..=h).contains(&y)
}

impl Shape {
    pub fn prepare(points: Vec<Point>, size: Point, closed: bool) -> Result<Self, Reason> {
        // Keep extreme hand-edited values out of intersection arithmetic.
        if points
            .iter()
            .flatten()
            .any(|v| !v.is_finite() || v.abs() > 16_777_216.0)
            || points.iter().all(|p| *p == points[0])
        {
            return Err(Reason::Invalid);
        }
        if points.iter().all(|&p| inside(p, size)) {
            return Ok(Self {
                points,
                strokes: None,
            });
        }

        let mut strokes: Vec<Vec<Point>> = Vec::new();
        for (&a, &b) in points
            .iter()
            .zip(points.iter().skip(1).chain(closed.then_some(&points[0])))
        {
            let Some((start, end)) = segment(a, b, size) else {
                continue;
            };
            if let Some(last) = strokes.last_mut()
                && last.last() == Some(&start)
            {
                last.push(end);
            } else {
                strokes.push(vec![start, end]);
            }
        }
        if closed {
            let ring = polygon(points, size);
            if ring.len() < 3 {
                return Err(Reason::Outside);
            }
            Ok(Self {
                points: ring,
                strokes: Some(strokes),
            })
        } else {
            match strokes.len() {
                0 => Err(Reason::Outside),
                1 => Ok(Self {
                    points: strokes.pop().unwrap(),
                    strokes: None,
                }),
                _ => Ok(Self {
                    points: strokes.concat(),
                    strokes: Some(strokes),
                }),
            }
        }
    }
}

// Clip against each half-plane of the artwork. Intersect along the
// original edge, not by snapping each endpoint to the nearest corner.
fn intersection(a: Point, b: Point, axis: usize, boundary: f64) -> Point {
    let t = (boundary - a[axis]) / (b[axis] - a[axis]);
    let mut result = a;
    result[axis] = boundary;
    result[1 - axis] += t * (b[1 - axis] - a[1 - axis]);
    result
}

pub(super) fn segment(mut a: Point, mut b: Point, size: Point) -> Option<(Point, Point)> {
    for (axis, limit) in size.into_iter().enumerate() {
        for edge in [0., limit] {
            let outside = |p: Point| {
                if edge == 0. {
                    p[axis] < edge
                } else {
                    p[axis] > edge
                }
            };
            match (outside(a), outside(b)) {
                (true, true) => return None,
                (true, false) => a = intersection(a, b, axis, edge),
                (false, true) => b = intersection(a, b, axis, edge),
                _ => {}
            }
        }
    }
    (a != b).then_some((a, b))
}

// Sutherland-Hodgman clipping for the even-odd fill. A territory can cover
// the entire artwork even if none of its original edges cross the image.
fn polygon(mut ring: Vec<Point>, size: Point) -> Vec<Point> {
    for (axis, limit) in size.into_iter().enumerate() {
        for edge in [0., limit] {
            let inside = |p: Point| {
                if edge == 0. {
                    p[axis] >= edge
                } else {
                    p[axis] <= edge
                }
            };
            let Some(mut prev) = ring.last().copied() else {
                return ring;
            };
            let mut clipped = Vec::with_capacity(ring.len());
            for next in ring {
                if inside(prev) != inside(next) {
                    clipped.push(intersection(prev, next, axis, edge));
                }
                if inside(next) {
                    clipped.push(next);
                }
                prev = next;
            }
            ring = clipped;
        }
    }
    ring
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagonal_routes_intersect_at_the_edge_in_both_directions() {
        let size = [100., 50.];
        for (a, b) in [([-40., 10.], [140., 55.]), ([10., -20.], [100., 70.])] {
            let (start, end) = segment(a, b, size).unwrap();
            assert!(inside(start, size) && inside(end, size));
            assert_eq!(segment(b, a, size), Some((end, start)));
        }
        assert_eq!(
            segment([-40., 10.], [140., 55.], size),
            Some(([0., 20.], [100., 45.]))
        );
        assert_eq!(segment([-5., 2.], [3., -6.], size), None);
    }

    #[test]
    fn surrounding_territory_fills_the_artwork_with_no_invented_outline() {
        let size = [100., 50.];
        let points = vec![[-10., -10.], [150., -10.], [150., 80.], [-10., 80.]];
        let Ok(shape) = Shape::prepare(points, size, true) else {
            panic!("expected area")
        };
        assert_eq!(shape.points.len(), 4);
        for corner in [[0., 0.], [100., 0.], [0., 50.], size] {
            assert!(shape.points.contains(&corner));
        }
        assert_eq!(shape.strokes, Some(vec![]));
    }
}
