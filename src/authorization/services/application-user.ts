import {ForbiddenException, UnauthorizedException} from "@nestjs/common";
import {IsNull, Raw, Repository} from "typeorm";
import {OrganisationMembership} from "../../organisation-memberships/entities/organisation-membership.entity.js";
import {Roles} from "../../organisation/dto/RolesEnum.js";
import {MembershipRole} from "../../organisation/entities/member-role.entity.js";
import {Organisation} from "../../organisation/entities/organisation.entity.js";
import {User} from "../../user/entities/user.entity.js";
import {digestApiKey} from "../../user-api-key/digest-api-key.js";
import type {AuthenticatedUserProfile} from "../models/AuthenticatedUserProfile.js";
import type {RequestUser} from "../models/RequestWithUser.js";

const relations = {
    memberships: {roles: true, organisation: {subscriptionRecords: true}},
} as const;

export function normalizedEmail(email: string): string {
    return email.trim().toLowerCase();
}

function activeUser(user: User): User {
    if (user.blocked) throw new ForbiddenException("Account blocked");
    user.memberships = user.memberships?.filter((m) =>
        m.roles?.some((r) => r.name === "owner" || r.name === "member")
    );
    return user;
}

export async function findApiUser(
    users: Repository<User>,
    key: string
): Promise<User | null> {
    const user = await users.findOne({
        where: {blocked: false, apiKeys: {keyDigest: digestApiKey(key)}},
        relations,
    });
    return user ? activeUser(user) : null;
}

type IdentityField = "authProviderUserId" | "auth0UserId";

export async function resolveApplicationUser(
    users: Repository<User>,
    field: IdentityField,
    profile: AuthenticatedUserProfile,
    superUserIds: string[]
): Promise<RequestUser> {
    if (!profile.id || !profile.email.trim()) throw new UnauthorizedException();
    const email = normalizedEmail(profile.email);
    const identity = {[field]: profile.id};
    const existing = await users.findOne({where: identity, relations});
    const user = activeUser(
        existing ??
            (await users.manager.transaction(async (manager) => {
                // Serialize provisioning even when there is no account row to lock yet.
                if (manager.dataSource.options.type === "postgres") {
                    await manager.query(
                        "SELECT pg_advisory_xact_lock(hashtext($1))",
                        ["login:" + email]
                    );
                }
                const repo = manager.getRepository(User);
                const concurrent = await repo.findOne({
                    where: identity,
                    relations,
                });
                if (concurrent) return concurrent;

                if (!profile.emailVerified)
                    throw new ForbiddenException(
                        "Verify your email before signing in"
                    );
                const matches = await repo.find({
                    where: {
                        email: Raw(
                            (column) => "LOWER(TRIM(" + column + ")) = :email",
                            {email}
                        ),
                    },
                    relations: {memberships: {roles: true}},
                });
                // Invitation placeholders are never sign-in accounts.
                const candidates = matches.filter(
                    (candidate) =>
                        candidate.blocked ||
                        Boolean(candidate.authProviderUserId) ||
                        Boolean(candidate.auth0UserId) ||
                        !candidate.memberships?.some((m) =>
                            m.roles?.some((r) => r.name === "invited")
                        )
                );
                const candidate = candidates.at(0);
                const details = {
                    ...identity,
                    email,
                    emailVerified: profile.emailVerified,
                    familyName: profile.familyName,
                    givenName: profile.givenName,
                    name: profile.name,
                    picture: profile.picture,
                    username: profile.username,
                };
                if (candidate) {
                    if (
                        candidates.length !== 1 ||
                        candidate.blocked ||
                        candidate[field] ||
                        field !== "authProviderUserId"
                    ) {
                        throw new ForbiddenException(
                            "Cannot link this account automatically"
                        );
                    }
                    const claim = await repo.update(
                        {
                            id: candidate.id,
                            blocked: false,
                            email: candidate.email,
                            authProviderUserId: IsNull(),
                        },
                        details
                    );
                    if (claim.affected !== 1)
                        throw new ForbiddenException("Account already linked");
                } else {
                    const organisation = new Organisation();
                    organisation.name = profile.givenName
                        ? profile.givenName + "'s Organisation"
                        : "My Organisation";
                    const membership = new OrganisationMembership();
                    membership.organisation = organisation;
                    const role = new MembershipRole();
                    role.name = Roles.owner;
                    membership.roles = [role];
                    await repo.save(
                        repo.create({...details, memberships: [membership]})
                    );
                }
                return repo.findOneOrFail({where: identity, relations});
            }))
    );

    const permissions = new Set(profile.permissions ?? []);
    if (superUserIds.includes(profile.id)) {
        permissions.add("read:all");
        permissions.add("modify:all");
    }
    const products = user.memberships
        ?.flatMap((m) => m.organisation.subscriptionRecords ?? [])
        .filter((record) => record.validUntil > new Date())
        .map((record) => record.internalSku);
    return {
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        ...user,
        emailVerified:
            profile.emailVerified && normalizedEmail(user.email) === email,
        permissions: [...permissions],
        activeSubscriptionProductKeys: [...new Set(products)],
    };
}
