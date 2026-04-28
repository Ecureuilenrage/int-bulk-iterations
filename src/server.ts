import path from 'node:path';

import express from 'express';
import { ZodError } from 'zod';

import { loadConfig } from './config.js';
import { createOpenAIClient } from './lib/openai.js';
import { loadPromptLibrary } from './lib/prompts.js';
import { createApiRouter } from './routes/api.js';
import { CampaignRunner } from './services/campaign-runner.js';
import { CampaignStore } from './services/campaign-store.js';
import { ImageGenerator } from './services/image-generator.js';
import { PromptPlanner } from './services/prompt-planner.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new CampaignStore(config.campaignsRoot);
  const promptLibrary = await loadPromptLibrary(config.promptsRoot);

  let openaiClient = null;
  try {
    openaiClient = createOpenAIClient(config);
  } catch (error) {
    console.warn(error instanceof Error ? error.message : 'OpenAI client indisponible.');
  }

  const planner = new PromptPlanner(openaiClient, promptLibrary);
  const imageGenerator = openaiClient ? new ImageGenerator(openaiClient, config) : null;
  const runner = new CampaignRunner(config, store, planner, imageGenerator);

  const interruptedCount = await store.initialize();
  if (interruptedCount > 0) {
    console.warn(`${interruptedCount} campagne(s) ont ete marquees comme interrompues au demarrage.`);
  }

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', createApiRouter(runner));
  app.use('/storage/campaigns', express.static(config.campaignsRoot));
  app.use(express.static(config.publicRoot));

  app.use((_request, response) => {
    response.sendFile(path.join(config.publicRoot, 'index.html'));
  });

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof ZodError) {
      response.status(400).json({
        error: 'Invalid request payload',
        details: error.issues,
      });
      return;
    }

    const message = error instanceof Error ? error.message : 'Internal server error';
    response.status(400).json({ error: message });
  });

  app.listen(config.port, () => {
    console.log(`Image iteration app available on http://localhost:${config.port}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
