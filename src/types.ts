export type CampaignStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed'
  | 'interrupted';

export type GenerationStatus = 'pending' | 'running' | 'succeeded' | 'failed';

export type LogLevel = 'info' | 'warn' | 'error';

export type VariationStrength = 'conservative' | 'balanced' | 'wild';

export type BlueprintSource = 'base' | 'variation' | 'refinement' | 'fallback';

export type ImageSize =
  | 'auto'
  | '1024x1024'
  | '1536x1024'
  | '1024x1536'
  | '256x256'
  | '512x512'
  | '1792x1024'
  | '1024x1792';

export type ImageQuality = 'standard' | 'hd' | 'low' | 'medium' | 'high' | 'auto';

export type ImageBackground = 'transparent' | 'opaque' | 'auto';

export type ImageOutputFormat = 'png' | 'jpeg' | 'webp';

export type ImageModeration = 'low' | 'auto';

export interface ImageGenerationOptions {
  model: string;
  size: ImageSize;
  quality: ImageQuality;
  background: ImageBackground;
  outputFormat: ImageOutputFormat;
  moderation: ImageModeration;
  outputCompression?: number;
  concurrency: number;
  maxRetries: number;
  user?: string;
}

export interface PromptPlanningOptions {
  model: string;
  fallbackModels: string[];
  temperature: number;
  batchSize: number;
  replicasPerPrompt: number;
  includeBasePrompt: boolean;
  variationStrength: VariationStrength;
}

export interface CampaignRequestInput {
  name?: string;
  basePrompt: string;
  count: number;
  note?: string;
  image?: Partial<ImageGenerationOptions>;
  prompt?: Partial<PromptPlanningOptions>;
}

export interface RefinementRequestInput {
  name?: string;
  note?: string;
  count?: number;
  imageIds: string[];
  image?: Partial<ImageGenerationOptions>;
  prompt?: Partial<PromptPlanningOptions>;
}

export interface PromptBlueprint {
  id: string;
  source: BlueprintSource;
  prompt: string;
  focus: string;
  tags: string[];
  rationale: string;
  strength: VariationStrength;
  replicas: number;
  sourcePromptIds: string[];
}

export interface GenerationRecord {
  id: string;
  blueprintId: string;
  prompt: string;
  index: number;
  fileName: string | null;
  relativeFilePath: string | null;
  status: GenerationStatus;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  errorMessage: string | null;
  revisedPrompt: string | null;
  requestMeta: {
    model: string;
    size: ImageSize;
    quality: ImageQuality;
    background: ImageBackground;
    outputFormat: ImageOutputFormat;
    moderation: ImageModeration;
  };
}

export interface CampaignLogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  message: string;
}

export interface CampaignRecord {
  id: string;
  name: string;
  status: CampaignStatus;
  basePrompt: string;
  note: string;
  totalRequested: number;
  plannedPromptCount: number;
  completedCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
  parentCampaignId: string | null;
  sourceImageIds: string[];
  imageOptions: ImageGenerationOptions;
  promptOptions: PromptPlanningOptions;
  blueprints: PromptBlueprint[];
  generations: GenerationRecord[];
  logs: CampaignLogEntry[];
}

export interface CampaignSummary {
  id: string;
  name: string;
  status: CampaignStatus;
  totalRequested: number;
  completedCount: number;
  failedCount: number;
  createdAt: string;
  updatedAt: string;
  basePrompt: string;
}

export interface PromptPlanResult {
  blueprints: PromptBlueprint[];
  logs: string[];
}

export interface PromptPlanBatch {
  variations: Array<{
    prompt: string;
    focus: string;
    rationale: string;
    tags: string[];
    strength: VariationStrength;
  }>;
}

export interface AppConfig {
  port: number;
  campaignsRoot: string;
  publicRoot: string;
  promptsRoot: string;
  openAIApiKey?: string;
  openAIOrganization?: string;
  openAIProject?: string;
  defaultImageModel: string;
  defaultPromptModel: string;
  promptModelFallbacks: string[];
  defaultPromptTemperature: number;
  defaultCount: number;
  defaultVariationBatchSize: number;
  defaultReplicasPerPrompt: number;
  defaultVariationStrength: VariationStrength;
  defaultImageSize: ImageSize;
  defaultImageQuality: ImageQuality;
  defaultImageBackground: ImageBackground;
  defaultImageOutputFormat: ImageOutputFormat;
  defaultImageModeration: ImageModeration;
  defaultImageConcurrency: number;
  defaultImageOutputCompression?: number;
  maxRetries: number;
  retryBaseDelayMs: number;
}
