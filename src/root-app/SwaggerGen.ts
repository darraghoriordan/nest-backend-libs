import {INestApplication, Injectable, Logger} from "@nestjs/common";
import {DocumentBuilder, SwaggerModule} from "@nestjs/swagger";
import fs from "fs";
import path from "node:path";
import {generateClient} from "../cli/generate-client.js";
import {CoreConfigurationService} from "../core-config/CoreConfigurationService.js";

/* istanbul ignore next */
@Injectable()
export class SwaggerGen {
    constructor(private config: CoreConfigurationService) {}
    private readonly logger = new Logger(SwaggerGen.name);
    public generate(app: INestApplication, pathToSave: string): void {
        if (!this.config.shouldGenerateSwagger) {
            this.logger.log(
                "Skipping swagger model generation for this environment"
            );
            return;
        }
        const config = new DocumentBuilder()
            .addBearerAuth()
            .setTitle(this.config.appTitle)
            .setDescription("Describes the backend api")
            .build();
        const document = SwaggerModule.createDocument(app, config);
        const swaggerPath = this.config.globalPrefix
            ? `${this.config.globalPrefix}/swagger`
            : "swagger";
        SwaggerModule.setup(swaggerPath, app, document);

        fs.mkdirSync(path.dirname(pathToSave), {recursive: true});
        fs.writeFileSync(pathToSave, JSON.stringify(document, undefined, 2));
        if (this.config.shouldAutomaticallyInstallApiModels) {
            const client = this.config.apiClient;
            if (!client)
                throw new Error(
                    "Automatic generation requires apiClient.output and apiClient.packageName"
                );
            void generateClient(client.output, client.packageName, pathToSave)
                .then(() => {
                    this.logger.log("Regenerated API client");
                })
                .catch((error: unknown) => {
                    this.logger.error("API client generation failed", error);
                });
        }
    }
}
