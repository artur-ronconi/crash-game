-- DropTable
DROP TABLE IF EXISTS "remote_wallet_links";

-- CreateTable
CREATE TABLE "external_wallets" (
    "user_id" VARCHAR(64) NOT NULL,
    "wallet_id" VARCHAR(64) NOT NULL,
    "player_id" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_wallets_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "external_pending_bets" (
    "bet_id" VARCHAR(16) NOT NULL,
    "round_id" VARCHAR(16) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_pending_bets_pkey" PRIMARY KEY ("bet_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "external_wallets_wallet_id_key" ON "external_wallets"("wallet_id");

-- CreateIndex
CREATE INDEX "external_pending_bets_round_id_idx" ON "external_pending_bets"("round_id");
