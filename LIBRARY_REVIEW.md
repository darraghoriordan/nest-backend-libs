# v8 release review

## Changes and verification

| Finding | Resolution | Check |
| --- | --- | --- |
| Account linking and blocks | [Shared identity resolution](src/authorization/services/application-user.ts) uses exact normalized email equality, a PostgreSQL transaction lock and a conditional claim. Both token strategies and API keys reject blocked accounts. | Competing logins, literal underscores, legacy links and blocked credentials |
| Invitations | [Acceptance](src/invitations/invitation.service.ts) requires an explicit action, a verified matching email and a single transactional claim. An existing account keeps its other memberships. | Concurrent acceptance, unrelated user, unverified user, expired invitation and shared organisation lookup |
| Refunds | [Fulfillment](src/stripe-payments/services/stripe-payment-fulfillment.service.ts) matches one payment intent to one Checkout session. A missing match stays retryable. Partial refunds keep access. | Separate purchases for one customer, missing mapping, delayed fulfillment and duplicate delivery |
| Replay | [The controller](src/stripe-payments/controllers/secure-stripe-events.controller.ts) requires a write claim. [The event service](src/stripe-payments/services/stripe-payment-event.service.ts) conditionally moves only failed or processed records to the queue and records the actor and time. | Active claims, stale claims and replay against PostgreSQL and Redis |
| Client generation | [The generator](src/cli/generate-client.ts) passes argument arrays, refuses unmanaged directories and builds in a temporary directory before replacing output. | Missing arguments, paths with spaces, symlinks, failed generation and successful replacement |
| Database registration | The [PostgreSQL](src/database-postgres/PostgresDatabase.module.ts) and [SQLite](src/database-sqlite/SqliteDatabase.module.ts) modules register connections on explicit initialization. | Isolated import and initialization checks |
| Credential handling | [API keys](src/user-api-key/user-apikey.service.ts) are returned on issuance and stored as digests. Request logs redact authorization and cookie headers. Auth0 logging omits tokens. | Data migration, listing, rotation and revocation |
| Tenant boundaries | User responses contain only shared memberships and products. Membership edits validate roles and lock the organisation before changing its owners. | Concurrent demotions and last-owner removal |
| Shared dependencies | Nest, TypeORM and other shared runtime packages use peer ranges. Development pins double as the minimum supported versions. | Package imports, DI and shared module resolution in a consumer |

## Rollout

Follow the [v8 migration steps](README.md#upgrading-to-v8). The database test exercises the changed v7 columns and a legacy API key in a disposable schema. Run the migration on a staging copy with application-specific tables, naming rules and data before production. Monitor failed payment events and rotate legacy keys. Stripe, Auth0 and client generator calls in automated tests use test doubles.
