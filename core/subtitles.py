"""ASS builders: karaoke subtitles (active-word effects), manual subtitle lines, title line and text layers."""
from pathlib import Path

HEAD = """[Script Info]
ScriptType: v4.00+
PlayResX: {w}
PlayResY: {h}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
{styles}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

EFFECTS = ("color", "pop", "box", "glow", "bounce", "reveal")


def _ass_color(hex_color: str, alpha: int = 0) -> str:
    h = (hex_color or "#FFFFFF").lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    h = (h + "000000")[:6]
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def _ts(t: float) -> str:
    t = max(0.0, t)
    cs_total = int(round(t * 100))
    h, rem = divmod(cs_total, 360000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _clean(w: str) -> str:
    return str(w).replace("{", "(").replace("}", ")").replace("\\", "/").strip()


def _style(name, font, size, primary, secondary, outline_c, back_c, bold, italic, border_style, outline, shadow,
           align=5, margin=0):
    return (f"Style: {name},{font},{size},{primary},{secondary},{outline_c},{back_c},{-1 if bold else 0},"
            f"{-1 if italic else 0},0,0,100,100,0,0,{border_style},{outline:.1f},{shadow:.1f},{align},"
            f"{margin},{margin},0,1")


# ---------------------------------------------------------------- words

def words_in_range(transcript: dict, start: float, end: float) -> list:
    out = []
    for seg in (transcript or {}).get("segments", []):
        if seg["end"] < start or seg["start"] > end:
            continue
        ws = seg.get("words") or []
        if not ws:  # segment without word timing → spread evenly
            toks = seg["text"].split()
            if not toks:
                continue
            step = (seg["end"] - seg["start"]) / len(toks)
            ws = [{"w": t, "s": seg["start"] + i * step, "e": seg["start"] + (i + 1) * step}
                  for i, t in enumerate(toks)]
        for w in ws:
            if w["s"] >= start - 0.05 and w["e"] <= end + 0.3:
                out.append({"w": w["w"], "s": w["s"] - start, "e": w["e"] - start})
    return out


def words_from_lines(lines: list, start: float, end: float) -> list:
    """Manual subtitle lines [{s, e, text}] (absolute seconds) → clip-relative words.
    Inside a line the time is shared by word length, so long words stay on screen longer."""
    out = []
    for li, ln in enumerate(sorted(lines or [], key=lambda x: float(x.get("s", 0)))):
        s, e = float(ln.get("s", 0)), float(ln.get("e", 0))
        toks = [t for t in str(ln.get("text", "")).split() if _clean(t)]
        if not toks or e <= s or e < start or s > end:
            continue
        total = sum(len(t) + 2 for t in toks)
        t = s
        for tok in toks:
            d = (e - s) * (len(tok) + 2) / total
            if t >= start - 0.05 and t + d <= end + 0.3:
                out.append({"w": tok, "s": t - start, "e": t + d - start, "ln": li})
            t += d
    return out


def lines_from_words(words: list, per: int = 4) -> list:
    """Absolute-time words → editable lines of ~`per` words (break on pauses and sentence ends)."""
    lines, cur = [], []
    for i, w in enumerate(words):
        cur.append(w)
        nxt = words[i + 1] if i + 1 < len(words) else None
        end_sentence = str(w["w"]).rstrip()[-1:] in ".!?…"
        gap = nxt is not None and nxt["s"] - w["e"] > 0.6
        if len(cur) >= per or end_sentence or gap or nxt is None:
            lines.append({"s": round(cur[0]["s"], 2), "e": round(cur[-1]["e"], 2),
                          "text": " ".join(str(x["w"]).strip() for x in cur)})
            cur = []
    return lines


def remap_words(words: list, mapper) -> list:
    """Shift clip-relative words through a time mapper (silence cut). A word that falls into a removed gap keeps
    its place in the phrase (zero length: shown, never highlighted)."""
    out = []
    for w in words:
        s, e = mapper(w["s"]), mapper(w["e"])
        if s is None or e is None:
            continue
        out.append(dict(w, s=s, e=max(s, e)))
    return out


# ---------------------------------------------------------------- karaoke subtitles

def _chunks(words: list, per: int) -> list:
    """Groups of up to `per` words; a new group starts on a manual line break or a pause > 0.8 s."""
    out, cur = [], []
    for w in words:
        if cur and (len(cur) >= per or w.get("ln") != cur[-1].get("ln") or w["s"] - cur[-1]["e"] > 0.8):
            out.append(cur)
            cur = []
        cur.append(w)
    if cur:
        out.append(cur)
    return out


def build_ass(words: list, style: dict, width: int, height: int, duration: float) -> str:
    font = style.get("_family") or style.get("font", "Montserrat")
    k = height / 1920
    size = int(style.get("size", 74) * k)
    col = _ass_color(style.get("color", "#FFFFFF"))
    hl = _ass_color(style.get("highlight", "#FFD43B"))
    outline = _ass_color(style.get("outline", "#000000"))
    boxc = _ass_color(style.get("box_color", "#FF3B6B"))
    ow = max(0.0, float(style.get("outline_w", 5)) * k)
    sh = max(0.0, float(style.get("shadow", 2)) * k)
    per = max(1, int(style.get("words", 3)))
    upper = bool(style.get("uppercase", True))
    italic = bool(style.get("italic", False))
    effect = style.get("effect") or ("pop" if style.get("pop", True) else "color")
    if effect not in EFFECTS:
        effect = "pop"
    y = int(float(style.get("position", 0.72)) * height)
    x = width // 2
    margin = int(width * 0.07)
    pad = max(6.0, size * 0.16)

    styles = [_style("K", font, size, col, hl, outline, "&H80000000", True, italic, 1, ow, sh, 5, margin),
              # opaque box behind the active word (BorderStyle 3 draws the box in OutlineColour)
              _style("B", font, size, hl if hl != boxc else col, hl, boxc, "&H00000000", True, italic, 3, pad, 0, 5, margin)]
    lines = []
    words = [w for w in words if _clean(w["w"])]
    chunks = _chunks(words, per)
    for ci, chunk in enumerate(chunks):
        nxt = chunks[ci + 1][0]["s"] if ci + 1 < len(chunks) else duration
        chunk_end = min(chunk[-1]["e"] + 0.35, nxt, duration)
        toks = [_clean(w["w"]).upper() if upper else _clean(w["w"]) for w in chunk]
        for wi, w in enumerate(chunk):
            st = w["s"]
            en = chunk[wi + 1]["s"] if wi + 1 < len(chunk) else chunk_end
            if en <= st:
                continue
            parts = []
            for ti, tok in enumerate(toks):
                if ti == wi:
                    if effect == "box":
                        parts.append("{\\rB\\fscx100\\fscy100\\t(0,80,\\fscx106\\fscy106)}" + tok + "{\\rK}")
                    elif effect == "glow":
                        parts.append("{\\3c" + hl + f"\\bord{ow + 5 * k:.1f}\\blur{6 * k:.1f}" + "}"
                                     + tok + "{\\rK}")
                    elif effect == "bounce":
                        parts.append("{\\c" + hl + "\\t(0,70,\\fscx108\\fscy122)\\t(70,170,\\fscx100\\fscy100)}"
                                     + tok + "{\\rK}")
                    elif effect == "pop":
                        parts.append("{\\c" + hl + "\\fscx100\\fscy100\\t(0,90,\\fscx112\\fscy112)}" + tok + "{\\rK}")
                    else:  # color / reveal
                        parts.append("{\\c" + hl + "}" + tok + "{\\rK}")
                elif effect == "reveal" and ti > wi:
                    parts.append("{\\alpha&HFF&}" + tok + "{\\rK}")
                else:
                    parts.append(tok)
            text = "{\\pos(" + f"{x},{y}" + ")}" + " ".join(parts)
            lines.append(f"Dialogue: 0,{_ts(st)},{_ts(en)},K,,0,0,0,,{text}")
    return HEAD.format(w=width, h=height, styles="\n".join(styles)) + "\n".join(lines) + "\n"


def write_ass(path: Path, words, style, width, height, duration) -> Path:
    Path(path).write_text(build_ass(words, style, width, height, duration), "utf-8-sig")
    return Path(path)


# ---------------------------------------------------------------- title line

def build_title_ass(text: str, cfg: dict, width: int, height: int, duration: float, y: int) -> str:
    """Static title line (video name / clip topic) placed in the blurred zone."""
    font = cfg.get("_family") or cfg.get("font", "Montserrat")
    size = int(float(cfg.get("size", 72)) * height / 1920)
    col = _ass_color(cfg.get("color", "#FFFFFF"))
    style = cfg.get("style", "shadow")
    if style == "box":
        border, outline, shadow = 3, max(8, size * 0.28), 0
        oc = _ass_color(cfg.get("box_color", "#000000"), 0x30)
    elif style == "outline":
        border, outline, shadow, oc = 1, max(2, size * 0.08), 0, _ass_color("#000000")
    else:
        border, outline, shadow, oc = 1, max(1, size * 0.03), max(2, size * 0.06), _ass_color("#000000", 0x40)
    margin = int(width * 0.08)
    t = _clean(text).replace("\n", " ")
    if cfg.get("uppercase"):
        t = t.upper()
    st = _style("T", font, size, col, col, oc, "&H80000000", True, False, border, outline, shadow, 5, margin)
    return (HEAD.format(w=width, h=height, styles=st) +
            f"Dialogue: 0,{_ts(0)},{_ts(duration + 1)},T,,0,0,0,,{{\\pos({width // 2},{y})}}{t}\n")


# ---------------------------------------------------------------- free text layers

TEXT_STYLES = ("outline", "box", "shadow", "glow", "plain")
TEXT_ANIMS = ("none", "fade", "pop", "slide", "type")


def build_texts_ass(texts: list, width: int, height: int, duration: float, families: dict = None) -> str:
    """Text layers [{text, x, y (0..1), size, font, color, style, box_color, outline_color, start, end, anim}]."""
    families = families or {}
    k = height / 1920
    styles, events = [], []
    for i, t in enumerate(texts or []):
        raw = str(t.get("text") or "").strip()
        if not raw:
            continue
        font = families.get(t.get("font")) or t.get("font") or "Montserrat"
        size = int(float(t.get("size", 80)) * k)
        col = _ass_color(t.get("color", "#FFFFFF"))
        oc = _ass_color(t.get("outline_color", "#000000"))
        st = t.get("style", "outline")
        if st == "box":
            styles.append(_style(f"T{i}", font, size, col, col, _ass_color(t.get("box_color", "#000000"), 0x10),
                                 "&H00000000", True, bool(t.get("italic")), 3, max(10.0, size * 0.22), 0, 5))
        elif st == "shadow":
            styles.append(_style(f"T{i}", font, size, col, col, _ass_color("#000000", 0x60), _ass_color("#000000", 0x40),
                                 True, bool(t.get("italic")), 1, max(1.0, size * 0.02), max(3.0, size * 0.07), 5))
        elif st == "plain":
            styles.append(_style(f"T{i}", font, size, col, col, oc, "&H00000000", True, bool(t.get("italic")), 1, 0, 0, 5))
        else:  # outline / glow
            styles.append(_style(f"T{i}", font, size, col, col, oc, "&H80000000", True, bool(t.get("italic")), 1,
                                 max(2.0, size * 0.075), 0, 5))
        body = _clean(raw).replace("\r", "")
        if t.get("uppercase"):
            body = body.upper()
        body = body.replace("\n", "\\N")
        x, y = int(float(t.get("x", 0.5)) * width), int(float(t.get("y", 0.2)) * height)
        s = max(0.0, float(t.get("start", 0) or 0))
        e = float(t.get("end") or 0)
        e = duration if e <= s or e > duration else e
        tags = ""
        if st == "glow":
            tags += "\\3c" + _ass_color(t.get("box_color", "#3B82F6")) + f"\\bord{max(3, size * 0.09):.1f}\\blur{10 * k:.1f}"
        anim = t.get("anim", "fade")
        if anim == "fade":
            tags += "\\fad(250,250)"
        elif anim == "pop":
            tags += "\\fad(120,200)\\fscx40\\fscy40\\t(0,180,\\fscx112\\fscy112)\\t(180,280,\\fscx100\\fscy100)"
        elif anim == "slide":
            dy = int(height * 0.05)
            events.append(f"Dialogue: 1,{_ts(s)},{_ts(e)},T{i},,0,0,0,,"
                          f"{{\\move({x},{y + dy},{x},{y},0,260)\\fad(200,200){tags}}}{body}")
            continue
        elif anim == "type" and " " in body:
            ws = body.split(" ")
            step = min(0.18, max(0.06, 1.2 / len(ws)))
            for j in range(len(ws)):
                a, b = s + j * step, (s + (j + 1) * step) if j + 1 < len(ws) else e
                if a >= e:
                    break
                shown = " ".join(ws[:j + 1]) + ("{\\alpha&HFF&} " + " ".join(ws[j + 1:]) if j + 1 < len(ws) else "")
                events.append(f"Dialogue: 1,{_ts(a)},{_ts(min(b, e))},T{i},,0,0,0,,{{\\pos({x},{y}){tags}}}{shown}")
            continue
        events.append(f"Dialogue: 1,{_ts(s)},{_ts(e)},T{i},,0,0,0,,{{\\pos({x},{y}){tags}}}{body}")
    if not events:
        return ""
    return HEAD.format(w=width, h=height, styles="\n".join(styles)) + "\n".join(events) + "\n"
