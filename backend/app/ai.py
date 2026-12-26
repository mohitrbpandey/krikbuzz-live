import json
import os
import re
import httpx

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()

BLOCKED_PATTERNS = [
    r"\b(idiot|stupid|bastard|bitch|fuck|shit|asshole|chutiya|madarchod|bhenchod|harami)\b",
    r"\b(kill yourself|die|hate|racist|terrorist)\b",
]


async def _call_gemini(system_prompt: str, user_prompt: str, timeout: float = 8.0) -> str | None:
    if not GEMINI_API_KEY:
        return None
    url = f"https://googleapis.com{GEMINI_MODEL}:generateContent"
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 220},
    }
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(url, params={"key": GEMINI_API_KEY}, json=payload)
            if resp.status_code != 200:
                return None
            data = resp.json()
            return data["candidates"][0]["content"]["parts"][0]["text"].strip()
    except Exception:
        return None


def _fallback_commentary(ball: dict) -> str:
    over_val = ball.get("over", ball.get("over_num", 0))
    label = f"{ball['innings']}.{over_val}.{ball['ball_in_over']}"
    if ball["is_wicket"]:
        return f"[{label}] WICKET! {ball['bowler']} removes {ball['batter']}."
    if ball["extra_type"] == "wide":
        return f"[{label}] Wide delivery from {ball['bowler']}, {ball['total_runs']} extra added."
    if ball["extra_type"] == "noball":
        return f"[{label}] No-ball from {ball['bowler']}, {ball['total_runs']} total runs."
    if ball["runs_batter"] == 6:
        return f"[{label}] SIX! {ball['batter']} launches {ball['bowler']} into the stands."
    if ball["runs_batter"] == 4:
        return f"[{label}] FOUR! {ball['batter']} finds the gap off {ball['bowler']}."
    if ball["runs_batter"] == 0:
        return f"[{label}] Dot ball from {ball['bowler']} to {ball['batter']}."
    return f"[{label}] {ball['batter']} takes {ball['runs_batter']} off {ball['bowler']}."


async def generate_ball_commentary(ball: dict) -> str:
    over_val = ball.get("over", ball.get("over_num", 0))
    fact_json = json.dumps(
        {
            "innings": ball["innings"],
            "over": over_val,
            "ball_in_over": ball["ball_in_over"],
            "batter": ball["batter"],
            "bowler": ball["bowler"],
            "runs_batter": ball["runs_batter"],
            "runs_extras": ball["runs_extras"],
            "total_runs": ball["total_runs"],
            "extra_type": ball["extra_type"],
            "is_wicket": ball["is_wicket"],
        }
    )
    text = await _call_gemini(
        "Write exactly ONE punchy cricket commentary sentence using ONLY the fields in the JSON. Do not invent crowd details, records, or numbers not present in the JSON.",
        fact_json,
        timeout=6.0,
    )
    return text.splitlines()[0].strip() if text else _fallback_commentary(ball)


async def moderate_chat_message(text: str) -> bool:
    """Returns True if message is abusive and must be blocked (HTTP 422)."""
    lowered = text.lower()
    if any(re.search(pat, lowered) for pat in BLOCKED_PATTERNS):
        return True
    verdict = await _call_gemini(
        'Classify if the cricket fan chat message contains abuse, slurs, harassment, or threats. Reply with JSON only: {"abusive": true} or {"abusive": false}.',
        text,
        timeout=4.0,
    )
    if verdict:
        try:
            clean = verdict.replace("```json", "").replace("```", "").strip()
            return bool(json.loads(clean).get("abusive", False))
        except Exception:
            return False
    return False


async def answer_match_question(question: str, facts: dict) -> str:
    if facts.get("balls_recorded", 0) == 0:
        return "No balls have been recorded for this match yet, so I cannot answer that from match data."

    system_prompt = (
        "You are Krikbuzz Live's grounded match analyst. "
        "Answer ONLY using the exact names and numbers inside the JSON below. "
        "Never estimate, extrapolate, or invent any number. "
        "If the JSON does not contain what is needed to answer the question (for example weather, pitch report, player career stats, or future outcomes), "
        "refuse clearly by saying the stored match data cannot answer that."
    )
    user_prompt = f"MATCH_DATA_JSON:\n{json.dumps(facts)}\n\nQUESTION: {question}"
    reply = await _call_gemini(system_prompt, user_prompt, timeout=8.0)
    if reply:
        return reply

    q = question.lower()
    if "top scorer" in q or "most runs" in q or "highest" in q:
        batters = facts.get("batters", [])
        if batters:
            top = batters[0]
            return f"Top scorer in stored match data is {top['batter']} with {top['runs']} runs off {top['balls']} balls."
    if "wicket" in q or "bowler" in q:
        bowlers = facts.get("bowlers", [])
        if bowlers:
            top = bowlers[0]
            return f"Leading wicket-taker in stored match data is {top['bowler']} with {top['wickets']} wickets for {top['runs_conceded']} runs."
    if "score" in q or "run rate" in q or "over" in q:
        sc = facts["scorecard"]
        return f"Current score is {sc['runs']}/{sc['wickets']} in {sc['overs']} overs (run rate {sc['run_rate']})."
    return "The stored match data cannot answer that question. Try asking about the top scorer, leading bowler, current score, or run rate."


async def generate_innings_summary(innings: int, facts: dict) -> list[str]:
    text = await _call_gemini(
        "Return exactly 3 short bullet highlights for the completed innings using ONLY the JSON facts. No extra intro.",
        json.dumps({"innings": innings, **facts}),
        timeout=7.0,
    )
    if text:
        lines = [ln.lstrip("-*0123456789. ").strip() for ln in text.splitlines() if ln.strip()]
        if len(lines) >= 3:
            return lines[:3]
    sc = facts["scorecard"]
    top_bat = facts["batters"][0] if facts.get("batters") else None
    top_bowl = facts["bowlers"][0] if facts.get("bowlers") else None
    return [
        f"Innings {innings} closed on {sc['runs']}/{sc['wickets']} in {sc['overs']} overs (RR {sc['run_rate']}).",
        f"Top batter: {top_bat['batter']} ({top_bat['runs']} off {top_bat['balls']})." if top_bat else "No batting data recorded.",
        f"Top bowler: {top_bowl['bowler']} ({top_bowl['wickets']} wickets)." if top_bowl else "No bowling data recorded.",
    ]