# Generate the three architecture SVGs using only the Python standard library.
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
T = json.loads((HERE / "cplus.json").read_text(encoding="utf-8"))
COLORS = {
    "neutral": ("#F5F7FA", T["line"]),
    "app": (T["app"], "#2F7957"),
    "db": (T["db"], "#376DB5"),
    "tx": (T["tx"], "#7356B3"),
    "file": ("#FFFFFF", T["line"]),
}


def tag(parent, name, **attrs):
    return ET.SubElement(parent, name, {k.replace("_", "-"): str(v) for k, v in attrs.items()})


def box(group, rect, fill, border="none", radius=None):
    x, y, w, h = rect
    tag(group, "rect", x=x, y=y, width=w, height=h, fill=fill, stroke=border,
        stroke_width=T["border"], rx=T["radius"] if radius is None else radius)


def label(group, x, y, value, size, width, bg, bold=False, center=False, color=None):
    tag(group, "text", x=x, y=y, font_family=T["sans"], font_size=size,
        font_weight=700 if bold else 400, fill=color or T["ink"],
        text_anchor="middle" if center else "start", data_width=width, data_bg=bg).text = value


def port(rect, side):
    x, y, w, h = rect
    if ":" in side:
        edge, offset = side.split(":")
        return (x if edge == "L" else x+w, y+int(offset))
    return {"L": (x, y+h//2), "R": (x+w, y+h//2), "T": (x+w//2, y),
            "B": (x+w//2, y+h)}[side]


def connector(group, points, dashed=False):
    tag(group, "polyline", points=" ".join(f"{x},{y}" for x, y in points), fill="none",
        stroke=T["line"], stroke_width=T["connector"], data_kind="edge",
        stroke_dasharray="10 7" if dashed else "none", marker_end="url(#arrow)")


def render(model, target):
    width, height = model["size"]
    root = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width=str(width),
                      height=str(height), viewBox=f"0 0 {width} {height}", role="img",
                      **{"aria-labelledby": "title description"})
    tag(root, "title", id="title").text = model["title"]
    tag(root, "desc", id="description").text = model["description"]
    marker = tag(tag(root, "defs"), "marker", id="arrow", markerWidth=T["arrow"],
                 markerHeight=12, refX=13, refY=6, orient="auto", markerUnits="userSpaceOnUse")
    tag(marker, "path", d="M0 0 L13 6 L0 12 Z", fill=T["line"])
    box(root, (0, 0, width, height), T["bg"], radius=0)
    box(root, (0, 0, width, 9), T["brand"], radius=0)
    label(root, 40, 65, model["title"], T["title"], width-80, T["bg"], True, color=T["brand"])
    label(root, 41, 111, model["subtitle"], 25, width-82, T["bg"], color=T["sub"])
    for key, (title, role, rect) in model["regions"].items():
        group = tag(root, "g", id=key, data_region=role)
        fill = {"app": "#F2FAF5", "db": "#F1F6FE"}.get(role, "#F5F7FA")
        box(group, rect, fill, "#687C8C")
        label(group, rect[0]+20, rect[1]+39, title, T["small"], rect[2]-40, fill, True, color=T["brand"])
    nodes = model["nodes"]
    for source, start, dest, end, style, meaning, bends in model["edges"]:
        group = tag(root, "g", id=f"{source}-to-{dest}", data_source=source, data_target=dest)
        tag(group, "title").text = meaning
        connector(group, [port(nodes[source][2], start), *bends, port(nodes[dest][2], end)], style == "dash")
    for key, (region, role, rect, title, *lines) in nodes.items():
        group = tag(root, "g", id=key, data_owner=region)
        fill, stroke = COLORS[role]
        box(group, rect, fill, stroke)
        if key in ("detail", "note"):
            group[0].set("stroke-dasharray", "8 6")
        x, y, w, h = rect
        cx = x+w//2
        baseline = y + (h-34*len(lines))//2 + 8
        label(group, cx, baseline, title, T["header"], w-26, fill, True, True, T["brand"])
        for row, text in enumerate(lines, 1):
            label(group, cx, baseline+34*row, text, 23, w-25, fill, center=True, color=T["sub"])
    for j, text in enumerate(model["legend"]):
        x = 46 + j*(width//2)
        connector(tag(root, "g", id=f"legend-{j}"), [(x, height-42), (x+64, height-42)], j == 1)
        label(root, x+83, height-34, text, T["small"], width//2-145, T["bg"], color=T["sub"])
    ET.indent(root)
    target.write_bytes(ET.tostring(root, encoding="utf-8", xml_declaration=True)+b"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Directory for the three generated SVG files")
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    for source in sorted(HERE.glob("*-architecture.json")):
        render(json.loads(source.read_text(encoding="utf-8")), output / source.with_suffix(".svg").name)
