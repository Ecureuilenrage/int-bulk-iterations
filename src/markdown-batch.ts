import fs from 'node:fs/promises';
import path from 'node:path';

import { loadConfig } from './config.js';
import { createOpenAIClient } from './lib/openai.js';
import { loadPromptLibrary } from './lib/prompts.js';
import { sleep } from './lib/utils.js';
import { CampaignRunner } from './services/campaign-runner.js';
import { CampaignStore } from './services/campaign-store.js';
import { ImageGenerator } from './services/image-generator.js';
import { PromptPlanner } from './services/prompt-planner.js';
import type { CampaignRequestInput, CampaignStatus, ImageQuality, ImageSize, VariationStrength } from './types.js';

interface ParsedArgs {
  source: string;
  fromName?: string;
  count: number;
  replicasPerPrompt: number;
  batchSize: number;
  variationStrength: VariationStrength;
  size: ImageSize;
  quality: ImageQuality;
  includeBasePrompt: boolean;
  waitBetweenMs: number;
  dryRun: boolean;
}

interface PromptEntry {
  name: string;
  prompt: string;
  lineNumber: number;
}

interface CampaignSummary {
  name: string;
  id: string;
  status: CampaignStatus;
  completedCount: number;
  failedCount: number;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const entries = filterEntries(await loadPromptEntries(args.source), args.fromName);

  if (entries.length === 0) {
    throw new Error(`Aucun prompt exploitable trouve dans ${args.source}.`);
  }

  if (args.dryRun) {
    for (const entry of entries) {
      const payload = buildCampaignInput(entry, args);
      console.log(JSON.stringify(payload, null, 2));
    }

    console.log(`${entries.length} campagne(s) preparee(s) en mode dry-run.`);
    return;
  }

  const config = loadConfig();
  const store = new CampaignStore(config.campaignsRoot);
  await store.initialize();

  const promptLibrary = await loadPromptLibrary(config.promptsRoot);
  const openaiClient = createOpenAIClient(config);
  const planner = new PromptPlanner(openaiClient, promptLibrary);
  const imageGenerator = new ImageGenerator(openaiClient, config);
  const runner = new CampaignRunner(config, store, planner, imageGenerator);
  const summaries: CampaignSummary[] = [];

  console.log(`${entries.length} campagne(s) a lancer depuis ${path.resolve(args.source)}.`);

  for (const [index, entry] of entries.entries()) {
    const payload = buildCampaignInput(entry, args);
    console.log(`[${index + 1}/${entries.length}] Creation de la campagne "${entry.name}"...`);
    const created = await runner.createCampaign(payload);
    const completed = await waitForCompletion(runner, created.id);

    summaries.push({
      name: completed.name,
      id: completed.id,
      status: completed.status,
      completedCount: completed.completedCount,
      failedCount: completed.failedCount,
    });

    console.log(
      `[${index + 1}/${entries.length}] ${completed.name}: ${completed.status} (${completed.completedCount}/${completed.totalRequested}, ${completed.failedCount} echec(s))`,
    );

    if (index < entries.length - 1 && args.waitBetweenMs > 0) {
      await sleep(args.waitBetweenMs);
    }
  }

  console.log('');
  console.log('Resume final:');

  for (const summary of summaries) {
    console.log(
      `- ${summary.name} | ${summary.status} | ${summary.completedCount} succes | ${summary.failedCount} echec(s) | ${summary.id}`,
    );
  }

  const failed = summaries.filter((summary) => summary.status !== 'completed');
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

function parseArgs(values: string[]): ParsedArgs {
  const defaults: ParsedArgs = {
    source: path.resolve(process.cwd(), '..', 'prompts', 'pour-int-bulk.md'),
    count: 24,
    replicasPerPrompt: 3,
    batchSize: 12,
    variationStrength: 'wild',
    size: '1024x1536',
    quality: 'high',
    includeBasePrompt: true,
    waitBetweenMs: 1_000,
    dryRun: false,
  };

  const args = new Map<string, string>();

  for (let index = 0; index < values.length; index += 1) {
    const token = values[index];
    if (!token?.startsWith('--')) {
      continue;
    }

    const key = token.slice(2);
    const nextValue = values[index + 1];
    args.set(key, nextValue && !nextValue.startsWith('--') ? nextValue : 'true');
  }

  return {
    source: args.get('source') ? path.resolve(args.get('source')!) : defaults.source,
    ...(args.get('from-name') ? { fromName: args.get('from-name')! } : {}),
    count: readPositiveInteger(args.get('count'), defaults.count, 'count'),
    replicasPerPrompt: readPositiveInteger(args.get('replicas'), defaults.replicasPerPrompt, 'replicas'),
    batchSize: readPositiveInteger(args.get('batch-size'), defaults.batchSize, 'batch-size'),
    variationStrength: readVariationStrength(args.get('variation-strength'), defaults.variationStrength),
    size: readImageSize(args.get('size'), defaults.size),
    quality: readImageQuality(args.get('quality'), defaults.quality),
    includeBasePrompt: readBoolean(args.get('include-base'), defaults.includeBasePrompt),
    waitBetweenMs: readPositiveInteger(args.get('wait-between-ms'), defaults.waitBetweenMs, 'wait-between-ms'),
    dryRun: readBoolean(args.get('dry-run'), defaults.dryRun),
  };
}

async function loadPromptEntries(sourcePath: string): Promise<PromptEntry[]> {
  const raw = await fs.readFile(sourcePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const entries: PromptEntry[] = [];

  for (const [index, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const match = rawLine.match(/^(?<name>[^\t]+)\t+(?<prompt>.+)$/) ?? rawLine.match(/^(?<name>.+?)\s{2,}(?<prompt>.+)$/);
    if (!match?.groups?.name || !match.groups.prompt) {
      throw new Error(
        `Impossible de parser la ligne ${index + 1} du fichier source. Attendu: "Nom<TAB>Prompt".`,
      );
    }

    entries.push({
      name: match.groups.name.trim(),
      prompt: match.groups.prompt,
      lineNumber: index + 1,
    });
  }

  return entries;
}

function filterEntries(entries: PromptEntry[], fromName: string | undefined): PromptEntry[] {
  if (!fromName) {
    return entries;
  }

  const normalizedTarget = normalizeName(fromName);
  const startIndex = entries.findIndex((entry) => normalizeName(entry.name) === normalizedTarget);

  if (startIndex === -1) {
    throw new Error(`Campagne de depart introuvable: ${fromName}`);
  }

  return entries.slice(startIndex);
}

function buildCampaignInput(entry: PromptEntry, args: ParsedArgs): CampaignRequestInput {
  return {
    name: entry.name,
    basePrompt: entry.prompt,
    count: args.count,
    note: `${entry.name}\n${entry.prompt}`,
    image: {
      size: args.size,
      quality: args.quality,
    },
    prompt: {
      replicasPerPrompt: args.replicasPerPrompt,
      batchSize: args.batchSize,
      variationStrength: args.variationStrength,
      includeBasePrompt: args.includeBasePrompt,
    },
  };
}

async function waitForCompletion(runner: CampaignRunner, campaignId: string): Promise<Awaited<ReturnType<CampaignRunner['getCampaign']>>> {
  while (true) {
    const current = await runner.getCampaign(campaignId);

    if (['completed', 'completed_with_errors', 'failed'].includes(current.status)) {
      return current;
    }

    await sleep(2_500);
  }
}

function readPositiveInteger(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Valeur invalide pour --${label}: ${value}`);
  }

  return parsed;
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  if (['true', '1', 'yes', 'on'].includes(value.toLowerCase())) {
    return true;
  }

  if (['false', '0', 'no', 'off'].includes(value.toLowerCase())) {
    return false;
  }

  throw new Error(`Valeur booleenne invalide: ${value}`);
}

function readVariationStrength(value: string | undefined, fallback: VariationStrength): VariationStrength {
  if (value === undefined) {
    return fallback;
  }

  if (value === 'conservative' || value === 'balanced' || value === 'wild') {
    return value;
  }

  throw new Error(`Valeur invalide pour --variation-strength: ${value}`);
}

function readImageSize(value: string | undefined, fallback: ImageSize): ImageSize {
  if (value === undefined) {
    return fallback;
  }

  if (
    value === 'auto' ||
    value === '1024x1024' ||
    value === '1536x1024' ||
    value === '1024x1536' ||
    value === '256x256' ||
    value === '512x512' ||
    value === '1792x1024' ||
    value === '1024x1792'
  ) {
    return value;
  }

  throw new Error(`Valeur invalide pour --size: ${value}`);
}

function readImageQuality(value: string | undefined, fallback: ImageQuality): ImageQuality {
  if (value === undefined) {
    return fallback;
  }

  if (
    value === 'standard' ||
    value === 'hd' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'auto'
  ) {
    return value;
  }

  throw new Error(`Valeur invalide pour --quality: ${value}`);
}

function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
