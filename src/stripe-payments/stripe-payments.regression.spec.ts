import {describe, expect, it, vi} from "vitest";

vi.mock("../organisation/entities/organisation.entity.js", () => ({
    Organisation: class Organisation {},
}));
vi.mock(
    "../organisation-subscriptions/entities/organisation-subscription.entity.js",
    () => ({
        OrganisationSubscriptionRecord: class OrganisationSubscriptionRecord {},
    })
);
vi.mock("./entities/stripe-payment-state.entity.js", () => ({
    StripePaymentState: class StripePaymentState {},
}));
vi.mock("./entities/stripe-payment-event.entity.js", () => ({
    StripeCheckoutEvent: class StripeCheckoutEvent {},
}));
vi.mock("./entities/stripe-checkout-attempt.entity.js", () => ({
    StripeCheckoutAttempt: class StripeCheckoutAttempt {},
}));

import {Organisation} from "../organisation/entities/organisation.entity.js";
import {OrganisationSubscriptionRecord} from "../organisation-subscriptions/entities/organisation-subscription.entity.js";
import {SecureStripeEventsController} from "./controllers/secure-stripe-events.controller.js";
import {StripePaymentState} from "./entities/stripe-payment-state.entity.js";
import {
    SecureSubscriptionInput,
    SecureSubscriptionService,
} from "./services/secure-subscription.service.js";
import {StripePaymentEventProcessor} from "./services/stripe-payment-event.processor.js";
import {StripePaymentEventService} from "./services/stripe-payment-event.service.js";
import {StripePaymentFulfillmentService} from "./services/stripe-payment-fulfillment.service.js";
import {StripePaymentsTelemetryService} from "./services/stripe-payments-telemetry.service.js";

describe("Stripe payments regressions", () => {
    it("requires admin claims on both event handlers", () => {
        expect(
            Reflect.getMetadata(
                "mandatoryUserClaims",
                SecureStripeEventsController.prototype.getEvents
            )
        ).toEqual(["read:all"]);
        expect(
            Reflect.getMetadata(
                "mandatoryUserClaims",
                SecureStripeEventsController.prototype.replay
            )
        ).toEqual(["modify:all"]);
    });

    it("persists a first payment and its ordering state atomically", async () => {
        const organisation = {uuid: "organisation-uuid"};
        const subscriptionRepository = {
            findOne: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockReturnValue({organisation}),
            save: vi
                .fn()
                .mockImplementation((record) =>
                    Promise.resolve({...record, uuid: "subscription-uuid"})
                ),
        };
        const stateRepository = {
            findOne: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockImplementation((state) => ({...state})),
            save: vi.fn().mockResolvedValue(undefined),
        };
        const manager = {
            query: vi.fn().mockResolvedValue(undefined),
            getRepository: vi.fn().mockImplementation((entity) => {
                if (entity === OrganisationSubscriptionRecord) {
                    return subscriptionRepository;
                }
                if (entity === StripePaymentState) {
                    return stateRepository;
                }
                if (entity === Organisation) {
                    return {
                        findOne: vi.fn().mockResolvedValue(organisation),
                    };
                }
                throw new Error("Unexpected repository");
            }),
        };
        const rootRepository = {
            manager: {
                transaction: vi
                    .fn()
                    .mockImplementation((callback) => callback(manager)),
            },
        };
        const activationQueue = {add: vi.fn().mockResolvedValue(undefined)};
        const service = new SecureSubscriptionService(
            rootRepository as never,
            activationQueue as never
        );
        const validUntil = new Date("2027-01-01T00:00:00.000Z");
        const input: SecureSubscriptionInput = {
            paymentSystemTransactionId: "sub_123",
            paymentSystemProductId: "prod_123",
            paymentSystemCustomerId: "cus_123",
            paymentSystemCustomerEmail: "customer@example.com",
            paymentSystemMode: "subscription",
            paymentSystemName: "stripe",
            validUntil,
            internalSku: "starter",
            productDisplayName: "Starter",
            organisationUuid: organisation.uuid,
            stripeEventId: "evt_123",
            stripeEventCreatedAt: new Date("2026-08-02T00:00:00.000Z"),
            stripeStatus: "active",
        };

        const result = await service.save(input);

        expect(result.validUntil).toBe(validUntil);
        expect(manager.query).toHaveBeenCalledWith(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            ["sub_123"]
        );
        expect(stateRepository.save).toHaveBeenCalledOnce();
        expect(activationQueue.add).toHaveBeenCalledOnce();
        expect(activationQueue.add.mock.calls[0][2].jobId).not.toContain(":");
    });

    it("uses BullMQ-compatible IDs for delivery, retry and replay", async () => {
        const event = {id: "evt_123", type: "invoice.paid"} as const;
        const record = {status: "received", stripeData: event};
        const repository = {
            findOne: vi.fn().mockResolvedValue(record),
            update: vi.fn().mockResolvedValue({affected: 1}),
        };
        const queue = {
            getJob: vi
                .fn()
                .mockResolvedValueOnce(undefined)
                .mockResolvedValue({
                    isFailed: vi.fn().mockResolvedValue(true),
                }),
            add: vi.fn(),
        };
        const service = new StripePaymentEventService(
            repository as never,
            queue as never,
            {record: vi.fn()} as never
        );

        await service.receive(event as never);
        await service.receive(event as never);
        await service.replay(event.id, "admin");

        const ids = queue.add.mock.calls.map(([, , options]) => options.jobId);
        expect(new Set(ids).size).toBe(3);
        expect(queue.getJob).toHaveBeenCalledWith(ids[0]);
        for (const id of ids) {
            expect(id).toContain(event.id);
            expect(id).not.toContain(":");
        }
    });

    it("refreshes the subscription from Stripe invoice parent details", async () => {
        const retrieve = vi.fn().mockResolvedValue({
            id: "sub_123",
            status: "active",
            customer: "cus_123",
            items: {
                data: [
                    {
                        current_period_end: 1_900_000_000,
                        price: {id: "price_123", product: "prod_123"},
                    },
                ],
            },
        });
        const store = {
            findByTransactionId: vi
                .fn()
                .mockResolvedValue({organisationUuid: "org"}),
            save: vi.fn(),
        };
        const service = new StripePaymentFulfillmentService(
            {subscriptions: {retrieve}} as never,
            {} as never,
            {} as never,
            {
                getByPriceId: () => ({
                    internalSku: "starter",
                    displayName: "Starter",
                }),
            } as never,
            store as never
        );
        await service.process({
            id: "evt_123",
            type: "invoice.paid",
            created: 1_800_000_000,
            data: {
                object: {
                    parent: {
                        type: "subscription_details",
                        subscription_details: {subscription: "sub_123"},
                    },
                },
            },
        } as never);
        expect(retrieve).toHaveBeenCalledWith("sub_123", expect.anything());
        expect(store.save).toHaveBeenCalledWith(
            expect.objectContaining({paymentSystemTransactionId: "sub_123"})
        );
    });

    it("leaves partial refunds active and retains unmatched refunds for retry", async () => {
        const list = vi.fn().mockResolvedValue({data: [], has_more: false});
        const attempts = {
            findOne: vi.fn().mockResolvedValue(null),
            update: vi.fn(),
        };
        const store = {
            revokePayment: vi
                .fn()
                .mockResolvedValueOnce(false)
                .mockResolvedValue(true),
        };
        const service = new StripePaymentFulfillmentService(
            {checkout: {sessions: {list}}} as never,
            attempts as never,
            {} as never,
            {} as never,
            store as never
        );
        const charge = {
            id: "ch_test",
            payment_intent: "pi_test",
            refunded: false,
            customer: "cus_1",
        };
        const event = {
            id: "evt_test",
            created: 1800000000,
            type: "charge.refunded",
            data: {object: charge},
        };
        await service.process(event as never);
        expect(attempts.findOne).not.toHaveBeenCalled();
        charge.refunded = true;
        await expect(service.process(event as never)).rejects.toThrow(
            "No matching"
        );
        expect(store.revokePayment).not.toHaveBeenCalled();
        list.mockResolvedValue({
            data: [
                {id: "cs_match", mode: "payment", payment_intent: "pi_test"},
            ],
            has_more: false,
        });
        await expect(service.process(event as never)).rejects.toThrow(
            "No matching"
        );
        expect(attempts.update).toHaveBeenCalledWith(
            {stripeSessionId: "cs_match"},
            {stripePaymentIntentId: "pi_test"}
        );
        attempts.findOne.mockResolvedValue({stripeSessionId: "cs_match"});
        await service.process(event as never);
        expect(store.revokePayment).toHaveBeenLastCalledWith(
            "cs_match",
            expect.objectContaining({stripeStatus: "refunded"})
        );
    });

    it("retries a busy event instead of acknowledging it", async () => {
        const eventService = {
            claim: vi.fn().mockResolvedValue(false),
            isProcessed: vi.fn().mockResolvedValue(false),
        };
        const fulfillmentService = {process: vi.fn()};
        const telemetry = {record: vi.fn()};
        const processor = new StripePaymentEventProcessor(
            eventService as never,
            fulfillmentService as never,
            telemetry as never
        );

        await expect(
            processor.process({data: {id: "evt_123"}} as never)
        ).rejects.toThrow("currently claimed");
        expect(fulfillmentService.process).not.toHaveBeenCalled();
    });

    it("does not let an application telemetry failure break payments", async () => {
        const service = new StripePaymentsTelemetryService({
            record: vi.fn().mockRejectedValue(new Error("metrics unavailable")),
        });

        await expect(
            service.record({
                name: "webhook.processed",
                stripeEventId: "evt_123",
                eventType: "checkout.session.completed",
            })
        ).resolves.toBeUndefined();
    });
});
