-- Chia tiền thừa tháng trước theo từng người (12/2026):
-- - Người đánh tiếp được cấn trừ tiền thừa sang tháng sau (team_member_payment.carry_amount)
-- - Người không đánh nữa ghi nhận hoàn tiền (team_surplus_settlement)
-- Các tháng ĐÃ LƯU trước đây giữ nguyên carry_mode = 'SHARED' để không xê dịch số liệu lịch sử;
-- các tháng mới tạo từ nay trở đi mặc định 'PER_MEMBER'.

ALTER TABLE "team_month_fund"
  ADD COLUMN IF NOT EXISTS "carry_mode" VARCHAR(20) NOT NULL DEFAULT 'SHARED';

ALTER TABLE "team_month_fund"
  ALTER COLUMN "carry_mode" SET DEFAULT 'PER_MEMBER';

ALTER TABLE "team_member_payment"
  ADD COLUMN IF NOT EXISTS "carry_amount" DECIMAL(14, 2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "team_surplus_settlement" (
  "id" BIGSERIAL NOT NULL,
  "team_id" BIGINT NOT NULL,
  "member_id" BIGINT NOT NULL,
  "fund_month" DATE NOT NULL,
  "refunded_amount" DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "refunded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notes" TEXT,

  CONSTRAINT "team_surplus_settlement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "team_surplus_settlement_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "team_club"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "team_surplus_settlement_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "team_member"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "team_surplus_settlement_member_id_fund_month_key"
  ON "team_surplus_settlement"("member_id", "fund_month");

CREATE INDEX IF NOT EXISTS "team_surplus_settlement_team_id_fund_month_idx"
  ON "team_surplus_settlement"("team_id", "fund_month");
