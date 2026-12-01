import { Player, TeamExpense, TeamMember, TeamMemberPayment, TeamMonthFund } from '@prisma/client';
import { CarryMode } from '../common/enums';
import { roundUpToStep } from '../common/money';
import { MemberCarryDetail, MonthCarryPlan, RefundMemberItem } from './team-month-settlement';

export type TeamMemberWithPayment = TeamMember & {
  player: Player;
  payments: TeamMemberPayment[];
};

export type TeamMemberReportRow = TeamMemberWithPayment & {
  payment?: TeamMemberPayment;
  baseExpectedAmount: number;
  carryCredit: number;
  appliedCarry: number;
  unusedCarry: number;
  expectedAmount: number;
  paidAmount: number;
  enteredAmount: number;
  paymentStatus: string;
  feeNotes: string;
  difference: number;
  typeLabel: string;
  carryDetail?: MemberCarryDetail | null;
  prevDebtRemaining: number;
};

export type TeamFinanceSummary = {
  carryMode: CarryMode;
  fundPreview: boolean;
  monthlyFee: number;
  suggestedMonthlyFee: number;
  courtCost: number;
  effectiveCourtCost: number;
  guestPaid: number;
  otherCost: number;
  totalRequired: number;
  previousCommonBalance: number;
  previousCarryBalance: number;
  previousBalance: number;
  previousMonthBalance: number;
  previousMonthTotalBalance: number;
  surplusPerMember: number;
  refundTotal: number;
  refundPendingTotal: number;
  refundSettledTotal: number;
  refundPendingCount: number;
  continuingCarryCount: number;
  baseTotalDue: number;
  carryAppliedTotal: number;
  unusedCarryTotal: number;
  totalPaid: number;
  overpaidTotal: number;
  fixedPaid: number;
  totalFund: number;
  totalExpense: number;
  totalSpent: number;
  totalDue: number;
  totalMissing: number;
  balance: number;
  projectedBalance: number;
  operatingBalance: number;
  memberCount: number;
  fixedCount: number;
  fixedUnpaidCount: number;
  guestCount: number;
  paidCount: number;
  unpaidCount: number;
};

type TeamFundInput = {
  carryMode: CarryMode;
  fundPreview: boolean;
  guestReceiptTotal?: number;
  monthlyFee: number;
  courtCost: number;
  otherCost: number;
  previousCommonBalance: number;
  previousMonthBalance: number;
  settlement?: MonthCarryPlan | null;
};

type TeamMonthReportInput = {
  members: TeamMemberWithPayment[];
  players: Player[];
  fund: TeamMonthFund | null;
  expenses: TeamExpense[];
  previousMonthBalance: number;
  fundPreview?: boolean;
  /** Khoản thu vãng lai theo buổi (bảng team_guest_receipt). Không có thì coi như 0. */
  guestReceipts?: Array<{ amount: unknown }>;
  /** Kết toán tiền thừa từ tháng trước (chế độ chia theo người PER_MEMBER). */
  settlement?: MonthCarryPlan | null;
};

export class TeamMonthReportBuilder {
  build(input: TeamMonthReportInput) {
    const monthlyFee = Number(input.fund?.monthlyFee || 0);
    const carryMode: CarryMode =
      input.settlement?.carryMode === 'PER_MEMBER' || (input.fund as { carryMode?: string } | null)?.carryMode === 'PER_MEMBER'
        ? 'PER_MEMBER'
        : 'SHARED';
    const rows = this.memberRows(input.members, monthlyFee, carryMode, input.settlement);
    const previousCommonBalance = input.fund
      ? Number(input.fund.previousBalance || 0)
      : carryMode === 'PER_MEMBER' && input.settlement
        ? input.settlement.previousMonthCommonRemainder
        : input.previousMonthBalance;
    const finance = this.finance(rows, input.expenses, {
      carryMode,
      fundPreview: Boolean(input.fundPreview),
      guestReceiptTotal: (input.guestReceipts || []).reduce((sum, receipt) => sum + Number(receipt.amount || 0), 0),
      monthlyFee,
      courtCost: Number(input.fund?.courtCost || 0),
      otherCost: Number(input.fund?.otherCost || 0),
      previousCommonBalance,
      previousMonthBalance: input.previousMonthBalance,
      settlement: input.settlement,
    });
    const activePlayerIds = new Set(rows.map((member) => member.playerId.toString()));
    const refunds: RefundMemberItem[] = carryMode === 'PER_MEMBER' ? input.settlement?.refunds || [] : [];
    return {
      members: rows,
      players: input.players.filter((player) => !activePlayerIds.has(player.id.toString())),
      finance,
      refunds,
      emailList: rows
        .filter((member) => member.memberType === 'FIXED')
        .map((member) => member.player.email)
        .filter(Boolean)
        .join('\n'),
    };
  }

  private memberRows(
    members: TeamMemberWithPayment[],
    monthlyFee: number,
    carryMode: CarryMode,
    settlement?: MonthCarryPlan | null,
  ): TeamMemberReportRow[] {
    return members
      .map((member) => {
        const payment = member.payments[0];
        const isFixed = member.memberType === 'FIXED';
        const baseExpectedAmount = isFixed ? monthlyFee : 0;
        const memberKey = member.id.toString();
        const storedCarry = Number((payment as { carryAmount?: unknown } | undefined)?.carryAmount || 0);
        const carryCredit =
          carryMode === 'PER_MEMBER' && isFixed
            ? settlement
              ? (settlement.carryByMemberId.get(memberKey) ?? 0)
              : Math.max(0, storedCarry)
            : 0;
        const appliedCarry = Math.min(baseExpectedAmount, carryCredit);
        const unusedCarry = Math.max(0, carryCredit - baseExpectedAmount);
        const expectedAmount = Math.max(0, baseExpectedAmount - carryCredit);
        // Không còn ô tích "đã thu": số đã thu là con số thật, trạng thái suy ra từ đã thu ≥ mức cần đóng thêm.
        // Vãng lai (mức phí 0) có tiền là đã thu; cố định đủ nhờ tiền thừa tháng trước (cần đóng thêm 0đ) cũng là PAID.
        const paidAmount = payment ? Number(payment.paidAmount || 0) : 0;
        const enteredAmount = paidAmount;
        const coveredByCarry = isFixed && expectedAmount === 0 && carryCredit > 0;
        const paymentStatus = coveredByCarry || (paidAmount > 0 && paidAmount >= expectedAmount) ? 'PAID' : 'UNPAID';
        return {
          ...member,
          payment,
          baseExpectedAmount,
          carryCredit,
          appliedCarry,
          unusedCarry,
          expectedAmount,
          paidAmount,
          enteredAmount,
          paymentStatus,
          feeNotes: payment?.notes || '',
          difference: paidAmount - expectedAmount,
          typeLabel: isFixed ? 'Cố định' : 'Vãng lai',
          carryDetail: carryMode === 'PER_MEMBER' ? (settlement?.detailByMemberId.get(memberKey) ?? null) : null,
          prevDebtRemaining: carryMode === 'PER_MEMBER' ? (settlement?.debtRemainingByMemberId.get(memberKey) ?? 0) : 0,
        };
      })
      .sort((a, b) => memberTypeOrder(a.memberType) - memberTypeOrder(b.memberType) || a.player.displayName.localeCompare(b.player.displayName, 'vi'));
  }

  private finance(rows: TeamMemberReportRow[], expenses: TeamExpense[], fund: TeamFundInput): TeamFinanceSummary {
    const { carryMode, fundPreview, monthlyFee, courtCost, previousCommonBalance, previousMonthBalance, settlement } = fund;
    // Tiền vãng lai là một số hạng RIÊNG của tổng quỹ, không gộp vào "tiền khác" (tiền khác
    // chỉ là số admin nhập tay ở Cài đặt). Gộp vào thì mỗi lần lưu Cài đặt sẽ ghi đè tiền
    // vãng lai xuống DB rồi tháng sau cộng tiếp thành hai lần.
    // Vãng lai = dòng GUEST cũ còn trong bảng phí (dữ liệu trước 9/2026) + khoản thu theo buổi.
    const guestPaid = rows.filter((member) => member.memberType === 'GUEST').reduce((sum, member) => sum + member.paidAmount, 0) + (fund.guestReceiptTotal || 0);
    const otherCost = fund.otherCost;
    const totalPaid = rows.reduce((sum, member) => sum + member.paidAmount, 0) + (fund.guestReceiptTotal || 0);
    const totalExpense = expenses.reduce((sum, expense) => sum + Number(expense.amount), 0);
    const baseTotalDue = rows.reduce((sum, member) => sum + member.baseExpectedAmount, 0);
    const carryAppliedTotal = rows.reduce((sum, member) => sum + member.appliedCarry, 0);
    const unusedCarryTotal = rows.reduce((sum, member) => sum + member.unusedCarry, 0);
    const previousCarryBalance = rows.reduce((sum, member) => sum + member.carryCredit, 0);
    const previousBalance = carryMode === 'PER_MEMBER' ? previousCommonBalance + previousCarryBalance : previousCommonBalance;
    const totalDue = rows.reduce((sum, member) => sum + member.expectedAmount, 0);
    const totalMissing = rows.reduce((sum, member) => sum + Math.max(0, member.expectedAmount - member.paidAmount), 0);
    const fixedCount = rows.filter((member) => member.memberType === 'FIXED').length;
    const paidCount = rows.filter((member) => member.paymentStatus === 'PAID').length;
    const fixedUnpaidCount = rows.filter((member) => member.memberType === 'FIXED' && member.paymentStatus !== 'PAID').length;
    const continuingCarryCount = rows.filter((member) => member.memberType === 'FIXED' && member.carryCredit > 0).length;
    const refundTotal = settlement?.refundTotal ?? 0;
    const refundPendingTotal = settlement?.refundPendingTotal ?? 0;
    const refundSettledTotal = settlement?.refundSettledTotal ?? 0;
    const refundPendingCount = settlement?.refundPendingCount ?? 0;
    // Tổng quỹ dự kiến cuối tháng = tiền cần đóng thêm + dư đầu tháng + vãng lai.
    const totalFund = totalDue + previousBalance + guestPaid;
    // Khi tháng CHƯA CHỐT, tiền sân chỉ để gợi ý mức phí chứ chưa tính vào "Tổng đã chi".
    const effectiveCourtCost = carryMode === 'PER_MEMBER' && fundPreview ? 0 : courtCost;
    const totalSpent = effectiveCourtCost + totalExpense;
    const projectedSpent = courtCost + totalExpense;
    const projectedBalance = totalFund - refundTotal - projectedSpent;
    const overpaidTotal = rows
      .filter((member) => member.memberType === 'FIXED')
      .reduce((sum, member) => sum + Math.max(0, member.paidAmount - member.expectedAmount), 0);
    // Tháng đã chốt (hoặc SHARED): `Quỹ còn lại` mặc định coi như cả đội đã đóng đủ tiền phải đóng
    // (= dư đầu tháng + cả đội phải đóng + đóng dư nếu có + vãng lai − hoàn người nghỉ − tổng đã chi).
    // Riêng tháng mới CHƯA CHỐT ở PER_MEMBER giữ theo tiền thực đã thu/đã hoàn/đã chi để chưa chi
    // sân thì vẫn giữ nguyên số dư đầu tháng.
    const balance =
      carryMode === 'PER_MEMBER'
        ? fundPreview
          ? previousBalance + totalPaid - refundSettledTotal - totalSpent
          : previousBalance + totalDue + overpaidTotal + guestPaid - refundTotal - totalSpent
        : totalFund - totalSpent;
    const operatingBalance =
      carryMode === 'PER_MEMBER'
        ? (fundPreview ? projectedBalance : balance - overpaidTotal) - unusedCarryTotal
        : balance - unusedCarryTotal;
    const suggestedPreviousMonthBalance =
      carryMode === 'PER_MEMBER' && settlement ? settlement.previousMonthCommonRemainder : previousMonthBalance;
    const previousOpBal = settlement?.hasPreviousMonth ? settlement.previousMonthOperatingBalance : previousCommonBalance;

    return {
      carryMode,
      fundPreview,
      monthlyFee,
      suggestedMonthlyFee: suggestMonthlyFeeForMode(carryMode, courtCost, otherCost, carryMode === 'PER_MEMBER' ? previousOpBal : previousCommonBalance, fixedCount),
      courtCost,
      effectiveCourtCost,
      guestPaid,
      otherCost,
      totalRequired: requiredCollection(courtCost, otherCost, previousCommonBalance),
      previousCommonBalance,
      previousCarryBalance,
      previousBalance,
      previousMonthBalance: suggestedPreviousMonthBalance,
      previousMonthTotalBalance: settlement?.hasPreviousMonth ? settlement.previousMonthTotalBalance : previousMonthBalance,
      surplusPerMember: settlement?.surplusPerMember ?? 0,
      refundTotal,
      refundPendingTotal,
      refundSettledTotal,
      refundPendingCount,
      continuingCarryCount,
      baseTotalDue,
      carryAppliedTotal,
      unusedCarryTotal,
      totalPaid,
      overpaidTotal,
      fixedPaid: totalPaid - guestPaid,
      totalFund,
      totalExpense,
      totalSpent,
      totalDue,
      totalMissing,
      balance,
      projectedBalance,
      operatingBalance,
      memberCount: rows.length,
      fixedCount,
      fixedUnpaidCount,
      guestCount: rows.length - fixedCount,
      paidCount,
      unpaidCount: rows.length - paidCount,
    };
  }
}

// Tổng phải thu tháng này = tiền sân + tiền khác - tiền còn lại tháng trước.
// Giữ nguyên số âm (quỹ dư thừa) để dòng công thức hiện trên giao diện cộng trừ đúng.
export function requiredCollection(courtCost: number, otherCost: number, previousBalance: number) {
  return courtCost + otherCost - previousBalance;
}

// Gợi ý mức phí tháng / người: tổng phải thu chia đều cho thành viên CỐ ĐỊNH rồi làm tròn
// LÊN bội số 1.000đ cho số tiền chẵn (355.500 -> 356.000). Bước 1.000 chứ không dùng mặc
// định 50.000đ của roundUpToStep (bước đó là cho phí giải đấu, đội bóng không cần chênh nhiều).
export function suggestMonthlyFee(courtCost: number, otherCost: number, previousBalance: number, fixedCount: number) {
  if (fixedCount <= 0) return 0;
  return roundUpToStep(requiredCollection(courtCost, otherCost, previousBalance) / fixedCount, 1000);
}

/**
 * Ở chế độ chia theo người (`PER_MEMBER`), phần tiền thừa dương/lẻ vài nghìn giữ nguyên ở quỹ
 * chung đội (không trừ lắt nhắt vào phép chia mức phí tháng sau); chỉ cộng thêm vào mức phí khi
 * tháng trước bị ÂM quỹ (`previousCommonBalance < 0`).
 */
export function suggestMonthlyFeeForMode(
  carryMode: CarryMode,
  courtCost: number,
  otherCost: number,
  previousCommonBalance: number,
  fixedCount: number,
) {
  const effectiveCommon = carryMode === 'PER_MEMBER' ? Math.min(0, previousCommonBalance) : previousCommonBalance;
  return suggestMonthlyFee(courtCost, otherCost, effectiveCommon, fixedCount);
}

function memberTypeOrder(value?: string) {
  return value === 'GUEST' ? 1 : 0;
}
