"""In-memory sliding-window rate limiting for failed login attempts.

In-process on purpose: the API runs as a single uvicorn worker with no
shared store. Only failures are counted, so a shared NAT never locks out
unrelated successful logins.
"""

import time
from collections import OrderedDict, deque


class LoginRateLimiter:
    def __init__(self, max_failures: int = 5, window_seconds: float = 900.0, max_keys: int = 10_000):
        self.max_failures = max_failures
        self.window_seconds = window_seconds
        self._max_keys = max_keys
        self._failures: OrderedDict[str, deque[float]] = OrderedDict()
        self._in_flight: dict[str, int] = {}

    def _prune(self, key: str, now: float) -> deque[float]:
        events = self._failures.get(key)
        if events is None:
            return deque()
        cutoff = now - self.window_seconds
        while events and events[0] <= cutoff:
            events.popleft()
        if not events:
            self._failures.pop(key, None)
        return events

    def _sweep(self, now: float) -> None:
        cutoff = now - self.window_seconds
        stale = [k for k, ev in self._failures.items() if not ev or ev[-1] <= cutoff]
        for k in stale:
            del self._failures[k]

    def _evict_one(self) -> None:
        # Prefer evicting the oldest non-locked-out key so a flood of distinct
        # keys cannot push an active brute-force lockout out of memory.
        for candidate, events in self._failures.items():
            if len(events) < self.max_failures:
                del self._failures[candidate]
                return
        self._failures.popitem(last=False)

    def retry_after(self, key: str) -> float:
        """Seconds until key may attempt again; 0.0 when not blocked."""
        now = time.monotonic()
        events = self._prune(key, now)
        in_flight = self._in_flight.get(key, 0)
        if len(events) + in_flight < self.max_failures:
            return 0.0
        if events:
            return max(1.0 if in_flight else 0.0, self.window_seconds - (now - events[0]))
        return 1.0

    def try_acquire(self, key: str) -> float:
        """Atomically reserve one in-flight attempt slot before slow verification.

        Returns 0.0 if acquired, or retry_after seconds when the key is at capacity.
        """
        wait = self.retry_after(key)
        if wait > 0:
            return wait
        self._in_flight[key] = self._in_flight.get(key, 0) + 1
        return 0.0

    def finish_acquire(self, key: str, *, failed: bool) -> float:
        """Release an in-flight slot and optionally record a failure."""
        remaining = self._in_flight.get(key, 0) - 1
        if remaining <= 0:
            self._in_flight.pop(key, None)
        else:
            self._in_flight[key] = remaining
        if failed:
            return self.record_failure(key)
        return 0.0

    def record_failure(self, key: str) -> float:
        """Record one failed attempt; returns retry_after (0 while under the limit)."""
        now = time.monotonic()
        if len(self._failures) >= self._max_keys and key not in self._failures:
            self._sweep(now)
            if len(self._failures) >= self._max_keys:
                self._evict_one()
        events = self._prune(key, now)
        events.append(now)
        self._failures[key] = events
        self._failures.move_to_end(key)
        return self.retry_after(key)

    def reset(self, key: str) -> None:
        self._failures.pop(key, None)

    def clear(self) -> None:
        self._failures.clear()
        self._in_flight.clear()
