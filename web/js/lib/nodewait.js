/** What a work node is waiting on you for, read from its session. */

import { needsYou } from "./queue.js";

const PAUSED = {
  rounds: "Paused: round limit",
  cost: "Paused: cost limit",
  time: "Paused: time limit",
  guard: "Paused: checks changed",
  review: "Paused: reviewer couldn’t run",
};

/** Manual checks the goal still waits on. */
export function manualChecksLeft(goal) {
  return (goal?.checks || []).filter((c) => c.kind === "manual" && !c.done);
}

/**
 * A short label when the node's session needs you, else "". A paused goal with manual checks
 * left says how many to tick.
 * @param {object|null|undefined} session
 */
export function nodeWaitLabel(session) {
  if (!session || session.archived) return "";
  const goal = session.goal;
  if (goal?.status === "paused" && goal.paused?.reason !== "ended") {
    const left = manualChecksLeft(goal).length;
    if (goal.paused?.reason === "manual" || left) {
      return left === 1 ? "Needs your check" : `Needs your checks (${left})`;
    }
    return PAUSED[goal.paused?.reason] || "Paused: needs a look";
  }
  if (session.state === "blocked") {
    return session.blocked?.kind === "approval" ? "Needs your approval" : "Has a question";
  }
  return needsYou(session) && !session.snoozed ? "Ready for you" : "";
}
