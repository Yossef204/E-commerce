
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { RolesEnum } from '../../common/enums/roles';
import { AccountStatusEnum } from '../../common/enums/account-status';
import { GenderEnum } from '../../common/enums/gender';

export type TUser = User & Document;

@Schema({ timestamps: true, discriminatorKey: 'role' })
export class User {
  _id: Types.ObjectId;

  @Prop({ type: String, minlength: 3, required: true })
  userName: string;

  @Prop({ type: String })
  phoneNumber: string;

  @Prop({ type: String, default: null })
  address: string;

  @Prop({ type: [String], default: [] })
  addresses: string[];

  @Prop({
    type: String,
    enum: Object.values(GenderEnum),
    default: GenderEnum.male,
  })
  gender?: GenderEnum;

  @Prop({
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  email: string;

  @Prop({ type: String, required: true })
  password: string;

  @Prop({ type: String, default: null })
  profilePic: string;

  @Prop({
    type: String,
    enum: Object.values(RolesEnum),
    default: RolesEnum.CUSTOMER,
    lowercase: true,
    trim: true,
  })
  role: RolesEnum;

  @Prop({
    type: String,
    enum: Object.values(AccountStatusEnum),
    default: AccountStatusEnum.ACTIVE,
  })
  status: AccountStatusEnum;

  @Prop({ type: Boolean, default: false })
  isEmailVerified: boolean;

  @Prop({ type: String, default: null })
  emailVerificationOtpHash: string | null;

  @Prop({ type: Date, default: null })
  emailVerificationOtpExpiresAt: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'SellingEntity',
    default: null,
    index: true,
  })
  sellingEntityId?: Types.ObjectId;

  @Prop({
    type: {
      isVerified: { type: Boolean, default: false },
      verifiedAt: { type: Date, default: null },
    },
    default: { isVerified: false, verifiedAt: null },
    _id: false,
  })
  sellerProfile?: {
    isVerified?: boolean;
    verifiedAt?: Date | null;
  };

  @Prop({ type: Number, default: 1 })
  tokenVersion: number;
}

export const userSchema = SchemaFactory.createForClass(User);

// Compound indexes
userSchema.index({ email: 1, status: 1 });
userSchema.index({ email: 1, role: 1 });
