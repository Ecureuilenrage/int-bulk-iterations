import crypto from 'node:crypto';

export function createId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function toIsoNow(): string {
  return new Date().toISOString();
}

export function slugify(input: string, maxLength = 48): string {
  const normalized = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[-\s]+/g, '-');

  return normalized.slice(0, maxLength) || 'campaign';
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export function chunk<T>(values: T[], chunkSize: number): T[][] {
  const result: T[][] = [];

  for (let index = 0; index < values.length; index += chunkSize) {
    result.push(values.slice(index, index + chunkSize));
  }

  return result;
}
