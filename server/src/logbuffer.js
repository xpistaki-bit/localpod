// Keeps the last log lines in memory so administrators can read them in the web app
// (Settings → Log) without a shell. Must be imported before anything that logs.
import { format } from 'node:util';

const MAX_LINES = 1000;
const lines = [];
let seq = 0;

function capture(level, args) {
  const text = format(...args);
  for (const line of text.split('\n')) {
    lines.push({ seq: ++seq, time: Date.now(), level, text: line });
  }
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    capture(level === 'log' ? 'info' : level, args);
    original(...args);
  };
}

/** Log lines newer than `afterSeq` (all when omitted), at most `limit`. */
export function getLogLines(afterSeq = 0, limit = 500) {
  const out = lines.filter((l) => l.seq > afterSeq);
  return out.slice(-limit);
}
