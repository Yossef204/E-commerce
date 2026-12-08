import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { CreateCompanyDto } from '../dto/create-company.dto';
import { CreateIndependentSellerDto } from '../dto/create-independent-seller.dto';
import { SellingEntity } from '../../../models/selling-entity/selling-entity.schema';
import { EntityTypeEnum } from '../../../common/enums/entity-type.enum';
import { EntityStatusEnum } from '../../../common/enums/entity-status.enum';

@Injectable()
export class SellingEntityFactory {
  createCompanyEntity(
    ownerId: Types.ObjectId,
    createCompanyDto: CreateCompanyDto,
  ): SellingEntity {
    const entity = new SellingEntity();
    const effectiveLegalName = (createCompanyDto.legalName || (createCompanyDto as any).companyLegalName || '').trim();
    entity.legalName = effectiveLegalName;
    entity.tradeName = (createCompanyDto.tradeName || createCompanyDto.brandName || effectiveLegalName).trim();
    entity.type = EntityTypeEnum.COMPANY;
    entity.status = EntityStatusEnum.PENDING_APPROVAL;
    entity.primaryOwnerId = ownerId;
    entity.businessDetails = {
      taxNumber: createCompanyDto.taxNumber || (createCompanyDto as any).taxCardNumber,
      commercialRegister: createCompanyDto.commercialRegister || (createCompanyDto as any).commercialRegisterNumber,
      phone: createCompanyDto.phone,
      address: createCompanyDto.address,
    };
    return entity;
  }

  createIndependentSellerEntity(
    ownerId: Types.ObjectId,
    createIndependentSellerDto: CreateIndependentSellerDto,
  ): SellingEntity {
    const entity = new SellingEntity();
    const effectiveLegalName = (createIndependentSellerDto.legalName || createIndependentSellerDto.tradeName || '').trim();
    entity.legalName = effectiveLegalName;
    entity.tradeName = (createIndependentSellerDto.tradeName || effectiveLegalName).trim();
    entity.type = EntityTypeEnum.INDEPENDENT_SELLER;
    entity.status = EntityStatusEnum.PENDING_APPROVAL;
    entity.primaryOwnerId = ownerId;
    entity.businessDetails = {
      taxNumber: createIndependentSellerDto.taxNumber || createIndependentSellerDto.nationalId,
      commercialRegister: undefined,
      phone: createIndependentSellerDto.phone,
      address: createIndependentSellerDto.address,
    };
    return entity;
  }
}
