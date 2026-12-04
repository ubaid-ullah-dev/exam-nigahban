# Exam Monitoring Evaluation Toolkit

This folder contains the controlled, offline measurement workflow for Exam Nigahban. It calculates real metrics only from independently labeled test sessions. It does not treat unit tests, demonstration alerts, administrator decisions, or isolated evidence images as ground truth.

## Safety and privacy rules

- Use staged recordings from consenting participants.
- Use anonymous session identifiers rather than names, student IDs, email addresses, or account credentials.
- Keep raw videos outside Git. The project `.gitignore` excludes the recommended local dataset directory.
- Do not use the training or threshold-tuning sessions as the final test set.
- Freeze model versions, confidence thresholds, temporal rules, browser version, and hardware profile before the final run.
- Keep a human reviewer as the final decision-maker. These metrics evaluate alert performance; they do not determine misconduct.

## Required files

Copy the header-only files from `evaluation/templates` into a private dataset folder such as `evaluation/local-data/pilot-01`.

### sessions.csv

One row per complete monitored session:

```text
session_id,duration_seconds
S001,1800
```

### ground_truth.csv

Human-verified event intervals. Times are milliseconds from the start of the recording:

```text
session_id,event_id,event_type,start_ms,end_ms
S001,G001,FACE_ABSENT,120000,125500
```

### predictions.csv

System alerts exported from the same sessions:

```text
session_id,alert_id,event_type,event_start_ms,event_end_ms,alert_raised_ms,dashboard_visible_ms,confidence
S001,A001,FACE_ABSENT,120200,125400,125400,126050,1.0
```

`dashboard_visible_ms` is the first time the administrator browser renders the alert, measured from the same session clock. Leave it blank only when latency telemetry is unavailable. The evaluator will report latency as unavailable rather than inventing a value.

## Event scoring

An alert matches a verified event only when it has the same session and event type, and either the intervals overlap or the predicted start is within the configured tolerance. Matching is one-to-one. Duplicate alerts become false positives.

Precision, recall, and F1 use these event matches. False alerts per exam-hour uses unmatched alerts divided by total session duration.

Accuracy uses fixed non-overlapping time windows. A window is positive when any verified event overlaps it. This makes true negatives explicit and auditable. Always report balanced accuracy as well because normal exam time usually dominates the dataset.

## Running the evaluator

From the project root:

```powershell
& '.venv\Scripts\python.exe' 'evaluation\calculate_metrics.py' `
  --sessions 'evaluation\local-data\pilot-01\sessions.csv' `
  --ground-truth 'evaluation\local-data\pilot-01\ground_truth.csv' `
  --predictions 'evaluation\local-data\pilot-01\predictions.csv' `
  --output-json 'evaluation\results\pilot-01.json' `
  --output-report 'evaluation\results\pilot-01.md' `
  --match-tolerance-ms 3000 `
  --window-seconds 5
```

The JSON file is the machine-readable source of truth. The Markdown report is a concise review copy.

The files under `evaluation/tests/fixtures` are synthetic and exist only to verify the calculator. Their results are not system performance measurements.

## Required evaluation stages

1. **Calibration set:** Verify that recording and telemetry work. Do not publish these metrics.
2. **Validation set:** Tune thresholds and temporal rules.
3. **Held-out test set:** Freeze settings and calculate the final reported values once.
4. **Production monitoring:** Re-evaluate periodically by device, lighting condition, and event type.

## Current readiness finding

The existing application persists a server-side `detected_at` value after receiving an alert. It does not yet retain independently labeled event intervals or the administrator browser's alert-visible timestamp. Consequently:

- The toolkit can calculate accuracy, precision, recall, F1, and false alerts per exam-hour as soon as labeled recordings and exported predictions are supplied.
- True end-to-end dashboard latency requires additional test telemetry that records the event start and the first administrator-browser render time on a shared test clock.

No final accuracy claim should be made until the held-out dataset and dashboard timestamp instrumentation are available.
