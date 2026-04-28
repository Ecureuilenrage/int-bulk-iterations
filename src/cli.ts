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
import type { CampaignRequestInput } from './types.js';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const store = new CampaignStore(config.campaignsRoot);
  await store.initialize();

  const promptLibrary = await loadPromptLibrary(config.promptsRoot);
  const openaiClient = createOpenAIClient(config);
  const planner = new PromptPlanner(openaiClient, promptLibrary);
  const imageGenerator = new ImageGenerator(openaiClient, config);
  const runner = new CampaignRunner(config, store, planner, imageGenerator);

  const input = await resolveInput(args);
  const campaign = await runner.createCampaign(input);

  console.log(`Campagne ${campaign.id} creee.`);
  console.log(`Nom: ${campaign.name}`);
  console.log(`Images demandees: ${campaign.totalRequested}`);

  while (true) {
    const current = await runner.getCampaign(campaign.id);
    console.log(
      `[${current.status}] ${current.completedCount}/${current.totalRequested} succes, ${current.failedCount} echec(s)`,
    );

    if (['completed', 'completed_with_errors', 'failed'].includes(current.status)) {
      console.log(`Dossier: ${path.join(config.campaignsRoot, current.id)}`);
      break;
    }

    await sleep(2_500);
  }
}

function parseArgs(values: string[]): Record<string, string> {
  const args: Record<string, string> = {};

  for (let index = 0; index < values.length; index += 1) {
    const token = values[index];
    if (!token?.startsWith('--')) {
      continue;
    }

    const key = token.slice(2);
    const nextValue = values[index + 1];
    args[key] = nextValue && !nextValue.startsWith('--') ? nextValue : 'true';
  }

  return args;
}

async function resolveInput(args: Record<string, string>): Promise<CampaignRequestInput> {
  if (args.config) {
    const filePath = path.resolve(process.cwd(), args.config);
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as CampaignRequestInput;
  }

  if (!args.prompt) {
    throw new Error('Utilisez --config <fichier.json> ou --prompt "<texte>".');
  }

  return {
    basePrompt: args.prompt,
    count: args.count ? Number(args.count) : 24,
    ...(args.name ? { name: args.name } : {}),
    ...(args.note ? { note: args.note } : {}),
  };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
