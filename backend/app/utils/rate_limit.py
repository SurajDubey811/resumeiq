"""Simple in-memory per-IP rate limiting.

Limits (per client IP, sliding 60-second window):
- POST /api/resumes/parse:   20 requests/minute
- POST /api/analyze:         60 requests/minute
- POST /api/resumes/improve: 20 requests/minute (protects AI quota)
- POST /api/resumes/export:  20 requests/minute

In-memory state suits the single-service deployment; use a shared store
(e.g. Redis) if running multiple instances. Client IP is the direct peer
address; X-Forwarded-For is not trusted.
"""
import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import HTTPException, Request, status

WINDOW_SECONDS = 60.0
_hits: dict[str, deque[float]] = defaultdict(deque)
_lock = Lock()


def rate_limit(limit: int, bucket: str):
    """FastAPI dependency factory enforcing `limit` requests/minute/IP."""
    def dependency(request: Request) -> None:
        client_ip = request.client.host if request.client else "unknown"
        key = f"{bucket}:{client_ip}"
        now = time.monotonic()
        with _lock:
            hits = _hits[key]
            while hits and hits[0] <= now - WINDOW_SECONDS:
                hits.popleft()
            if len(hits) >= limit:
                retry_after = max(1, int(WINDOW_SECONDS - (now - hits[0])) + 1)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many requests. Please retry shortly.",
                    headers={"Retry-After": str(retry_after)},
                )
            hits.append(now)
    return dependency
