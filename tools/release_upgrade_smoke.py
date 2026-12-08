#!/usr/bin/env python3
"""Check that the optimized APK can upgrade an offline JNotes 1.13.0 install."""

import argparse
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET


PACKAGE = "com.plainnotes.android"
APP_DATA = f"/data/user/0/{PACKAGE}"
FOLDER_NAME = "JNotesUpgradeFixture"
FOLDER = f"/sdcard/Documents/{FOLDER_NAME}"
TITLE = "JNotes upgrade fixture"
BODY = "Baseline note body"
EDIT = "-unsynced"
REPORT = Path("smoke-results")


def adb(*args, check=True, binary=False):
    process = subprocess.run(["adb", *args], capture_output=True, timeout=90)
    if check and process.returncode:
        raise RuntimeError(f"adb {args[:3]} failed: {process.stderr.decode(errors='replace')}")
    return process.stdout if binary else process.stdout.decode(errors="replace")


def wait_for_ui(*labels):
    deadline = time.monotonic() + 35
    last_xml = ""
    while time.monotonic() < deadline:
        adb("shell", "uiautomator", "dump", "/sdcard/jnotes-upgrade-ui.xml", check=False)
        last_xml = adb("shell", "cat", "/sdcard/jnotes-upgrade-ui.xml", check=False)
        try:
            nodes = list(ET.fromstring(last_xml).iter("node"))
        except ET.ParseError:
            continue
        for label in labels:
            for node in nodes:
                if label.casefold() in (node.get("text", "").casefold(), node.get("content-desc", "").casefold()):
                    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
                    if right > left and bottom > top:
                        return label, str((left + right) // 2), str((top + bottom) // 2)
    (REPORT / "upgrade-last-ui.xml").write_text(last_xml)
    raise AssertionError(f"Expected to see one of {labels}")


def tap(*labels):
    label, x, y = wait_for_ui(*labels)
    adb("shell", "input", "tap", x, y)
    return label


def launch(*labels):
    adb("shell", "am", "start", "-W", "-n", f"{PACKAGE}/.MainActivity")
    if wait_for_ui("Got it", *labels)[0] == "Got it":
        tap("Got it")
    wait_for_ui(*labels)


def stop():
    adb("shell", "am", "force-stop", PACKAGE)


def snapshot():
    remote = f"{APP_DATA}/databases/web-sync.db"
    with tempfile.TemporaryDirectory() as temp:
        db = Path(temp, "web-sync.db")
        db.write_bytes(adb("exec-out", "cat", remote, binary=True))
        if adb("shell", "ls", f"{remote}-wal", check=False).strip():
            db.with_suffix(".db-wal").write_bytes(adb("exec-out", "cat", f"{remote}-wal", binary=True))
        with sqlite3.connect(db) as connection:
            return connection.execute("""
                SELECT records.id, records.revision, records.content, outbox.op, outbox.expected, outbox.content
                FROM records JOIN outbox USING (id)
                WHERE local_key LIKE 'note:%'
            """).fetchall()


def run(baseline, candidate):
    REPORT.mkdir(exist_ok=True)
    adb("root")
    adb("wait-for-device")
    adb("uninstall", PACKAGE, check=False)
    adb("shell", "svc", "wifi", "disable")
    adb("shell", "svc", "data", "disable")
    assert "Success" in adb("install", "--no-streaming", str(baseline))
    with tempfile.TemporaryDirectory() as temp:
        fixture = Path(temp, "upgrade-fixture.txt")
        fixture.write_text(f"Title: {TITLE}\nCreated: 2026-12-07 12:00:00\nCategory: NOTES\n\n{BODY}")
        adb("shell", "mkdir", "-p", FOLDER)
        adb("push", str(fixture), FOLDER)

    launch("Pick notes folder")
    tap("Pick notes folder")
    tap("Documents")
    tap(FOLDER_NAME)
    tap("Use this folder")
    tap("Allow")
    wait_for_ui(TITLE)
    print("Baseline opened the fixture from its Documents folder", flush=True)
    stop()

    # Enable the real outbox while offline, without storing any cloud credentials.
    package_info = adb("shell", "cmd", "package", "list", "packages", "-U", PACKAGE)
    uid = re.search(r"uid:(\d+)", package_info).group(1)
    prefs = f"{APP_DATA}/shared_prefs"
    with tempfile.TemporaryDirectory() as temp:
        file = Path(temp, "web-sync.xml")
        file.write_text('<?xml version="1.0" encoding="utf-8"?><map><boolean name="enabled" value="true" /></map>')
        adb("push", str(file), "/data/local/tmp/jnotes-upgrade-prefs.xml")
    adb("shell", f"mkdir -p {prefs} && cp /data/local/tmp/jnotes-upgrade-prefs.xml {prefs}/web-sync.xml"
        f" && chown {uid}:{uid} {prefs}/web-sync.xml && restorecon {prefs}/web-sync.xml")

    launch(TITLE)
    tap(TITLE)
    tap(BODY)
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
    adb("shell", "input", "text", EDIT)
    wait_for_ui(BODY + EDIT)
    # Leaving the editor commits the file and enqueues the sync operation.
    tap("Back")
    wait_for_ui(TITLE)
    stop()
    before = snapshot()
    assert len(before) == 1, "Baseline did not enqueue one note operation"
    _, revision, saved, _, expected, queued = before[0]
    assert revision == expected == 0
    assert json.loads(saved)["body"] == BODY + EDIT, "The baseline failed to save the offline draft"
    # Opening the note queued the first snapshot. The newer edit waits in the
    # record until that operation is acknowledged and the next one can queue.
    assert json.loads(queued)["body"] == BODY, "The baseline changed its first pending snapshot"
    print("Baseline saved the draft and queued the offline change", flush=True)

    # Android verifies that the candidate has the same signing identity.
    assert "Success" in adb("install", "-r", "--no-streaming", str(candidate))
    launch(TITLE)
    tap(TITLE)
    wait_for_ui(BODY + EDIT)
    stop()
    assert snapshot() == before, "Upgrade changed or discarded the pending note operation"
    (REPORT / "upgrade-results.json").write_text(json.dumps({
        "baseline": "1.13.0", "signed_in_place_upgrade": "pass",
        "offline_draft_readback": "pass", "pending_operation_preserved": "pass",
    }, indent=2))
    print("PASS: signed 1.13.0 upgrade preserved the readable offline draft and its pending operation", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--candidate", required=True, type=Path)
    args = parser.parse_args()
    run(args.baseline, args.candidate)
