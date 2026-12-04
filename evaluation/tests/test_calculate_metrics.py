import importlib.util
import sys
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "calculate_metrics.py"
SPEC = importlib.util.spec_from_file_location("calculate_metrics", MODULE_PATH)
metrics = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
sys.modules[SPEC.name] = metrics
SPEC.loader.exec_module(metrics)


class MetricsTests(unittest.TestCase):
    def test_perfect_event_and_window_metrics(self):
        sessions = {"S1": metrics.Session("S1", 20_000)}
        truths = [metrics.GroundTruthEvent("S1", "G1", "FACE_ABSENT", 0, 4_999)]
        predictions = [
            metrics.Prediction("S1", "A1", "FACE_ABSENT", 0, 4_999, 5_000, 5_500, 1.0)
        ]

        result = metrics.calculate_results(sessions, truths, predictions, 1_000, 5_000)

        self.assertEqual(result["event_metrics"]["true_positives"], 1)
        self.assertEqual(result["event_metrics"]["false_positives"], 0)
        self.assertEqual(result["event_metrics"]["false_negatives"], 0)
        self.assertEqual(result["event_metrics"]["precision"], 1.0)
        self.assertEqual(result["event_metrics"]["recall"], 1.0)
        self.assertEqual(result["window_metrics"]["accuracy"], 1.0)
        self.assertEqual(result["window_metrics"]["true_positive_windows"], 1)
        self.assertEqual(result["window_metrics"]["true_negative_windows"], 3)
        self.assertEqual(result["operational_metrics"]["latency"]["median_ms"], 5_500)

    def test_event_counts_and_false_alert_rate(self):
        sessions = {"S1": metrics.Session("S1", 3_600_000)}
        truths = [
            metrics.GroundTruthEvent("S1", "G1", "FACE_ABSENT", 10_000, 15_000),
            metrics.GroundTruthEvent("S1", "G2", "MOBILE_PHONE", 30_000, 35_000),
            metrics.GroundTruthEvent("S1", "G3", "MOBILE_PHONE", 50_000, 55_000),
        ]
        predictions = [
            metrics.Prediction("S1", "A1", "FACE_ABSENT", 10_100, 15_000, 15_000, 16_000, 0.9),
            metrics.Prediction("S1", "A2", "MOBILE_PHONE", 30_500, 35_000, 35_000, 36_000, 0.8),
            metrics.Prediction("S1", "A3", "MOBILE_PHONE", 70_000, 72_000, 72_000, 73_000, 0.7),
        ]

        result = metrics.calculate_results(sessions, truths, predictions, 1_000, 5_000)

        overall = result["event_metrics"]
        self.assertEqual((overall["true_positives"], overall["false_positives"], overall["false_negatives"]), (2, 1, 1))
        self.assertAlmostEqual(overall["precision"], 2 / 3)
        self.assertAlmostEqual(overall["recall"], 2 / 3)
        self.assertAlmostEqual(overall["f1"], 2 / 3)
        self.assertEqual(result["operational_metrics"]["false_alerts_per_exam_hour"], 1.0)
        self.assertEqual(result["operational_metrics"]["latency"]["median_ms"], 6_000)

    def test_match_is_one_to_one(self):
        truth = metrics.GroundTruthEvent("S1", "G1", "FACE_ABSENT", 1_000, 5_000)
        predictions = [
            metrics.Prediction("S1", "A1", "FACE_ABSENT", 1_000, 5_000, 5_000, 5_200, 1.0),
            metrics.Prediction("S1", "A2", "FACE_ABSENT", 1_100, 5_100, 5_100, 5_300, 1.0),
        ]
        matches, missed, false = metrics.match_events([truth], predictions, 500)
        self.assertEqual(len(matches), 1)
        self.assertEqual(len(missed), 0)
        self.assertEqual(len(false), 1)

    def test_overlap_is_preferred_for_close_repeated_events(self):
        truths = [
            metrics.GroundTruthEvent("S1", "G1", "MOBILE_PHONE", 52_670, 55_600),
            metrics.GroundTruthEvent("S1", "G2", "MOBILE_PHONE", 56_166, 58_170),
        ]
        predictions = [
            metrics.Prediction("S1", "A1", "MOBILE_PHONE", 54_835, 55_485, 55_485, None, 0.412),
            metrics.Prediction("S1", "A2", "MOBILE_PHONE", 56_166, 56_816, 56_816, None, 0.419),
        ]

        matches, missed, false = metrics.match_events(truths, predictions, 3_000)

        self.assertEqual([(item.truth.event_id, item.prediction.alert_id) for item in matches], [("G1", "A1"), ("G2", "A2")])
        self.assertEqual(missed, [])
        self.assertEqual(false, [])

    def test_latency_unavailable_without_dashboard_timestamp(self):
        truth = metrics.GroundTruthEvent("S1", "G1", "FACE_ABSENT", 1_000, 5_000)
        prediction = metrics.Prediction("S1", "A1", "FACE_ABSENT", 1_000, 5_000, 5_000, None, 1.0)
        summary = metrics.latency_summary([metrics.Match(truth, prediction)])
        self.assertEqual(summary["sample_count"], 0)
        self.assertEqual(summary["missing_dashboard_timestamps"], 1)
        self.assertIsNone(summary["p95_ms"])


if __name__ == "__main__":
    unittest.main()
