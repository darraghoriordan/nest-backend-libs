import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    InternalServerErrorException,
    Logger,
} from "@nestjs/common";
import {InjectRepository} from "@nestjs/typeorm";
import {normalizedEmail} from "../authorization/services/application-user.js";
import {Organisation} from "../organisation/entities/organisation.entity.js";
import {DataSource, IsNull, MoreThan, Not, Repository} from "typeorm";
import {Roles} from "../organisation/dto/RolesEnum.js";
import {CreateInvitationDto} from "./dto/create-invitation.dto.js";
import {Invitation} from "./entities/invitation.entity.js";
import {SmtpEmailClient} from "../smtp-email-client/email-client.service.js";
import {InvitationsConfigurationService} from "./InvitationConfigurationService.js";
import {RequestUser} from "../authorization/models/RequestWithUser.js";
import {OrganisationMembership} from "../organisation-memberships/entities/organisation-membership.entity.js";
import {MembershipRole} from "../organisation/entities/member-role.entity.js";
import {User} from "../user/entities/user.entity.js";

@Injectable()
export class InvitationService {
    private readonly logger = new Logger(InvitationService.name);
    constructor(
        @InjectRepository(Invitation)
        private invitationRepository: Repository<Invitation>,
        @InjectRepository(OrganisationMembership)
        private orgMembershipRepository: Repository<OrganisationMembership>,
        private readonly emailClient: SmtpEmailClient,
        private readonly configService: InvitationsConfigurationService,
        private readonly dataSource: DataSource
    ) {}

    async accept(code: string, user: RequestUser): Promise<boolean> {
        if (!user.emailVerified || user.blocked) throw new ForbiddenException();
        return this.dataSource.transaction(async (manager) => {
            const invitations = manager.getRepository(Invitation);
            const invitation = await invitations.findOne({
                where: {
                    uuid: code,
                    acceptedOn: IsNull(),
                    expiresOn: MoreThan(new Date()),
                },
                relations: {organisationMembership: {user: true, roles: true}},
            });
            if (
                !invitation ||
                normalizedEmail(invitation.emailAddress) !==
                    normalizedEmail(user.email)
            ) {
                throw new ForbiddenException("Invitation unavailable");
            }
            // Soft-deleted relations are absent even when the foreign key is set.
            const membership =
                invitation.organisationMembership as OrganisationMembership | null;
            if (!membership || !(membership.user as User | null))
                throw new ConflictException("Invitation revoked");
            const role = membership.roles?.find((r) => r.name === "invited");
            if (
                !role ||
                membership.roles?.length !== 1 ||
                !membership.userId ||
                membership.user.blocked ||
                (membership.userId !== user.id &&
                    (membership.user.authProviderUserId ||
                        membership.user.auth0UserId))
            ) {
                throw new ConflictException("Invalid invitation membership");
            }
            const organisationId = membership.organisationId;
            await manager.findOneOrFail(Organisation, {
                where: {id: organisationId},
                lock: {mode: "pessimistic_write"},
            });
            const now = new Date();
            const claimed = await invitations.update(
                {
                    id: invitation.id,
                    acceptedOn: IsNull(),
                    deletedDate: IsNull(),
                    expiresOn: MoreThan(now),
                },
                {acceptedOn: now}
            );
            if (
                claimed.affected !== 1 ||
                (await manager.existsBy(OrganisationMembership, {
                    organisationId,
                    userId: user.id,
                    id: Not(membership.id),
                }))
            )
                throw new ConflictException(
                    "Invitation already used or user already a member"
                );
            const moved = await manager.update(
                OrganisationMembership,
                {
                    id: membership.id,
                    userId: membership.userId,
                    deletedDate: IsNull(),
                },
                {userId: user.id}
            );
            const promoted = await manager.update(
                MembershipRole,
                {id: role.id, name: Roles.invited},
                {name: Roles.member}
            );
            if (moved.affected !== 1 || promoted.affected !== 1)
                throw new ConflictException();
            if (
                membership.userId !== user.id &&
                !(await manager.existsBy(OrganisationMembership, {
                    userId: membership.userId,
                }))
            ) {
                await manager.softDelete(User, {
                    id: membership.userId,
                    auth0UserId: IsNull(),
                    authProviderUserId: IsNull(),
                });
            }
            return true;
        });
    }

    async getOneActiveInvitation(invitationCode: string) {
        return this.invitationRepository.findOne({
            where: {
                uuid: invitationCode,
                acceptedOn: IsNull(),
                expiresOn: MoreThan(new Date()),
            },
            relations: {
                organisationMembership: {
                    user: true,
                    organisation: true,
                },
            },
        });
    }

    async getAllForOrg(
        orgId: string,
        requestUser: RequestUser
    ): Promise<Invitation[]> {
        await this.canManageInvitationsForThisOrg({
            orgUuid: orgId,
            user: requestUser,
        });
        return this.invitationRepository.find({
            where: {
                organisationMembership: {
                    organisation: {
                        uuid: orgId,
                    },
                },
            },
        });
    }

    async create(
        createDto: CreateInvitationDto,
        createdBy: RequestUser
    ): Promise<Invitation> {
        await this.canManageInvitationsForThisOrg({
            orgId: createDto.organisationId,
            user: createdBy,
        });

        const existingMemberships = await this.orgMembershipRepository.find({
            where: {
                user: {
                    email: createDto.emailAddress,
                },
                organisation: {
                    id: createDto.organisationId,
                },
            },
            relations: {
                invitations: true,
                roles: true,
            },
        });

        if (
            existingMemberships.some((m) =>
                m.roles?.some(
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
                    (r) => r.name === Roles.member || r.name === Roles.owner
                )
            )
        ) {
            const message =
                "A user with this email address is already a member of this organisation";
            this.logger.error(message, {createDto, createdBy});
            throw new ConflictException(message);
        }

        if (
            existingMemberships.some((m) =>
                m.invitations?.some(
                    (mi) => mi.acceptedOn == null && mi.expiresOn > new Date()
                )
            )
        ) {
            const message =
                "An valid invitation with this email already exists for this organisation";
            this.logger.error(message, {createDto, createdBy});
            throw new BadRequestException(message);
        }

        // Use a transaction to ensure all related entities are saved atomically
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        let retrievedMembership: OrganisationMembership;
        let validInvitation: Invitation;

        try {
            // new empty user
            const user = new User();
            user.email = createDto.emailAddress;
            const savedUser = await queryRunner.manager.save(user);
            // new role
            const role = new MembershipRole();
            role.name = Roles.invited;

            // a new invitation
            const unsavedInvitation = new Invitation();
            unsavedInvitation.emailAddress = createDto.emailAddress;
            unsavedInvitation.expiresOn = new Date();
            unsavedInvitation.expiresOn.setDate(
                unsavedInvitation.expiresOn.getDate() + 1
            );

            unsavedInvitation.givenName = createDto.givenName;

            // create a new membership
            const membership = queryRunner.manager.create(
                OrganisationMembership,
                {
                    invitations: [],
                }
            );
            membership.organisationId = createDto.organisationId;
            membership.userId = savedUser.id;
            membership.invitations?.push(unsavedInvitation);
            membership.roles = [role];

            const savedMembership = await queryRunner.manager.save(membership);
            const foundMembership = await queryRunner.manager.findOne(
                OrganisationMembership,
                {
                    where: {id: savedMembership.id},
                    relations: {
                        invitations: true,
                        organisation: true,
                    },
                }
            );

            if (!foundMembership) {
                this.logger.error("New membership did not save correctly", {
                    createDto,
                    createdBy,
                    createdMembershipId: savedMembership.id,
                });
                throw new InternalServerErrorException(
                    "New membership did not save correctly"
                );
            }

            retrievedMembership = foundMembership;

            const foundInvitation = retrievedMembership.invitations?.find(
                (invitation) =>
                    invitation.expiresOn > new Date() &&
                    invitation.acceptedOn == null
            );

            if (!foundInvitation) {
                this.logger.error("New invitation did not save correctly", {
                    createDto,
                    createdBy,
                    createdMembershipId: savedMembership.id,
                });
                throw new InternalServerErrorException(
                    "New invitation did not save correctly"
                );
            }

            validInvitation = foundInvitation;

            await queryRunner.commitTransaction();
        } catch (error) {
            await queryRunner.rollbackTransaction();
            throw error;
        } finally {
            await queryRunner.release();
        }

        // try to email the invitation
        await this.emailClient.sendMail(
            [validInvitation.emailAddress],
            [],
            `Invitation to join ${retrievedMembership.organisation.name}`,
            createdBy.uuid,
            `You have been invited to join ${
                retrievedMembership.organisation.name
            } by ${
                createdBy.givenName ?? "another member"
            }. Please click the link below to accept the invitation.

            ${this.configService.baseUrl}/accept-invitation/${
                validInvitation.uuid
            }`
        );

        // Do not overwrite an acceptance or revocation during email delivery.
        await this.invitationRepository.update(validInvitation.id, {
            notificationSent: new Date(),
        });
        return this.invitationRepository.findOneOrFail({
            where: {
                id: validInvitation.id,
            },
            relations: {
                organisationMembership: {
                    user: true,
                    roles: true,
                },
            },
        });
    }

    private async canManageInvitationsForThisOrg(parameters: {
        orgId?: number;
        orgUuid?: string;
        user: RequestUser;
    }): Promise<void> {
        const {orgId, orgUuid, user} = parameters;
        if (orgId === undefined && orgUuid === undefined) {
            throw new BadRequestException(
                "Either orgId or orgUuid must be provided"
            );
        }

        // super admin can do anything
        if (user.permissions.includes("modify:all")) {
            return;
        }

        const requesterMembership =
            await this.orgMembershipRepository.findOneOrFail({
                where: {
                    organisation: {
                        ...(orgId === undefined ? {} : {id: orgId}),
                        ...(orgUuid === undefined ? {} : {uuid: orgUuid}),
                    },
                    user: {
                        id: user.id,
                    },
                },
                relations: {
                    roles: true,
                },
            });
        if (
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            requesterMembership.roles?.some((role) => role.name === Roles.owner)
        ) {
            return;
        }

        throw new ForbiddenException(
            "You don't have permission to work with invitations"
        );
    }

    async remove(uuid: string, currentUser: RequestUser): Promise<Invitation> {
        const invitation = await this.invitationRepository.findOneOrFail({
            where: {
                uuid,
            },
            relations: {
                organisationMembership: {organisation: true},
            },
        });

        await this.canManageInvitationsForThisOrg({
            orgId: invitation.organisationMembership.organisation.id,
            user: currentUser,
        });
        return this.invitationRepository.softRemove(invitation);
    }
}
