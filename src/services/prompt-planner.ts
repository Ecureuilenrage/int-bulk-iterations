import type OpenAI from 'openai';

import { clamp, dedupe } from '../lib/utils.js';
import type {
  PromptBlueprint,
  PromptPlanBatch,
  PromptPlanResult,
  PromptPlanningOptions,
  VariationStrength,
} from '../types.js';

interface PlannerPrompts {
  variationSystem: string;
  refinementSystem: string;
}

interface SourcePromptContext {
  id: string;
  prompt: string;
  focus: string;
  tags: string[];
}

export interface PlanRequest {
  mode: 'initial' | 'refinement';
  basePrompt: string;
  note: string;
  totalImages: number;
  promptOptions: PromptPlanningOptions;
  sourcePrompts: SourcePromptContext[];
}

const FALLBACK_CAMERA = [
  'waist-level framing',
  'wide angle establishing shot',
  'intimate close-up',
  'three-quarter portrait view',
  'top-down editorial framing',
  'symmetrical front view',
  'low angle hero perspective',
  'telephoto compression',
] as const;

const FALLBACK_LIGHTING = [
  'soft morning light',
  'overcast diffused light',
  'golden hour glow',
  'hard noon sunlight',
  'neon rim lighting',
  'studio key light with subtle fill',
  'candlelit warmth',
  'misty backlight',
] as const;

const FALLBACK_COMPOSITION = [
  'generous negative space',
  'dense layered foreground and background',
  'clean centered composition',
  'off-center rule-of-thirds balance',
  'deep perspective lines',
  'tight crop on the main subject',
  'cinematic foreground blur',
  'multiple focal planes',
] as const;

const FALLBACK_STYLE = [
  'hyper-detailed texture rendering',
  'editorial luxury aesthetic',
  'raw documentary realism',
  'dreamlike surreal atmosphere',
  'minimal premium product language',
  'bold graphic color separation',
  'cinematic realism',
  'subtle handcrafted imperfections',
] as const;

const FALLBACK_MOOD = [
  'quiet and contemplative',
  'confident and polished',
  'mysterious and moody',
  'playful and vibrant',
  'calm and airy',
  'dramatic and tense',
  'nostalgic and tactile',
  'futuristic and clean',
] as const;

const FALLBACK_DETAIL = [
  'extremely crisp subject details',
  'micro-textures emphasized',
  'natural material imperfections preserved',
  'controlled highlights and shadow rolloff',
  'subtle atmospheric depth',
  'clear silhouette separation',
  'high local contrast on the hero subject',
  'refined color harmony',
] as const;

export class PromptPlanner {
  constructor(
    private readonly openaiClient: OpenAI | null,
    private readonly prompts: PlannerPrompts,
  ) {}

  async plan(request: PlanRequest): Promise<PromptPlanResult> {
    const blueprints: PromptBlueprint[] = [];
    const logs: string[] = [];
    const uniquePromptTarget = this.computeUniquePromptTarget(request.totalImages, request.promptOptions);

    if (request.promptOptions.includeBasePrompt) {
      blueprints.push({
        id: 'blueprint_base',
        source: request.mode === 'initial' ? 'base' : 'refinement',
        prompt: request.basePrompt.trim(),
        focus: 'baseline prompt',
        tags: ['baseline'],
        rationale: 'Prompt de reference pour mesurer la variation naturelle du modele image.',
        strength: 'conservative',
        replicas: 0,
        sourcePromptIds: request.sourcePrompts.map((item) => item.id),
      });
    }

    const llmBlueprintTarget = Math.max(0, uniquePromptTarget - blueprints.length);

    if (llmBlueprintTarget > 0) {
      const llmBlueprints = await this.generateWithFallback(request, llmBlueprintTarget, logs, blueprints);
      blueprints.push(...llmBlueprints);
    }

    this.assignReplicas(blueprints, request.totalImages, request.promptOptions.replicasPerPrompt);

    return {
      blueprints,
      logs,
    };
  }

  private computeUniquePromptTarget(totalImages: number, options: PromptPlanningOptions): number {
    if (totalImages <= 0) {
      return 0;
    }

    const replicas = Math.max(1, options.replicasPerPrompt);

    if (!options.includeBasePrompt) {
      return Math.ceil(totalImages / replicas);
    }

    const remaining = Math.max(0, totalImages - Math.min(totalImages, replicas));
    return 1 + Math.ceil(remaining / replicas);
  }

  private async generateWithFallback(
    request: PlanRequest,
    targetCount: number,
    logs: string[],
    currentBlueprints: PromptBlueprint[],
  ): Promise<PromptBlueprint[]> {
    const llmBlueprints = this.openaiClient
      ? await this.generateWithLLM(request, targetCount, logs, currentBlueprints)
      : [];

    if (llmBlueprints.length >= targetCount) {
      return llmBlueprints.slice(0, targetCount);
    }

    const fallbackCount = targetCount - llmBlueprints.length;
    if (fallbackCount > 0) {
      logs.push(
        this.openaiClient
          ? `Fallback local active pour ${fallbackCount} variation(s) supplementaire(s).`
          : 'Fallback local actif car aucun client OpenAI texte n est disponible.',
      );
    }

    const existingPrompts = [
      ...currentBlueprints.map((item) => item.prompt),
      ...llmBlueprints.map((item) => item.prompt),
    ];

    return [
      ...llmBlueprints,
      ...this.generateFallbackBlueprints(request, fallbackCount, existingPrompts),
    ];
  }

  private async generateWithLLM(
    request: PlanRequest,
    targetCount: number,
    logs: string[],
    currentBlueprints: PromptBlueprint[],
  ): Promise<PromptBlueprint[]> {
    if (!this.openaiClient) {
      return [];
    }

    const collected: PromptBlueprint[] = [];
    const modelCandidates = dedupe([request.promptOptions.model, ...request.promptOptions.fallbackModels]);

    while (collected.length < targetCount) {
      const batchTarget = Math.min(request.promptOptions.batchSize, targetCount - collected.length);
      let batchCreated = false;

      for (const model of modelCandidates) {
        try {
          const batch = await this.requestBatch(model, request, batchTarget, [...currentBlueprints, ...collected]);
          const sanitized = this.sanitizeBatch(batch, request, [...currentBlueprints, ...collected]);

          if (sanitized.length > 0) {
            collected.push(...sanitized.slice(0, batchTarget));
            logs.push(`Batch de ${Math.min(batchTarget, sanitized.length)} variation(s) cree avec ${model}.`);
            batchCreated = true;
            break;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Erreur inconnue';
          logs.push(`Echec du planificateur texte avec ${model}: ${message}`);
        }
      }

      if (!batchCreated) {
        break;
      }
    }

    return collected.slice(0, targetCount);
  }

  private async requestBatch(
    model: string,
    request: PlanRequest,
    batchTarget: number,
    existingBlueprints: PromptBlueprint[],
  ): Promise<PromptPlanBatch> {
    if (!this.openaiClient) {
      throw new Error('OpenAI client indisponible');
    }

    const systemPrompt =
      request.mode === 'refinement' ? this.prompts.refinementSystem : this.prompts.variationSystem;

    const existingPromptSnapshot = existingBlueprints.slice(-24).map((item) => ({
      focus: item.focus,
      prompt: item.prompt,
      tags: item.tags,
      strength: item.strength,
    }));

    const response = await this.openaiClient.responses.create({
      model,
      instructions: systemPrompt,
      temperature: request.promptOptions.temperature,
      text: {
        format: {
          type: 'json_schema',
          name: 'prompt_variations',
          strict: true,
          description: 'Structured prompt variations for image generation batches.',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              variations: {
                type: 'array',
                minItems: 1,
                maxItems: batchTarget,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    prompt: { type: 'string' },
                    focus: { type: 'string' },
                    rationale: { type: 'string' },
                    tags: {
                      type: 'array',
                      items: { type: 'string' },
                      minItems: 1,
                      maxItems: 6,
                    },
                    strength: {
                      type: 'string',
                      enum: ['conservative', 'balanced', 'wild'],
                    },
                  },
                  required: ['prompt', 'focus', 'rationale', 'tags', 'strength'],
                },
              },
            },
            required: ['variations'],
          },
        },
      },
      input: JSON.stringify(
        {
          target_variations: batchTarget,
          mode: request.mode,
          base_prompt: request.basePrompt,
          user_note: request.note || null,
          variation_strength: request.promptOptions.variationStrength,
          source_prompts: request.sourcePrompts,
          existing_prompt_snapshot: existingPromptSnapshot,
        },
        null,
        2,
      ),
    });

    if (!response.output_text) {
      throw new Error('Le modele n a retourne aucun JSON exploitable.');
    }

    return JSON.parse(response.output_text) as PromptPlanBatch;
  }

  private sanitizeBatch(
    batch: PromptPlanBatch,
    request: PlanRequest,
    existingBlueprints: PromptBlueprint[],
  ): PromptBlueprint[] {
    const existingNormalized = new Set(existingBlueprints.map((item) => this.normalizePrompt(item.prompt)));
    const result: PromptBlueprint[] = [];

    for (const item of batch.variations ?? []) {
      const prompt = item.prompt?.trim();
      const focus = item.focus?.trim();
      const rationale = item.rationale?.trim();
      const strength = item.strength;

      if (!prompt || !focus || !rationale || !strength) {
        continue;
      }

      const normalized = this.normalizePrompt(prompt);
      if (!normalized || existingNormalized.has(normalized)) {
        continue;
      }

      existingNormalized.add(normalized);
      result.push({
        id: `blueprint_${result.length + existingBlueprints.length + 1}`,
        source: request.mode === 'refinement' ? 'refinement' : 'variation',
        prompt,
        focus,
        rationale,
        tags: dedupe((item.tags ?? []).map((tag) => tag.trim()).filter(Boolean)).slice(0, 6),
        strength,
        replicas: 0,
        sourcePromptIds: request.sourcePrompts.map((source) => source.id),
      });
    }

    return result;
  }

  private generateFallbackBlueprints(
    request: PlanRequest,
    targetCount: number,
    existingPrompts: string[],
  ): PromptBlueprint[] {
    const existingNormalized = new Set(existingPrompts.map((item) => this.normalizePrompt(item)));
    const result: PromptBlueprint[] = [];
    const sourceTagHints = dedupe(request.sourcePrompts.flatMap((item) => item.tags)).slice(0, 4);

    for (let index = 0; result.length < targetCount && index < targetCount * 8; index += 1) {
      const seed = this.seedFrom(`${request.basePrompt}:${request.note}:${index}`);
      const camera = this.pick(FALLBACK_CAMERA, seed + 1);
      const lighting = this.pick(FALLBACK_LIGHTING, seed + 2);
      const composition = this.pick(FALLBACK_COMPOSITION, seed + 3);
      const style = this.pick(FALLBACK_STYLE, seed + 4);
      const mood = this.pick(FALLBACK_MOOD, seed + 5);
      const detail = this.pick(FALLBACK_DETAIL, seed + 6);
      const strength = this.strengthFor(seed, request.promptOptions.variationStrength);
      const sourceHint = sourceTagHints.length > 0 ? `Blend cues: ${sourceTagHints.join(', ')}.` : '';
      const noteHint = request.note ? `Direction: ${request.note.trim()}.` : '';

      const prompt = [
        request.basePrompt.trim(),
        `Composition: ${composition}.`,
        `Camera: ${camera}.`,
        `Lighting: ${lighting}.`,
        `Art direction: ${style}.`,
        `Mood: ${mood}.`,
        `Detail priority: ${detail}.`,
        noteHint,
        sourceHint,
      ]
        .filter(Boolean)
        .join(' ');

      const normalized = this.normalizePrompt(prompt);
      if (existingNormalized.has(normalized)) {
        continue;
      }

      existingNormalized.add(normalized);
      result.push({
        id: `blueprint_fallback_${result.length + 1}`,
        source: 'fallback',
        prompt,
        focus: `${style}, ${lighting}, ${composition}`,
        rationale: 'Variation creee localement pour maintenir la cadence du batch meme si la planification LLM est indisponible.',
        tags: dedupe(
          [camera, lighting, composition, style, mood]
            .join(', ')
            .split(',')
            .map((value) => value.trim().split(' ')[0])
            .filter((value): value is string => Boolean(value)),
        ).slice(0, 6),
        strength,
        replicas: 0,
        sourcePromptIds: request.sourcePrompts.map((source) => source.id),
      });
    }

    return result;
  }

  private assignReplicas(blueprints: PromptBlueprint[], totalImages: number, defaultReplicas: number): void {
    let remaining = totalImages;

    for (const blueprint of blueprints) {
      if (remaining <= 0) {
        blueprint.replicas = 0;
        continue;
      }

      const replicas = Math.min(remaining, Math.max(1, defaultReplicas));
      blueprint.replicas = replicas;
      remaining -= replicas;
    }
  }

  private normalizePrompt(prompt: string): string {
    return prompt.toLowerCase().replace(/\s+/g, ' ').trim();
  }

  private seedFrom(input: string): number {
    let hash = 0;

    for (let index = 0; index < input.length; index += 1) {
      hash = (hash << 5) - hash + input.charCodeAt(index);
      hash |= 0;
    }

    return Math.abs(hash);
  }

  private pick<T>(values: readonly T[], seed: number): T {
    return values[Math.abs(seed) % values.length] as T;
  }

  private strengthFor(seed: number, preferred: VariationStrength): VariationStrength {
    if (preferred === 'conservative') {
      return seed % 5 === 0 ? 'balanced' : 'conservative';
    }

    if (preferred === 'wild') {
      return seed % 5 === 0 ? 'balanced' : 'wild';
    }

    return ['conservative', 'balanced', 'wild'][clamp(seed % 3, 0, 2)] as VariationStrength;
  }
}
