import asyncio
import os
import random
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.ai import (
    answer_match_question,
    generate_ball_commentary,
    generate_innings_summary,
    moderate_chat_message,
)
from app.auth import (
    create_token,
    get_current_user,
    hash_password,
    require_admin,
    seed_admin,
    verify_password,
)
from app.db import Ball, ChatMessage, Match, Prediction, SessionLocal, User, get_db, init_db
from app.realtime import hub

BALL_INTERVAL = float(os.getenv("BALL_INTERVAL_SECONDS", "2.9"))
OVERS_PER_INNINGS = 10
BUCKETS = ["0-5", "6-10", "11+"]

SEEDED_MATCHES = [
    ("demo", "IND vs AUS · Live T20 Showcase", "IND", "AUS"),
    ("eng-sa", "ENG vs SA · Super Series", "ENG", "SA"),
    ("mi-csk", "MI vs CSK · Classic Derby", "MI", "CSK"),
]

TEAM_PLAYERS = {
    "IND": ["R. Sharma", "V. Kohli", "S. Yadav", "H. Pandya", "R. Jadeja", "J. Bumrah"],
    "AUS": ["T. Head", "M. Marsh", "G. Maxwell", "M. Stoinis", "P. Cummins", "M. Starc"],
    "ENG": ["P. Salt", "J. Buttler", "W. Jacks", "H. Brook", "L. Livingstone", "J. Archer"],
    "SA": ["Q. de Kock", "R. Hendricks", "A. Markram", "H. Klaasen", "D. Miller", "K. Rabada"],
    "MI": ["R. Sharma", "I. Kishan", "S. Yadav", "T. Varma", "H. Pandya", "J. Bumrah"],
    "CSK": ["R. Gaikwad", "D. Conway", "A. Rahane", "S. Dube", "R. Jadeja", "M. Pathirana"],
}

chat_windows: dict[int, deque[float]] = defaultdict(deque)
match_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
simulator_task: asyncio.Task | None = None


def runs_to_bucket(runs: int) -> str:
    if runs <= 5:
        return "0-5"
    if runs <= 10:
        return "6-10"
    return "11+"


def score_prediction(predicted: str, actual: str) -> int:
    if predicted == actual:
        return 10
    if abs(BUCKETS.index(predicted) - BUCKETS.index(actual)) == 1:
        return 3
    return 0


def serialize_user(user: User) -> dict[str, Any]:
    return {"id": user.id, "email": user.email, "name": user.name, "role": user.role}


def serialize_ball(b: Ball) -> dict[str, Any]:
    return {
        "type": "ball",
        "id": b.id,
        "match_id": b.match_id,
        "seq": b.seq,
        "loop_number": b.loop_number,
        "innings": b.innings,
        "over": b.over_num,
        "ball_in_over": b.ball_in_over,
        "is_legal": b.is_legal,
        "extra_type": b.extra_type,
        "runs_batter": b.runs_batter,
        "runs_extras": b.runs_extras,
        "total_runs": b.total_runs,
        "is_wicket": b.is_wicket,
        "batter": b.batter,
        "bowler": b.bowler,
        "commentary": b.commentary,
        "created_at": b.created_at.isoformat() if b.created_at else None,
    }


def compute_match_state(db: Session, match: Match) -> dict[str, Any]:
    balls = (
        db.query(Ball)
        .filter(
            Ball.match_id == match.id,
            Ball.loop_number == match.loop_count,
            Ball.innings == match.current_innings,
        )
        .order_by(Ball.seq.asc())
        .all()
    )
    total_runs = sum(b.total_runs for b in balls)
    wickets = sum(1 for b in balls if b.is_wicket)
    legal_balls = sum(1 for b in balls if b.is_legal)
    overs_str = f"{legal_balls // 6}.{legal_balls % 6}"
    run_rate = round((total_runs / (legal_balls / 6.0)), 2) if legal_balls > 0 else 0.0
    started_over = (legal_balls // 6) + 1 if legal_balls < OVERS_PER_INNINGS * 6 else OVERS_PER_INNINGS

    batting_team = match.team_a if match.current_innings == 1 else match.team_b
    bowling_team = match.team_b if match.current_innings == 1 else match.team_a
    first_inn_runs = (
        db.query(func.coalesce(func.sum(Ball.total_runs), 0))
        .filter(
            Ball.match_id == match.id,
            Ball.loop_number == match.loop_count,
            Ball.innings == 1,
        )
        .scalar()
    )

    batter_stats: dict[str, dict[str, Any]] = {}
    bowler_stats: dict[str, dict[str, Any]] = {}
    for b in balls:
        bat = batter_stats.setdefault(
            b.batter, {"batter": b.batter, "runs": 0, "balls": 0, "fours": 0, "sixes": 0}
        )
        bat["runs"] += b.runs_batter
        if b.is_legal:
            bat["balls"] += 1
        if b.runs_batter == 4:
            bat["fours"] += 1
        if b.runs_batter == 6:
            bat["sixes"] += 1

        bowl = bowler_stats.setdefault(
            b.bowler, {"bowler": b.bowler, "wickets": 0, "runs_conceded": 0, "legal_balls": 0}
        )
        bowl["runs_conceded"] += b.total_runs
        if b.is_legal:
            bowl["legal_balls"] += 1
        if b.is_wicket:
            bowl["wickets"] += 1

    batters = sorted(batter_stats.values(), key=lambda x: (-x["runs"], x["balls"]))
    bowlers = sorted(bowler_stats.values(), key=lambda x: (-x["wickets"], x["runs_conceded"]))
    last_seq = db.query(func.max(Ball.seq)).filter(Ball.match_id == match.id).scalar() or 0

    return {
        "match_id": match.id,
        "title": match.title,
        "team_a": match.team_a,
        "team_b": match.team_b,
        "batting_team": batting_team,
        "bowling_team": bowling_team,
        "target": int(first_inn_runs) + 1 if match.current_innings == 2 else None,
        "overs_per_innings": OVERS_PER_INNINGS,
        "status": match.status,
        "loop_number": match.loop_count,
        "innings": match.current_innings,
        "current_over": started_over,
        "last_seq": last_seq,
        "balls_recorded": len(balls),
        "scorecard": {
            "runs": total_runs,
            "wickets": wickets,
            "legal_balls": legal_balls,
            "overs": overs_str,
            "run_rate": run_rate,
        },
        "batters": batters,
        "bowlers": bowlers,
    }


async def _attach_commentary(ball_id: int, match_id: str, ball_dict: dict[str, Any]) -> None:
    commentary = await generate_ball_commentary(ball_dict)
    with SessionLocal() as db:
        row = db.query(Ball).filter(Ball.id == ball_id).first()
        if row:
            row.commentary = commentary
            db.commit()
    await hub.publish(
        match_id,
        {"type": "commentary", "seq": ball_dict["seq"], "commentary": commentary},
    )


async def _emit_innings_summary(match_id: str, innings: int, facts: dict[str, Any]) -> None:
    highlights = await generate_innings_summary(innings, facts)
    await hub.publish(
        match_id,
        {"type": "innings_summary", "innings": innings, "highlights": highlights},
    )


async def simulate_one_ball(match_id: str) -> dict[str, Any]:
    async with match_locks[match_id]:
        innings_completed: tuple[int, dict[str, Any]] | None = None
        with SessionLocal() as db:
            match = db.query(Match).filter(Match.id == match_id).first()
            if not match:
                raise HTTPException(status_code=404, detail="Match not found")

            state = compute_match_state(db, match)
            legal_balls = state["scorecard"]["legal_balls"]
            wickets = state["scorecard"]["wickets"]

            if legal_balls >= OVERS_PER_INNINGS * 6 or wickets >= 5:
                innings_completed = (match.current_innings, state)
                if match.current_innings == 1:
                    match.current_innings = 2
                else:
                    match.current_innings = 1
                    match.loop_count += 1
                db.commit()
                legal_balls = 0
                wickets = 0

            over_num = (legal_balls // 6) + 1
            next_seq = (db.query(func.max(Ball.seq)).filter(Ball.match_id == match.id).scalar() or 0) + 1

            batting_team = match.team_a if match.current_innings == 1 else match.team_b
            bowling_team = match.team_b if match.current_innings == 1 else match.team_a
            batters_pool = TEAM_PLAYERS.get(batting_team, ["Batter 1", "Batter 2", "Batter 3"])
            bowlers_pool = TEAM_PLAYERS.get(bowling_team, ["Bowler 1", "Bowler 2"])
            batter = batters_pool[min(wickets, len(batters_pool) - 1)]
            bowler = bowlers_pool[(over_num - 1) % len(bowlers_pool)]

            outcome = random.choices(
                ["0", "1", "2", "3", "4", "6", "W", "wide", "noball"],
                weights=[24, 30, 12, 3, 12, 6, 5, 5, 3],
                k=1,
            )[0]

            is_legal = outcome not in ("wide", "noball")
            extra_type = outcome if not is_legal else None
            is_wicket = outcome == "W"
            runs_batter = int(outcome) if outcome.isdigit() else 0
            runs_extras = 1 if not is_legal else 0
            total_runs = runs_batter + runs_extras
            ball_in_over = (legal_balls % 6) + (1 if is_legal else 0)
            if ball_in_over == 0:
                ball_in_over = 1

            ball = Ball(
                match_id=match.id,
                seq=next_seq,
                loop_number=match.loop_count,
                innings=match.current_innings,
                over_num=over_num,
                ball_in_over=ball_in_over,
                is_legal=is_legal,
                extra_type=extra_type,
                runs_batter=runs_batter,
                runs_extras=runs_extras,
                total_runs=total_runs,
                is_wicket=is_wicket,
                batter=batter,
                bowler=bowler,
            )
            db.add(ball)
            db.commit()
            db.refresh(ball)

            if is_legal and (legal_balls + 1) % 6 == 0:
                over_runs = (
                    db.query(func.coalesce(func.sum(Ball.total_runs), 0))
                    .filter(
                        Ball.match_id == match.id,
                        Ball.loop_number == match.loop_count,
                        Ball.innings == match.current_innings,
                        Ball.over_num == over_num,
                    )
                    .scalar()
                )
                actual_bucket = runs_to_bucket(int(over_runs))
                preds = (
                    db.query(Prediction)
                    .filter(
                        Prediction.match_id == match.id,
                        Prediction.loop_number == match.loop_count,
                        Prediction.innings == match.current_innings,
                        Prediction.over_num == over_num,
                    )
                    .all()
                )
                for p in preds:
                    p.points = score_prediction(p.bucket, actual_bucket)
                db.commit()

            payload = serialize_ball(ball)
            payload["scorecard"] = compute_match_state(db, match)["scorecard"]
            ball_id = ball.id

        await hub.publish(match_id, payload)
        asyncio.create_task(_attach_commentary(ball_id, match_id, payload))
        if innings_completed:
            asyncio.create_task(_emit_innings_summary(match_id, innings_completed[0], innings_completed[1]))
        return payload


async def _demo_simulator_loop() -> None:
    while True:
        await asyncio.gather(
            *(simulate_one_ball(mid) for mid, _, _, _ in SEEDED_MATCHES),
            return_exceptions=True,
        )
        await asyncio.sleep(BALL_INTERVAL)


def ensure_seed_data() -> None:
    init_db()
    with SessionLocal() as db:
        seed_admin(db)
        for mid, title, team_a, team_b in SEEDED_MATCHES:
            if not db.query(Match).filter(Match.id == mid).first():
                db.add(
                    Match(
                        id=mid,
                        title=title,
                        team_a=team_a,
                        team_b=team_b,
                        status="live",
                        current_innings=1,
                        loop_count=1,
                    )
                )
        db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    global simulator_task
    ensure_seed_data()
    await hub.start_redis_if_configured()
    simulator_task = asyncio.create_task(_demo_simulator_loop())
    try:
        yield
    finally:
        if simulator_task:
            simulator_task.cancel()


app = FastAPI(title="Krikbuzz Live API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SignupRequest(BaseModel):
    email: str
    password: str = Field(min_length=4)
    name: str = Field(min_length=1, max_length=120)


class LoginRequest(BaseModel):
    email: str
    password: str


class PredictionRequest(BaseModel):
    innings: int = Field(ge=1, le=2)
    over: int = Field(ge=1, le=50)
    bucket: str


class ChatRequest(BaseModel):
    text: str = Field(min_length=1, max_length=400)


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=300)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/signup")
def signup(body: SignupRequest, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="Email already registered")
    user = User(
        email=email,
        name=body.name.strip(),
        password_hash=hash_password(body.password),
        role="fan",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"token": create_token(user), "user": serialize_user(user)}


@app.post("/api/auth/login")
def login(body: LoginRequest, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return {"token": create_token(user), "user": serialize_user(user)}


@app.get("/api/matches")
def list_matches(db: Session = Depends(get_db)):
    order_map = {mid: i for i, (mid, _, _, _) in enumerate(SEEDED_MATCHES)}
    matches = sorted(db.query(Match).all(), key=lambda m: order_map.get(m.id, 99))
    return {"matches": [compute_match_state(db, m) for m in matches]}


@app.get("/api/matches/{match_id}/balls")
def get_balls(match_id: str, since: int = Query(0, ge=0), db: Session = Depends(get_db)):
    rows = (
        db.query(Ball)
        .filter(Ball.match_id == match_id, Ball.seq > since)
        .order_by(Ball.seq.asc())
        .all()
    )
    return {"balls": [serialize_ball(b) for b in rows]}


@app.post("/api/matches/{match_id}/predictions")
def create_prediction(
    match_id: str,
    body: PredictionRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if body.bucket not in BUCKETS:
        raise HTTPException(status_code=400, detail="bucket must be one of 0-5, 6-10, 11+")
    match = db.query(Match).filter(Match.id == match_id).first()
    if not match:
        raise HTTPException(status_code=404, detail="Match not found")

    state = compute_match_state(db, match)
    if body.innings < match.current_innings or (
        body.innings == match.current_innings and body.over <= state["current_over"]
    ):
        raise HTTPException(status_code=409, detail="Predictions are locked once the over has started")

    pred = Prediction(
        match_id=match_id,
        user_id=user.id,
        loop_number=match.loop_count,
        innings=body.innings,
        over_num=body.over,
        bucket=body.bucket,
    )
    db.add(pred)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Prediction already submitted for this over")
    db.refresh(pred)
    return {
        "prediction": {
            "id": pred.id,
            "innings": pred.innings,
            "over": pred.over_num,
            "bucket": pred.bucket,
            "points": pred.points,
        }
    }


@app.get("/api/matches/{match_id}/leaderboard")
def get_leaderboard(match_id: str, db: Session = Depends(get_db)):
    rows = (
        db.query(
            User.id,
            User.name,
            func.coalesce(func.sum(Prediction.points), 0).label("points"),
            func.count(Prediction.id).label("predictions"),
        )
        .join(Prediction, Prediction.user_id == User.id)
        .filter(Prediction.match_id == match_id)
        .group_by(User.id, User.name)
        .order_by(func.coalesce(func.sum(Prediction.points), 0).desc(), User.name.asc())
        .limit(25)
        .all()
    )
    return {
        "leaderboard": [
            {"user_id": r.id, "name": r.name, "points": int(r.points), "predictions": int(r.predictions)}
            for r in rows
        ]
    }


@app.get("/api/matches/{match_id}/chat")
def list_chat(match_id: str, db: Session = Depends(get_db)):
    rows = (
        db.query(ChatMessage)
        .filter(ChatMessage.match_id == match_id)
        .order_by(ChatMessage.id.desc())
        .limit(40)
        .all()
    )
    rows.reverse()
    return {
        "messages": [
            {
                "id": m.id,
                "user_name": m.user_name,
                "text": m.text,
                "created_at": m.created_at.isoformat(),
            }
            for m in rows
        ]
    }


@app.post("/api/matches/{match_id}/chat")
async def post_chat(
    match_id: str,
    body: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = time.monotonic()
    dq = chat_windows[user.id]
    while dq and now - dq[0] > 10.0:
        dq.popleft()
    if len(dq) >= 5:
        raise HTTPException(status_code=429, detail="Rate limit exceeded: max 5 messages per 10 seconds")
    dq.append(now)

    text = body.text.strip()
    if await moderate_chat_message(text):
        raise HTTPException(status_code=422, detail="Message blocked by AI moderation")

    msg = ChatMessage(match_id=match_id, user_id=user.id, user_name=user.name, text=text)
    db.add(msg)
    db.commit()
    db.refresh(msg)
    event = {
        "type": "chat",
        "id": msg.id,
        "user_name": msg.user_name,
        "text": msg.text,
        "created_at": msg.created_at.isoformat(),
    }
    await hub.publish(match_id, event)
    return {"message": event}


@app.post("/api/matches/{match_id}/ask")
async def ask_match(match_id: str, body: AskRequest, db: Session = Depends(get_db)):
    match = db.query(Match).filter(Match.id == match_id).first()
    if not match:
        raise HTTPException(status_code=404, detail="Match not found")
    facts = compute_match_state(db, match)
    answer = await answer_match_question(body.question.strip(), facts)
    return {"answer": answer}


@app.post("/api/matches/{match_id}/simulate")
async def trigger_simulate(match_id: str, admin: User = Depends(require_admin)):
    ball = await simulate_one_ball(match_id)
    return {"ball": ball}


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    match_id = ws.query_params.get("matchId", "demo")
    try:
        since = max(0, int(ws.query_params.get("since", "0")))
    except ValueError:
        since = 0

    await ws.accept()
    slot = hub.join(match_id, ws)
    last_sent_seq = since

    try:
        with SessionLocal() as db:
            missed = (
                db.query(Ball)
                .filter(Ball.match_id == match_id, Ball.seq > since)
                .order_by(Ball.seq.asc())
                .all()
            )
            for b in missed:
                await ws.send_json(serialize_ball(b))
                last_sent_seq = max(last_sent_seq, b.seq)

        async def sender() -> None:
            nonlocal last_sent_seq
            while True:
                msg = await slot.queue.get()
                if msg.get("type") == "ball":
                    seq = int(msg.get("seq", 0))
                    if seq <= last_sent_seq:
                        continue
                    last_sent_seq = seq
                await ws.send_json(msg)

        async def receiver() -> None:
            while True:
                await ws.receive_text()

        send_task = asyncio.create_task(sender())
        recv_task = asyncio.create_task(receiver())
        done, pending = await asyncio.wait(
            {send_task, recv_task}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
    except WebSocketDisconnect:
        pass
    finally:
        hub.leave(match_id, slot)


FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
