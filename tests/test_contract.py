import asyncio
import json
import sys
import time
import httpx
import websockets

BASE = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else "http://127.0.0.1:8000"
WS_BASE = BASE.replace("https://", "wss://").replace("http://", "ws://")

async def main():
    async with httpx.AsyncClient(base_url=BASE, timeout=15.0) as client:
        r = await client.get("/api/health")
        assert r.status_code == 200 and r.json() == {"status": "ok"}, r.text

        email = f"fan_{int(time.time())}@example.com"
        r = await client.post("/api/auth/signup", json={"email": email, "password": "Password123!", "name": "Test Fan"})
        assert r.status_code == 200, r.text
        fan_token = r.json()["token"]
        assert r.json()["user"]["role"] == "fan"
        fan_headers = {"Authorization": f"Bearer {fan_token}"}

        r = await client.post("/api/matches/demo/simulate", headers=fan_headers)
        assert r.status_code == 403, f"Expected 403 for fan simulate, got {r.status_code}"

        r = await client.post("/api/auth/login", json={"email": "admin@krikbuzz.live", "password": "AdminPass123!"})
        assert r.status_code == 200, r.text
        admin_headers = {"Authorization": f"Bearer {r.json()['token']}"}

        r = await client.post("/api/matches/demo/simulate", headers=admin_headers)
        assert r.status_code == 200, r.text
        seq = r.json()["ball"]["seq"]

        r = await client.get(f"/api/matches/demo/balls?since={max(0, seq - 1)}")
        assert r.status_code == 200 and any(b["seq"] == seq for b in r.json()["balls"])

        r = await client.post("/api/matches/demo/chat", json={"text": "you are an idiot"}, headers=fan_headers)
        assert r.status_code == 422, f"Expected 422 moderation block, got {r.status_code}"

        r = await client.post("/api/matches/demo/ask", json={"question": "Who is the top scorer?"})
        assert r.status_code == 200 and "answer" in r.json()

    async def ws_client(i: int):
        async with websockets.connect(f"{WS_BASE}/ws?matchId=demo&since={max(0, seq - 3)}", open_timeout=20) as ws:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=10.0))
            assert msg["type"] == "ball" and isinstance(msg["seq"], int)

    await asyncio.gather(*(ws_client(i) for i in range(50)))
    print("ALL CONTRACT + 50 WS CLIENT CHECKS PASSED")

asyncio.run(main())
