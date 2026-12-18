import {User} from "../user/entities/user.entity.js";
import {Injectable, NotFoundException} from "@nestjs/common";
import {InjectRepository} from "@nestjs/typeorm";
import {nanoid} from "nanoid";
import {Repository} from "typeorm";
import {digestApiKey} from "./digest-api-key.js";
import {IssuedApiKey, UserApiKey} from "./userApiKey.entity.js";

@Injectable()
export class UserApiKeyService {
    // private readonly logger = new Logger(UserApiKeyService.name);
    constructor(
        @InjectRepository(UserApiKey)
        private repository: Repository<UserApiKey>
    ) {}

    async getAllForUser(uuid: string): Promise<UserApiKey[]> {
        return this.repository.find({
            where: {
                user: {uuid},
            },
        });
    }
    async findOneByKey(apiKey: string): Promise<UserApiKey> {
        return this.repository.findOneOrFail({
            where: {keyDigest: digestApiKey(apiKey), user: {blocked: false}},
            relations: {
                user: true,
            },
        });
    }
    /**
     * When working on keys with the api, use an id to find the key
     * @param id
     * @returns
     */
    async findOneById(id: number): Promise<UserApiKey> {
        return this.repository.findOneOrFail({
            where: {id},
            relations: {
                user: true,
            },
        });
    }

    async refreshKeyValue(
        uuid: string,
        currentUserUuid: string
    ): Promise<IssuedApiKey> {
        const userApiKey = await this.repository.findOneBy({
            uuid,
            user: {uuid: currentUserUuid},
        });
        if (!userApiKey) {
            throw new NotFoundException();
        }

        return this.issue(userApiKey);
    }

    async createKey(
        currentUserId: number,
        description: string
    ): Promise<IssuedApiKey> {
        const userApiKey = new UserApiKey();
        userApiKey.description = description;
        userApiKey.user = new User();
        userApiKey.user.id = currentUserId;
        return this.issue(userApiKey);
    }

    private async issue(record: UserApiKey): Promise<IssuedApiKey> {
        const apiKey = "mKey_" + nanoid(32);
        record.keyDigest = digestApiKey(apiKey);
        const saved = await this.repository.save(record);
        return Object.assign(new IssuedApiKey(), {
            id: saved.id,
            uuid: saved.uuid,
            description: saved.description,
            createdDate: saved.createdDate,
            updateDate: saved.updateDate,
            userId: saved.userId,
            apiKey,
        });
    }

    async remove(uuid: string, currentUserUuid: string): Promise<boolean> {
        const userApiKey = await this.repository.findOneBy({
            uuid,
            user: {uuid: currentUserUuid},
        });
        if (!userApiKey) {
            throw new NotFoundException();
        }
        // note, no soft delete here. Once a key is gone it should be gone
        await this.repository.remove(userApiKey);
        return true;
    }
}
