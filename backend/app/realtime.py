import asyncio
import json
import os
from collections import defaultdict
from fastapi import WebSocket

REDIS_URL = os.getenv("REDIS_URL", "").strip()

class ClientSlot:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=500)

class MatchHub:
    def __init__(self) -> None:
        self.rooms: dict[str, set[ClientSlot]] = defaultdict(set)
        self._redis = None

    async def start_redis_if_configured(self) -> None:
        if not REDIS_URL:
            return
        try:
            import redis.asyncio as aioredis
            self._redis = aioredis.from_url(REDIS_URL, decode_responses=True)
            asyncio.create_task(self._redis_subscriber())
        except Exception:
            self._redis = None

    async def _redis_subscriber(self) -> None:
        if not self._redis:
            return
        pubsub = self._redis.pubsub()
        await pubsub.psubscribe("krikbuzz:match:*")
        async for msg in pubsub.listen():
            if msg.get("type") == "pmessage":
                channel = msg["channel"]
                match_id = channel.split("krikbuzz:match:", 1)[1]
                payload = json.loads(msg["data"])
                self._enqueue_local(match_id, payload)

    def join(self, match_id: str, ws: WebSocket) -> ClientSlot:
        slot = ClientSlot(ws)
        self.rooms[match_id].add(slot)
        return slot

    def leave(self, match_id: str, slot: ClientSlot) -> None:
        self.rooms[match_id].discard(slot)

    def _enqueue_local(self, match_id: str, payload: dict) -> None:
        for slot in list(self.rooms.get(match_id, ())):
            if slot.queue.full():
                try:
                    slot.queue.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                slot.queue.put_nowait(payload)
            except asyncio.QueueFull:
                pass

    async def publish(self, match_id: str, payload: dict) -> None:
        if self._redis:
            try:
                await self._redis.publish(f"krikbuzz:match:{match_id}", json.dumps(payload))
                return
            except Exception:
                pass
        self._enqueue_local(match_id, payload)

hub = MatchHub()
