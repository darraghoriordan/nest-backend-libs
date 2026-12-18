import {Injectable} from "@nestjs/common";
import {InjectRepository} from "@nestjs/typeorm";
import {Repository} from "typeorm";
import {User} from "../../user/entities/user.entity.js";
import {BetterAuthConfigurationService} from "../config/BetterAuthConfigurationService.js";
import type {AuthenticatedUserProfile} from "../models/AuthenticatedUserProfile.js";
import {findApiUser, resolveApplicationUser} from "./application-user.js";

@Injectable()
export class BetterAuthUserValidationService {
    constructor(
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly config: BetterAuthConfigurationService
    ) {}

    validateUser(profile: AuthenticatedUserProfile) {
        return resolveApplicationUser(
            this.users,
            "authProviderUserId",
            profile,
            this.config.superUserIds
        );
    }

    findUserByApiKey(apiKey: string) {
        return findApiUser(this.users, apiKey);
    }
}
