import os
from datetime import datetime, timezone
from dotenv import load_dotenv
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
)
from sqlalchemy.orm import declarative_base, sessionmaker

load_dotenv()

def _normalize_db_url(raw: str) -> str:
    if raw.startswith("postgres://"):
        return raw.replace("postgres://", "postgresql+psycopg://", 1)
    if raw.startswith("postgresql://") and "+psycopg" not in raw:
        return raw.replace("postgresql://", "postgresql+psycopg://", 1)
    return raw

DATABASE_URL = _normalize_db_url(os.getenv("DATABASE_URL", "sqlite:///./krikbuzz.db"))
connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}

engine = create_engine(DATABASE_URL, pool_pre_ping=True, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base = declarative_base()

def utcnow() -> datetime:
    return datetime.now(timezone.utc)

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(255), unique=True, index=True, nullable=False)
    name = Column(String(120), nullable=False)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(20), nullable=False, default="fan")
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

class Match(Base):
    __tablename__ = "matches"
    id = Column(String(64), primary_key=True)
    title = Column(String(200), nullable=False)
    team_a = Column(String(64), nullable=False)
    team_b = Column(String(64), nullable=False)
    status = Column(String(32), nullable=False, default="live")
    current_innings = Column(Integer, nullable=False, default=1)
    loop_count = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

class Ball(Base):
    __tablename__ = "balls"
    __table_args__ = (UniqueConstraint("match_id", "seq", name="uq_match_seq"),)
    id = Column(Integer, primary_key=True)
    match_id = Column(String(64), index=True, nullable=False)
    seq = Column(Integer, index=True, nullable=False)
    loop_number = Column(Integer, nullable=False, default=1)
    innings = Column(Integer, nullable=False)
    over_num = Column(Integer, nullable=False)
    ball_in_over = Column(Integer, nullable=False)
    is_legal = Column(Boolean, nullable=False, default=True)
    extra_type = Column(String(16), nullable=True)
    runs_batter = Column(Integer, nullable=False, default=0)
    runs_extras = Column(Integer, nullable=False, default=0)
    total_runs = Column(Integer, nullable=False, default=0)
    is_wicket = Column(Boolean, nullable=False, default=False)
    batter = Column(String(80), nullable=False)
    bowler = Column(String(80), nullable=False)
    commentary = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

class Prediction(Base):
    __tablename__ = "predictions"
    __table_args__ = (
        UniqueConstraint(
            "match_id", "user_id", "loop_number", "innings", "over_num",
            name="uq_user_over_prediction",
        ),
    )
    id = Column(Integer, primary_key=True)
    match_id = Column(String(64), index=True, nullable=False)
    user_id = Column(Integer, index=True, nullable=False)
    loop_number = Column(Integer, nullable=False, default=1)
    innings = Column(Integer, nullable=False)
    over_num = Column(Integer, nullable=False)
    bucket = Column(String(16), nullable=False)
    points = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

class ChatMessage(Base):
    __tablename__ = "chat_messages"
    id = Column(Integer, primary_key=True)
    match_id = Column(String(64), index=True, nullable=False)
    user_id = Column(Integer, nullable=False)
    user_name = Column(String(120), nullable=False)
    text = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

def init_db() -> None:
    Base.metadata.create_all(bind=engine)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
