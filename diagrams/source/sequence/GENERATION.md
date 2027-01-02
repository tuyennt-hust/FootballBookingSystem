# Booking sequences

From the repository root with Python 3.12 (standard library only), run

    python -B diagrams/source/sequence/generate.py diagrams/sequence

This replaces both SVGs. Edit participants, intervals and events in sequences.json and spacing in layout.json. Keep event keys unique within each sequence and interval endpoints tied to existing events. The generator reads ../architecture/cplus.json relative to its source directory. Use Arial for rendering. Check text bounds, transaction lifetimes and arrow endpoints after changes. Inspect long labels at full size and zoom on mobile.

D05 follows the JSON endpoint. D06 illustrates one controlled ordering. PostgreSQL grants determine the winner. The HTTP responses can arrive in either order. Recheck bookingRepository.js, database.js, bookingService.js and database/init before changing the database narrative.
