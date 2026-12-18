import {describe, expect, it, vi} from "vitest";
import {AuthZClientService} from "./authz.service.js";
import {AuthzClientProvider} from "./AuthzClientProvider.js";

describe("Auth0 user info", () => {
    it("passes the access token as an option and returns the profile directly", async () => {
        const client = AuthzClientProvider.useFactory({
            auth0Domain: "tenant.example.com",
            auth0ClientId: "client-id",
        } as never);
        const profile = {sub: "user-id", email: "user@example.com"};
        const getUserInfo = vi
            .spyOn(client, "getUserInfo")
            .mockResolvedValue(profile);
        const service = new AuthZClientService(client);

        await expect(service.getUser("test-token")).resolves.toEqual(profile);
        expect(getUserInfo).toHaveBeenCalledWith({accessToken: "test-token"});
    });
});
