# -*- coding: utf-8 -*-
"""
Audit selected answers on a Chaoxing quiz screenshot by detecting blue option badges
and combining with UIA RadioButton selected states.

Usage:
  python audit_quiz_pixels.py payload.json [--expected expected.json] [--out report.json]

payload.json format (can be produced by buildPixelAuditPayload in chaoxing_cua.mjs):
{
  "screenshot": "/abs/path/shot.png",
  "questions": [
    { "n": 1, "type": "single", "options": [
      {"letter": "A", "role": "RadioButton", "uiaSel": true, "sx": 152, "sy": 523},
      {"letter": "B", "role": "RadioButton", "uiaSel": false, "sx": 152, "sy": 568}
    ]}
  ]
}
--expected expected.json (optional): {"1": "A", "2": "BCD", ...} to flag mismatches.
Exit code is always 0 for inspection runs; check printed JSON summary.ok.
"""
import argparse
import json
import sys
from PIL import Image

BLUE_MIN_B = 200
BLUE_MAX_R = 130
MARGIN = 10
PATCH_RADIUS = 6


def is_blue_at(im, sx, sy):
    w, h = im.size
    if not (MARGIN <= sx < w - MARGIN and MARGIN <= sy < h - MARGIN):
        return None  # Off-screen / outside screenshot
    for dy in range(-PATCH_RADIUS, PATCH_RADIUS + 1):
        for dx in range(-PATCH_RADIUS, PATCH_RADIUS + 1):
            r, g, b = im.getpixel((sx + dx, sy + dy))
            if b >= BLUE_MIN_B and r <= BLUE_MAX_R and g >= 80:
                return True
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("payload", help="Path to payload JSON file")
    ap.add_argument("--expected", help="Optional expected answers JSON {qNum: letters}")
    ap.add_argument("--out", help="Optional output report JSON path")
    args = ap.parse_args()

    with open(args.payload, "r", encoding="utf-8") as f:
        data = json.load(f)
    im = Image.open(data["screenshot"]).convert("RGB")

    expected = None
    if args.expected:
        with open(args.expected, "r", encoding="utf-8") as f:
            expected = {str(k): str(v).upper() for k, v in json.load(f).items()}

    report = {}
    unknown_offscreen = []
    mismatches = []
    for q in data["questions"]:
        qn = str(q["n"])
        letters = []
        has_unverifiable = False
        for o in q["options"]:
            if o.get("uiaSel"):
                letters.append(o["letter"])
                continue
            blue = is_blue_at(im, int(o["sx"]), int(o["sy"]))
            if blue is True:
                letters.append(o["letter"])
            elif blue is None and o.get("role") != "RadioButton":
                # Offscreen CheckBox cannot be verified by pixels
                has_unverifiable = True
        letters_str = "".join(sorted(set(letters), key=lambda x: "ABCDEFGH".find(x)))
        report[qn] = {
            "selected": letters_str,
            "partiallyOffscreenMulti": has_unverifiable and not letters_str,
        }
        if not letters_str and has_unverifiable:
            unknown_offscreen.append(int(q["n"]))
        if expected is not None and qn in expected and not has_unverifiable:
            exp = "".join(sorted(expected[qn].upper()))
            got = "".join(sorted(letters_str))
            if exp != got:
                mismatches.append({"n": int(q["n"]), "expected": expected[qn], "got": letters_str})

    out = {
        "ok": len(mismatches) == 0,
        "mismatches": mismatches,
        "unverifiedOffscreenMulti": unknown_offscreen,
        "selections": report,
    }
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
    print(text)


if __name__ == "__main__":
    main()
