import path from 'node:path';

import type OpenAI from 'openai';

import { writeBufferAtomic } from '../lib/fs.js';
import { sleep } from '../lib/utils.js';
import type { AppConfig, ImageGenerationOptions } from '../types.js';

export interface GenerateImageJob {
  prompt: string;
  options: ImageGenerationOptions;
  outputDir: string;
  outputBaseName: string;
}

export interface GenerateImageResult {
  fileName: string;
  relativeFilePath: string;
  revisedPrompt: string | null;
}

export class ImageGenerator {
  constructor(
    private readonly openaiClient: OpenAI,
    private readonly appConfig: AppConfig,
  ) {}

  async generate(job: GenerateImageJob): Promise<GenerateImageResult> {
    let attempt = 0;
    let lastError: Error | null = null;

    while (attempt <= job.options.maxRetries) {
      try {
        const requestBody: OpenAI.Images.ImageGenerateParamsNonStreaming = {
          model: job.options.model,
          prompt: job.prompt,
          size: job.options.size,
          quality: job.options.quality,
          background: job.options.background,
          output_format: job.options.outputFormat,
          moderation: job.options.moderation,
          n: 1,
          stream: false,
          ...(job.options.outputCompression !== undefined
            ? { output_compression: job.options.outputCompression }
            : {}),
          ...(job.options.user ? { user: job.options.user } : {}),
        };

        const response = await this.openaiClient.images.generate(requestBody);

        const image = response.data?.[0];
        const imagePayload = image?.b64_json;

        if (!imagePayload) {
          throw new Error('Le modele image n a retourne aucune donnee base64.');
        }

        const extension = this.extensionFor(job.options.outputFormat);
        const fileName = `${job.outputBaseName}.${extension}`;
        const absoluteFilePath = path.join(job.outputDir, fileName);

        await writeBufferAtomic(absoluteFilePath, Buffer.from(imagePayload, 'base64'));

        return {
          fileName,
          relativeFilePath: `images/${fileName}`.replace(/\\/g, '/'),
          revisedPrompt: image?.revised_prompt ?? null,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Erreur inconnue lors de la generation image.');
        const shouldRetry = this.isRetryable(error);

        if (!shouldRetry || attempt >= job.options.maxRetries) {
          break;
        }

        const delayMs = this.computeRetryDelayMs(error, attempt);
        await sleep(delayMs);
        attempt += 1;
      }
    }

    throw lastError ?? new Error('Generation image echouee sans erreur detaillee.');
  }

  private extensionFor(outputFormat: ImageGenerationOptions['outputFormat']): string {
    return outputFormat === 'jpeg' ? 'jpg' : outputFormat;
  }

  private isRetryable(error: unknown): boolean {
    const status = this.extractStatus(error);

    if (status && [408, 409, 429, 500, 502, 503, 504].includes(status)) {
      return true;
    }

    const message = error instanceof Error ? error.message.toLowerCase() : '';
    return ['timeout', 'rate limit', 'tempor', 'overloaded', 'connection'].some((fragment) =>
      message.includes(fragment),
    );
  }

  private extractStatus(error: unknown): number | null {
    if (!error || typeof error !== 'object') {
      return null;
    }

    const maybeStatus = (error as { status?: unknown }).status;
    return typeof maybeStatus === 'number' ? maybeStatus : null;
  }

  private computeRetryDelayMs(error: unknown, attempt: number): number {
    const headers = (error as { headers?: Headers | Record<string, string> | undefined })?.headers;
    const retryAfter = this.readRetryAfter(headers);

    if (retryAfter !== null) {
      return retryAfter;
    }

    const exponential = this.appConfig.retryBaseDelayMs * 2 ** attempt;
    return Math.min(exponential, 30_000);
  }

  private readRetryAfter(headers: Headers | Record<string, string> | undefined): number | null {
    if (!headers) {
      return null;
    }

    if (typeof Headers !== 'undefined' && headers instanceof Headers) {
      const value = headers.get('retry-after');
      return value ? this.parseRetryAfterValue(value) : null;
    }

    const headerMap = headers as Record<string, string | undefined>;
    const retryAfter = headerMap['retry-after'] ?? headerMap['Retry-After'];
    return retryAfter ? this.parseRetryAfterValue(retryAfter) : null;
  }

  private parseRetryAfterValue(value: string): number | null {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) {
      return seconds * 1_000;
    }

    const timestamp = new Date(value).getTime();
    if (Number.isFinite(timestamp)) {
      return Math.max(0, timestamp - Date.now());
    }

    return null;
  }
}
