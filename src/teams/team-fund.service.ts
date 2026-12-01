import { Injectable } from '@nestjs/common';
import { CarryMode, normalizeCarryMode } from '../common/enums';
import { parseMoney } from '../common/money';
import { parseBigId } from '../common/controller-utils';
import { PrismaService } from '../prisma.service';
import { TeamDetailService } from './team-detail.service';
import { TeamMonthService } from './team-month.service';
import { cleanText, hasMoneyValue, monthDate, normalizeMemberType } from './team-utils';

// Dữ liệu thô từ form (mọi ô đều có thể vắng mặt), parseMoney tự quy về 0.
export type TeamFundForm = {
  feeMode?: string;
  carryMode?: string;
  monthlyFee?: string;
  courtCost?: string;
  otherCost?: string;
  previousBalance?: string;
  notes?: string;
};

@Injectable()
export class TeamFundService {
  constructor(
    private readonly detail: TeamDetailService,
    private readonly prisma: PrismaService,
    private readonly months: TeamMonthService,
  ) {}

  /**
   * Lưu Cài đặt quỹ của một tháng. Chế độ AUTO thì mức phí gõ tay bị bỏ qua — TeamMonthService tính
   * lại từ chi phí và số cố định của tháng; MANUAL thì giữ đúng số admin gõ.
   */
  async setFund(teamId: bigint, month: string, input: TeamFundForm) {
    const fundMonth = monthDate(month);
    const feeMode = input.feeMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
    const carryMode: CarryMode = input.carryMode
      ? normalizeCarryMode(input.carryMode, 'PER_MEMBER')
      : typeof (this.detail as { resolveCarryPlanForMonth?: unknown }).resolveCarryPlanForMonth === 'function'
        ? 'PER_MEMBER'
        : 'SHARED';
    let resolvedPreviousBalance: number;
    if (hasMoneyValue(input.previousBalance)) {
      resolvedPreviousBalance = parseMoney(input.previousBalance);
    } else if (typeof (this.detail as { resolveCarryPlanForMonth?: unknown }).resolveCarryPlanForMonth === 'function') {
      resolvedPreviousBalance = (await this.detail.resolveCarryPlanForMonth(teamId, fundMonth, carryMode)).nextPreviousCommonBalance;
    } else {
      resolvedPreviousBalance = await this.detail.previousMonthBalance(teamId, fundMonth);
    }
    const values = {
      feeMode,
      carryMode,
      monthlyFee: feeMode === 'MANUAL' ? parseMoney(input.monthlyFee) : 0,
      courtCost: parseMoney(input.courtCost),
      otherCost: parseMoney(input.otherCost),
      previousBalance: resolvedPreviousBalance,
      notes: cleanText(input.notes),
    };
    await this.prisma.teamMonthFund.upsert({
      where: { teamId_fundMonth: { teamId, fundMonth } },
      update: values,
      create: { teamId, fundMonth, ...values },
    });
    await this.months.ensureMonth(teamId, month);
    return this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
  }

  /**
   * Lưu Tiền sân, Khoản khác và Ghi chú từ tab Cài đặt — giữ nguyên cách chia / mức phí đã
   * thiết lập ở tab Khoản thu nếu tháng đã chốt.
   */
  async setCosts(teamId: bigint, month: string, input: TeamFundForm) {
    const fundMonth = monthDate(month);
    const existing = await this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
    const courtCost = parseMoney(input.courtCost);
    const otherCost = parseMoney(input.otherCost);
    const notes = cleanText(input.notes);
    if (existing) {
      await this.prisma.teamMonthFund.update({
        where: { id: existing.id },
        data: { courtCost, otherCost, notes },
      });
    } else {
      const carryMode: CarryMode = 'PER_MEMBER';
      const resolvedPreviousBalance =
        typeof (this.detail as { resolveCarryPlanForMonth?: unknown }).resolveCarryPlanForMonth === 'function'
          ? (await this.detail.resolveCarryPlanForMonth(teamId, fundMonth, carryMode)).nextPreviousCommonBalance
          : await this.detail.previousMonthBalance(teamId, fundMonth);
      await this.prisma.teamMonthFund.create({
        data: {
          teamId,
          fundMonth,
          feeMode: 'AUTO',
          carryMode,
          monthlyFee: 0,
          courtCost,
          otherCost,
          previousBalance: resolvedPreviousBalance,
          notes,
        },
      });
    }
    await this.months.ensureMonth(teamId, month);
    return this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
  }

  /**
   * Cập nhật Mức phí chuẩn / người từ tab Khoản thu (nhập tay -> MANUAL, bấm dùng gợi ý -> AUTO).
   * Không đụng vào tiền sân / khoản khác / ghi chú ở Cài đặt.
   */
  async setMonthlyFeeSetting(teamId: bigint, month: string, body: Record<string, string | undefined>): Promise<string> {
    const fundMonth = monthDate(month);
    const useAuto = body.action === 'auto' || !hasMoneyValue(body.monthlyFee);
    const feeMode = useAuto ? 'AUTO' : 'MANUAL';
    const monthlyFee = useAuto ? 0 : parseMoney(body.monthlyFee);
    const existing = await this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });

    if (existing) {
      await this.prisma.teamMonthFund.update({
        where: { id: existing.id },
        data: { feeMode, carryMode: 'PER_MEMBER', monthlyFee },
      });
    } else {
      const carry = await this.prisma.teamMonthFund.findFirst({ where: { teamId, fundMonth: { lt: fundMonth } }, orderBy: { fundMonth: 'desc' } });
      const resolvedPreviousBalance =
        typeof (this.detail as { resolveCarryPlanForMonth?: unknown }).resolveCarryPlanForMonth === 'function'
          ? (await this.detail.resolveCarryPlanForMonth(teamId, fundMonth, 'PER_MEMBER')).nextPreviousCommonBalance
          : await this.detail.previousMonthBalance(teamId, fundMonth);
      await this.prisma.teamMonthFund.create({
        data: {
          teamId,
          fundMonth,
          feeMode,
          carryMode: 'PER_MEMBER',
          monthlyFee,
          courtCost: carry ? Number(carry.courtCost) : 0,
          otherCost: 0,
          previousBalance: resolvedPreviousBalance,
        },
      });
    }
    await this.months.ensureMonth(teamId, month);
    return useAuto ? 'Đã áp dụng mức phí gợi ý chia đều theo người' : 'Đã lưu mức phí tháng mới';
  }

  /**
   * Lưu số ĐÃ THU của từng thành viên cố định trong tháng. Không có ô tích: trạng thái ghi xuống DB
   * (để báo cáo/khách xem) suy từ đã thu ≥ mức cần đóng thêm (đã trừ tiền thừa tháng trước nếu có).
   */
  async updatePayments(teamId: bigint, month: string, body: Record<string, string>) {
    const fundMonth = monthDate(month);
    // Nút "Tất cả đã đóng": mọi ô gửi lên được nâng lên đủ mức cần đóng của từng người (ai đóng hơn thì giữ).
    // Chốt tháng TRƯỚC khi đọc mức phí & tiền thừa mang sang, vì tháng chưa chốt chưa có dòng quỹ.
    const markAllPaid = body.markAllPaid === '1';
    if (markAllPaid) await this.months.ensureMonth(teamId, month);
    const fund = await this.prisma.teamMonthFund.findUnique({ where: { teamId_fundMonth: { teamId, fundMonth } } });
    const fee = Number(fund?.monthlyFee || 0);
    const isPerMember = (fund as { carryMode?: string } | null)?.carryMode === 'PER_MEMBER';
    const memberIds = Object.keys(body)
      .filter((key) => key.startsWith('amount_'))
      .map((key) => BigInt(key.replace('amount_', '')));
    const [validMembers, existingPayments] = await Promise.all([
      this.prisma.teamMember.findMany({
        where: { teamId, id: { in: memberIds } },
        select: { id: true, active: true, leftMonth: true },
      }),
      isPerMember && typeof this.prisma.teamMemberPayment?.findMany === 'function'
        ? this.prisma.teamMemberPayment.findMany({
            where: { fundMonth, memberId: { in: memberIds } },
            select: { memberId: true, carryAmount: true },
          })
        : Promise.resolve([]),
    ]);
    const carryByMemberId = new Map<string, number>(
      existingPayments.map((p): [string, number] => [p.memberId.toString(), Math.max(0, Number((p as { carryAmount?: unknown }).carryAmount || 0))]),
    );
    const expectedForMember = (memberId: bigint) => Math.max(0, fee - (carryByMemberId.get(memberId.toString()) || 0));
    const statusFor = (memberId: bigint, amount: number) => {
      const carry = carryByMemberId.get(memberId.toString()) || 0;
      const need = expectedForMember(memberId);
      return (need === 0 && carry > 0) || (amount > 0 && amount >= need) ? 'PAID' : 'UNPAID';
    };
    const amountFor = (memberId: bigint, raw: string) => (markAllPaid ? Math.max(parseMoney(raw), expectedForMember(memberId)) : parseMoney(raw));
    const validMemberIds = new Set(validMembers.map((member) => member.id.toString()));
    // Người đã rời đội chỉ còn dòng ở tháng rời (hoặc sau) vì lúc rời đã đóng tiền. Sửa về 0đ (hoàn
    // tiền) là coi như chưa đóng → bỏ hẳn khỏi tháng để phí chia lại, giống lúc rời mà chưa đóng.
    // Tháng TRƯỚC tháng rời thì giữ dòng 0đ: đó là nợ cũ thật.
    const leftThisMonth = new Set(
      validMembers
        .filter((member) => !member.active && member.leftMonth && member.leftMonth.getTime() <= fundMonth.getTime())
        .map((member) => member.id.toString()),
    );
    const dropIds = Object.entries(body)
      .filter(([key, amount]) => {
        if (!key.startsWith('amount_')) return false;
        const rawId = key.replace('amount_', '');
        return leftThisMonth.has(rawId) && amountFor(BigInt(rawId), amount) <= 0;
      })
      .map(([key]) => BigInt(key.replace('amount_', '')));
    const dropSet = new Set(dropIds.map(String));
    const updates = Object.entries(body)
      .filter(([key]) => key.startsWith('amount_'))
      .filter(([key]) => validMemberIds.has(key.replace('amount_', '')) && !dropSet.has(key.replace('amount_', '')))
      .flatMap(([key, amount]) => {
        const memberId = BigInt(key.replace('amount_', ''));
        const paidAmount = amountFor(memberId, amount);
        const paymentStatus = statusFor(memberId, paidAmount);
        const memberType = body[`memberType_${memberId}`];
        // Đổi loại ở bảng phí: ghi vào ảnh chụp của THÁNG NÀY và làm loại mặc định cho các tháng sau
        // (cột trên team_member); tháng cũ đã chụp riêng nên không đổi.
        const snapshot = memberType ? { memberType: normalizeMemberType(memberType) } : {};
        return [
          ...(memberType ? [this.prisma.teamMember.update({ where: { id: memberId }, data: { memberType: normalizeMemberType(memberType) } })] : []),
          this.prisma.teamMemberPayment.upsert({
            where: { memberId_fundMonth: { memberId, fundMonth } },
            update: { ...snapshot, paidAmount, paymentStatus },
            create: { memberId, fundMonth, ...snapshot, paidAmount, paymentStatus },
          }),
        ];
      });
    const result = await this.prisma.$transaction(updates);
    if (dropIds.length) await this.prisma.teamMemberPayment.deleteMany({ where: { fundMonth, memberId: { in: dropIds } } });
    await this.months.ensureMonth(teamId, month);
    return result;
  }

  /**
   * Đánh dấu hoàn tiền thừa tháng trước cho thành viên không đánh tiếp ở tháng `month`
   * (action = 'settle' | 'unsettle' | 'settleAll'). Số tiền hoàn luôn tính lại từ server.
   */
  async settleSurplusRefund(teamId: bigint, month: string, body: Record<string, string | undefined>): Promise<string> {
    const fundMonth = monthDate(month);
    const action = body.action === 'unsettle' ? 'unsettle' : body.action === 'settleAll' ? 'settleAll' : 'settle';

    if (action === 'unsettle') {
      const memberId = parseBigId(body.memberId);
      if (!memberId) throw new Error('Thiếu thông tin thành viên');
      await this.prisma.teamSurplusSettlement.deleteMany({ where: { teamId, memberId, fundMonth } });
      await this.months.recompute(teamId, fundMonth);
      return 'Đã bỏ đánh dấu hoàn tiền';
    }

    const plan = await this.detail.resolveCarryPlanForMonth(teamId, fundMonth, 'PER_MEMBER');
    if (action === 'settleAll') {
      const targets = plan.refunds.filter((r) => r.refundDue > 0 && (!r.settled || r.mismatch));
      if (!targets.length) return 'Không có khoản hoàn tiền nào cần xác nhận thêm';
      const now = new Date();
      await this.prisma.$transaction(
        targets.map((r) =>
          this.prisma.teamSurplusSettlement.upsert({
            where: { memberId_fundMonth: { memberId: r.memberId, fundMonth } },
            update: { refundedAmount: r.refundDue, refundedAt: now, notes: cleanText(body.notes) },
            create: { teamId, memberId: r.memberId, fundMonth, refundedAmount: r.refundDue, refundedAt: now, notes: cleanText(body.notes) },
          }),
        ),
      );
      await this.months.recompute(teamId, fundMonth);
      return `Đã đánh dấu hoàn tiền cho ${targets.length} thành viên`;
    }

    const memberId = parseBigId(body.memberId);
    if (!memberId) throw new Error('Thiếu thông tin thành viên');
    const target = plan.refunds.find((r) => r.memberId === memberId);
    if (!target || target.refundDue <= 0) throw new Error('Thành viên này không có tiền thừa cần hoàn');
    await this.prisma.teamSurplusSettlement.upsert({
      where: { memberId_fundMonth: { memberId, fundMonth } },
      update: { refundedAmount: target.refundDue, refundedAt: new Date(), notes: cleanText(body.notes) },
      create: { teamId, memberId, fundMonth, refundedAmount: target.refundDue, refundedAt: new Date(), notes: cleanText(body.notes) },
    });
    await this.months.recompute(teamId, fundMonth);
    return `Đã đánh dấu hoàn ${target.refundDue.toLocaleString('en-US')}đ cho ${target.displayName}`;
  }

  /** Ghi một buổi vãng lai: chọn người trong danh sách chung hoặc gõ tên; ngày chơi; số tiền. */
  async addGuestReceipt(teamId: bigint, month: string, body: Record<string, string | undefined>) {
    const receiptMonth = monthDate(month);
    const amount = parseMoney(body.amount);
    // Ô "Người chơi" là ô gõ tìm: trùng đúng tên một thành viên trong danh sách chung thì gắn vào
    // người đó, không thì lưu làm tên khách. Vẫn nhận playerId nếu form nào gửi thẳng id.
    const typed = cleanText(body.guest) || cleanText(body.guestName);
    let playerId = parseBigId(body.playerId);
    if (!playerId && typed) {
      const matched = await this.prisma.player.findFirst({ where: { displayName: { equals: typed, mode: 'insensitive' } }, select: { id: true } });
      playerId = matched?.id ?? null;
    }
    const guestName = typed;
    if (amount <= 0 || (!playerId && !guestName)) throw new Error('Cần gõ tên người chơi và số tiền lớn hơn 0');
    const parsedDate = body.receiptDate ? new Date(`${body.receiptDate}T00:00:00Z`) : receiptMonth;
    const receiptDate = Number.isNaN(parsedDate.getTime()) ? receiptMonth : parsedDate;
    const receipt = await this.prisma.teamGuestReceipt.create({
      data: { teamId, playerId, guestName: playerId ? null : guestName, receiptMonth, receiptDate, amount },
    });
    // Tiền vãng lai đổi số dư mang sang tháng sau → chốt tháng để lan số dư.
    await this.months.ensureMonth(teamId, month);
    return receipt;
  }

  async deleteGuestReceipt(teamId: bigint, receiptId: bigint) {
    const receipt = await this.prisma.teamGuestReceipt.findFirst({ where: { id: receiptId, teamId } });
    if (!receipt) return;
    await this.prisma.teamGuestReceipt.deleteMany({ where: { id: receiptId, teamId } });
    await this.months.recompute(teamId, receipt.receiptMonth);
  }
}
