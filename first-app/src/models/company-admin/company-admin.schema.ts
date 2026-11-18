import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';

@Schema({ timestamps: true })
export class CompanyAdmin {
  _id: Types.ObjectId;

  @Prop({
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SellingEntity',
    default: null,
    index: true,
  })
  sellingEntityId?: Types.ObjectId;

  @Prop({ type: [String], default: [] })
  permissions?: string[];
}

export const companyAdminSchema = SchemaFactory.createForClass(CompanyAdmin);
