import { test } from "node:test";
import assert from "node:assert/strict";
import { journalDateChoices, newJournalPayload } from "../web/src/journalDates";
import { validatePayload } from "./types";

test("journal date choice covers midnight through 05:59 but not 06:00", () => {
  for (const [hour, minute, expected] of [[0, 0, "2026-12-31"], [5, 59, "2026-12-31"], [6, 0, null], [23, 59, null]] as const) {
    assert.deepEqual(journalDateChoices(new Date(2027, 0, 1, hour, minute)), { today: "2027-01-01", yesterday: expected });
  }
});

test("previous journal day crosses leap day and daylight saving calendar transitions", () => {
  assert.deepEqual(journalDateChoices(new Date(2028, 2, 1, 2)), { today: "2028-03-01", yesterday: "2028-02-29" });
  assert.deepEqual(journalDateChoices(new Date(2026, 2, 9, 0)), { today: "2026-03-09", yesterday: "2026-03-08" });
  assert.deepEqual(journalDateChoices(new Date(2026, 10, 2, 0)), { today: "2026-11-02", yesterday: "2026-11-01" });
});

test("selected date determines title and journal metadata, not the actual creation timestamp", () => {
  const dates = journalDateChoices(new Date(2027, 0, 1, 1));
  const now = Date.now();
  const payload = newJournalPayload(dates.yesterday!, ["2026-12-31 Double X Day", "2026-12-31 III", "2027-01-01 X"]);
  assert.equal(payload.title, "2026-12-31 IV");
  assert.equal(payload.journal_date, "2026-12-31");
  assert.ok(Math.abs(Date.parse(payload.created_at) - now) < 1000);
  assert.equal(validatePayload(payload, payload.id).journal_date, dates.yesterday);
  const today = newJournalPayload(dates.today, ["2026-12-31 IV"]);
  assert.equal(today.title, dates.today);
  assert.equal(today.journal_date, dates.today);
});
