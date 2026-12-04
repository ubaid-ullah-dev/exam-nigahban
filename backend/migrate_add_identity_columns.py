"""Idempotently add the face identity check column to existing databases.

The student_face_profiles and identity_checks tables need no script:
init_db.py's create_all creates any missing table. create_all cannot add a
column to an existing table, which is what this script is for.
"""

from app.db.migration_utils import add_column, boolean_false_literal
from app.db.session import engine


def migrate() -> None:
    add_column(
        engine,
        "exams",
        "require_identity_check",
        f"NOT NULL DEFAULT {boolean_false_literal(engine)}",
    )
    # Phase 2: manual approval by an administrator.
    from sqlalchemy import inspect

    if "identity_checks" in inspect(engine).get_table_names():
        add_column(engine, "identity_checks", "reviewed_by_admin_id", "NULL")


if __name__ == "__main__":
    migrate()
    print("Identity check columns are present")
