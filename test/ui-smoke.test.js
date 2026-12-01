const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');
const { normalizedPath } = require('../dist/logs/log-action');
const { TournamentDetailViewModelBuilder } = require('../dist/tournaments/tournament-detail-view-model');

const root = path.join(__dirname, '..');

function renderView(viewPath, locals) {
  return ejs.renderFile(path.join(root, 'src/views', viewPath), locals);
}

function commonLocals(route = '/') {
  return {
    currentUser: { role: 'ADMIN', displayName: 'Admin', email: 'admin@test' },
    featureSet: new Set(['TOURNAMENTS', 'TEAMS', 'PERMISSIONS']),
    isRoot: true,
    path: route,
    formatMoney: (value) => String(Math.round(Number(value) || 0)),
  };
}

function tournamentLocals(section) {
  const common = commonLocals(`/tournaments/1/${section}`);
  const detail = {
    tournament: {
      id: 1n,
      name: 'Test Cup',
      venue: 'Court 1',
      expectedPlayers: 4,
      courtCost: 100,
      foodCost: 50,
      prizeCost: 200,
      otherCost: 20,
      prizeRate1: 50,
      prizeRate2: 30,
      prizeRate3: 20,
      format: 'GROUP_KNOCKOUT',
      playType: 'DOUBLES',
      courtCount: 2,
      knockoutQualifierCount: 4,
      touchScore: 11,
      maxScore: 15,
      knockoutTouchScore: 15,
      knockoutMaxScore: 19,
      externalRegistrationEnabled: true,
      startTime: new Date(),
      endTime: new Date(),
    },
    registrations: [
      {
        id: 1n,
        playerId: 1n,
        player: { id: 1n, displayName: 'An', email: 'an@test' },
        externalName: null,
        externalEmail: null,
        source: 'PLAYER',
        status: 'ACTIVE',
        paymentStatus: 'PAID',
        paidAmount: 120,
        skillLevel: 'A',
      },
    ],
    reserveRegistrations: [],
    withdrawnRegistrations: [],
    players: [{ id: 2n, displayName: 'Binh', email: 'binh@test', skillLevel: 'B' }],
    matches: [
      {
        id: 1n,
        roundNumber: 1,
        courtNumber: 1,
        stage: 'Vòng bảng',
        groupName: 'A',
        teamA: 'An / Binh',
        teamB: 'Cuong / Dung',
        scoreA: 0,
        scoreB: 0,
        scoreOrder: 2,
        servingTeam: 'A',
        status: 'PLAYING',
      },
    ],
    rankingGroups: [{ groupName: 'A', rows: [{ teamName: 'An / Binh', played: 0, won: 0, lost: 0, rankingPoints: 0, pointDiff: 0 }] }],
    groupBoards: [{ groupName: 'A', teams: ['An / Binh', 'Cuong / Dung'] }],
  };
  const minimumFee = 100;
  const builder = new TournamentDetailViewModelBuilder();
  const detailContext = builder.build({
    currentUser: common.currentUser,
    detail,
    externalLink: 'https://render.example/external-register/1',
    minimumFee,
    tournamentLink: 'https://render.example/tournaments/1/players',
  });
  return {
    ...common,
    ...detail,
    ...detailContext,
    detailContext,
    minimumFee,
    section,
  };
}

test('permission page renders bulk edit and create admin controls', async () => {
  const html = await renderView('permissions.ejs', {
    ...commonLocals('/permissions'),
    admins: [{ id: 2n, username: 'subadmin', displayName: 'Sub Admin', permissions: [{ feature: 'TEAMS' }] }],
    features: ['TOURNAMENTS', 'TEAMS', 'PERMISSIONS'],
  });

  assert.match(html, /permission-create-form/);
  assert.match(html, /permission-create-action/);
  assert.match(html, /name="username_2"/);
  assert.match(html, /name="features_2"/);
});

function logLocals(over = {}) {
  return {
    ...commonLocals('/logs'),
    logs: [
      { createdAt: new Date('2026-08-03T03:00:00Z'), level: 'ERROR', username: 'admin@test', userRole: 'ADMIN',
        category: 'HTTP', action: 'POST /teams/1/expenses', method: 'POST', path: '/teams/1/expenses',
        statusCode: 500, durationMs: 12, details: '', errorMessage: 'boom' },
    ],
    level: 'ERROR',
    levels: ['ERROR', 'WARN', 'INFO', 'ALL'],
    category: 'ALL',
    categories: ['ALL', 'HTTP', 'ACCESS', 'REDIS'],
    user: 'ALL',
    users: [{ value: 'ALL', label: 'Tất cả' }, { value: 'admin@test', label: 'admin@test' }],
    ...over,
  };
}

test('log page filters by user and every filter link carries all three params', async () => {
  const html = await renderView('logs/index.ejs', logLocals({ user: 'admin@test' }));

  assert.match(html, /name="user"/, 'phải có ô chọn tài khoản');
  assert.match(html, /value="admin@test" selected/);
  // Bấm đổi mức mà mất tham số user thì bảng âm thầm quay về "mọi tài khoản".
  assert.match(html, /href="\/logs\?level=WARN&amp;category=ALL&amp;user=admin%40test"/);
  assert.match(html, /href="\/logs\?level=ERROR&amp;category=HTTP&amp;user=admin%40test"/);
  assert.match(html, /Bỏ lọc/, 'đang lọc một người thì phải có đường thoát');
});

test('log page keeps REDIS shortcut, hides clear-filter when unfiltered, and states empty results', async () => {
  const html = await renderView('logs/index.ejs', logLocals());
  assert.match(html, /href="\/logs\?level=ALL&amp;category=REDIS&amp;user=ALL"/, 'nhóm Redis vẫn mở mức về ALL như cũ');
  assert.doesNotMatch(html, /Bỏ lọc/, 'chưa lọc ai thì không bày nút bỏ lọc');

  const empty = await renderView('logs/index.ejs', logLocals({ logs: [] }));
  assert.match(empty, /Không có dòng log nào khớp/, 'bảng rỗng trơn trông như chưa tải xong');
});

/** Lọc theo tài khoản không có dòng nào: ô chọn phải hiện đúng người đó, không nhảy sang người khác. */
test('log page keeps the filtered account in the dropdown even with no rows', async () => {
  const html = await renderView('logs/index.ejs', logLocals({ user: 'ghost@test', logs: [] }));

  assert.match(html, /value="ghost@test" selected/);
  assert.match(html, /không có log/);
});

test('tournament schedule view keeps score modal and registration copy contract', async () => {
  const html = await renderView('tournaments/detail.ejs', tournamentLocals('schedule'));

  assert.match(html, /id="scoreModal"/);
  assert.match(html, /data-score-target="A"/);
  assert.match(html, /data-score-order-select="2"/);
  assert.match(html, /data-score-close data-loading-text=/);
  assert.match(html, /https:\/\/render\.example\/external-register\/1/);
});

test('vòng quay chia trận có mặt và mang theo danh sách vận động viên', async () => {
  const html = await renderView('tournaments/detail.ejs', tournamentLocals('schedule'));

  assert.match(html, /data-spin-open/, 'thiếu nút mở vòng quay cạnh nút Chia trận');
  assert.match(html, /data-spin-modal/, 'thiếu khung vòng quay');
  assert.match(html, /\/js\/spin-pairing\.js/, 'phải nạp phần rule trước phần giao diện');
  assert.match(html, /\/js\/spin-draw\.js/);

  // Bánh xe thật (múi + kim), không còn là cột tên chạy dọc như bản đầu.
  assert.match(html, /data-spin-wheel/, 'thiếu chỗ cắm bánh xe');
  assert.match(html, /wheel-pointer/, 'bánh xe không có kim thì không biết dừng ở đâu');
  assert.match(html, /data-spin-pool/, 'thiếu nhãn cho biết đang bốc trong nhóm nào');
  assert.match(html, /data-spin-picked/, 'thiếu chỗ hiện cặp đang ghép');
  assert.doesNotMatch(html, /spin-reel/, 'ô quay kiểu cột tên cũ phải gỡ hẳn');
  assert.doesNotMatch(html, /wheel-hub"/, 'nút quay trong lòng bánh xe đã bỏ, chỉ còn nút ngoài');
  assert.match(html, /data-tournament-id/, 'thiếu id giải để lưu bản nháp riêng cho từng giải');
  // wheel.js phải nạp TRƯỚC spin-draw.js, nếu không spin-draw thoát sớm và nút quay im lìm.
  assert.ok(html.indexOf('/js/wheel.js') < html.indexOf('/js/spin-draw.js'), 'sai thứ tự nạp script');

  // Dữ liệu đi qua data-* chứ không phải <script> nhúng, vì CSP chặn script inline.
  const players = html.match(/data-players="([^"]*)"/);
  assert.ok(players, 'vòng quay phải nhận danh sách VĐV qua data-players');
  const parsed = JSON.parse(players[1].replace(/&#34;/g, '"').replace(/&amp;/g, '&'));
  assert.deepEqual(parsed, [{ name: 'An', skill: 'A' }]);
  assert.doesNotMatch(html, /<script>[^<]*data-players/, 'không được nhúng dữ liệu bằng script inline');
});

test('thi đơn vẫn có chọn đội thủ công và vòng quay; đánh bảng có ô chọn bảng', async () => {
  const locals = tournamentLocals('schedule');
  const registration = (id, name) => ({ ...locals.registrations[0], id: BigInt(id), playerId: BigInt(id), player: { id: BigInt(id), displayName: name, email: `${id}@test` } });
  locals.registrations = ['An', 'Bình', 'Cường', 'Dũng', 'Em', 'Phúc', 'Giang', 'Hà'].map((name, index) => registration(index + 1, name));
  locals.tournament = { ...locals.tournament, playType: 'SINGLES', knockoutQualifierCount: 4 };
  // Các phần con nhận locals qua `detailContext` (xem detail.ejs) nên phải ghi vào đó.
  locals.detailContext = { ...locals.detailContext, manualGroupCount: 2 };
  const html = await renderView('tournaments/detail.ejs', locals);

  assert.match(html, /Chọn đội thủ công/, 'thi đơn cũng phải chọn được đội thủ công');
  assert.match(html, /name="teamA_8"/, 'thi đơn: mỗi người một ô');
  assert.doesNotMatch(html, /name="teamB_1"/, 'thi đơn không có ô thành viên 2');
  assert.match(html, /name="group_1"/, 'đánh bảng phải có ô chọn bảng cho từng đội');
  assert.match(html, /<option value="B">B<\/option>/, 'ô bảng phải liệt kê đủ số bảng');
  assert.match(html, /data-spin-open/, 'thi đơn cũng phải có vòng quay');
  assert.match(html, /data-play-type="SINGLES"/);
  assert.match(html, /data-group-count="2"/);

  // Vòng tròn thi đôi: có ghép tay, không có ô bảng.
  const roundRobin = tournamentLocals('schedule');
  roundRobin.registrations = locals.registrations;
  roundRobin.tournament = { ...roundRobin.tournament, format: 'ROUND_ROBIN' };
  roundRobin.detailContext = { ...roundRobin.detailContext, manualGroupCount: 1 };
  const rrHtml = await renderView('tournaments/detail.ejs', roundRobin);
  assert.match(rrHtml, /Ghép đội thủ công/);
  assert.match(rrHtml, /name="teamB_4"/);
  assert.doesNotMatch(rrHtml, /name="group_1"/, 'vòng tròn không có bảng');
  assert.match(rrHtml, /data-spin-open/);
});

test('vòng quay không hiện ở thể thức đôi xoay vòng (đội tự đổi mỗi vòng)', async () => {
  const locals = tournamentLocals('schedule');
  locals.tournament = { ...locals.tournament, format: 'AMERICANO' };
  const html = await renderView('tournaments/detail.ejs', locals);

  assert.doesNotMatch(html, /data-spin-open/);
  assert.doesNotMatch(html, /data-spin-modal/);
  assert.doesNotMatch(html, /thủ công/, 'đôi xoay vòng không có ghép đội thủ công');
});

test('tournament create form only asks for info; prize settings live in Cài đặt', async () => {
  const common = commonLocals('/tournaments/new');
  const createHtml = await renderView('tournaments/form.ejs', {
    ...common,
    tournament: null,
    action: '/tournaments',
    prizeTotalPaid: 0,
  });
  const editHtml = await renderView('tournaments/form.ejs', {
    ...common,
    tournament: {
      id: 1n,
      name: 'Test Cup',
      venue: 'Court 1',
      expectedPlayers: 4,
      courtCount: 2,
      courtCost: 100,
      foodCost: 50,
      prizeCost: 200,
      otherCost: 20,
      prizeRate1: 50,
      prizeRate2: 30,
      prizeRate3: 20,
      format: 'ROUND_ROBIN',
      playType: 'SINGLES',
      touchScore: 11,
      maxScore: 15,
      knockoutTouchScore: 15,
      knockoutMaxScore: 19,
      knockoutQualifierCount: 2,
      externalRegistrationEnabled: false,
    },
    action: '/tournaments/1/edit',
    returnSection: 'settings',
    prizeTotalPaid: 500,
  });

  assert.doesNotMatch(createHtml, /data-prize-fund/);
  assert.doesNotMatch(createHtml, /name="courtCost"/);
  assert.match(createHtml, /name="name"/);
  assert.match(createHtml, /Tạo giải|Táº¡o giáº£i/);
  assert.doesNotMatch(editHtml, /name="prizeRate1"/);
  assert.match(editHtml, /\/tournaments\/1\/edit/);

  // Cấu hình (thể thức, lệ phí + chi phí, giải thưởng) nằm ở mục Cài đặt, gửi về /config.
  const settingsHtml = await renderView('tournaments/detail.ejs', tournamentLocals('settings'));
  assert.match(settingsHtml, /\/tournaments\/1\/config/);
  assert.match(settingsHtml, /name="feePerPlayer"[^>]*required/);
  assert.match(settingsHtml, /data-prize-fund/);
  assert.match(settingsHtml, /data-manual-prize-suggestion/);
  assert.match(settingsHtml, /data-min-teams="6"/);
});

test('external registration flow views render form and success login link', async () => {
  const form = await renderView('external-register.ejs', {
    tournament: { id: 1n, name: 'Test Cup' },
  });
  assert.match(form, /name="displayName"/);
  assert.match(form, /name="email"/);
  assert.match(form, /data-loading-text=/);

  const success = await renderView('external-success.ejs', {
    registration: { tournamentId: 1n, externalEmail: 'guest@test', status: 'ACTIVE' },
  });
  assert.match(success, /guest%40test/);
  assert.match(success, /next=/);
});

test('score reader renders for standalone friendly scoring', async () => {
  const html = await renderView('score-reader.ejs', commonLocals('/score-reader'));

  assert.match(html, /data-score-reader/);
  assert.match(html, /id="readerScoreA"/);
  assert.match(html, /\/uploads\/san_pick\.png/);
  assert.match(html, /score-reader-player-card side-a/);
  assert.match(html, /id="readerTeamAPlayerTitle"/);
  assert.match(html, /id="readerTeamBPlayerTitle"/);
  assert.match(html, /id="readerAPlayer1Name"/);
  assert.match(html, /id="readerBPlayer2Name"/);
  assert.match(html, /data-reader-serving-select="B"/);
  assert.doesNotMatch(html, /id="readerWinRally"/);
  assert.doesNotMatch(html, /id="readerLoseRally"/);
  assert.match(html, /data-reader-order="2"/);
  assert.match(html, /\/js\/score-reader\.js/);
  assert.doesNotMatch(html, /\/socket\.io\/socket\.io\.js/);
  assert.doesNotMatch(html, /\/js\/realtime\.js/);
  assert.doesNotMatch(html, /feature-hero-art/);
});

test('tournament route controllers stay split by workflow', () => {
  const controllerRoutes = {
    'src/tournaments/tournament.controller.ts': ['/tournaments', '/tournaments/new', '/tournaments/:id/edit', '/tournaments/:id/delete', '/tournaments/:id/:section'],
    'src/tournaments/tournament-registration.controller.ts': ['/tournaments/:id/registrations', '/tournaments/:id/registrations/bulk', '/tournaments/:id/payments', '/registrations/:id/skill'],
    'src/tournaments/tournament-schedule.controller.ts': ['/tournaments/:id/generate-schedule', '/tournaments/:id/manual-schedule'],
    'src/tournaments/external-registration.controller.ts': ['/external-register/:id'],
  };

  for (const [file, routes] of Object.entries(controllerRoutes)) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const route of routes) assert.match(source, new RegExp(escapeRegExp(route)));
  }
});

test('viewport disables mobile zoom and log paths are normalized', async () => {
  const html = await renderView('partials/head.ejs', { title: 'Test' });

  assert.match(html, /maximum-scale=1/);
  assert.match(html, /user-scalable=no/);
  assert.equal(normalizedPath('/tournaments/123/players'), '/tournaments/:id/players');
  assert.equal(normalizedPath('/external-register/456'), '/external-register/:id');
});

/**
 * CA THẬT (31/7/2026): chủ app báo "vẫn zoom được ở mọi trang" dù thẻ meta viewport đã có
 * `user-scalable=no` từ lâu. Nguyên nhân: **iOS bỏ qua thẻ đó từ iOS 10**, nên nó chưa bao
 * giờ có tác dụng trên iPhone — thiết bị chính của người dùng. Phải chặn cử chỉ bằng JS.
 * Test này khoá cả ba lớp lại để lần sau không ai gỡ nhầm một lớp rồi tưởng vẫn còn khoá.
 */
test('khoá zoom đủ ba lớp: meta + CSS touch-action + chặn cử chỉ bằng JS', async () => {
  const head = await renderView('partials/head.ejs', { title: 'Test' });
  const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/js/no-zoom.js'), 'utf8');

  // Lớp 1 + 2: script phải nạp ở HEAD (không phải bottom-menu) để cả trang đăng nhập và
  // các màn hình game — vốn không có menu dưới — cũng được khoá.
  assert.match(head, /no-zoom\.js/, 'phải nạp script chặn cử chỉ ngay ở head');
  assert.match(css, /touch-action:\s*pan-x pan-y/, 'CSS phải cấm chụm ngón, chỉ cho cuộn');

  // Lớp 3: iOS chỉ chịu thua ba sự kiện gesture* của Safari.
  for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
    assert.match(js, new RegExp(name), `thiếu chặn ${name} — iOS sẽ vẫn phóng to được`);
  }
  assert.match(js, /touches\.length > 1/, 'phải có phương án dự phòng cho chạm nhiều ngón');
  assert.match(js, /passive:\s*false/, 'không có passive:false thì preventDefault bị bỏ qua');
});

/**
 * CA THẬT (31/7/2026, ngay sau lần trên): zoom đã khoá được nhưng vẫn "kéo lê cả trang sang
 * ngang". Nguyên nhân: `overflow-x: hidden` nằm trong một media query nên chỉ ăn ở màn hẹp,
 * còn `touch-action: pan-x pan-y` thì vẫn cho phép kéo ngang. Nội dung rộng (bảng) phải tự
 * cuộn trong .table-wrap của nó chứ không được đẩy cả trang ra.
 */
test('trang không kéo lê sang ngang được: overflow-x khoá ở quy tắc CHUNG', () => {
  const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');

  // Cắt bỏ mọi khối @media rồi mới soi — quy tắc phải nằm ở phần chung.
  const base = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const htmlRule = base.match(/(^|\n)html\s*\{[^}]*\}/);
  const bodyRule = base.match(/(^|\n)body\s*\{[^}]*overflow-x[^}]*\}/);

  assert.ok(htmlRule, 'phải có quy tắc chung cho html');
  assert.match(htmlRule[0], /overflow-x:\s*hidden/, 'html phải chặn kéo ngang');
  assert.ok(bodyRule, 'body cũng phải chặn kéo ngang ở quy tắc chung, không nhét trong @media');
  assert.match(base, /overscroll-behavior:\s*none/, 'chặn kéo quá đà làm trang nhún nhảy');

  // Bảng rộng vẫn phải cuộn được trong khung của nó, nếu không là mất dữ liệu trên màn hẹp.
  assert.match(css, /\.table-wrap\s*\{[^}]*overflow-x:\s*auto/, '.table-wrap phải tự cuộn ngang');
});

/**
 * CA THẬT: con lăn chuột không cuộn được trang NÀO, chỉ kéo tay thanh cuộn bên phải mới ăn.
 *
 * Thủ phạm là hai thuộc tính vô hại khi đứng riêng nhưng chết người khi đứng chung trên
 * `body`: `overflow-x: hidden` khiến `overflow-y` của body bị spec tính lại thành `auto`, tức
 * body trở thành vùng cuộn — nhưng nó cao đúng bằng nội dung nên không có gì để cuộn. Con lăn
 * đi vào body trước, phải chain lên `html` mới cuộn được trang, và `overscroll-behavior: none`
 * ở body chặn đúng cái chain đó.
 *
 * Đo được bằng Playwright: giữ nguyên -> scrollY = 0 sau khi lăn 500px; bỏ overscroll-behavior
 * ở body -> scrollY = 500. Vì thế `overscroll-behavior` CHỈ được đặt ở `html`.
 */
test('lăn chuột cuộn được trang: body không được chặn scroll chaining', () => {
  const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');
  const base = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');

  for (const rule of base.match(/(^|\n)body\s*\{[^}]*\}/g) || []) {
    assert.doesNotMatch(
      rule,
      /overscroll-behavior/,
      'body có overflow-x:hidden nên là vùng cuộn; thêm overscroll-behavior ở đây là khoá luôn con lăn chuột của cả trang',
    );
  }

  const htmlRule = base.match(/(^|\n)html\s*\{[^}]*\}/);
  assert.match(htmlRule[0], /overscroll-behavior:\s*none/, 'chặn kéo quá đà vẫn phải còn, nhưng đặt ở html');
});

/** Mọi trang hoàn chỉnh đều phải đi qua partials/head — nếu không là lọt lưới khoá zoom. */
test('không trang nào tự dựng <head> riêng để lọt lưới khoá zoom', () => {
  const views = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ejs')) views.push(full);
    }
  };
  walk(path.join(root, 'src/views'));

  for (const file of views) {
    const source = fs.readFileSync(file, 'utf8');
    if (!/<head\b/.test(source)) continue;
    assert.ok(
      file.endsWith(`partials${path.sep}head.ejs`),
      `${path.relative(root, file)} tự dựng <head> riêng — phải include partials/head để có khoá zoom`,
    );
  }
});

/**
 * CA THẬT: ô `type="date"` trên Safari iOS render theo cỡ nội tại, to hơn ô chứa và ĐÈ
 * lên ô bên cạnh. Đã phải vá riêng cho ba form khác nhau, lần nào cũng phát hiện lại từ đầu,
 * vì bản vá nằm ở từng form thay vì quy tắc chung.
 * Test này khoá bản vá ở quy tắc chung để form tiếp theo không phải dẫm lại vết đó.
 */
test('ô ngày được chuẩn hoá ở quy tắc CHUNG, không vá lẻ theo từng form', () => {
  const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');

  const globalRule = css.match(/input\[type="date"\][^{]*\{[^}]*\}/);
  assert.ok(globalRule, 'phải có quy tắc chung cho input[type="date"]');
  assert.match(globalRule[0], /appearance:\s*none/, 'phải bỏ giao diện native, nếu không iOS tự phình ô');
  assert.match(globalRule[0], /max-width:\s*100%/, 'phải chặn tràn khỏi ô chứa');

  // Không còn bản vá riêng lẻ nào cho ô ngày.
  const perFormPatches = css.match(/^\s*\.[\w-]+\s+input\[type="date"\]/gm) || [];
  assert.deepEqual(
    perFormPatches.map((s) => s.trim()),
    [],
    'ô ngày phải được vá ở quy tắc chung, không thêm bản vá riêng cho từng form',
  );
});

test('ghi điểm: client chờ ack, có đường HTTP dự phòng và không tin tiếng vọng của chính mình', () => {
  // Chủ app 28/9/2026: điểm 11-5 hết trận mà refresh không thấy — vì emit rồi quên. Khoá lại thiết kế
  // "lưu có xác nhận" để sau không ai rút gọn về socket.emit trần.
  const source = fs.readFileSync(path.join(root, 'public/js/scoreboard.js'), 'utf8');
  assert.match(source, /socket\.timeout\(/, 'emit điểm phải kèm timeout + callback ack');
  assert.match(source, /\/matches\/\$\{[^}]+\}\/score/, 'phải có đường HTTP dự phòng');
  assert.match(source, /sendBeacon/, 'đóng tab giữa chừng thì gửi nốt bằng sendBeacon');
  assert.match(source, /origin === socket\.id/, 'phải nhận ra tiếng vọng của chính mình');
  assert.doesNotMatch(source, /setStatus\('Đã gửi điểm'/, 'không được hiện "Đã gửi" trước khi có ack');
});

test('đội bóng: banner có nút Báo cáo tháng cho admin, trang báo cáo gộp người nhiều đội lên một dòng', async () => {
  const admin = { ...commonLocals('/teams'), featureSet: new Set(['TOURNAMENTS', 'TEAMS']) };
  const index = await renderView('teams/index.ejs', { ...admin, teams: [], groups: [] });
  assert.match(index, /href="\/teams\/report"/, 'admin thấy nút Báo cáo tháng ở banner');
  const client = { ...admin, currentUser: { id: '77', role: 'CLIENT', displayName: 'Vợ', email: 'vo@test' }, isRoot: false };
  assert.doesNotMatch(await renderView('teams/index.ejs', { ...client, teams: [], groups: [] }), /href="\/teams\/report"/, 'thành viên không thấy nút');

  const report = await renderView('teams/report.ejs', {
    ...commonLocals('/teams/report'),
    featureSet: new Set(['TOURNAMENTS', 'TEAMS']),
    month: '2026-09',
    totals: { teamCount: 2, peopleCount: 2, multiTeamCount: 1, totalDue: 550000, totalPaid: 430000, totalMissing: 250000, guestPaid: 0, totalSpent: 400000, balance: 280000 },
    people: [
      { key: 'player:5', name: 'An', email: 'an@test', multi: true, teamCount: 2, totalExpected: 350000, totalPaid: 300000, totalMissing: 50000, teams: [
        { teamId: '2', teamName: 'Sáng chủ nhật', memberType: 'FIXED', typeLabel: 'Cố định', expectedAmount: 150000, paidAmount: 100000, paymentStatus: 'UNPAID', sessions: 0 },
        { teamId: '1', teamName: 'Tối thứ 3', memberType: 'FIXED', typeLabel: 'Cố định', expectedAmount: 200000, paidAmount: 200000, paymentStatus: 'PAID', sessions: 0 },
      ] },
      { key: 'player:6', name: 'Bình', email: '', multi: false, teamCount: 1, totalExpected: 200000, totalPaid: 0, totalMissing: 200000, teams: [
        { teamId: '1', teamName: 'Tối thứ 3', memberType: 'FIXED', typeLabel: 'Cố định', expectedAmount: 200000, paidAmount: 0, paymentStatus: 'UNPAID', sessions: 0 },
      ] },
    ],
    teams: [
      { teamId: '1', name: 'Tối thứ 3', fundPreview: false, memberCount: 2, fixedCount: 2, monthlyFee: 200000, totalDue: 400000, totalPaid: 200000, totalMissing: 200000, guestPaid: 0, totalSpent: 300000, balance: 100000 },
      { teamId: '2', name: 'Sáng chủ nhật', fundPreview: true, memberCount: 1, fixedCount: 1, monthlyFee: 150000, totalDue: 150000, totalPaid: 100000, totalMissing: 50000, guestPaid: 0, totalSpent: 100000, balance: 180000 },
    ],
  });
  // Bảng ma trận (chủ app 28/9/2026): tên · mỗi đội một cột đánh x · tổng tiền cần đóng.
  assert.match(report, /Báo cáo tháng 2026-09/);
  assert.match(report, /<th class="text-center"><a[^>]*>Tối thứ 3<\/a><\/th>\s*<th class="text-center"><a[^>]*>Sáng chủ nhật<\/a><\/th>\s*<th class="text-right">Tổng tiền cần đóng<\/th>/, 'mỗi đội một cột, cột cuối là tổng');
  // Ô có người ghi MỨC PHÍ của đội đó (chủ app 28/9/2026, thay dấu x) — cộng ngang ra cột cuối.
  assert.match(report, /<strong>An<\/strong><\/td>\s*<td class="text-center nowrap"[^>]*>200000đ <span[\s\S]*?<\/td>\s*<td class="text-center nowrap"[^>]*>150000đ <span[\s\S]*?<\/td>\s*<td class="text-right paid-cell nowrap"[^>]*><strong>350000<\/strong>/, 'An ở cả hai đội: 200k + 150k = 350k');
  assert.match(report, /<strong>Bình<\/strong><\/td>\s*<td class="text-center nowrap"[^>]*>200000đ <span[\s\S]*?<\/td>\s*<td class="text-center" data-amount=""><\/td>\s*<td class="text-right paid-cell nowrap"[^>]*><strong>200000<\/strong>/, 'Bình chỉ ở đội 1: một ô có tiền, ô kia trống');
  assert.match(report, /<strong>Bình<\/strong>[\s\S]*?data-amount="200000đ" data-paid="0"><strong>200000<\/strong><span class="muted">đ<\/span> <span class="badge bg-danger"/, 'Bình chưa đóng → tổng đỏ');
  assert.match(report, /<tfoot>[\s\S]*data-amount="400000đ"><strong>400000<\/strong>[\s\S]*data-amount="150000đ"><strong>150000<\/strong>[\s\S]*<strong>550000<\/strong>/, 'chân bảng: tổng TIỀN từng đội rồi tổng chung (chủ app 29/9/2026: không phải số người)');
  assert.doesNotMatch(report, /<tfoot>[\s\S]*data-amount="2">/, 'chân bảng không còn đếm số người');
  // Huy hiệu đã đóng / chưa đóng (chủ app 29/9/2026): từng ô theo dòng phí của đội, cột tổng đỏ khi còn đội chưa đóng.
  assert.match(report, /data-amount="200000đ" data-paid="1">200000đ <span class="badge bg-success"/, 'An đã đóng ở Tối thứ 3 → tích xanh');
  assert.match(report, /data-amount="150000đ" data-paid="0">150000đ <span class="badge bg-danger"/, 'An chưa đóng ở Sáng chủ nhật → tích đỏ');
  assert.match(report, /data-amount="350000đ" data-paid="0"><strong>350000<\/strong><span class="muted">đ<\/span> <span class="badge bg-danger"/, 'tổng của An đỏ vì còn một đội chưa đóng');
  assert.match(report, /id="teamReportSave"/, 'có nút Lưu ảnh');
  assert.match(report, /<script src="\/js\/team-report\.js"><\/script>/, 'nạp script vẽ ảnh, không inline (CSP)');
  assert.doesNotMatch(report, /teams\/report\?month=/, 'không còn nút lùi / tiến tháng — chọn ở ô tháng (chủ app 29/9/2026)');
  assert.doesNotMatch(report, /Theo đội|xem trước|Còn thiếu/, 'không còn bảng theo đội hay thẻ số — chỉ một bảng');
  assert.doesNotMatch(report, /<tr[^>]*>\s*<form/, 'form không được nằm trong <tr>');

  const withRefundHtml = await renderView('teams/report.ejs', {
    ...commonLocals('/teams/report'),
    featureSet: new Set(['TOURNAMENTS', 'TEAMS']),
    month: '2026-12',
    totals: { teamCount: 1, peopleCount: 1, multiTeamCount: 0, totalDue: 300000, totalPaid: 0, totalMissing: 300000, guestPaid: 0, totalSpent: 0, balance: 0, refundCount: 2, refundTotal: 150000, refundSettledTotal: 50000, refundPendingTotal: 100000, refundPendingCount: 1, debtRemainingTotal: 0 },
    people: [
      { key: 'player:5', name: 'An', email: 'an@test', multi: false, teamCount: 1, totalExpected: 300000, totalPaid: 0, totalMissing: 300000, refundDueTotal: 100000, refundPendingTotal: 100000, debtRemainingTotal: 0, teams: [
        { teamId: '2', teamName: 'Tối T6', expectedAmount: 300000, paidAmount: 0, paymentStatus: 'UNPAID' },
      ] },
    ],
    teams: [
      { teamId: '2', name: 'Tối T6', fundPreview: false, memberCount: 1, fixedCount: 1, monthlyFee: 300000, totalDue: 300000, totalPaid: 0, totalMissing: 300000, guestPaid: 0, totalSpent: 0, balance: 0, refundCount: 0, refundTotal: 0, refundSettledTotal: 0, refundPendingTotal: 0 },
    ],
    refunds: [
      { teamId: '1', teamName: 'Chiều CN', memberId: '10', playerId: '5', name: 'An', email: 'an@test', previousMonth: '2026-11', surplusShare: 100000, unusedCarry: 0, personalDelta: 0, debtCovered: 0, refundDue: 100000, debtRemaining: 0, settled: false, settledAmount: 0, mismatch: false, activeExpectedTotal: 300000 },
      { teamId: '1', teamName: 'Chiều CN', memberId: '11', playerId: '9', name: 'Cường', email: 'c@test', previousMonth: '2026-11', surplusShare: 50000, unusedCarry: 0, personalDelta: 0, debtCovered: 0, refundDue: 50000, debtRemaining: 0, settled: true, settledAmount: 50000, mismatch: false, activeExpectedTotal: 0 },
    ],
  });
  assert.match(withRefundHtml, /id="teamReportRefundTable"/);
  assert.match(withRefundHtml, /Người rời đội · Hoàn tiền thừa/);
  assert.match(withRefundHtml, /Rời đội khác: hoàn 100000đ/);
  assert.match(withRefundHtml, /action="\/teams\/1\/surplus-refunds"/);
  assert.match(withRefundHtml, /name="returnTo" value="report"/);
  assert.doesNotMatch(withRefundHtml, /<tr[^>]*>\s*<form/);
});

test('score rules clamp and finish status are reusable outside scoreboard UI', () => {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/js/score-rules.js'), 'utf8'), context);
  const rules = context.window.VodichScoreRules;

  const clamped = rules.clampScores(50, 14, { touchScore: 11, maxScore: 15 });
  assert.equal(clamped[0], 15);
  assert.equal(clamped[1], 14);
  assert.equal(rules.statusFor(15, 14, { touchScore: 11, maxScore: 15 }), 'FINISHED');
  assert.equal(rules.statusFor(11, 10, { touchScore: 11, maxScore: 15 }), 'PLAYING');
});

test('floating menu opens and stays in a static position', async () => {
  const { button, menu } = loadMenuScriptWithDomMock();

  dispatchClick(button);
  assert.equal(menu.classList.contains('open'), true);

  dispatchClick(button);
  assert.equal(menu.classList.contains('open'), false);

  dispatchPointer(button, 'pointerdown', { pointerId: 1, clientX: 320, clientY: 320 });
  dispatchPointer(button, 'pointermove', { pointerId: 1, clientX: 360, clientY: 340 });
  dispatchPointer(button, 'pointerup', { pointerId: 1, clientX: 360, clientY: 340 });
  assert.equal(menu.classList.contains('open'), false);
  assert.equal(menu.style.left || '', '');
  assert.equal(menu.style.top || '', '');
});

function loadMenuScriptWithDomMock() {
  const menu = new FakeElement('nav');
  menu.rect = { left: 300, top: 300, width: 58, height: 58 };
  const button = new FakeElement('button');
  button.parent = menu;
  const document = {
    querySelectorAll: (selector) => (selector === '[data-menu-toggle]' ? [button] : []),
    addEventListener: () => undefined,
  };
  const storage = new Map();
  const window = {
    innerWidth: 800,
    innerHeight: 600,
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
    addEventListener: () => undefined,
    setTimeout,
    clearTimeout,
  };

  vm.runInNewContext(fs.readFileSync(path.join(root, 'public/js/menu.js'), 'utf8'), {
    document,
    window,
    console,
    setTimeout,
    clearTimeout,
  });

  return { button, menu };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dispatchPointer(element, type, options) {
  element.dispatch(type, {
    pointerType: 'touch',
    button: 0,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    ...options,
  });
}

function dispatchClick(element) {
  element.dispatch('click', {
    stopPropagation() {
      this.propagationStopped = true;
    },
  });
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this.classList = new FakeClassList();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, event) {
    for (const listener of this.listeners.get(type) || []) {
      listener({ target: this, ...event });
    }
  }

  closest(selector) {
    return selector === '.bottom-menu' ? this.parent : null;
  }

  contains(target) {
    return target === this || target === this.parent;
  }

  getBoundingClientRect() {
    return {
      left: Number.parseFloat(this.style.left) || this.rect.left,
      top: Number.parseFloat(this.style.top) || this.rect.top,
      width: this.rect.width,
      height: this.rect.height,
    };
  }

  setPointerCapture() {}
  releasePointerCapture() {}
}

class FakeClassList {
  constructor() {
    this.values = new Set();
  }

  add(value) {
    this.values.add(value);
  }

  remove(value) {
    this.values.delete(value);
  }

  toggle(value) {
    if (this.values.has(value)) {
      this.values.delete(value);
      return false;
    }
    this.values.add(value);
    return true;
  }

  contains(value) {
    return this.values.has(value);
  }
}

/**
 * Vòng quay đứng riêng ở /vong-quay — công cụ vui cạnh "Đọc điểm", KHÔNG thuộc module nào.
 * Nó không được đòi tournament/team hay featureSet nào cả, chỉ cần locals chung.
 */
test('trang vòng quay đứng riêng dựng được và không dính module nào', async () => {
  const html = await renderView('wheel.ejs', commonLocals('/vong-quay'));

  assert.match(html, /data-wheel-rotor/, 'thiếu chỗ cắm bánh xe');
  assert.match(html, /wheel-pointer/, 'thiếu kim chỉ');
  assert.match(html, /data-wheel-input/, 'thiếu ô nhập danh sách tên');
  assert.match(html, /data-wheel-spin/, 'thiếu nút quay');
  assert.ok(html.indexOf('/js/wheel.js') < html.indexOf('/js/wheel-of-names.js'), 'sai thứ tự nạp script');
  assert.doesNotMatch(html, /\/tournaments|\/teams|\/permissions/, 'trang vòng quay không được kéo module khác vào');
});

/** Vòng quay chỉ nằm trong menu ☰ giống "Đọc điểm", KHÔNG chiếm một ô ngoài trang chủ. */
test('vòng quay chỉ có lối vào từ menu ba gạch, không có ô ngoài trang chủ', async () => {
  const home = await renderView('home.ejs', commonLocals('/'));
  assert.doesNotMatch(home, /module-card[^"]*ht-wheel/, 'không được bày ô Vòng quay ở lưới module');
  // Vẫn phải với tới được: link nằm trong menu dưới mà trang chủ có include.
  assert.match(home, /href="\/vong-quay"/, 'menu trang chủ phải có mục Vòng quay');

  const menu = await renderView('partials/bottom-menu.ejs', commonLocals('/vong-quay'));
  assert.match(menu, /class="active" href="\/vong-quay"/, 'đang ở trang vòng quay thì menu phải sáng mục đó');
  assert.match(menu, /href="\/"/, 'menu trang con luôn phải có lối về trang chủ');
});

