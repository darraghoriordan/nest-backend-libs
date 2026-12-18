import {ApiProperty} from "@nestjs/swagger";
import {
    ArrayNotEmpty,
    ArrayUnique,
    IsArray,
    IsIn,
    IsInt,
} from "class-validator";

export class CreateUpdateMembershipDto {
    @ApiProperty()
    @IsInt()
    userId!: number;

    @ApiProperty({type: String, isArray: true})
    @IsArray()
    @ArrayNotEmpty()
    @ArrayUnique()
    @IsIn(["owner", "member"], {each: true})
    roles!: string[];
}
