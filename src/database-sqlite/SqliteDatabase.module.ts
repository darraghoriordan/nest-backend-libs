import {Module, DynamicModule} from "@nestjs/common";
import {TypeOrmModule} from "@nestjs/typeorm";
import {SqliteDatabaseConfigurationService} from "./SqliteDatabaseConfigurationService.js";
import {SqliteTypeOrmConfigurationProvider} from "./SqliteTypeOrmConfigurationProvider.js";

@Module({})
export class SqliteDatabaseModule {
    static forRoot(): DynamicModule {
        return {
            module: SqliteDatabaseModule,
            imports: [
                TypeOrmModule.forRootAsync({
                    useFactory: () =>
                        SqliteTypeOrmConfigurationProvider.getNestTypeOrmConfig(),
                }),
            ],
            exports: [SqliteDatabaseConfigurationService, TypeOrmModule],
            providers: [SqliteDatabaseConfigurationService],
        };
    }
}
