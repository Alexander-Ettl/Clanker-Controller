#!/usr/bin/env python3
"""
Single-instance Linux XDG GlobalShortcuts portal helper for Clanker Controller (VOICE-01).
Uses system gi.repository.Gio (no pip/npm deps), holds one persistent D-Bus connection,
relays Activated/Deactivated to the most recently focused Clanker editor Unix socket,
and writes status JSON for Settings > Voice.
"""
import argparse
import fcntl
import glob
import json
import os
import signal
import socket
import sys
import time

APP_ID = "dev.clanker.Controller"
SHORTCUT_ID = "dictate"
HELPER_VERSION = 1
PORTAL_BUS = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
PORTAL_IFACE = "org.freedesktop.portal.GlobalShortcuts"
REGISTRY_IFACE = "org.freedesktop.host.portal.Registry"
REQUEST_IFACE = "org.freedesktop.portal.Request"


def runtime_dir():
    d = os.environ.get("XDG_RUNTIME_DIR")
    return d if d and os.path.isdir(d) else "/tmp"


def status_path():
    return os.path.join(runtime_dir(), f"clanker-shortcuts-{os.getuid()}.json")


def lock_path():
    return os.path.join(runtime_dir(), f"clanker-shortcuts-{os.getuid()}.lock")


def write_status(state, **extra):
    payload = {
        "v": HELPER_VERSION,
        "pid": os.getpid(),
        "state": state,
        "appId": APP_ID,
        "updatedAt": int(time.time() * 1000),
        **extra,
    }
    target = status_path()
    tmp = f"{target}.tmp.{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f)
        os.replace(tmp, target)
    except OSError:
        pass


def newest_window_socket():
    pattern = os.path.join(runtime_dir(), f"clanker-dictate-{os.getuid()}-*.sock")
    candidates = []
    for p in glob.glob(pattern):
        try:
            candidates.append((os.path.getmtime(p), p))
        except OSError:
            continue
    candidates.sort(reverse=True)
    return [p for _, p in candidates]


def send_socket_line(sock_path, line):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(1.5)
    try:
        s.connect(sock_path)
        s.sendall((line + "\n").encode("utf-8"))
        return True
    except OSError:
        return False
    finally:
        try:
            s.close()
        except OSError:
            pass


def relay_edge(line, sticky=None):
    targets = [sticky] if sticky else newest_window_socket()
    for p in targets:
        if p and send_socket_line(p, line):
            return p
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--trigger", default="")
    parser.add_argument("--configure", action="store_true")
    args = parser.parse_args()

    if not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        write_status("unavailable", reason="no-session-bus")
        return 0

    try:
        import gi  # noqa: F401
        from gi.repository import Gio, GLib
    except Exception:
        write_status("unavailable", reason="python-gi-missing")
        return 0

    lock_fd = open(lock_path(), "w", encoding="utf-8")
    try:
        fcntl.flock(lock_fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as exc:
        write_status("unavailable", reason="no-session-bus", detail=str(exc))
        return 0

    try:
        has_owner = bus.call_sync(
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "NameHasOwner",
            GLib.Variant("(s)", (PORTAL_BUS,)),
            GLib.VariantType("(b)"),
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        ).unpack()[0]
    except Exception:
        has_owner = False
    if not has_owner:
        write_status("unavailable", reason="no-portal")
        return 0

    # Check GlobalShortcuts interface version.
    try:
        ver_var = bus.call_sync(
            PORTAL_BUS,
            PORTAL_PATH,
            "org.freedesktop.DBus.Properties",
            "Get",
            GLib.Variant("(ss)", (PORTAL_IFACE, "version")),
            GLib.VariantType("(v)"),
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        ).unpack()[0]
        portal_version = int(ver_var)
    except Exception:
        write_status("unavailable", reason="no-interface")
        return 0

    # Register host app ID (xdg-desktop-portal >= 1.19.4 / required >= 1.21.0).
    try:
        bus.call_sync(
            PORTAL_BUS,
            PORTAL_PATH,
            REGISTRY_IFACE,
            "Register",
            GLib.Variant("(sa{sv})", (APP_ID, {})),
            None,
            Gio.DBusCallFlags.NONE,
            3000,
            None,
        )
    except Exception as exc:
        msg = str(exc)
        if "UnknownMethod" not in msg and "UnknownInterface" not in msg:
            if "App info not found" in msg or "desktop" in msg.lower():
                write_status("error", reason="desktop-entry-missing", portalVersion=portal_version, detail=msg)
                return 0

    loop = GLib.MainLoop()
    sender_slug = bus.get_unique_name().lstrip(":").replace(".", "_")
    seq = [0]
    session_handle = [None]
    state_info = {"trigger": "", "release": "unknown", "pressed": False, "pressed_at": 0.0, "sticky": None, "idle_ticks": 0}

    def next_token(prefix):
        seq[0] += 1
        return f"clanker_{prefix}_{os.getpid()}_{seq[0]}"

    def call_portal_request(method, params, on_response):
        token = next_token(method.lower())
        req_path = f"/org/freedesktop/portal/desktop/request/{sender_slug}/{token}"
        sub_id = [0]

        def handle_resp(_conn, _sender, _path, _iface, _sig, parameters):
            if sub_id[0]:
                bus.signal_unsubscribe(sub_id[0])
                sub_id[0] = 0
            code, results = parameters.unpack()
            on_response(int(code), results or {})

        sub_id[0] = bus.signal_subscribe(
            PORTAL_BUS, REQUEST_IFACE, "Response", req_path, None, Gio.DBusSignalFlags.NONE, handle_resp
        )
        try:
            bus.call_sync(PORTAL_BUS, PORTAL_PATH, PORTAL_IFACE, method, params(token), None, Gio.DBusCallFlags.NONE, 5000, None)
        except Exception as exc:
            if sub_id[0]:
                bus.signal_unsubscribe(sub_id[0])
            msg = str(exc)
            reason = "app-id-rejected" if "app id" in msg.lower() or "not_allowed" in msg.lower() else "portal-error"
            write_status("error", reason=reason, portalVersion=portal_version, detail=msg)
            loop.quit()

    def parse_trigger(results):
        shortcuts = results.get("shortcuts") or []
        for item in shortcuts:
            if isinstance(item, (list, tuple)) and len(item) >= 2 and item[0] == SHORTCUT_ID:
                info = item[1] if isinstance(item[1], dict) else {}
                return str(info.get("trigger_description") or "")
        return ""

    def on_bind_response(code, results):
        if code == 1:
            write_status("cancelled", reason="cancelled", portalVersion=portal_version)
            loop.quit()
            return
        if code != 0:
            write_status("error", reason="bind-failed", portalVersion=portal_version)
            loop.quit()
            return
        trigger = parse_trigger(results)
        state_info["trigger"] = trigger
        write_status("active" if trigger else "unbound", portalVersion=portal_version, trigger=trigger, release=state_info["release"])
        if args.configure and portal_version >= 2 and session_handle[0]:
            try:
                bus.call_sync(
                    PORTAL_BUS,
                    PORTAL_PATH,
                    PORTAL_IFACE,
                    "ConfigureShortcuts",
                    GLib.Variant("(osa{sv})", (session_handle[0], "", {})),
                    None,
                    Gio.DBusCallFlags.NONE,
                    3000,
                    None,
                )
            except Exception:
                pass

    def on_create_session(code, results):
        if code != 0 or not results.get("session_handle"):
            write_status("error", reason="session-failed", portalVersion=portal_version)
            loop.quit()
            return
        session_handle[0] = str(results["session_handle"])
        opts = {"description": GLib.Variant("s", "Dictate in Clanker Controller")}
        if args.trigger:
            opts["preferred_trigger"] = GLib.Variant("s", args.trigger)

        def build_bind(token):
            return GLib.Variant(
                "(oa(sa{sv})sa{sv})",
                (session_handle[0], [(SHORTCUT_ID, opts)], "", {"handle_token": GLib.Variant("s", token)}),
            )

        call_portal_request("BindShortcuts", build_bind, on_bind_response)

    def on_activated(_conn, _sender, _path, _iface, _sig, parameters):
        sh, sid, _ts, _opts = parameters.unpack()
        if sh != session_handle[0] or sid != SHORTCUT_ID:
            return
        now_t = time.monotonic()
        if state_info["pressed"]:
            # If the compositor never sends Deactivated (e.g. GNOME), allow a fresh press after 400ms.
            if state_info["release"] == "unknown" and now_t - state_info["pressed_at"] > 0.4:
                state_info["pressed"] = False
            else:
                return
        state_info["pressed"] = True
        state_info["pressed_at"] = now_t
        state_info["sticky"] = relay_edge("down portal")

    def on_deactivated(_conn, _sender, _path, _iface, _sig, parameters):
        sh, sid, _ts, _opts = parameters.unpack()
        if sh != session_handle[0] or sid != SHORTCUT_ID:
            return
        if state_info["release"] != "seen":
            state_info["release"] = "seen"
            write_status("active" if state_info["trigger"] else "unbound", portalVersion=portal_version, trigger=state_info["trigger"], release="seen")
        state_info["pressed"] = False
        relay_edge("up portal", sticky=state_info["sticky"])
        state_info["sticky"] = None

    def on_shortcuts_changed(_conn, _sender, _path, _iface, _sig, parameters):
        sh, shortcuts = parameters.unpack()
        if sh != session_handle[0]:
            return
        trigger = parse_trigger({"shortcuts": shortcuts})
        state_info["trigger"] = trigger
        write_status("active" if trigger else "unbound", portalVersion=portal_version, trigger=trigger, release=state_info["release"])

    bus.signal_subscribe(PORTAL_BUS, PORTAL_IFACE, "Activated", PORTAL_PATH, None, Gio.DBusSignalFlags.NONE, on_activated)
    bus.signal_subscribe(PORTAL_BUS, PORTAL_IFACE, "Deactivated", PORTAL_PATH, None, Gio.DBusSignalFlags.NONE, on_deactivated)
    bus.signal_subscribe(PORTAL_BUS, PORTAL_IFACE, "ShortcutsChanged", PORTAL_PATH, None, Gio.DBusSignalFlags.NONE, on_shortcuts_changed)

    def idle_check():
        if newest_window_socket():
            state_info["idle_ticks"] = 0
        else:
            state_info["idle_ticks"] += 1
            if state_info["idle_ticks"] >= 10:  # ~5 min with no Clanker editor windows
                loop.quit()
                return False
        return True

    GLib.timeout_add_seconds(30, idle_check)
    signal.signal(signal.SIGTERM, lambda *_: loop.quit())
    signal.signal(signal.SIGINT, lambda *_: loop.quit())

    write_status("binding", portalVersion=portal_version)

    def build_create(token):
        return GLib.Variant("(a{sv})", ({"handle_token": GLib.Variant("s", token), "session_handle_token": GLib.Variant("s", next_token("session"))},))

    call_portal_request("CreateSession", build_create, on_create_session)
    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
