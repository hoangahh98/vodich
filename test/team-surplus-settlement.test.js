const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');

const { computeMonthOperatingResult, computeNextMonthCarryPlan } = require('../dist/teams/team-month-settlement');
const { TeamMonthReportBuilder, suggestMonthlyFee, suggestMonthlyFeeForMode } = require('../dist/teams/team-month-report');
const { TeamDetailService } = require('../dist/teams/team-detail.service');
const { TeamFundService } = require('../dist/teams/team-fund.service');
const { GroupService } = require('../dist/groups/group.service');
const { removalMonth } = require('../dist/groups/group.controller');

const root = path.join(__dirname, '..');
const renderView = (view, locals) => ejs.renderFile(path.join(root, 'src/views', view), locals);

const makeMember = (id, name, memberType = 'FIXED', paidAmount = 0) => ({
  memberId: BigInt(id),
  playerId: BigInt(id + 100),
  displayName: name,
  email: `${name.toLowerCase().replace(/\s+/g, '')}@test.local`,
  memberType,
  paidAmount,
});

test('chia thừa theo người (PER_MEMBER): đánh tiếp trừ vào phí, người nghỉ hoàn tiền, người mới đóng đủ, lẻ giữ quỹ', () => {
  // Tháng 11 (SHARED): 10 người cố định, tổng thu 4.000.000đ + vãng lai 108.000đ - sân 3.100.000đ = dư 1.008.000đ.
  const prevMembers = Array.from({ length: 10 }, (_, idx) => makeMember(idx + 1, `VDV ${idx + 1}`, 'FIXED', 400000));
  const novResult = computeMonthOperatingResult({
    monthKey: '2026-11',
    carryMode: 'SHARED',
    monthlyFee: 400000,
    courtCost: 3100000,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 0,
    guestReceiptTotal: 108000,
    members: prevMembers,
  });
  assert.equal(novResult.operatingBalance, 1008000);

  // Tháng 12 (PER_MEMBER): VĐV 1..8 đánh tiếp; VĐV 9..10 nghỉ; thêm VĐV 11..12 mới vào (tổng 10 suất T12).
  const decFixedIds = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '11', '12']);
  const plan = computeNextMonthCarryPlan(novResult, '2026-12', 'PER_MEMBER', decFixedIds, []);

  assert.equal(plan.surplusPerMember, 100000, '1.008.000 / 10 làm tròn xuống nghìn = 100k/người');
  assert.equal(plan.nextPreviousCommonBalance, 208000, '8.000đ lẻ giữ đội + 200.000đ giữ hộ 2 người nghỉ chưa trả');
  assert.equal(plan.continuingCarryTotal, 800000, '8 người đánh tiếp × 100k = 800k');
  assert.equal(plan.refundTotal, 200000, '2 người nghỉ × 100k = 200k');
  assert.equal(plan.refundPendingCount, 2);
  assert.deepEqual(
    plan.refunds.map((r) => [r.displayName, r.refundDue, r.settled]),
    [
      ['VDV 10', 100000, false],
      ['VDV 9', 100000, false],
    ],
  );

  // Tháng 12 tiền sân 5.000.000đ: ở PER_MEMBER không trừ quỹ lẻ dương vào tiền sân -> phí chuẩn = 5.000.000 / 10 = 500k.
  const decBaseFee = suggestMonthlyFeeForMode('PER_MEMBER', 5000000, 0, plan.nextPreviousCommonBalance, 10);
  assert.equal(decBaseFee, 500000);
  // Kiểm tra trường hợp sân 1.000.000đ / 6 người, quỹ lẻ 2.000đ -> vẫn chia thẳng 1.000.000 / 6 = 167k;
  // chỉ cộng thêm khi quỹ trước BỊ ÂM (-200k).
  assert.equal(suggestMonthlyFeeForMode('PER_MEMBER', 1000000, 0, 2000, 6), 167000);
  assert.equal(suggestMonthlyFeeForMode('PER_MEMBER', 1000000, 0, -200000, 6), 200000);

  const decMembers = [...decFixedIds].map((id) => ({
    id: BigInt(id),
    teamId: 1n,
    playerId: BigInt(id) + 100n,
    memberType: 'FIXED',
    active: true,
    notes: null,
    createdAt: new Date(),
    player: { id: BigInt(id) + 100n, displayName: `VDV ${id}`, email: `v${id}@test` },
    payments: [],
  }));
  const reportPreview = new TeamMonthReportBuilder().build({
    members: decMembers,
    players: [],
    fundPreview: true,
    fund: {
      monthlyFee: decBaseFee,
      courtCost: 5000000,
      otherCost: 0,
      previousBalance: plan.nextPreviousCommonBalance,
      carryMode: 'PER_MEMBER',
    },
    expenses: [],
    previousMonthBalance: novResult.operatingBalance,
    settlement: plan,
  });

  const vdv1 = reportPreview.members.find((m) => m.player.displayName === 'VDV 1');
  const vdv11 = reportPreview.members.find((m) => m.player.displayName === 'VDV 11');
  assert.equal(vdv1.baseExpectedAmount, 500000);
  assert.equal(vdv1.carryCredit, 100000);
  assert.equal(vdv1.expectedAmount, 400000, 'người cũ đánh tiếp chỉ đóng thêm 400k');
  assert.equal(vdv11.carryCredit, 0);
  assert.equal(vdv11.expectedAmount, 500000, 'người mới đóng đủ 500k');

  assert.equal(reportPreview.finance.previousBalance, 1008000, 'tổng dư đầu tháng giữ nguyên 1.008.000đ khi chưa hoàn tiền người nghỉ');
  assert.equal(reportPreview.finance.totalDue, 4200000, '8×400k + 2×500k = 4.200.000đ cần thu');
  assert.equal(reportPreview.finance.totalSpent, 0, 'tháng chưa chốt chưa tính tiền sân vào Tổng đã chi');
  assert.equal(reportPreview.finance.balance, 1008000, 'tháng mới chưa thu/chưa chi/chưa trả ai -> Quỹ còn lại giữ nguyên 1.008.000đ');
  assert.equal(reportPreview.finance.projectedBalance, 8000, 'dự kiến cuối tháng (thu đủ & hoàn 200k & trả sân 5tr) = đúng 8k lẻ');

  // Khi tất cả đóng đủ ở tháng 12, đã chốt sân và đã bấm hoàn đủ 200k cho 2 người nghỉ:
  const paidMembers = decMembers.map((m) => ({
    ...m,
    payments: [{ paidAmount: decFixedIds.has(m.id.toString()) && Number(m.id) <= 8 ? 400000 : 500000, paymentStatus: 'PAID' }],
  }));
  const settledPlan = computeNextMonthCarryPlan(novResult, '2026-12', 'PER_MEMBER', decFixedIds, [
    { memberId: 9n, refundedAmount: 100000, refundedAt: new Date() },
    { memberId: 10n, refundedAmount: 100000, refundedAt: new Date() },
  ]);
  const reportClosed = new TeamMonthReportBuilder().build({
    members: paidMembers,
    players: [],
    fundPreview: false,
    fund: {
      monthlyFee: decBaseFee,
      courtCost: 5000000,
      otherCost: 0,
      previousBalance: settledPlan.nextPreviousCommonBalance,
      carryMode: 'PER_MEMBER',
    },
    expenses: [],
    previousMonthBalance: novResult.operatingBalance,
    settlement: settledPlan,
  });
  assert.equal(reportClosed.finance.totalPaid, 4200000);
  assert.equal(reportClosed.finance.totalSpent, 5000000);
  assert.equal(reportClosed.finance.balance, 8000, '1.008k + 4.200k - 200k (đã hoàn) - 5.000k = đúng 8k lẻ');
});

test('đóng lố, đóng thiếu ít và đóng thiếu nhiều ở tháng trước tự bù trừ chuẩn từng đồng', () => {
  // 4 người tháng 11, phí 400k, sân 1.200k -> balance = +400k -> surplusPerMember = 100k/người.
  const prevResult = computeMonthOperatingResult({
    monthKey: '2026-11',
    carryMode: 'SHARED',
    monthlyFee: 400000,
    courtCost: 1200000,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 0,
    guestReceiptTotal: 0,
    members: [
      makeMember(1, 'An Đủ', 'FIXED', 400000),      // đóng đủ -> thừa 100k
      makeMember(2, 'Bình Lố', 'FIXED', 450000),   // đóng lố 50k -> thừa 150k
      makeMember(3, 'Cường Thiếu Ít', 'FIXED', 360000), // thiếu 40k -> bù vào 100k còn 60k
      makeMember(4, 'Dũng Thiếu Nhiều', 'FIXED', 100000), // thiếu 300k -> bù 100k còn nợ 200k
    ],
  });
  assert.equal(prevResult.operatingBalance, 400000);

  // Giả sử An và Bình đánh tiếp; Cường và Dũng nghỉ.
  const plan = computeNextMonthCarryPlan(prevResult, '2026-12', 'PER_MEMBER', new Set(['1', '2']), []);
  assert.equal(plan.surplusPerMember, 100000);
  assert.equal(plan.carryByMemberId.get('1'), 100000);
  assert.equal(plan.carryByMemberId.get('2'), 150000, 'đóng lố 50k được cộng thêm vào dư mang sang');

  const cuong = plan.refunds.find((r) => r.memberId === 3n);
  const dung = plan.refunds.find((r) => r.memberId === 4n);
  assert.equal(cuong.refundDue, 60000, 'thừa 100k - thiếu 40k = hoàn 60k');
  assert.equal(cuong.debtRemaining, 0);
  assert.equal(dung.refundDue, 0, 'thiếu 300k > thừa 100k -> không hoàn tiền');
  assert.equal(dung.debtRemaining, 200000, 'sau bù 100k còn nợ 200k');

  // Nếu Dũng đánh tiếp thì cũng không được trừ phí tháng mới và báo nợ 200k.
  const planDungStay = computeNextMonthCarryPlan(prevResult, '2026-12', 'PER_MEMBER', new Set(['1', '2', '4']), []);
  assert.equal(planDungStay.carryByMemberId.get('4'), undefined);
  assert.equal(planDungStay.debtRemainingByMemberId.get('4'), 200000);
});

test('tháng trước ÂM quỹ: không chia về từng người, chuyển nguyên cục âm sang quỹ chung tháng sau', () => {
  const negResult = computeMonthOperatingResult({
    monthKey: '2026-11',
    carryMode: 'SHARED',
    monthlyFee: 300000,
    courtCost: 1100000,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 0,
    guestReceiptTotal: 0,
    members: [makeMember(1, 'An', 'FIXED', 300000), makeMember(2, 'Bình', 'FIXED', 300000), makeMember(3, 'Cường', 'FIXED', 300000)],
  });
  assert.equal(negResult.operatingBalance, -200000);

  const plan = computeNextMonthCarryPlan(negResult, '2026-12', 'PER_MEMBER', new Set(['1', '2']), []);
  assert.equal(plan.surplusPerMember, 0);
  assert.equal(plan.nextPreviousCommonBalance, -200000, 'giữ nguyên -200k sang quỹ chung tháng sau');
  assert.equal(plan.refunds.length, 0, 'âm quỹ thì người nghỉ không bị thu ngược hay hoàn tiền');
  assert.equal(suggestMonthlyFee(1000000, 0, plan.nextPreviousCommonBalance, 2), 600000, '(1.000k - (-200k)) / 2 = 600k');
});

test('siêu thừa (carry > phí tháng mới) + người nghỉ đã hoàn tiền rồi quay lại đánh tiếp', () => {
  const prevResult = computeMonthOperatingResult({
    monthKey: '2026-11',
    carryMode: 'PER_MEMBER',
    monthlyFee: 400000,
    courtCost: 400000,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 0,
    guestReceiptTotal: 0,
    members: [
      { ...makeMember(1, 'An', 'FIXED', 400000), carryIn: 600000 }, // siêu thừa: unusedCarry = 200k, expectedToPay = 0 -> đóng 400k là đóng lố 400k!
      { ...makeMember(2, 'Bình', 'FIXED', 400000), carryIn: 0 },
    ],
  });
  // Để thử siêu thừa đúng chuẩn: đầu kỳ ví đang giữ 600k của An; An đóng thêm 0đ (dùng 400k -> còn 200k bảo lưu), Bình đóng 400k, sân 800k.
  const cleanResult = computeMonthOperatingResult({
    monthKey: '2026-11',
    carryMode: 'PER_MEMBER',
    monthlyFee: 400000,
    courtCost: 800000,
    otherCost: 0,
    previousBalance: 600000,
    totalExpense: 0,
    guestReceiptTotal: 0,
    members: [
      { ...makeMember(1, 'An', 'FIXED', 0), carryIn: 600000 },
      { ...makeMember(2, 'Bình', 'FIXED', 400000), carryIn: 0 },
    ],
  });
  // Tiền mặt cuối kỳ = 600k + 400k - 800k = 200k (chính là phần bảo lưu của An); quỹ chơi còn dư = 0đ.
  assert.equal(cleanResult.operatingBalance, 0);
  assert.equal(cleanResult.unusedCarryTotal, 200000);
  assert.equal(cleanResult.endingCashBalance, 200000);

  // Sang T12: An đánh tiếp (chưa từng hoàn), Bình từng bị đánh dấu hoàn nếu không đánh... thử cả TH An đã lỡ hoàn 50k rồi quay lại!
  const plan = computeNextMonthCarryPlan(
    cleanResult,
    '2026-12',
    'PER_MEMBER',
    new Set(['1', '2']),
    [{ memberId: 1n, refundedAmount: 50000, refundedAt: new Date() }],
  );
  assert.equal(plan.carryByMemberId.get('1'), 150000, 'bảo lưu 200k trừ 50k đã hoàn trước khi quay lại = 150k');
  assert.equal(plan.detailByMemberId.get('1').alreadyRefunded, 50000);
  assert.equal(plan.carryByMemberId.get('2'), undefined, 'Bình không được hưởng phần bảo lưu 200k của An');
});

test('hoàn tiền chẵn nghìn nhất có thể (vd 178.888đ -> 178.000đ) và tháng 11 chưa chốt giữ nguyên 170k', () => {
  // 6 người tháng 10 dư 1.073.328đ -> 178.888đ/người -> làm tròn xuống 178.000đ.
  const octLarge = computeMonthOperatingResult({
    monthKey: '2026-10',
    carryMode: 'SHARED',
    monthlyFee: 400000,
    courtCost: 1326672,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 0,
    guestReceiptTotal: 0,
    members: Array.from({ length: 6 }, (_, i) => makeMember(i + 1, `P${i + 1}`, 'FIXED', 400000)),
  });
  const largePlan = computeNextMonthCarryPlan(octLarge, '2026-11', 'PER_MEMBER', new Set(['1', '2', '3', '4', '5']), []);
  assert.equal(largePlan.surplusPerMember, 178000, '178.888đ trả chẵn xuống 178.000đ');
  assert.equal(largePlan.refunds[0].refundDue, 178000);

  // Kịch bản đúng ảnh user: Tháng 10 dư 170k (6 người = 28k/người, lẻ 2k), Tháng 11 chưa chốt chưa chi gì.
  const octResult = computeMonthOperatingResult({
    monthKey: '2026-10',
    carryMode: 'SHARED',
    monthlyFee: 167000,
    courtCost: 1000000,
    otherCost: 0,
    previousBalance: 0,
    totalExpense: 132000,
    guestReceiptTotal: 300000,
    members: Array.from({ length: 6 }, (_, i) => makeMember(i + 1, `P${i + 1}`, 'FIXED', 167000)),
  });
  assert.equal(octResult.endingCashBalance, 170000);
  const novPlan = computeNextMonthCarryPlan(octResult, '2026-11', 'PER_MEMBER', new Set(['1', '2', '3', '4', '5', '6']), []);
  assert.equal(novPlan.previousMonthTotalBalance, 170000);
  assert.equal(novPlan.surplusPerMember, 28000);

  const novReport = new TeamMonthReportBuilder().build({
    members: Array.from({ length: 6 }, (_, i) => ({
      id: BigInt(i + 1),
      teamId: 1n,
      playerId: BigInt(i + 101),
      memberType: 'FIXED',
      active: true,
      notes: null,
      createdAt: new Date(),
      player: { id: BigInt(i + 101), displayName: `P${i + 1}`, email: `p${i}@test` },
      payments: [],
    })),
    players: [],
    fundPreview: true,
    fund: {
      monthlyFee: 167000,
      courtCost: 1000000,
      otherCost: 0,
      previousBalance: novPlan.nextPreviousCommonBalance,
      carryMode: 'PER_MEMBER',
    },
    expenses: [],
    previousMonthBalance: 170000,
    settlement: novPlan,
  });
  assert.equal(novReport.finance.previousBalance, 170000);
  assert.equal(novReport.finance.totalSpent, 0);
  assert.equal(novReport.finance.balance, 170000, 'tháng mới chưa chi gì, dư đầu 170k thì còn lại vẫn phải là 170k');
  assert.equal(novReport.finance.projectedBalance, 4000, 'dự kiến cuối tháng thu đủ trừ sân 1tr mới còn 4k');
});

test('TeamFundService: markAllPaid chỉ nâng lên mức cần đóng sau trừ tiền thừa; settleSurplusRefund ghi/hủy chuẩn server', async () => {
  const writes = [];
  const settlementOps = [];
  const M12 = new Date('2026-12-01T00:00:00Z');
  const prisma = {
    teamMonthFund: { findUnique: async () => ({ feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee: 500000 }) },
    teamMember: { findMany: async () => [{ id: 1n, active: true, leftMonth: null }, { id: 2n, active: true, leftMonth: null }] },
    teamMemberPayment: {
      findMany: async () => [
        { memberId: 1n, carryAmount: 100000 }, // cần đóng thêm 400k
        { memberId: 2n, carryAmount: 600000 }, // đã dư hoàn toàn, cần đóng thêm 0đ
      ],
      upsert: (payload) => payload,
    },
    teamSurplusSettlement: {
      upsert: async (args) => settlementOps.push(['upsert', args.create]),
      deleteMany: async (args) => settlementOps.push(['delete', args.where]),
    },
    $transaction: async (items) => {
      if (Array.isArray(items)) writes.push(...items);
      return items;
    },
  };
  const detail = {
    resolveCarryPlanForMonth: async () => ({
      refunds: [{ memberId: 9n, displayName: 'Lê B', refundDue: 120000, settled: false, mismatch: false }],
    }),
  };
  const months = { ensureMonth: async () => undefined, recompute: async () => undefined };
  const service = new TeamFundService(detail, prisma, months);

  await service.updatePayments(1n, '2026-12', { markAllPaid: '1', amount_1: '', amount_2: '' });
  const byId = Object.fromEntries(writes.map((w) => [w.where.memberId_fundMonth.memberId.toString(), w.update]));
  assert.equal(byId['1'].paidAmount, 400000, 'đánh tiếp có dư 100k -> Tất cả đã đóng điền 400k');
  assert.equal(byId['1'].paymentStatus, 'PAID');
  assert.equal(byId['2'].paidAmount, 0, 'siêu thừa đã dư đóng tháng -> giữ 0đ vẫn PAID');
  assert.equal(byId['2'].paymentStatus, 'PAID');

  await service.settleSurplusRefund(1n, '2026-12', { memberId: '9', action: 'settle' });
  assert.equal(settlementOps[0][0], 'upsert');
  assert.equal(settlementOps[0][1].refundedAmount, 120000, 'lấy đúng số tiền hoàn từ server');
  assert.deepEqual(settlementOps[0][1].fundMonth, M12);

  await service.settleSurplusRefund(1n, '2026-12', { memberId: '9', action: 'unsettle' });
  assert.equal(settlementOps[1][0], 'delete');
});

test('GroupService.removalPreview ước lượng tiền thừa tháng trước cần hoàn khi gỡ khỏi nhóm', async () => {
  const d = (iso) => new Date(`${iso}T00:00:00Z`);
  const prisma = {
    playerGroup: { findFirst: async () => ({ id: 9n, name: 'Nhóm tối T3' }) },
    player: { findUnique: async () => ({ id: 5n, displayName: 'Bình', email: 'binh@test' }) },
    teamClubGroup: { findMany: async () => [{ teamId: 100n, team: { id: 100n, name: 'Đội T3' } }] },
    teamMember: { findFirst: async () => ({ id: 10n, memberType: 'FIXED', payments: [] }) },
    playerGroupMember: { findMany: async () => [] },
    teamMonthFund: { findMany: async () => [{ fundMonth: d('2026-12-01'), monthlyFee: 500000, carryMode: 'PER_MEMBER' }] },
    teamExpense: { findMany: async () => [] },
    teamGuestReceipt: { findMany: async () => [] },
    teamMemberPayment: { findMany: async () => [] },
    tournamentRegistration: { findMany: async () => [] },
  };
  const teamDetail = {
    monthRoster: async () => [{ id: 10n, memberType: 'FIXED' }, { id: 11n, memberType: 'FIXED' }],
    resolveCarryPlanForMonth: async (teamId, fundMonth, mode, simulatedRoster) => {
      assert.deepEqual(simulatedRoster.map((r) => r.id), [11n], 'phải giả lập bỏ người sắp rời để tính phần hoàn');
      return { detailByMemberId: new Map([['10', { continuing: false, carryAvailable: 100000, debtRemaining: 0 }]]) };
    },
  };
  const preview = await new GroupService(prisma, {}, teamDetail).removalPreview(
    { id: '20', email: 'bob', displayName: 'Bob', role: 'ADMIN' },
    9n,
    5n,
    '2026-12',
  );
  assert.deepEqual(preview.teams[0].refundEstimate, { previousMonth: '2026-11', carryAvailable: 100000, debtRemaining: 0 });
});

test('render các tab Đội bóng (overview, income, settings, members, email-modal) hiển thị đúng cấn trừ và hoàn tiền', async () => {
  const common = {
    currentUser: { id: '1', role: 'ADMIN', displayName: 'Admin', email: 'admin@test' },
    featureSet: new Set(['TOURNAMENTS', 'TEAMS', 'PERMISSIONS']),
    isRoot: true,
    path: '/teams/1/income',
    formatMoney: (value) => Math.round(Number(value) || 0).toLocaleString('en-US'),
  };
  const detailLocals = {
    ...common,
    team: { id: 1n, name: 'Đội Tối T3', description: '', ownerAdmin: null, permissions: [], groups: [] },
    groups: [],
    allPlayers: [],
    players: [],
    expenses: [],
    guestReceipts: [],
    admins: [],
    selectedMonth: '2026-12',
    fundPreview: false,
    fund: { feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee: 500000, courtCost: 5000000, otherCost: 0, previousBalance: 8000, notes: '' },
    previousSharedBalance: 1008000,
    previousPerMemberBalance: 8000,
    teamLink: 'https://app.test/teams/1/members',
    emailList: 'an@test',
    settlement: {
      hasPreviousMonth: true,
      previousMonthKey: '2026-11',
      surplusPerMember: 100000,
      previousMonthTotalBalance: 1008000,
      previousMonthCommonRemainder: 8000,
      continuingCarryTotal: 800000,
      refundTotal: 200000,
    },
    members: [
      {
        id: 1n,
        playerId: 11n,
        memberType: 'FIXED',
        active: true,
        player: { id: 11n, displayName: 'An Đánh Tiếp', email: 'an@test' },
        baseExpectedAmount: 500000,
        carryCredit: 100000,
        appliedCarry: 100000,
        unusedCarry: 0,
        expectedAmount: 400000,
        paidAmount: 0,
        paymentStatus: 'UNPAID',
        difference: -400000,
        prevDebtRemaining: 0,
        carryDetail: { previousMonth: '2026-11', personalDelta: 0, debtCovered: 0, alreadyRefunded: 0 },
      },
    ],
    refunds: [
      {
        memberId: 2n,
        displayName: 'Bình Nghỉ',
        previousMonth: '2026-11',
        surplusShare: 100000,
        unusedCarry: 0,
        personalDelta: 0,
        debtCovered: 0,
        refundDue: 100000,
        debtRemaining: 0,
        settled: false,
        settledAmount: 0,
        settledAt: null,
        mismatch: false,
      },
    ],
    finance: {
      carryMode: 'PER_MEMBER',
      fundPreview: false,
      monthlyFee: 500000,
      suggestedMonthlyFee: 500000,
      courtCost: 5000000,
      effectiveCourtCost: 5000000,
      guestPaid: 0,
      otherCost: 0,
      totalRequired: 4992000,
      previousCommonBalance: 108000,
      previousCarryBalance: 100000,
      previousBalance: 208000,
      previousMonthBalance: 108000,
      previousMonthTotalBalance: 1008000,
      surplusPerMember: 100000,
      refundTotal: 100000,
      refundPendingTotal: 100000,
      refundSettledTotal: 0,
      refundPendingCount: 1,
      continuingCarryCount: 1,
      baseTotalDue: 500000,
      carryAppliedTotal: 100000,
      unusedCarryTotal: 0,
      totalPaid: 0,
      overpaidTotal: 0,
      fixedPaid: 0,
      totalFund: 608000,
      totalExpense: 0,
      totalSpent: 5000000,
      totalDue: 400000,
      totalMissing: 400000,
      balance: -4492000,
      projectedBalance: -4492000,
      operatingBalance: -4492000,
      memberCount: 1,
      fixedCount: 1,
      fixedUnpaidCount: 1,
      guestCount: 0,
      paidCount: 0,
      unpaidCount: 1,
    },
  };

  const incomeHtml = await renderView('teams/detail.ejs', { ...detailLocals, section: 'income' });
  assert.match(incomeHtml, /action="\/teams\/1\/fee-setting"/, 'chỉnh mức phí nằm ngay tab Khoản thu');
  assert.match(incomeHtml, /Mức phí chuẩn \/ người/);
  assert.match(incomeHtml, /Gợi ý chia đều: \(Tiền sân 5,000,000đ\)/);
  assert.match(incomeHtml, /Dư 2026-11: -100,000đ/);
  assert.match(incomeHtml, /\/ 400,000đ/, 'ô nhập hiển thị cần đóng thêm 400k');
  assert.match(incomeHtml, /id="surplus-refunds"/);
  assert.match(incomeHtml, /Hoàn tiền thừa tháng 2026-11 \(Người nghỉ\)/);
  assert.match(incomeHtml, /Bình Nghỉ/);
  assert.match(incomeHtml, /action="\/teams\/1\/surplus-refunds"/);

  const overviewHtml = await renderView('teams/detail.ejs', { ...detailLocals, section: 'overview' });
  assert.match(overviewHtml, /Trừ 1 người đánh tiếp: 100,000đ/);
  assert.match(overviewHtml, /Hoàn người nghỉ: 100,000đ/);
  assert.match(overviewHtml, /Quỹ giữ đội: 8,000đ/);
  assert.match(overviewHtml, /= Dư đầu tháng 208,000đ \+ cả đội phải đóng 400,000đ − Hoàn người nghỉ 100,000đ − Tổng đã chi 5,000,000đ/);
  assert.doesNotMatch(overviewHtml, /Dự kiến cuối tháng/);

  const settingsHtml = await renderView('teams/detail.ejs', { ...detailLocals, section: 'settings' });
  assert.match(settingsHtml, /name="courtCost"/);
  assert.match(settingsHtml, /name="otherCost"/);
  assert.match(settingsHtml, /name="notes"/);
  assert.doesNotMatch(settingsHtml, /name="carryMode"/, 'Cài đặt không còn ô chọn chế độ tiền thừa');
  assert.doesNotMatch(settingsHtml, /name="feeMode"/, 'Cài đặt không còn ô chọn cách tính mức phí');
  assert.doesNotMatch(settingsHtml, /name="previousBalance"/, 'Cài đặt không còn ô quỹ tháng trước mang sang');

  const membersHtml = await renderView('teams/detail.ejs', { ...detailLocals, section: 'members' });
  assert.match(membersHtml, /Dư 2026-11: -100,000đ/);
  assert.match(membersHtml, /Hoàn tiền thừa tháng trước \(Nghỉ từ 2026-12\)/);
});

test('removalMonth cho phép chọn bất kỳ tháng hợp lệ nào (kể cả tháng trước), TeamFundService tách chi phí và mức phí', async () => {
  const now = new Date().toISOString().slice(0, 7);
  assert.equal(removalMonth(undefined), now);
  assert.equal(removalMonth('2025-10'), '2025-10', 'không bị khóa tháng cũ');
  assert.equal(removalMonth('2026-11'), '2026-11');
  assert.equal(removalMonth('2099-01'), '2099-01');
  assert.equal(removalMonth('invalid'), now);

  const removeHtml = await renderView('groups/remove-member.ejs', {
    ...{
      currentUser: { id: '1', role: 'ADMIN', displayName: 'Admin', email: 'admin@test' },
      featureSet: new Set(['TOURNAMENTS', 'TEAMS']),
      isRoot: true,
      path: '/groups/1/members/2/remove',
      formatMoney: (value) => Math.round(Number(value) || 0).toLocaleString('en-US'),
    },
    preview: {
      group: { id: 1n, name: 'Hội tối T3' },
      player: { id: 2n, displayName: 'An', email: 'an@test' },
      month: '2026-11',
      teams: [],
      unpaidTournaments: [],
      hasWarnings: false,
    },
  });
  assert.match(removeHtml, /name="month" value="2026-11"/);
  assert.doesNotMatch(removeHtml, /id="removeMonthSelect"[^>]*min=/, 'ô chọn tháng rời đội không bị giới hạn min');

  const updated = [];
  const fundRow = { id: 5n, feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee: 167000, courtCost: 1000000, otherCost: 0, previousBalance: 2000 };
  const prisma = {
    teamMonthFund: {
      findUnique: async () => fundRow,
      update: async ({ data }) => {
        updated.push(data);
        Object.assign(fundRow, data);
      },
    },
  };
  const service = new TeamFundService({}, prisma, { ensureMonth: async () => undefined });
  await service.setCosts(1n, '2026-11', { courtCost: '1,200,000', otherCost: '50,000', notes: 'sân mới' });
  assert.deepEqual(updated[0], { courtCost: 1200000, otherCost: 50000, notes: 'sân mới' }, 'setCosts chỉ sửa chi phí, giữ nguyên mức phí');

  await service.setMonthlyFeeSetting(1n, '2026-11', { monthlyFee: '200,000' });
  assert.deepEqual(updated[1], { feeMode: 'MANUAL', carryMode: 'PER_MEMBER', monthlyFee: 200000 }, 'setMonthlyFeeSetting chỉ sửa mức phí, giữ nguyên tiền sân');

  await service.setMonthlyFeeSetting(1n, '2026-11', { action: 'auto' });
  assert.deepEqual(updated[2], { feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee: 0 }, 'dùng gợi ý chuyển về AUTO');
});

test('TeamDetailService.resolveCarryPlanForMonth tự tính xuyên chuỗi 3 tháng liên tiếp (T10 -> T11 -> T12)', async () => {
  const d = (iso) => new Date(`${iso}T00:00:00Z`);
  const funds = [
    // T10 (SHARED): 2 người, phí 500k, sân 700k -> dư 300k
    { id: 10n, teamId: 1n, fundMonth: d('2026-10-01'), feeMode: 'AUTO', carryMode: 'SHARED', monthlyFee: 500000, courtCost: 700000, otherCost: 0, previousBalance: 0 },
    // T11 (PER_MEMBER): T10 dư 300k chia 2 = 150k/người; An (1n) & Bình (2n) đánh tiếp -> sân T11 = 800k -> phí T11 = 400k, cần đóng thêm 250k mỗi người.
    // Cuối T11 phát sinh chi nước 100k -> dư T11 chỉ còn 800k - 800k - 100k? Đợi: phí 400k*2=800k, sân 600k + chi 100k = 700k -> dư T11 = 100k -> 50k/người!
    { id: 11n, teamId: 1n, fundMonth: d('2026-11-01'), feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee: 300000, courtCost: 600000, otherCost: 0, previousBalance: 0 },
  ];
  const payments = [
    { id: 1n, memberId: 1n, fundMonth: d('2026-10-01'), memberType: 'FIXED', carryAmount: 0, paidAmount: 500000, paymentStatus: 'PAID', member: { id: 1n, playerId: 11n, memberType: 'FIXED', player: { displayName: 'An', email: 'a@t' } } },
    { id: 2n, memberId: 2n, fundMonth: d('2026-10-01'), memberType: 'FIXED', carryAmount: 0, paidAmount: 500000, paymentStatus: 'PAID', member: { id: 2n, playerId: 12n, memberType: 'FIXED', player: { displayName: 'Bình', email: 'b@t' } } },
    // Ở T11: phí chuẩn T11 AUTO = (600k - 0)/2 = 300k; mỗi người được trừ 150k từ T10 -> cần đóng 150k! An đóng đủ 150k, Bình đóng 200k (lố 50k).
    { id: 3n, memberId: 1n, fundMonth: d('2026-11-01'), memberType: 'FIXED', carryAmount: 150000, paidAmount: 150000, paymentStatus: 'PAID', member: { id: 1n, playerId: 11n, memberType: 'FIXED', player: { displayName: 'An', email: 'a@t' } } },
    { id: 4n, memberId: 2n, fundMonth: d('2026-11-01'), memberType: 'FIXED', carryAmount: 150000, paidAmount: 200000, paymentStatus: 'PAID', member: { id: 2n, playerId: 12n, memberType: 'FIXED', player: { displayName: 'Bình', email: 'b@t' } } },
  ];
  const expenses = [
    // T11 vừa được sửa thêm khoản chi 100k -> quỹ chơi T11 còn 600k - 600k - 100k = -100k? Đợi: baseTotalDue T11 = 2 * 300k = 600k!
    // Nếu không chi thì 600 - 600 = 0; đặt courtCost = 500k ở T11 xem! Hoặc thêm guestReceipt 200k ở T11 -> operatingBalance = 600 + 200 - 600 - 100 = +100k -> 50k/người!
    { teamId: 1n, expenseMonth: d('2026-11-01'), amount: 100000 },
  ];
  const receipts = [{ teamId: 1n, receiptMonth: d('2026-11-01'), amount: 200000 }];

  const prisma = {
    teamMonthFund: { findMany: async () => funds },
    teamMemberPayment: { findMany: async () => payments },
    teamExpense: { findMany: async () => expenses },
    teamGuestReceipt: { findMany: async () => receipts },
    teamSurplusSettlement: { findMany: async () => [] },
  };
  const targetMembers = [
    { id: 1n, memberType: 'FIXED', player: { displayName: 'An' }, payments: [] }, // An đánh tiếp T12; Bình nghỉ T12!
  ];
  const plan = await new TeamDetailService(prisma).resolveCarryPlanForMonth(1n, d('2026-12-01'), 'PER_MEMBER', targetMembers);
  assert.equal(plan.surplusPerMember, 50000, 'T11 dư 100k / 2 người = 50k/người');
  assert.equal(plan.carryByMemberId.get('1'), 50000, 'An đánh tiếp mang 50k sang T12');
  assert.equal(plan.refunds.length, 1);
  assert.equal(plan.refunds[0].displayName, 'Bình');
  assert.equal(plan.refunds[0].refundDue, 100000, 'Bình nghỉ nhận 50k chia dư + 50k đóng lố T11 = 100k');
});

test('tháng đã chốt mặc định coi như đã thu đủ tiền: T12 sân 4tr + khác 1.4tr + dư 4k, chưa thu đồng nào -> Quỹ còn lại = 1,404,000đ', async () => {
  const members = Array.from({ length: 6 }, (_, i) => ({
    id: BigInt(i + 1),
    teamId: 1n,
    playerId: BigInt(i + 101),
    memberType: 'FIXED',
    active: true,
    notes: null,
    createdAt: new Date(),
    player: { id: BigInt(i + 101), displayName: `VĐV ${i + 1}`, email: `v${i + 1}@test` },
    payments: [{ paidAmount: 0, carryAmount: 0, paymentStatus: 'UNPAID' }],
  }));
  const monthlyFee = suggestMonthlyFeeForMode('PER_MEMBER', 4000000, 1400000, 4000, 6);
  assert.equal(monthlyFee, 900000);

  const report = new TeamMonthReportBuilder().build({
    members,
    players: [],
    fundPreview: false,
    fund: {
      monthlyFee,
      courtCost: 4000000,
      otherCost: 1400000,
      previousBalance: 4000,
      carryMode: 'PER_MEMBER',
    },
    expenses: [],
    previousMonthBalance: 4000,
  });

  assert.equal(report.finance.previousBalance, 4000);
  assert.equal(report.finance.totalDue, 5400000);
  assert.equal(report.finance.totalPaid, 0);
  assert.equal(report.finance.totalSpent, 4000000);
  assert.equal(report.finance.balance, 1404000, '4k dư + 5.4tr phải đóng − 4tr sân = 1,404,000đ dù chưa thu ai');

  const common = {
    currentUser: { id: '1', role: 'ADMIN', displayName: 'Admin', email: 'admin@test' },
    featureSet: new Set(['TOURNAMENTS', 'TEAMS', 'PERMISSIONS']),
    isRoot: true,
    path: '/teams/1/overview',
    formatMoney: (value) => Math.round(Number(value) || 0).toLocaleString('en-US'),
  };
  const overviewHtml = await renderView('teams/detail.ejs', {
    ...common,
    section: 'overview',
    team: { id: 1n, name: 'TEST', description: '', ownerAdmin: null, permissions: [], groups: [] },
    groups: [],
    allPlayers: [],
    players: [],
    expenses: [],
    guestReceipts: [],
    admins: [],
    selectedMonth: '2026-12',
    fundPreview: false,
    fund: { feeMode: 'AUTO', carryMode: 'PER_MEMBER', monthlyFee, courtCost: 4000000, otherCost: 1400000, previousBalance: 4000, notes: '' },
    teamLink: 'https://app.test/teams/1/members',
    emailList: '',
    members: report.members,
    refunds: report.refunds,
    finance: report.finance,
  });
  assert.match(overviewHtml, /<strong>1,404,000đ<\/strong>/);
  assert.match(overviewHtml, /= Dư đầu tháng 4,000đ \+ cả đội phải đóng 5,400,000đ − Tổng đã chi 4,000,000đ/);

  // Nếu có 1 người đóng dư +100k (1,000,000đ thay vì 900,000đ), 5 người còn lại chưa đóng:
  members[0].payments = [{ paidAmount: 1000000, carryAmount: 0, paymentStatus: 'PAID' }];
  const overpaidReport = new TeamMonthReportBuilder().build({
    members,
    players: [],
    fundPreview: false,
    fund: {
      monthlyFee,
      courtCost: 4000000,
      otherCost: 1400000,
      previousBalance: 4000,
      carryMode: 'PER_MEMBER',
    },
    expenses: [],
    previousMonthBalance: 4000,
  });
  assert.equal(overpaidReport.finance.overpaidTotal, 100000);
  assert.equal(overpaidReport.finance.balance, 1504000);
  assert.equal(overpaidReport.finance.operatingBalance, 1404000);
});
