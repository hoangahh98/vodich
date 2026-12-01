import { Injectable } from '@nestjs/common';
import { CurrentUser } from '../types';
import { TeamCrudService } from './team-crud.service';
import { TeamDetailService } from './team-detail.service';

/**
 * Báo cáo tháng GỘP mọi đội mà admin đang quản lý (chủ app 28/9/2026): một admin lo 3 đội, có người
 * chơi ở 2–3 đội, trước đây phải mở từng đội cộng tay. Báo cáo trả lời ba câu: ai chơi ở những đội
 * nào, mỗi đội đóng bao nhiêu / còn thiếu bao nhiêu, và cộng lại theo người lẫn theo đội.
 *
 * Số của từng đội lấy ĐÚNG ảnh chụp tháng của trang chi tiết (`TeamDetailService.monthSnapshot` →
 * `TeamMonthReportBuilder`), nên báo cáo khớp từng đồng với "Khoản thu" của mỗi đội. Phần gộp là hàm
 * thuần `aggregateTeamReports` để test được không cần DB.
 *
 * Chỉ tính THÀNH VIÊN CỐ ĐỊNH (chủ app chốt 28/9/2026): bảng này để check tổng tiền phải đóng của cố
 * định, vãng lai không ghi vào đây — bản đầu có gộp cả khoản thu theo buổi, đã bỏ.
 */

export interface TeamSnapshotForReport {
  team: { id: bigint; name: string };
  members: Array<{
    playerId: bigint;
    memberType: string;
    typeLabel: string;
    baseExpectedAmount?: number;
    carryCredit?: number;
    expectedAmount: number;
    paidAmount: number;
    paymentStatus: string;
    player: { displayName: string; email: string | null };
  }>;
  finance: {
    memberCount: number;
    fixedCount: number;
    monthlyFee: number;
    totalDue: number;
    totalPaid: number;
    totalMissing: number;
    guestPaid: number;
    totalSpent: number;
    balance: number;
    refundTotal?: number;
    refundSettledTotal?: number;
    refundPendingTotal?: number;
    refundPendingCount?: number;
  };
  fundPreview: boolean;
  refunds?: Array<{
    memberId: bigint;
    playerId: bigint;
    displayName: string;
    email?: string | null;
    previousMonth: string;
    surplusShare: number;
    unusedCarry: number;
    personalDelta: number;
    debtCovered: number;
    refundDue: number;
    debtRemaining: number;
    settled: boolean;
    settledAmount: number;
    mismatch: boolean;
  }>;
}

/** Một dòng "người X ở đội Y" — CHỈ thành viên cố định (chủ app 28/9/2026: báo cáo là tiền phải đóng của cố định, vãng lai không ghi vào đây). */
export interface PersonTeamEntry {
  teamId: string;
  teamName: string;
  /** Mức phí cố định cần đóng thêm của đội đó trong tháng (đã trừ tiền thừa tháng trước nếu có). */
  expectedAmount: number;
  baseExpectedAmount?: number;
  carryCredit?: number;
  /** Tiền phí đã đóng (dòng phí tháng), y như trang đội. */
  paidAmount: number;
  paymentStatus: string;
}

export interface PersonReportRow {
  key: string;
  name: string;
  email: string;
  teams: PersonTeamEntry[];
  teamCount: number;
  totalExpected: number;
  totalPaid: number;
  totalMissing: number;
  refundDueTotal: number;
  refundPendingTotal: number;
  debtRemainingTotal: number;
  /** Chơi từ 2 đội trở lên — đúng ca chủ app khó theo dõi. */
  multi: boolean;
}

export interface TeamReportRefundItem {
  teamId: string;
  teamName: string;
  memberId: string;
  playerId: string;
  name: string;
  email: string;
  previousMonth: string;
  surplusShare: number;
  unusedCarry: number;
  personalDelta: number;
  debtCovered: number;
  refundDue: number;
  debtRemaining: number;
  settled: boolean;
  settledAmount: number;
  mismatch: boolean;
  activeExpectedTotal: number;
}

export interface TeamReportRow {
  teamId: string;
  name: string;
  fundPreview: boolean;
  memberCount: number;
  fixedCount: number;
  monthlyFee: number;
  totalDue: number;
  totalPaid: number;
  totalMissing: number;
  guestPaid: number;
  totalSpent: number;
  balance: number;
  refundCount: number;
  refundTotal: number;
  refundSettledTotal: number;
  refundPendingTotal: number;
}

export interface TeamsMonthlyReport {
  month: string;
  teams: TeamReportRow[];
  people: PersonReportRow[];
  refunds: TeamReportRefundItem[];
  totals: {
    teamCount: number;
    peopleCount: number;
    multiTeamCount: number;
    totalDue: number;
    totalPaid: number;
    totalMissing: number;
    guestPaid: number;
    totalSpent: number;
    balance: number;
    refundCount: number;
    refundTotal: number;
    refundSettledTotal: number;
    refundPendingTotal: number;
    refundPendingCount: number;
    debtRemainingTotal: number;
  };
}

/** Chuỗi tháng `YYYY-MM` hợp lệ, không thì tháng hiện tại. */
export function normalizeReportMonth(value: unknown): string {
  const raw = String(value || '').trim();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : new Date().toISOString().slice(0, 7);
}


/** Gộp ảnh chụp tháng của nhiều đội thành báo cáo theo người và theo đội. Thuần, không đụng DB. */
export function aggregateTeamReports(month: string, snapshots: TeamSnapshotForReport[]): TeamsMonthlyReport {
  const people = new Map<string, PersonReportRow>();
  const refunds: TeamReportRefundItem[] = [];
  const refundDueByPlayer = new Map<string, number>();
  const refundPendingByPlayer = new Map<string, number>();
  const debtRemainingByPlayer = new Map<string, number>();
  const personFor = (key: string, name: string, email: string) => {
    let row = people.get(key);
    if (!row) {
      row = { key, name, email, teams: [], teamCount: 0, totalExpected: 0, totalPaid: 0, totalMissing: 0, refundDueTotal: 0, refundPendingTotal: 0, debtRemainingTotal: 0, multi: false };
      people.set(key, row);
    }
    return row;
  };
  const teams: TeamReportRow[] = snapshots.map((snapshot) => {
    // Chỉ cố định. Vãng lai (dòng GUEST cũ lẫn khoản thu theo buổi) không vào báo cáo này — chủ app
    // 28/9/2026: đây là bảng check tổng tiền phải đóng của cố định, vãng lai xem ở Khoản thu từng đội.
    for (const member of snapshot.members) {
      if (member.memberType !== 'FIXED') continue;
      const row = personFor(`player:${member.playerId}`, member.player.displayName, member.player.email || '');
      row.teams.push({
        teamId: String(snapshot.team.id),
        teamName: snapshot.team.name,
        expectedAmount: member.expectedAmount,
        ...(member.baseExpectedAmount !== undefined ? { baseExpectedAmount: member.baseExpectedAmount } : {}),
        ...(member.carryCredit ? { carryCredit: member.carryCredit } : {}),
        paidAmount: member.paidAmount,
        paymentStatus: member.paymentStatus,
      });
    }
    const snapshotRefunds = snapshot.refunds || [];
    for (const item of snapshotRefunds) {
      const playerKey = `player:${item.playerId}`;
      const pending = item.refundDue > 0 && (!item.settled || item.mismatch) ? item.refundDue : 0;
      if (item.refundDue > 0) refundDueByPlayer.set(playerKey, (refundDueByPlayer.get(playerKey) || 0) + item.refundDue);
      if (pending > 0) refundPendingByPlayer.set(playerKey, (refundPendingByPlayer.get(playerKey) || 0) + pending);
      if (item.debtRemaining > 0) debtRemainingByPlayer.set(playerKey, (debtRemainingByPlayer.get(playerKey) || 0) + item.debtRemaining);
      refunds.push({
        teamId: String(snapshot.team.id),
        teamName: snapshot.team.name,
        memberId: String(item.memberId),
        playerId: String(item.playerId),
        name: item.displayName,
        email: item.email || '',
        previousMonth: item.previousMonth,
        surplusShare: item.surplusShare,
        unusedCarry: item.unusedCarry,
        personalDelta: item.personalDelta,
        debtCovered: item.debtCovered,
        refundDue: item.refundDue,
        debtRemaining: item.debtRemaining,
        settled: item.settled,
        settledAmount: item.settledAmount,
        mismatch: item.mismatch,
        activeExpectedTotal: 0,
      });
    }
    const { finance } = snapshot;
    const refundTotal = finance.refundTotal ?? snapshotRefunds.reduce((acc, r) => acc + r.refundDue, 0);
    const refundSettledTotal = finance.refundSettledTotal ?? snapshotRefunds.filter((r) => r.settled).reduce((acc, r) => acc + r.settledAmount, 0);
    const refundPendingTotal = finance.refundPendingTotal ?? snapshotRefunds.filter((r) => !r.settled && r.refundDue > 0).reduce((acc, r) => acc + r.refundDue, 0);
    return {
      teamId: String(snapshot.team.id),
      name: snapshot.team.name,
      fundPreview: snapshot.fundPreview,
      memberCount: finance.memberCount,
      fixedCount: finance.fixedCount,
      monthlyFee: finance.monthlyFee,
      totalDue: finance.totalDue,
      totalPaid: finance.totalPaid,
      totalMissing: finance.totalMissing,
      guestPaid: finance.guestPaid,
      totalSpent: finance.totalSpent,
      balance: finance.balance,
      refundCount: snapshotRefunds.length,
      refundTotal,
      refundSettledTotal,
      refundPendingTotal,
    };
  });

  const rows = [...people.values()].map((row) => {
    row.teams.sort((a, b) => a.teamName.localeCompare(b.teamName, 'vi'));
    row.teamCount = row.teams.length;
    row.totalExpected = row.teams.reduce((sum, item) => sum + item.expectedAmount, 0);
    row.totalPaid = row.teams.reduce((sum, item) => sum + item.paidAmount, 0);
    row.totalMissing = row.teams.reduce((sum, item) => sum + Math.max(0, item.expectedAmount - item.paidAmount), 0);
    row.refundDueTotal = refundDueByPlayer.get(row.key) || 0;
    row.refundPendingTotal = refundPendingByPlayer.get(row.key) || 0;
    row.debtRemainingTotal = debtRemainingByPlayer.get(row.key) || 0;
    row.multi = row.teamCount >= 2;
    return row;
  });
  // Người chơi nhiều đội lên đầu (đúng thứ chủ app cần soi), rồi tới còn thiếu, rồi tên.
  rows.sort((a, b) => b.teamCount - a.teamCount || b.totalMissing - a.totalMissing || a.name.localeCompare(b.name, 'vi'));

  for (const item of refunds) {
    item.activeExpectedTotal = people.get(`player:${item.playerId}`)?.totalExpected || 0;
  }
  const refundRank = (item: TeamReportRefundItem) => (item.refundDue > 0 && (!item.settled || item.mismatch) ? 0 : item.settled ? 1 : 2);
  refunds.sort((a, b) => refundRank(a) - refundRank(b) || a.name.localeCompare(b.name, 'vi') || a.teamName.localeCompare(b.teamName, 'vi'));

  const sum = (pick: (team: TeamReportRow) => number) => teams.reduce((total, team) => total + pick(team), 0);
  const refundTotal = refunds.reduce((total, item) => total + item.refundDue, 0);
  const refundSettledTotal = refunds.filter((item) => item.settled).reduce((total, item) => total + item.settledAmount, 0);
  const pendingRefunds = refunds.filter((item) => !item.settled && item.refundDue > 0);
  const refundPendingTotal = pendingRefunds.reduce((total, item) => total + item.refundDue, 0);
  const debtRemainingTotal = refunds.reduce((total, item) => total + item.debtRemaining, 0);
  return {
    month,
    teams,
    people: rows,
    refunds,
    totals: {
      teamCount: teams.length,
      peopleCount: rows.length,
      multiTeamCount: rows.filter((row) => row.multi).length,
      totalDue: sum((team) => team.totalDue),
      totalPaid: sum((team) => team.totalPaid),
      totalMissing: sum((team) => team.totalMissing),
      guestPaid: sum((team) => team.guestPaid),
      totalSpent: sum((team) => team.totalSpent),
      balance: sum((team) => team.balance),
      refundCount: refunds.length,
      refundTotal,
      refundSettledTotal,
      refundPendingTotal,
      refundPendingCount: pendingRefunds.length,
      debtRemainingTotal,
    },
  };
}

@Injectable()
export class TeamReportService {
  constructor(
    private readonly crud: TeamCrudService,
    private readonly detail: TeamDetailService,
  ) {}

  /** Đội lấy theo đúng phạm vi `list(user)` — admin phụ chỉ thấy đội mình tạo hoặc được chia sẻ. */
  async monthlyReport(user: CurrentUser, rawMonth: unknown): Promise<TeamsMonthlyReport> {
    const month = normalizeReportMonth(rawMonth);
    const teams = await this.crud.list(user);
    const snapshots = await Promise.all(teams.map((team) => this.detail.monthSnapshot(team.id, month)));
    return aggregateTeamReports(month, snapshots);
  }
}
