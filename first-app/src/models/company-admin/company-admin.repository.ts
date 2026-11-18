import { AbstractRepo } from '../abstract.repository';
import { ICompanyAdmin } from '../../common/interfaces/user.interface';
import { Model } from 'mongoose';
import { CompanyAdmin } from './company-admin.schema';
import { InjectModel } from '@nestjs/mongoose';
import { Injectable } from '@nestjs/common';

@Injectable()
export class CompanyAdminRepo extends AbstractRepo<ICompanyAdmin> {
  constructor(
    @InjectModel(CompanyAdmin.name) companyAdminModel: Model<ICompanyAdmin>,
  ) {
    super(companyAdminModel);
  }
}
