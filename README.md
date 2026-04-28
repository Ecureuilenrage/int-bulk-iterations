# OpenAI Image Iterations

Application locale pour generer des lots d'images OpenAI avec :

- plusieurs images tirees depuis exactement le meme prompt
- des variations de prompts creees intelligemment
- une galerie locale avec favoris
- un cycle de raffinement a partir des images retenues
- un mode batch CLI pour des campagnes massives

## Prerequis

- Node.js 20+ (Node 24 fonctionne)
- Une variable d'environnement `OPENAI_API_KEY`

Variables optionnelles :

- `OPENAI_ORGANIZATION`
- `OPENAI_PROJECT`
- `PORT`
- `DEFAULT_IMAGE_MODEL`
- `DEFAULT_PROMPT_MODEL`

## Installation

```bash
npm install
```

## Lancer l'application web

Mode simple sans build :

```bash
npm run serve
```

L'application est ensuite disponible sur :

```text
http://localhost:3333
```

Mode build classique :

```bash
npm run build
npm start
```

## Lancer une campagne batch en CLI

Depuis le fichier d'exemple :

```bash
npm run batch -- --config campaigns/example-campaign.json
```

Ou directement avec un prompt :

```bash
npm run batch -- --prompt "A cinematic portrait of a futuristic perfumer in a mirrored laboratory." --count 24 --name "perfumer-test"
```

## Ce que fait l'application

1. Elle prend un prompt de base.
2. Elle cree plusieurs prompts distincts via un modele texte OpenAI.
3. Elle repete aussi plusieurs fois le meme prompt exact pour profiter de la non-determinisme du modele image.
4. Elle enregistre les images et les metadonnees dans `storage/campaigns/<campaign-id>/`.
5. Elle vous permet de marquer des favoris puis de creer une campagne enfant de raffinement.

## Structure utile

- `src/server.ts` : serveur local et API
- `src/services/prompt-planner.ts` : variations intelligentes + fallback local
- `src/services/image-generator.ts` : appels OpenAI image + retries
- `src/services/campaign-runner.ts` : orchestration des campagnes
- `public/` : interface locale
- `prompts/` : prompts system pour variation et raffinement
- `campaigns/example-campaign.json` : exemple de batch JSON

## Notes pratiques

- Les campagnes en cours au moment d'un redemarrage sont marquees `interrupted` et peuvent etre reprises.
- Si `OPENAI_API_KEY` est absente, l'interface demarre quand meme mais la generation ne peut pas s'executer.
- Le planificateur de prompts a un fallback local pour continuer a produire des variations meme si la planification LLM echoue.
