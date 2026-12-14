use super::*;

fn request(link: &str) -> Request {
    Request {
        url: link.into(),
        mode: Mode::Video,
        quality: 720,
        authorised: true,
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
    for (total, expected) in [(0, 3), (4, 79)] {
        let dir = tempfile::tempdir().unwrap();
        let header = format!(r#"{{"title":"Test","total":{total},"muxed":true}}"#);
        let bytes = [packet(header.as_bytes()), packet(b"abcd"), packet(b"")].concat();
        let progress = AtomicU8::new(2);
        receive(bytes.as_slice(), dir.path(), Mode::Video, &progress).unwrap();
        assert_eq!(progress.load(Ordering::Relaxed), expected);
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
        packet(br#"{"title":"Large","total":2147483649}"#),
    ] {
        let dir = tempfile::tempdir().unwrap();
        assert!(receive(data.as_slice(), dir.path(), Mode::Video, &AtomicU8::new(0)).is_err());
    }
}
