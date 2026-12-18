import {AuthClient} from "@auth0/auth0-auth-js";
import {AuthClientConfigurationService} from "./AuthClientConfigurationService.js";

export const AuthzClientProvider = {
    provide: "AuthzClient",
    useFactory: (config: AuthClientConfigurationService) =>
        new AuthClient({
            domain: config.auth0Domain,
            clientId: config.auth0ClientId,
        }),
    inject: [AuthClientConfigurationService],
};
