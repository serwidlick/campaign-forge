# Table polls

Status: implemented. The GM asks the table a question, players answer on their own devices, and the TVs show the votes as they come in. For how to use it, see [Ask the table with a poll](../playing-at-the-table.md#ask-the-table-with-a-poll).

## Rules

- **One poll at a time, in memory.** Starting another replaces it. Like messages and games, nothing is written to the campaign folder, and stopping the table ends it.
- **Players and guests vote; a GM never does.** The vote belongs to the person, not the device, and can change while voting is open. A guest who is paired as a player takes their vote along.
- **Votes outlive connections.** A phone locks seconds after a tap. "3 of 5 voted" counts everyone who has voted, plus those at the table who have not.
- **Votes are anonymous.** The hub sends counts, and tells each person which answer is theirs. The GM's controls get no more than that.
- **Limits:** a question of 160 characters, two to six different answers of 80 characters, and ten changes of vote per person in five seconds.

## Transport

`src-tauri/src/table/server/polls.rs` holds the poll and a revision that every change bumps.

- **Players** get the whole picture as `poll: {current}` in a `TableChange`: on a socket's first frame and after each change. They vote with `{t: "pollVote", epoch, poll, option}`. There is no acknowledgement, because the next frame carries `mine`. A vote from an old identity epoch, or for a poll that has been replaced, is ignored.
- **TVs** wait on `POST /api/screen/v3/question` with the last `seq` they drew. This is separate from the scene's long poll on purpose: a vote never redraws a scene, renews its lease or counts as a paint receipt. The endpoint needs the same display credential. An older host answers 404, and the TV stops asking.
- **The GM** sends one command, `table_poll`, from the host window or from a second GM device. The reply is the host status, which includes the poll.

## On the TV

The poll lies over the scene, or in the middle of a blank TV. `src-tauri/web/screen-question.js` draws it.

**Blank wins.** Blanking a TV takes the poll off it too, and votes do not bring it back. The GM has to choose **Show on TVs** again. A TV that loses the host takes the poll down until it can ask again, so it never shows a stale count.

The GM's status counts TVs that have confirmed the poll, not those it was sent to. The **Now playing** monitor shows the scene without the poll.
