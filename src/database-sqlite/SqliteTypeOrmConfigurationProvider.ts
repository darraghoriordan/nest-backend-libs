import {TypeOrmModuleOptions} from "@nestjs/typeorm";
import path from "path";
import {DataSourceOptions} from "typeorm";
import url from "url";

export class SqliteTypeOrmConfigurationProvider {
    /**
     * This method uses process.env directly because it is also used in a node script that doesn't have access
     * to NestJS injection.
     * @returns
     */
    public static getTypeOrmConfig(): DataSourceOptions {
        const directoryName = path.dirname(url.fileURLToPath(import.meta.url));
        const databasePath = process.env.APP_SQLITE_DATABASE_PATH;

        if (!databasePath) {
            throw new Error("APP_SQLITE_DATABASE_PATH is required");
        }

        const nodeModuleCorePath = path.join(
            process.env.CORE_MODULE_ENTITY_PATH ?? "..",
            "**",
            "*.entity.{ts,js}"
        );

        const appModulePath = path.join(
            process.env.APP_MODULE_ENTITY_PATH ??
                "../../../../../apps/backend/dist",
            "**",
            "*.entity.{ts,js}"
        );

        const migrationsPath = path.join(
            process.env.MIGRATIONS_PATH ?? "../../../../../apps/backend/dist",
            "**",
            "migrations",
            "*.{ts,js}"
        );
        console.log("Using database configuration paths", {
            appModulePath,
            moduleLocalPath: directoryName,
            migrationsPath,
            nodeModuleCorePath,
            pwd: process.cwd(),
        });

        return {
            type: "better-sqlite3",
            database: databasePath,
            logging: false,
            migrationsTableName: "migrations",
            migrationsRun: false,
            synchronize: false,
            entities: [nodeModuleCorePath, appModulePath],
            migrations: [migrationsPath],
        };
    }

    public static getNestTypeOrmConfig(): TypeOrmModuleOptions {
        return {
            ...SqliteTypeOrmConfigurationProvider.getTypeOrmConfig(),
            autoLoadEntities: true,
        };
    }
}
