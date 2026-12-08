import mongoose from 'mongoose';
import * as dotenv from 'dotenv';

dotenv.config();

export interface BackfillOptions {
  connection?: mongoose.Connection;
  dbUrl?: string;
  execute?: boolean;
  batchSize?: number;
  logger?: (msg: string) => void;
}

export type BackfillRecordStatus =
  | 'MATCHED'
  | 'UPDATED'
  | 'PARENT_PRODUCT_MISSING'
  | 'VARIANT_SKU_NOT_FOUND_IN_PARENT'
  | 'AMBIGUOUS_VARIANT_SKU_IN_PARENT'
  | 'GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT'
  | 'CASE_MISMATCH_SUSPECT'
  | 'WHITESPACE_MISMATCH_SUSPECT'
  | 'INVALID_PRODUCT_REFERENCE'
  | 'INVALID_VARIANT_REFERENCE'
  | 'CONCURRENT_MODIFICATION_SKIPPED'
  | 'FAILED';

export interface BackfillRecordDetail {
  sku: string;
  inventoryId: string;
  variantId?: string;
  productId?: string;
  status: BackfillRecordStatus;
  diagnosticNotes?: string;
  error?: string;
}

export interface BackfillResult {
  dryRun: boolean;
  totalInspected: number;
  matched: number;
  updated: number;
  skipped: number;
  unresolved: number;
  failed: number;
  countsByStatus: Record<BackfillRecordStatus, number>;
  details: BackfillRecordDetail[];
}

export interface VerificationResult {
  totalInventories: number;
  populatedVariantIdCount: number;
  nullVariantIdCount: number;
  activeVariantsWithoutInventoryVariantId: number;
  danglingVariantIds: number;
  duplicateInventoryCount: number;
  skuMismatchedVariantCount: number;
  productVariantDefectCount: number;
  isValid: boolean;
  details: {
    missingVariantIds: string[]; // SKUs of active variants without matching variantId in inventory
    danglingVariantIds: string[]; // Inventory IDs whose variantId does not exist on its parent product
    skuMismatchedVariantIds: string[]; // Inventory IDs where inventory.sku !== matchedVariant.sku
    duplicateInventoryGroups: Array<{
      productId: string;
      sku: string;
      count: number;
      inventoryIds: string[];
    }>;
    duplicateVariantIdsInProducts: Array<{
      productId: string;
      variantId: string;
    }>;
    duplicateVariantSkusInProducts: Array<{
      productId: string;
      sku: string;
    }>;
    orphanedInventoryIds: string[]; // Inventory IDs whose productId does not exist in products collection
    invalidVariantIds: string[]; // Inventory IDs with malformed/unparseable variantId strings
    ambiguousVariantReferences: string[]; // Inventory IDs where multiple variants in parent share the same variantId
  };
}

/**
 * Backfill utility to associate legacy Inventory records with authoritative ProductVariant _ids.
 *
 * Safety Invariants:
 * 1. Ownership-correlated matching: strictly queries parent Product whose _id === invDoc.productId.
 * 2. Ambiguity rejection: only assigns variantId when exactly one variant matches in the parent Product.
 * 3. Diagnostics only for non-exact matches: global SKU, case mismatch, or whitespace mismatch are
 *    diagnostics for manual reconciliation and NEVER authorize database writes.
 * 4. Unmatched records remain untouched: unmatched records do NOT receive variantId: null and are NOT
 *    classified as retired.
 * 5. Conditional concurrency updates: updates condition on exact _id, productId, sku, and empty variantId.
 * 6. Dry-run by default: performs zero database writes unless options.execute === true.
 */
export async function backfillInventoryVariantIds(
  options: BackfillOptions = {},
): Promise<BackfillResult> {
  const isExecute = Boolean(options.execute);
  const batchSize = options.batchSize || 100;
  const log = options.logger || console.log;

  let connection = options.connection;
  let shouldCloseConnection = false;

  if (!connection) {
    const connectionUrl =
      options.dbUrl ||
      process.env.MONGO_URI ||
      process.env.DB_URL ||
      'mongodb://localhost:27017/nest';
    connection = await mongoose.createConnection(connectionUrl).asPromise();
    shouldCloseConnection = true;
  }

  log('================================================================');
  log(
    `🔄 Starting Inventory variantId Backfill [Mode: ${isExecute ? 'EXECUTE' : 'DRY-RUN'}]`,
  );
  log('================================================================');

  const countsByStatus: Record<BackfillRecordStatus, number> = {
    MATCHED: 0,
    UPDATED: 0,
    PARENT_PRODUCT_MISSING: 0,
    VARIANT_SKU_NOT_FOUND_IN_PARENT: 0,
    AMBIGUOUS_VARIANT_SKU_IN_PARENT: 0,
    GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT: 0,
    CASE_MISMATCH_SUSPECT: 0,
    WHITESPACE_MISMATCH_SUSPECT: 0,
    INVALID_PRODUCT_REFERENCE: 0,
    INVALID_VARIANT_REFERENCE: 0,
    CONCURRENT_MODIFICATION_SKIPPED: 0,
    FAILED: 0,
  };

  const result: BackfillResult = {
    dryRun: !isExecute,
    totalInspected: 0,
    matched: 0,
    updated: 0,
    skipped: 0,
    unresolved: 0,
    failed: 0,
    countsByStatus,
    details: [],
  };

  try {
    const inventoryCollection = connection.collection('inventories');
    const productCollection = connection.collection('products');

    // Find all inventory records with null, missing, or empty variantId
    const filter = {
      $or: [
        { variantId: null },
        { variantId: { $exists: false } },
        { variantId: '' },
      ],
    };

    const cursor = inventoryCollection.find(filter).batchSize(batchSize);

    for await (const invDoc of cursor) {
      result.totalInspected++;
      const sku = invDoc.sku;
      const invIdStr = invDoc._id?.toString() || '';
      const rawProductId = invDoc.productId;

      try {
        // 1. Validate Product reference on Inventory document
        if (!rawProductId || !mongoose.Types.ObjectId.isValid(rawProductId.toString())) {
          countsByStatus.INVALID_PRODUCT_REFERENCE++;
          result.unresolved++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            status: 'INVALID_PRODUCT_REFERENCE',
            diagnosticNotes: `Inventory record has missing or invalid productId reference: ${rawProductId}`,
          });
          continue;
        }

        const parentProductObjectId = new mongoose.Types.ObjectId(rawProductId.toString());

        // 2. Query exact parent Product by _id
        const parentProduct = await productCollection.findOne({
          $or: [
            { _id: parentProductObjectId },
            { _id: rawProductId.toString() },
          ],
        });

        if (!parentProduct) {
          // Parent product missing - check if SKU exists globally in another product for diagnostics
          const globalProduct = await productCollection.findOne({
            'variants.sku': sku,
          });

          if (globalProduct) {
            countsByStatus.GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT++;
            result.unresolved++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: rawProductId.toString(),
              status: 'GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT',
              diagnosticNotes: `Parent Product ${rawProductId} does not exist, but SKU matches different Product ${globalProduct._id.toString()}`,
            });
          } else {
            countsByStatus.PARENT_PRODUCT_MISSING++;
            result.unresolved++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: rawProductId.toString(),
              status: 'PARENT_PRODUCT_MISSING',
              diagnosticNotes: `Parent Product ${rawProductId} does not exist in products collection`,
            });
          }
          // Unmatched record remains untouched. DO NOT set variantId: null!
          continue;
        }

        const variants = Array.isArray(parentProduct.variants) ? parentProduct.variants : [];

        // 3. Search for exact SKU in parent Product variants
        const exactMatches = variants.filter(
          (v: any) => v && typeof v === 'object' && v.sku === sku,
        );

        if (exactMatches.length > 1) {
          // Multiple candidate variants with exact same SKU in parent product -> Ambiguous!
          countsByStatus.AMBIGUOUS_VARIANT_SKU_IN_PARENT++;
          result.unresolved++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            productId: parentProduct._id.toString(),
            status: 'AMBIGUOUS_VARIANT_SKU_IN_PARENT',
            diagnosticNotes: `Parent Product ${parentProduct._id} contains ${exactMatches.length} variants with duplicate SKU "${sku}"`,
          });
          // DO NOT select first variant. DO NOT write anything.
          continue;
        }

        if (exactMatches.length === 0) {
          // Exact SKU not found in parent Product - run non-destructive diagnostics
          const trimmedSku = (sku || '').trim();
          const whitespaceMatch = variants.find(
            (v: any) =>
              v &&
              typeof v.sku === 'string' &&
              v.sku.trim() === trimmedSku &&
              v.sku !== sku,
          );

          if (whitespaceMatch) {
            countsByStatus.WHITESPACE_MISMATCH_SUSPECT++;
            result.unresolved++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: parentProduct._id.toString(),
              status: 'WHITESPACE_MISMATCH_SUSPECT',
              diagnosticNotes: `Parent Product contains variant with SKU "${whitespaceMatch.sku}" differing only in whitespace from inventory SKU "${sku}"`,
            });
            // Whitespace mismatch is diagnostic only. DO NOT write or normalize.
            continue;
          }

          const lowerSku = trimmedSku.toLowerCase();
          const caseMatch = variants.find(
            (v: any) =>
              v &&
              typeof v.sku === 'string' &&
              v.sku.trim().toLowerCase() === lowerSku &&
              v.sku !== sku,
          );

          if (caseMatch) {
            countsByStatus.CASE_MISMATCH_SUSPECT++;
            result.unresolved++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: parentProduct._id.toString(),
              status: 'CASE_MISMATCH_SUSPECT',
              diagnosticNotes: `Parent Product contains variant with SKU "${caseMatch.sku}" differing only in casing from inventory SKU "${sku}"`,
            });
            // Case mismatch is diagnostic only. DO NOT write or normalize.
            continue;
          }

          // Check if exact SKU exists in a different product
          const otherProduct = await productCollection.findOne({
            _id: { $ne: parentProduct._id },
            'variants.sku': sku,
          });

          if (otherProduct) {
            countsByStatus.GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT++;
            result.unresolved++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: parentProduct._id.toString(),
              status: 'GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT',
              diagnosticNotes: `Exact SKU "${sku}" not found in parent Product ${parentProduct._id}, but exists in foreign Product ${otherProduct._id.toString()}`,
            });
            // Cross-product match is NEVER authorization to write.
            continue;
          }

          countsByStatus.VARIANT_SKU_NOT_FOUND_IN_PARENT++;
          result.unresolved++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            productId: parentProduct._id.toString(),
            status: 'VARIANT_SKU_NOT_FOUND_IN_PARENT',
            diagnosticNotes: `Parent Product ${parentProduct._id} exists but does not contain variant with SKU "${sku}"`,
          });
          // Unmatched record remains untouched. DO NOT set variantId: null!
          continue;
        }

        // 4. Exactly one matching variant found in parent Product
        const matchedVariant = exactMatches[0];
        if (!matchedVariant || !matchedVariant._id) {
          countsByStatus.INVALID_VARIANT_REFERENCE++;
          result.unresolved++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            productId: parentProduct._id.toString(),
            status: 'INVALID_VARIANT_REFERENCE',
            diagnosticNotes: `Matched variant in parent Product lacks valid _id`,
          });
          continue;
        }

        const variantIdStr = matchedVariant._id.toString();
        if (!mongoose.Types.ObjectId.isValid(variantIdStr)) {
          countsByStatus.INVALID_VARIANT_REFERENCE++;
          result.unresolved++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            productId: parentProduct._id.toString(),
            status: 'INVALID_VARIANT_REFERENCE',
            diagnosticNotes: `Matched variant _id "${variantIdStr}" is not a valid MongoDB ObjectId`,
          });
          continue;
        }

        if (isExecute) {
          // Conditional and concurrency-safe update filter
          const conditionalFilter = {
            _id: invDoc._id,
            productId: invDoc.productId,
            sku: invDoc.sku,
            $or: [
              { variantId: null },
              { variantId: { $exists: false } },
              { variantId: '' },
            ],
          };

          const updateRes = await inventoryCollection.updateOne(
            conditionalFilter,
            { $set: { variantId: variantIdStr } },
          );

          if (updateRes.modifiedCount > 0) {
            countsByStatus.UPDATED++;
            result.matched++;
            result.updated++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              variantId: variantIdStr,
              productId: parentProduct._id.toString(),
              status: 'UPDATED',
              diagnosticNotes: `Successfully backfilled variantId from parent Product`,
            });
          } else {
            // Concurrent modification: record was updated concurrently or variantId was already set
            countsByStatus.CONCURRENT_MODIFICATION_SKIPPED++;
            result.skipped++;
            result.details.push({
              sku,
              inventoryId: invIdStr,
              productId: parentProduct._id.toString(),
              status: 'CONCURRENT_MODIFICATION_SKIPPED',
              diagnosticNotes: `Conditional update matched 0 documents (record changed or variantId already populated)`,
            });
          }
        } else {
          // Dry-run mode: record match without performing database write
          countsByStatus.MATCHED++;
          result.matched++;
          result.details.push({
            sku,
            inventoryId: invIdStr,
            variantId: variantIdStr,
            productId: parentProduct._id.toString(),
            status: 'MATCHED',
            diagnosticNotes: `[Dry-run] Eligible for variantId backfill from parent Product`,
          });
        }
      } catch (err: any) {
        countsByStatus.FAILED++;
        result.failed++;
        result.details.push({
          sku,
          inventoryId: invIdStr,
          status: 'FAILED',
          error: err.message,
        });
        log(`❌ Error processing inventory record ${invIdStr} (SKU: ${sku}): ${err.message}`);
      }
    }

    log(`\n📊 Backfill Execution Summary:`);
    log(`  - Mode: ${isExecute ? 'EXECUTE (Applied to DB)' : 'DRY-RUN (Zero DB writes)'}`);
    log(`  - Total Inspected: ${result.totalInspected}`);
    log(`  - Variants Matched: ${result.matched}`);
    log(`  - Inventories Updated: ${result.updated}`);
    log(`  - Skipped (Concurrency): ${result.skipped}`);
    log(`  - Unresolved Records: ${result.unresolved}`);
    log(`    * Parent Product Missing: ${countsByStatus.PARENT_PRODUCT_MISSING}`);
    log(`    * Variant SKU Not Found in Parent: ${countsByStatus.VARIANT_SKU_NOT_FOUND_IN_PARENT}`);
    log(`    * Ambiguous Variant SKU in Parent: ${countsByStatus.AMBIGUOUS_VARIANT_SKU_IN_PARENT}`);
    log(`    * Global Match on Different Product: ${countsByStatus.GLOBAL_SKU_MATCH_DIFFERENT_PRODUCT}`);
    log(`    * Whitespace Mismatch Suspect: ${countsByStatus.WHITESPACE_MISMATCH_SUSPECT}`);
    log(`    * Case Mismatch Suspect: ${countsByStatus.CASE_MISMATCH_SUSPECT}`);
    log(`    * Invalid Product Reference: ${countsByStatus.INVALID_PRODUCT_REFERENCE}`);
    log(`    * Invalid Variant Reference: ${countsByStatus.INVALID_VARIANT_REFERENCE}`);
    log(`  - Failures (Errors): ${result.failed}`);
    log('================================================================\n');

    return result;
  } finally {
    if (shouldCloseConnection) {
      await connection.close();
    }
  }
}

/**
 * Post-backfill verification function.
 * Audits all inventory records and active product variants for consistency.
 */
export async function verifyInventoryVariantIds(
  options: BackfillOptions = {},
): Promise<VerificationResult> {
  const log = options.logger || console.log;

  let connection = options.connection;
  let shouldCloseConnection = false;

  if (!connection) {
    const connectionUrl =
      options.dbUrl ||
      process.env.MONGO_URI ||
      process.env.DB_URL ||
      'mongodb://localhost:27017/nest';
    connection = await mongoose.createConnection(connectionUrl).asPromise();
    shouldCloseConnection = true;
  }

  try {
    const inventoryCollection = connection.collection('inventories');
    const productCollection = connection.collection('products');

    const totalInventories = await inventoryCollection.countDocuments();
    const populatedVariantIdCount = await inventoryCollection.countDocuments({
      variantId: { $ne: null, $exists: true, $nin: [null, ''] },
    });
    const nullVariantIdCount = await inventoryCollection.countDocuments({
      $or: [
        { variantId: null },
        { variantId: { $exists: false } },
        { variantId: '' },
      ],
    });

    const missingVariantIds: string[] = [];
    const danglingVariantIds: string[] = [];
    const skuMismatchedVariantIds: string[] = [];
    const duplicateInventoryGroups: Array<{
      productId: string;
      sku: string;
      count: number;
      inventoryIds: string[];
    }> = [];
    const duplicateVariantIdsInProducts: Array<{
      productId: string;
      variantId: string;
    }> = [];
    const duplicateVariantSkusInProducts: Array<{
      productId: string;
      sku: string;
    }> = [];
    const orphanedInventoryIds: string[] = [];
    const invalidVariantIds: string[] = [];
    const ambiguousVariantReferences: string[] = [];

    // A1: Detect duplicate Inventory documents grouped by (productId, sku) using aggregation if available
    if (typeof (inventoryCollection as any).aggregate === 'function') {
      try {
        const dupCursor = (inventoryCollection as any).aggregate([
          {
            $group: {
              _id: { productId: '$productId', sku: '$sku' },
              count: { $sum: 1 },
              ids: { $push: '$_id' },
            },
          },
          { $match: { count: { $gt: 1 } } },
        ]);
        if (dupCursor && dupCursor[Symbol.asyncIterator]) {
          for await (const dup of dupCursor) {
            duplicateInventoryGroups.push({
              productId: dup._id?.productId ? dup._id.productId.toString() : 'UNKNOWN',
              sku: dup._id?.sku || 'UNKNOWN',
              count: dup.count,
              inventoryIds: (dup.ids || []).map((id: any) => id?.toString()),
            });
          }
        }
      } catch (aggErr) {
        // Aggregation not supported in current environment/mock; fallback to per-variant checks
      }
    }

    // 1. Check all active product variants and detect product-level defects & duplicate inventory records
    const productsCursor = productCollection.find({});
    for await (const prod of productsCursor) {
      if (!Array.isArray(prod.variants)) continue;
      const seenVariantIdsInProd = new Set<string>();
      const seenSkusInProd = new Set<string>();

      for (const variant of prod.variants) {
        // A3: Detect duplicate variant IDs within the same Product
        if (variant._id) {
          const vIdStr = variant._id.toString();
          if (seenVariantIdsInProd.has(vIdStr)) {
            duplicateVariantIdsInProducts.push({
              productId: prod._id.toString(),
              variantId: vIdStr,
            });
          } else {
            seenVariantIdsInProd.add(vIdStr);
          }
        }

        // A3: Detect duplicate variant SKUs within the same Product
        if (variant.sku) {
          const vSku = variant.sku;
          if (seenSkusInProd.has(vSku)) {
            duplicateVariantSkusInProducts.push({
              productId: prod._id.toString(),
              sku: vSku,
            });
          } else {
            seenSkusInProd.add(vSku);
          }
        }

        if (!variant.sku) continue;

        // A1: Resolve ALL inventory records matching this (productId, sku) association
        let matchingInvs: any[] = [];
        if (typeof inventoryCollection.find === 'function') {
          const invCursor = inventoryCollection.find({
            sku: variant.sku,
            productId: prod._id,
          });
          if (invCursor && typeof (invCursor as any).toArray === 'function') {
            matchingInvs = await (invCursor as any).toArray();
          } else if (invCursor && invCursor[Symbol.asyncIterator]) {
            for await (const item of invCursor) {
              matchingInvs.push(item);
            }
          }
        }
        if (matchingInvs.length === 0 && typeof inventoryCollection.findOne === 'function') {
          const singleInv = await inventoryCollection.findOne({
            sku: variant.sku,
            productId: prod._id,
          });
          if (singleInv) {
            matchingInvs.push(singleInv);
          }
        }

        const variantIdStr = variant._id?.toString();

        if (matchingInvs.length === 0) {
          missingVariantIds.push(variant.sku);
        } else {
          // A1: If duplicate Inventory records exist for the same (productId, sku), record and fail
          if (matchingInvs.length > 1) {
            const alreadyCaptured = duplicateInventoryGroups.some(
              (g) => g.productId === prod._id.toString() && g.sku === variant.sku,
            );
            if (!alreadyCaptured) {
              duplicateInventoryGroups.push({
                productId: prod._id.toString(),
                sku: variant.sku,
                count: matchingInvs.length,
                inventoryIds: matchingInvs.map((i: any) => i._id?.toString()),
              });
            }
            missingVariantIds.push(variant.sku);
          } else {
            const singleInv = matchingInvs[0];
            if (!singleInv || singleInv.variantId !== variantIdStr) {
              missingVariantIds.push(variant.sku);
            }
          }
        }
      }
    }

    // 2. Check all populated inventories: variantId must point to an actual variant in its parent product
    const populatedCursor = inventoryCollection.find({
      variantId: { $ne: null, $exists: true, $nin: [null, ''] },
    });
    for await (const inv of populatedCursor) {
      if (!inv.variantId) continue;
      const invIdStr = inv._id ? inv._id.toString() : 'UNKNOWN';

      // A3: Detect invalid or unresolvable variant ID format
      if (!mongoose.Types.ObjectId.isValid(inv.variantId)) {
        invalidVariantIds.push(invIdStr);
      }

      // A2.1: Resolve its exact parent Product
      const prod = await productCollection.findOne({
        _id: inv.productId,
      });

      // A3: Inventory whose parent Product does not exist
      if (!prod) {
        orphanedInventoryIds.push(invIdStr);
        danglingVariantIds.push(invIdStr);
        continue;
      }

      if (!Array.isArray(prod.variants)) {
        danglingVariantIds.push(invIdStr);
        continue;
      }

      // A2.2: Resolve the variant using its variantId
      const matchingVariants = prod.variants.filter((v: any) => {
        const vIdStr = v._id ? v._id.toString() : '';
        return vIdStr === inv.variantId.toString();
      });

      // A2.3 & A2.6: Verify that exactly one variant matches that ID
      if (matchingVariants.length === 0) {
        danglingVariantIds.push(invIdStr);
      } else if (matchingVariants.length > 1) {
        ambiguousVariantReferences.push(invIdStr);
      } else {
        // A2.4 & A2.5: Verify matchedVariant.sku === inventory.sku
        const matchedVariant = matchingVariants[0];
        if (matchedVariant.sku !== inv.sku) {
          skuMismatchedVariantIds.push(invIdStr);
        }
      }
    }

    const duplicateInventoryCount = duplicateInventoryGroups.reduce(
      (acc, g) => acc + g.count,
      0,
    );
    const skuMismatchedVariantCount = skuMismatchedVariantIds.length;
    const productVariantDefectCount =
      duplicateVariantIdsInProducts.length + duplicateVariantSkusInProducts.length;

    const isValid =
      missingVariantIds.length === 0 &&
      danglingVariantIds.length === 0 &&
      skuMismatchedVariantIds.length === 0 &&
      duplicateInventoryGroups.length === 0 &&
      duplicateVariantIdsInProducts.length === 0 &&
      duplicateVariantSkusInProducts.length === 0 &&
      invalidVariantIds.length === 0 &&
      ambiguousVariantReferences.length === 0 &&
      orphanedInventoryIds.length === 0;

    log('================================================================');
    log('🔍 Inventory variantId Verification Report');
    log('================================================================');
    log(`  - Total Inventory Records: ${totalInventories}`);
    log(`  - Populated variantIds: ${populatedVariantIdCount}`);
    log(`  - Null/Missing variantIds (Unresolved/Quarantined): ${nullVariantIdCount}`);
    log(`  - Active Variants Missing Inventory variantId: ${missingVariantIds.length}`);
    log(`  - Dangling Inventory variantIds: ${danglingVariantIds.length}`);
    log(`  - Duplicate Inventory Groups (productId + sku): ${duplicateInventoryGroups.length}`);
    log(`  - SKU-Mismatched Inventory variantIds: ${skuMismatchedVariantIds.length}`);
    log(`  - Duplicate Variant IDs in Products: ${duplicateVariantIdsInProducts.length}`);
    log(`  - Duplicate Variant SKUs in Products: ${duplicateVariantSkusInProducts.length}`);
    log(`  - Orphaned Inventories (Missing Product): ${orphanedInventoryIds.length}`);
    log(`  - Invalid Variant ID Strings: ${invalidVariantIds.length}`);
    log(`  - Overall Consistency: ${isValid ? '✅ PASS' : '❌ FAIL'}`);
    log('================================================================\n');

    return {
      totalInventories,
      populatedVariantIdCount,
      nullVariantIdCount,
      activeVariantsWithoutInventoryVariantId: missingVariantIds.length,
      danglingVariantIds: danglingVariantIds.length,
      duplicateInventoryCount,
      skuMismatchedVariantCount,
      productVariantDefectCount,
      isValid,
      details: {
        missingVariantIds,
        danglingVariantIds,
        skuMismatchedVariantIds,
        duplicateInventoryGroups,
        duplicateVariantIdsInProducts,
        duplicateVariantSkusInProducts,
        orphanedInventoryIds,
        invalidVariantIds,
        ambiguousVariantReferences,
      },
    };
  } finally {
    if (shouldCloseConnection) {
      await connection.close();
    }
  }
}

// CLI Execution entrypoint
if (require.main === module) {
  const isExecute = process.argv.includes('--execute');
  const isVerifyOnly = process.argv.includes('--verify-only');

  const run = async () => {
    if (isVerifyOnly) {
      const verifyRes = await verifyInventoryVariantIds();
      process.exit(verifyRes.isValid ? 0 : 1);
    } else {
      await backfillInventoryVariantIds({ execute: isExecute });
      const verifyRes = await verifyInventoryVariantIds();
      process.exit(verifyRes.isValid ? 0 : 1);
    }
  };

  run().catch((err) => {
    console.error('❌ Script execution failed:', err);
    process.exit(1);
  });
}
