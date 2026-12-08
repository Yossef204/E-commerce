# PRODUCT API — TRACEABILITY & NUMBERING CORRECTIONS

> **Audit Execution Date:** 2026-11-26  
> **Baseline Git Checkpoint:** `7697a83c762d5635d55bd5e86c1920057f6f6f56`  
> **Purpose:** Formal reconciliation of numbering drift, collapsed ranges, and unnumbered cases between the original `product_api_test_plan.md` and `PRODUCT_API_TRACEABILITY_MATRIX.md`.  

---

## 1. Numbering Drift & Structural Analysis

A line-by-line static comparison between the original test plan (`product_api_test_plan.md`) and the 221-case matrix reveals **three structural discrepancies**:

1. **The Section 11 Numbering Gap (10 Unnumbered Reservation Cases):**
   - In `product_api_test_plan.md` (lines 384–401), Section 11 (`POST /products/inventory/reserve`) contains 10 bullet points without `TC-P` identifiers.
   - The numbering immediately jumps from `TC-P133` (end of Section 10) to `P134` (start of Section 12).
   - In the Traceability Matrix, Section 11 was omitted from the 221 numbered rows and documented in a footnote.
2. **The Section 14 Collapsed Range (TC-P187 - P192):**
   - In `product_api_test_plan.md` (line 482), the original author wrote:
     ```markdown
     - **TC-P187 - P192:** تأكد أن أي تعديل (تغيير السعر، حذف Variant، تغيير SKU) لا يفسد حجوزات المخزون أو الطلبات الموجودة (Orders/Checkouts المتزامنة).
     ```
   - Section 15 (`DELETE /products/{id}`) starts at `TC-P193`.
   - To provide full mathematical continuity from 1 to 221, the Matrix expanded `TC-P187 - P192` into 6 discrete test cases (P187 through P192).
3. **Semantic Ambiguity in Section 7 (TC-P87 vs TC-P94):**
   - Section 7 tests `PATCH /products/{id}/status`.
   - `TC-P87` specifies payload `{ "approvalStatus": "APPROVED", "rejectionReason": "Test" }` (which matches the `/approval` DTO).
   - `TC-P94` specifies payload `{ "status": "INACTIVE" }` (which fails at the `ValidationPipe`).

---

## 2. Definitive Case-by-Case Reconciliation Table

| Original Spec Line | Original Case ID | Original Scenario Description | Current Matrix Scenario Description | Reconciliation Status | Corrective Action / Recommendation |
|---|---|---|---|---|---|
| **Line 283** | **TC-P87** | `Status صحيح: { "approvalStatus": "APPROVED", "rejectionReason": "Test" }` | `Valid { approvalStatus: "APPROVED", rejectionReason: "Test" }` | **EXACT MATCH** | Retain in Matrix under Section 7; document contract dependency on Batch 2A decision. |
| **Line 290** | **TC-P94** | `إرسال حقل status بدل approvalStatus: { "status": "INACTIVE" }` | `{ "status": "INACTIVE" } instead of approvalStatus` | **EXACT MATCH** | Retain in Matrix; classify as contract collision failing at `ValidationPipe`. |
| **Line 379** | **TC-P133** | Concurrency: SKU = 10, 10 concurrent requests of qty 2 | Concurrency: 10 concurrent subtract requests | **EXACT MATCH** | Last case of Section 10. |
| **Lines 384–401** | **Section 11 (Unnumbered)** | 10 unnumbered bullet cases for `POST /products/inventory/reserve` | Not assigned IDs; documented in footnote | **UNNUMBERED IN PLAN** | Formally document as internal checkout service reservation tests; do not disrupt the 221-case numbering. |
| **Line 482** | **TC-P187 - P192** | Collapsed range: `تأكد أن أي تعديل لا يفسد حجوزات المخزون أو الطلبات` | Expanded into P187, P188, P189, P190, P191, P192 | **FORMAL EXPANSION** | Maintain discrete rows P187–P192 in the Matrix to ensure individual test coverage for each risk aspect. |

---

## 3. Dissection of the Section 14 Collapsed Range (P187–P192)

The original plan stated:
> *"TC-P187 - P192: تأكد أن أي تعديل (تغيير السعر، حذف Variant، تغيير SKU) لا يفسد حجوزات المخزون أو الطلبات الموجودة (Orders/Checkouts المتزامنة)."*

The Matrix accurately decoupled this collapsed range into the following technical verifications:

1. **TC-P187 (Price Mutation Safety):** Modifying a variant's price does not alter `availableStock` or `reservedStock` in the `Inventory` collection.
2. **TC-P188 (Unpaid Reservation Fence):** Omitting a variant when `reservedStock > 0` is rejected with `409 Conflict` (`product-transactions-group3d.spec.ts` / `TX-P06`).
3. **TC-P189 (SKU Immutability):** Renaming an existing variant's SKU is strictly rejected with `409 Conflict` (`PT-04`).
4. **TC-P190 (Checkout Concurrency Fence):** Concurrent checkout reservation versus variant retirement race condition serializes safely (`TX-P09`).
5. **TC-P191 (Transactional Rollback):** Product update failure rolls back all inventory mutations inside the MongoDB transaction (`TX-P08`).
6. **TC-P192 (Active Order Referential Integrity):** Updating or retiring variants does not alter snapshot integrity of existing orders.

---

## 4. Formal Recommendation for Traceability Baseline

1. **Preserve the 221-Count Framework:**
   - The 221-case numbering is now embedded in the traceability matrix, gap report, and remediation plan.
   - Expanding `TC-P187 - P192` into discrete test cases (P187 to P192) represents best engineering practice by turning a generic multi-clause requirement into granular, independently assertable test cases.
2. **Handle Section 11 as Sub-Suite `TC-P133.x` or Internal Checkout Guard:**
   - Because `POST /products/inventory/reserve` is an internal checkout operation guarded by service permissions rather than a public REST endpoint, maintain the 10 scenarios as an isolated integration sub-suite (`TC-P133.1` through `TC-P133.10`) without renumbering the 221 catalog.
