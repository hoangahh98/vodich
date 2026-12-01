import { Injectable } from '@nestjs/common';
import { CarryMode } from '../common/enums';
import { AVAILABLE_ADMINS_ORDER, availableAdminsWhere } from '../common/admin-scope';
import { PrismaService } from '../prisma.service';
import { TeamMonthReportBuilder, suggestMonthlyFeeForMode, TeamMemberWithPayment } from './team-month-report';
import {
  computeMonthOperatingResult,
  computeNextMonthCarryPlan,
  emptyCarryPlan,
  MonthCarryPlan,
  MonthOperatingResult,
  SurplusSettlementRecord,
} from './team-month-settlement';
import { addMonths, monthDate } from './team-utils';

@Injectable()
export class TeamDetailService {
  private readonly monthReportBuilder = new TeamMonthReportBuilder();

  constructor(private readonly prisma: PrismaService) {}

  async detail(id: bigint) {
    return this.detailForMonth(id, new Date().toISOString().slice(0, 7));
  }

  async detailForMonth(id: bigint, month: string) {
    const fundMonth = monthDate(month);
    const team = await this.prisma.teamClub.findUniqueOrThrow({
      where: { id },
      include: { ownerAdmin: true, permissions: { include: { admin: true }, orderBy: { id: 'asc' } }, groups: { include: { group: true }, orderBy: { id: 'asc' } } },
    });
    const [members, players, storedFund, expenses, admins, guestReceipts, previousMonthBalance] = await Promise.all([
      this.monthRoster(id, fundMonth),
      this.prisma.player.findMany({ orderBy: { displayName: 'asc' } }),
      this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId: id, fundMonth } } }),
      this.prisma.teamExpense.findMany({ where: { teamId: id, expenseMonth: fundMonth }, orderBy: [{ expenseDate: 'desc' }, { id: 'desc' }] }),
      this.availableAdmins(id, team.ownerAdminId),
      this.prisma.teamGuestReceipt.findMany({ where: { teamId: id, receiptMonth: fundMonth }, include: { player: true }, orderBy: [{ receiptDate: 'desc' }, { id: 'desc' }] }),
      this.previousMonthBalance(id, fundMonth),
    ]);
    // Tháng chưa chốt: xem trước với tiền sân của tháng gần nhất, mặc định chia tiền thừa theo người
    // (PER_MEMBER), mức phí tự chia đều. Không ghi gì xuống DB — chỉ khi có thao tác mới tạo dòng thật.
    const fundPreview = !storedFund;
    const carryMode: CarryMode = storedFund ? ((storedFund as { carryMode?: string }).carryMode === 'SHARED' ? 'SHARED' : 'PER_MEMBER') : 'PER_MEMBER';
    const settlement = await this.resolveCarryPlanForMonth(id, fundMonth, carryMode, members);
    const fund = storedFund ?? (await this.previewFund(id, fundMonth, settlement.nextPreviousCommonBalance, members, carryMode));
    const report = this.monthReportBuilder.build({ members, players, fund, expenses, previousMonthBalance, fundPreview, guestReceipts, settlement });
    return {
      team,
      members: report.members,
      players: report.players,
      allPlayers: players,
      fund,
      fundPreview,
      expenses,
      guestReceipts,
      admins,
      selectedMonth: month,
      finance: report.finance,
      refunds: report.refunds,
      settlement,
      emailList: report.emailList,
    };
  }

  /**
   * Ảnh chụp tháng của MỘT đội cho báo cáo gộp nhiều đội (28/9/2026): cùng roster tháng, cùng quỹ (thật
   * hay xem trước), cùng `TeamMonthReportBuilder` với trang chi tiết — nên số ở báo cáo khớp từng đồng với
   * "Khoản thu" của đội. Không kéo danh sách VĐV toàn hệ thống lẫn admin vì báo cáo gọi cho từng đội.
   */
  async monthSnapshot(id: bigint, month: string) {
    const fundMonth = monthDate(month);
    const [team, previousMonthBalance, members, storedFund, expenses, guestReceipts] = await Promise.all([
      this.prisma.teamClub.findUniqueOrThrow({ where: { id } }),
      this.previousMonthBalance(id, fundMonth),
      this.monthRoster(id, fundMonth),
      this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId: id, fundMonth } } }),
      this.prisma.teamExpense.findMany({ where: { teamId: id, expenseMonth: fundMonth } }),
      this.prisma.teamGuestReceipt.findMany({ where: { teamId: id, receiptMonth: fundMonth }, include: { player: true } }),
    ]);
    const fundPreview = !storedFund;
    const carryMode: CarryMode = storedFund ? ((storedFund as { carryMode?: string }).carryMode === 'SHARED' ? 'SHARED' : 'PER_MEMBER') : 'PER_MEMBER';
    const settlement = await this.resolveCarryPlanForMonth(id, fundMonth, carryMode, members);
    const fund = storedFund ?? (await this.previewFund(id, fundMonth, settlement.nextPreviousCommonBalance, members, carryMode));
    const report = this.monthReportBuilder.build({ members, players: [], fund, expenses, previousMonthBalance, fundPreview, guestReceipts, settlement });
    return { team, members: report.members, finance: report.finance, fundPreview, guestReceipts, refunds: report.refunds };
  }

  /**
   * Danh sách thành viên CỦA THÁNG: ai có dòng phí tháng đó (kể cả người đã rời đội sau này) theo loại
   * đã chụp. Tháng CHƯA CHỐT (chưa có dòng quỹ) thì cộng thêm người đang hoạt động theo loại hiện tại.
   *
   * Tháng ĐÃ CHỐT thì chỉ lấy dòng phí: mọi lần ghi đều qua ensureMonth nên ai thuộc tháng đó đã có dòng;
   * người đang hoạt động mà không có dòng là người vào đội SAU tháng đó. Từng cộng cả họ vào: Vũ Việt Hùng
   * vào đội 3/10/2026 hiện luôn trong tháng 9 như nợ 377k, "Quỹ còn lại" tháng 9 thành 377k trong khi phí
   * tháng 9 chia cho 14 người và số dư mang sang tháng 10 (previousMonthBalance, đếm theo dòng) là 0.
   */
  async monthRoster(teamId: bigint, fundMonth: Date): Promise<TeamMemberWithPayment[]> {
    const [rows, closed] = await Promise.all([
      this.prisma.teamMemberPayment.findMany({ where: { fundMonth, member: { teamId } }, include: { member: { include: { player: true } } }, orderBy: { id: 'asc' } }),
      this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } }, select: { id: true } }),
    ]);
    const active = closed ? [] : await this.prisma.teamMember.findMany({ where: { teamId, active: true }, include: { player: true }, orderBy: { id: 'asc' } });
    const roster = new Map<string, TeamMemberWithPayment>();
    for (const row of rows) {
      const { member, ...payment } = row;
      roster.set(member.id.toString(), { ...member, memberType: row.memberType || member.memberType, payments: [payment] });
    }
    for (const member of active) {
      if (!roster.has(member.id.toString())) roster.set(member.id.toString(), { ...member, payments: [] });
    }
    return [...roster.values()];
  }

  private async previewFund(
    teamId: bigint,
    fundMonth: Date,
    previousBalance: number,
    members: TeamMemberWithPayment[],
    carryMode: CarryMode = 'PER_MEMBER',
  ) {
    const carry = await this.prisma.teamMonthFund.findFirst({ where: { teamId, fundMonth: { lt: fundMonth } }, orderBy: { fundMonth: 'desc' } });
    const courtCost = carry ? Number(carry.courtCost) : 0;
    const fixedCount = members.filter((member) => member.memberType === 'FIXED').length;
    return {
      teamId,
      fundMonth,
      feeMode: 'AUTO',
      carryMode,
      monthlyFee: suggestMonthlyFeeForMode(carryMode, courtCost, 0, previousBalance, fixedCount),
      courtCost,
      otherCost: 0,
      previousBalance,
      notes: null,
    } as unknown as import('@prisma/client').TeamMonthFund;
  }

  /**
   * Tính chuỗi kết chuyển tiền thừa từ các tháng liền trước sang `targetMonth` cho cả hai chế độ
   * (`SHARED` và `PER_MEMBER`), kể cả khi tháng đang xem trước (`fundPreview`) hoặc tháng trước vừa bị sửa
   * khoản chi / tiền đã thu.
   */
  async resolveCarryPlanForMonth(
    teamId: bigint,
    targetMonth: Date,
    targetCarryMode: CarryMode,
    targetMembers?: TeamMemberWithPayment[],
  ): Promise<MonthCarryPlan> {
    const targetKey = targetMonth.toISOString().slice(0, 7);
    const prevMonth = addMonths(targetMonth, -1);

    // Nếu không có findMany (vd unit test mock tối giản), fallback dùng previousMonthBalance cũ.
    if (typeof this.prisma.teamMonthFund?.findMany !== 'function') {
      const prevBal = await this.previousMonthBalance(teamId, targetMonth);
      return {
        ...emptyCarryPlan(targetKey, targetCarryMode),
        hasPreviousMonth: prevBal !== 0,
        previousMonthKey: prevMonth.toISOString().slice(0, 7),
        previousMonthOperatingBalance: prevBal,
        previousMonthTotalBalance: prevBal,
        previousMonthCommonRemainder: prevBal,
        nextPreviousCommonBalance: prevBal,
      };
    }

    const funds = await this.prisma.teamMonthFund.findMany({
      where: { teamId, fundMonth: { lt: targetMonth } },
      orderBy: { fundMonth: 'asc' },
    });
    const fundByKey = new Map(funds.map((f) => [f.fundMonth.toISOString().slice(0, 7), f]));
    const prevKey = prevMonth.toISOString().slice(0, 7);
    if (!fundByKey.has(prevKey)) {
      return emptyCarryPlan(targetKey, targetCarryMode);
    }

    // Lùi về các tháng liên tiếp có trong DB cho đến tháng đầu tiên hoặc tháng SHARED gần nhất.
    const chainKeys: string[] = [];
    let cursor = prevMonth;
    while (true) {
      const key = cursor.toISOString().slice(0, 7);
      const f = fundByKey.get(key);
      if (!f) break;
      chainKeys.unshift(key);
      if ((f as { carryMode?: string }).carryMode !== 'PER_MEMBER') break;
      cursor = addMonths(cursor, -1);
    }

    const startMonth = monthDate(chainKeys[0]);
    const settlementsPromise =
      typeof this.prisma.teamSurplusSettlement?.findMany === 'function'
        ? this.prisma.teamSurplusSettlement.findMany({ where: { teamId, fundMonth: { gte: startMonth, lte: targetMonth } } })
        : Promise.resolve([]);

    const [allPayments, allExpenses, allReceipts, allSettlements, resolvedTargetMembers] = await Promise.all([
      this.prisma.teamMemberPayment.findMany({
        where: { fundMonth: { gte: startMonth, lt: targetMonth }, member: { teamId } },
        include: { member: { include: { player: true } } },
        orderBy: { id: 'asc' },
      }),
      this.prisma.teamExpense.findMany({ where: { teamId, expenseMonth: { gte: startMonth, lt: targetMonth } } }),
      this.prisma.teamGuestReceipt.findMany({ where: { teamId, receiptMonth: { gte: startMonth, lt: targetMonth } } }),
      settlementsPromise,
      targetMembers ? Promise.resolve(targetMembers) : this.monthRoster(teamId, targetMonth),
    ]);

    const settlementsByMonth = new Map<string, typeof allSettlements>();
    for (const s of allSettlements) {
      const key = s.fundMonth.toISOString().slice(0, 7);
      const list = settlementsByMonth.get(key) || [];
      list.push(s);
      settlementsByMonth.set(key, list);
    }

    const paymentsByMonth = new Map<string, typeof allPayments>();
    for (const p of allPayments) {
      const key = p.fundMonth.toISOString().slice(0, 7);
      const list = paymentsByMonth.get(key) || [];
      list.push(p);
      paymentsByMonth.set(key, list);
    }
    const expenseByMonth = new Map<string, number>();
    for (const e of allExpenses) {
      const key = e.expenseMonth.toISOString().slice(0, 7);
      expenseByMonth.set(key, (expenseByMonth.get(key) || 0) + Number(e.amount || 0));
    }
    const receiptByMonth = new Map<string, number>();
    for (const r of allReceipts) {
      const key = r.receiptMonth.toISOString().slice(0, 7);
      receiptByMonth.set(key, (receiptByMonth.get(key) || 0) + Number(r.amount || 0));
    }

    const nextFixedIds = new Set(resolvedTargetMembers.filter((m) => m.memberType === 'FIXED').map((m) => m.id.toString()));

    let carryInMap = new Map<string, number>();
    let computedPrevCommonBalance: number | null = null;
    let prevStepPlan: MonthCarryPlan | null = null;
    let lastOperatingResult: MonthOperatingResult | null = null;

    for (let i = 0; i < chainKeys.length; i++) {
      const key = chainKeys[i];
      const f = fundByKey.get(key)!;
      const fMode = ((f as { carryMode?: string }).carryMode === 'PER_MEMBER' ? 'PER_MEMBER' : 'SHARED') as CarryMode;
      const rows = paymentsByMonth.get(key) || [];
      const fixedCount = rows.filter((p) => (p.memberType || p.member.memberType) === 'FIXED').length;
      const monthSettlements = settlementsByMonth.get(key) || [];
      const monthSettledTotal = monthSettlements.reduce((sum, s) => sum + Number(s.refundedAmount || 0), 0);

      const effectivePrevCommon =
        i > 0 && f.feeMode === 'AUTO' && computedPrevCommonBalance !== null
          ? computedPrevCommonBalance
          : Number(f.previousBalance || 0);
      const continuingCarryInStep = prevStepPlan ? prevStepPlan.continuingCarryTotal : 0;
      const actualOpeningCash = fMode === 'PER_MEMBER' ? effectivePrevCommon + continuingCarryInStep : effectivePrevCommon;
      const feeBasisPrev = prevStepPlan ? prevStepPlan.previousMonthOperatingBalance : effectivePrevCommon;
      const effectiveMonthlyFee =
        i > 0 && f.feeMode === 'AUTO'
          ? suggestMonthlyFeeForMode(fMode, Number(f.courtCost || 0), Number(f.otherCost || 0), feeBasisPrev, fixedCount)
          : Number(f.monthlyFee || 0);

      lastOperatingResult = computeMonthOperatingResult(
        {
          monthKey: key,
          feeMode: f.feeMode,
          carryMode: fMode,
          fundPreview: false,
          monthlyFee: effectiveMonthlyFee,
          courtCost: Number(f.courtCost || 0),
          otherCost: Number(f.otherCost || 0),
          previousBalance: actualOpeningCash,
          totalExpense: expenseByMonth.get(key) || 0,
          guestReceiptTotal: receiptByMonth.get(key) || 0,
          refundSettledTotal: monthSettledTotal,
          refundPendingTotal: prevStepPlan ? prevStepPlan.refundPendingTotal : 0,
          members: rows.map((p) => ({
            memberId: p.memberId,
            playerId: p.member.playerId,
            displayName: p.member.player.displayName,
            email: p.member.player.email,
            memberType: (p.memberType || p.member.memberType) === 'GUEST' ? 'GUEST' : 'FIXED',
            paidAmount: Number(p.paidAmount || 0),
            carryIn: Number((p as { carryAmount?: unknown }).carryAmount || 0),
          })),
        },
        i === 0 ? undefined : carryInMap,
      );

      if (i + 1 < chainKeys.length) {
        const nextKey = chainKeys[i + 1];
        const nextF = fundByKey.get(nextKey)!;
        const nextFMode = ((nextF as { carryMode?: string }).carryMode === 'PER_MEMBER' ? 'PER_MEMBER' : 'SHARED') as CarryMode;
        const nextRows = paymentsByMonth.get(nextKey) || [];
        const stepFixedIds = new Set(nextRows.filter((p) => (p.memberType || p.member.memberType) === 'FIXED').map((p) => p.memberId.toString()));
        const nextSettlements = (settlementsByMonth.get(nextKey) || []).map((s) => ({
          memberId: s.memberId,
          refundedAmount: Number(s.refundedAmount || 0),
          refundedAt: s.refundedAt,
        }));
        prevStepPlan = computeNextMonthCarryPlan(lastOperatingResult, nextKey, nextFMode, stepFixedIds, nextSettlements);
        carryInMap = prevStepPlan.carryByMemberId;
        computedPrevCommonBalance = prevStepPlan.nextPreviousCommonBalance;
      }
    }

    const targetSettlements = settlementsByMonth.get(targetKey) || [];
    const mappedSettlements: SurplusSettlementRecord[] = targetSettlements.map((s) => ({
      memberId: s.memberId,
      refundedAmount: Number(s.refundedAmount || 0),
      refundedAt: s.refundedAt,
    }));

    return computeNextMonthCarryPlan(lastOperatingResult, targetKey, targetCarryMode, nextFixedIds, mappedSettlements);
  }

  async previousMonthBalance(teamId: bigint, fundMonth: Date) {
    const previousMonth = addMonths(fundMonth, -1);
    const settlementsPromise =
      typeof this.prisma.teamSurplusSettlement?.findMany === 'function'
        ? this.prisma.teamSurplusSettlement.findMany({ where: { teamId, fundMonth: previousMonth } })
        : Promise.resolve([]);
    const [fund, payments, expenses, receipts, prevSettlements] = await Promise.all([
      this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth: previousMonth } } }),
      this.prisma.teamMemberPayment.findMany({ where: { fundMonth: previousMonth, member: { teamId } }, include: { member: true } }),
      this.prisma.teamExpense.findMany({ where: { teamId, expenseMonth: previousMonth } }),
      this.prisma.teamGuestReceipt.findMany({ where: { teamId, receiptMonth: previousMonth } }),
      settlementsPromise,
    ]);
    if (!fund) return 0;
    const typeOf = (payment: (typeof payments)[number]) => payment.memberType || payment.member.memberType;
    const isPerMember = (fund as { carryMode?: string }).carryMode === 'PER_MEMBER';
    const monthlyFee = Number(fund.monthlyFee || 0);
    const fixedPayments = payments.filter((payment) => typeOf(payment) === 'FIXED');
    const guestPaid =
      payments
        .filter((payment) => typeOf(payment) === 'GUEST' && payment.paymentStatus === 'PAID')
        .reduce((sum, payment) => sum + Number(payment.paidAmount), 0) + receipts.reduce((sum, receipt) => sum + Number(receipt.amount), 0);
    const totalExpense = expenses.reduce((sum, expense) => sum + Number(expense.amount), 0);
    if (isPerMember) {
      const carryInTotal = fixedPayments.reduce((sum, p) => sum + Number((p as { carryAmount?: unknown }).carryAmount || 0), 0);
      const fixedPaid = fixedPayments.reduce((sum, p) => sum + Number(p.paidAmount || 0), 0);
      const refundSettled = prevSettlements.reduce((sum, s) => sum + Number(s.refundedAmount || 0), 0);
      return Number(fund.previousBalance || 0) + carryInTotal + fixedPaid + guestPaid - refundSettled - Number(fund.courtCost || 0) - totalExpense;
    }
    const fixedCount = fixedPayments.length;
    const totalDue = monthlyFee * fixedCount;
    return Number(fund.previousBalance || 0) + totalDue + guestPaid - Number(fund.courtCost || 0) - totalExpense;
  }

  private availableAdmins(teamId: bigint, ownerAdminId?: bigint | null) {
    return this.prisma.appUser.findMany({
      where: availableAdminsWhere(ownerAdminId, { teamPermissions: { none: { teamId } } }),
      orderBy: AVAILABLE_ADMINS_ORDER,
    });
  }
}
