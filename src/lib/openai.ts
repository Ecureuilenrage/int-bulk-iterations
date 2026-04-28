import OpenAI from 'openai';

import type { AppConfig } from '../types.js';

export function createOpenAIClient(config: AppConfig): OpenAI {
  if (!config.openAIApiKey) {
    throw new Error('OPENAI_API_KEY est absent. Le serveur peut demarrer, mais la generation est desactivee.');
  }

  return new OpenAI({
    apiKey: config.openAIApiKey,
    organization: config.openAIOrganization,
    project: config.openAIProject,
  });
}
