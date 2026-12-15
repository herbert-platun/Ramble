#!/usr/bin/env python3
"""Lasttest mit echten Event-Stream-Verbindungen (nur Standardbibliothek).

Starten Sie den Server mit --proxy (jedes simulierte Handy bekommt eine eigene IP per X-Forwarded-For,
wie hinter einem Reverse Proxy):

    python3 -m auslosung --port 8000 --proxy --db /tmp/last.db &
    python3 tools/loadtest.py --url http://127.0.0.1:8000 --clients 200

Gemessen wird: Verbindungsaufbau, Zeit vom Tipp-Klick bis zum neuen Zustand auf dem eigenen Handy und
bis alle Handys den neuen Zustand sehen, sowie Fehler. Nur gegen eigene Server verwenden.
"""
import argparse
import asyncio
import json
import statistics
import time
from urllib.parse import urlparse


class Http:
    def __init__(self, base: str):
        u = urlparse(base)
        self.host, self.port = u.hostname, u.port or 80

    async def post(self, path, body, ip):
        r, w = await asyncio.open_connection(self.host, self.port)
        raw = json.dumps(body).encode()
        w.write((f"POST {path} HTTP/1.1\r\nHost: {self.host}\r\nX-Forwarded-For: {ip}\r\nAccept-Encoding: identity\r\nContent-Type: application/json\r\n"
                 f"Content-Length: {len(raw)}\r\nConnection: close\r\n\r\n").encode() + raw)
        await w.drain()
        data = await r.read()
        w.close()
        head, _, rest = data.partition(b"\r\n\r\n")
        if b"transfer-encoding: chunked" in head.lower():       # z. B. hinter nginx mit gzip
            out = b""
            while rest:
                size, _, rest = rest.partition(b"\r\n")
                n = int(size.split(b";")[0] or b"0", 16)
                if n == 0:
                    break
                out, rest = out + rest[:n], rest[n + 2:]
            rest = out
        return int(head.split()[1]), json.loads(rest or b"{}")

    async def stream(self, path, ip, on_state, ready):
        r, w = await asyncio.open_connection(self.host, self.port)
        w.write(f"GET {path} HTTP/1.1\r\nHost: {self.host}\r\nX-Forwarded-For: {ip}\r\n\r\n".encode())
        await w.drain()
        status = int((await r.readline()).split()[1])
        chunked = False
        while line := (await r.readline()).strip():            # Kopfzeilen
            chunked |= line.lower() == b"transfer-encoding: chunked"
        if status != 200:
            ready.set_exception(RuntimeError(f"Stream: HTTP {status}"))
            return
        ready.set_result(True)
        buf = b""
        while True:
            if chunked:                                        # z. B. hinter nginx
                size = int((await r.readline()).split(b";")[0] or b"0", 16)
                if size == 0:
                    return
                buf += await r.readexactly(size)
                await r.readexactly(2)
            else:
                line = await r.readline()
                if not line:
                    return
                buf += line
            *lines, buf = buf.split(b"\n")
            for line in lines:
                if line.startswith(b"data: "):
                    on_state(json.loads(line[6:]), time.perf_counter())


def pct(xs, p):
    return sorted(xs)[min(len(xs) - 1, int(len(xs) * p))] * 1000 if xs else float("nan")


async def main(a):
    http = Http(a.url)
    ips = [f"10.{i // 250}.{i % 250}.{i % 200 + 1}" for i in range(a.clients)]
    st, d = await http.post("/api/draws", {"title": "Lasttest"}, "10.9.9.9")
    code, key = d["code"], d["host_key"]
    t0 = time.perf_counter()
    joins = await asyncio.gather(*[http.post(f"/api/d/{code}/join", {"name": f"Spieler {i}"}, ips[i])
                                   for i in range(a.clients)])
    tokens = [j["token"] for s, j in joins if s == 200]
    print(f"Eintragen: {len(tokens)}/{a.clients} in {time.perf_counter() - t0:.2f}s")
    await http.post(f"/api/d/{code}/mode", {"host_key": key, "mode": "wheel"}, "10.9.9.9")

    seen: dict[int, tuple[dict, float]] = {}
    last = [None] * len(tokens)

    def make(i):
        def on_state(s, t):
            last[i] = (s, t)
        return on_state
    readies = [asyncio.get_running_loop().create_future() for _ in tokens]
    tasks = [asyncio.create_task(http.stream(f"/api/d/{code}/events?token={tok}", ips[i], make(i), readies[i]))
             for i, tok in enumerate(tokens)]
    t0 = time.perf_counter()
    res = await asyncio.gather(*readies, return_exceptions=True)
    fails = [r for r in res if isinstance(r, Exception)]
    print(f"Streams: {len(res) - len(fails)}/{len(res)} offen nach {time.perf_counter() - t0:.2f}s"
          + (f", Fehler: {fails[0]}" if fails else ""))
    await asyncio.sleep(1.5)

    # Alle tippen gleichzeitig auf jeweils jemand anderen, dann zählt die Zeit bis jedes Handy den Zustand kennt
    await http.post(f"/api/d/{code}/pick", {"host_key": key}, "10.9.9.9")
    await asyncio.sleep(0.5)
    ents = last[0][0]["entrants"]
    start = time.perf_counter()
    lat = []

    async def tip(i):
        t = time.perf_counter()
        s, _ = await http.post(f"/api/d/{code}/tip", {"token": tokens[i], "entrant_id": ents[(i + 1) % len(ents)]["id"]}, ips[i])
        lat.append(time.perf_counter() - t)
        return s
    codes = await asyncio.gather(*[tip(i) for i in range(len(tokens))])
    await asyncio.sleep(2)
    ok = sum(1 for c in codes if c == 200)
    print(f"Tipps: {ok}/{len(codes)} ok (Rest: {sorted(set(c for c in codes if c != 200))}), "
          f"Antwortzeit p50 {pct(lat, .5):.0f} ms, p95 {pct(lat, .95):.0f} ms, max {max(lat) * 1000:.0f} ms")
    got = [s for s, _ in (x for x in last if x)]
    counts = sorted(sum(1 for e in s["entrants"] if e["on"]) for s in got)
    print(f"Tipps im Zustand je Handy: min {counts[0]}, max {counts[-1]} (erwartet {len(tokens)})")
    synced = sum(1 for s in got if sum(1 for e in s["entrants"] if e["on"]) == len(tokens))
    print(f"Zustand vollständig bei {synced}/{len(got)} Handys; Event bei letztem Tipp: "
          f"{(max(t for _, t in (x for x in last if x)) - start) * 1000:.0f} ms nach Start")
    for t in tasks:
        t.cancel()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--clients", type=int, default=100)
    asyncio.run(main(ap.parse_args()))
