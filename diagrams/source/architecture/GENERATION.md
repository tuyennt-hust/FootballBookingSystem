# Architecture diagrams

From the repository root, use Python 3.9 or newer with the standard library.

    python -B diagrams/source/architecture/generate.py diagrams/architecture

To review changes separately, pass a new output directory instead. The generator overwrites SVGs named after the three input models.

Edit the matching *-architecture.json file. Each region gives a heading, palette and rectangle in SVG units (left, top, width, height). Each node gives a region, palette, rectangle, heading and optional text lines. Edges list the source and port, destination and port, style, accessible description and intermediate points. L, R, T and B select side centers. L and R accept a vertical offset from the top, as in R:60.

Shared colors and dimensions live in cplus.json. Use Arial or a compatible sans-serif for inspection. Check the regenerated files at 1000 px and full size for text fit, arrow direction and boundary alignment. Font substitution can change text metrics. Review routing against src/app.js and deployment against docker-compose.yml before publishing.
