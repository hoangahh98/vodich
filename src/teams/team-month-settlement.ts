import { CarryMode } from '../common/enums';

/**
 * Thuật toán thuần tính chia tiền thừa cuối tháng theo từng thành viên (`PER_MEMBER`) và kết toán
 * chuyển tiếp sang tháng sau:
 * - Cuối tháng M còn dư > 0: chia đều theo số thành viên cố định của tháng M (làm tròn xuống bội
 *   1.000đ -> `surplusPerMember`), phần xu lẻ giữ lại vào quỹ chung (`commonRemainder`).
 * - Cuối tháng M bị âm (<= 0): không chia cho từng người (`surplusPerMember = 0`), chuyển nguyên cục
 *   âm đó sang quỹ chung tháng sau (`commonRemainder = operatingBalance`).
 * - Bù trừ cá nhân ở tháng M: `rawNet = unusedCarry + surplusPerMember + (paidAmount - expectedToPay)`:
 *   + Đóng lố -> cộng thêm vào tiền thừa của riêng người đó.
 *   + Đóng thiếu -> trừ vào tiền thừa của chính người đó; nếu vẫn thiếu (< 0) thì tiền thừa = 0đ và
 *     báo phần nợ còn lại.
 * - Sang tháng M+1:
 *   + Người ĐÁNH TIẾP (cố định ở M+1): mang `carryAvailable` sang cấn trừ thẳng vào mức phí tháng M+1.
 *   + Người KHÔNG ĐÁNH NỮA (không có mặt trong cố định M+1): đưa vào danh sách hoàn tiền người nghỉ.
 */

export type MonthMemberSettlementInput = {
  memberId: bigint;
  playerId: bigint;
  displayName: string;
  email?: string | null;
  memberType: 'FIXED' | 'GUEST';
  paidAmount: number;
  carryIn?: number;
};

export type MonthFundSettlementInput = {
  monthKey: string;
  feeMode?: string;
  carryMode?: CarryMode;
  fundPreview?: boolean;
  monthlyFee: number;
  courtCost: number;
  otherCost: number;
  previousBalance: number;
  totalExpense: number;
  guestReceiptTotal: number;
  refundSettledTotal?: number;
  /** Tổng tiền còn nợ người nghỉ từ tháng trước chưa bấm trả (để không đem đi chia tiếp cho tháng sau). */
  refundPendingTotal?: number;
  members: MonthMemberSettlementInput[];
};

export type MemberMonthBreakdown = {
  memberId: bigint;
  playerId: bigint;
  displayName: string;
  email: string | null;
  carryIn: number;
  appliedCarry: number;
  unusedCarry: number;
  expectedToPay: number;
  paidAmount: number;
  paidDelta: number;
};

export type MonthOperatingResult = {
  monthKey: string;
  carryMode: CarryMode;
  monthlyFee: number;
  fixedCount: number;
  fixedBreakdown: MemberMonthBreakdown[];
  operatingBalance: number;
  unusedCarryTotal: number;
  endingCashBalance: number;
};

export type MemberCarryDetail = {
  memberId: bigint;
  playerId: bigint;
  displayName: string;
  email: string | null;
  previousMonth: string;
  surplusShare: number;
  unusedCarry: number;
  previousExpected: number;
  previousPaid: number;
  personalDelta: number;
  debtCovered: number;
  carryAvailable: number;
  alreadyRefunded: number;
  debtRemaining: number;
  continuing: boolean;
};

export type RefundMemberItem = {
  memberId: bigint;
  playerId: bigint;
  displayName: string;
  email: string | null;
  previousMonth: string;
  surplusShare: number;
  unusedCarry: number;
  previousExpected: number;
  previousPaid: number;
  personalDelta: number;
  debtCovered: number;
  refundDue: number;
  debtRemaining: number;
  settled: boolean;
  settledAmount: number;
  settledAt: Date | null;
  mismatch: boolean;
};

export type SurplusSettlementRecord = {
  memberId: bigint;
  refundedAmount: number | string;
  refundedAt?: Date | null;
};

export type MonthCarryPlan = {
  hasPreviousMonth: boolean;
  previousMonthKey: string | null;
  nextMonthKey: string;
  carryMode: CarryMode;
  surplusPerMember: number;
  previousMonthOperatingBalance: number;
  previousMonthTotalBalance: number;
  previousMonthCommonRemainder: number;
  nextPreviousCommonBalance: number;
  continuingCarryTotal: number;
  refundTotal: number;
  refundSettledTotal: number;
  refundPendingTotal: number;
  refundPendingCount: number;
  carryByMemberId: Map<string, number>;
  debtRemainingByMemberId: Map<string, number>;
  detailByMemberId: Map<string, MemberCarryDetail>;
  refunds: RefundMemberItem[];
};

export function emptyCarryPlan(nextMonthKey: string, carryMode: CarryMode): MonthCarryPlan {
  return {
    hasPreviousMonth: false,
    previousMonthKey: null,
    nextMonthKey,
    carryMode,
    surplusPerMember: 0,
    previousMonthOperatingBalance: 0,
    previousMonthTotalBalance: 0,
    previousMonthCommonRemainder: 0,
    nextPreviousCommonBalance: 0,
    continuingCarryTotal: 0,
    refundTotal: 0,
    refundSettledTotal: 0,
    refundPendingTotal: 0,
    refundPendingCount: 0,
    carryByMemberId: new Map(),
    debtRemainingByMemberId: new Map(),
    detailByMemberId: new Map(),
    refunds: [],
  };
}

/** Tính kết quả cuối một tháng: quỹ thực tế còn lại (theo tiền đã thu/đã hoàn/đã chi) và phần quỹ danh nghĩa để chia đều. */
export function computeMonthOperatingResult(
  input: MonthFundSettlementInput,
  carryInOverride?: Map<string, number>,
): MonthOperatingResult {
  const carryMode: CarryMode = input.carryMode === 'PER_MEMBER' ? 'PER_MEMBER' : 'SHARED';
  const fixedMembers = input.members.filter((m) => m.memberType === 'FIXED');
  const guestMembers = input.members.filter((m) => m.memberType === 'GUEST');
  const monthlyFee = Number(input.monthlyFee || 0);

  const fixedBreakdown: MemberMonthBreakdown[] = fixedMembers.map((m) => {
    const rawCarry = carryMode === 'PER_MEMBER' ? (carryInOverride?.get(m.memberId.toString()) ?? m.carryIn ?? 0) : 0;
    const carryIn = Math.max(0, Number(rawCarry || 0));
    const appliedCarry = Math.min(monthlyFee, carryIn);
    const unusedCarry = Math.max(0, carryIn - monthlyFee);
    const expectedToPay = Math.max(0, monthlyFee - carryIn);
    const paidAmount = Number(m.paidAmount || 0);
    return {
      memberId: m.memberId,
      playerId: m.playerId,
      displayName: m.displayName,
      email: m.email ?? null,
      carryIn,
      appliedCarry,
      unusedCarry,
      expectedToPay,
      paidAmount,
      paidDelta: paidAmount - expectedToPay,
    };
  });

  const baseTotalDue = fixedMembers.length * monthlyFee;
  const fixedPaidTotal = fixedBreakdown.reduce((sum, m) => sum + m.paidAmount, 0);
  const legacyGuestPaid = guestMembers.reduce((sum, m) => sum + Number(m.paidAmount || 0), 0);
  const totalGuestPaid = legacyGuestPaid + Number(input.guestReceiptTotal || 0);
  const effectiveCourtCost = input.fundPreview ? 0 : Number(input.courtCost || 0);
  const totalSpent = effectiveCourtCost + Number(input.totalExpense || 0);
  const refundSettledTotal = Number(input.refundSettledTotal || 0);
  const unusedCarryTotal = fixedBreakdown.reduce((sum, m) => sum + m.unusedCarry, 0);
  const paidDeltaTotal = fixedBreakdown.reduce((sum, m) => sum + m.paidDelta, 0);

  if (carryMode === 'SHARED') {
    const operatingBalance = Number(input.previousBalance || 0) + baseTotalDue + totalGuestPaid - totalSpent;
    return {
      monthKey: input.monthKey,
      carryMode,
      monthlyFee,
      fixedCount: fixedMembers.length,
      fixedBreakdown,
      operatingBalance,
      unusedCarryTotal,
      endingCashBalance: operatingBalance + unusedCarryTotal,
    };
  }

  // Ở chế độ chia theo người (PER_MEMBER): `endingCashBalance` là tiền mặt THỰC TẾ còn lại trong quỹ
  // (= dư đầu tháng + đã thu thật - đã hoàn người nghỉ - đã chi). Phần dùng để chia đều cho các
  // thành viên tháng đó tách riêng phần đóng thừa/thiếu cá nhân (`paidDeltaTotal`) và bảo lưu (`unusedCarryTotal`).
  const totalPaid = fixedPaidTotal + totalGuestPaid;
  const endingCashBalance = Number(input.previousBalance || 0) + totalPaid - refundSettledTotal - totalSpent;
  const refundPendingTotal = Number(input.refundPendingTotal || 0);
  const operatingBalance = endingCashBalance - refundPendingTotal - unusedCarryTotal - paidDeltaTotal;

  return {
    monthKey: input.monthKey,
    carryMode,
    monthlyFee,
    fixedCount: fixedMembers.length,
    fixedBreakdown,
    operatingBalance,
    unusedCarryTotal,
    endingCashBalance,
  };
}

/** Tính kế hoạch chuyển dư & hoàn tiền từ kết quả tháng trước sang tháng kế tiếp. */
export function computeNextMonthCarryPlan(
  prev: MonthOperatingResult | null,
  nextMonthKey: string,
  nextCarryMode: CarryMode,
  nextFixedMemberIds: Set<string>,
  settlements: SurplusSettlementRecord[] = [],
): MonthCarryPlan {
  if (!prev) return emptyCarryPlan(nextMonthKey, nextCarryMode);

  const carryByMemberId = new Map<string, number>();
  const debtRemainingByMemberId = new Map<string, number>();
  const detailByMemberId = new Map<string, MemberCarryDetail>();
  const settlementMap = new Map(settlements.map((s) => [s.memberId.toString(), s]));

  if (nextCarryMode === 'SHARED') {
    return {
      hasPreviousMonth: true,
      previousMonthKey: prev.monthKey,
      nextMonthKey,
      carryMode: 'SHARED',
      surplusPerMember: 0,
      previousMonthOperatingBalance: prev.operatingBalance,
      previousMonthTotalBalance: prev.endingCashBalance,
      previousMonthCommonRemainder: prev.endingCashBalance,
      nextPreviousCommonBalance: prev.endingCashBalance,
      continuingCarryTotal: 0,
      refundTotal: 0,
      refundSettledTotal: 0,
      refundPendingTotal: 0,
      refundPendingCount: 0,
      carryByMemberId,
      debtRemainingByMemberId,
      detailByMemberId,
      refunds: [],
    };
  }

  // PER_MEMBER: dương -> chia đều làm tròn xuống nghìn (ví dụ 178,888 -> 178,000), phần lẻ giữ quỹ chung;
  // âm -> chuyển nguyên âm vào quỹ chung. Tiền hoàn trả / mang sang cũng làm tròn xuống nghìn chẵn nhất.
  const fixedCount = prev.fixedCount;
  const canSplit = prev.operatingBalance > 0 && fixedCount > 0;
  const surplusPerMember = canSplit ? Math.floor(prev.operatingBalance / fixedCount / 1000) * 1000 : 0;

  const refunds: RefundMemberItem[] = [];
  let continuingCarryTotal = 0;

  for (const item of prev.fixedBreakdown) {
    const idKey = item.memberId.toString();
    const baseSurplus = item.unusedCarry + surplusPerMember;
    const personalDelta = item.paidDelta;
    const rawNet = baseSurplus + personalDelta;
    const carryAvailable = rawNet > 0 ? Math.floor(rawNet / 1000) * 1000 : 0;
    const debtRemaining = rawNet < 0 ? -rawNet : 0;
    const debtCovered = personalDelta < 0 ? Math.min(baseSurplus, -personalDelta) : 0;
    const continuing = nextFixedMemberIds.has(idKey);
    const settlement = settlementMap.get(idKey);
    const settledAmount = settlement ? Number(settlement.refundedAmount || 0) : 0;
    const effectiveCarry = continuing ? Math.max(0, carryAvailable - settledAmount) : carryAvailable;

    detailByMemberId.set(idKey, {
      memberId: item.memberId,
      playerId: item.playerId,
      displayName: item.displayName,
      email: item.email,
      previousMonth: prev.monthKey,
      surplusShare: surplusPerMember,
      unusedCarry: item.unusedCarry,
      previousExpected: item.expectedToPay,
      previousPaid: item.paidAmount,
      personalDelta,
      debtCovered,
      carryAvailable: effectiveCarry,
      alreadyRefunded: continuing ? settledAmount : 0,
      debtRemaining,
      continuing,
    });

    if (continuing) {
      if (effectiveCarry > 0) {
        carryByMemberId.set(idKey, effectiveCarry);
        continuingCarryTotal += effectiveCarry;
      }
      if (debtRemaining > 0) {
        debtRemainingByMemberId.set(idKey, debtRemaining);
      }
    } else {
      if (carryAvailable > 0 || debtRemaining > 0 || settlement) {
        refunds.push({
          memberId: item.memberId,
          playerId: item.playerId,
          displayName: item.displayName,
          email: item.email,
          previousMonth: prev.monthKey,
          surplusShare: surplusPerMember,
          unusedCarry: item.unusedCarry,
          previousExpected: item.expectedToPay,
          previousPaid: item.paidAmount,
          personalDelta,
          debtCovered,
          refundDue: carryAvailable,
          debtRemaining,
          settled: Boolean(settlement),
          settledAmount,
          settledAt: settlement?.refundedAt ?? null,
          mismatch: Boolean(settlement) && settledAmount !== carryAvailable,
        });
      }
    }
  }

  refunds.sort((a, b) => {
    const rank = (r: RefundMemberItem) => (r.refundDue > 0 && !r.settled ? 0 : r.settled ? 1 : 2);
    return rank(a) - rank(b) || a.displayName.localeCompare(b.displayName, 'vi');
  });

  const refundTotal = refunds.reduce((sum, r) => sum + r.refundDue, 0);
  const refundSettledTotal = refunds.filter((r) => r.settled).reduce((sum, r) => sum + r.settledAmount, 0);
  const pendingItems = refunds.filter((r) => !r.settled && r.refundDue > 0);
  const refundPendingTotal = pendingItems.reduce((sum, r) => sum + r.refundDue, 0);
  // Quỹ giữ đội chưa chia = tổng tiền thật còn lại tháng trước - phần đã cấn trừ cho người đánh tiếp.
  // Nhờ vậy `Tổng dư đầu tháng` (= continuingCarryTotal + commonRemainder) LUÔN khớp với `Quỹ còn lại`
  // thực tế của tháng trước cho tới khi bấm nút Đã trả cho người nghỉ (lúc đó `endingCashBalance` giảm theo).
  const commonRemainder = prev.endingCashBalance - continuingCarryTotal;

  return {
    hasPreviousMonth: true,
    previousMonthKey: prev.monthKey,
    nextMonthKey,
    carryMode: 'PER_MEMBER',
    surplusPerMember,
    previousMonthOperatingBalance: prev.operatingBalance,
    previousMonthTotalBalance: prev.endingCashBalance,
    previousMonthCommonRemainder: commonRemainder,
    nextPreviousCommonBalance: commonRemainder,
    continuingCarryTotal,
    refundTotal,
    refundSettledTotal,
    refundPendingTotal,
    refundPendingCount: pendingItems.length,
    carryByMemberId,
    debtRemainingByMemberId,
    detailByMemberId,
    refunds,
  };
}
