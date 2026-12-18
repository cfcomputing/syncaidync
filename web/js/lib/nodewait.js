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
 * Where a manual check stands beyond its tick: who ticked it, or what the node's agent said
 * and whether the keeper turned it down. Null when there is nothing to say.
 * @returns {{tone: "ok"|"warn"|"info", text: string, evidence?: string}|null}
 */
export function manualCheckNote(check) {
  if (!check || check.kind !== "manual") return null;
  const evidence = typeof check.claim?.evidence === "string" ? check.claim.evidence : undefined;
  if (check.done) {
    if (check.ticked_by === "keeper") return { tone: "ok", text: "Ticked by the keeper", evidence };
    if (check.ticked_by === "person") return { tone: "ok", text: "Ticked by you" };
    return null;
  }
  if (!check.claim) return null;
  if (check.claim.rejected) {
    return { tone: "warn", text: `The keeper turned it down: ${check.claim.rejected}`, evidence };
  }
  return { tone: "info", text: "The agent confirmed it; the keeper reads it next", evidence };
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
