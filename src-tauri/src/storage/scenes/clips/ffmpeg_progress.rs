//! Drain FFmpeg's "-progress pipe:2" separately from the media on stdout.
//! The caller keeps polling cancellation even if the encoder stops reporting.
use super::wait_for_child;
use std::io::{BufRead, BufReader};
use std::process::{Child, ExitStatus};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

// Four hours of video can encode slower than real time on small machines.
pub(super) const ENCODE_TIMEOUT: Duration = Duration::from_secs(12 * 3600);
const STALL_TIMEOUT: Duration = Duration::from_secs(3600);

fn read(input: impl BufRead, output_us: &AtomicU64) {
    // Ignore diagnostics and missing or negative timestamps. Never forward
    // arbitrary FFmpeg output to the user.
    for line in input.split(b'\n').map_while(Result::ok) {
        let Some(us) = line.strip_prefix(b"out_time_us=") else {
            continue;
        };
        let Ok(us) = std::str::from_utf8(us).unwrap_or("").trim().parse::<u64>() else {
            continue;
        };
        output_us.fetch_max(us, Ordering::Relaxed);
    }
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

    fn sample(&mut self, us: u64, duration_ms: Option<u64>, now: Instant) -> Result<u8, String> {
        if us > self.last_us {
            self.last_us = us;
            self.advanced = now;
        } else if now.duration_since(self.advanced) >= STALL_TIMEOUT {
            return Err("No conversion progress for an hour. Try a shorter clip.".into());
        }
        let percent = duration_ms
            .and_then(|ms| (self.last_us / 10).checked_div(ms))
            .unwrap_or(0);
        Ok(percent.min(100) as u8)
    }
}

pub(super) fn wait(
    child: &mut Child,
    duration_ms: Option<u64>,
    timeout: Duration,
    mut check: impl FnMut(u8) -> Result<(), String>,
) -> Result<ExitStatus, String> {
    let pipe = child.stderr.take().expect("piped FFmpeg progress");
    let output_us = AtomicU64::new(0);
    std::thread::scope(|scope| {
        scope.spawn(|| read(BufReader::new(pipe), &output_us));
        let mut progress = Progress::new(Instant::now());
        wait_for_child(child, timeout, || {
            let us = output_us.load(Ordering::Relaxed);
            check(progress.sample(us, duration_ms, Instant::now())?)
        })
    })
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
        assert_eq!(
            progress.sample(output.load(Ordering::Relaxed), duration, now),
            Ok(50)
        );
        read(&b"out_time_us=18446744073709551615\n"[..], &output);
        assert_eq!(
            progress.sample(output.load(Ordering::Relaxed), duration, now),
            Ok(100)
        );
    }

    #[test]
    fn only_stalled_timestamps_time_out_even_if_the_display_percent_is_unchanged() {
        let start = Instant::now();
        for (duration, display) in [
            (None, 0),
            (Some(0), 0),
            (Some(1000), 100),
            (Some(100_000), 1),
        ] {
            let mut progress = Progress::new(start);
            assert_eq!(progress.sample(1_000_000, duration, start), Ok(display));
            let advanced = start + STALL_TIMEOUT - Duration::from_secs(1);
            assert_eq!(progress.sample(1_000_001, duration, advanced), Ok(display));
            assert_eq!(
                progress.sample(1_000_001, duration, start + STALL_TIMEOUT),
                Ok(display)
            );
            assert!(
                progress
                    .sample(1_000_001, duration, advanced + STALL_TIMEOUT)
                    .is_err()
            );
        }
    }
}
