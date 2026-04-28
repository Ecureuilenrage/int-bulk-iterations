import pLimit from 'p-limit';
import { z } from 'zod';

import { createId, slugify, toIsoNow } from '../lib/utils.js';
import { CampaignStore } from './campaign-store.js';
import { ImageGenerator } from './image-generator.js';
import { PromptPlanner } from './prompt-planner.js';
import type {
  AppConfig,
  CampaignLogEntry,
  CampaignRecord,
  CampaignRequestInput,
  GenerationRecord,
  ImageGenerationOptions,
  PromptBlueprint,
  PromptPlanningOptions,
  RefinementRequestInput,
} from '../types.js';

const imageOptionsSchema = z.object({
  model: z.string().trim().min(1).optional(),
  size: z
    .enum(['auto', '1024x1024', '1536x1024', '1024x1536', '256x256', '512x512', '1792x1024', '1024x1792'])
    .optional(),
  quality: z.enum(['standard', 'hd', 'low', 'medium', 'high', 'auto']).optional(),
  background: z.enum(['transparent', 'opaque', 'auto']).optional(),
  outputFormat: z.enum(['png', 'jpeg', 'webp']).optional(),
  moderation: z.enum(['low', 'auto']).optional(),
  outputCompression: z.coerce.number().int().min(0).max(100).optional(),
  concurrency: z.coerce.number().int().min(1).max(20).optional(),
  maxRetries: z.coerce.number().int().min(0).max(10).optional(),
  user: z.string().trim().min(1).optional(),
});

const promptOptionsSchema = z.object({
  model: z.string().trim().min(1).optional(),
  fallbackModels: z.array(z.string().trim().min(1)).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  batchSize: z.coerce.number().int().min(1).max(40).optional(),
  replicasPerPrompt: z.coerce.number().int().min(1).max(20).optional(),
  includeBasePrompt: z.coerce.boolean().optional(),
  variationStrength: z.enum(['conservative', 'balanced', 'wild']).optional(),
});

const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  basePrompt: z.string().trim().min(8).max(32_000),
  count: z.coerce.number().int().min(1).max(5_000),
  note: z.string().trim().max(4_000).optional(),
  image: imageOptionsSchema.optional(),
  prompt: promptOptionsSchema.optional(),
});

const refinementSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  note: z.string().trim().max(4_000).optional(),
  count: z.coerce.number().int().min(1).max(5_000).optional(),
  imageIds: z.array(z.string().trim().min(1)).min(1),
  image: imageOptionsSchema.optional(),
  prompt: promptOptionsSchema.optional(),
});

export class CampaignRunner {
  private readonly activeRuns = new Map<string, Promise<void>>();

  constructor(
    private readonly config: AppConfig,
    private readonly store: CampaignStore,
    private readonly planner: PromptPlanner,
    private readonly imageGenerator: ImageGenerator | null,
  ) {}

  getDefaults(): {
    hasApiKey: boolean;
    image: ImageGenerationOptions;
    prompt: PromptPlanningOptions;
    count: number;
  } {
    return {
      hasApiKey: Boolean(this.config.openAIApiKey),
      count: this.config.defaultCount,
      image: this.buildImageOptions(),
      prompt: this.buildPromptOptions(),
    };
  }

  listCampaigns() {
    return this.store.listCampaigns();
  }

  getCampaign(campaignId: string) {
    return this.store.loadCampaign(campaignId);
  }

  async createCampaign(rawInput: CampaignRequestInput): Promise<CampaignRecord> {
    const input = createCampaignSchema.parse(rawInput);
    const imageOptions = this.buildImageOptions(this.compactImageOverrides(input.image));
    const promptOptions = this.buildPromptOptions(this.compactPromptOverrides(input.prompt));
    const createdAt = toIsoNow();
    const campaignId = createId('camp');
    const name = input.name?.trim() || this.suggestName(input.basePrompt);

    const record: CampaignRecord = {
      id: campaignId,
      name,
      status: 'queued',
      basePrompt: input.basePrompt.trim(),
      note: input.note?.trim() ?? '',
      totalRequested: input.count,
      plannedPromptCount: 0,
      completedCount: 0,
      failedCount: 0,
      createdAt,
      updatedAt: createdAt,
      parentCampaignId: null,
      sourceImageIds: [],
      imageOptions,
      promptOptions,
      blueprints: [],
      generations: [],
      logs: [this.createLog('info', 'Campagne creee et enfilee.')],
    };

    await this.store.createCampaign(record);
    this.startRun(record.id);
    return record;
  }

  async createRefinement(parentCampaignId: string, rawInput: RefinementRequestInput): Promise<CampaignRecord> {
    const parent = await this.store.loadCampaign(parentCampaignId);
    const input = refinementSchema.parse(rawInput);
    const selectedImages = parent.generations.filter((generation) => input.imageIds.includes(generation.id));

    if (selectedImages.length === 0) {
      throw new Error('Aucune image source valide n a ete selectionnee pour le raffinement.');
    }

    const createdAt = toIsoNow();
    const campaignId = createId('camp');
    const imageOptions = this.buildImageOptions(this.compactImageOverrides(input.image));
    const promptOptions = this.buildPromptOptions(this.compactPromptOverrides(input.prompt));
    const count = input.count ?? parent.totalRequested;

    const record: CampaignRecord = {
      id: campaignId,
      name: input.name?.trim() || `${parent.name} refine`,
      status: 'queued',
      basePrompt: parent.basePrompt,
      note: input.note?.trim() ?? '',
      totalRequested: count,
      plannedPromptCount: 0,
      completedCount: 0,
      failedCount: 0,
      createdAt,
      updatedAt: createdAt,
      parentCampaignId,
      sourceImageIds: selectedImages.map((image) => image.id),
      imageOptions,
      promptOptions,
      blueprints: [],
      generations: [],
      logs: [
        this.createLog(
          'info',
          `Campagne de raffinement creee a partir de ${selectedImages.length} image(s) favorite(s).`,
        ),
      ],
    };

    await this.store.createCampaign(record);
    this.startRun(record.id);
    return record;
  }

  async resumeCampaign(campaignId: string): Promise<CampaignRecord> {
    const record = await this.store.loadCampaign(campaignId);

    for (const generation of record.generations) {
      if (generation.status === 'running' || generation.status === 'failed') {
        generation.status = 'pending';
        generation.errorMessage = null;
        generation.updatedAt = toIsoNow();
      }
    }

    this.syncRecordStats(record);
    record.status = 'queued';
    record.updatedAt = toIsoNow();
    record.logs.push(this.createLog('info', 'Campagne remise en file d attente pour reprise.'));
    await this.store.saveCampaign(record);
    this.startRun(campaignId);
    return record;
  }

  async toggleFavorite(campaignId: string, imageId: string, favorite?: boolean): Promise<CampaignRecord> {
    const record = await this.store.loadCampaign(campaignId);
    const generation = record.generations.find((item) => item.id === imageId);

    if (!generation) {
      throw new Error(`Image introuvable: ${imageId}`);
    }

    generation.favorite = typeof favorite === 'boolean' ? favorite : !generation.favorite;
    generation.updatedAt = toIsoNow();
    record.updatedAt = toIsoNow();
    record.logs.push(
      this.createLog(
        'info',
        `${generation.favorite ? 'Ajout' : 'Retrait'} d une image favorite pour l iteration future.`,
      ),
    );

    await this.store.saveCampaign(record);
    return record;
  }

  private startRun(campaignId: string): void {
    if (this.activeRuns.has(campaignId)) {
      return;
    }

    const promise = this.runCampaign(campaignId).finally(() => {
      this.activeRuns.delete(campaignId);
    });

    this.activeRuns.set(campaignId, promise);
  }

  private async runCampaign(campaignId: string): Promise<void> {
    let record = await this.store.loadCampaign(campaignId);

    try {
      for (const generation of record.generations) {
        if (generation.status === 'running') {
          generation.status = 'pending';
          generation.updatedAt = toIsoNow();
        }
      }

      this.syncRecordStats(record);

      if (record.blueprints.length === 0) {
        record.status = 'planning';
        record.updatedAt = toIsoNow();
        record.logs.push(this.createLog('info', 'Generation des variations de prompts en cours.'));
        await this.store.saveCampaign(record);

        const sourcePrompts = await this.resolveSourcePrompts(record);
        const plan = await this.planner.plan({
          mode: record.parentCampaignId ? 'refinement' : 'initial',
          basePrompt: record.basePrompt,
          note: record.note,
          totalImages: record.totalRequested,
          promptOptions: record.promptOptions,
          sourcePrompts,
        });

        record = await this.store.loadCampaign(campaignId);
        record.blueprints = plan.blueprints
          .filter((blueprint) => blueprint.replicas > 0)
          .map((blueprint) => ({ ...blueprint, id: createId('blueprint') }));
        record.plannedPromptCount = record.blueprints.length;

        if (record.blueprints.length === 0) {
          throw new Error('Le planificateur n a produit aucun prompt exploitable.');
        }

        for (const logLine of plan.logs) {
          record.logs.push(this.createLog('info', logLine));
        }

        record.logs.push(
          this.createLog(
            'info',
            `${record.blueprints.length} prompt(s) distinct(s) prepares pour ${record.totalRequested} image(s).`,
          ),
        );
        record.updatedAt = toIsoNow();
        await this.store.saveCampaign(record);
      }

      if (record.generations.length === 0) {
        this.createGenerationRecords(record);
        record.logs.push(this.createLog('info', 'File de generation image preparee.'));
        record.updatedAt = toIsoNow();
        await this.store.saveCampaign(record);
      }

      if (!this.imageGenerator) {
        throw new Error('OPENAI_API_KEY est absent. Impossible d executer les appels image.');
      }

      const pendingGenerations = record.generations.filter((generation) => generation.status === 'pending');

      if (pendingGenerations.length === 0) {
        this.syncRecordStats(record);
        record.status = record.failedCount > 0 ? 'completed_with_errors' : 'completed';
        record.updatedAt = toIsoNow();
        await this.store.saveCampaign(record);
        return;
      }

      record.status = 'running';
      record.updatedAt = toIsoNow();
      record.logs.push(
        this.createLog('info', `${pendingGenerations.length} image(s) a generer avec une concurrence de ${record.imageOptions.concurrency}.`),
      );
      await this.store.saveCampaign(record);

      const limiter = pLimit(record.imageOptions.concurrency);

      await Promise.all(
        pendingGenerations.map((generation) =>
          limiter(async () => {
            await this.processGeneration(record, generation);
          }),
        ),
      );

      this.syncRecordStats(record);
      record.status = record.failedCount > 0 ? 'completed_with_errors' : 'completed';
      record.updatedAt = toIsoNow();
      record.logs.push(
        this.createLog(
          record.failedCount > 0 ? 'warn' : 'info',
          `Campagne terminee: ${record.completedCount} succes, ${record.failedCount} echec(s).`,
        ),
      );
      await this.store.saveCampaign(record);
    } catch (error) {
      record = await this.store.loadCampaign(campaignId);
      record.status = record.completedCount > 0 ? 'completed_with_errors' : 'failed';
      record.updatedAt = toIsoNow();
      record.logs.push(
        this.createLog(
          'error',
          error instanceof Error ? error.message : 'La campagne a echoue pour une raison inconnue.',
        ),
      );
      await this.store.saveCampaign(record);
    }
  }

  private async processGeneration(record: CampaignRecord, generation: GenerationRecord): Promise<void> {
    generation.status = 'running';
    generation.updatedAt = toIsoNow();
    this.syncRecordStats(record);
    await this.store.saveCampaign(record);

    try {
      const outputDir = this.store.createCampaignPaths(record.id).images;
      const result = await this.imageGenerator!.generate({
        prompt: generation.prompt,
        options: record.imageOptions,
        outputDir,
        outputBaseName: `${String(generation.index).padStart(4, '0')}-${slugify(generation.prompt, 32)}`,
      });

      generation.status = 'succeeded';
      generation.fileName = result.fileName;
      generation.relativeFilePath = result.relativeFilePath;
      generation.revisedPrompt = result.revisedPrompt;
      generation.errorMessage = null;
      generation.updatedAt = toIsoNow();
      this.syncRecordStats(record);
      record.updatedAt = toIsoNow();
      await this.store.saveCampaign(record);
    } catch (error) {
      generation.status = 'failed';
      generation.errorMessage = error instanceof Error ? error.message : 'Erreur inconnue';
      generation.updatedAt = toIsoNow();
      this.syncRecordStats(record);
      record.updatedAt = toIsoNow();
      record.logs.push(
        this.createLog(
          'error',
          `Echec de l image ${generation.index}: ${generation.errorMessage}`,
        ),
      );
      await this.store.saveCampaign(record);
    }
  }

  private async resolveSourcePrompts(
    record: CampaignRecord,
  ): Promise<Array<{ id: string; prompt: string; focus: string; tags: string[] }>> {
    if (!record.parentCampaignId || record.sourceImageIds.length === 0) {
      return [];
    }

    const parent = await this.store.loadCampaign(record.parentCampaignId);

    return record.sourceImageIds.flatMap((imageId) => {
      const generation = parent.generations.find((item) => item.id === imageId);
      if (!generation) {
        return [];
      }

      const blueprint = parent.blueprints.find((item) => item.id === generation.blueprintId);

      return [
        {
          id: generation.id,
          prompt: generation.prompt,
          focus: blueprint?.focus ?? 'favorite reference',
          tags: blueprint?.tags ?? [],
        },
      ];
    });
  }

  private createGenerationRecords(record: CampaignRecord): void {
    let index = record.generations.length;

    for (const blueprint of record.blueprints) {
      for (let replicaIndex = 0; replicaIndex < blueprint.replicas; replicaIndex += 1) {
        index += 1;
        record.generations.push({
          id: createId('img'),
          blueprintId: blueprint.id,
          prompt: blueprint.prompt,
          index,
          fileName: null,
          relativeFilePath: null,
          status: 'pending',
          favorite: false,
          createdAt: toIsoNow(),
          updatedAt: toIsoNow(),
          errorMessage: null,
          revisedPrompt: null,
          requestMeta: {
            model: record.imageOptions.model,
            size: record.imageOptions.size,
            quality: record.imageOptions.quality,
            background: record.imageOptions.background,
            outputFormat: record.imageOptions.outputFormat,
            moderation: record.imageOptions.moderation,
          },
        });
      }
    }
  }

  private buildImageOptions(overrides?: Partial<ImageGenerationOptions>): ImageGenerationOptions {
    return {
      model: overrides?.model ?? this.config.defaultImageModel,
      size: overrides?.size ?? this.config.defaultImageSize,
      quality: overrides?.quality ?? this.config.defaultImageQuality,
      background: overrides?.background ?? this.config.defaultImageBackground,
      outputFormat: overrides?.outputFormat ?? this.config.defaultImageOutputFormat,
      moderation: overrides?.moderation ?? this.config.defaultImageModeration,
      concurrency: overrides?.concurrency ?? this.config.defaultImageConcurrency,
      maxRetries: overrides?.maxRetries ?? this.config.maxRetries,
      ...((overrides?.outputCompression ?? this.config.defaultImageOutputCompression) !== undefined
        ? { outputCompression: overrides?.outputCompression ?? this.config.defaultImageOutputCompression }
        : {}),
      ...(overrides?.user ? { user: overrides.user } : {}),
    };
  }

  private buildPromptOptions(overrides?: Partial<PromptPlanningOptions>): PromptPlanningOptions {
    return {
      model: overrides?.model ?? this.config.defaultPromptModel,
      fallbackModels:
        overrides?.fallbackModels && overrides.fallbackModels.length > 0
          ? overrides.fallbackModels
          : this.config.promptModelFallbacks,
      temperature: overrides?.temperature ?? this.config.defaultPromptTemperature,
      batchSize: overrides?.batchSize ?? this.config.defaultVariationBatchSize,
      replicasPerPrompt: overrides?.replicasPerPrompt ?? this.config.defaultReplicasPerPrompt,
      includeBasePrompt: overrides?.includeBasePrompt ?? true,
      variationStrength: overrides?.variationStrength ?? this.config.defaultVariationStrength,
    };
  }

  private suggestName(basePrompt: string): string {
    const firstClause = basePrompt.split(/[.!?\n]/)[0]?.trim() ?? basePrompt.trim();
    return slugify(firstClause, 24).replace(/-/g, ' ');
  }

  private createLog(level: CampaignLogEntry['level'], message: string): CampaignLogEntry {
    return {
      id: createId('log'),
      timestamp: toIsoNow(),
      level,
      message,
    };
  }

  private compactImageOverrides(
    overrides: z.infer<typeof imageOptionsSchema> | undefined,
  ): Partial<ImageGenerationOptions> | undefined {
    if (!overrides) {
      return undefined;
    }

    return {
      ...(overrides.model ? { model: overrides.model } : {}),
      ...(overrides.size ? { size: overrides.size } : {}),
      ...(overrides.quality ? { quality: overrides.quality } : {}),
      ...(overrides.background ? { background: overrides.background } : {}),
      ...(overrides.outputFormat ? { outputFormat: overrides.outputFormat } : {}),
      ...(overrides.moderation ? { moderation: overrides.moderation } : {}),
      ...(overrides.outputCompression !== undefined ? { outputCompression: overrides.outputCompression } : {}),
      ...(overrides.concurrency !== undefined ? { concurrency: overrides.concurrency } : {}),
      ...(overrides.maxRetries !== undefined ? { maxRetries: overrides.maxRetries } : {}),
      ...(overrides.user ? { user: overrides.user } : {}),
    };
  }

  private compactPromptOverrides(
    overrides: z.infer<typeof promptOptionsSchema> | undefined,
  ): Partial<PromptPlanningOptions> | undefined {
    if (!overrides) {
      return undefined;
    }

    return {
      ...(overrides.model ? { model: overrides.model } : {}),
      ...(overrides.fallbackModels ? { fallbackModels: overrides.fallbackModels } : {}),
      ...(overrides.temperature !== undefined ? { temperature: overrides.temperature } : {}),
      ...(overrides.batchSize !== undefined ? { batchSize: overrides.batchSize } : {}),
      ...(overrides.replicasPerPrompt !== undefined ? { replicasPerPrompt: overrides.replicasPerPrompt } : {}),
      ...(overrides.includeBasePrompt !== undefined ? { includeBasePrompt: overrides.includeBasePrompt } : {}),
      ...(overrides.variationStrength ? { variationStrength: overrides.variationStrength } : {}),
    };
  }

  private syncRecordStats(record: CampaignRecord): void {
    record.completedCount = record.generations.filter((generation) => generation.status === 'succeeded').length;
    record.failedCount = record.generations.filter((generation) => generation.status === 'failed').length;
  }
}
