import unittest

import exchange_calendars

from afterburner_reference import audit_rows, replay


CALENDAR = exchange_calendars.get_calendar("XNYS")


def make_crossing_history():
    sessions = [
        session.date().isoformat()
        for session in CALENDAR.sessions_in_range("2026-05-01", "2026-12-01")
    ][:130]
    closes = [100.0] * 100 + [
        101.0, 101.0, 90.0, 110.0, 50.0, 50.0, 50.0,
        200.0, 50.0, 200.0, 200.0, 50.0, 200.0, 50.0, 50.0,
    ]
    candles = []
    for index, (session_date, close) in enumerate(zip(sessions, closes)):
        session = CALENDAR.date_to_session(session_date, direction="none")
        next_session = CALENDAR.next_session(session)
        opened = CALENDAR.session_open(next_session).to_pydatetime()
        candles.append({
            "sessionDate": session_date,
            "close": close,
            "nextSessionOpenAt": opened.isoformat().replace("+00:00", "Z"),
        })
    return candles


class AfterburnerReferenceTests(unittest.TestCase):
    def test_repeated_crossings_match_binary_v5_transitions_and_silent_baseline(self):
        candles = make_crossing_history()
        result = replay(candles)
        self.assertEqual(result["baseline"]["position"], "SPXL")
        self.assertEqual(
            result["baseline"]["firstQualifyingSession"],
            candles[100]["sessionDate"],
        )
        self.assertEqual(
            result["baseline"]["confirmationSession"],
            candles[101]["sessionDate"],
        )
        self.assertEqual(len(result["signals"]), 3)
        self.assertEqual(
            [(signal["type"], signal["targetPosition"]) for signal in result["signals"]],
            [("SELL", "VOO"), ("BUY", "SPXL"), ("SELL", "VOO")],
        )
        self.assertEqual(
            [signal["confirmationSession"] for signal in result["signals"]],
            [candles[105]["sessionDate"],
             candles[110]["sessionDate"],
             candles[114]["sessionDate"]],
        )
        self.assertEqual(result["finalPosition"], "VOO")
        self.assertEqual(len(audit_rows(result)), 3)
        self.assertTrue(all(
            signal["priorPosition"] != signal["targetPosition"]
            for signal in result["signals"]
        ))
        self.assertTrue(all(
            signal["firstQualifyingSession"] < signal["confirmationSession"]
            for signal in result["signals"]
        ))

    def test_wrong_next_session_open_is_rejected(self):
        candles = make_crossing_history()
        candles[105]["nextSessionOpenAt"] = "2026-12-01T00:00:00Z"
        with self.assertRaisesRegex(ValueError, "Wrong next XNYS open"):
            replay(candles)

    def test_missing_and_duplicate_sessions_are_rejected(self):
        candles = make_crossing_history()
        with self.assertRaisesRegex(ValueError, "complete consecutive XNYS"):
            replay(candles[:105] + candles[106:])

        duplicate = make_crossing_history()
        duplicate[105] = {**duplicate[104]}
        with self.assertRaisesRegex(ValueError, "Duplicate or unordered"):
            replay(duplicate)


if __name__ == "__main__":
    unittest.main()
