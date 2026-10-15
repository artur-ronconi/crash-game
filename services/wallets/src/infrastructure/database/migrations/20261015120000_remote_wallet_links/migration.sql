-- CreateTable
CREATE TABLE "remote_wallet_links" (
    "wallet_id" VARCHAR(16) NOT NULL,
    "remote_wallet_id" VARCHAR(64) NOT NULL,
    "remote_player_id" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "remote_wallet_links_pkey" PRIMARY KEY ("wallet_id")
);
