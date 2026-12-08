import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { PaymentMethodEnum } from '../../common/enums/payment-method.enum';
import { PaymentStatusEnum } from '../../common/enums/payment-status.enum';
import { IPayment } from '../../common/interfaces/payment.interface';

export type TPayment = IPayment & Document;

export enum ProviderRefundStatusEnum {
  IDLE = 'IDLE',
  DISPATCHING = 'DISPATCHING',
  QUARANTINED = 'QUARANTINED',
}

@Schema({ timestamps: true })
export class Payment {
  @Prop({ type: Types.ObjectId, ref: 'MainOrder', required: true })
  mainOrderId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  customerId: Types.ObjectId;

  @Prop({ required: true, type: Number })
  amount: number;

  @Prop({ required: true, type: String, default: 'USD' })
  currency: string;

  @Prop({ required: true, enum: PaymentMethodEnum, type: String })
  paymentMethod: PaymentMethodEnum;

  @Prop({
    required: true,
    enum: PaymentStatusEnum,
    default: PaymentStatusEnum.PENDING,
    type: String,
  })
  status: PaymentStatusEnum;

  @Prop({ required: true, type: String })
  transactionId: string;

  @Prop({ type: String, required: false })
  providerOrderId?: string;

  @Prop({ type: String, required: false })
  providerTransactionId?: string;

  @Prop({ type: String, required: false })
  activeAttemptId?: string;

  @Prop({ required: true, type: String })
  idempotencyKey: string;

  @Prop({ type: Array, default: [] })
  duplicateCaptures?: any[];

  @Prop({ type: Object, default: {} })
  providerMetadata?: Record<string, any>;

  @Prop({
    type: String,
    enum: Object.values(ProviderRefundStatusEnum),
    default: ProviderRefundStatusEnum.IDLE,
    index: true,
  })
  providerRefundStatus?: ProviderRefundStatusEnum;

  @Prop({ type: String, default: null })
  providerRefundLockToken?: string;

  @Prop({ type: Date, default: null })
  providerRefundLockExpiresAt?: Date;

  @Prop({ type: Types.ObjectId, ref: 'ReturnRequest', default: null })
  activeRefundReturnId?: Types.ObjectId;

  @Prop({ type: String, default: null })
  lastRefundError?: string;
}

export const PaymentSchema = SchemaFactory.createForClass(Payment);

PaymentSchema.index(
  { customerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      idempotencyKey: { $type: 'string', $gt: '' },
    },
    name: 'idx_payments_customer_idempotency_partial',
  },
);
PaymentSchema.index({ mainOrderId: 1, status: 1 });
PaymentSchema.index({ customerId: 1, createdAt: -1 });
