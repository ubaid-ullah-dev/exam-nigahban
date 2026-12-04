from app.db.base import Base
from app.db.seed_monitoring_rules import seed_monitoring_rules
from app.db.session import SessionLocal, engine
from app.services.event_clips import purge_expired_unreviewed_clips
import app.db.models


def init_database():
    Base.metadata.create_all(bind=engine)
    print("Database tables created successfully")

    db = SessionLocal()
    try:
        inserted, updated = seed_monitoring_rules(db)
        print(f"Monitoring rules seeded: {inserted} inserted, {updated} updated")
        purged = purge_expired_unreviewed_clips(db)
        print(f"Expired unreviewed event clips deleted: {purged}")
    finally:
        db.close()


if __name__ == "__main__":
    init_database()