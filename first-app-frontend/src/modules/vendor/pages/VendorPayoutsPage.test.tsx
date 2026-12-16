import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';
import { VendorPayoutsPage } from './VendorPayoutsPage';
import vendorApi from '../../../api/vendorApi';
import type {
  SellingEntity,
  WalletBalanceSummary,
  SellerPayoutMethod,
  PayoutRequestItem,
  LedgerEntry,
} from '../../../types/vendor';

vi.mock('../../../api/vendorApi', () => ({
  default: {
    getWalletBalance: vi.fn(),
    getPayoutMethods: vi.fn(),
    getPayoutHistory: vi.fn(),
    getLedgerEntries: vi.fn(),
    requestPayout: vi.fn(),
    createPayoutMethod: vi.fn(),
    setDefaultPayoutMethod: vi.fn(),
  },
}));

const mockedApi = vi.mocked(vendorApi);

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeEntity = (id = 'ent-1', tradeName = 'متجر الاختبار'): SellingEntity => ({
  _id: id,
  tradeName,
  type: 'COMPANY',
  status: 'APPROVED',
  primaryOwnerId: 'user-1',
});

const makeMethod = (id = 'pm-1'): SellerPayoutMethod => ({
  _id: id,
  sellingEntityId: 'ent-1',
  type: 'BANK_ACCOUNT',
  details: { bankName: 'CIB', accountHolderName: 'Test', iban: 'EG1234567890' },
  isDefault: true,
  isVerified: true,
});

const makePayout = (id = 'pr-1'): PayoutRequestItem => ({
  _id: id,
  sellingEntityId: 'ent-1',
  amount: 600,
  payoutMethodId: 'pm-1',
  payoutMethodSnapshot: {
    type: 'BANK_ACCOUNT',
    details: { bankName: 'CIB' },
  },
  status: 'COMPLETED',
  requestedAt: '2026-01-10T10:00:00.000Z',
});

const makeLedger = (id = 'led-1'): LedgerEntry => ({
  _id: id,
  sellingEntityId: 'ent-1',
  entryType: 'ORDER_CREDIT',
  amount: 500,
  currency: 'EGP',
  balanceAfter: 1500,
  status: 'AVAILABLE',
  description: 'طلب رقم #1001',
  createdAt: '2026-01-10T10:00:00.000Z',
});

function renderPayoutsPage(entity: SellingEntity | null) {
  const Wrapper: React.FC<{ currentEntity: SellingEntity | null }> = ({ currentEntity }) => (
    <MemoryRouter initialEntries={['/vendor/payouts']}>
      <Routes>
        <Route path="/vendor/payouts" element={<Outlet context={{ entity: currentEntity }} />}>
          <Route index element={<VendorPayoutsPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );

  const utils = render(<Wrapper currentEntity={entity} />);
  return {
    ...utils,
    rerenderEntity: (nextEntity: SellingEntity | null) =>
      utils.rerender(<Wrapper currentEntity={nextEntity} />),
  };
}

describe('VendorPayoutsPage — 3D10-02 & 3D10-03', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.getWalletBalance.mockResolvedValue({
      pendingBalance: 200,
      availableBalance: 1500,
      withdrawnBalance: 300,
      platformDues: 0,
      currency: 'EGP',
    });
    mockedApi.getPayoutMethods.mockResolvedValue([makeMethod()]);
    mockedApi.getPayoutHistory.mockResolvedValue([makePayout()]);
    mockedApi.getLedgerEntries.mockResolvedValue({
      entries: [makeLedger()],
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    });
  });

  // 1. Legitimate zero balance
  it('1. renders legitimate 0.00 wallet balance distinctly and disables payout actions', async () => {
    mockedApi.getWalletBalance.mockResolvedValue({
      pendingBalance: 0,
      availableBalance: 0,
      withdrawnBalance: 0,
      platformDues: 0,
      currency: 'EGP',
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getAllByText('0.00').length).toBeGreaterThanOrEqual(4);
    });
    expect(screen.getByText('مسواة بالكامل')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /سحب الرصيد الآن/ })).toBeDisabled();
  });

  // 2. Initial wallet request failure never fabricates zero
  it('2. keeps balance unavailable (never 0.00) when initial wallet request fails', async () => {
    mockedApi.getWalletBalance.mockRejectedValue({
      response: { data: { message: 'فشل جلب الرصيد' } },
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('فشل جلب الرصيد')).toBeInTheDocument();
    });
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText('غير متاح')).toBeInTheDocument();
    expect(screen.queryByText('0.00')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /سحب الرصيد الآن/ })).toBeDisabled();
  });

  // 3. Same-entity background refresh failure preserves previous balance
  it('3. preserves previously loaded balance on same-entity background refresh failure', async () => {
    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('1,500.00')).toBeInTheDocument();
    });

    mockedApi.getWalletBalance.mockRejectedValueOnce({
      response: { data: { message: 'خطأ مؤقت في التحديث' } },
    });

    fireEvent.click(screen.getByTitle('تحديث البيانات'));

    await waitFor(() => {
      expect(screen.getByText('خطأ مؤقت في التحديث')).toBeInTheDocument();
    });
    expect(screen.getByText('1,500.00')).toBeInTheDocument();
  });

  // 4. Wallet failure does not prevent methods, history, and ledger from remaining usable
  it('4. keeps payout methods, payout history, and ledger usable when wallet fails', async () => {
    mockedApi.getWalletBalance.mockRejectedValue({
      response: { data: { message: 'Wallet down' } },
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('Wallet down')).toBeInTheDocument();
    });
    expect(screen.getByText('طلب رقم #1001')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /سجل طلبات السحب/ }));
    expect(screen.getByText('تم التحويل بنجاح')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /طلب سحب جديد/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /طرق ووسائل السحب/ }));
    expect(screen.getByText(/CIB/)).toBeInTheDocument();
  });

  // 5. Payout actions and modal submission disabled when unavailable, loading, or non-positive
  it('5. disables payout CTAs and modal submit when wallet is loading, unavailable, or non-positive', async () => {
    const walletDeferred = createDeferred<WalletBalanceSummary>();
    mockedApi.getWalletBalance.mockReturnValueOnce(walletDeferred.promise);

    renderPayoutsPage(makeEntity());

    // Loading state
    await waitFor(() => {
      expect(screen.getByText('طلب رقم #1001')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /سحب الرصيد الآن/ })).toBeDisabled();

    // Resolve with positive balance so we can open the modal
    await act(async () => {
      walletDeferred.resolve({
        pendingBalance: 0,
        availableBalance: 1200,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('1,200.00')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /طلب سحب الأرباح/ }));
    const submitBtn = screen.getByRole('button', { name: /تأكيد وتنفيذ السحب/ });
    expect(submitBtn).not.toBeDisabled();

    // Background refresh to 0.00 -> wait for 0.00 to render, then payout button is disabled
    mockedApi.getWalletBalance.mockResolvedValueOnce({
      pendingBalance: 0,
      availableBalance: 0,
      withdrawnBalance: 0,
      platformDues: 0,
      currency: 'EGP',
    });
    fireEvent.click(screen.getByTitle('تحديث البيانات'));
    await waitFor(() => {
      expect(screen.getAllByText('0.00').length).toBeGreaterThanOrEqual(4);
    });
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /تأكيد وتنفيذ السحب/ })).toBeDisabled();
  });

  // 6. Failure of one section does not block or reset other sections
  it('6. isolates payout methods failure without blocking wallet, history, or ledger', async () => {
    mockedApi.getPayoutMethods.mockRejectedValue({
      response: { data: { message: 'فشل جلب الوسائل' } },
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('فشل جلب الوسائل')).toBeInTheDocument();
      expect(screen.getByText('1,500.00')).toBeInTheDocument();
      expect(screen.getByText('طلب رقم #1001')).toBeInTheDocument();
    });
  });

  // 7. Retrying wallet does not refetch methods, history, or ledger
  it('7. retries only wallet balance without refetching methods, history, or ledger', async () => {
    mockedApi.getWalletBalance.mockRejectedValueOnce({
      response: { data: { message: 'Wallet retry error' } },
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('Wallet retry error')).toBeInTheDocument();
    });
    expect(mockedApi.getWalletBalance).toHaveBeenCalledTimes(1);
    expect(mockedApi.getPayoutMethods).toHaveBeenCalledTimes(1);
    expect(mockedApi.getPayoutHistory).toHaveBeenCalledTimes(1);
    expect(mockedApi.getLedgerEntries).toHaveBeenCalledTimes(1);

    mockedApi.getWalletBalance.mockResolvedValueOnce({
      pendingBalance: 100,
      availableBalance: 900,
      withdrawnBalance: 0,
      platformDues: 0,
      currency: 'EGP',
    });

    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));

    await waitFor(() => {
      expect(screen.getByText('900.00')).toBeInTheDocument();
    });
    expect(mockedApi.getWalletBalance).toHaveBeenCalledTimes(2);
    expect(mockedApi.getPayoutMethods).toHaveBeenCalledTimes(1);
    expect(mockedApi.getPayoutHistory).toHaveBeenCalledTimes(1);
    expect(mockedApi.getLedgerEntries).toHaveBeenCalledTimes(1);
  });

  // 8. Retrying methods, history, or ledger affects only the requested section
  it('8. retries methods, history, and ledger independently', async () => {
    mockedApi.getPayoutMethods.mockRejectedValueOnce({
      response: { data: { message: 'Methods err' } },
    });
    mockedApi.getPayoutHistory.mockRejectedValueOnce({
      response: { data: { message: 'History err' } },
    });
    mockedApi.getLedgerEntries.mockRejectedValueOnce({
      response: { data: { message: 'Ledger err' } },
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('Methods err')).toBeInTheDocument();
      expect(screen.getByText('History err')).toBeInTheDocument();
      expect(screen.getByText('Ledger err')).toBeInTheDocument();
    });

    const retryButtons = screen.getAllByRole('button', { name: 'إعادة المحاولة' });
    expect(retryButtons).toHaveLength(3);

    // Retry methods only
    fireEvent.click(retryButtons[0]);
    await waitFor(() => {
      expect(mockedApi.getPayoutMethods).toHaveBeenCalledTimes(2);
    });
    expect(mockedApi.getWalletBalance).toHaveBeenCalledTimes(1);
    expect(mockedApi.getPayoutHistory).toHaveBeenCalledTimes(1);
    expect(mockedApi.getLedgerEntries).toHaveBeenCalledTimes(1);

    // Retry history only
    fireEvent.click(screen.getAllByRole('button', { name: 'إعادة المحاولة' })[0]);
    await waitFor(() => {
      expect(mockedApi.getPayoutHistory).toHaveBeenCalledTimes(2);
    });
    expect(mockedApi.getLedgerEntries).toHaveBeenCalledTimes(1);

    // Retry ledger only
    fireEvent.click(screen.getAllByRole('button', { name: 'إعادة المحاولة' })[0]);
    await waitFor(() => {
      expect(mockedApi.getLedgerEntries).toHaveBeenCalledTimes(2);
    });
    expect(mockedApi.getWalletBalance).toHaveBeenCalledTimes(1);
  });

  // 9. Consecutive retries discard stale out-of-order responses
  it('9. discards stale wallet retry responses when a newer retry finishes first', async () => {
    mockedApi.getWalletBalance.mockRejectedValueOnce({
      response: { data: { message: 'Initial fail' } },
    });

    renderPayoutsPage(makeEntity());
    await waitFor(() => {
      expect(screen.getByText('Initial fail')).toBeInTheDocument();
    });

    const retry1 = createDeferred<WalletBalanceSummary>();
    const retry2 = createDeferred<WalletBalanceSummary>();
    mockedApi.getWalletBalance
      .mockReturnValueOnce(retry1.promise)
      .mockReturnValueOnce(retry2.promise);

    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));
    // Trigger second retry via refresh button while first is in flight
    fireEvent.click(screen.getByTitle('تحديث البيانات'));

    await act(async () => {
      retry2.resolve({
        pendingBalance: 0,
        availableBalance: 2000,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('2,000.00')).toBeInTheDocument();
    });

    // Now resolve stale retry1 with 999 -> must be ignored
    await act(async () => {
      retry1.resolve({
        pendingBalance: 0,
        availableBalance: 999,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
    });

    expect(screen.getByText('2,000.00')).toBeInTheDocument();
    expect(screen.queryByText('999.00')).not.toBeInTheDocument();
  });

  // 10. Entity switch A -> B blocks late responses from A
  it('10. prevents late responses from entity A from overwriting entity B UI', async () => {
    const walletA = createDeferred<WalletBalanceSummary>();
    mockedApi.getWalletBalance.mockReturnValueOnce(walletA.promise);

    const { rerenderEntity } = renderPayoutsPage(makeEntity('ent-A', 'Store A'));

    mockedApi.getWalletBalance.mockResolvedValueOnce({
      pendingBalance: 0,
      availableBalance: 500,
      withdrawnBalance: 0,
      platformDues: 0,
      currency: 'EGP',
    });

    rerenderEntity(makeEntity('ent-B', 'Store B'));

    await waitFor(() => {
      expect(screen.getByText('500.00')).toBeInTheDocument();
    });

    await act(async () => {
      walletA.resolve({
        pendingBalance: 0,
        availableBalance: 9999,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
    });

    expect(screen.getByText('500.00')).toBeInTheDocument();
    expect(screen.queryByText('9,999.00')).not.toBeInTheDocument();
  });

  // 11. Entity switch A -> null clears old data and terminates loading
  it('11. clears old data and terminates loading when switching entity A -> null', async () => {
    const { rerenderEntity } = renderPayoutsPage(makeEntity('ent-A', 'Store A'));

    await waitFor(() => {
      expect(screen.getByText('1,500.00')).toBeInTheDocument();
    });

    // Start an in-flight refresh then immediately switch to null
    const pendingWallet = createDeferred<WalletBalanceSummary>();
    mockedApi.getWalletBalance.mockReturnValueOnce(pendingWallet.promise);
    fireEvent.click(screen.getByTitle('تحديث البيانات'));

    rerenderEntity(null);

    await waitFor(() => {
      expect(screen.queryByText('1,500.00')).not.toBeInTheDocument();
    });

    await act(async () => {
      pendingWallet.resolve({
        pendingBalance: 0,
        availableBalance: 8888,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
    });

    expect(screen.queryByText('8,888.00')).not.toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText(/جاري تحميل المحفظة/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
  });

  // 12. Unmount prevents pending requests from updating component state
  it('12. prevents pending requests from updating state after unmount', async () => {
    const walletDeferred = createDeferred<WalletBalanceSummary>();
    const methodsDeferred = createDeferred<SellerPayoutMethod[]>();
    const historyDeferred = createDeferred<PayoutRequestItem[]>();
    const ledgerDeferred = createDeferred<{
      entries: LedgerEntry[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }>();

    mockedApi.getWalletBalance.mockReturnValueOnce(walletDeferred.promise);
    mockedApi.getPayoutMethods.mockReturnValueOnce(methodsDeferred.promise);
    mockedApi.getPayoutHistory.mockReturnValueOnce(historyDeferred.promise);
    mockedApi.getLedgerEntries.mockReturnValueOnce(ledgerDeferred.promise);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = renderPayoutsPage(makeEntity());

    unmount();

    await act(async () => {
      walletDeferred.resolve({
        pendingBalance: 0,
        availableBalance: 777,
        withdrawnBalance: 0,
        platformDues: 0,
        currency: 'EGP',
      });
      methodsDeferred.resolve([makeMethod()]);
      historyDeferred.resolve([makePayout()]);
      ledgerDeferred.resolve({ entries: [makeLedger()], total: 1, page: 1, limit: 10, totalPages: 1 });
    });

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  // 13. Missing entity._id does not leave the page stuck in loading
  it('13. does not get stuck in loading when entity._id is missing', async () => {
    renderPayoutsPage(makeEntity('', 'Missing ID Store'));

    expect(screen.queryByText(/جاري تحميل المحفظة/)).not.toBeInTheDocument();
    expect(mockedApi.getWalletBalance).not.toHaveBeenCalled();
    expect(mockedApi.getPayoutMethods).not.toHaveBeenCalled();
    expect(mockedApi.getPayoutHistory).not.toHaveBeenCalled();
    expect(mockedApi.getLedgerEntries).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /طلب سحب الأرباح/ })).toBeDisabled();
  });

  // 14. Ledger retry preserves pagination and filter behavior
  it('14. preserves active ledger page and status filter on ledger retry', async () => {
    mockedApi.getLedgerEntries.mockResolvedValue({
      entries: [makeLedger()],
      total: 25,
      page: 1,
      limit: 10,
      totalPages: 3,
    });

    renderPayoutsPage(makeEntity());

    await waitFor(() => {
      expect(screen.getByText('طلب رقم #1001')).toBeInTheDocument();
    });

    // Apply status filter 'SETTLED'
    fireEvent.click(screen.getByRole('button', { name: 'المسوّى' }));
    await waitFor(() => {
      expect(mockedApi.getLedgerEntries).toHaveBeenLastCalledWith({
        sellingEntityId: 'ent-1',
        page: 1,
        limit: 10,
        status: 'SETTLED',
      });
    });

    // Advance to page 2 and make page 2 fail
    mockedApi.getLedgerEntries.mockRejectedValueOnce({
      response: { data: { message: 'Ledger page 2 failed' } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'التالي' }));

    await waitFor(() => {
      expect(screen.getByText('Ledger page 2 failed')).toBeInTheDocument();
    });

    // Retry ledger -> must preserve page: 2 and status: 'SETTLED'
    mockedApi.getLedgerEntries.mockResolvedValueOnce({
      entries: [{ ...makeLedger('led-page2'), description: 'قيد الصفحة الثانية' }],
      total: 25,
      page: 2,
      limit: 10,
      totalPages: 3,
    });
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));

    await waitFor(() => {
      expect(mockedApi.getLedgerEntries).toHaveBeenLastCalledWith({
        sellingEntityId: 'ent-1',
        page: 2,
        limit: 10,
        status: 'SETTLED',
      });
      expect(screen.getByText('قيد الصفحة الثانية')).toBeInTheDocument();
    });
  });

  // Batch 2: 3D10-07 Responsive Layout Tests
  describe('3D10-07 Responsive Layout', () => {
    it('15. renders tab container with horizontal overflow and non-shrinking tab buttons for 320px/375px', async () => {
      renderPayoutsPage(makeEntity());

      const tabsContainer = await screen.findByTestId('payouts-tabs');
      expect(tabsContainer).toHaveClass('overflow-x-auto', 'max-w-full', 'min-w-0');

      const tabButtons = [
        screen.getByRole('button', { name: /دفتر الأستاذ وسجل الحركات المالية/ }),
        screen.getByRole('button', { name: /سجل طلبات السحب/ }),
        screen.getByRole('button', { name: /طرق ووسائل السحب/ }),
      ];
      for (const btn of tabButtons) {
        expect(btn).toHaveClass('shrink-0', 'whitespace-nowrap');
      }
    });

    it('16. renders ledger filter bar with flex-wrap and mobile/desktop width classes', async () => {
      renderPayoutsPage(makeEntity());

      const filterBar = await screen.findByTestId('ledger-filter-bar');
      expect(filterBar).toHaveClass('flex-wrap', 'w-full', 'sm:w-auto');

      for (const label of ['الكل', 'الضمان المعلق', 'المتاح للسحب', 'المسوّى']) {
        expect(screen.getByRole('button', { name: label })).toHaveClass('whitespace-nowrap');
      }
    });

    it('17. guards page root against horizontal overflow while preserving desktop grid classes', async () => {
      const { container } = renderPayoutsPage(makeEntity());

      await screen.findByTestId('payouts-tabs');
      const rootDiv = container.firstElementChild as HTMLElement;
      expect(rootDiv).toHaveClass('min-w-0', 'max-w-full', 'overflow-x-hidden');
      expect(container.querySelector('.lg\\:grid-cols-4')).toBeInTheDocument();
    });

    it('18. renders the same responsive VendorPayoutsPage across /vendor/payouts, /vendor/finance, and /vendor/wallet', async () => {
      for (const path of ['/vendor/payouts', '/vendor/finance', '/vendor/wallet']) {
        const { unmount } = render(
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/vendor" element={<Outlet context={{ entity: makeEntity() }} />}>
                <Route path="payouts" element={<VendorPayoutsPage />} />
                <Route path="finance" element={<VendorPayoutsPage />} />
                <Route path="wallet" element={<VendorPayoutsPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        );

        const tabs = await screen.findByTestId('payouts-tabs');
        const filterBar = await screen.findByTestId('ledger-filter-bar');
        expect(tabs).toHaveClass('overflow-x-auto');
        expect(filterBar).toHaveClass('flex-wrap');
        unmount();
      }
    });
  });
});
