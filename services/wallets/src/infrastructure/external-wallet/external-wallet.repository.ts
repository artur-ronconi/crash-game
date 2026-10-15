import { Injectable } from "@nestjs/common";

import { PrismaService } from "../database/prisma.service";

export interface ExternalWalletLink {
  userId: string;
  walletId: string;
  playerId: string;
  createdAt: Date;
}

export interface PendingBet {
  betId: string;
  roundId: string;
  userId: string;
}

/**
 * Everything this service keeps in external mode: which API wallet belongs to each user,
 * and which accepted bets still wait for an outcome. No balance, no ledger.
 */
@Injectable()
export class ExternalWalletRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUserId(userId: string): Promise<ExternalWalletLink | null> {
    return this.prisma.externalWallet.findUnique({ where: { userId } });
  }

  findByWalletId(walletId: string): Promise<ExternalWalletLink | null> {
    return this.prisma.externalWallet.findUnique({ where: { walletId } });
  }

  /** Returns the link that won when two requests create the same user's wallet at once. */
  async create(link: Omit<ExternalWalletLink, "createdAt">): Promise<ExternalWalletLink> {
    await this.prisma.externalWallet.createMany({ data: [link], skipDuplicates: true });
    return (await this.findByUserId(link.userId)) as ExternalWalletLink;
  }

  async addPendingBet(bet: PendingBet): Promise<void> {
    await this.prisma.externalPendingBet.createMany({ data: [bet], skipDuplicates: true });
  }

  async hasPendingBet(betId: string): Promise<boolean> {
    return (await this.prisma.externalPendingBet.count({ where: { betId } })) > 0;
  }

  pendingBetsForRound(roundId: string): Promise<PendingBet[]> {
    return this.prisma.externalPendingBet.findMany({
      where: { roundId },
      select: { betId: true, roundId: true, userId: true },
    });
  }

  async removePendingBet(betId: string): Promise<void> {
    await this.prisma.externalPendingBet.deleteMany({ where: { betId } });
  }
}
