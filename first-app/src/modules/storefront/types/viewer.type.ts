import { ObjectType, Field, ID } from '@nestjs/graphql';

@ObjectType('Viewer')
export class ViewerType {
  @Field(() => ID)
  id: string;

  @Field(() => String, { nullable: true })
  email?: string;

  @Field(() => String)
  role: string;

  @Field(() => String, { nullable: true })
  sellingEntityId?: string;
}
