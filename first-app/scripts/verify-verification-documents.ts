import * as dotenv from 'dotenv';
import * as path from 'path';
import mongoose, { Types } from 'mongoose';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import {
  VerificationDocumentSchema,
  VerificationOwnerTypeEnum,
  VerificationDocumentTypeEnum,
  VerificationDocumentStatusEnum,
} from '../src/models/verification-document/verification-document.schema';
import { VerificationDocumentRepo } from '../src/models/verification-document/verification-document.repository';
import { userSchema } from '../src/models/user/user.schema';
import { SellingEntitySchema } from '../src/models/selling-entity/selling-entity.schema';

interface TestResult {
  id: string;
  name: string;
  scenario: string;
  expected: string;
  actual: string;
  status: 'PASSED' | 'FAILED';
  durationMs: number;
}

const results: TestResult[] = [];

function recordTest(res: TestResult) {
  results.push(res);
  const icon = res.status === 'PASSED' ? '✓ [PASS]' : '✗ [FAIL]';
  console.log(`${icon} [${res.id}] ${res.name}`);
  console.log(`   Scenario: ${res.scenario}`);
  console.log(`   Expected: ${res.expected}`);
  console.log(`   Actual:   ${res.actual} (${res.durationMs}ms)`);
}

async function runVerification() {
  console.log('================================================================================');
  console.log('   SELLER & COMPANY VERIFICATION DOCUMENTS ARCHITECTURAL VERIFICATION');
  console.log(`   Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const mongoUri = process.env.DB_URL;
  if (!mongoUri) {
    console.error('Missing DB_URL in environment');
    process.exit(1);
  }

  console.log('[Setup] Connecting to MongoDB Atlas...');
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection failed');
  }

  if (!mongoose.models['User']) {
    mongoose.model('User', userSchema);
  }
  if (!mongoose.models['SellingEntity']) {
    mongoose.model('SellingEntity', SellingEntitySchema);
  }

  const VerificationDocModel =
    mongoose.models['VerificationDocument'] ||
    mongoose.model('VerificationDocument', VerificationDocumentSchema);
  await VerificationDocModel.syncIndexes();

  const repo = new VerificationDocumentRepo(VerificationDocModel as any);

  const testIdsToClean: Types.ObjectId[] = [];
  const testOwnerId1 = new Types.ObjectId();
  const testOwnerId2 = new Types.ObjectId();

  try {
    // =========================================================================
    // TEST 1: Index Inspection on MongoDB Atlas
    // =========================================================================
    {
      const t0 = Date.now();
      const indexes = await VerificationDocModel.collection.indexes();
      const partialIndex = indexes.find(
        (idx) =>
          idx.name === 'ownerType_1_ownerId_1_documentType_1_isLatest' ||
          (idx.key?.ownerType === 1 &&
            idx.key?.ownerId === 1 &&
            idx.key?.documentType === 1),
      );

      const hasPartialUnique =
        Boolean(partialIndex) &&
        partialIndex?.unique === true &&
        partialIndex?.partialFilterExpression?.isLatest === true;

      recordTest({
        id: 'VERIF-01',
        name: 'Partial Unique Compound Index Assertion',
        scenario: 'Inspect deployed index on verificationdocuments collection on MongoDB Atlas',
        expected: 'Index { ownerType: 1, ownerId: 1, documentType: 1 } unique=true, partialFilterExpression: { isLatest: true }',
        actual: hasPartialUnique
          ? `Deployed: ${JSON.stringify(partialIndex)}`
          : `Failed: Found: ${JSON.stringify(indexes)}`,
        status: hasPartialUnique ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // TEST 2: Single Active Version Uniqueness (Collision Rejection)
    // =========================================================================
    {
      const t0 = Date.now();
      const doc1 = await repo.create({
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: testOwnerId1,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${testOwnerId1}/NATIONAL_ID_FRONT/t1_uuid.jpg`,
        mimeType: 'image/jpeg',
        fileSize: 102400,
        originalFileName: 'id_front_v1.jpg',
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        isLatest: true,
        version: 1,
      });
      testIdsToClean.push(doc1._id);

      let duplicateRejected = false;
      let errorCode = 0;
      try {
        const doc2 = await repo.create({
          ownerType: VerificationOwnerTypeEnum.USER,
          ownerId: testOwnerId1,
          documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
          storageKey: `verification-docs/USER/${testOwnerId1}/NATIONAL_ID_FRONT/t2_uuid.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 102400,
          originalFileName: 'id_front_v2_duplicate.jpg',
          status: VerificationDocumentStatusEnum.PENDING_REVIEW,
          isLatest: true,
          version: 2,
        });
        testIdsToClean.push(doc2._id);
      } catch (err: any) {
        duplicateRejected = err.code === 11000 || err.name === 'MongoServerError';
        errorCode = err.code;
      }

      recordTest({
        id: 'VERIF-02',
        name: 'Duplicate Active Document Rejection (E11000)',
        scenario: 'Attempt inserting a second document with isLatest=true for same owner and documentType',
        expected: 'Rejected by unique partial index with MongoServerError E11000',
        actual: duplicateRejected
          ? `Strictly rejected with E${errorCode}`
          : 'Failed: Duplicate document was accepted!',
        status: duplicateRejected ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // TEST 3: Version Demotion & Multi-Version History Acceptance
    // =========================================================================
    {
      const t0 = Date.now();
      // Demote version 1
      const demotedCount = await repo.demotePreviousVersions(
        VerificationOwnerTypeEnum.USER,
        testOwnerId1,
        VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
      );

      // Now insert version 2 as isLatest=true
      const doc2 = await repo.create({
        ownerType: VerificationOwnerTypeEnum.USER,
        ownerId: testOwnerId1,
        documentType: VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
        storageKey: `verification-docs/USER/${testOwnerId1}/NATIONAL_ID_FRONT/t2_uuid.jpg`,
        mimeType: 'image/jpeg',
        fileSize: 102400,
        originalFileName: 'id_front_v2.jpg',
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        isLatest: true,
        version: 2,
      });
      testIdsToClean.push(doc2._id);

      // Verify repository queries
      const activeDoc = await repo.findActiveByOwnerAndType(
        VerificationOwnerTypeEnum.USER,
        testOwnerId1,
        VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
      );

      const historyDocs = await repo.findAllHistoryByOwner(
        VerificationOwnerTypeEnum.USER,
        testOwnerId1,
      );

      const latestVersionNum = await repo.getLatestVersionNumber(
        VerificationOwnerTypeEnum.USER,
        testOwnerId1,
        VerificationDocumentTypeEnum.NATIONAL_ID_FRONT,
      );

      const passed =
        demotedCount === 1 &&
        activeDoc?._id.toString() === doc2._id.toString() &&
        activeDoc?.version === 2 &&
        historyDocs.length === 2 &&
        latestVersionNum === 2;

      recordTest({
        id: 'VERIF-03',
        name: 'Atomic Version Demotion & Historical Audit Trail',
        scenario: 'Demote v1 to isLatest=false and insert v2 as isLatest=true without uniqueness collision',
        expected: 'DemotedCount: 1, ActiveDoc version: 2, Total History: 2 documents',
        actual: `DemotedCount: ${demotedCount}, ActiveDoc version: ${activeDoc?.version}, Total History: ${historyDocs.length}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // TEST 4: Dual-Tenancy Separation (USER vs COMPANY Polymorphism)
    // =========================================================================
    {
      const t0 = Date.now();
      // Company document
      const companyDoc = await repo.create({
        ownerType: VerificationOwnerTypeEnum.COMPANY,
        ownerId: testOwnerId2,
        documentType: VerificationDocumentTypeEnum.COMMERCIAL_REGISTER,
        storageKey: `verification-docs/COMPANY/${testOwnerId2}/COMMERCIAL_REGISTER/cr_uuid.pdf`,
        mimeType: 'application/pdf',
        fileSize: 300000,
        originalFileName: 'commercial_register.pdf',
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        isLatest: true,
        version: 1,
      });
      testIdsToClean.push(companyDoc._id);

      const userActive = await repo.findAllActiveByOwner(
        VerificationOwnerTypeEnum.USER,
        testOwnerId1,
      );
      const companyActive = await repo.findAllActiveByOwner(
        VerificationOwnerTypeEnum.COMPANY,
        testOwnerId2,
      );

      const passed =
        userActive.every((d) => d.ownerType === VerificationOwnerTypeEnum.USER) &&
        companyActive.every((d) => d.ownerType === VerificationOwnerTypeEnum.COMPANY) &&
        companyActive[0].documentType ===
          VerificationDocumentTypeEnum.COMMERCIAL_REGISTER;

      recordTest({
        id: 'VERIF-04',
        name: 'Dual-Tenancy Polymorphic Separation',
        scenario: 'Verify clean partition between USER (Seller) and COMPANY documents',
        expected: 'User active docs strictly USER, Company active docs strictly COMPANY',
        actual: `UserDocsCount: ${userActive.length}, CompanyDocsCount: ${companyActive.length}, DocumentType: ${companyActive[0]?.documentType}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // TEST 5: Review Queue Pagination & Status Filter
    // =========================================================================
    {
      const t0 = Date.now();
      const queue = await repo.findPendingReviewQueue({
        status: VerificationDocumentStatusEnum.PENDING_REVIEW,
        limit: 10,
      });

      const passed = queue.total >= 2 && Array.isArray(queue.items);

      recordTest({
        id: 'VERIF-05',
        name: 'Pending Review Queue Retrieval',
        scenario: 'Query pending verification review queue with pagination',
        expected: 'Array of pending items with total >= 2',
        actual: `QueueTotal: ${queue.total}, ItemsRetrieved: ${queue.items.length}`,
        status: passed ? 'PASSED' : 'FAILED',
        durationMs: Date.now() - t0,
      });
    }
  } finally {
    console.log('\n[Teardown] Cleaning up test verification documents from MongoDB Atlas...');
    if (testIdsToClean.length > 0) {
      await VerificationDocModel.deleteMany({ _id: { $in: testIdsToClean } });
    }
    await mongoose.disconnect();
    console.log('[Teardown] Cleanup complete and MongoDB disconnected.');
  }

  // Summary
  console.log('\n================================================================================');
  console.log('   VERIFICATION DOCUMENTS AUDIT SUMMARY');
  console.log('================================================================================');
  const total = results.length;
  const passed = results.filter((r) => r.status === 'PASSED').length;
  const failed = results.filter((r) => r.status === 'FAILED').length;
  console.log(`Total Scenarios Executed: ${total}`);
  console.log(`✓ Passed:                 ${passed}`);
  console.log(`✗ Failed:                 ${failed}`);
  console.log(`Health:                   ${((passed / total) * 100).toFixed(0)}% SUCCESS`);
  console.log('================================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runVerification().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
