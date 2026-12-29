#!/usr/bin/env python3
"""Mints an isolated Google Colab authorized_user ADC JSON file using colab_cli's OAuth2 client.

Writes directly to the destination path (mode 0600) without touching the OS keyring, so
multiple Google accounts can authenticate and run Colab GPU sessions concurrently.
Uses automatic localhost browser callback by default (pass --remote for headless copy-paste).
"""

import json
import os
import stat
import sys
import urllib.request
import webbrowser
import wsgiref.simple_server
from importlib import resources
from urllib.parse import parse_qs

os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = "1"


def _run_browser_flow(client_config: dict):
    from google_auth_oauthlib.flow import InstalledAppFlow
    from colab_cli.auth import PUBLIC_SCOPES

    flow = InstalledAppFlow.from_client_config(client_config, PUBLIC_SCOPES)
    result = {"code": None, "error": None}

    def app(environ, start_response):
        qs = parse_qs(environ.get("QUERY_STRING", ""))
        if "code" in qs:
            result["code"] = qs["code"][0]
            start_response("200 OK", [("Content-Type", "text/html; charset=utf-8")])
            return [b"<html><body><h2>Signed in to Google Colab</h2><p>You can close this tab.</p></body></html>"]
        if "error" in qs:
            result["error"] = qs["error"][0]
            start_response("400 Bad Request", [("Content-Type", "text/html; charset=utf-8")])
            return [b"<html><body><h2>Sign-in cancelled</h2><p>Return to Clanker Controller.</p></body></html>"]
        start_response("204 No Content", [])
        return [b""]

    class QuietHandler(wsgiref.simple_server.WSGIRequestHandler):
        def log_message(self, format, *args):
            pass

    server = wsgiref.simple_server.make_server("127.0.0.1", 0, app, handler_class=QuietHandler)
    port = server.server_address[1]
    flow.redirect_uri = f"http://localhost:{port}/"
    auth_url, _ = flow.authorization_url(prompt="select_account consent", access_type="offline")
    print(f"CLANKER_COLAB_AUTH_URL {auth_url}", flush=True)
    try:
        webbrowser.open(auth_url)
    except Exception:
        pass
    server.timeout = 300
    while result["code"] is None and result["error"] is None:
        server.handle_request()
    server.server_close()
    if result["error"]:
        raise RuntimeError(f"Google sign-in failed: {result['error']}")
    flow.oauth2session.scope = None
    flow.fetch_token(code=result["code"])
    return flow.credentials


def main() -> int:
    args = [a for a in sys.argv[1:] if a != "--remote"]
    use_remote = "--remote" in sys.argv[1:]
    if len(args) < 1:
        sys.stderr.write("usage: oauth-login.py <dest-adc.json> [client-oauth-config.json] [--remote]\n")
        return 2
    dest = os.path.abspath(args[0])
    custom_cfg = args[1] if len(args) > 1 and args[1] else ""

    client_config = None
    if custom_cfg and os.path.exists(custom_cfg):
        with open(custom_cfg, "r", encoding="utf-8") as fh:
            client_config = json.load(fh)
    else:
        cfg_res = resources.files("colab_cli").joinpath("oauth_config.json")
        client_config = json.loads(cfg_res.read_text(encoding="utf-8"))

    if use_remote:
        from colab_cli.auth import _run_remote_flow
        creds = _run_remote_flow(client_config)
    else:
        creds = _run_browser_flow(client_config)

    raw = json.loads(creds.to_json())
    payload = {
        "type": "authorized_user",
        "client_id": raw.get("client_id", ""),
        "client_secret": raw.get("client_secret", ""),
        "refresh_token": raw.get("refresh_token", ""),
    }
    if not payload["refresh_token"]:
        sys.stderr.write("OAuth flow did not return a refresh_token; please retry and approve access.\n")
        return 1

    email = ""
    try:
        req = urllib.request.Request(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {creds.token}"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            email = str(json.loads(resp.read().decode("utf-8")).get("email") or "").strip()
    except Exception:
        pass

    os.makedirs(os.path.dirname(dest), mode=0o700, exist_ok=True)
    tmp = f"{dest}.tmp.{os.getpid()}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
            fh.write("\n")
        os.chmod(tmp, stat.S_IRUSR | stat.S_IWUSR)
        os.replace(tmp, dest)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    if email:
        meta_path = os.path.join(os.path.dirname(dest), "meta.json")
        with open(meta_path, "w", encoding="utf-8") as fh:
            json.dump({"email": email}, fh, indent=2)
            fh.write("\n")
    print(f"CLANKER_COLAB_LOGIN_OK {dest}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
