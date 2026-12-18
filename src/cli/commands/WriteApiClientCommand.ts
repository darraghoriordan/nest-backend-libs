import type * as yargs from "yargs";
import {generateClient} from "../generate-client.js";

interface ArgumentsType {
    o: string;
    fePath: string;
    itPath: string;
    packageName: string;
}

export class WriteApiClientCommand implements yargs.CommandModule<
    ArgumentsType,
    ArgumentsType
> {
    command = "api:write-client";
    describe = "Generates and builds a TypeScript API client.";

    builder(args: yargs.Argv) {
        return args
            .option("o", {
                type: "string",
                default: "../../libs/shared-api-client",
                describe: "The output directory for the generated client.",
            })
            .option("fePath", {
                type: "string",
                default: "../../apps/frontend",
                describe: "The relative path to the frontend app.",
            })
            .option("itPath", {
                type: "string",
                default: "../../apps/backend-e2e",
                describe: "The relative path to the integration test app.",
            })
            .option("packageName", {
                type: "string",
                demandOption: true,
                describe: "The name of package being created",
            });
    }

    async handler(
        args: yargs.ArgumentsCamelCase<ArgumentsType>
    ): Promise<void> {
        await generateClient(args.o, args.packageName);
    }
}
