# Engineering Diagrams

FootballBookingSystem uses Express and PostgreSQL to manage pitch availability, reservations and invoices. Follow a booking from a customer's first availability check to the database rules that prevent a second reservation for the same slot.

## Recommended reading paths

- **System overview** · [System](architecture/system-architecture.svg) → [Entities](database/logical-data-model.svg) → [Booking states](business/booking-lifecycle.svg)
- **Backend engineering** · [Request handling](architecture/backend-architecture.svg) → [Successful booking](sequence/booking-request-sequence.svg) → [Concurrent requests](sequence/concurrent-booking-prevention.svg)
- **Data integrity** · [Schema](database/physical-database-schema.svg) → [Billing](business/invoice-payment-lifecycle.svg) → [Slot protection](sequence/concurrent-booking-prevention.svg)
- **Local setup** · [Deployment](architecture/deployment-architecture.svg)

## Architecture

- [System Architecture](architecture/system-architecture.svg) follows browser and API requests through Express to application services, files and PostgreSQL.
- [Backend Architecture](architecture/backend-architecture.svg) separates session handling and business queries. The health controller checks the database pool directly.
- [Deployment Architecture](architecture/deployment-architecture.svg) shows the local demo. Node.js runs on the host and PostgreSQL 17 uses a named Docker volume.

[![Express serves pages, API requests and files while PostgreSQL stores sessions and business data](architecture/system-architecture.svg)](architecture/system-architecture.svg)

## Database design

- [Logical Data Model](database/logical-data-model.svg) shows ten business entities and how customers, pitches, time slots and invoices relate to bookings.
- [Physical Database Schema](database/physical-database-schema.svg) maps keys, types and nullability to SQL identifiers. The service line key includes the recorded price. The session table sits outside the business model.

## Business behavior

- [System Use Cases](business/system-use-cases.svg) groups actions by role. The permission guide below explains shared actions.
- [Booking Lifecycle](business/booking-lifecycle.svg) shows how confirmation and eligible cancellation affect slot occupancy.
- [Invoice and Payment Lifecycle](business/invoice-payment-lifecycle.svg) distinguishes confirmation from payment. A booking insert creates an unpaid invoice. Payment is recorded locally.

### Permission guide

Everyone can browse public pitches and availability. Signed-in users can view their own profile and sign out.

| Actor | Scope |
| --- | --- |
| Guest | Register a customer account or sign in. |
| Customer | Edit personal details and password, book pitches and manage eligible services and invoices on their own bookings. Cancellation requires a future booking and a valid unpaid invoice. |
| Pitch Owner | Manage owned pitches and photos, review schedules and revenue, and confirm eligible bookings for those pitches. |
| Administrator | Manage areas and account access, inspect operational records and review platform reports. Administrative access does not grant customer payment or owner confirmation rights. |

## Request processing and concurrency

- [Booking Request Sequence](sequence/booking-request-sequence.svg) follows a successful JSON request. The preliminary schedule read goes through the pitch repository. One checked-out client handles the subsequent transaction.
- [Concurrent Booking Prevention](sequence/concurrent-booking-prevention.svg) follows two requests using separate clients. The slot lock protects one pitch, date and time slot. A global lock also serializes booking ID allocation across slots. Either request can win.

[![One request commits while the other waits, rechecks availability and rolls back with HTTP 409](sequence/concurrent-booking-prevention.svg)](sequence/concurrent-booking-prevention.svg)

## Viewing and editing

Open any diagram title for the original SVG. On a phone, use landscape view and zoom into one section at a time. For SQL types and sequence messages, open the SVG in a browser tab at full size. Follow solid calls down the sequence and dashed replies back to the caller. The dotted bar marks time spent waiting for a lock.

See the [generation guide](source/README.md) for offline builds and checks.

## Academic originals

The original [architecture](Architecture.svg), [ERD](ERD.svg), [use cases](UseCase.svg) and [booking flow](SequenceBooking.svg) document the academic project. The engineering collection above describes the current implementation.

The original PNGs remain alongside these SVGs. The [ERD](source/ERD.dot), [use cases](source/UseCase.dot) and [architecture](source/Architecture.dot) have Graphviz sources. The [editable booking flow](source/SequenceBooking.svg) has a [reference graph](source/SequenceBooking.dot). With Graphviz installed, preview the legacy ERD from the repository root using `dot -Tpng -Gdpi=150 diagrams/source/ERD.dot -o legacy-preview.png`.
