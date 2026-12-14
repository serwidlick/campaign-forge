//! Timing for the one-track fragmented MP4s produced by our encoder.
//! Only the init and last verified fragment are needed for a legacy copy.
//! Browser seeks use presentation time, which can differ from decode time.
use super::{Deserialize, Serialize, prepared};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub(in super::super) struct Timing {
    pub(super) scale: u32,
    last: u64,
    pub(super) end: u64,
}

impl Timing {
    pub(in super::super) fn bounds_ms(self) -> (u64, u64) {
        // Round into the last frame instead of seeking a fraction before it.
        let ms = |ticks: u64| (ticks * 1000).div_ceil(u64::from(self.scale));
        // A final AAC packet can be shorter than a millisecond. When no
        // integer timestamp falls inside it, seek just before the end.
        let end = ms(self.end);
        (ms(self.last).min(end - 1), end)
    }

    pub(super) fn valid(self) -> bool {
        self.scale != 0
            && self.last < self.end
            && self.end <= (prepared::MAX_DURATION / 1000 + 1) * u64::from(self.scale)
    }
}

pub(super) fn child<'a>(mut bytes: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    while bytes.len() >= 8 {
        let size = word(bytes, 0)? as usize;
        if size < 8 || size > bytes.len() {
            return None;
        }
        if &bytes[4..8] == kind {
            return Some(&bytes[8..size]);
        }
        bytes = &bytes[size..];
    }
    None
}

fn word(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

pub(super) fn timescale(init: &[u8]) -> Option<u32> {
    let track = child(child(init, b"moov")?, b"trak")?;
    let header = child(child(track, b"mdia")?, b"mdhd")?;
    let pos = match header.first()? {
        0 => 12,
        1 => 20,
        _ => return None,
    };
    word(header, pos).filter(|&v| v > 0)
}

pub(super) fn start(traf: &[u8]) -> Option<u64> {
    let tfdt = child(traf, b"tfdt")?;
    match tfdt.first()? {
        0 => Some(u64::from(word(tfdt, 4)?)),
        1 => Some(u64::from_be_bytes(tfdt.get(4..12)?.try_into().ok()?)),
        _ => None,
    }
}

pub(super) fn tail(traf: &[u8], scale: u32) -> Option<Timing> {
    samples(traf, scale, |_, _, _, _| Some(()))
}

// Parse each run once. Encoded and legacy copies only need the bounds.
// Stream copies must additionally match the input packet by packet.
pub(super) fn samples(
    traf: &[u8],
    scale: u32,
    mut check: impl FnMut(u64, u64, u32, Option<u32>) -> Option<()>,
) -> Option<Timing> {
    let header = child(traf, b"tfhd")?;
    let flags = word(header, 0)?;
    // Optional base-data-offset and sample-description-index precede duration.
    let pos = 8 + 8 * (flags & 1) as usize + 4 * usize::from(flags & 2 != 0);
    let default = (flags & 8 != 0).then(|| word(header, pos)).flatten();
    let size_at = pos + 4 * usize::from(flags & 8 != 0);
    let default_size = (flags & 16 != 0).then(|| word(header, size_at)).flatten();
    let run = child(traf, b"trun")?;
    let flags = word(run, 0)?;
    let count = word(run, 4)?;
    // Keep parsing bounded even for runs with no per-sample fields.
    if count == 0 || count > 65_536 || run[0] > 1 {
        return None;
    }
    let mut cursor = 8 + 4 * (flags & 5).count_ones() as usize;
    let mut dts = start(traf)?;
    let mut last = 0;
    let mut end = 0;
    for _ in 0..count {
        let duration = if flags & 0x100 != 0 {
            let n = word(run, cursor)?;
            cursor += 4;
            n
        } else {
            default?
        };
        if duration == 0 {
            return None;
        }
        let size = if flags & 0x200 != 0 {
            let n = word(run, cursor)?;
            cursor += 4;
            Some(n)
        } else {
            default_size
        };
        if flags & 0x400 != 0 {
            cursor += 4; // per-sample flags
        }
        let mut pts = dts;
        if flags & 0x800 != 0 {
            let offset = word(run, cursor)?;
            cursor += 4;
            pts = if run[0] == 1 {
                dts.checked_add_signed(i64::from(offset as i32))?
            } else {
                dts.checked_add(u64::from(offset))?
            };
        }
        check(dts, pts, duration, size)?;
        last = last.max(pts);
        end = end.max(pts.checked_add(u64::from(duration))?);
        dts = dts.checked_add(u64::from(duration))?;
    }
    let result = Timing { scale, last, end };
    (cursor == run.len() && result.valid()).then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(name: &[u8; 4], fields: &[u32]) -> Vec<u8> {
        let mut out = ((8 + fields.len() * 4) as u32).to_be_bytes().to_vec();
        out.extend(name);
        for field in fields {
            out.extend(field.to_be_bytes());
        }
        out
    }

    #[test]
    fn last_presented_frame_can_be_decoded_out_of_order() {
        let data = [
            atom(b"tfdt", &[1 << 24, 0, 686_560_875]),
            atom(b"tfhd", &[0x020038, 1, 3003, 0, 0]),
            atom(b"trun", &[0x01000805, 3, 0, 0, 0, 3003, (-3003i32) as u32]),
        ]
        .concat();
        let timing = tail(&data, 90_000).unwrap();
        assert_eq!(timing.last, 686_566_881);
        assert_eq!(timing.bounds_ms(), (7_628_521, 7_628_555));
        assert!(tail(&data[..data.len() - 1], 90_000).is_none());
        assert!(tail(&data, 0).is_none());
    }

    #[test]
    fn submillisecond_tail_never_seeks_to_the_exclusive_end() {
        for (last, end, expected) in [(53_248, 53_249, 1110), (38_912, 38_919, 811)] {
            let timing = Timing {
                scale: 48_000,
                last,
                end,
            };
            assert_eq!(timing.bounds_ms(), (expected - 1, expected));
        }
    }

    #[test]
    fn audio_uses_absolute_ticks_and_the_final_packet_duration() {
        let data = [
            atom(b"tfdt", &[0, 44_100]),
            atom(b"tfhd", &[0, 1]),
            atom(b"trun", &[0x300, 2, 1024, 300, 512, 180]),
        ]
        .concat();
        let timing = tail(&data, 44_100).unwrap();
        assert_eq!(timing.bounds_ms(), (1024, 1035));
    }
}
