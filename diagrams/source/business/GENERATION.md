# Business diagrams

From the repository root, run with Python 3.9 or later.

    python -B diagrams/source/business/generate.py diagrams/business

The generator uses only the standard library and the shared palette at ../architecture/cplus.json. Use another output directory to compare drafts.

Edit business.json for the visible text and semantics. Actor entries contain a role label followed by grouped goals. The shared caption covers protected account actions. State entries contain a label, the exact database value and two explanatory lines. Each event names its source, destination, action and guard lines. The start node represents creation. Notes describe rules without adding states.

Edit layout.json for positions in SVG units. Actor groups specify side (1 left, -1 right), first center and vertical pitch. Each path specifies source and target ports, label origin and optional bends in order. L, R, T and B select the four side centers.

Before publishing, review route middleware, scoped repository queries, database/init functions, triggers and reporting views. Verify that the arrow tips meet the intended states, labels fit and protected actions stay with their roles. Inspect full-size output and a 1000 px preview using Arial or a compatible sans-serif.
