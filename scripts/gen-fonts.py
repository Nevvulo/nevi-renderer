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
import unicodedata
import urllib.request

from fontTools.ttLib import TTFont

EMOJI_ONLY: set = set()
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("FONT_CACHE", "/tmp/nevi-font-cache")
API = "https://api.fontsource.org/v1/fonts/"

GEIST = [
    ("Geist-Regular.ttf", 400),
    ("Geist-Medium.ttf", 500),
    ("Geist-SemiBold.ttf", 600),
    ("Geist-Bold.ttf", 700),
]

NOTO_SANS_FULL = "https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@NotoSans-v2.013/fonts/NotoSans/hinted/ttf/NotoSans-{w}.ttf"
NOTO_SANS_MONO = "https://cdn.jsdelivr.net/gh/notofonts/notofonts.github.io@NotoSansMono-v2.014/fonts/NotoSansMono/unhinted/ttf/NotoSansMono-{w}.ttf"

# CJK symbol blocks that fontsource's "japanese", "korean" and "chinese-*" files leave out:
# halfwidth katakana (ﾉ ｡ ﾟ ･ in kaomoji), sesame dots ﹅ ﹆, vertical and small forms, enclosed
# and squared CJK (㊗ ㍿), halfwidth Hangul.
# The renderer draws a grapheme cluster from one face, and only from a face whose range claims
# every codepoint in it, so the halfwidth sound marks (ﾞ ﾟ, which extend the cluster before
# them: ﾊﾟ, and ･ﾟ in kaomoji) are claimed by every slice that has them, and the first slice
# picked is one that has both, with as many kana as possible.
KANA_MARKS = {0xFF9E, 0xFF9F}
GENERIC_SUBSETS = {"latin", "latin-ext", "cyrillic", "cyrillic-ext", "greek", "greek-ext", "vietnamese"}
CJK_SYMBOLS = [
    (0x3000, 0x303F),  # CJK Symbols and Punctuation
    (0x3200, 0x33FF),  # Enclosed CJK Letters and Months, CJK Compatibility
    (0xFE10, 0xFE1F),  # Vertical Forms
    (0xFE30, 0xFE6F),  # CJK Compatibility Forms, Small Form Variants
    (0xFF00, 0xFFEF),  # Halfwidth and Fullwidth Forms
]
BOX_DRAWING = [(0x2500, 0x259F)]  # Box drawing and block elements: ─ │ ╭ ╯ █ ░

# Order matters: a font only serves codepoints that no font before it covers.
# (fontsource id, family name, weights), or ("url", family, {weight: url}) for fonts that
# fontsource only publishes in subsets too small for the job, or ("slices", [fontsource ids],
# only) for a block that fontsource only ships inside the numbered unicode-range slices of
# CJK families (see pick_slices).
# Either of the first two may end with `only`, a list of (first, last) codepoint ranges: the
# face then claims nothing outside them, so a font added for one block cannot shadow anything
# that a later font draws better.
CHAIN = [
    ("noto-sans", "Noto Sans", [400, 700]),
    # The full Noto Sans file covers rare Latin, Greek and Cyrillic letters that fontsource's
    # subsets leave out. (Generic combining marks are stripped from card text: see sanitize.ts.)
    ("url", "Noto Sans Full", {400: NOTO_SANS_FULL.format(w="Regular"), 700: NOTO_SANS_FULL.format(w="Bold")}),
    ("noto-sans-jp", "Noto Sans JP", [400, 700]),
    ("noto-sans-kr", "Noto Sans KR", [400, 700]),
    ("noto-sans-sc", "Noto Sans SC", [400, 700]),
    ("noto-sans-tc", "Noto Sans TC", [400, 700]),
    # Every CJK family scatters these across many numbered slices; a few small ones cover them.
    ("slices", ["noto-sans-sc", "noto-sans-hk", "noto-sans-tc", "noto-sans-jp", "noto-sans-kr"], CJK_SYMBOLS),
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
    ("noto-sans-oriya", "Noto Sans Oriya", [400, 700]),
    ("noto-serif-tibetan", "Noto Serif Tibetan", [400, 700]),  # fontsource has no Noto Sans Tibetan
    ("noto-sans-syriac", "Noto Sans Syriac", [400, 700]),
    ("noto-sans-thaana", "Noto Sans Thaana", [400, 700]),
    ("noto-sans-nko", "Noto Sans NKo", [400]),
    ("noto-sans-adlam", "Noto Sans Adlam", [400, 700]),
    ("noto-sans-ol-chiki", "Noto Sans Ol Chiki", [400, 700]),
    ("noto-sans-meetei-mayek", "Noto Sans Meetei Mayek", [400, 700]),
    ("noto-sans-chakma", "Noto Sans Chakma", [400]),
    ("noto-sans-limbu", "Noto Sans Limbu", [400]),
    ("noto-sans-syloti-nagri", "Noto Sans Syloti Nagri", [400]),
    ("noto-sans-javanese", "Noto Sans Javanese", [400, 700]),
    ("noto-sans-sundanese", "Noto Sans Sundanese", [400, 700]),
    ("noto-sans-balinese", "Noto Sans Balinese", [400, 700]),
    ("noto-sans-batak", "Noto Sans Batak", [400]),
    ("noto-sans-buginese", "Noto Sans Buginese", [400]),
    ("noto-sans-tagalog", "Noto Sans Tagalog", [400]),
    ("noto-sans-tagbanwa", "Noto Sans Tagbanwa", [400]),
    ("noto-sans-lepcha", "Noto Sans Lepcha", [400]),
    ("noto-sans-tai-le", "Noto Sans Tai Le", [400]),
    ("noto-sans-new-tai-lue", "Noto Sans New Tai Lue", [400, 700]),
    ("noto-sans-tai-tham", "Noto Sans Tai Tham", [400, 700], [(0x1A20, 0x1AAF)]),  # leaves its ∙ to Symbols 2
    ("noto-sans-tai-viet", "Noto Sans Tai Viet", [400]),
    ("noto-sans-cham", "Noto Sans Cham", [400, 700]),
    ("noto-sans-kayah-li", "Noto Sans Kayah Li", [400, 700]),
    ("noto-sans-yi", "Noto Sans Yi", [400]),
    ("noto-sans-lisu", "Noto Sans Lisu", [400, 700]),
    ("noto-sans-vai", "Noto Sans Vai", [400]),
    ("noto-sans-bamum", "Noto Sans Bamum", [400, 700]),
    ("noto-sans-medefaidrin", "Noto Sans Medefaidrin", [400, 700]),
    ("noto-sans-osage", "Noto Sans Osage", [400]),
    ("noto-sans-coptic", "Noto Sans Coptic", [400]),
    # Historic scripts that names borrow as decoration (𓆩 𓆪 𐭩 𐙚 𐔌 𑁍 ...). All small but Egyptian
    # (about 1 MB), which is only fetched for a name that has a hieroglyph in it.
    ("noto-sans-egyptian-hieroglyphs", "Noto Sans Egyptian Hieroglyphs", [400]),
    ("noto-sans-brahmi", "Noto Sans Brahmi", [400]),
    ("noto-sans-old-italic", "Noto Sans Old Italic", [400]),
    ("noto-sans-gothic", "Noto Sans Gothic", [400]),
    ("noto-sans-imperial-aramaic", "Noto Sans Imperial Aramaic", [400]),
    ("noto-sans-inscriptional-pahlavi", "Noto Sans Inscriptional Pahlavi", [400]),
    ("noto-sans-inscriptional-parthian", "Noto Sans Inscriptional Parthian", [400]),
    ("noto-sans-old-turkic", "Noto Sans Old Turkic", [400]),
    ("noto-sans-caucasian-albanian", "Noto Sans Caucasian Albanian", [400]),
    ("noto-sans-elbasan", "Noto Sans Elbasan", [400]),
    ("noto-sans-meroitic", "Noto Sans Meroitic", [400]),
    ("noto-sans-linear-a", "Noto Sans Linear A", [400]),
    ("noto-sans-linear-b", "Noto Sans Linear B", [400]),
    ("noto-sans-phoenician", "Noto Sans Phoenician", [400]),
    ("noto-sans-avestan", "Noto Sans Avestan", [400]),
    # Box drawing (─ │ ╭ ╯) and block elements, from a monospace font so lines join up.
    ("url", "Noto Sans Mono", {400: NOTO_SANS_MONO.format(w="Regular"), 700: NOTO_SANS_MONO.format(w="Bold")}, BOX_DRAWING),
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


def in_ranges(ranges) -> set:
    return {cp for a, b in ranges for cp in range(a, b + 1)}


def parse_unicode_range(text: str) -> set:
    out = set()
    for part in text.split(","):
        part = part.strip().upper().replace("U+", "")
        if part:
            a, _, b = part.partition("-")
            out |= set(range(int(a, 16), int(b or a, 16) + 1))
    return out


def pick_slices(fids: list, wanted: set, together: set = frozenset()) -> list:
    """The fewest numbered slices (greedy) whose real cmaps cover `wanted`.

    Google Fonts cuts each CJK family into ~100 slices by character frequency, so a rare block
    is scattered across them. The declared ranges only shortlist candidates; coverage is read
    from the files. Until the `together` codepoints are claimed, slices that have all of them
    win; after that, every slice that has some also claims them (see KANA_MARKS).
    Returns [(fid, family, version, slice, weights, codepoints)].
    """
    candidates = []
    for fid in fids:
        meta = json.loads(fetch(API + fid))
        version = meta["npmVersion"]
        for key, declared in meta.get("unicodeRange", {}).items():
            if not (key.startswith("[") and parse_unicode_range(declared) & wanted):
                continue
            name = key.strip("[]")
            url = f"https://cdn.jsdelivr.net/fontsource/fonts/{fid}@{version}/{name}-400-normal.ttf"
            cps = cmap(fetch(url)) & wanted
            if cps:
                candidates.append((fid, meta["family"], version, name, meta["weights"], cps))
    picked = []
    left = set(wanted)
    together = set(together) & wanted
    while left:
        best = max(candidates, key=lambda c: (bool(together & left) and together <= c[5], len(c[5] & left)), default=None)
        if best is None or not best[5] & left:
            break
        picked.append(best[:5] + ((best[5] & left) | (best[5] & together),))
        left -= best[5]
    missing = [cp for cp in sorted(left) if unicodedata.category(chr(cp)) != "Cn"]
    if missing:
        print(f"slices: no file covers {' '.join(f'{cp:04X}' for cp in missing)}", file=sys.stderr)
    return picked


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

    global EMOJI_ONLY
    EMOJI_ONLY = emoji_only_codepoints()
    covered |= EMOJI_ONLY

    faces = []  # (family, key, weight, url, ranges_index)
    ranges_table = []
    for entry in CHAIN:
        if entry[0] == "slices":
            _, fids, only = entry
            for fid, family, version, name, weights, cps in pick_slices(fids, in_ranges(only) - covered, KANA_MARKS):
                covered |= cps
                ranges_table.append(encode(to_ranges(cps)))
                idx = len(ranges_table) - 1
                for weight in (400, 700):
                    file_weight = weight if weight in weights else 400
                    url = f"https://cdn.jsdelivr.net/fontsource/fonts/{fid}@{version}/{name}-{file_weight}-normal.ttf"
                    faces.append((family, f"{fid}@{version}-{name}-{weight}", weight, url, idx))
                print(f"{family} slice {name}: {len(cps)} codepoints", file=sys.stderr)
            continue

        only = in_ranges(entry[3]) if len(entry) > 3 else None
        if entry[0] == "url":
            _, family, urls = entry[:3]
            cps = cmap(fetch(urls[400]))
            if only is not None:
                cps &= only
            fresh = cps - covered
            covered |= fresh
            if not fresh:
                continue
            ranges_table.append(encode(to_ranges(fresh)))
            idx = len(ranges_table) - 1
            for weight, url in urls.items():
                faces.append((family, f"{family.lower().replace(' ', '-')}-{weight}", weight, url, idx))
            print(f"{family}: {len(fresh)} codepoints", file=sys.stderr)
            continue

        fid, family, weights = entry[:3]
        meta = json.loads(fetch(API + fid))
        version = meta["npmVersion"]
        available = [w for w in weights if w in meta["weights"]] or [400]
        family_cover = set()
        count = 0
        files = []
        for subset in meta["subsets"]:
            url = f"https://cdn.jsdelivr.net/fontsource/fonts/{fid}@{version}/{subset}-{{w}}-normal.ttf"
            try:
                cps = cmap(fetch(url.format(w=400)))
            except Exception as e:  # noqa: BLE001
                print(f"skip {fid}/{subset}: {e}", file=sys.stderr)
                continue
            if only is not None:
                cps &= only
            files.append((subset, url, cps))
        # The script's own files claim first: some "latin" and "cyrillic-ext" files carry a few of
        # the script's letters (Hebrew alef, Thaana ha), and a letter must share a face with its
        # marks (see KANA_MARKS). Otherwise fontsource's order stands.
        files.sort(key=lambda f: f[0] in GENERIC_SUBSETS)
        for subset, url, cps in files:
            fresh = cps - covered - family_cover
            if not fresh:
                continue
            family_cover |= fresh
            count += len(fresh)
            ranges_table.append(encode(to_ranges(fresh)))
            idx = len(ranges_table) - 1
            # Bold text must still find a face: single-weight families serve 700 from the 400 file.
            for weight in (400, 700):
                file_weight = weight if weight in available else available[0]
                faces.append((family, f"{fid}@{version}-{subset}-{weight}", weight, url.format(w=file_weight), idx))
        covered |= family_cover
        print(f"{family}: {count} codepoints", file=sys.stderr)

    keys = [f[1] for f in faces]
    assert len(keys) == len(set(keys)), "duplicate face keys"

    lines = [
        "// Generated by scripts/gen-fonts.py. Do not edit.",
        "// Noto fonts (SIL Open Font License 1.1), served from jsDelivr (fontsource and notofonts).",
        "// Each face's ranges hold only the codepoints it covers that no earlier font covers, so a",
        "// face is downloaded only when a card's text needs it.",
        "",
        "export interface FallbackFace { family: string; key: string; weight: number; url: string; ranges: string }",
        "",
        f'export const GEIST_COVERAGE = "{encode(geist_coverage)}";',
        "",
        "const R: readonly string[] = [",
        *[f'  "{r}",' for r in ranges_table],
        "];",
        "",
        "export const FALLBACK_FACES: ReadonlyArray<FallbackFace> = [",
        *[f'  {{ family: "{f}", key: "{k}", weight: {w}, url: "{u}", ranges: R[{i}]! }},' for f, k, w, u, i in faces],
        "];",
    ]
    with open(os.path.join(ROOT, "src", "fonts", "fallback-manifest.ts"), "w") as f:
        f.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
