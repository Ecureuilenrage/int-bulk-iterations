import express from 'express';

import { CampaignRunner } from '../services/campaign-runner.js';

export function createApiRouter(runner: CampaignRunner) {
  const router = express.Router();

  router.get('/health', (_request, response) => {
    response.json({
      ok: true,
      now: new Date().toISOString(),
      defaults: runner.getDefaults(),
    });
  });

  router.get('/defaults', (_request, response) => {
    response.json(runner.getDefaults());
  });

  router.get('/campaigns', async (_request, response, next) => {
    try {
      response.json(await runner.listCampaigns());
    } catch (error) {
      next(error);
    }
  });

  router.get('/campaigns/:campaignId', async (request, response, next) => {
    try {
      response.json(await runner.getCampaign(request.params.campaignId));
    } catch (error) {
      next(error);
    }
  });

  router.post('/campaigns', async (request, response, next) => {
    try {
      const campaign = await runner.createCampaign(request.body);
      response.status(201).json(campaign);
    } catch (error) {
      next(error);
    }
  });

  router.post('/campaigns/:campaignId/refinements', async (request, response, next) => {
    try {
      const campaign = await runner.createRefinement(request.params.campaignId, request.body);
      response.status(201).json(campaign);
    } catch (error) {
      next(error);
    }
  });

  router.post('/campaigns/:campaignId/resume', async (request, response, next) => {
    try {
      response.json(await runner.resumeCampaign(request.params.campaignId));
    } catch (error) {
      next(error);
    }
  });

  router.post('/campaigns/:campaignId/images/:imageId/favorite', async (request, response, next) => {
    try {
      response.json(
        await runner.toggleFavorite(
          request.params.campaignId,
          request.params.imageId,
          typeof request.body?.favorite === 'boolean' ? request.body.favorite : undefined,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
