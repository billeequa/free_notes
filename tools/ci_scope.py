"""Conservative CI scope classifier: unknown and shared paths run both suites."""
import os
import subprocess
import sys

def classify(paths):
    android = web = False
    for path in paths:
        if path.startswith(("docs/", "releases/")) or path in ("README.md", "LICENSE"):
            # Release metadata is consumed by the Android publisher, not the web build.
            if path.startswith("releases/"):
                android = True
            continue
        if path.startswith("web/") and path not in ("web/src/reading.ts",):
            web = True
        elif path.startswith("app/") and not path.endswith("/ReadingRecord.kt"):
            android = True
        elif path.startswith(("gradle/", "gradlew", "build.gradle", "settings.gradle", "gradle.properties")):
            android = True
        else:
            # Includes protocol, backend, config, tools, workflow files and unknown paths.
            android = web = True
    return android, web

def main():
    base = os.environ.get("CI_BASE_SHA", "")
    head = os.environ.get("CI_HEAD_SHA", "HEAD")
    try:
        if not base or set(base) == {"0"} or os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
            raise ValueError("No reliable base commit (or manual run)")
        # Disable rename detection: a move must classify BOTH old and new paths.
        paths = subprocess.check_output(
            ["git", "diff", "--no-renames", "--name-only", "-z", base, head, "--"]
        ).decode("utf-8").split("\0")
        android, web = classify(filter(None, paths))
    except (subprocess.CalledProcessError, UnicodeError, ValueError, OSError) as exc:
        print(f"Running both suites: {exc}", file=sys.stderr)
        android = web = True
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"android={str(android).lower()}", file=output)
        print(f"web={str(web).lower()}", file=output)

if __name__ == "__main__":
    main()
