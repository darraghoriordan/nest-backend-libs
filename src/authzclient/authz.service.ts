import {Inject, Injectable, Logger} from "@nestjs/common";
import type {AuthClient, UserInfoResponse} from "@auth0/auth0-auth-js";

@Injectable()
export class AuthZClientService {
    private readonly logger = new Logger(AuthZClientService.name);
    constructor(
        @Inject("AuthzClient")
        private readonly auth0Client: AuthClient
    ) {}

    public async getUser(
        accessToken: string
    ): Promise<UserInfoResponse | undefined> {
        try {
            return await this.auth0Client.getUserInfo({accessToken});
        } catch {
            this.logger.error("Failed to load user from Auth0");
        }
        return undefined;
    }
}
