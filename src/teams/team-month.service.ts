import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { TeamDetailService } from './team-detail.service';
import { suggestMonthlyFee, suggestMonthlyFeeForMode } from './team-month-report';
import { monthDate } from './team-utils';

/**
 * "Chốt tháng" cho quỹ đội bóng (9/2026) + chia tiền thừa theo từng thành viên (12/2026).
 *
 * Mỗi tháng là một ảnh chụp riêng: dòng quỹ (`team_month_fund`) + một dòng phí cho mỗi thành viên
 * (`team_member_payment`, cột `member_type` là loại CỐ ĐỊNH/VÃNG LAI tại tháng đó). Thành viên rời
 * đội hay đổi loại chỉ tác động từ tháng đang thao tác trở đi — tháng cũ giữ nguyên số, kể cả tiền
 * người đã rời đội từng đóng.
 *
 * Chế độ chuyển dư của tháng (`carry_mode`):
 * - PER_MEMBER (mặc định mới): tiền thừa cuối tháng trước chia đều cho thành viên cố định tháng trước;
 *   người đánh tiếp tự trừ vào mức phí tháng mới (`carry_amount`), người nghỉ tách ra danh sách hoàn tiền.
 * - SHARED: gộp chung toàn bộ quỹ dư tháng trước vào `previous_balance` trừ thẳng tiền sân chung.
 *
 * Chế độ phí của tháng (`fee_mode`):
 * - AUTO: mức phí / người = (tiền sân + tiền khác − quỹ chung mang sang) ÷ số cố định, làm tròn lên
 *   nghìn — tính lại mỗi khi đội đổi người, đổi loại hay đổi chi phí. Tháng mới mặc định AUTO.
 * - MANUAL: admin gõ tay, tool không đụng.
 *
 * Mọi thao tác ghi lên một tháng đều đi qua `ensureMonth` để tháng đó có đủ dòng, rồi `recompute`.
 */
@Injectable()
export class TeamMonthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly detail: TeamDetailService,
  ) {}

  /** Bảo đảm tháng có dòng quỹ và mỗi thành viên đang hoạt động có dòng phí, rồi tính lại mức phí. */
  async ensureMonth(teamId: bigint, month?: string) {
    const fundMonth = monthDate(month);
    const members = await this.prisma.teamMember.findMany({ where: { teamId, active: true }, select: { id: true, memberType: true } });
    let fund = await this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
    let carryMap = new Map<string, number>();

    if (!fund) {
      // Tháng mới: tiền sân lấy theo tháng gần nhất trước đó (thường cố định), tiền khác bắt đầu từ 0,
      // mặc định áp dụng chia tiền thừa theo người (PER_MEMBER).
      const carry = await this.prisma.teamMonthFund.findFirst({ where: { teamId, fundMonth: { lt: fundMonth } }, orderBy: { fundMonth: 'desc' } });
      let previousBalance = 0;
      if (typeof (this.detail as { resolveCarryPlanForMonth?: unknown }).resolveCarryPlanForMonth === 'function') {
        const plan = await this.detail.resolveCarryPlanForMonth(
          teamId,
          fundMonth,
          'PER_MEMBER',
          members.map((m) => ({ id: m.id, memberType: m.memberType }) as never),
        );
        previousBalance = plan.nextPreviousCommonBalance;
        carryMap = plan.carryByMemberId;
      } else {
        previousBalance = await this.detail.previousMonthBalance(teamId, fundMonth);
      }
      fund = await this.prisma.teamMonthFund.create({
        data: {
          teamId,
          fundMonth,
          feeMode: 'AUTO',
          carryMode: 'PER_MEMBER',
          monthlyFee: 0,
          courtCost: carry ? Number(carry.courtCost) : 0,
          otherCost: 0,
          previousBalance,
        },
      });
    }

    const existing = await this.prisma.teamMemberPayment.findMany({ where: { fundMonth, memberId: { in: members.map((m) => m.id) } }, select: { memberId: true } });
    const have = new Set(existing.map((row) => row.memberId.toString()));
    const missing = members.filter((member) => !have.has(member.id.toString()));
    if (missing.length) {
      await this.prisma.teamMemberPayment.createMany({
        data: missing.map((member) => ({
          memberId: member.id,
          fundMonth,
          memberType: member.memberType,
          carryAmount: carryMap.get(member.id.toString()) || 0,
          paidAmount: 0,
          paymentStatus: 'UNPAID',
        })),
        skipDuplicates: true,
      });
    }
    return this.recompute(teamId, fundMonth);
  }

  /**
   * Tính lại mức phí của tháng (chỉ khi AUTO) và cập nhật `carryAmount` (khi PER_MEMBER), rồi lan
   * sang tháng kế tiếp đã chốt vì số dư / phần thừa mang sang của nó vừa đổi. Ô "đã thu" của từng
   * người là tiền thật, không đụng tới.
   */
  async recompute(teamId: bigint, fundMonth: Date): Promise<number | null> {
    const fund = await this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
    if (!fund) return null;

    const carryMode = (fund as { carryMode?: string }).carryMode === 'PER_MEMBER' ? 'PER_MEMBER' : 'SHARED';
    const canResolveCarry = typeof (this.detail as { resolveCarryPlanForMonth?: unknown })?.resolveCarryPlanForMonth === 'function';
    let effectivePrevBalance = Number(fund.previousBalance || 0);
    let carryPlan: Awaited<ReturnType<TeamDetailService['resolveCarryPlanForMonth']>> | null = null;

    if (carryMode === 'PER_MEMBER' && canResolveCarry) {
      carryPlan = await this.detail.resolveCarryPlanForMonth(teamId, fundMonth, 'PER_MEMBER');
      if (fund.feeMode === 'AUTO' && carryPlan.nextPreviousCommonBalance !== effectivePrevBalance) {
        effectivePrevBalance = carryPlan.nextPreviousCommonBalance;
        await this.prisma.teamMonthFund.update({ where: { id: fund.id }, data: { previousBalance: effectivePrevBalance } });
      }
    }

    let fee = Number(fund.monthlyFee);
    if (fund.feeMode === 'AUTO') {
      const fixedCount = await this.prisma.teamMemberPayment.count({ where: { fundMonth, memberType: 'FIXED', member: { teamId } } });
      const feeBasisPrev =
        carryMode === 'PER_MEMBER' && carryPlan?.hasPreviousMonth ? carryPlan.previousMonthOperatingBalance : effectivePrevBalance;
      fee =
        carryMode === 'PER_MEMBER'
          ? suggestMonthlyFeeForMode('PER_MEMBER', Number(fund.courtCost), Number(fund.otherCost), feeBasisPrev, fixedCount)
          : suggestMonthlyFee(Number(fund.courtCost), Number(fund.otherCost), effectivePrevBalance, fixedCount);
      if (fee !== Number(fund.monthlyFee)) {
        await this.prisma.teamMonthFund.update({ where: { id: fund.id }, data: { monthlyFee: fee } });
      }
    }

    if (carryMode === 'PER_MEMBER' && carryPlan && typeof this.prisma.teamMemberPayment?.findMany === 'function') {
      const rows = await this.prisma.teamMemberPayment.findMany({ where: { fundMonth, member: { teamId } } });
      for (const row of rows) {
        const isFixed = row.memberType === 'FIXED';
        const nextCarry = isFixed ? carryPlan.carryByMemberId.get(row.memberId.toString()) || 0 : 0;
        const expected = Math.max(0, fee - nextCarry);
        const paid = Number(row.paidAmount || 0);
        const nextStatus = isFixed
          ? (expected === 0 && nextCarry > 0) || (paid > 0 && paid >= expected)
            ? 'PAID'
            : 'UNPAID'
          : paid > 0
            ? 'PAID'
            : 'UNPAID';
        const currentCarry = Number((row as { carryAmount?: unknown }).carryAmount || 0);
        if (currentCarry !== nextCarry || row.paymentStatus !== nextStatus) {
          await this.prisma.teamMemberPayment.update({
            where: { id: row.id },
            data: { carryAmount: nextCarry, paymentStatus: nextStatus },
          });
        }
      }
    }

    const next = await this.prisma.teamMonthFund.findFirst({ where: { teamId, fundMonth: { gt: fundMonth } }, orderBy: { fundMonth: 'asc' } });
    if (next) {
      const nextIsPerMember = (next as { carryMode?: string }).carryMode === 'PER_MEMBER';
      if (nextIsPerMember) {
        await this.recompute(teamId, next.fundMonth);
      } else if (next.feeMode === 'AUTO') {
        const previousBalance = await this.detail.previousMonthBalance(teamId, next.fundMonth);
        if (previousBalance !== Number(next.previousBalance)) {
          await this.prisma.teamMonthFund.update({ where: { id: next.id }, data: { previousBalance } });
        }
        await this.recompute(teamId, next.fundMonth);
      }
    }
    return fee;
  }

  /** Ghi loại thành viên vào ảnh chụp của MỘT tháng (không đụng tháng khác). */
  async snapshotMemberType(memberId: bigint, month: string | undefined, memberType: string) {
    const fundMonth = monthDate(month);
    await this.prisma.teamMemberPayment.upsert({
      where: { memberId_fundMonth: { memberId, fundMonth } },
      update: { memberType },
      create: { memberId, fundMonth, memberType, carryAmount: 0, paidAmount: 0, paymentStatus: 'UNPAID' },
    });
  }
}
