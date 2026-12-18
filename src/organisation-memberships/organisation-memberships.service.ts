import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import {InjectRepository} from "@nestjs/typeorm";
import {EntityManager, Repository} from "typeorm";
import {Invitation} from "../invitations/entities/invitation.entity.js";

import {MembershipRole} from "../organisation/entities/member-role.entity.js";
import {Organisation} from "../organisation/entities/organisation.entity.js";
import {CreateUpdateMembershipDto} from "./dtos/create-membership-dto.js";
import {OrganisationMembership} from "./entities/organisation-membership.entity.js";

@Injectable()
export class OrganisationMembershipsService {
    constructor(
        @InjectRepository(Organisation)
        private orgRepo: Repository<Organisation>,
        @InjectRepository(OrganisationMembership)
        private membershipRepo: Repository<OrganisationMembership>
    ) {}
    private notFoundMessage =
        "Organisation not found or you are not owner of it";
    async findAllForOrgUser(
        orgUuid: string,
        currentUserId: number
    ): Promise<OrganisationMembership[]> {
        // no paging here ... yet!
        const memberships = await this.membershipRepo.find({
            where: {
                organisation: {
                    uuid: orgUuid,
                },
            },
            relations: {
                roles: true,
            },
        });

        // is the user a member of the organisation?
        const isAMember = memberships.some(
            (m) =>
                m.userId === currentUserId &&
                m.roles?.some((r) => r.name === "owner" || r.name === "member")
        );

        if (!isAMember) {
            throw new ForbiddenException(
                "You are not a member of this organisation"
            );
        }

        return memberships;
    }
    private async lockOrganisation(
        manager: EntityManager,
        uuid: string,
        userId: number
    ) {
        const org = await manager.findOne(Organisation, {
            where: {uuid},
            lock: {mode: "pessimistic_write"},
        });
        if (!org) throw new NotFoundException(this.notFoundMessage);
        const members = await manager.find(OrganisationMembership, {
            where: {organisationId: org.id},
            relations: {roles: true, invitations: true, user: true},
        });
        const owners = members.filter(
            (m) =>
                m.roles?.some((r) => r.name === "owner") &&
                (m.user as typeof m.user | null)?.blocked === false
        );
        if (!owners.some((m) => m.userId === userId))
            throw new NotFoundException(this.notFoundMessage);
        return {org, members, owners};
    }

    async createOrUpdate(
        orgUuid: string,
        dto: CreateUpdateMembershipDto,
        currentUserId: number
    ): Promise<Organisation> {
        const roles = new Set(dto.roles);
        if (
            !roles.size ||
            [...roles].some((role) => role !== "member" && role !== "owner")
        ) {
            throw new BadRequestException("Invalid membership roles");
        }
        return this.orgRepo.manager.transaction(async (manager) => {
            const {org, members, owners} = await this.lockOrganisation(
                manager,
                orgUuid,
                currentUserId
            );
            const existing = members.find((m) => m.userId === dto.userId);
            if (existing?.roles?.some((r) => r.name === "invited"))
                throw new ConflictException("Accept the invitation first");
            if (
                !roles.has("owner") &&
                owners.length === 1 &&
                owners[0].userId === dto.userId
            ) {
                throw new ConflictException("Assign another owner first");
            }
            const membership =
                existing ??
                manager.create(OrganisationMembership, {
                    userId: dto.userId,
                    organisationId: org.id,
                });
            for (const role of membership.roles ?? []) {
                if (!roles.has(role.name))
                    await manager.delete(MembershipRole, role.id);
            }
            membership.roles = [...roles].map(
                (name) =>
                    membership.roles?.find((r) => r.name === name) ??
                    manager.create(MembershipRole, {name})
            );
            await manager.save(membership);
            return manager.findOneOrFail(Organisation, {
                where: {id: org.id},
                relations: {memberships: {roles: true}},
            });
        });
    }

    async remove(
        orgUuid: string,
        membershipUuid: string,
        currentUserId: number
    ): Promise<void> {
        await this.orgRepo.manager.transaction(async (manager) => {
            const {members, owners} = await this.lockOrganisation(
                manager,
                orgUuid,
                currentUserId
            );
            const membership = members.find((m) => m.uuid === membershipUuid);
            if (!membership)
                throw new NotFoundException("Membership not found");
            if (owners.length === 1 && owners[0].id === membership.id)
                throw new ConflictException("Assign another owner first");
            if (membership.invitations?.length)
                await manager.softRemove(Invitation, membership.invitations);
            await manager.softRemove(membership);
        });
    }
}
