"""Build all engineering diagrams offline or compare them with the checked-in SVGs."""
import argparse
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

SOURCE = Path(__file__).resolve().parent
GROUPS = {
    "architecture": ("system-architecture", "backend-architecture", "deployment-architecture"),
    "database": ("logical-data-model", "physical-database-schema"),
    "business": ("system-use-cases", "booking-lifecycle", "invoice-payment-lifecycle"),
    "sequence": ("booking-request-sequence", "concurrent-booking-prevention"),
}


def build(root):
    for group, names in GROUPS.items():
        folder = root / group
        subprocess.run([sys.executable, "-B", SOURCE / group / "generate.py", folder], check=True)
        if {p.stem for p in folder.glob("*.svg")} != set(names):
            raise ValueError(f"Unexpected output set in {group}")
        for path in folder.glob("*.svg"):
            if ET.parse(path).getroot().tag != "{http://www.w3.org/2000/svg}svg":
                raise ValueError(f"Invalid SVG in {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Compare SVGs without writing to the source tree")
    mode.add_argument("--output", type=Path, help="Create a new output directory")
    args = parser.parse_args()
    if args.output and (args.output.exists() or not args.output.parent.is_dir()):
        parser.error("Choose a new directory under an existing parent")
    with TemporaryDirectory(dir=args.output.parent if args.output else None) as tmp:
        result = Path(tmp).resolve() / "result"
        build(result)
        if args.check:
            for path in sorted(result.glob("*/*.svg")):
                official = SOURCE.parent / path.relative_to(result)
                if not official.is_file() or path.read_bytes().replace(b"\r\n", b"\n") != official.read_bytes().replace(b"\r\n", b"\n"):
                    parser.error(f"Missing or stale diagram: {official}")
        else:
            result.rename(args.output)
    print("All ten diagrams verified." if args.check else "All ten diagrams generated.")


if __name__ == "__main__":
    main()
