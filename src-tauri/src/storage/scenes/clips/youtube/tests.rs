use super::*;

fn request(link: &str) -> Request {
    Request {
        url: link.into(),
        mode: Mode::Video,
        quality: 720,
        authorised: true,
        confirmed_download_bytes: None,
    }
}

#[test]
fn only_confirmed_single_video_ids_reach_the_helper() {
    for url in [
        "https://youtu.be/abC-D_12345?si=discard",
        "https://www.youtube.com/watch?t=5&v=abC-D_12345",
        "https://m.youtube.com/shorts/abC-D_12345",
        "https://music.youtube.com/watch?v=abC-D_12345&list=ignored",
        "https://youtube.com/embed/abC-D_12345",
    ] {
        assert_eq!(request(url).video_id().unwrap(), "abC-D_12345");
    }
    for url in [
        "https://youtube.com/playlist?list=abC-D_12345",
        "https://www.youtube.com/watch?v=abC-D_12345&v=abC-D_12345",
        "https://youtube.com.example.org/watch?v=abC-D_12345",
        "http://youtu.be/abC-D_12345",
        "https://youtu.be:8000/abC-D_12345",
        "https://youtu.be/abC-D_12345/live",
        "https://www.youtube.com/watch?v=abC-D_1234%2F",
    ] {
        assert!(request(url).video_id().is_err());
    }
    let mut input = request("https://youtu.be/abC-D_12345");
    input.authorised = false;
    assert!(input.video_id().is_err());
    input.authorised = true;
    input.quality = 480;
    assert!(input.video_id().is_err());
}

#[test]
fn a_title_is_only_a_display_name() {
    let title = format!("../../bad:\\\n{}", "🌊".repeat(100));
    let name = filename(&title, "abcdefghijk", Mode::Silent);
    assert_eq!(Path::new(&name).components().count(), 1);
    assert!(!name.contains([':', '/', '\\', '\n']));
    assert!(name.len() < 160 && name.ends_with(".mp4"));
    assert_eq!(
        filename("...", "abcdefghijk", Mode::Audio),
        "YouTube - abcdefghijk.mp3"
    );
}

fn packet(bytes: &[u8]) -> Vec<u8> {
    [&(bytes.len() as u32).to_be_bytes()[..], bytes].concat()
}

#[test]
fn download_progress_distinguishes_unknown_size_from_a_measured_transfer() {
    for total in [0, 4] {
        let dir = tempfile::tempdir().unwrap();
        let header = format!(r#"{{"title":"Test","total":{total},"muxed":true}}"#);
        let bytes = [packet(header.as_bytes()), packet(b"abcd"), packet(b"")].concat();
        let progress = Mutex::new(Progress::Connecting);
        let mut input = request("https://youtu.be/abC-D_12345");
        input.confirmed_download_bytes = Some(total);
        assert!(matches!(
            receive(bytes.as_slice(), dir.path(), &input, &progress),
            Ok(Download::Complete(_))
        ));
        assert_eq!(
            progress.into_inner().unwrap(),
            Progress::Downloading { bytes: 4, total }
        );
    }
}

#[test]
fn large_and_unknown_downloads_require_the_current_size_before_writing() {
    for total in [0, WARN_BYTES, 5 * 1024 * 1024 * 1024] {
        let dir = tempfile::tempdir().unwrap();
        let header =
            packet(format!(r#"{{"title":"Film","total":{total},"muxed":true}}"#).as_bytes());
        let progress = Mutex::new(Progress::Connecting);
        let mut input = request("https://youtu.be/abC-D_12345");
        for previous in [None, Some(total + 1)] {
            input.confirmed_download_bytes = previous;
            assert!(matches!(
                receive(header.as_slice(), dir.path(), &input, &progress),
                Ok(Download::Confirm(bytes)) if bytes == total
            ));
            let unexpected = [header.clone(), packet(b"x")].concat();
            assert!(receive(unexpected.as_slice(), dir.path(), &input, &progress).is_err());
            assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        }
        // Approval allows the stream, but a missing body still fails.
        input.confirmed_download_bytes = Some(total);
        assert!(receive(header.as_slice(), dir.path(), &input, &progress).is_err());
        assert!(dir.path().join("video.bin").exists());
    }
}

#[test]
fn download_watch_uses_bytes_even_if_the_percent_is_unchanged_or_unknown() {
    let start = Instant::now();
    for total in [0, WARN_BYTES * 3] {
        let mut watch = DownloadWatch {
            last: Progress::Connecting,
            advanced: start,
        };
        let mut now = start;
        for bytes in [0, 1, 2] {
            now += DOWNLOAD_IDLE - Duration::from_secs(1);
            watch
                .check(Progress::Downloading { bytes, total }, now)
                .unwrap();
        }
        assert!(watch.check(watch.last, now + DOWNLOAD_IDLE).is_err());
    }
}

#[test]
fn conversion_reports_real_positions_between_whole_percent_ticks() {
    for ms in [180_000, 180_500] {
        let update = Progress::Converting {
            processed_ms: ms,
            duration_ms: Some(10_800_000),
        };
        assert_eq!(
            serde_json::to_value(update).unwrap(),
            serde_json::json!({
                "stage": "converting", "processedMs": ms, "durationMs": 10_800_000
            })
        );
    }
}

#[test]
fn reject_broken_packets_and_missing_streams() {
    let header = packet(br#"{"title":"Test","total":4}"#);
    let first = [header, packet(b"abcd"), packet(b"")].concat();
    for data in [
        vec![],
        first.clone(),
        [first.clone(), packet(b"")].concat(),
        [first.clone(), packet(b"efgh")].concat(),
        [first.clone(), packet(b"efgh"), packet(b"")].concat(),
        [first.clone(), packet(b"efgh"), packet(b""), vec![1]].concat(),
        [first, 65537u32.to_be_bytes().to_vec()].concat(),
        packet(br#"{"title":"Missing body","total":4}"#),
    ] {
        let dir = tempfile::tempdir().unwrap();
        assert!(
            receive(
                data.as_slice(),
                dir.path(),
                &request("https://youtu.be/abC-D_12345"),
                &Mutex::new(Progress::Connecting)
            )
            .is_err()
        );
    }
}
