"""Browser end-to-end flow against the live API (no bundled JSON fallback).

What it does:
  1. Starts `python -m backend.src.server` on a free port with a fresh temp SPARESETU_RUNTIME_DIR.
     The server serves web/ on the same origin, so the pages call /api/v1 directly.
  2. Seeds the catalogue (cluster, part) straight into the JSON store layout, the same way
     tests/e2e/test_live_flow.py does, because the API has no route for them. Factory, supplier
     and stock are created over HTTP.
  3. Launches headless Chrome with the DevTools protocol and drives a minimal CDP client that is
     written with the standard library only (no websocket package):
       a. factory.html: pick the part, enter qty, submit, and see the request matched with offers.
       b. supplier.html: sign in as the supplier, see the stock listing and the incoming request.
       c. ops.html: the new request appears in the request table.
  4. Records every network call (method, URL, status) and every console error or uncaught
     exception, and fails if any step fails or if a page fell back to web/data/*.json.

Run:  python -m pytest tests/e2e/test_browser_flow.py -v
  or  python tests/e2e/test_browser_flow.py          (prints a step report)
Set SPARESETU_CHROME to override the Chrome path. Skips when Chrome is not found.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CHROME_CANDIDATES = [
    os.environ.get("SPARESETU_CHROME", ""),
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]
API = "/api/v1"
CLUSTER_ID = "C-001"
FACTORY_ID = "F-901"
SUPPLIER_ID = "S-A01"
PART = {"id": "P-001", "canonical_name": "Deep groove ball bearing 6000", "category": "bearing",
        "part_number": "6000", "aliases": ["bearing 6000", "DGBB 6000"],
        "spec": {"bore_mm": 10, "od_mm": 26, "width_mm": 8}, "unit": "nos"}


class StepFailed(AssertionError):
    pass


# --------------------------------------------------------------------------- HTTP helpers

def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _http(base: str, method: str, path: str, body=None, headers=None, raw: bytes | None = None):
    hdrs = dict(headers or {})
    data = raw
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(base + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            status, payload = resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        status, payload = exc.code, exc.read()
    text = payload.decode("utf-8")
    try:
        return status, (json.loads(text) if text else None)
    except json.JSONDecodeError:
        return status, text


def _seed_doc(root: Path, collection: str, doc: dict) -> None:
    directory = root / collection
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{doc['id']}.json").write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")


# --------------------------------------------------------------------------- minimal CDP client

class CDPError(RuntimeError):
    pass


class WebSocket:
    """Bare-bones RFC 6455 client: text frames only, enough for the DevTools protocol."""

    def __init__(self, url: str) -> None:
        m = re.match(r"ws://([^:/]+):(\d+)(/.*)", url)
        host, port, path = m.group(1), int(m.group(2)), m.group(3)
        self.sock = socket.create_connection((host, port), timeout=30)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((
            f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        ).encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(1)
            if not chunk:
                raise CDPError("websocket handshake closed")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise CDPError(f"websocket handshake failed: {head[:200]!r}")

    def _recv_exact(self, n: int) -> bytes:
        buf = b""
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise CDPError("websocket closed")
            buf += chunk
        return buf

    def send_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        header = bytearray([0x81])
        n = len(payload)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack(">H", n)
        else:
            header.append(0x80 | 127)
            header += struct.pack(">Q", n)
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + mask + masked)

    def recv_text(self) -> str:
        message = b""
        while True:
            b1, b2 = self._recv_exact(2)
            fin, opcode = b1 & 0x80, b1 & 0x0F
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._recv_exact(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._recv_exact(8))[0]
            payload = self._recv_exact(n) if n else b""
            if opcode == 0x8:
                raise CDPError("websocket closed by peer")
            if opcode in (0x9, 0xA):  # ping / pong
                continue
            message += payload
            if fin:
                return message.decode("utf-8")

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


class Page:
    """One Chrome tab. Collects network, console and exception events while the flow runs."""

    def __init__(self, ws_url: str) -> None:
        self.ws = WebSocket(ws_url)
        self._id = 0
        self._pending_events: list[dict] = []
        self.network: list[dict] = []     # {"method", "url", "status"}
        self.console_errors: list[str] = []
        self.exceptions: list[str] = []
        self._status_by_request: dict[str, dict] = {}
        for method in ("Page.enable", "Runtime.enable", "Network.enable", "Log.enable"):
            self.call(method)

    def call(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        my_id = self._id
        self.ws.send_text(json.dumps({"id": my_id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv_text())
            if msg.get("id") == my_id:
                if "error" in msg:
                    raise CDPError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            self._on_event(msg)

    def _on_event(self, msg: dict) -> None:
        method = msg.get("method")
        params = msg.get("params", {})
        if method == "Network.requestWillBeSent":
            req = params["request"]
            entry = {"method": req["method"], "url": req["url"], "status": None}
            self.network.append(entry)
            self._status_by_request[params["requestId"]] = entry
        elif method == "Network.responseReceived":
            entry = self._status_by_request.get(params["requestId"])
            if entry is not None:
                entry["status"] = params["response"]["status"]
        elif method == "Network.loadingFailed":
            entry = self._status_by_request.get(params["requestId"])
            if entry is not None and entry["status"] is None:
                entry["status"] = f"failed: {params.get('errorText', '')}"
        elif method == "Runtime.consoleAPICalled" and params.get("type") in ("error", "assert"):
            text = " ".join(str(a.get("value", a.get("description", ""))) for a in params.get("args", []))
            self.console_errors.append(text)
        elif method == "Log.entryAdded" and params["entry"].get("level") == "error":
            self.console_errors.append(f"{params['entry'].get('text', '')} {params['entry'].get('url', '')}".strip())
        elif method == "Runtime.exceptionThrown":
            d = params.get("exceptionDetails", {})
            desc = (d.get("exception") or {}).get("description") or d.get("text", "exception")
            self.exceptions.append(desc.splitlines()[0])

    def pump(self, seconds: float) -> None:
        """Read events for a while (used between steps so network/console events are captured)."""
        self.ws.sock.settimeout(0.2)
        end = time.time() + seconds
        try:
            while time.time() < end:
                try:
                    self._on_event(json.loads(self.ws.recv_text()))
                except socket.timeout:
                    continue
        finally:
            self.ws.sock.settimeout(30)

    def eval(self, expression: str, await_promise: bool = False):
        res = self.call("Runtime.evaluate", {"expression": expression, "returnByValue": True,
                                             "awaitPromise": await_promise})
        if "exceptionDetails" in res:
            raise CDPError(res["exceptionDetails"].get("text", "evaluate failed"))
        return res.get("result", {}).get("value")

    def wait_for(self, expression: str, timeout: float = 20.0, what: str = "condition"):
        end = time.time() + timeout
        last_err = None
        while time.time() < end:
            try:
                value = self.eval(expression)
                if value:
                    return value
            except CDPError as exc:
                last_err = exc
            self.pump(0.3)
        recent = [f"{n['status']} {n['method']} {n['url'].split('127.0.0.1:')[-1]}" for n in self.network[-4:]]
        alerts = self.eval("Array.from(document.querySelectorAll('[role=alert]:not([hidden])'))"
                           ".map(n => n.textContent.trim()).filter(Boolean).join(' | ')") or ""
        raise StepFailed(f"timed out after {timeout:.0f}s waiting for {what}"
                         + (f" ({last_err})" if last_err else "")
                         + f"; visible alerts: {alerts[:300]!r}; last calls: {recent}; console: {self.console_errors[-2:]}")

    def navigate(self, url: str) -> None:
        self.call("Page.navigate", {"url": url})
        self.wait_for("document.readyState === 'complete'", timeout=20, what=f"load of {url}")

    def click_at(self, selector: str) -> None:
        box = self.eval(
            "(() => { const e = document.querySelector(%s); if (!e) return null;"
            " e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();"
            " return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()" % json.dumps(selector))
        if not box:
            raise StepFailed(f"no element for click: {selector}")
        for kind in ("mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", {"type": kind, "x": box["x"], "y": box["y"],
                                                   "button": "left", "clickCount": 1})
        self.pump(0.3)

    def type_into(self, selector: str, text: str) -> None:
        self.eval(f"document.querySelector({json.dumps(selector)}).focus()")
        self.call("Input.insertText", {"text": text})
        self.pump(0.3)


# --------------------------------------------------------------------------- Chrome

def _find_chrome() -> str | None:
    for candidate in CHROME_CANDIDATES:
        if candidate and Path(candidate).exists():
            return candidate
    return shutil.which("chrome") or shutil.which("google-chrome")


class Chrome:
    def __init__(self, exe: str, profile: Path) -> None:
        self.port = _free_port()
        self.proc = subprocess.Popen([
            exe, "--headless=new", f"--remote-debugging-port={self.port}",
            f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
            "--disable-gpu", "--window-size=1280,900", "about:blank",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.base = f"http://127.0.0.1:{self.port}"
        deadline = time.time() + 30
        while True:
            try:
                with urllib.request.urlopen(self.base + "/json/version", timeout=2):
                    break
            except OSError:
                if time.time() > deadline or self.proc.poll() is not None:
                    raise StepFailed("Chrome did not expose the DevTools port")
                time.sleep(0.3)

    def new_page(self) -> Page:
        req = urllib.request.Request(self.base + "/json/new?about:blank", method="PUT")
        with urllib.request.urlopen(req, timeout=10) as resp:
            target = json.loads(resp.read().decode("utf-8"))
        return Page(target["webSocketDebuggerUrl"])

    def close(self) -> None:
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()


# --------------------------------------------------------------------------- the flow

def run_flow(log=print) -> dict:
    """Runs every step. Returns {"steps": [(name, ok, detail)], "network": [...], "console": [...]}."""
    chrome_exe = _find_chrome()
    if not chrome_exe:
        raise FileNotFoundError("Chrome not found; set SPARESETU_CHROME")

    tmp = Path(tempfile.mkdtemp(prefix="sparesetu-e2e-"))
    runtime = tmp / "runtime"
    _seed_doc(runtime, "clusters", {"id": CLUSTER_ID, "name": "MIDC Chakan", "city": "Pune",
                                    "lat": 18.76, "lng": 73.86})
    _seed_doc(runtime, "parts", PART)

    port = _free_port()
    base = f"http://127.0.0.1:{port}"
    env = dict(os.environ, SPARESETU_RUNTIME_DIR=str(runtime), SPARESETU_PORT=str(port), STORE_BACKEND="json")
    server_log = open(tmp / "server.log", "w", encoding="utf-8")
    server = subprocess.Popen([sys.executable, "-m", "backend.src.server"], cwd=str(PROJECT_ROOT),
                              env=env, stdout=server_log, stderr=subprocess.STDOUT)
    chrome = None
    steps: list[tuple[str, bool, str]] = []
    result = {"steps": steps, "network": [], "console": [], "exceptions": []}
    current = {"name": "setup"}

    def step(name: str, fn):
        current["name"] = name
        try:
            detail = fn() or ""
            steps.append((name, True, str(detail)))
            log(f"PASS  {name} {detail}")
        except Exception as exc:  # noqa: BLE001 - every failure is recorded for the report
            steps.append((name, False, f"{type(exc).__name__}: {exc}"))
            log(f"FAIL  {name}: {type(exc).__name__}: {exc}")
            raise

    try:
        # Server up.
        deadline = time.time() + 30
        while True:
            if server.poll() is not None:
                raise StepFailed(f"server exited; see {tmp / 'server.log'}")
            try:
                if _http(base, "GET", f"{API}/health")[0] == 200:
                    break
            except OSError:
                pass
            if time.time() > deadline:
                raise StepFailed("server did not become healthy")
            time.sleep(0.2)

        # Setup over HTTP (not part of the browser flow): factory, supplier with stock.
        st, _ = _http(base, "POST", f"{API}/factories", {
            "id": FACTORY_ID, "name": "Buyer Alpha Auto", "cluster_id": CLUSTER_ID, "lat": 18.74,
            "lng": 73.85, "nic_code": "29100", "downtime_cost_per_hour_inr": 50000.0})
        assert st == 201, f"factory seed failed: {st}"
        st, _ = _http(base, "POST", f"{API}/suppliers", {
            "id": SUPPLIER_ID, "name": "Chakan Bearing Dealer", "kind": "dealer", "cluster_id": CLUSTER_ID,
            "lat": 18.78, "lng": 73.88, "verified": True, "reliability_score": 0.8, "avg_dispatch_hours": 12})
        assert st == 201, f"supplier seed failed: {st}"
        st, body = _http(base, "POST", f"{API}/stock/import?supplier_id={SUPPLIER_ID}",
                         raw=b"name,qty,unit\nDeep groove ball bearing 6000,2,nos\n",
                         headers={"Content-Type": "text/csv", "X-Consent": "true"})
        assert st == 200, f"stock seed failed: {st} {body}"

        chrome = Chrome(chrome_exe, tmp / "chrome-profile")
        page = chrome.new_page()
        request_id: list[str] = []
        network_before_ops: list[dict] = []

        # ---- (a) factory submits a request
        def factory_submit():
            page.navigate(f"{base}/factory.html")
            page.wait_for("document.querySelector('#factory-select option[value]') !== null", what="factory list")
            # The factory picker starts empty; the user chooses their factory from the list.
            page.eval("(() => { const s = document.querySelector('#factory-select');"
                      " s.value = '%s'; s.dispatchEvent(new Event('change', {bubbles: true})); })()" % FACTORY_ID)
            page.wait_for("document.querySelector('#factory-select').value === '%s'" % FACTORY_ID,
                          what="factory selected")
            page.type_into("#part-search", "bearing 6000")
            page.wait_for("document.querySelectorAll('#part-suggestions li').length > 0", what="part suggestions")
            page.click_at("#part-suggestions li")
            page.wait_for("!document.querySelector('#part-selected').textContent.includes('No part chosen')",
                          what="part selected")
            page.type_into("#qty", "2")
            page.eval("document.querySelector('[data-urgency=\"line_down\"]').click()")
            page.eval("""(() => { const el = document.querySelector('#stopped-at');
                const d = new Date(Date.now() - 5 * 60000);
                const p = n => String(n).padStart(2, '0');
                const v = `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
                el.dispatchEvent(new Event('input', {bubbles: true})); })()""")
            # Consent is required before a request is created: tick the box, then submit.
            page.click_at("#request-form input[name=consent]")
            page.click_at("#submit-btn")
            page.wait_for("!document.querySelector('#panel-tracker').hidden", what="tracker opened")
            page.wait_for("!!document.querySelector('#tracker-status [data-status=\"matched\"]')",
                          timeout=20, what="tracker shows matched")
            st_, rows = _http(base, "GET", f"{API}/requests?factory_id={FACTORY_ID}")
            assert st_ == 200, rows
            items = rows.get("requests", [])
            assert items, "no request stored for the factory"
            req = items[0]
            request_id.append(req["id"])
            assert req["status"] == "matched", f"stored status {req['status']}"
            st_, detail = _http(base, "GET", f"{API}/requests/{req['id']}")
            assert st_ == 200 and detail["offers"], "matched request has no offers"
            return f"id={req['id']} status=matched offers={len(detail['offers'])}"
        step("1 factory submits request -> matched with offers", factory_submit)

        # ---- (b) supplier sees stock and the request
        def supplier_check():
            page.navigate(f"{base}/supplier.html")
            page.wait_for("!document.querySelector('#setup').hidden", what="supplier setup form")
            page.type_into("input[name=supplier_id]", SUPPLIER_ID)
            page.click_at("#setup-form button[type=submit]")
            page.wait_for("!document.querySelector('#supplier-tabs').hidden", what="supplier portal open")
            page.click_at("#tab-health")
            page.wait_for("document.querySelectorAll('#health-body tr').length > 0", what="stock listed")
            stock_rows = page.eval("document.querySelectorAll('#health-body tr').length")
            page.click_at("#tab-requests")
            page.wait_for("document.querySelectorAll('#requests-list > *').length > 0", timeout=20,
                          what="incoming request card")
            text = page.eval("document.querySelector('#requests-list').innerText")
            cards = page.eval("document.querySelectorAll('#requests-list > *').length")
            assert request_id and request_id[0] in text or "Deep groove" in text, "request not shown to supplier"
            return f"stock_rows={stock_rows} incoming_cards={cards}"
        step("2 supplier lists stock and sees the request", supplier_check)

        # ---- (c) ops table shows the request
        def ops_check():
            network_before_ops.extend(page.network)
            page.navigate(f"{base}/ops.html")
            page.wait_for("document.querySelectorAll('#req-tbody tr').length > 0", timeout=25,
                          what="ops request table rows")
            found = page.wait_for(
                "document.querySelector('#req-tbody').innerText.includes(%s) || "
                "document.querySelector('#req-tbody').innerText.includes('Deep groove')"
                % json.dumps(request_id[0]), timeout=25, what="new request in ops table")
            rows = page.eval("document.querySelectorAll('#req-tbody tr').length")
            return f"rows={rows} contains_new_request={bool(found)}"
        step("3 ops table shows the new request", ops_check)

        result["network"] = page.network
        result["console"] = page.console_errors
        result["exceptions"] = page.exceptions
        # Step 4 covers the two pages this flow owns (factory, supplier): every data call must be live.
        live_pages_fallback = [n for n in network_before_ops if "/data/" in n["url"]]
        if live_pages_fallback:
            steps.append(("4 factory and supplier use only the live API", False,
                          f"{len(live_pages_fallback)} calls to web/data, first {live_pages_fallback[0]['url']}"))
        else:
            steps.append(("4 factory and supplier use only the live API", True, "0 calls to web/data"))
        # Step 5 covers ops.js (owned elsewhere): it also reads bundled snapshots for its data checks.
        ops_fallback = [n for n in page.network[len(network_before_ops):] if "/data/" in n["url"]]
        if ops_fallback:
            names = sorted({n["url"].rsplit("/", 1)[-1] for n in ops_fallback})
            steps.append(("5 ops uses only the live API", False,
                          f"{len(ops_fallback)} calls to web/data ({', '.join(names)})"))
        else:
            steps.append(("5 ops uses only the live API", True, "0 calls to web/data"))
        if page.exceptions:
            steps.append(("6 no uncaught exceptions", False, page.exceptions[0]))
        else:
            steps.append(("6 no uncaught exceptions", True, "0"))
        return result
    finally:
        if chrome is not None:
            chrome.close()
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
        server_log.close()


def test_browser_flow():
    import pytest

    if _find_chrome() is None:
        pytest.skip("Chrome not found; set SPARESETU_CHROME")
    result = run_flow(log=lambda *_: None)
    failed = [s for s in result["steps"] if not s[1]]
    assert not failed, failed


if __name__ == "__main__":
    if _find_chrome() is None:
        sys.exit("Chrome not found; set SPARESETU_CHROME")
    try:
        out = run_flow()
    except Exception as exc:  # noqa: BLE001
        print(f"ABORTED: {exc}")
        sys.exit(1)
    print(f"\nnetwork calls: {len(out['network'])}")
    for n in out["network"]:
        print(f"  {n['status']}  {n['method']} {n['url']}")
    print(f"console errors: {len(out['console'])}")
    for c in out["console"]:
        print(f"  {c}")
    print(f"uncaught exceptions: {len(out['exceptions'])}")
    failed = [s for s in out["steps"] if not s[1]]
    print(f"steps: {len(out['steps']) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)
