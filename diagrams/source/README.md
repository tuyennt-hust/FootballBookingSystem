# Generating engineering diagrams

Use Python 3.12 and the standard library. The commands below run from the repository root. Python 3.12.9 was tested on Windows. The generators resolve local inputs relative to their own scripts.

## Verify or export all ten

```sh
python -B diagrams/source/generate_all.py --check
python -B diagrams/source/generate_all.py --output "diagram preview"
```

Check mode compares generated SVGs with the official files without updating them. It accepts LF and CRLF. Export requires a new directory under an existing parent. It builds in temporary storage and publishes the four subdirectories only after checking the output names and XML roots.

## Update one group

Each command replaces the corresponding group of SVGs. Replace the final path with a scratch directory to preview a group. Single-file builds are not supported.

```sh
python -B diagrams/source/architecture/generate.py diagrams/architecture
python -B diagrams/source/database/generate.py diagrams/database
python -B diagrams/source/business/generate.py diagrams/business
python -B diagrams/source/sequence/generate.py diagrams/sequence
```

- [Architecture](architecture/GENERATION.md) defines components, ports and connections. All groups use [the shared palette and type settings](architecture/cplus.json).
- [Database](database/GENERATION.md) separates table definitions from logical and physical layouts.
- [Business](business/GENERATION.md) separates roles and state transitions from their positions.
- [Sequence](sequence/GENERATION.md) links message keys to request, transaction and waiting intervals.

Edit the UTF-8 JSON inputs and keep identifiers stable. Regenerate the affected group and inspect its diff before running the collection check. When changing shared tokens, inspect all four groups. Keep the original academic files separate.

## Rendering and troubleshooting

SVG generation uses fixed coordinates and writes UTF-8 with LF. For optional PNG previews, open the SVG locally in a browser and capture the canvas at its original dimensions or twice that size. Chrome 159 with Arial was used for visual checks. Font substitution and browser versions may affect spacing and pixels on other systems.

If a diagram is stale, regenerate its group. If generation fails, check JSON syntax and the relative source tree, including the shared palette. Choose an unused export directory for each run. An XML check cannot verify wording, clipping or endpoint placement. Inspect long labels and connectors at full size and at the intended display width.

[Back to the diagram index](../README.md)
