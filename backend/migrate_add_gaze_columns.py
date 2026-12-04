"""Idempotently add the eye-gaze monitoring column to existing databases.

create_all cannot add a column to an existing table, which is what this
script is for. The GAZE_* monitoring rules are inserted by init_db.py.
"""

from app.db.migration_utils import add_column, boolean_false_literal
from app.db.session import engine


def migrate() -> None:
    add_column(
        engine,
        "exams",
        "monitor_eye_gaze",
        f"NOT NULL DEFAULT {boolean_false_literal(engine)}",
    )


if __name__ == "__main__":
    migrate()
    print("Eye-gaze column is present")
