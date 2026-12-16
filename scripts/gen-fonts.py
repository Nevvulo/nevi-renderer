#!/usr/bin/env python3
"""
Regenerates the font modules under src/fonts/.

    pip install fonttools
    python3 scripts/gen-fonts.py

1. Embeds the Geist TTFs in fonts/ as base64 (src/fonts/geist-data.ts), so the library
   never needs the network or the filesystem to draw Latin text.
2. Builds the lazy fallback chain (src/fonts/fallback-manifest.ts). Each fallback face is
   given a unicodeRange of only the codepoints that it covers AND that no earlier font in
   the chain covers (Geist first). Takumi only downloads a fallback when the text being
   rendered contains one of those codepoints, so Latin cards never fetch anything and a
   Japanese name pulls in Noto Sans JP alone, not every CJK font.

Coverage is read from the real font files (their cmap), not from fontsource's declared
unicode-range metadata, which is wrong for several families (e.g. Noto Sans Math).
"""

import base64
import io
import json
import os
import sys
import urllib.request

from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("FONT_CACHE", "/tmp/nevi-font-cache")
API = "https://api.fontsource.org/v1/fonts/"

GEIST = [
    ("Geist-Regular.ttf", 400),
    ("Geist-Medium.ttf", 500),
    ("Geist-SemiBold.ttf", 600),
    ("Geist-Bold.ttf", 700),
]

# Order matters: a font only serves codepoints that no font before it covers.
# (fontsource id, family name, weights)
CHAIN = [
    ("noto-sans", "Noto Sans", [400, 700]),
    ("noto-sans-jp", "Noto Sans JP", [400, 700]),
    ("noto-sans-kr", "Noto Sans KR", [400, 700]),
    ("noto-sans-sc", "Noto Sans SC", [400, 700]),
    ("noto-sans-tc", "Noto Sans TC", [400, 700]),
    ("noto-sans-arabic", "Noto Sans Arabic", [400, 700]),
    ("noto-sans-hebrew", "Noto Sans Hebrew", [400, 700]),
    ("noto-sans-thai", "Noto Sans Thai", [400, 700]),
    ("noto-sans-lao", "Noto Sans Lao", [400, 700]),
    ("noto-sans-khmer", "Noto Sans Khmer", [400, 700]),
    ("noto-sans-myanmar", "Noto Sans Myanmar", [400, 700]),
    ("noto-sans-devanagari", "Noto Sans Devanagari", [400, 700]),
    ("noto-sans-bengali", "Noto Sans Bengali", [400, 700]),
    ("noto-sans-gurmukhi", "Noto Sans Gurmukhi", [400, 700]),
    ("noto-sans-gujarati", "Noto Sans Gujarati", [400, 700]),
    ("noto-sans-tamil", "Noto Sans Tamil", [400, 700]),
    ("noto-sans-telugu", "Noto Sans Telugu", [400, 700]),
    ("noto-sans-kannada", "Noto Sans Kannada", [400, 700]),
    ("noto-sans-malayalam", "Noto Sans Malayalam", [400, 700]),
    ("noto-sans-sinhala", "Noto Sans Sinhala", [400, 700]),
    ("noto-sans-georgian", "Noto Sans Georgian", [400, 700]),
    ("noto-sans-armenian", "Noto Sans Armenian", [400, 700]),
    ("noto-sans-ethiopic", "Noto Sans Ethiopic", [400, 700]),
    ("noto-sans-canadian-aboriginal", "Noto Sans Canadian Aboriginal", [400, 700]),
    ("noto-sans-cherokee", "Noto Sans Cherokee", [400, 700]),
    ("noto-sans-mongolian", "Noto Sans Mongolian", [400]),
    ("noto-sans-tifinagh", "Noto Sans Tifinagh", [400]),
    ("noto-sans-runic", "Noto Sans Runic", [400]),
    ("noto-sans-ogham", "Noto Sans Ogham", [400]),
    # Symbol and math fonts go last: they carry stray letters of other scripts with no shaping
    # tables (Noto Sans Math has Arabic), which must not shadow the real script fonts.
    ("noto-sans-symbols", "Noto Sans Symbols", [400, 700]),
    ("noto-sans-symbols-2", "Noto Sans Symbols 2", [400]),
    ("noto-sans-math", "Noto Sans Math", [400]),
]


def emoji_only_codepoints() -> set:
    """Codepoints that only ever appear inside emoji, which the renderer draws as images.

    A fallback font must never be downloaded because of them (a ZWJ inside an emoji would
    otherwise pull in a Devanagari subset). Uses the JS engine's Unicode property tables so it
    matches what the renderer's emoji detection sees.
    """
    import subprocess
    js = (
        "const out=[];for(let c=0x20;c<=0x10ffff;c++){if(c>=0xd800&&c<=0xdfff)continue;"
        "if(/\\p{Emoji_Presentation}|\\p{Emoji_Modifier}|\\p{Regional_Indicator}/u.test(String.fromCodePoint(c)))out.push(c)}"
        "console.log(out.join(','))"
    )
    res = subprocess.run(["bun", "-e", js], capture_output=True, text=True, check=True)
    cps = {int(x) for x in res.stdout.strip().split(",") if x}
    cps |= {0x200C, 0x200D, 0x20E3}
    cps |= set(range(0xFE00, 0xFE10))
    cps |= set(range(0xE0020, 0xE0080))
    cps |= set(range(0xE0100, 0xE01F0))
    return cps


def fetch(url: str) -> bytes:
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, url.replace("/", "_").replace(":", "_"))
    if os.path.exists(path):
        with open(path, "rb") as f:
            return f.read()
    req = urllib.request.Request(url, headers={"User-Agent": "nevi-renderer-font-gen"})
    with urllib.request.urlopen(req, timeout=60) as res:
        data = res.read()
    with open(path, "wb") as f:
        f.write(data)
    return data


def cmap(data: bytes) -> set:
    font = TTFont(io.BytesIO(data), lazy=True)
    best = font.getBestCmap() or {}
    # Ignore controls and whitespace: they never need a fallback.
    return {cp for cp in best if cp > 0x20 and cp not in (0xA0, 0xAD, 0x200B, 0xFEFF)}


def to_ranges(cps: set) -> list:
    out = []
    for cp in sorted(cps):
        if out and cp == out[-1][1] + 1:
            out[-1][1] = cp
        else:
            out.append([cp, cp])
    return out


def encode(ranges: list) -> str:
    # Compact: hex start, optional "-hex end", comma separated.
    return ",".join(f"{a:x}" if a == b else f"{a:x}-{b:x}" for a, b in ranges)


def main() -> None:
    covered = set()
    geist_lines = []
    for file, weight in GEIST:
        with open(os.path.join(ROOT, "fonts", file), "rb") as f:
            data = f.read()
        covered |= cmap(data)
        geist_lines.append(
            f'  {{ weight: {weight}, base64: "{base64.b64encode(data).decode()}" }},'
        )
    geist_coverage = to_ranges(covered)

    with open(os.path.join(ROOT, "src", "fonts", "geist-data.ts"), "w") as f:
        f.write(
            "// Generated by scripts/gen-fonts.py. Do not edit.\n"
            "// Geist 1.3.1 (SIL Open Font License 1.1, see fonts/OFL.txt).\n"
            "export const GEIST_FACES: ReadonlyArray<{ weight: number; base64: string }> = [\n"
            + "\n".join(geist_lines)
            + "\n];\n"
        )

    covered |= emoji_only_codepoints()

    entries = []
    for fid, family, weights in CHAIN:
        meta = json.loads(fetch(API + fid))
        version = meta["npmVersion"]
        faces = []
        family_cover = set()
        for subset in meta["subsets"]:
            url = f"https://cdn.jsdelivr.net/fontsource/fonts/{fid}@{version}/{subset}-400-normal.ttf"
            try:
                cps = cmap(fetch(url))
            except Exception as e:  # noqa: BLE001
                print(f"skip {fid}/{subset}: {e}", file=sys.stderr)
                continue
            fresh = cps - covered - family_cover
            if not fresh:
                continue
            family_cover |= fresh
            faces.append({"subset": subset, "ranges": encode(to_ranges(fresh)), "count": len(fresh)})
        covered |= family_cover
        if not faces:
            print(f"{family}: nothing new, dropped", file=sys.stderr)
            continue
        available = [w for w in weights if w in meta["weights"]]
        entries.append({"id": fid, "family": family, "version": version, "weights": available, "faces": faces})
        print(f"{family}: {sum(x['count'] for x in faces)} codepoints in {len(faces)} subsets", file=sys.stderr)

    lines = [
        "// Generated by scripts/gen-fonts.py. Do not edit.",
        "// Noto fonts (SIL Open Font License 1.1), served by the fontsource CDN on jsDelivr.",
        "// `ranges` holds only the codepoints this face covers that no earlier font covers.",
        "",
        "export interface FallbackFace { subset: string; ranges: string }",
        "export interface FallbackFamily { id: string; family: string; version: string; weights: number[]; faces: FallbackFace[] }",
        "",
        f'export const GEIST_COVERAGE = "{encode(geist_coverage)}";',
        "",
        "export const FALLBACK_FAMILIES: ReadonlyArray<FallbackFamily> = [",
    ]
    for e in entries:
        faces = ", ".join(f'{{ subset: "{x["subset"]}", ranges: "{x["ranges"]}" }}' for x in e["faces"])
        lines.append(
            f'  {{ id: "{e["id"]}", family: "{e["family"]}", version: "{e["version"]}", weights: {json.dumps(e["weights"])}, faces: [{faces}] }},'
        )
    lines.append("];")
    with open(os.path.join(ROOT, "src", "fonts", "fallback-manifest.ts"), "w") as f:
        f.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
