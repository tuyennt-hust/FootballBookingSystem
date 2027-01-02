"""Render the business diagrams with the shared C+ palette."""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


T = load(HERE.parent / "architecture" / "cplus.json")
MODEL = load(HERE / "business.json")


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


def line(group, points, directed=False):
    attrs = {"marker_end": "url(#arrow)"} if directed else {}
    tag(group, "polyline", points=" ".join(f"{x},{y}" for x, y in points),
        stroke=T["line"], stroke_width=T["connector"], fill="none", data_kind="edge", **attrs)


def use_cases(root, model, layout):
    w, h = layout["size"]
    margin = 198
    box(root, margin, 150, w-2*margin, h-234, "#FFFFFF", T["line"], 9)
    center(root, w//2, 196, "FootballBookingSystem", 26, 500, True)
    center(root, w//2, h-34, model["shared"], 22, w-60)
    for actor, (side, top, step) in layout["groups"].items():
        name, *goals = model["actors"][actor]
        ax = 96 if side == 1 else w-96
        cx = layout["inset"] if side == 1 else w-layout["inset"]
        cy = top+step*(len(goals)-1)//2
        group = tag(root, "g", id=actor, data_actor=name)
        tag(group, "circle", cx=ax, cy=cy-42, r=17, fill=T["app"], stroke=T["brand"], stroke_width=3)
        tag(group, "path", d=f"M{ax} {cy-25}v54m-31 -36h62M{ax-23} {cy+61}l23 -32 23 32",
            stroke=T["brand"], stroke_width=4, fill="none", stroke_linecap="round")
        center(group, ax, cy+97, name, 23, 183, True)
        fill = T["app" if actor in ("guest", "customer") else "db"]
        for i, goal in enumerate(goals):
            y = top+i*step
            key = f"{actor}-{i+1}"
            edge = tag(root, "g", id="link-"+key, data_source=actor, data_target=key)
            line(edge, [(ax+side*31, cy-7), (cx-side*258, y)])
            node = tag(root, "g", id=key, data_goal=actor)
            tag(node, "ellipse", cx=cx, cy=y, rx=258, ry=37, stroke=T["line"], stroke_width=2, fill=fill)
            center(node, cx, y+8, goal, 23, 479, True, fill)


def lifecycle(root, model, layout):
    marker = tag(tag(root, "defs"), "marker", id="arrow", markerWidth=16,
                 markerHeight=14, refX=15, refY=7, orient="auto", markerUnits="userSpaceOnUse")
    tag(marker, "path", d="M0 0 L15 7 L0 14 Z", fill=T["line"])
    ports = {"start": {"R": layout["start"]}}
    x, y = layout["start"]
    tag(root, "circle", id="start", cx=x-12, cy=y, r=12, fill=T["brand"])
    for key, (label, literal, *details) in model["states"].items():
        x, y = layout["states"][key]
        width = layout["width"]
        height = 88+36*len(details)
        mid = x+width//2
        ports[key] = {"L": (x, y+height//2), "R": (x+width, y+height//2),
                      "T": (mid, y), "B": (mid, y+height)}
        group = tag(root, "g", id=key, data_literal=literal)
        fill = T["app" if key in ("confirmed", "paid") else "cancel" if key == "cancelled" else "db"]
        box(group, x, y, width, height, fill, T["line"], 22)
        center(group, mid, y+48, label, 31, width-32, True, fill)
        for j, detail in enumerate(details):
            center(group, mid, y+91+j*36, detail, 23, width-24, False, fill)
    for key, (source, dest, *labels) in model["events"].items():
        a, b, x, y, *bends = layout["paths"][key]
        group = tag(root, "g", id=key, data_source=source, data_target=dest)
        line(group, [ports[source][a], *bends, ports[dest][b]], True)
        for i, label in enumerate(labels):
            center(group, x, y+i*32, label, 22, 395, i == 0)
    for i, (heading, *lines) in enumerate(model["notes"]):
        x, y, width = layout["notes"][i]
        group = tag(root, "g", id=f"rule-{i+1}")
        tag(group, "line", x1=x, y1=y, x2=x+width, y2=y, stroke=T["brand"], stroke_width=3)
        text(group, x, y+44, heading, 25, width, True)
        for j, value in enumerate(lines):
            text(group, x, y+88+j*33, value, 22, width)


def render(model, layout, path):
    w, h = layout["size"]
    root = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width=str(w), height=str(h),
                      viewBox=f"0 0 {w} {h}", role="img", **{"aria-labelledby": "title description"})
    tag(root, "title", id="title").text = model["title"]
    tag(root, "desc", id="description").text = model["subtitle"]
    box(root, 0, 0, w, h, T["bg"])
    box(root, 0, 0, w, 9, T["brand"])
    text(root, 36, 68, model["title"], T["title"], w-72, True)
    text(root, 36, 114, model["subtitle"], 24, w-72)
    (use_cases if "actors" in model else lifecycle)(root, model, layout)
    ET.indent(root)
    path.write_bytes(ET.tostring(root, encoding="utf-8", xml_declaration=True)+b"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    for key, model in MODEL.items():
        render(model, LAYOUT[key], output / (key+".svg"))
