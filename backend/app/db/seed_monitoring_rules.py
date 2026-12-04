"""Seed default AI-monitoring temporal rules.

These values mirror frontend/src/monitoring/constants.js and the baseline
rule table documented in the README.  The seed function is idempotent:
run it as many times as you like; existing rows are updated in place and
missing rows are inserted.
"""

from sqlalchemy.orm import Session

from app.db.models import MonitoringRule


# Baseline MVP temporal rules.  Kept in one place so backend, frontend, and
# documentation all share the same numbers.  The MOBILE_PHONE rule is scoped
# to the YOLOX phone-detection pipeline and uses its own tighter thresholds.
DEFAULT_MONITORING_RULES = [
    {
        "event_type": "HEAD_LEFT",
        # 2 s turns, two of them. Must match frontend constants.js.
        "min_duration_seconds": 2.0,
        "required_occurrences": 2,
        "confidence_threshold": 0.75,
        "severity": "medium",
        "description": "Head turned left beyond threshold for a sustained period.",
    },
    {
        "event_type": "HEAD_RIGHT",
        "min_duration_seconds": 2.0,
        "required_occurrences": 2,
        "confidence_threshold": 0.75,
        "severity": "medium",
        "description": "Head turned right beyond threshold for a sustained period.",
    },
    {
        "event_type": "HEAD_UP",
        "min_duration_seconds": 2.0,
        "required_occurrences": 2,
        "confidence_threshold": 0.75,
        "severity": "medium",
        "description": "Head tilted up beyond threshold for a sustained period.",
    },
    {
        "event_type": "HEAD_DOWN",
        # Caught sooner than the other head turns: two looks of 2 s each.
        # Must match HEAD_DOWN in frontend/src/monitoring/constants.js.
        "min_duration_seconds": 2.0,
        "required_occurrences": 2,
        "confidence_threshold": 0.75,
        "severity": "medium",
        "description": "Head tilted down beyond threshold for a sustained period.",
    },
    {
        "event_type": "LOOKING_AWAY",
        "min_duration_seconds": 2.0,
        "required_occurrences": 2,
        "confidence_threshold": 0.75,
        "severity": "medium",
        "description": "Head/gaze oriented away from the screen beyond threshold.",
    },
    {
        "event_type": "FACE_ABSENT",
        "min_duration_seconds": 3.0,
        "required_occurrences": 1,
        "confidence_threshold": 0.5,
        "severity": "high",
        "description": "No face visible in frame for a sustained period.",
    },
    {
        "event_type": "MULTIPLE_FACES",
        "min_duration_seconds": 2.0,
        "required_occurrences": 1,
        "confidence_threshold": 0.5,
        "severity": "high",
        "description": "More than one face visible in frame.",
    },
    {
        "event_type": "MOBILE_PHONE",
        # Must match MOBILE_PHONE_RULE.minDurationSec in
        # frontend/src/monitoring/constants.js: the browser will not emit
        # below its own bar, and a higher value here would reject whatever
        # it does emit with a 422.
        "min_duration_seconds": 0.5,
        "required_occurrences": 1,
        # Must match MOBILE_PHONE_RULE in frontend/src/monitoring/constants.js:
        # the browser emits an event only above its own bar, and this row is
        # what the API re-validates it against. A higher value here would
        # reject every emitted event with a 422 and disable the feature
        # silently.
        "confidence_threshold": 0.4,
        "severity": "high",
        "description": "Mobile phone detected in frame by YOLOX pipeline.",
    },
    {
        "event_type": "LEFT_EXAM_SCREEN",
        # Must match FOCUS_RULE in frontend/src/monitoring/constants.js.
        # Absences shorter than this are accidental blips and never sent.
        "min_duration_seconds": 2.0,
        "required_occurrences": 1,
        # The browser's visibility/focus signal is certain rather than a
        # model score, so the browser always sends 1.0.
        "confidence_threshold": 1.0,
        # Medium, like the other behaviour-based activities (head turns,
        # looking away): leaving can be innocent, and how serious it was
        # shows in the recorded duration and the per-session count.
        "severity": "medium",
        "description": "Exam page stopped being the active screen (another tab, window, app or monitor).",
    },
    {
        "event_type": "SCREEN_SHARE_STOPPED",
        # A single, certain browser signal (the shared-screen track ended),
        # so no persistence window: one stop is one event. Must match
        # SCREEN_SHARE_STOPPED_RULE in frontend/src/monitoring/constants.js.
        "min_duration_seconds": 0.0,
        "required_occurrences": 1,
        "confidence_threshold": 1.0,
        # High: without the share, leaving the exam screen can no longer
        # be documented, so stopping it is itself significant.
        "severity": "high",
        "description": "Candidate stopped sharing their entire screen during an exam that requires it.",
    },
]


# Eye gaze (frontend/src/monitoring/gazeRuleEngine.js). The browser's
# suspicion score already requires several off-screen seconds, so these rows
# only check the basics: at least 2 s off screen, at least one look.
for _direction, _text in (("DOWN", "down"), ("LEFT", "far left"), ("RIGHT", "far right")):
    DEFAULT_MONITORING_RULES.append(
        {
            "event_type": f"GAZE_{_direction}",
            "min_duration_seconds": 2.0,
            "required_occurrences": 1,
            "confidence_threshold": 0.75,
            "severity": "medium",
            "description": f"Eyes held clearly off the screen ({_text}), sustained or repeated.",
        }
    )


def seed_monitoring_rules(db: Session) -> tuple[int, int]:
    """Upsert default monitoring rules and return (inserted, updated) counts.

    Existing rows are matched by event_type; their configuration values are
    refreshed from DEFAULT_MONITORING_RULES so seeding is repeatable after
    rule changes.  Rows removed from DEFAULT_MONITORING_RULES are left alone.
    """
    inserted = 0
    updated = 0

    existing_by_type = {
        rule.event_type: rule
        for rule in db.query(MonitoringRule).all()
    }

    for defaults in DEFAULT_MONITORING_RULES:
        event_type = defaults["event_type"]
        existing = existing_by_type.get(event_type)

        if existing is None:
            db.add(MonitoringRule(**defaults))
            inserted += 1
        else:
            existing.min_duration_seconds = defaults["min_duration_seconds"]
            existing.required_occurrences = defaults["required_occurrences"]
            existing.confidence_threshold = defaults["confidence_threshold"]
            existing.severity = defaults["severity"]
            existing.description = defaults["description"]
            # is_active is intentionally left alone so a disabled rule isn't
            # silently re-enabled every time init_db runs.
            updated += 1

    db.commit()
    return inserted, updated
