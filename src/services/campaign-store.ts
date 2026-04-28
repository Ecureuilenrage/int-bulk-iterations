import fs from 'node:fs/promises';
import path from 'node:path';

import { ensureDir, exists, readJsonFile, writeJsonAtomic } from '../lib/fs.js';
import { createId, toIsoNow } from '../lib/utils.js';
import type { CampaignLogEntry, CampaignRecord, CampaignSummary } from '../types.js';

const CAMPAIGN_FILE_NAME = 'campaign.json';

export class CampaignStore {
  private readonly saveLocks = new Map<string, Promise<void>>();

  constructor(private readonly campaignsRoot: string) {}

  async initialize(): Promise<number> {
    await ensureDir(this.campaignsRoot);
    return this.markInterruptedCampaigns();
  }

  createCampaignPaths(campaignId: string): { root: string; images: string; file: string } {
    const root = path.join(this.campaignsRoot, campaignId);
    return {
      root,
      images: path.join(root, 'images'),
      file: path.join(root, CAMPAIGN_FILE_NAME),
    };
  }

  async createCampaign(record: CampaignRecord): Promise<void> {
    const paths = this.createCampaignPaths(record.id);
    await ensureDir(paths.images);
    await this.saveCampaign(record);
  }

  async saveCampaign(record: CampaignRecord): Promise<void> {
    const paths = this.createCampaignPaths(record.id);
    const previousLock = this.saveLocks.get(record.id) ?? Promise.resolve();

    const nextLock = previousLock
      .catch(() => undefined)
      .then(() => writeJsonAtomic(paths.file, record));

    this.saveLocks.set(record.id, nextLock);
    await nextLock;
  }

  async loadCampaign(campaignId: string): Promise<CampaignRecord> {
    const filePath = this.createCampaignPaths(campaignId).file;

    if (!(await exists(filePath))) {
      throw new Error(`Campagne introuvable: ${campaignId}`);
    }

    return readJsonFile<CampaignRecord>(filePath);
  }

  async listCampaigns(): Promise<CampaignSummary[]> {
    await ensureDir(this.campaignsRoot);
    const entries = await fs.readdir(this.campaignsRoot, { withFileTypes: true });
    const campaignDirs = entries.filter((entry) => entry.isDirectory());

    const campaigns = await Promise.all(
      campaignDirs.map(async (entry) => {
        try {
          const record = await this.loadCampaign(entry.name);
          return this.toSummary(record);
        } catch {
          return null;
        }
      }),
    );

    return campaigns
      .filter((campaign): campaign is CampaignSummary => campaign !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async appendLog(
    campaignId: string,
    level: CampaignLogEntry['level'],
    message: string,
  ): Promise<CampaignRecord> {
    const record = await this.loadCampaign(campaignId);
    record.logs.push(this.createLog(level, message));
    record.updatedAt = toIsoNow();
    await this.saveCampaign(record);
    return record;
  }

  private async markInterruptedCampaigns(): Promise<number> {
    const campaigns = await this.listCampaigns();
    let updatedCount = 0;

    for (const campaign of campaigns) {
      if (!['queued', 'planning', 'running'].includes(campaign.status)) {
        continue;
      }

      const record = await this.loadCampaign(campaign.id);
      record.status = 'interrupted';
      record.updatedAt = toIsoNow();
      record.logs.push(
        this.createLog('warn', 'Le serveur a redemarre pendant l execution. La campagne peut etre reprise.'),
      );
      await this.saveCampaign(record);
      updatedCount += 1;
    }

    return updatedCount;
  }

  private createLog(level: CampaignLogEntry['level'], message: string): CampaignLogEntry {
    return {
      id: createId('log'),
      timestamp: toIsoNow(),
      level,
      message,
    };
  }

  private toSummary(record: CampaignRecord): CampaignSummary {
    return {
      id: record.id,
      name: record.name,
      status: record.status,
      totalRequested: record.totalRequested,
      completedCount: record.completedCount,
      failedCount: record.failedCount,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      basePrompt: record.basePrompt,
    };
  }
}
