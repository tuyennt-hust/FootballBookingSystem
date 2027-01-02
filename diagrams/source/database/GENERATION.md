# Database diagrams

From the repository root, run with Python 3.9 or later. No packages or database connection are required.

    python -B diagrams/source/database/generate.py diagrams/database

Use a different output directory for side-by-side review. The renderer reads the existing palette at ../architecture/cplus.json. Keep this sibling directory available.

## Updating the diagrams

Compare schema.json with the current PostgreSQL catalog after schema changes. Tables contain a business name, identity, selected attributes and ordered rows. Each row holds the column name, display type, key or generation flags and a required boolean. PK numbers follow constraint order. G denotes a stored generated column. Each link lists the parent key, child foreign key and child count per parent. Every current child references exactly one parent. Revisit that rule if a nullable foreign key is introduced.

The two layout files define canvas size, table origins, width, notes and routes indexed by child table and column. Route entries start with parent and child sides (L, R, T, B). Top and bottom ports allow horizontal offsets. An optional axis and value set a shared bend lane. Longer routes list explicit bend coordinates. Physical ports follow the actual column order.

Review both SVGs at full size using Arial or a compatible sans-serif. Check text fit, both ends of each relationship, uniqueness predicates and invoice creation against database/init. Use the logical view for an overview and the full-size physical view for column details.
