"""Checks docs/spec/requirements.yaml: it parses, ids are unique and well formed,
and every acceptance criterion names the test that proves it."""
import re
import sys

import yaml

PATH = "docs/spec/requirements.yaml"
REQUIRED_AC_FIELDS = ("id", "given", "when", "then", "test")


def main() -> int:
    with open(PATH, encoding="utf-8") as f:
        reqs = yaml.safe_load(f)

    errors = []
    seen = set()
    ac_count = 0
    for req in reqs:
        rid = req.get("id", "")
        if not re.fullmatch(r"REQ-\d{3}", rid):
            errors.append(f"bad requirement id: {rid!r}")
        if rid in seen:
            errors.append(f"duplicate id: {rid}")
        seen.add(rid)
        if not req.get("title"):
            errors.append(f"{rid}: missing title")
        acs = req.get("acceptance") or []
        if not acs:
            errors.append(f"{rid}: no acceptance criteria")
        for ac in acs:
            ac_count += 1
            aid = ac.get("id", "")
            if not re.fullmatch(rf"AC-{rid[4:]}-\d+", aid):
                errors.append(f"{rid}: bad acceptance id {aid!r}")
            if aid in seen:
                errors.append(f"duplicate id: {aid}")
            seen.add(aid)
            for field in REQUIRED_AC_FIELDS:
                if not ac.get(field):
                    errors.append(f"{aid}: missing {field}")

    for e in errors:
        print(f"ERROR {e}")
    print(f"{len(reqs)} requirements, {ac_count} acceptance criteria, {len(errors)} errors")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
