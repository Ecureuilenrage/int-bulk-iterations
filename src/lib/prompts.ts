import fs from 'node:fs/promises';
import path from 'node:path';

export interface PromptLibrary {
  variationSystem: string;
  refinementSystem: string;
}

export async function loadPromptLibrary(promptsRoot: string): Promise<PromptLibrary> {
  const [variationSystem, refinementSystem] = await Promise.all([
    fs.readFile(path.join(promptsRoot, 'variation-system.md'), 'utf8'),
    fs.readFile(path.join(promptsRoot, 'refinement-system.md'), 'utf8'),
  ]);

  return {
    variationSystem,
    refinementSystem,
  };
}
