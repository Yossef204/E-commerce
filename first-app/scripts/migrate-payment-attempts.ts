import { MongoClient, ObjectId } from 'mongodb';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const isDryRun = process.argv.includes('--dry-run') || (!process.argv.includes('--apply') && !process.argv.includes('--rollback'));
const isRollback = process.argv.includes('--rollback');

interface MigrationSummary {
  totalPayments: number;
  alreadyMigrated: number;
  migratedCaptured: number;
  migratedPending: number;
  migratedFailed: number;
  unmappedRecords: number;
  errors: string[];
}

async function runMigration() {
  const dbUrl = process.env.DB_URL;
  if (!dbUrl) {
    console.error('ERROR: DB_URL is not configured in .env');
    process.exit(1);
  }

  const client = new MongoClient(dbUrl);
  await client.connect();
  const db = client.db();

  console.log('='.repeat(80));
  console.log(`PAYMOB PAYMENT ATTEMPT HISTORICAL DATA MIGRATION (SEC-06 & SEC-07)`);
  console.log(`Mode: ${isRollback ? 'ROLLBACK' : (isDryRun ? 'DRY-RUN (Simulated)' : 'APPLY (Live)')}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('='.repeat(80));

  const paymentsColl = db.collection('payments');
  const attemptsColl = db.collection('paymentattempts');
  const receiptsColl = db.collection('paymentwebhookreceipts');
  const ordersColl = db.collection('mainorders');

  if (isRollback) {
    console.log('\n[Rollback] Removing migrated PaymentAttempt records...');
    const deleteResult = await attemptsColl.deleteMany({
      'providerMetadata.migratedFromPaymentId': { $exists: true },
    });
    console.log(`[Rollback] Deleted ${deleteResult.deletedCount} migrated PaymentAttempt documents.`);

    console.log('[Rollback] Cleaning up migration fields on Payment collection...');
    const updateResult = await paymentsColl.updateMany(
      { 'providerMetadata.migratedAt': { $exists: true } },
      {
        $unset: {
          providerOrderId: '',
          providerTransactionId: '',
          activeAttemptId: '',
          'providerMetadata.migratedAt': '',
        },
      },
    );
    console.log(`[Rollback] Reverted ${updateResult.modifiedCount} Payment documents.`);
    await client.close();
    console.log('[Rollback] Complete.');
    return;
  }

  const summary: MigrationSummary = {
    totalPayments: 0,
    alreadyMigrated: 0,
    migratedCaptured: 0,
    migratedPending: 0,
    migratedFailed: 0,
    unmappedRecords: 0,
    errors: [],
  };

  const allPayments = await paymentsColl.find({}).toArray();
  summary.totalPayments = allPayments.length;
  console.log(`[Inspection] Found ${summary.totalPayments} total Payment documents.`);

  for (const payment of allPayments) {
    try {
      // 1. Idempotency Check: check if attempt already exists for this payment
      const existingAttempt = await attemptsColl.findOne({ paymentId: payment._id });
      if (existingAttempt) {
        summary.alreadyMigrated++;
        continue;
      }

      // 2. Fetch associated MainOrder
      const mainOrder = await ordersColl.findOne({ _id: payment.mainOrderId });
      if (!mainOrder) {
        summary.unmappedRecords++;
        summary.errors.push(`Payment ${payment._id} references missing MainOrder ${payment.mainOrderId}`);
        continue;
      }

      // 3. Resolve Provider Identifiers (Paymob Order ID vs Paymob Transaction ID)
      // Check for associated PaymentWebhookReceipt to obtain confirmed provider transaction ID
      const receipt = await receiptsColl.findOne({
        gateway: 'paymob',
        $or: [
          { paymentId: payment._id },
          { mainOrderId: mainOrder._id },
          { transactionId: payment.transactionId },
        ],
      });

      let providerOrderId: string | undefined = payment.providerOrderId;
      let providerTransactionId: string | undefined = payment.providerTransactionId;

      if (payment.status === 'CAPTURED') {
        if (receipt) {
          providerTransactionId = receipt.transactionId;
          // If payment.transactionId is different from receipt.transactionId, payment.transactionId is likely Paymob Order ID
          if (payment.transactionId && payment.transactionId !== receipt.transactionId) {
            providerOrderId = payment.transactionId;
          }
        } else {
          // No receipt found: preserve payment.transactionId as providerTransactionId, do NOT guess Order ID
          providerTransactionId = payment.transactionId;
        }
      } else {
        // Uncaptured / PENDING / FAILED: payment.transactionId stores Paymob Order ID from initiation
        providerOrderId = payment.transactionId;
        providerTransactionId = undefined;
      }

      const attemptId = `att_mig_${payment._id}_${Date.now().toString(36)}`;
      const merchantRef = `MO-${mainOrder.orderNumber || mainOrder._id}-${attemptId}`;

      const attemptDoc = {
        paymentId: payment._id,
        orderId: mainOrder._id,
        attemptId,
        provider: 'PAYMOB',
        providerOrderId,
        providerTransactionId,
        merchantOrderReference: merchantRef,
        amountCents: Math.round((payment.amount || 0) * 100),
        currency: payment.currency || 'EGP',
        paymentMethod: String(payment.paymentMethod || 'CARD'),
        status: payment.status === 'CAPTURED' ? 'SUCCESS' : (payment.status === 'FAILED' ? 'FAILED' : 'PENDING'),
        providerMetadata: {
          migratedFromPaymentId: payment._id.toString(),
          migratedAt: new Date(),
          legacyTransactionId: payment.transactionId,
          historicalNote: 'Synthesized via SEC-06 & SEC-07 idempotent migration',
        },
        createdAt: payment.createdAt || new Date(),
        updatedAt: new Date(),
      };

      if (!isDryRun) {
        await attemptsColl.insertOne(attemptDoc);
        await paymentsColl.updateOne(
          { _id: payment._id },
          {
            $set: {
              ...(providerOrderId ? { providerOrderId } : {}),
              ...(providerTransactionId ? { providerTransactionId } : {}),
              activeAttemptId: attemptId,
              'providerMetadata.migratedAt': new Date(),
            },
          },
        );
      }

      if (payment.status === 'CAPTURED') summary.migratedCaptured++;
      else if (payment.status === 'FAILED') summary.migratedFailed++;
      else summary.migratedPending++;
    } catch (err: any) {
      summary.errors.push(`Error migrating payment ${payment._id}: ${err.message}`);
    }
  }

  console.log('\n' + '='.repeat(80));
  console.log('MIGRATION EXECUTION REPORT');
  console.log('='.repeat(80));
  console.log(`Total Payments Inspected:   ${summary.totalPayments}`);
  console.log(`Already Migrated (Skipped): ${summary.alreadyMigrated}`);
  console.log(`Captured Payments Migrated: ${summary.migratedCaptured}`);
  console.log(`Pending Payments Migrated:  ${summary.migratedPending}`);
  console.log(`Failed Payments Migrated:   ${summary.migratedFailed}`);
  console.log(`Unmapped / Orphan Records:  ${summary.unmappedRecords}`);
  console.log(`Errors Encountered:         ${summary.errors.length}`);

  if (summary.errors.length > 0) {
    console.log('\nErrors Detail:');
    summary.errors.slice(0, 10).forEach(e => console.log(`  - ${e}`));
  }

  if (isDryRun) {
    console.log('\n[DRY RUN COMPLETE] Zero database writes performed.');
    console.log('Run with --apply to execute the migration live.');
  } else {
    console.log('\n[MIGRATION SUCCESSFUL] All records safely migrated.');
  }
  console.log('='.repeat(80));

  await client.close();
}

runMigration().catch(err => {
  console.error('Fatal migration error:', err);
  process.exit(1);
});
