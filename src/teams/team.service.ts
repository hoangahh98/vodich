import { Injectable } from '@nestjs/common';
import { CurrentUser } from '../types';
import { TeamCrudService } from './team-crud.service';
import { TeamDetailService } from './team-detail.service';
import { TeamExpenseService } from './team-expense.service';
import { TeamFundForm, TeamFundService } from './team-fund.service';
import { TeamMemberService } from './team-member.service';
import { TeamReportService } from './team-report.service';

@Injectable()
export class TeamService {
  constructor(
    private readonly crud: TeamCrudService,
    private readonly detail: TeamDetailService,
    private readonly expenses: TeamExpenseService,
    private readonly fund: TeamFundService,
    private readonly members: TeamMemberService,
    private readonly report: TeamReportService,
  ) {}

  list(user: CurrentUser) {
    return this.crud.list(user);
  }

  /** Báo cáo tháng gộp mọi đội admin này quản lý — xem `team-report.service.ts`. */
  monthlyReport(user: CurrentUser, month: unknown) {
    return this.report.monthlyReport(user, month);
  }

  create(user: CurrentUser, name: string, description?: string) {
    return this.crud.create(user, name, description);
  }

  updateTeam(id: bigint, name: string, description?: string) {
    return this.crud.updateTeam(id, name, description);
  }

  delete(id: bigint) {
    return this.crud.delete(id);
  }

  addGuestReceipt(teamId: bigint, month: string, body: Record<string, string | undefined>) {
    return this.fund.addGuestReceipt(teamId, month, body);
  }

  deleteGuestReceipt(teamId: bigint, receiptId: bigint) {
    return this.fund.deleteGuestReceipt(teamId, receiptId);
  }

  canManage(user: CurrentUser, teamId: bigint) {
    return this.crud.canManage(user, teamId);
  }

  canView(user: CurrentUser, teamId: bigint) {
    return this.crud.canView(user, teamId);
  }

  detailForMonth(id: bigint, month: string) {
    return this.detail.detailForMonth(id, month);
  }

  detailCurrentMonth(id: bigint) {
    return this.detail.detail(id);
  }

  addMember(teamId: bigint, playerId: bigint, memberType: string, notes?: string, month?: string) {
    return this.members.addMember(teamId, playerId, memberType, notes, month);
  }

  addMembers(teamId: bigint, playerIds: bigint[], memberType: string, notes?: string, month?: string) {
    return this.members.addMembers(teamId, playerIds, memberType, notes, month);
  }

  linkGroups(teamId: bigint, groupIds: bigint[], playerIds: bigint[], month?: string) {
    return this.members.linkGroups(teamId, groupIds, playerIds, month);
  }

  unlinkGroup(teamId: bigint, groupId: bigint) {
    return this.members.unlinkGroup(teamId, groupId);
  }

  updateMember(teamId: bigint, memberId: bigint, memberType: string, notes?: string, month?: string) {
    return this.members.updateMember(teamId, memberId, memberType, notes, month);
  }

  removeMember(teamId: bigint, memberId: bigint, month?: string) {
    return this.members.removeMember(teamId, memberId, month);
  }

  setFund(teamId: bigint, month: string, input: TeamFundForm) {
    return this.fund.setFund(teamId, month, input);
  }

  setCosts(teamId: bigint, month: string, input: TeamFundForm) {
    return this.fund.setCosts(teamId, month, input);
  }

  setMonthlyFeeSetting(teamId: bigint, month: string, body: Record<string, string | undefined>) {
    return this.fund.setMonthlyFeeSetting(teamId, month, body);
  }

  updatePayments(teamId: bigint, month: string, body: Record<string, string>) {
    return this.fund.updatePayments(teamId, month, body);
  }

  settleSurplusRefund(teamId: bigint, month: string, body: Record<string, string | undefined>) {
    return this.fund.settleSurplusRefund(teamId, month, body);
  }

  addExpense(teamId: bigint, month: string, expenseDate: string, content: string, amount: string, notes?: string) {
    return this.expenses.addExpense(teamId, month, expenseDate, content, amount, notes);
  }

  deleteExpense(teamId: bigint, id: bigint) {
    return this.expenses.deleteExpense(teamId, id);
  }

  addPermission(teamId: bigint, adminId: bigint) {
    return this.crud.addPermission(teamId, adminId);
  }

  removePermission(teamId: bigint, permissionId: bigint) {
    return this.crud.removePermission(teamId, permissionId);
  }
}
