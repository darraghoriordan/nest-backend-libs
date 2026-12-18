import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {Queue} from "bullmq";
import {DataSource} from "typeorm";
import {NEST_BACKEND_LIB_ENTITIES as entities} from "../dist/exports/database.js";
import {
    User,
    UserApiKey,
    UserApiKeyService,
    UserService,
} from "../dist/exports/users.js";
import {Invitation, InvitationService} from "../dist/exports/invitations.js";
import {
    OrganisationMembership,
    OrganisationMembershipsService,
    OrganisationSubscriptionRecord,
    Organisation,
} from "../dist/exports/organisations.js";
import {BetterAuthUserValidationService} from "../dist/authorization/services/BetterAuthUserValidation.service.js";
import {StripeCheckoutEvent} from "../dist/stripe-payments/entities/stripe-payment-event.entity.js";
import {StripePaymentEventService} from "../dist/stripe-payments/services/stripe-payment-event.service.js";
import {SecureSubscriptionService} from "../dist/stripe-payments/services/secure-subscription.service.js";

test("v8 PostgreSQL and Redis integration", async (t) => {
    const url = process.env.NBL_TEST_DATABASE_URL;
    const redis = process.env.NBL_TEST_REDIS_URL;
    assert.ok(url && redis, "Set NBL_TEST_DATABASE_URL and NBL_TEST_REDIS_URL");
    const schema = "nbl_" + randomUUID().replaceAll("-", "");
    const db = new DataSource({
        type: "postgres",
        url,
        schema,
        entities: [...entities],
    });
    await db.initialize();
    await db.query("CREATE SCHEMA " + schema);
    t.after(async () => {
        await db.query("DROP SCHEMA " + schema + " CASCADE");
        await db.destroy();
    });
    await db.synchronize();
    const users = db.getRepository(User);
    const auth = new BetterAuthUserValidationService(users, {
        superUserIds: [],
    } as never);
    const login = (id: string, email = id + "@example.org") =>
        auth.validateUser({id, email, emailVerified: true});
    const keys = new UserApiKeyService(db.getRepository(UserApiKey));
    const original = await users.save(users.create({email: "a_b@example.org"}));

    await t.test(
        "upgrade a v7 key and payment tables without losing data",
        async () => {
            const migration = await readFile("migrations/v8.sql", "utf8");
            await db.transaction(async (manager) => {
                await manager.query(
                    "SET LOCAL search_path TO " + schema + ", public"
                );
                await manager.query(
                    'ALTER TABLE stripe_checkout_attempt DROP COLUMN "stripePaymentIntentId"'
                );
                await manager.query(
                    'ALTER TABLE stripe_payment_event DROP COLUMN "lastReplayedBy", DROP COLUMN "lastReplayedAt"'
                );
                await manager.query(
                    'INSERT INTO user_api_key ("apiKey", description, "userId") VALUES ($1,$2,$3)',
                    ["mKey_legacy", "legacy", original.id]
                );
                await manager.query(migration);
                await manager.query(migration);
            });
            assert.equal(
                (await keys.findOneByKey("mKey_legacy")).user.id,
                original.id
            );
            const row = await db.getRepository(UserApiKey).findOneOrFail({
                where: {description: "legacy"},
                select: {keyDigest: true},
            });
            assert.match(row.keyDigest, /^[0-9a-f]{64}$/);
        }
    );

    const [owner, duplicate] = await Promise.all([
        login("owner"),
        login("owner"),
    ]);
    assert.equal(owner.id, duplicate.id);
    assert.equal(owner.memberships?.length, 1);
    const org = owner.memberships![0].organisation;
    await t.test(
        "exact email linking, competing claims and blocked sessions and keys",
        async () => {
            await users.save(users.create({email: "acb@example.org"}));
            const claims = await Promise.allSettled([
                login("alpha", "A_B@example.org"),
                login("beta", "a_b@example.org"),
            ]);
            assert.equal(
                claims.filter((r) => r.status === "fulfilled").length,
                1
            );
            const linked = await users.findOneByOrFail({id: original.id});
            assert.ok(linked.authProviderUserId);
            const issued = await keys.createKey(linked.id, "test");
            assert.equal(
                (await auth.findUserByApiKey(issued.apiKey))?.id,
                linked.id
            );
            assert.doesNotMatch(
                JSON.stringify(await keys.getAllForUser(linked.uuid)),
                /mKey_|keyDigest/
            );
            const next = await keys.refreshKeyValue(issued.uuid, linked.uuid);
            assert.equal(await auth.findUserByApiKey(issued.apiKey), null);
            await users.update(linked.id, {blocked: true});
            await assert.rejects(
                login(linked.authProviderUserId, linked.email)
            );
            assert.equal(await auth.findUserByApiKey(next.apiKey), null);
            await assert.rejects(login("other", linked.email));
        }
    );

    const recipient = await login("recipient");
    const memberships = db.getRepository(OrganisationMembership);
    const invitations = new InvitationService(
        db.getRepository(Invitation),
        memberships,
        {sendMail: async () => {}} as never,
        {baseUrl: "https://example.org"} as never,
        db
    );
    const invite = (emailAddress: string) =>
        invitations.create(
            {organisationId: org.id, givenName: "Test", emailAddress},
            owner
        );
    await t.test(
        "only the verified invitee can accept once and only shared memberships are visible",
        async () => {
            const invitation = await invite(recipient.email);
            await assert.rejects(invitations.accept(invitation.uuid, owner));
            await assert.rejects(
                invitations.accept(invitation.uuid, {
                    ...recipient,
                    emailVerified: false,
                })
            );
            const results = await Promise.allSettled([
                invitations.accept(invitation.uuid, recipient),
                invitations.accept(invitation.uuid, recipient),
            ]);
            assert.equal(
                results.filter((r) => r.status === "fulfilled").length,
                1,
                JSON.stringify(results)
            );
            await assert.rejects(
                invitations.accept(invitation.uuid, recipient)
            );
            const target = await new UserService(
                users
            ).findOneIfSameOrganisation(recipient.uuid, owner);
            assert.deepEqual(
                target.memberships?.map((m) => m.organisationId),
                [org.id]
            );
            assert.equal((await login("recipient")).memberships?.length, 2);
            const pending = await invite("pending@example.org");
            const pendingUser = await login("pending");
            assert.ok(
                !pendingUser.memberships?.some(
                    (m) => m.organisationId === org.id
                )
            );
            await db
                .getRepository(Invitation)
                .update(pending.id, {expiresOn: new Date(0)});
            await assert.rejects(invitations.accept(pending.uuid, pendingUser));
        }
    );
    await t.test(
        "role updates cannot leave an organisation without an owner",
        async () => {
            const service = new OrganisationMembershipsService(
                db.getRepository(Organisation),
                memberships
            );
            const other = await login("other-owner");
            await assert.rejects(
                service.remove(org.uuid, owner.memberships![0].uuid, owner.id)
            );
            await assert.rejects(
                service.createOrUpdate(
                    org.uuid,
                    {userId: owner.id, roles: ["member"]},
                    owner.id
                )
            );
            await service.createOrUpdate(
                org.uuid,
                {userId: other.id, roles: ["owner"]},
                owner.id
            );
            const result = await Promise.allSettled(
                [owner, other].map((u) =>
                    service.createOrUpdate(
                        org.uuid,
                        {userId: u.id, roles: ["member"]},
                        u.id
                    )
                )
            );
            assert.equal(
                result.filter((r) => r.status === "fulfilled").length,
                1
            );
        }
    );

    const queue = new Queue(schema, {connection: {url: redis}});
    t.after(async () => {
        await queue.obliterate({force: true});
        await queue.close();
    });
    await t.test(
        "duplicate delivery, stale claims and audited replay",
        async () => {
            const repo = db.getRepository(StripeCheckoutEvent);
            const events = new StripePaymentEventService(repo, queue, {
                record: async () => {},
            } as never);
            const event = {
                id: "evt_test",
                type: "invoice.paid",
                data: {object: {id: "inv_test"}},
            };
            await Promise.all([
                events.receive(event as never),
                events.receive(event as never),
            ]);
            assert.equal(await queue.getWaitingCount(), 1);
            assert.equal(await events.claim(event.id), true);
            await assert.rejects(events.replay(event.id, owner.uuid));
            await repo.update(
                {stripeEventId: event.id},
                {processingStartedAt: new Date(0)}
            );
            assert.equal(await events.claim(event.id), true);
            await events.markProcessed(event.id);
            await events.replay(event.id, owner.uuid);
            const replay = await repo.findOneByOrFail({
                stripeEventId: event.id,
            });
            assert.equal(replay.lastReplayedBy, owner.uuid);
            assert.equal(replay.status, "received");
            assert.equal(await queue.getWaitingCount(), 2);
        }
    );
    await t.test(
        "retry after commit and revoke only the specific purchase",
        async () => {
            const repo = db.getRepository(OrganisationSubscriptionRecord);
            const input = {
                paymentSystemMode: "payment",
                paymentSystemName: "stripe",
                paymentSystemTransactionId: "cs_1",
                paymentSystemCustomerId: "cus_1",
                paymentSystemCustomerEmail: owner.email,
                paymentSystemProductId: "prod_1",
                internalSku: "test",
                productDisplayName: "Test",
                organisationUuid: org.uuid,
                validUntil: new Date(Date.now() + 86400000),
                stripeEventId: "evt_first",
                stripeEventCreatedAt: new Date(),
                stripeStatus: "paid",
            } as const;
            const failing = new SecureSubscriptionService(repo, {
                add: async () => {
                    throw new Error("offline");
                },
            } as never);
            await assert.rejects(failing.save(input), /offline/);
            assert.equal(await repo.count(), 1);
            const service = new SecureSubscriptionService(repo, queue);
            const count = await queue.getWaitingCount();
            await service.save(input);
            assert.equal(await queue.getWaitingCount(), count + 1);
            await service.save({
                ...input,
                paymentSystemTransactionId: "cs_2",
                stripeEventId: "evt_second",
            });
            await service.revokePayment("cs_1", {
                stripeEventId: "evt_refund",
                stripeEventCreatedAt: new Date(),
                stripeStatus: "refunded",
            });
            assert.ok(
                (await service.findByTransactionId("cs_1"))!.validUntil <=
                    new Date()
            );
            assert.ok(
                (await service.findByTransactionId("cs_2"))!.validUntil >
                    new Date()
            );
        }
    );
});
