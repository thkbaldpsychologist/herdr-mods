// Turns a terminal selection into text, and text plus a comment into a reply.
// Pure functions: the view passes in herdr's terminalRows so this file can be tested alone.

const MAX_ROWS = 2000;
const MAX_CHARS = 20000;

// Start before end, whichever way the person dragged.
export function ordered(selection) {
  const { start: a, end: b } = selection;
  return b.row < a.row || (b.row === a.row && b.col < a.col) ? [b, a] : [a, b];
}

// The selected text: soft-wrapped rows joined, trailing blanks dropped, common indentation removed.
// readRows(from, count) returns terminalRows(...)'s shape, or null without an attached view.
export function readSelection(readRows, selection) {
  const [a, b] = ordered(selection);
  const first = Math.max(a.row, b.row - MAX_ROWS + 1);
  const lines = [];
  let current = "";
  for (let from = first; from <= b.row; from += 128) {
    const got = readRows(from, Math.min(128, b.row - from + 1));
    if (!got) return null;
    got.rows.forEach((row, k) => {
      const at = from + k;
      const lo = at === a.row ? a.col : 0;
      const hi = at === b.row ? b.col : Infinity;
      let col = 0;
      for (const cell of row.cells) {
        if (col >= lo && col <= hi) current += cell.text || " ";
        col += cell.wide ? 2 : 1;
      }
      if (row.wrapped && at !== b.row) return;
      lines.push(current.replace(/\s+$/u, ""));
      current = "";
    });
  }
  if (current) lines.push(current.replace(/\s+$/u, ""));
  return tidy(lines, a.col > 0 && first === a.row);
}

// Drop blank lines at both ends and the indentation every line shares. A selection that starts
// mid-row has no indentation on its first line, so that line doesn't count.
export function tidy(lines, midRowStart = false) {
  while (lines.length && !lines[0].trim()) { lines.shift(); midRowStart = false; }
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const counted = lines.filter((line, i) => line.trim() && !(midRowStart && i === 0));
  const indent = counted.length ? Math.min(...counted.map(line => line.match(/^ */)[0].length)) : 0;
  const text = lines.map((line, i) => (midRowStart && i === 0 ? line.trimStart() : line.slice(indent))).join("\n");
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n…` : text;
}

// "> quoted\n> lines\n\ncomment": the quote style every coding agent reads as a quotation.
// `from` heads it when it goes to another agent than the one that wrote the quote.
export function replyText(quote, comment, from = null) {
  const quoted = quote.split("\n").map(line => (line ? `> ${line}` : ">")).join("\n");
  const note = (comment ?? "").trim();
  return `${from ? `${from}\n` : ""}${note ? `${quoted}\n\n${note}` : quoted}`;
}

// Every typed word somewhere in the text, in any order.
export function matches(text, words) {
  const t = String(text ?? "").toLowerCase();
  return String(words ?? "").toLowerCase().split(/\s+/).filter(Boolean).every(w => t.includes(w));
}
