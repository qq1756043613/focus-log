#!/usr/bin/env python3
"""
Lightweight zero-dependency server for Focus Log.
Serves static files and provides /api/sync for LAN / self-hosted cross-device sync.
"""

import json
import os
import socket
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_FILE = os.path.join(BASE_DIR, "data.json")
PORT = int(os.environ.get("PORT", "8765"))
LOCK = threading.Lock()

BLOCKED_FILES = {"server.py", "data.json", "data.json.tmp", "start.bat"}


def default_data():
    return {
        "version": 1,
        "categories": [
            {"id": "cat_paper", "name": "看论文", "color": "#4f6d8c", "updatedAt": 1},
            {"id": "cat_book", "name": "看书", "color": "#588157", "updatedAt": 1},
            {"id": "cat_study", "name": "学习", "color": "#c97b4b", "updatedAt": 1},
        ],
        "entries": [],
        "notes": {},
    }


def load_data():
    if not os.path.exists(DATA_FILE):
        return default_data()
    try:
        with open(DATA_FILE, "r", encoding="utf-8") as f:
            obj = json.load(f)
            if isinstance(obj, dict) and isinstance(obj.get("entries"), list):
                return obj
    except Exception:
        pass
    return default_data()


def save_data(data):
    tmp = DATA_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, DATA_FILE)


def merge_data(local, remote):
    if not isinstance(remote, dict):
        return local

    cat_map = {}
    for c in local.get("categories", []):
        cat_map[c["id"]] = c
    for c in remote.get("categories", []):
        cid = c.get("id")
        if not cid:
            continue
        existing = cat_map.get(cid)
        if not existing or (c.get("updatedAt") or 0) > (existing.get("updatedAt") or 0):
            cat_map[cid] = c

    entry_map = {}
    for e in local.get("entries", []):
        entry_map[e["id"]] = e
    for e in remote.get("entries", []):
        eid = e.get("id")
        if not eid:
            continue
        existing = entry_map.get(eid)
        if not existing or (e.get("updatedAt") or 0) > (existing.get("updatedAt") or 0):
            entry_map[eid] = e

    notes = dict(local.get("notes", {}))
    for date_key, note_obj in (remote.get("notes") or {}).items():
        if not isinstance(note_obj, dict):
            continue
        existing = notes.get(date_key)
        if not existing or (note_obj.get("updatedAt") or 0) > (existing.get("updatedAt") or 0):
            notes[date_key] = note_obj

    entries = sorted(entry_map.values(), key=lambda x: x.get("createdAt") or 0)
    return {
        "version": 1,
        "categories": list(cat_map.values()),
        "entries": entries,
        "notes": notes,
    }


class FocusLogHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, payload, status=200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            self.send_json({"ok": True})
            return
        if path == "/api/sync":
            with LOCK:
                data = load_data()
            self.send_json(data)
            return

        rel = path.lstrip("/")
        if rel in BLOCKED_FILES:
            self.send_error(403)
            return

        super().do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/sync":
            self.send_error(404)
            return

        length = int(self.headers.get("Content-Length", "0"))
        if length > 10 * 1024 * 1024:
            self.send_error(413)
            return

        try:
            body = self.rfile.read(length).decode("utf-8")
            incoming = json.loads(body) if body else {}
        except Exception:
            self.send_json({"error": "invalid json"}, status=400)
            return

        with LOCK:
            current = load_data()
            merged = merge_data(current, incoming)
            save_data(merged)

        self.send_json(merged)

    def log_message(self, fmt, *args):
        pass


def get_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return None


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else PORT
    server = ThreadingHTTPServer(("0.0.0.0", port), FocusLogHandler)
    lan_ip = get_lan_ip()
    print(f"Focus Log is running:")
    print(f"  Local: http://localhost:{port}")
    if lan_ip:
        print(f"  LAN:   http://{lan_ip}:{port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
        server.server_close()


if __name__ == "__main__":
    main()
