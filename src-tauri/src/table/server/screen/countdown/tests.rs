use super::*;
use crate::table::server::screen::tests::picture_fixture;

fn layers(duration: u32, hidden: bool) -> Presentation {
    let mut item = picture_fixture();
    let picture = Arc::get_mut(item.picture.as_mut().unwrap()).unwrap();
    picture.scene.items.push(
        serde_json::from_value(json!({
            "id":"clock", "kind":"countdown", "durationSeconds":duration,
            "rect":[0,0,1,1], "fit":"contain", "hidden":hidden,
            "annotations":scenes::MapAnnotations::default()
        }))
        .unwrap(),
    );
    item
}

#[test]
fn countdown_preserves_subseconds_and_resets_only_when_replaced_hidden_or_edited() {
    let mut state = State::default();
    let source = layers(20, false);
    state.present(&source, true);
    assert_eq!(state.clocks[0].until_ms, None);
    state.clocks[0].apply(Op::Start, 1000).unwrap();
    state.present(&source, false);
    assert_eq!(state.clocks[0].until_ms, Some(21000));
    state.clocks[0].apply(Op::Pause, 2345).unwrap();
    state.present(&source, false);
    assert_eq!(state.clocks[0].remaining_ms, 18655);
    state.clocks[0].apply(Op::Start, 5000).unwrap();
    assert_eq!(state.clocks[0].until_ms, Some(23655));
    state.clocks[0].apply(Op::Start, 24000).unwrap();
    assert_eq!(state.clocks[0].until_ms, Some(44000));
    state.present(&source, true);
    assert_eq!(state.clocks[0].until_ms, None);
    state.clocks[0].apply(Op::Start, 50000).unwrap();
    state.present(&layers(21, false), false);
    assert_eq!(state.clocks[0].until_ms, None);
    assert_eq!(state.clocks[0].remaining_ms, 21000);
    state.clocks[0].apply(Op::Start, 50001).unwrap();
    state.present(&layers(21, true), false);
    assert!(state.clocks.is_empty());
    state.present(&layers(21, false), false);
    assert_eq!(state.clocks[0].until_ms, None);
}
