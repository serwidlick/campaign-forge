//! Drain FFmpeg's "-progress pipe:2" separately from the media on stdout.
//! The caller keeps polling cancellation even if the encoder stops reporting.
use super::wait_for_child;
use std::io::{BufRead, BufReader};
use std::process::{Child, ExitStatus};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

// Four hours of video can encode slower than real time on small machines.
pub(super) const ENCODE_TIMEOUT: Duration = Duration::from_secs(12 * 3600);
const STALL_TIMEOUT: Duration = Duration::from_secs(5 * 60);

fn read(input: impl BufRead, output_us: &AtomicU64) -> bool {
    let mut has_clock = false;
    // Ignore diagnostics and missing or negative timestamps. Never forward
    // arbitrary FFmpeg output to the user.
    for line in input.split(b'\n').map_while(Result::ok) {
        let Some(us) = line.strip_prefix(b"out_time_us=") else {
            continue;
        };
        // Single-frame outputs can report N/A. Require the field even then.
        has_clock = true;
        let Ok(us) = std::str::from_utf8(us).unwrap_or("").trim().parse::<u64>() else {
            continue;
        };
        output_us.fetch_max(us, Ordering::Relaxed);
    }
    has_clock
}

// A duration estimate can be missing or too short. Use the actual output
// timestamp for the stall timer and reserve the estimate for the UI.
struct Progress {
    last_us: u64,
    advanced: Instant,
}

impl Progress {
    fn new(now: Instant) -> Self {
        Self {
            last_us: 0,
            advanced: now,
        }
    }

    fn sample(&mut self, us: u64, now: Instant) -> Result<u64, String> {
        if us > self.last_us {
            self.last_us = us;
            self.advanced = now;
        } else if now.duration_since(self.advanced) >= STALL_TIMEOUT {
            return Err("No conversion progress for five minutes. Try a shorter clip.".into());
        }
        Ok(self.last_us / 1000)
    }
}

fn percent(output_ms: u64, duration_ms: Option<u64>) -> u8 {
    duration_ms
        .and_then(|ms| output_ms.saturating_mul(100).checked_div(ms))
        .unwrap_or(0)
        .min(100) as u8
}

pub(super) fn wait(
    child: &mut Child,
    duration_ms: Option<u64>,
    timeout: Duration,
    mut check: impl FnMut(u8) -> Result<(), String>,
) -> Result<ExitStatus, String> {
    wait_for_output(child, timeout, |ms| check(percent(ms, duration_ms)))
}

/// Report the actual output position in milliseconds on every cancellation
/// poll, including when the source duration is unknown.
pub(super) fn wait_for_output(
    child: &mut Child,
    timeout: Duration,
    mut check: impl FnMut(u64) -> Result<(), String>,
) -> Result<ExitStatus, String> {
    let pipe = child.stderr.take().expect("piped FFmpeg progress");
    let output_us = AtomicU64::new(0);
    let mut progress = Progress::new(Instant::now());
    let status = std::thread::scope(|scope| -> Result<ExitStatus, String> {
        let reader = scope.spawn(|| read(BufReader::new(pipe), &output_us));
        let status = wait_for_child(child, timeout, || {
            let us = output_us.load(Ordering::Relaxed);
            check(progress.sample(us, Instant::now())?)
        })?;
        let has_clock = reader
            .join()
            .map_err(|_| "Could not read FFmpeg progress.")?;
        if status.success() && !has_clock {
            return Err(
                "Update FFmpeg to a version that reports out_time_us for playback preparation."
                    .into(),
            );
        }
        Ok(status)
    })?;
    // A short conversion may exit before the reader drains the final report.
    let final_us = output_us.into_inner();
    if status.success() && final_us > progress.last_us {
        check(final_us / 1000)?;
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_uses_microseconds_and_never_rewinds_or_overflows() {
        let output = AtomicU64::new(0);
        let now = Instant::now();
        let mut progress = Progress::new(now);
        let duration = Some(10_800_000); // Three hours.
        read(
            &b"out_time_us=5400000000\r\nout_time_us=1\nout_time_us=N/A\n"[..],
            &output,
        );
        let ms = progress
            .sample(output.load(Ordering::Relaxed), now)
            .unwrap();
        assert_eq!(ms, 5_400_000);
        assert_eq!(percent(ms, duration), 50);
        read(&b"out_time_us=18446744073709551615\n"[..], &output);
        let ms = progress
            .sample(output.load(Ordering::Relaxed), now)
            .unwrap();
        assert_eq!(percent(ms, duration), 100);
    }

    #[test]
    fn progress_requires_the_microsecond_clock_even_without_a_duration() {
        let output = AtomicU64::new(0);
        assert!(!read(&b"out_time_ms=12345678\n"[..], &output));
        assert!(read(
            &b"out_time_us=12345678\r\nout_time_us=N/A\nout_time_us=-50\nout_time_us=1000\n"[..],
            &output
        ));
        let now = Instant::now();
        let ms = Progress::new(now).sample(output.into_inner(), now).unwrap();
        assert_eq!(ms, 12_345);
        assert_eq!(percent(ms, None), 0);
        assert_eq!(percent(ms, Some(0)), 0);
    }

    #[test]
    fn only_stalled_timestamps_time_out_even_if_the_display_percent_is_unchanged() {
        let start = Instant::now();
        let mut progress = Progress::new(start);
        let mut now = start;
        for us in 1_000_000..1_000_100 {
            now += STALL_TIMEOUT - Duration::from_secs(1);
            let ms = progress.sample(us, now).unwrap();
            assert_eq!(ms, 1000);
            assert_eq!(percent(ms, Some(10_800_000)), 0);
        }
        assert!(progress.sample(1_000_099, now + STALL_TIMEOUT).is_err());
        assert!(
            Progress::new(start)
                .sample(0, start + STALL_TIMEOUT)
                .is_err()
        );
    }
}
