import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { CartRepo } from '../../models/cart/cart.repository';
import { CartItem } from '../../models/cart/cart.schema';
import { ProductRepo } from '../../models/product/product.repository';
import { ProductApprovalStatusEnum } from '../../common/enums/product-approval-status.enum';
import { EntityStatusEnum } from '../../common/enums/entity-status.enum';
import { SellingEntityRepo } from '../../models/selling-entity/selling-entity.repository';
import { MerchantEligibilityService } from '../selling-entity/merchant-eligibility.service';
import { AddToCartDto } from './dto/add-to-cart.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';

@Injectable()
export class CartService {
  constructor(
    private readonly cartRepo: CartRepo,
    private readonly productRepo: ProductRepo,
    @Optional()
    private readonly merchantEligibilityService?: MerchantEligibilityService,
    @Optional()
    private readonly sellingEntityRepo?: SellingEntityRepo,
  ) {}

  private calculateTotals(items: CartItem[]) {
    let totalQuantity = 0;
    let totalPrice = 0;
    for (const item of items) {
      totalQuantity += item.quantity;
      totalPrice += item.price * item.quantity;
    }
    return {
      totalQuantity,
      totalPrice: Math.round(totalPrice * 100) / 100,
    };
  }

  /**
   * GET /cart
   * يستعلم عن السلة الخاصة بالمشتري حصراً
   * يعيد تقييم صلاحية المنتجات والمتاجر ديناميكياً بدون حذف العناصر غير المتوفرة
   */
  async getCart(customerId: Types.ObjectId) {
    let cart = await this.cartRepo.getOne({ customerId });
    if (!cart) {
      cart = await this.cartRepo.create({
        customerId,
        items: [],
        totalQuantity: 0,
        totalPrice: 0,
      });
    }

    const rawItems = cart.items || [];
    if (rawItems.length === 0) {
      const cartObj = (cart as any).toObject ? (cart as any).toObject() : cart;
      return {
        success: true,
        data: {
          ...cartObj,
          items: [],
          totalQuantity: 0,
          totalPrice: 0,
        },
      };
    }

    // 1. استخراج معرفات المنتجات الفرعية والصالحة
    const validProductIds = Array.from(
      new Set(
        rawItems
          .map((i) => i.productId?.toString())
          .filter((id) => Boolean(id) && Types.ObjectId.isValid(id!)),
      ),
    ).map((id) => new Types.ObjectId(id!));

    const products = await this.productRepo.getAll({
      _id: { $in: validProductIds },
    });
    const productMap = new Map<string, any>(
      products.map((p) => [p._id.toString(), p]),
    );

    // 2. استخراج معرفات الكيانات التجارية للمتاجر
    const merchantIdStrings = Array.from(
      new Set(
        rawItems
          .map((i) => {
            const prod = productMap.get(i.productId?.toString());
            return (prod?.sellingEntityId || i.sellingEntityId)?.toString();
          })
          .filter((id) => Boolean(id) && Types.ObjectId.isValid(id!)),
      ),
    );

    let merchantMap = new Map<string, any>();
    if (this.sellingEntityRepo && merchantIdStrings.length > 0) {
      const merchants = await this.sellingEntityRepo.model
        .find({
          _id: { $in: merchantIdStrings.map((id) => new Types.ObjectId(id!)) },
        })
        .exec();
      merchantMap = new Map<string, any>(
        merchants.map((m) => [m._id.toString(), m]),
      );
    }

    // 3. فحص صلاحية كل عنصر وتضمين إشارات التوفر والسبب
    const annotatedItems = rawItems.map((item) => {
      const itemDoc = (item as any).toObject
        ? (item as any).toObject()
        : { ...item };
      const prodIdStr = item.productId?.toString();
      const prod = prodIdStr ? productMap.get(prodIdStr) : null;

      let isAvailable = true;
      let unavailableReason: string | null = null;

      if (!prod) {
        isAvailable = false;
        unavailableReason = 'المنتج غير موجود أو تم حذفه';
      } else if (
        prod.approvalStatus !== ProductApprovalStatusEnum.APPROVED ||
        (prod as any).isActive === false
      ) {
        isAvailable = false;
        unavailableReason = 'المنتج غير متاح للشراء أو لم يتم اعتماده';
      } else {
        // فحص توافر المواصفة / المتغير
        if (prod.variants && prod.variants.length > 0) {
          const variant = prod.variants.find(
            (v: any) => v.sku === item.variantSku,
          );
          if (!variant || variant.isActive === false) {
            isAvailable = false;
            unavailableReason = 'مواصفات المنتج المحددة غير متوفرة حالياً';
          }
        }

        // فحص أهلية التاجر
        if (isAvailable) {
          const merchantIdStr = (
            prod.sellingEntityId || item.sellingEntityId
          )?.toString();
          const merchant = merchantIdStr
            ? merchantMap.get(merchantIdStr)
            : null;

          if (!merchant) {
            isAvailable = false;
            unavailableReason = 'متجر البائع غير موجود';
          } else if (this.merchantEligibilityService) {
            if (!this.merchantEligibilityService.isEligible(merchant.status)) {
              isAvailable = false;
              if (merchant.status === EntityStatusEnum.PENDING_APPROVAL) {
                unavailableReason =
                  'حساب التاجر قيد المراجعة والاعتماد وغير متاح للشراء';
              } else if (
                merchant.status === EntityStatusEnum.SUSPENDED ||
                merchant.status === EntityStatusEnum.DEACTIVATED
              ) {
                unavailableReason =
                  'متجر البائع معلق حالياً من قبل الإدارة وغير متاح للشراء';
              } else if (merchant.status === EntityStatusEnum.REJECTED) {
                unavailableReason =
                  'متجر البائع غير معتمد أو محظور من قبل الإدارة';
              } else {
                unavailableReason = 'متجر البائع غير متاح للشراء حالياً';
              }
            }
          }
        }
      }

      return {
        ...itemDoc,
        isAvailable,
        unavailableReason,
      };
    });

    // 4. احتساب الإجماليات حصراً من العناصر المتاحة للشراء
    let totalQuantity = 0;
    let totalPrice = 0;
    for (const item of annotatedItems) {
      if (item.isAvailable) {
        totalQuantity += item.quantity;
        totalPrice += (Number(item.price) || 0) * item.quantity;
      }
    }
    totalPrice = Math.round(totalPrice * 100) / 100;

    const cartObj = (cart as any).toObject ? (cart as any).toObject() : cart;
    return {
      success: true,
      data: {
        ...cartObj,
        items: annotatedItems,
        totalQuantity,
        totalPrice,
      },
    };
  }

  /**
   * POST /cart/add
   * إضافة عنصر إلى سلة المشتري مع التحقق الصارم من أهلية التاجر وحالة المنتج
   */
  async addToCart(customerId: Types.ObjectId, dto: AddToCartDto) {
    if (!dto.productId || !Types.ObjectId.isValid(dto.productId)) {
      throw new BadRequestException('معرف المنتج غير صالح');
    }

    // 1. التحقق من وجود المنتج في قاعدة البيانات
    const product = await this.productRepo.getOne({
      _id: new Types.ObjectId(dto.productId),
    });
    if (!product) {
      throw new NotFoundException('المنتج المطلوب غير موجود');
    }

    // 2. التحقق من اعتماد المنتج ونشاطه
    if (
      product.approvalStatus !== ProductApprovalStatusEnum.APPROVED ||
      (product as any).isActive === false
    ) {
      throw new BadRequestException('المنتج غير متاح للشراء أو لم يتم اعتماده بعد');
    }

    // 3. التحقق من مواصفة المنتج المحددة
    let selectedPrice = dto.price || 0;
    if (product.variants && product.variants.length > 0) {
      if (!dto.variantSku) {
        throw new BadRequestException('رمز مواصفة المنتج (SKU) مطلوب');
      }
      const variant = product.variants.find(
        (v: any) => v.sku === dto.variantSku,
      );
      if (!variant || variant.isActive === false) {
        throw new BadRequestException(
          'نوع أو مواصفات المنتج المحددة غير متوفرة حالياً',
        );
      }
      selectedPrice = variant.price;
    }

    // 4. التحقق الصارم من أهلية التاجر التشغيلية عبر قاعدة البيانات
    const effectiveEntityId = product.sellingEntityId || dto.sellingEntityId;
    if (
      !effectiveEntityId ||
      !Types.ObjectId.isValid(effectiveEntityId.toString())
    ) {
      throw new BadRequestException('معرف الكيان التجاري للبائع غير صالح');
    }

    if (this.merchantEligibilityService) {
      await this.merchantEligibilityService.assertEntityEligible(
        effectiveEntityId,
      );
    }

    // 5. استرجاع السلة أو إنشاؤها
    let cart = await this.cartRepo.getOne({ customerId });
    if (!cart) {
      cart = await this.cartRepo.create({
        customerId,
        items: [],
        totalQuantity: 0,
        totalPrice: 0,
      });
    }

    const items: CartItem[] = [...(cart.items || [])];
    const existingIndex = items.findIndex(
      (i) =>
        i.productId.toString() === dto.productId &&
        i.variantSku === dto.variantSku,
    );

    const quantityToAdd = dto.quantity && dto.quantity > 0 ? dto.quantity : 1;

    if (existingIndex > -1) {
      items[existingIndex].quantity += quantityToAdd;
      if (selectedPrice > 0) {
        items[existingIndex].price = selectedPrice;
      }
    } else {
      const title = dto.title || product.title;
      const price = selectedPrice || dto.price || 0;
      const image = dto.image || product.image || '';

      items.push({
        productId: new Types.ObjectId(dto.productId),
        variantSku: dto.variantSku,
        title,
        price,
        quantity: quantityToAdd,
        sellingEntityId: new Types.ObjectId(effectiveEntityId.toString()),
        image,
        vendorName: dto.vendorName || '',
      });
    }

    const totals = this.calculateTotals(items);
    cart.items = items;
    cart.totalQuantity = totals.totalQuantity;
    cart.totalPrice = totals.totalPrice;

    await (cart as any).save();

    return {
      success: true,
      message: 'تمت إضافة المنتج إلى السلة بنجاح',
      data: cart,
    };
  }

  /**
   * PATCH /cart/item
   * تعديل كمية عنصر في السلة مع إعادة التحقق من الأهلية والتوفر
   */
  async updateItemQuantity(customerId: Types.ObjectId, dto: UpdateCartItemDto) {
    const cart = await this.cartRepo.getOne({ customerId });
    if (!cart) {
      throw new NotFoundException('السلة غير موجودة');
    }

    let items: CartItem[] = [...(cart.items || [])];

    if (dto.quantity <= 0) {
      items = items.filter(
        (i) =>
          !(
            i.productId.toString() === dto.productId &&
            i.variantSku === dto.variantSku
          ),
      );
    } else {
      const existingItem = items.find(
        (i) =>
          i.productId.toString() === dto.productId &&
          i.variantSku === dto.variantSku,
      );
      if (!existingItem) {
        throw new NotFoundException('العنصر غير موجود في السلة');
      }

      // إعادة التحقق من وجود المنتج ونشاطه
      if (!dto.productId || !Types.ObjectId.isValid(dto.productId)) {
        throw new BadRequestException('معرف المنتج غير صالح');
      }
      const prod = await this.productRepo.getOne({
        _id: new Types.ObjectId(dto.productId),
      });
      if (!prod) {
        throw new BadRequestException(
          'لا يمكن تعديل كمية منتج غير متوفر أو تم حذفه',
        );
      }
      if (
        prod.approvalStatus !== ProductApprovalStatusEnum.APPROVED ||
        (prod as any).isActive === false
      ) {
        throw new BadRequestException(
          'لا يمكن تعديل كمية منتج غير معتمد أو غير متاح للشراء',
        );
      }

      // إعادة التحقق من توفر المواصفة
      if (prod.variants && prod.variants.length > 0) {
        const variant = prod.variants.find(
          (v: any) => v.sku === dto.variantSku,
        );
        if (!variant || variant.isActive === false) {
          throw new BadRequestException(
            'لا يمكن تعديل كمية مواصفة منتج غير متوفرة',
          );
        }
      }

      // إعادة التحقق من أهلية التاجر عبر قاعدة البيانات
      const merchantId = prod.sellingEntityId || existingItem.sellingEntityId;
      if (this.merchantEligibilityService && merchantId) {
        await this.merchantEligibilityService.assertEntityEligible(merchantId);
      }

      existingItem.quantity = dto.quantity;
    }

    const totals = this.calculateTotals(items);
    cart.items = items;
    cart.totalQuantity = totals.totalQuantity;
    cart.totalPrice = totals.totalPrice;
    await (cart as any).save();

    return {
      success: true,
      data: cart,
    };
  }

  /**
   * DELETE /cart/item
   * حذف عنصر من السلة
   */
  async removeItem(
    customerId: Types.ObjectId,
    productId: string,
    variantSku: string,
  ) {
    const cart = await this.cartRepo.getOne({ customerId });
    if (!cart) {
      throw new NotFoundException('السلة غير موجودة');
    }

    const items = (cart.items || []).filter(
      (i) =>
        !(
          i.productId.toString() === productId && i.variantSku === variantSku
        ),
    );

    const totals = this.calculateTotals(items);
    cart.items = items;
    cart.totalQuantity = totals.totalQuantity;
    cart.totalPrice = totals.totalPrice;
    await (cart as any).save();

    return {
      success: true,
      message: 'تم حذف المنتج من السلة',
      data: cart,
    };
  }

  /**
   * DELETE /cart
   * تفريغ السلة بالكامل
   */
  async clearCart(customerId: Types.ObjectId) {
    const cart = await this.cartRepo.getOne({ customerId });
    if (cart) {
      cart.items = [];
      cart.totalQuantity = 0;
      cart.totalPrice = 0;
      await (cart as any).save();
    }
    return {
      success: true,
      message: 'تم تفريغ السلة بنجاح',
      data: { customerId, items: [], totalQuantity: 0, totalPrice: 0 },
    };
  }
}
