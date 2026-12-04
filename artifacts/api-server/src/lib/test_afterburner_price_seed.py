import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import exchange_calendars
from fetch_afterburner_price_seed import calendar_rows, fetch_seed


class RecordedCloseCalendarTests(unittest.TestCase):
    def test_235_hours_do_not_change_core_session_or_next_open(self):
        calendar = exchange_calendars.get_calendar("XNYS")
        sessions = calendar_rows(calendar, "2026-12-07", "2026-12-09")

        monday = next(row for row in sessions if row["sessionDate"] == "2026-12-07")
        self.assertEqual(monday["cutoffAt"], "2026-12-07T21:00:00+00:00")
        self.assertEqual(monday["nextSessionOpenAt"], "2026-12-08T14:30:00+00:00")
        self.assertNotEqual(monday["nextSessionOpenAt"], "2026-12-08T02:00:00+00:00")

    def test_central_cutoff_dst_holidays_and_early_close(self):
        calendar = exchange_calendars.get_calendar("XNYS")
        summer = calendar_rows(calendar, "2026-07-01", "2026-07-06")
        self.assertEqual(summer[0]["cutoffAt"], "2026-07-01T20:00:00+00:00")
        self.assertNotIn("2026-07-03", [row["sessionDate"] for row in summer])
        winter = calendar_rows(calendar, "2026-11-25", "2026-11-30")
        early = next(row for row in winter if row["sessionDate"] == "2026-11-27")
        self.assertEqual(early["cutoffAt"], "2026-11-27T21:00:00+00:00")
        self.assertEqual(early["regularCloseAt"], "2026-11-27T18:00:00+00:00")
        self.assertNotIn("2026-11-26", [row["sessionDate"] for row in winter])

    def test_calendar_refresh_does_not_fetch_yahoo_prices(self):
        with patch("fetch_chart.fetch_chart_history", side_effect=AssertionError("unexpected Yahoo request")):
            rows = fetch_seed(True, datetime(2026, 12, 3, 22, tzinfo=timezone.utc))
        self.assertGreater(len(rows), 400)


if __name__ == "__main__":
    unittest.main()
