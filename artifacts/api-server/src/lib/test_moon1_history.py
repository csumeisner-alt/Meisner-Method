import unittest

from fetch_moon1_history import apply_split_adjustment


class Moon1HistoryProviderTests(unittest.TestCase):
    def test_split_adjusts_pre_split_ohlc_but_keeps_post_split_prices(self):
        rows = {
            "2024-01-02": {"timestamp": 1, "open": 100.0, "high": 110.0, "low": 90.0, "close": 100.0},
            "2024-01-03": {"timestamp": 2, "open": 50.0, "high": 55.0, "low": 45.0, "close": 50.0},
        }
        adjusted = apply_split_adjustment(rows, {"2024-01-03": 2.0})

        self.assertEqual(adjusted["2024-01-02"]["close"], 50.0)
        self.assertEqual(adjusted["2024-01-02"]["high"], 55.0)
        self.assertEqual(adjusted["2024-01-03"]["close"], 50.0)

    def test_split_adjustments_compound_for_older_bars(self):
        rows = {
            "2020-01-01": {"timestamp": 1, "open": 400.0, "high": 440.0, "low": 360.0, "close": 400.0},
            "2022-01-01": {"timestamp": 2, "open": 100.0, "high": 110.0, "low": 90.0, "close": 100.0},
            "2024-01-01": {"timestamp": 3, "open": 50.0, "high": 55.0, "low": 45.0, "close": 50.0},
        }
        adjusted = apply_split_adjustment(rows, {
            "2022-01-01": 2.0,
            "2024-01-01": 2.0,
        })

        self.assertEqual(adjusted["2020-01-01"]["close"], 100.0)
        self.assertEqual(adjusted["2022-01-01"]["close"], 50.0)
        self.assertEqual(adjusted["2024-01-01"]["close"], 50.0)


if __name__ == "__main__":
    unittest.main()
