# PRODUCT API — VARIANT, ORDER & RETURN LIFECYCLE DESIGN

> **Baseline Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Execution Mode:** STRICT READ-ONLY SPECIFICATION  

---

## 1. Problem Statement & Root Cause

1. **The Post-Payment Reservation Fallacy:**
   - During checkout, `reserveStockAtomic` sets `reservedStock = q`.
   - Upon payment capture or COD OTP confirmation, `commitStockAtomic` decrements `reservedStock: -q`, returning `inventory.reservedStock` to **`0`**.
   - The order enters fulfillment (`CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED`) followed by the 14-day customer return window. Throughout this entire window, **`reservedStock === 0`**.
2. **The Flawed Guard in `updateProduct` & `deleteProduct`:**
   - `ProductService.updateProduct` (lines 1270–1273) and `deleteProduct` (lines 1404–1414) only check `reservedStock === 0`.
   - Because `reservedStock === 0`, sellers can omit or delete variants belonging to active orders or delivered orders within the 14-day return window.
3. **The Return Restock Quarantine Trap:**
   - When a customer returns an item whose variant was omitted, `ReturnService.processRefund` (lines 531–552) finds `inv.variantId === null`.
   - It routes the item to `RETIRED_VARIANT_CUSTODY`, emits `return.restock.retired_variant`, and aborts `restockAtomic`.
   - In `reconcileRestockItem` (lines 1012–1016), the system explicitly forbids manual restock of retired SKUs. The physical returned goods are permanently stranded.

---

## 2. Answers to the 7 Critical Questions

### Q1: What happens when ReturnService cannot find the Inventory record at all?
- `ReturnService.processRefund` (lines 507–530) logs `[MISSING_INVENTORY_RECORD]`, tags `items.$.restockStatus = RECONCILIATION_REQUIRED`, emits `return.restock.missing_inventory`, and skips restock. The monetary refund proceeds, but physical inventory tracking is broken. In `reconcileRestockItem` (line 1010), manual restock throws `404 Not Found`.

### Q2: What happens when Inventory exists but `variantId === null`?
- `ReturnService.processRefund` (lines 531–552) logs `[RETIRED_VARIANT_SKU]`, tags `items.$.restockStatus = RETIRED_VARIANT_CUSTODY`, emits `return.restock.retired_variant`, and skips restock. Monetary refund proceeds. In `reconcileRestockItem` (lines 1012–1016), attempting manual restock throws `400 Bad Request` (*"Cannot restock retired SKU into sellable inventory. Physical item must be reconciled as retired custody or discard"*).

### Q3: Can a returned item be restocked after Variant retirement?
- **NO.** The system intentionally locks retired SKUs out of sellable inventory at both automated and manual reconciliation boundaries. Returned physical goods cannot re-enter sellable stock unless the variant is actively re-established in the product catalog.

### Q4: Can a Variant be retired while an order is shipped or within the 14-day return window?
- **Under current code: YES (Vulnerability).** Because `reservedStock === 0`, the fence passes.
- **Under locked design: NO.** Pre-transaction fence checks `EntityOrderRepo` for orders in transit or delivered within 14 days and rejects retirement with `409 Conflict`.

### Q5: Can a product be deleted while a ReturnRequest remains unresolved?
- **Under current code: YES (Vulnerability).** `deleteProduct` executes `inventoryRepo.deleteMany` and `productRepo.deleteOne` without querying returns.
- **Under locked design: NO.** Pre-transaction fence checks `ReturnRequestRepo` for open returns (`REQUESTED`, `APPROVED`, `ITEM_RECEIVED`, `INSPECTED`) and rejects deletion with `409 Conflict`.

### Q6: Does any cancellation or failed-delivery path require the original Inventory record?
- **YES.** Order cancellation and compensation execute `releaseStockAtomic(sku, qty)` or `addStockAtomic(sku, qty)`. If the Inventory record was hard-deleted by `deleteProduct`, these queries find zero matching documents, failing the database operation and leaving orders in an un-compensated error state.

### Q7: Can the system preserve historical order snapshots while still supporting physical inventory reconciliation?
- **YES.** `OrderItem` already captures immutable snapshots (`variantId`, `sku`, `titleSnapshot`, `quantity`, `unitPrice`, `totalPrice`). By preventing the premature deletion of `Inventory` records and gating variant retirement until return windows close, historical financial integrity and physical stock reconciliation coexist safely.

---

## 3. The Definitive 10-State Order Lifecycle Business Rules

| Order / Reservation State | `reservedStock` | Variant Omission Allowed? | Product Deletion Allowed? | Inventory Record Retained? | Restock Re-entry Possible? | Historical Traceability Mechanism |
|---|---|---|---|---|---|---|
| **1. `RESERVED` (Unpaid)** | `> 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | N/A (Stock reserved) | StockReservation document |
| **2. `COMMITTED` (Paid/COD Confirmed)** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on cancel) | OrderItem snapshot |
| **3. `CONFIRMED` (Paid, Unfulfilled)**| `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on cancel) | OrderItem snapshot |
| **4. `PROCESSING` (In Warehouse)** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on cancel) | OrderItem snapshot |
| **5. `SHIPPED` (In Transit)** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on failed delivery) | OrderItem snapshot |
| **6. `DELIVERED` (<= 14 days)** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on return) | OrderItem snapshot |
| **7. `RETURN_REQUESTED`** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on approval) | ReturnRequest + OrderItem |
| **8. `RETURN_APPROVED` (In Transit)** | `= 0` | **NO (409 Conflict)** | **NO (409 Conflict)** | YES | YES (on inspection) | ReturnRequest + OrderItem |
| **9. `RETURNED` / Refunded** | `= 0` | **YES (Soft-retire)** | **NO (Soft-delete only)**| YES | Finalized | ReturnRequest audit log |
| **10. `CANCELLED`** | `= 0` | **YES (Soft-retire)** | **NO (Soft-delete only)**| YES | Finalized | MainOrder status history |

---

## 4. Implementation Design & Transaction Boundaries

### 4.1 Dependency Architecture
`ProductModule` imports pure data modules:
```ts
// src/modules/product/product.module.ts
@Module({
  imports: [
    ProductMongoModule,
    InventoryMongoModule,
    SellingEntityMongoModule,
    UserMongoModule,
    BrandMongoModule,
    CategoryMongoModule,
    PermissionsModule,
    JwtModule,
    OrderMongoModule,  // <-- Imports MainOrderRepo & EntityOrderRepo
    ReturnMongoModule, // <-- Imports ReturnRequestRepo
  ],
  ...
})
```
Because `OrderMongoModule` and `ReturnMongoModule` export only Mongoose repositories and do not import `ProductService` or `ProductModule`, this introduces **ZERO circular dependencies**.

### 4.2 Authoritative Fencing Method in `ProductService`

```ts
private async assertNoActiveOrdersOrReturnsForSku(
  sku: string,
  session?: ClientSession,
): Promise<void> {
  const trimmedSku = (sku || '').trim();

  // 1. Check active unfulfilled orders
  const activeOrderExists = await this.entityOrderRepo.getOne(
    {
      'items.sku': trimmedSku,
      status: {
        $in: [
          EntityOrderStatusEnum.CONFIRMED,
          EntityOrderStatusEnum.PROCESSING,
          EntityOrderStatusEnum.SHIPPED,
        ],
      },
    },
    null,
    session ? { session } : undefined,
  );

  if (activeOrderExists) {
    throw new ConflictException(
      `Cannot retire or delete variant with SKU "${trimmedSku}" because it belongs to an active, unfulfilled order. Wait for order fulfillment.`,
    );
  }

  // 2. Check orders delivered within the 14-day return window
  const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const deliveredInWindowExists = await this.entityOrderRepo.getOne(
    {
      'items.sku': trimmedSku,
      status: EntityOrderStatusEnum.DELIVERED,
      updatedAt: { $gte: fourteenDaysAgo },
    },
    null,
    session ? { session } : undefined,
  );

  if (deliveredInWindowExists) {
    throw new ConflictException(
      `Cannot retire or delete variant with SKU "${trimmedSku}" because it was delivered within the last 14 days and remains eligible for customer returns.`,
    );
  }

  // 3. Check open return requests
  const openReturnExists = await this.returnRequestRepo.getOne(
    {
      'items.sku': trimmedSku,
      status: {
        $in: [
          ReturnStatusEnum.REQUESTED,
          ReturnStatusEnum.APPROVED,
          ReturnStatusEnum.ITEM_RECEIVED,
          ReturnStatusEnum.INSPECTED,
        ],
      },
    },
    null,
    session ? { session } : undefined,
  );

  if (openReturnExists) {
    throw new ConflictException(
      `Cannot retire or delete variant with SKU "${trimmedSku}" because an unresolved return request is currently open for this item.`,
    );
  }
}
```

### 4.3 Integration into `updateProduct` and `deleteProduct`

- **In `updateProduct`:** Called inside `executeUpdate` within the active MongoDB transaction for every omitted variant. If any check fails, the transaction is automatically aborted, and neither the variant nor the inventory is mutated.
- **In `deleteProduct`:** Wrapped in `runSafeTransaction`. Calls `assertNoActiveOrdersOrReturnsForSku` for all SKUs of the product before executing inventory or product deletion.

---

## 5. Concurrency & Failure Protection

- **Race Condition Protection:** If a checkout reservation occurs concurrently with variant retirement, MongoDB transaction isolation guarantees that either:
  1. The checkout transaction commits first, decrementing `availableStock` and incrementing `reservedStock: +q`. The subsequent variant retirement transaction's `reservedStock === 0` fence or order check aborts with `409 Conflict`.
  2. The variant retirement commits first, setting `variantId: null, availableStock: 0`. The subsequent checkout transaction's `availableStock >= q` check aborts with `BadRequestException`.
- **Zero Stranded Physical Items:** Customer returns within the 14-day window are guaranteed to find an active variant, enabling standard automated `restockAtomic` into sellable stock.
