import {Module, DynamicModule} from "@nestjs/common";
import {TypeOrmModule} from "@nestjs/typeorm";
import {DatabaseConfigurationService} from "./PostgresDatabaseConfigurationService.js";
import {PostgresTypeOrmConfigurationProvider} from "./PostgresTypeOrmConfigurationProvider.js";

@Module({})
export class PostgresDatabaseModule {
    static forRoot(): DynamicModule {
        return {
            module: PostgresDatabaseModule,
            imports: [
                TypeOrmModule.forRootAsync({
                    useFactory: () =>
                        PostgresTypeOrmConfigurationProvider.getNestTypeOrmConfig(),
                }),
            ],
            exports: [DatabaseConfigurationService, TypeOrmModule],
            providers: [DatabaseConfigurationService],
        };
    }
}
