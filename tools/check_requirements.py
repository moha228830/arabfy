"""Checks docs/spec/requirements.yaml (generated from the spec by
tools/requirements/generate.ts): it parses, ids are well formed and unique, every
criterion has a milestone m0..m39, a text, and at least one test path.

Whether the file matches the spec is checked by tools/gates/requirements.gate.ts.
Usage: python tools/check_requirements.py [path]"""
import re
import sys

import yaml

DEFAULT_PATH = "docs/spec/requirements.yaml"
ID_RE = re.compile(r"[A-Z]+-\d+")
MILESTONE_RE = re.compile(r"m(?:[0-9]|[1-3][0-9])")


def check(reqs: object) -> list[str]:
    if not isinstance(reqs, list) or not reqs:
        return ["the file must be a non-empty list of criteria"]
    errors = []
    seen = set()
    for req in reqs:
        if not isinstance(req, dict):
            errors.append(f"entry is not a mapping: {req!r}")
            continue
        rid = req.get("id", "")
        if not isinstance(rid, str) or not ID_RE.fullmatch(rid):
            errors.append(f"bad id: {rid!r}")
        if rid in seen:
            errors.append(f"duplicate id: {rid}")
        seen.add(rid)
        milestone = req.get("milestone", "")
        if not isinstance(milestone, str) or not MILESTONE_RE.fullmatch(milestone):
            errors.append(f"{rid}: milestone must be m0..m39, got {milestone!r}")
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            errors.append(f"{rid}: missing text")
        tests = req.get("tests")
        if not isinstance(tests, list) or not tests:
            errors.append(f"{rid}: needs at least one test path")
        else:
            for test in tests:
                if not isinstance(test, str) or not test.endswith(".ts"):
                    errors.append(f"{rid}: bad test path {test!r}")
    return errors


def main() -> int:
    path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PATH
    with open(path, encoding="utf-8") as f:
        reqs = yaml.safe_load(f)
    errors = check(reqs)
    for e in errors:
        print(f"ERROR {e}")
    count = len(reqs) if isinstance(reqs, list) else 0
    print(f"{count} criteria, {len(errors)} errors")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
