# nest-backend-libs

Nest backend libraries is a set of NestJS modules that accelerate product builds with the NestJS framework.

This is the code that powers the backend for [Miller Start website](https://usemiller.dev) and some other apps I run.

You can see how this library is used in a NestJS application on GitHub as [use-miller](https://github.com/darraghoriordan/use-miller).

## Upgrading to v8

This is a breaking upgrade. Use Node.js 24.11 or later at runtime and the version
in `.nvmrc` for development. Update the application's Nest packages together to
12.x, BullMQ to 6.x, TypeORM to 1.x and class-validator to 0.15.x. Check the
peer ranges in `package.json` and install shared packages in the application.

1. Back up the database and stop v7 writers and workers before cutover. Drain
   pending jobs first. Verify the schema and naming strategy on a staging copy.
2. For a standard v7 PostgreSQL schema, apply [migrations/v8.sql](migrations/v8.sql)
   in a transaction using the application's search path. Adapt it if you use
   custom table names or only a subset of the modules. This adds the Stripe
   payment intent and replay fields and converts existing API keys to SHA-256
   digests in place. Schema generation alone cannot convert existing secrets.
   Rolling back to v7 requires restoring the backup or reissuing keys.
3. Import `DatabaseModule.forRoot()` (or `PostgresDatabaseModule.forRoot()`
   from the database subpath) or `SqliteDatabaseModule.forRoot()`. Import only
   one default connection. Start all v8 producers and workers together.
4. Update clients to save new API keys at creation or rotation. Listing returns
   metadata only. Existing keys work after conversion. Rotate them after rollout
   because earlier versions retained the secrets.
5. Require verified email for first sign-in. Accept invitations explicitly via
   `POST /invitations/accept?invitationId=<uuid>` with the invited account.
   Session validation alone does not consume invitations.
6. Give replay operators `modify:all`. Only failed or processed events may be
   replayed. A partial refund keeps access. A full refund or dispute revokes
   only the matching one-time purchase. Reconcile unmatched events in the inbox.
   Custom entitlement stores implement `revokePayment` for a single transaction.
7. For automatic API client generation, set `apiClient` in the core options
   factory result beside `shouldAutomaticallyInstallApiModels`
   to an object with `output` and `packageName`. Use a new empty output directory
   on the first run. Subsequent runs replace only a directory marked by this
   generator for the same package. Keep handwritten files elsewhere.

- PostgreSQL applications need `pg`. Generate a migration against a copy of the
  application schema and inspect it before starting the app with automatic migrations.
  Omit absent filters in TypeORM queries and use `IsNull()` for SQL null checks.
- Applications using `SqliteDatabaseModule` need `better-sqlite3` instead of
  `sqlite3`. Use SQLite-compatible entities. The full entity set and the default
  Stripe entitlement store depend on PostgreSQL.
- Drain pending Stripe and activation jobs before switching producers and workers
  together. Job IDs now use hyphens, so old IDs will no longer deduplicate new jobs.
- Both Stripe clients use the API version bundled with the installed Stripe SDK.
  This build uses `2026-11-18.endive`. Test checkout, webhooks and refunds
  against a test account before rollout.
- The legacy Auth0 module now uses `@auth0/auth0-auth-js`. Configure the actual
  client ID and request the email scope. Provisioning requires a profile email.
- The health endpoint uses native fetch through Terminus. Twitter media uploads
  use the v2 API. Check permissions for these integrations before deployment.

## Modules used in most applications

The library includes the following modules that can be imported into your NestJS application. They are mostly dependant on each other so you should import them all. But they are things that are common to most applications so it makes sense to have them together in this library if you use this stack.

- Authorization
- Better Auth session and bearer-token authorization
- Configuration
- Postgres + typeorm
- SQLite + typeorm
- health checks
- invitations
- logging
- organisations
- subscriptions
- payments (Stripe but should work with any)
- CLI (e.g. for running stable diffusion)

## Modules with no dependencies

- Open API

## Focused imports

Applications can import only the public surface they use instead of loading the root
barrel. Available entry points include `/authorization`, `/core`, `/database`, `/email`,
`/invitations`, `/organisations`, `/stripe`, `/stripe-legacy`, `/twitter`, and `/users`:

```ts
import {
    StripePaymentsModule,
    STRIPE_PAYMENTS_ACCESS_POLICY,
} from "@darraghor/nest-backend-libs/stripe";
import {NEST_BACKEND_LIB_ENTITIES} from "@darraghor/nest-backend-libs/database";
```

## Authentication and authorization

`BetterAuthzModule` is the opinionated integration for new applications. Host Better Auth
in the NestJS application (or another backend service) and provide a resolver that converts
its session into `AuthenticatedUserProfile`. The module keeps `DefaultAuthGuard`, application
users, organisations, invitations, claims, and API-key auth consistent without importing a
frontend framework or the Better Auth SDK into this library.

```ts
BetterAuthzModule.forRootAsync({
    imports: [ConfigModule],
    inject: [ConfigService],
    useFactory: () => ({
        resolveUser: async (request) => resolveApplicationAuthSession(request),
    }),
});
```

The resolver may accept secure session cookies, signed bearer tokens, or both. This supports
server-rendered frontends and independent browser SPAs—including SSE clients—through the same
backend authorization contract.

Add `authProviderUserId` to the consuming application's migration. On first login, a verified
identity is linked to exactly one existing application user with the same email, preserving
memberships and subscriptions. Duplicate matches fail closed. `AuthzModule` and
`auth0UserId` remain available for staged upgrades but are deprecated.

## Stripe payments

`StripePaymentsModule` is the opinionated Stripe integration for new applications. It
owns the server-side product catalog, authenticated organisation-owner checkout,
idempotency records, safe redirect construction, customer portal sessions, signature
verification, a durable webhook inbox, retries, replay, and subscription state updates.

Configure it with an async factory. Products are deliberately configured on the server;
clients send a product key, never arbitrary Stripe line items or prices:

```ts
StripePaymentsModule.forRootAsync({
    imports: [ConfigModule],
    inject: [ConfigService],
    useFactory: (config: ConfigService) => ({
        accessToken: config.getOrThrow("STRIPE_ACCESS_TOKEN"),
        webhookVerificationKey: config.getOrThrow(
            "STRIPE_WEBHOOK_VERIFICATION_KEY"
        ),
        redirectsBaseUrl: config.getOrThrow("STRIPE_REDIRECTS_BASE_URL"),
        products: parseStripeProductCatalog(
            config.getOrThrow("STRIPE_PRODUCT_CATALOG_JSON")
        ),
    }),
});
```

The consuming application owns its migrations. Add `NEST_BACKEND_LIB_ENTITIES` to
the consuming application's TypeORM data source and generate migrations there whenever
the installed library changes its entities. `STRIPE_PAYMENTS_ENTITIES` is also exported
when a Stripe-only entity list is more convenient.

Application-specific behavior can be supplied with Nest providers. The default access
policy requires an organisation owner; telemetry defaults to a no-op and telemetry
failures never interrupt payment processing:

```ts
StripePaymentsModule.forRootAsync({
    imports: [ConfigModule],
    inject: [ConfigService],
    useFactory: createStripeOptions,
    providers: [
        {
            provide: STRIPE_PAYMENTS_ACCESS_POLICY,
            useClass: ApplicationStripeAccessPolicy,
        },
        {
            provide: STRIPE_PAYMENTS_TELEMETRY,
            useClass: OpenTelemetryStripePayments,
        },
        {
            provide: STRIPE_PAYMENTS_ENTITLEMENT_STORE,
            useClass: ApplicationEntitlementStore,
        },
    ],
});
```

`GET /payments/stripe/operations` is restricted to `read:all` and reports durable
event counts, stale processing records, queue counts, and an `up` or `degraded` status.
`StripePaymentsOperationsService` is exported for integration into an application's
existing health or metrics endpoint.

`StripeAccountModule`, `StripeCheckoutService`, and `StripeQueuedEventHandler` remain
available for existing applications but are deprecated. They accept unsafe legacy
inputs and do not receive fixes made to the v2 flow; migrate to `StripePaymentsModule`.

### TypeScript toolchain

`pnpm build` uses the TypeScript 7 native compiler provided by `typescript-build`.
The `typescript` package is intentionally aliased to the TypeScript 6 compatibility
release so ESLint and other tools that use the TypeScript compiler API continue to
work. Keep build commands on `tsc` and compiler-API tooling on `typescript`/`tsc6`.

### Testing

Run `pnpm test` for unit tests. Run `pnpm build && pnpm test:dist` to check the
compiled exports, CLI and PostgreSQL entity metadata without connecting to a database.
After building, run `pnpm test:integration` with `NBL_TEST_DATABASE_URL` and
`NBL_TEST_REDIS_URL` pointing to disposable PostgreSQL and Redis instances.
The test creates and removes its own PostgreSQL schema and Redis queue.

https://stripe.com/docs/webhooks/test

```bash
brew install stripe/stripe-cli/stripe
stripe login
# setup webhook forwarding - change port to your BACKEND port
 stripe listen --forward-to localhost:34522/payments/stripe/webhook-receiver

# now you can test webhooks

# if you like you can trigger a test webhook
 stripe trigger checkout.session.completed
 stripe trigger payment_intent.succeeded
```

## Testing with local nest-back-end-libs

```bash
pnpm add ../../../nest-backend-libs --force
```
