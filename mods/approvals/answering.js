// Answers an agent's open question with the keys its own prompt takes. Every step reads the screen
// back first: the same question must still be open, and the ticks, the cursor or the text box must be
// where the next key needs them. If anything differs it stops and says so. Checked against Claude
// Code 2.1.347, Codex 0.177.4 and Antigravity CLI 1.5.31. No Herdr calls: `io` does the work, so it
// can be tested outside. io: read() -> screen, press(...keys), paste(text) (and Enter), blocked(), sleep(ms).
import { parseQuestion, squeeze } from "./question.js";

const MOVED = "The question on its screen changed, so nothing was sent. Look again.";
const TYPED = "Something is already typed in its answer box, so nothing was sent. Open the agent to finish it there.";

// picks: option numbers. text: a free answer, or null. Returns the screen after it was accepted.
export async function answerQuestion(io, item, { picks = [], text = null }) {
  const { app } = item, { sig } = item.q;
  let screen = "", q = null;
  const look = async () => { screen = await io.read(); q = parseQuestion(screen, app); return q; };
  const same = async (why = MOVED) => { if (!io.blocked()) throw new Error("It isn't waiting any more."); if ((await look())?.sig !== sig) throw new Error(why); };
  const LOST = "Its screen changed halfway, so the answer wasn't submitted. Open the agent to finish it.";
  const moveTo = async n => {
    const from = q.options.findIndex(o => o.cursor), to = q.options.findIndex(o => o.n === n);
    if (from < 0 || to < 0) throw new Error(LOST);
    if (from !== to) { await io.press(...Array(Math.abs(to - from)).fill(to > from ? "down" : "up")); await io.sleep(300); await same(LOST); }
    if (!q.options.find(o => o.n === n)?.cursor) throw new Error("The cursor didn't land on that choice, so nothing was submitted. Open the agent to answer it.");
  };

  await same();
  if (q.other?.typed) throw new Error(TYPED);
  if (q.textMode) {
    if (app !== "claude-code") throw new Error(TYPED);
    await io.press("up");                       // the cursor is on the empty text row, where digits would be typed
    await io.sleep(300);
    await same();
    if (q.textMode) throw new Error(TYPED);
  }
  const fixed = q.options.filter(o => o.n !== q.other?.n);
  if (!picks.every(n => q.options.some(o => o.n === n))) throw new Error(MOVED);
  if (!picks.length && !text) throw new Error("Pick an answer first.");
  if (text && !q.other) throw new Error("This question takes no free answer.");

  if (q.multi) {
    const wanted = o => picks.includes(o.n);
    const flip = fixed.filter(o => o.checked !== wanted(o));
    if (q.other?.checked) flip.push(q.other);   // ticked but empty: typing ticks it again
    if (flip.some(o => o.n > 9)) throw new Error("That list is too long to answer from here. Open the agent.");
    for (const o of flip) { await io.press(String(o.n)); await io.sleep(120); }
    const ticked = () => q.options.filter(o => o.n !== q.other?.n).every(o => o.checked === wanted(o));
    await io.sleep(250);
    await same(LOST);
    if (!ticked()) throw new Error("The ticks didn't come out as chosen, so it wasn't submitted. Open the agent to finish it.");
    if (text) {
      await openText();
      await io.paste(text);
      if (app === "claude-code") {              // Enter only leaves the text row here; Submit comes after
        await io.sleep(400);
        await same(LOST);
        if (!ticked() || !q.other?.typed || !q.other.checked || squeeze(q.other.label) !== squeeze(text)) throw new Error("The typed answer didn't come out right, so it wasn't submitted. Open the agent to finish it.");
      }
    }
    if (app === "claude-code") {
      for (let i = 0; i < q.options.length + 1 && !q.submit?.cursor; i++) { await io.press("down"); await io.sleep(200); await same(LOST); }
      if (!q.submit?.cursor || !ticked()) throw new Error("Its Submit row wasn't reached, so it wasn't submitted. Open the agent to finish it.");
      await io.press("enter");
    } else if (!text) {
      if (q.other?.cursor) await moveTo(fixed.at(-1).n);   // Enter on the write-in row would open it
      await io.press("enter");
    }
  } else if (text) {
    await openText();
    await io.paste(text);
  } else if (picks[0] <= 9) await io.press(String(picks[0]));
  else { await moveTo(picks[0]); await io.press("enter"); }

  for (let i = 0; i < 16; i++) {
    await io.sleep(400);
    if (!io.blocked()) return (await look(), screen);
    if ((await look())?.sig !== sig) return screen;
  }
  throw new Error("The answer was sent, but the question is still there. Open the agent to check.");

  // Puts the cursor in the prompt's own text box and checks it is open and empty.
  async function openText() {
    if (app === "codex") { await moveTo(q.other.n); await io.press("tab"); }
    else if (q.other.n <= 9 && !(q.multi && app === "claude-code")) await io.press(String(q.other.n));   // there a digit only ticks the row
    else if (!q.other.cursor) await moveTo(q.other.n);
    await io.sleep(350);
    await same(LOST);
    if (!q.textMode || !q.other?.cursor || q.other.typed) throw new Error("Its answer box didn't open, so nothing was typed. Open the agent to answer it.");
  }
}
