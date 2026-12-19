import assert from "node:assert/strict";
import { formatRelativeTime, formatShortDate, formatExactTimestamp } from "./utils";

function runDateUtilsTests() {
  const now = new Date("2026-12-20T12:00:00.000Z");

  // 1. Invalid / empty inputs
  assert.equal(formatRelativeTime(null, now), "—");
  assert.equal(formatRelativeTime(undefined, now), "—");
  assert.equal(formatRelativeTime("", now), "—");
  assert.equal(formatRelativeTime("not-a-date", now), "not-a-date");
  assert.equal(formatShortDate(null), "—");
  assert.equal(formatShortDate("not-a-date"), "not-a-date");
  assert.equal(formatExactTimestamp(undefined), "—");

  // 2. Recent timestamps
  assert.equal(formatRelativeTime("2026-12-20T11:59:40.000Z", now), "Just now");
  assert.equal(formatRelativeTime("2026-12-20T11:59:00.000Z", now), "1 min ago");
  assert.equal(formatRelativeTime("2026-12-20T11:45:00.000Z", now), "15 min ago");
  assert.equal(formatRelativeTime("2026-12-20T11:00:00.000Z", now), "1 hour ago");
  assert.equal(formatRelativeTime("2026-12-20T10:00:00.000Z", now), "2 hours ago");
  assert.equal(formatRelativeTime("2026-12-19T12:00:00.000Z", now), "Yesterday");
  assert.equal(formatRelativeTime("2026-12-17T12:00:00.000Z", now), "3 days ago");

  // 3. Older dates fall back to short date (e.g., "Dec 13, 2026")
  const older = new Date("2026-12-13T12:00:00.000Z");
  assert.equal(formatRelativeTime(older, now), formatShortDate(older));
  assert.match(formatShortDate(older), /^[A-Z][a-z]{2} \d{1,2}, 2026$/);

  // 4. Future dates (>45s ahead) render cleanly as short date
  const future = new Date("2027-01-15T12:00:00.000Z");
  assert.equal(formatRelativeTime(future, now), formatShortDate(future));

  // 5. Exact timestamp tooltip includes year
  assert.ok(formatExactTimestamp(older).includes("2026"));

  console.log("✅ All relative date & short date formatting tests passed!");
}

runDateUtilsTests();
