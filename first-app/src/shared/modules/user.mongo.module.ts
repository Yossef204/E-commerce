import { Module } from '@nestjs/common';
import { UserRepo } from '../../models/user/user.repository';
import { MongooseModule } from '@nestjs/mongoose';
import { User, userSchema } from '../../models/user/user.schema';
import { Admin, adminSchema } from '../../models/admin/admin.schema';
import { Seller, sellerSchema } from '../../models/seller/seller.schema';
import {
  Customer,
  customerSchema,
} from '../../models/customer/customer.schema';
import {
  CompanyAdmin,
  companyAdminSchema,
} from '../../models/company-admin/company-admin.schema';
import { SellerRepo } from '../../models/seller/seller.repository';
import { AdminRepo } from '../../models/admin/admin.repository';
import { CustomerRepo } from '../../models/customer/customer.repository';
import { CompanyAdminRepo } from '../../models/company-admin/company-admin.repository';
import { RolesEnum } from '../../common/enums/roles';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: User.name,
        schema: userSchema,
        discriminators: [
          { name: Customer.name, schema: customerSchema, value: RolesEnum.CUSTOMER },
          { name: Seller.name, schema: sellerSchema, value: RolesEnum.SELLER },
          { name: CompanyAdmin.name, schema: companyAdminSchema, value: RolesEnum.COMPANY_ADMIN },
          { name: Admin.name, schema: adminSchema, value: RolesEnum.ADMIN },
        ],
      },
    ]),
  ],
  controllers: [],
  providers: [UserRepo, SellerRepo, AdminRepo, CustomerRepo, CompanyAdminRepo],
  exports: [UserRepo, SellerRepo, AdminRepo, CustomerRepo, CompanyAdminRepo],
})
export class UserMongoModule {}
