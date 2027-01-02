"""Render the sequence diagrams with the shared C+ palette."""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


T = load(HERE.parent / "architecture" / "cplus.json")
MODEL = load(HERE / "sequences.json")


def tag(parent, name, **attrs):
    return ET.SubElement(parent, name, {k.replace("_", "-"): str(v) for k, v in attrs.items()})


def box(g, x, y, w, h, fill, stroke="none", radius=0):
    tag(g, "rect", x=x, y=y, width=w, height=h, rx=radius,
        fill=fill, stroke=stroke, stroke_width=T["border"])


def text(g, x, y, s, size, cap, bold=False, bg="#FFFFFF", anchor="start"):
    tag(g, "text", x=x, y=y, font_family=T["sans"], font_size=size,
        font_weight=700 if bold else 400, text_anchor=anchor,
        fill=T["brand"] if bold else T["sub"], data_bg=bg, data_width=cap).text = s


LAYOUT = load(HERE / "layout.json")


def center(group, x, y, value, size, width, bold=False, bg="#FFFFFF"):
    text(group, x, y, value, size, width, bold, bg, "middle")


def render(model, layout, path):
    concurrent = "ta" in model["lanes"]
    positions = layout["concurrent" if concurrent else "booking"]
    xs = dict(zip(model["lanes"], positions))
    width, step = layout["width"], layout["step"]
    ys = {}
    cursor = 323
    for key, sender, target, kind, label in model["events"]:
        ys[key] = cursor
        cursor += step + 29*label.count("|") + (17 if kind == "note" else 0)
    bottom = cursor-16
    height = bottom+95+38*len(model["notes"])
    root = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width=str(width), height=str(height),
                      viewBox=f"0 0 {width} {height}", role="img", **{"aria-labelledby": "title description"})
    tag(root, "title", id="title").text = model["title"]
    tag(root, "desc", id="description").text = model["subtitle"]+" "+model["notes"][1]
    defs = tag(root, "defs")
    for kind in ("call", "reply"):
        marker = tag(defs, "marker", id=kind, markerWidth=16, markerHeight=16,
                     refX=14, refY=8, orient="auto", markerUnits="userSpaceOnUse")
        tag(marker, "path", d="M1 1 L14 8 L1 15", stroke=T["line"], stroke_width=2,
            fill=T["line"] if kind == "call" else "none")
    box(root, 0, 0, width, height, T["bg"])
    box(root, 0, 0, width, 9, T["brand"])
    text(root, 34, 64, model["title"], T["title"], width-68, True)
    text(root, 35, 108, model["subtitle"], 24, width-70)
    text(root, 35, 153, "Solid arrow   /   call       Dashed arrow   /   return       Thin bar   /   request work       Wide bar   /   transaction", 22, width-70)
    if concurrent:
        text(root, 1190, 153, "Dotted bar   /   lock wait", 22, 340, True)
    for name, label in model["lanes"].items():
        g = tag(root, "g", id="lane-"+name, data_lane=name)
        x = xs[name]
        w = 210 if name in ("a", "b", "user") else 266
        fill = T["db" if name == "pg" else "app"] if name not in ("user", "a", "b") else "#F5F7FA"
        box(g, x-w//2, 184, w, 66, fill, T["line"], T["radius"])
        center(g, x, 226, label, 24, w-16, True, fill)
        tag(g, "line", x1=x, x2=x, y1=250, y2=bottom, stroke="#697D8B",
            stroke_width=2, stroke_dasharray="8 7")
    intervals = []
    for name, first, last, kind in model["bars"]:
        radius = {"request": 5, "transaction": 10, "wait": 10}[kind]
        start, end = ys[first], ys[last]
        g = tag(root, "g", id=kind+"-"+name, data_kind=kind, data_lane_id=name)
        box(g, xs[name]-radius, start, 2*radius, end-start,
            {"request": T["app"], "transaction": T["tx"], "wait": "white"}[kind], T["line"])
        if kind == "wait":
            tag(g, "line", x1=xs[name], x2=xs[name], y1=start+4, y2=end-4,
                stroke=T["wait"], stroke_width=4, stroke_dasharray="6 7")
        intervals.append((name, start, end, radius))

    def offset(name, y):
        return max([0]+[r for lane, start, end, r in intervals if name == lane and start <= y <= end])

    for key, sender, target, kind, label in model["events"]:
        g = tag(root, "g", id=key, data_source=sender, data_target=target, data_kind=kind)
        y = ys[key]
        if kind == "note":
            index = list(xs).index(sender)
            other = positions[index-1 if sender == "pg" else index+1]
            lo, hi = sorted([xs[sender], other])
            fill = T["db" if sender == "pg" else "app"]
            lines = label.split("|")
            box(g, lo+20, y-29, hi-lo-40, 18+len(lines)*29, fill, "none", 8)
            for i, value in enumerate(lines):
                center(g, (lo+hi)//2, y+3+29*i, value, 22, hi-lo-48, i == 0, fill)
            continue
        sign = 1 if xs[target] > xs[sender] else -1
        x = xs[sender]+sign*offset(sender, y)
        dest = xs[target]-sign*offset(target, y)
        tag(g, "polyline", points=f"{x},{y} {dest},{y}", stroke=T["line"], stroke_width=3,
            stroke_dasharray="10 6" if kind == "reply" else "none",
            marker_end=f"url(#{kind})", fill="none", data_kind="edge")
        mid = (x+dest)//2
        emphasis = label.startswith("HTTP") or label in ("BEGIN", "COMMIT", "ROLLBACK")
        fill = T["app"] if emphasis and layout["accent"] else "white"
        if label in ("ROLLBACK", "HTTP 409 Conflict"):
            fill = T["tx"]
        box(g, min(x, dest)+13, y-43, abs(x-dest)-26, 36, fill, radius=7)
        center(g, mid, y-16, label, 22, abs(x-dest)-30, emphasis, fill)
    for key, lane, heading, *lines in model["asides"]:
        x = xs[lane]
        right = lane != "ta"
        other = positions[positions.index(x)+(1 if right else -1)]
        mid, y = (x+other)//2, ys[key]
        w = abs(x-other)-42
        g = tag(root, "g", id="aside-"+key)
        box(g, mid-w//2, y-32, w, 60+len(lines)*31, T["tx"], radius=8)
        for i, value in enumerate([heading, *lines]):
            center(g, mid, y+5+i*31, value, 22, w-10, i == 0, T["tx"])
    for i, value in enumerate(model["notes"]):
        text(root, 35, bottom+42+i*40, value, 28 if i == 1 else 22, width-70, i == 1)
    ET.indent(root)
    path.write_bytes(ET.tostring(root, encoding="utf-8", xml_declaration=True)+b"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    for key, model in MODEL.items():
        render(model, LAYOUT, output / (key+".svg"))
