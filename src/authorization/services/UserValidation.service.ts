import {Injectable, UnauthorizedException} from "@nestjs/common";
import {InjectRepository} from "@nestjs/typeorm";
import {Repository} from "typeorm";
import {AuthZClientService} from "../../authzclient/authz.service.js";
import {User} from "../../user/entities/user.entity.js";
import {AuthConfigurationService} from "../config/AuthConfigurationService.js";
import type {AccessToken} from "../models/AccessToken.js";
import {findApiUser, resolveApplicationUser} from "./application-user.js";

@Injectable()
export class UserValidationService {
    constructor(
        @InjectRepository(User) private readonly users: Repository<User>,
        private readonly authzClient: AuthZClientService,
        private readonly config: AuthConfigurationService
    ) {}

    async validateUser(payload: AccessToken, token: string) {
        const profile = await this.authzClient.getUser(token);
        if (!profile?.email || profile.sub !== payload.sub)
            throw new UnauthorizedException();
        return resolveApplicationUser(
            this.users,
            "auth0UserId",
            {
                id: profile.sub,
                email: profile.email,
                emailVerified: profile.email_verified === true,
                givenName: profile.given_name,
                familyName: profile.family_name,
                name: profile.name,
                picture: profile.picture,
                username: profile.preferred_username,
                permissions: payload.permissions,
            },
            this.config.superUserIds
        );
    }

    findUserByApiKey(apiKey: string) {
        return findApiUser(this.users, apiKey);
    }
}
