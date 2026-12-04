"""Calculate reproducible exam-monitoring evaluation metrics from CSV files.

This tool deliberately separates ground truth, system predictions, and session
duration. It never reads student names, credentials, evidence images, or the
application database. Results are event-level unless explicitly described as
window-level accuracy.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable


@dataclass(frozen=True)
class Session:
    session_id: str
    duration_ms: int


@dataclass(frozen=True)
class GroundTruthEvent:
    session_id: str
    event_id: str
    event_type: str
    start_ms: int
    end_ms: int


@dataclass(frozen=True)
class Prediction:
    session_id: str
    alert_id: str
    event_type: str
    event_start_ms: int
    event_end_ms: int
    alert_raised_ms: int
    dashboard_visible_ms: int | None
    confidence: float | None


@dataclass(frozen=True)
class Match:
    truth: GroundTruthEvent
    prediction: Prediction


def _read_csv(path: Path) -> list[dict[str, str]]:
    if not path.is_file():
        raise ValueError(f"Input file does not exist: {path}")
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            raise ValueError(f"CSV has no header: {path}")
        return [{key: (value or "").strip() for key, value in row.items()} for row in reader]


def _require_columns(path: Path, rows: list[dict[str, str]], required: set[str]) -> None:
    if not rows:
        # Header-only templates are valid inputs; inspect the header separately.
        with path.open("r", encoding="utf-8-sig", newline="") as handle:
            fieldnames = set(csv.DictReader(handle).fieldnames or [])
    else:
        fieldnames = set(rows[0])
    missing = sorted(required - fieldnames)
    if missing:
        raise ValueError(f"{path.name} is missing required columns: {', '.join(missing)}")


def _integer(value: str, label: str, *, minimum: int = 0) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be an integer") from exc
    if parsed < minimum:
        raise ValueError(f"{label} must be >= {minimum}")
    return parsed


def _optional_integer(value: str, label: str) -> int | None:
    return None if value == "" else _integer(value, label)


def _optional_float(value: str, label: str) -> float | None:
    if value == "":
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be a number") from exc
    if not 0 <= parsed <= 1:
        raise ValueError(f"{label} must be between 0 and 1")
    return parsed


def load_sessions(path: Path) -> dict[str, Session]:
    rows = _read_csv(path)
    _require_columns(path, rows, {"session_id", "duration_seconds"})
    sessions: dict[str, Session] = {}
    for line, row in enumerate(rows, start=2):
        session_id = row["session_id"]
        if not session_id:
            raise ValueError(f"{path.name}:{line} session_id is required")
        if session_id in sessions:
            raise ValueError(f"{path.name}:{line} duplicate session_id {session_id!r}")
        try:
            seconds = float(row["duration_seconds"])
        except ValueError as exc:
            raise ValueError(f"{path.name}:{line} duration_seconds must be numeric") from exc
        if seconds <= 0:
            raise ValueError(f"{path.name}:{line} duration_seconds must be > 0")
        sessions[session_id] = Session(session_id, round(seconds * 1000))
    if not sessions:
        raise ValueError("At least one session is required")
    return sessions


def load_ground_truth(path: Path, sessions: dict[str, Session]) -> list[GroundTruthEvent]:
    rows = _read_csv(path)
    required = {"session_id", "event_id", "event_type", "start_ms", "end_ms"}
    _require_columns(path, rows, required)
    events: list[GroundTruthEvent] = []
    seen: set[tuple[str, str]] = set()
    for line, row in enumerate(rows, start=2):
        sid = row["session_id"]
        if sid not in sessions:
            raise ValueError(f"{path.name}:{line} unknown session_id {sid!r}")
        event_id = row["event_id"]
        event_type = row["event_type"].upper()
        if not event_id or not event_type:
            raise ValueError(f"{path.name}:{line} event_id and event_type are required")
        key = (sid, event_id)
        if key in seen:
            raise ValueError(f"{path.name}:{line} duplicate event_id {event_id!r} in session {sid!r}")
        seen.add(key)
        start_ms = _integer(row["start_ms"], f"{path.name}:{line} start_ms")
        end_ms = _integer(row["end_ms"], f"{path.name}:{line} end_ms")
        if end_ms < start_ms:
            raise ValueError(f"{path.name}:{line} end_ms must be >= start_ms")
        if end_ms > sessions[sid].duration_ms:
            raise ValueError(f"{path.name}:{line} event exceeds session duration")
        events.append(GroundTruthEvent(sid, event_id, event_type, start_ms, end_ms))
    return events


def load_predictions(path: Path, sessions: dict[str, Session]) -> list[Prediction]:
    rows = _read_csv(path)
    required = {
        "session_id",
        "alert_id",
        "event_type",
        "event_start_ms",
        "event_end_ms",
        "alert_raised_ms",
        "dashboard_visible_ms",
        "confidence",
    }
    _require_columns(path, rows, required)
    predictions: list[Prediction] = []
    seen: set[tuple[str, str]] = set()
    for line, row in enumerate(rows, start=2):
        sid = row["session_id"]
        if sid not in sessions:
            raise ValueError(f"{path.name}:{line} unknown session_id {sid!r}")
        alert_id = row["alert_id"]
        event_type = row["event_type"].upper()
        if not alert_id or not event_type:
            raise ValueError(f"{path.name}:{line} alert_id and event_type are required")
        key = (sid, alert_id)
        if key in seen:
            raise ValueError(f"{path.name}:{line} duplicate alert_id {alert_id!r} in session {sid!r}")
        seen.add(key)
        start_ms = _integer(row["event_start_ms"], f"{path.name}:{line} event_start_ms")
        end_ms = _integer(row["event_end_ms"], f"{path.name}:{line} event_end_ms")
        raised_ms = _integer(row["alert_raised_ms"], f"{path.name}:{line} alert_raised_ms")
        visible_ms = _optional_integer(
            row["dashboard_visible_ms"], f"{path.name}:{line} dashboard_visible_ms"
        )
        confidence = _optional_float(row["confidence"], f"{path.name}:{line} confidence")
        if end_ms < start_ms:
            raise ValueError(f"{path.name}:{line} event_end_ms must be >= event_start_ms")
        if raised_ms < start_ms:
            raise ValueError(f"{path.name}:{line} alert_raised_ms must be >= event_start_ms")
        if visible_ms is not None and visible_ms < raised_ms:
            raise ValueError(f"{path.name}:{line} dashboard_visible_ms must be >= alert_raised_ms")
        if start_ms > sessions[sid].duration_ms:
            raise ValueError(f"{path.name}:{line} prediction starts after the session ends")
        predictions.append(
            Prediction(sid, alert_id, event_type, start_ms, end_ms, raised_ms, visible_ms, confidence)
        )
    return predictions


def intervals_overlap(start_a: int, end_a: int, start_b: int, end_b: int) -> bool:
    return max(start_a, start_b) <= min(end_a, end_b)


def events_match(truth: GroundTruthEvent, prediction: Prediction, tolerance_ms: int) -> bool:
    if truth.session_id != prediction.session_id or truth.event_type != prediction.event_type:
        return False
    return intervals_overlap(truth.start_ms, truth.end_ms, prediction.event_start_ms, prediction.event_end_ms) or (
        abs(truth.start_ms - prediction.event_start_ms) <= tolerance_ms
    )


def match_events(
    truths: Iterable[GroundTruthEvent],
    predictions: Iterable[Prediction],
    tolerance_ms: int,
) -> tuple[list[Match], list[GroundTruthEvent], list[Prediction]]:
    truth_list = list(truths)
    prediction_list = sorted(predictions, key=lambda item: (item.session_id, item.alert_raised_ms, item.alert_id))
    unmatched_truth_indexes = set(range(len(truth_list)))
    matches: list[Match] = []
    unmatched_predictions: list[Prediction] = []

    for prediction in prediction_list:
        candidates = [
            index
            for index in unmatched_truth_indexes
            if events_match(truth_list[index], prediction, tolerance_ms)
        ]
        if not candidates:
            unmatched_predictions.append(prediction)
            continue
        best = min(
            candidates,
            key=lambda index: (
                0
                if intervals_overlap(
                    truth_list[index].start_ms,
                    truth_list[index].end_ms,
                    prediction.event_start_ms,
                    prediction.event_end_ms,
                )
                else 1,
                abs(truth_list[index].start_ms - prediction.event_start_ms),
                truth_list[index].start_ms,
                truth_list[index].event_id,
            ),
        )
        unmatched_truth_indexes.remove(best)
        matches.append(Match(truth_list[best], prediction))

    unmatched_truths = [truth_list[index] for index in sorted(unmatched_truth_indexes)]
    return matches, unmatched_truths, unmatched_predictions


def _safe_ratio(numerator: int, denominator: int) -> float | None:
    return None if denominator == 0 else numerator / denominator


def _f1(precision: float | None, recall: float | None) -> float | None:
    if precision is None or recall is None or precision + recall == 0:
        return None
    return 2 * precision * recall / (precision + recall)


def wilson_interval(successes: int, total: int, z: float = 1.959963984540054) -> list[float] | None:
    if total == 0:
        return None
    p = successes / total
    denominator = 1 + z * z / total
    center = (p + z * z / (2 * total)) / denominator
    margin = z * math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / denominator
    return [max(0.0, center - margin), min(1.0, center + margin)]


def _metric_counts(tp: int, fp: int, fn: int) -> dict[str, object]:
    precision = _safe_ratio(tp, tp + fp)
    recall = _safe_ratio(tp, tp + fn)
    return {
        "true_positives": tp,
        "false_positives": fp,
        "false_negatives": fn,
        "precision": precision,
        "precision_ci95": wilson_interval(tp, tp + fp),
        "recall": recall,
        "recall_ci95": wilson_interval(tp, tp + fn),
        "f1": _f1(precision, recall),
    }


def _window_labels(
    session: Session,
    intervals: Iterable[tuple[int, int]],
    window_ms: int,
) -> list[bool]:
    interval_list = list(intervals)
    count = math.ceil(session.duration_ms / window_ms)
    labels: list[bool] = []
    for index in range(count):
        start = index * window_ms
        end = min(session.duration_ms, (index + 1) * window_ms) - 1
        labels.append(any(intervals_overlap(start, end, a, b) for a, b in interval_list))
    return labels


def calculate_window_accuracy(
    sessions: dict[str, Session],
    truths: list[GroundTruthEvent],
    predictions: list[Prediction],
    window_ms: int,
    event_type: str | None = None,
) -> dict[str, object]:
    tp = tn = fp = fn = 0
    for sid, session in sessions.items():
        truth_intervals = [
            (event.start_ms, event.end_ms)
            for event in truths
            if event.session_id == sid and (event_type is None or event.event_type == event_type)
        ]
        predicted_intervals = [
            (event.event_start_ms, event.event_end_ms)
            for event in predictions
            if event.session_id == sid and (event_type is None or event.event_type == event_type)
        ]
        actual = _window_labels(session, truth_intervals, window_ms)
        predicted = _window_labels(session, predicted_intervals, window_ms)
        for actual_positive, predicted_positive in zip(actual, predicted, strict=True):
            if actual_positive and predicted_positive:
                tp += 1
            elif not actual_positive and not predicted_positive:
                tn += 1
            elif not actual_positive and predicted_positive:
                fp += 1
            else:
                fn += 1
    total = tp + tn + fp + fn
    recall = _safe_ratio(tp, tp + fn)
    specificity = _safe_ratio(tn, tn + fp)
    balanced_accuracy = None if recall is None or specificity is None else (recall + specificity) / 2
    return {
        "window_seconds": window_ms / 1000,
        "true_positive_windows": tp,
        "true_negative_windows": tn,
        "false_positive_windows": fp,
        "false_negative_windows": fn,
        "accuracy": _safe_ratio(tp + tn, total),
        "accuracy_ci95": wilson_interval(tp + tn, total),
        "balanced_accuracy": balanced_accuracy,
        "specificity": specificity,
        "total_windows": total,
    }


def percentile(values: list[float], quantile: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * quantile
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    weight = position - lower
    return ordered[lower] * (1 - weight) + ordered[upper] * weight


def latency_summary(matches: list[Match]) -> dict[str, object]:
    latencies = [
        match.prediction.dashboard_visible_ms - match.truth.start_ms
        for match in matches
        if match.prediction.dashboard_visible_ms is not None
    ]
    return {
        "sample_count": len(latencies),
        "missing_dashboard_timestamps": len(matches) - len(latencies),
        "median_ms": percentile(latencies, 0.50),
        "p95_ms": percentile(latencies, 0.95),
        "p99_ms": percentile(latencies, 0.99),
        "maximum_ms": max(latencies) if latencies else None,
    }


def calculate_results(
    sessions: dict[str, Session],
    truths: list[GroundTruthEvent],
    predictions: list[Prediction],
    tolerance_ms: int,
    window_ms: int,
) -> dict[str, object]:
    matches, unmatched_truths, unmatched_predictions = match_events(truths, predictions, tolerance_ms)
    total_hours = sum(session.duration_ms for session in sessions.values()) / 3_600_000
    event_types = sorted({event.event_type for event in truths} | {event.event_type for event in predictions})

    per_type: dict[str, object] = {}
    for event_type in event_types:
        class_matches, class_missed, class_false = match_events(
            [event for event in truths if event.event_type == event_type],
            [event for event in predictions if event.event_type == event_type],
            tolerance_ms,
        )
        per_type[event_type] = {
            "event_metrics": _metric_counts(len(class_matches), len(class_false), len(class_missed)),
            "window_metrics": calculate_window_accuracy(
                sessions, truths, predictions, window_ms, event_type=event_type
            ),
            "latency": latency_summary(class_matches),
        }

    event_metrics = _metric_counts(len(matches), len(unmatched_predictions), len(unmatched_truths))
    event_metrics["macro_f1"] = (
        sum(
            item["event_metrics"]["f1"]
            for item in per_type.values()
            if item["event_metrics"]["f1"] is not None
        )
        / sum(1 for item in per_type.values() if item["event_metrics"]["f1"] is not None)
        if any(item["event_metrics"]["f1"] is not None for item in per_type.values())
        else None
    )

    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "evaluation_configuration": {
            "event_match_tolerance_ms": tolerance_ms,
            "accuracy_window_seconds": window_ms / 1000,
            "matching": "one-to-one, same session and event type, interval overlap or onset tolerance",
        },
        "dataset": {
            "session_count": len(sessions),
            "ground_truth_event_count": len(truths),
            "prediction_count": len(predictions),
            "monitored_exam_hours": total_hours,
        },
        "event_metrics": event_metrics,
        "window_metrics": calculate_window_accuracy(sessions, truths, predictions, window_ms),
        "operational_metrics": {
            "false_alerts_per_exam_hour": (
                len(unmatched_predictions) / total_hours if total_hours > 0 else None
            ),
            "latency": latency_summary(matches),
        },
        "per_event_type": per_type,
        "unmatched_ground_truth": [asdict(item) for item in unmatched_truths],
        "unmatched_predictions": [asdict(item) for item in unmatched_predictions],
    }


def _percent(value: float | None) -> str:
    return "Not available" if value is None else f"{value * 100:.2f}%"


def _number(value: float | None, suffix: str = "") -> str:
    return "Not available" if value is None else f"{value:.2f}{suffix}"


def build_markdown_report(results: dict[str, object]) -> str:
    dataset = results["dataset"]
    events = results["event_metrics"]
    windows = results["window_metrics"]
    operations = results["operational_metrics"]
    latency = operations["latency"]
    lines = [
        "# Exam Monitoring Evaluation Results",
        "",
        "## Evaluation scope",
        "",
        f"- Sessions: {dataset['session_count']}",
        f"- Monitored exam-hours: {dataset['monitored_exam_hours']:.3f}",
        f"- Verified events: {dataset['ground_truth_event_count']}",
        f"- System alerts: {dataset['prediction_count']}",
        f"- Event matching tolerance: {results['evaluation_configuration']['event_match_tolerance_ms']} ms",
        f"- Accuracy window: {results['evaluation_configuration']['accuracy_window_seconds']} seconds",
        "",
        "## Overall measured metrics",
        "",
        "| Metric | Result |",
        "|---|---:|",
        f"| Window accuracy | {_percent(windows['accuracy'])} |",
        f"| Balanced accuracy | {_percent(windows['balanced_accuracy'])} |",
        f"| Event precision | {_percent(events['precision'])} |",
        f"| Event recall | {_percent(events['recall'])} |",
        f"| Event F1 | {_percent(events['f1'])} |",
        f"| Macro F1 | {_percent(events['macro_f1'])} |",
        f"| False alerts per exam-hour | {_number(operations['false_alerts_per_exam_hour'])} |",
        f"| Median end-to-end latency | {_number(latency['median_ms'], ' ms')} |",
        f"| p95 end-to-end latency | {_number(latency['p95_ms'], ' ms')} |",
        f"| p99 end-to-end latency | {_number(latency['p99_ms'], ' ms')} |",
        "",
        "## Event counts",
        "",
        f"- True positives: {events['true_positives']}",
        f"- False positives: {events['false_positives']}",
        f"- False negatives: {events['false_negatives']}",
        "",
        "## Results by event type",
        "",
        "| Event type | TP | FP | FN | Precision | Recall | F1 | False alerts/hour |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    total_hours = dataset["monitored_exam_hours"]
    for event_type, item in results["per_event_type"].items():
        metric = item["event_metrics"]
        false_rate = metric["false_positives"] / total_hours if total_hours else None
        lines.append(
            f"| {event_type} | {metric['true_positives']} | {metric['false_positives']} | "
            f"{metric['false_negatives']} | {_percent(metric['precision'])} | "
            f"{_percent(metric['recall'])} | {_percent(metric['f1'])} | {_number(false_rate)} |"
        )
    lines.extend(
        [
            "",
            "## Interpretation notes",
            "",
            "- Accuracy is calculated using fixed time windows and must be interpreted with balanced accuracy because target events are usually rare.",
            "- Precision, recall, and F1 are calculated at the event level after one-to-one matching.",
            "- A dashboard timestamp is required for each matched alert to calculate end-to-end latency.",
            "- These results describe only the supplied sessions and configuration. They should not be generalized beyond a representative held-out test set.",
            "",
        ]
    )
    return "\n".join(lines)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sessions", type=Path, required=True)
    parser.add_argument("--ground-truth", type=Path, required=True)
    parser.add_argument("--predictions", type=Path, required=True)
    parser.add_argument("--output-json", type=Path, required=True)
    parser.add_argument("--output-report", type=Path, required=True)
    parser.add_argument("--match-tolerance-ms", type=int, default=3000)
    parser.add_argument("--window-seconds", type=float, default=5.0)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.match_tolerance_ms < 0:
        raise ValueError("--match-tolerance-ms must be >= 0")
    if args.window_seconds <= 0:
        raise ValueError("--window-seconds must be > 0")

    sessions = load_sessions(args.sessions)
    truths = load_ground_truth(args.ground_truth, sessions)
    predictions = load_predictions(args.predictions, sessions)
    results = calculate_results(
        sessions,
        truths,
        predictions,
        tolerance_ms=args.match_tolerance_ms,
        window_ms=round(args.window_seconds * 1000),
    )

    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_report.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    args.output_report.write_text(build_markdown_report(results), encoding="utf-8")
    print(f"Wrote {args.output_json}")
    print(f"Wrote {args.output_report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
