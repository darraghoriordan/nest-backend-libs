import {ApiProperty} from "@nestjs/swagger";
import {
    Column,
    CreateDateColumn,
    Entity,
    Generated,
    Index,
    ManyToOne,
    PrimaryGeneratedColumn,
    Relation,
    RelationId,
    UpdateDateColumn,
} from "typeorm";
import {User} from "../user/entities/user.entity.js";

@Entity()
export class UserApiKey {
    @PrimaryGeneratedColumn()
    @ApiProperty()
    id!: number;

    @Column("uuid", {
        name: "uuid",
        default: () => "uuid_generate_v4()",
    })
    @Generated("uuid")
    @ApiProperty()
    @Index()
    public uuid!: string;

    @Column({name: "apiKey", unique: true, select: false})
    keyDigest!: string;

    @ApiProperty()
    @Column()
    description!: string;

    @ManyToOne(() => User)
    user!: Relation<User>;

    @ApiProperty()
    @RelationId((userApiKey: any) => userApiKey.user)
    userId!: number;

    @CreateDateColumn()
    @ApiProperty()
    createdDate!: Date;

    @UpdateDateColumn()
    @ApiProperty()
    updateDate!: Date;
}

export class IssuedApiKey extends UserApiKey {
    @ApiProperty()
    apiKey!: string;
}
