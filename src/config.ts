import path from 'node:path';
import { z } from 'zod';

import type {
  AppConfig,
  ImageBackground,
  ImageModeration,
  ImageOutputFormat,
  ImageQuality,
  ImageSize,
  VariationStrength,
} from './types.js';

const envSchema = z.object({
  OPENAI_API_KEY: z.string().trim().min(1).optional(),
  OPENAI_ORGANIZATION: z.string().trim().min(1).optional(),
  OPENAI_PROJECT: z.string().trim().min(1).optional(),
  PORT: z.coerce.number().int().positive().default(3333),
  DEFAULT_IMAGE_MODEL: z.string().trim().min(1).default('gpt-image-1'),
  DEFAULT_PROMPT_MODEL: z.string().trim().min(1).default('gpt-5-mini'),
  PROMPT_MODEL_FALLBACKS: z.string().default('gpt-4.1-mini'),
  DEFAULT_PROMPT_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.8),
  DEFAULT_COUNT: z.coerce.number().int().positive().default(24),
  DEFAULT_VARIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(40).default(12),
  DEFAULT_REPLICAS_PER_PROMPT: z.coerce.number().int().min(1).max(20).default(3),
  DEFAULT_VARIATION_STRENGTH: z
    .enum(['conservative', 'balanced', 'wild'] satisfies [VariationStrength, VariationStrength, VariationStrength])
    .default('balanced'),
  DEFAULT_IMAGE_SIZE: z
    .enum(
      ['auto', '1024x1024', '1536x1024', '1024x1536', '256x256', '512x512', '1792x1024', '1024x1792'] satisfies [
        ImageSize,
        ImageSize,
        ImageSize,
        ImageSize,
        ImageSize,
        ImageSize,
        ImageSize,
        ImageSize,
      ],
    )
    .default('1024x1024'),
  DEFAULT_IMAGE_QUALITY: z
    .enum(['standard', 'hd', 'low', 'medium', 'high', 'auto'] satisfies [
      ImageQuality,
      ImageQuality,
      ImageQuality,
      ImageQuality,
      ImageQuality,
      ImageQuality,
    ])
    .default('medium'),
  DEFAULT_IMAGE_BACKGROUND: z
    .enum(['transparent', 'opaque', 'auto'] satisfies [ImageBackground, ImageBackground, ImageBackground])
    .default('auto'),
  DEFAULT_IMAGE_OUTPUT_FORMAT: z
    .enum(['png', 'jpeg', 'webp'] satisfies [ImageOutputFormat, ImageOutputFormat, ImageOutputFormat])
    .default('png'),
  DEFAULT_IMAGE_MODERATION: z
    .enum(['low', 'auto'] satisfies [ImageModeration, ImageModeration])
    .default('auto'),
  DEFAULT_IMAGE_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
  DEFAULT_IMAGE_OUTPUT_COMPRESSION: z.coerce.number().int().min(0).max(100).optional(),
  MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(4),
  RETRY_BASE_DELAY_MS: z.coerce.number().int().min(100).max(60_000).default(1_500),
});

export function loadConfig(): AppConfig {
  const env = envSchema.parse(process.env);

  return {
    port: env.PORT,
    campaignsRoot: path.join(process.cwd(), 'storage', 'campaigns'),
    publicRoot: path.join(process.cwd(), 'public'),
    promptsRoot: path.join(process.cwd(), 'prompts'),
    defaultImageModel: env.DEFAULT_IMAGE_MODEL,
    defaultPromptModel: env.DEFAULT_PROMPT_MODEL,
    promptModelFallbacks: env.PROMPT_MODEL_FALLBACKS.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    defaultPromptTemperature: env.DEFAULT_PROMPT_TEMPERATURE,
    defaultCount: env.DEFAULT_COUNT,
    defaultVariationBatchSize: env.DEFAULT_VARIATION_BATCH_SIZE,
    defaultReplicasPerPrompt: env.DEFAULT_REPLICAS_PER_PROMPT,
    defaultVariationStrength: env.DEFAULT_VARIATION_STRENGTH,
    defaultImageSize: env.DEFAULT_IMAGE_SIZE,
    defaultImageQuality: env.DEFAULT_IMAGE_QUALITY,
    defaultImageBackground: env.DEFAULT_IMAGE_BACKGROUND,
    defaultImageOutputFormat: env.DEFAULT_IMAGE_OUTPUT_FORMAT,
    defaultImageModeration: env.DEFAULT_IMAGE_MODERATION,
    defaultImageConcurrency: env.DEFAULT_IMAGE_CONCURRENCY,
    maxRetries: env.MAX_RETRIES,
    retryBaseDelayMs: env.RETRY_BASE_DELAY_MS,
    ...(env.OPENAI_API_KEY ? { openAIApiKey: env.OPENAI_API_KEY } : {}),
    ...(env.OPENAI_ORGANIZATION ? { openAIOrganization: env.OPENAI_ORGANIZATION } : {}),
    ...(env.OPENAI_PROJECT ? { openAIProject: env.OPENAI_PROJECT } : {}),
    ...(env.DEFAULT_IMAGE_OUTPUT_COMPRESSION !== undefined
      ? { defaultImageOutputCompression: env.DEFAULT_IMAGE_OUTPUT_COMPRESSION }
      : {}),
  };
}
