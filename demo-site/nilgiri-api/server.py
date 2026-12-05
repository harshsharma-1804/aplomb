"""Nilgiri Health Insurance policy API (fictional, for the demo): the "insurer's system" Aplomb verifies callers against.

    POST /verify  {"policy_number": "...", "mobile": "..."}  -> {"verified": true, "policy_number": "NH-204518"}
    POST /policy  {"policy_number": "NH-204518"}              -> {"found": true, "name": ..., 18 policy fields}

Answers are compared the way people say them: "NH 204518", "nh-204518" or just "204518"; "+91 98765 43210" or
"9876543210". /policy never returns the date of birth, email or mobile (the same fields Relay's demo keeps back).
Standard library only. Data: customers.csv (the same 12 policyholders as Relay's Nilgiri demo).
"""

from __future__ import annotations

import csv
import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DATA = Path(__file__).with_name("customers.csv")
SHARED = {  # CSV column -> response field
    "Name": "name", "Member ID": "member_id", "City": "city", "Plan": "plan", "Policy Type": "policy_type",
    "Sum Insured": "sum_insured", "Balance Sum Insured": "balance_sum_insured", "No Claim Bonus": "no_claim_bonus",
    "Policy Status": "policy_status", "Policy Start": "policy_start", "Policy End": "policy_end",
    "Annual Premium": "annual_premium", "Premium Status": "premium_status", "Covered Members": "covered_members",
    "Waiting Periods": "waiting_periods", "Claims": "claims", "Benefits Used": "benefits_used", "Nominee": "nominee",
}


def policy_key(value: object) -> str:
    text = re.sub(r"[^A-Z0-9]", "", str(value or "").upper())
    return text if text.startswith("NH") else "NH" + text if text.isdigit() else text


def mobile_key(value: object) -> str:
    return re.sub(r"\D", "", str(value or ""))[-10:]


with DATA.open(newline="", encoding="utf-8") as f:
    RECORDS = {policy_key(row["Policy Number"]): row for row in csv.DictReader(f)}


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:  # noqa: N802
        self._send(200, {"ok": True, "policies": len(RECORDS)}) if self.path == "/health" else self._send(404, {"error": "Not found"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 65536)) or b"{}")
        except ValueError:
            return self._send(400, {"error": "Send JSON"})
        record = RECORDS.get(policy_key(body.get("policy_number")))
        if self.path == "/verify":
            ok = bool(record and mobile_key(body.get("mobile")) and mobile_key(body.get("mobile")) == mobile_key(record["Mobile"]))
            return self._send(200, {"verified": ok, "policy_number": record["Policy Number"] if ok else ""})
        if self.path == "/policy":
            if not record:
                return self._send(200, {"found": False})
            return self._send(200, {"found": True, "policy_number": record["Policy Number"],
                                    **{field: record[column] for column, field in SHARED.items()}})
        self._send(404, {"error": "Not found"})

    def log_message(self, fmt: str, *args) -> None:  # one line per request, without the body (it holds personal data)
        print(f"{self.command} {self.path} -> {args[1] if len(args) > 1 else ''}", flush=True)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    print(f"Nilgiri policy API on :{port} with {len(RECORDS)} policies", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
