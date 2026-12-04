"""Idempotently add the live camera wall columns to existing databases.

The live_view_actions table needs no script: init_db.py's create_all
creates any missing table. create_all cannot add a column to an existing
table, which is what this script is for.
"""

from app.db.migration_utils import add_column, boolean_false_literal
from app.db.session import engine


def migrate() -> None:
    for column in ("allow_live_view", "live_view_on"):
        add_column(engine, "exams", column, f"NOT NULL DEFAULT {boolean_false_literal(engine)}")


if __name__ == "__main__":
    migrate()
    print("Live view columns are present")
