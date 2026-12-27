"""Bring a fresh RomM to the state the parity check reads: a first user, the library scanned, and a
client token with the scopes Grout and Argosy ask for. Prints the token.

Adapted from Grout's test/e2e/romm/provision.py (MIT, github.com/rommapp/grout): everything goes
through RomM's own API, and the scan through its REST task endpoint.
"""

import os
import sys
import time

import requests

URL = os.environ.get("ROMM_URL", "http://127.0.0.1:8080")
USER, PASSWORD = "parity", "parity-password"
SCOPES = [
    "me.read", "platforms.read", "roms.read", "collections.read", "firmware.read",
    "assets.read", "assets.write", "devices.read", "devices.write",
]


def check(response: requests.Response) -> requests.Response:
    if not response.ok:
        raise RuntimeError(f"{response.request.method} {response.url}: {response.status_code} {response.text[:500]}")
    return response


def main() -> int:
    session = requests.Session()
    heartbeat = check(session.get(f"{URL}/api/heartbeat", timeout=30)).json()
    csrf = session.cookies.get("romm_csrftoken", "")
    if heartbeat.get("SYSTEM", {}).get("SHOW_SETUP_WIZARD"):
        check(session.post(
            f"{URL}/api/users",
            json={"username": USER, "password": PASSWORD, "email": f"{USER}@example.invalid", "role": "admin"},
            headers={"X-CSRFToken": csrf}, timeout=30,
        ))

    # Basic auth with no session skips RomM's CSRF check, so these go without cookies.
    api = requests.Session()
    auth = (USER, PASSWORD)
    # No metadata sources: the library is made up, and the check must not depend on a third party.
    task = check(api.post(f"{URL}/api/tasks/scan", auth=auth, json={"platforms": [], "type": "quick", "apis": []}, timeout=30)).json()
    for _ in range(120):
        status = check(api.get(f"{URL}/api/tasks/{task['task_id']}", auth=auth, timeout=30)).json()["status"]
        if status in ("finished", "failed", "stopped", "canceled"):
            break
        time.sleep(1)
    if status != "finished":
        raise RuntimeError(f"scan ended {status}")

    platforms = check(api.get(f"{URL}/api/platforms", auth=auth, timeout=30)).json()
    print(f"scanned {len(platforms)} platforms", file=sys.stderr)
    if not platforms:
        return 1
    token = check(api.post(f"{URL}/api/client-tokens", auth=(USER, PASSWORD), json={"name": "parity", "scopes": SCOPES}, timeout=30)).json()
    print(token["raw_token"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
