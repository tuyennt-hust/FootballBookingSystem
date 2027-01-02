"""Render the logical and physical models with the shared C+ palette."""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


T = load(HERE.parent / "architecture" / "cplus.json")
MODEL = load(HERE / "schema.json")


def tag(parent, name, **attrs):
    return ET.SubElement(parent, name, {k.replace("_", "-"): str(v) for k, v in attrs.items()})


def box(g, x, y, w, h, fill, stroke="none", radius=0):
    tag(g, "rect", x=x, y=y, width=w, height=h, rx=radius,
        fill=fill, stroke=stroke, stroke_width=T["border"])


def text(g, x, y, s, size, cap, bold=False, bg="#FFFFFF", anchor="start"):
    tag(g, "text", x=x, y=y, font_family=T["sans"], font_size=size,
        font_weight=700 if bold else 400, text_anchor=anchor,
        fill=T["brand"] if bold else T["sub"], data_bg=bg, data_width=cap).text = s


def table(root, name, rect, physical):
    x, y, w, h = rect
    item = MODEL["tables"][name]
    g = tag(root, "g", id=name, data_table=name)
    fill = T["app" if name == "dat_san" else "tx" if name == "chi_tiet_dich_vu" else "db"]
    box(g, x, y, w, h, "white", T["line"], T["radius"])
    box(g, x+2, y+2, w-4, 56 if physical else 84, fill, radius=7)
    if not physical:
        for i, (field, offset, size) in enumerate([
                ("label", 36, 28), (None, 69, 22), ("identity", 122, 22), ("attributes", 158, 22)]):
            text(g, x+w//2, y+offset, item[field] if field else name,
                 size, w-18, i in (0, 2), fill if i < 2 else T["bg"], "middle")
        return
    text(g, x+14, y+39, name, 27, w-28, True, fill)
    for i, (column, typ, flags, required) in enumerate(item["rows"]):
        cy = y+80+i*40
        row = tag(g, "g", id=name+"-"+column, data_column=column)
        if i:
            tag(row, "line", x1=x+10, x2=x+w-10, y1=cy-20, y2=cy-20, stroke="#D1DCE5")
        if flags:
            text(row, x+8, cy+8, flags, 24, 90, True)
        inset = 64 if not flags else 102 if len(flags) > 3 else 66
        text(row, x+inset, cy+8, column, 24, 316-inset)
        text(row, x+320, cy+8, typ, 24, 150)
        text(row, x+w-8, cy+8, "NN" if required else "–", 24, 36, required, anchor="end")


def relationship(root, link, route, rects, physical):
    parent, pk, child, fk, many = link
    g = tag(root, "g", id=child+"-via-"+fk, data_parent=parent, data_child=child,
            data_pk=pk, data_fk=fk)
    ends = []
    for name, column, side in [(parent, pk, route[0]), (child, fk, route[1])]:
        x, y, w, h = rects[name]
        if physical:
            row = [r[0] for r in MODEL["tables"][name]["rows"]].index(column)
            cy = y+80+40*row
        else:
            cy = y+h//2
        cx = x+w//2+int(side[1:] or 0)
        ends.append({"L": (x, cy), "R": (x+w, cy), "T": (cx, y), "B": (cx, y+h)}[side[0]])
    (x, y), (u, v) = ends
    # A lane is a fixed x or y coordinate shared by two consecutive bends.
    bends = []
    if len(route) == 3:
        axis, lane = route[2]
        bends = [(lane, y), (lane, v)] if axis == "x" else [(x, lane), (u, lane)]
    elif len(route) > 3:
        bends = route[2:]
    points = [ends[0], *bends, ends[1]]
    tag(g, "polyline", points=" ".join(f"{a},{b}" for a, b in points),
        stroke=T["line"], stroke_width=T["connector"], fill="none", data_kind="edge")
    for (a, b), port, label in zip(ends, route, ["1", many]):
        dx, dy, anchor = {"L": (-8, -9, "end"), "R": (8, -9, "start"),
                          "T": (10, -14, "start"), "B": (10, 30, "start")}[port[0]]
        text(g, a+dx, b+dy, label, 24 if physical else 22, 56, True, anchor=anchor)


def render(layout, path, physical):
    w, h = layout["size"]
    title = "Physical Database Schema" if physical else "Logical Data Model"
    root = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", width=str(w), height=str(h),
                      viewBox=f"0 0 {w} {h}", role="img", **{"aria-labelledby": "title description"})
    tag(root, "title", id="title").text = title
    tag(root, "desc", id="description").text = layout["description"]
    box(root, 0, 0, w, h, T["bg"])
    box(root, 0, 0, w, 9, T["brand"])
    text(root, 36, 68, title, T["title"], w-72, True)
    text(root, 36, 114, layout["subtitle"], 24, w-72)
    rects = {}
    for name, (x, y) in layout["positions"].items():
        height = 60+40*len(MODEL["tables"][name]["rows"]) if physical else 184
        rects[name] = (x, y, layout["width"], height)
        table(root, name, rects[name], physical)
    for link in MODEL["links"]:
        relationship(root, link, layout["routes"][link[2]+"."+link[3]], rects, physical)
    for x, y, width, heading, *lines in layout["notes"]:
        group = tag(root, "g", id="note-"+str(x)+"-"+str(y))
        text(group, x, y, heading, 25, width, True)
        for i, line in enumerate(lines, 1):
            text(group, x, y+i*33, line, 24 if physical else 22, width)
    ET.indent(root)
    path.write_bytes(ET.tostring(root, encoding="utf-8", xml_declaration=True)+b"\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    for kind in ("logical-data-model", "physical-database-schema"):
        render(load(HERE / (kind+".json")), output / (kind+".svg"), kind.startswith("physical"))
