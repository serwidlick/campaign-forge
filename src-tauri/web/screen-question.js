// The GM's poll, over whatever this TV shows. It has its own request loop,
// so votes never wait for a picture, renew its lease or acknowledge a paint.
export function createQuestion(window, post) {
  const { document } = window;
  const panel = document.getElementById("question");
  const requestLimit = 7000;
  let token = null;
  let request, timer, shown, rows;

  function clear() {
    if (!shown) return;
    shown = rows = undefined;
    panel.hidden = true;
    panel.replaceChildren();
  }

  function stop() {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    clear();
  }

  function part(tag, name, text = "") {
    const node = document.createElement(tag);
    node.className = name;
    node.textContent = text;
    return node;
  }

  // Keep the rows of a poll already on screen, so its bars slide to a new
  // count and a screen reader hears the question only once.
  function draw(poll) {
    if (shown !== poll.id) {
      shown = poll.id;
      const heading = part("h2", "ask", poll.question);
      heading.dir = "auto";
      const list = part("ol", "answers");
      rows = poll.options.map((option, index) => {
        const row = part("li", "answer");
        const bar = part("span", "bar");
        const label = part("span", "label", option.text);
        label.dir = "auto";
        const votes = part("span", "votes");
        row.append(
          bar,
          part("span", "letter", String.fromCharCode(65 + index)),
          label,
          votes,
        );
        list.append(row);
        return { row, bar, votes };
      });
      const card = part("div", "card");
      card.append(heading, list, part("p", "turnout"));
      panel.replaceChildren(card);
      panel.hidden = false;
    }
    const most = Math.max(...poll.options.map((option) => option.votes));
    poll.options.forEach(({ votes }, index) => {
      const { row, bar, votes: count } = rows[index];
      bar.style.width = (poll.voted ? (100 * votes) / poll.voted : 0) + "%";
      count.textContent = String(votes);
      // Until voting closes there is a count, but no winner.
      row.classList.toggle("won", !poll.open && votes > 0 && votes === most);
    });
    panel.querySelector(".turnout").textContent = poll.open
      ? poll.voted + " of " + poll.voters + " voted"
      : "Voting closed";
  }

  async function ask(seq) {
    const attempt = (request = new window.AbortController());
    timer = window.setTimeout(() => {
      attempt.abort();
      retry(attempt);
    }, requestLimit);
    try {
      const response = await post("question", { seq }, attempt.signal, token);
      if (request !== attempt) return;
      if (response.status >= 400 && response.status < 500) {
        // An older host has no polls, and an ended session has none for
        // this TV. The main loop deals with the session.
        window.clearTimeout(timer);
        clear();
        return;
      }
      const data = response.ok ? await response.json() : undefined;
      if (request !== attempt) return;
      if (!Number.isSafeInteger(data?.seq)) return retry(attempt);
      window.clearTimeout(timer);
      if (data.poll) draw(data.poll);
      else clear();
      ask(data.seq);
    } catch {
      retry(attempt);
    }
  }

  // A count nobody can refresh is wrong, so take it down while waiting.
  function retry(attempt) {
    if (request !== attempt) return;
    window.clearTimeout(timer);
    clear();
    timer = window.setTimeout(ask, 2000);
  }

  return {
    /** The credential of a TV that may show a poll now, or null. */
    sync(next) {
      if (next === token) return;
      stop();
      token = next;
      if (token) ask();
    },
  };
}
