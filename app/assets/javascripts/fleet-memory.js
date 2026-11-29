// What the dashboard has learned, kept for the document's life rather than
// one run of its page script.
//
// Under Turbo Drive dashboard.js runs again on every visit and on Back (see
// application.js), but a module it imports is evaluated once per document. So
// this object outlives a visit: coming back to the dashboard paints the last
// frame at once instead of an empty list, keeps which rows were open and what
// each session's log recorded, and reuses a poll's answer that is younger
// than its interval rather than asking ringo again for it.
export const memory = {
  /** The last frame's text and envelope. */
  raw: null,
  envelope: null,
  /** The reviewer poll's state and when it last settled. */
  reviewerPoll: null,
  reviewersAt: 0,
  /** When the stories poll last answered, and its text. */
  storiesAt: 0,
  storiesRaw: null,
  /** Each named poll's last answer: `{ body, started, at }`. */
  answers: new Map(),
  /** The session list's context (`ctx` in dashboard.js) and last rows. */
  ctx: null,
  lastRows: null,
};
