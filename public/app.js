const state = {
  defaults: null,
  campaigns: [],
  currentCampaign: null,
  pollHandle: null,
  favoritesOnly: false,
};

const elements = {
  apiStatus: document.querySelector('#api-status'),
  defaultImageModel: document.querySelector('#default-image-model'),
  defaultPromptModel: document.querySelector('#default-prompt-model'),
  campaignForm: document.querySelector('#campaign-form'),
  campaignList: document.querySelector('#campaign-list'),
  workspaceTitle: document.querySelector('#workspace-title'),
  workspaceSubtitle: document.querySelector('#workspace-subtitle'),
  campaignSummary: document.querySelector('#campaign-summary'),
  resumeButton: document.querySelector('#resume-button'),
  refineButton: document.querySelector('#refine-button'),
  refineNote: document.querySelector('#refine-note'),
  refineCount: document.querySelector('#refine-count'),
  favoritesOnly: document.querySelector('#favorites-only'),
  favoritesCount: document.querySelector('#favorites-count'),
  exportFavorites: document.querySelector('#export-favorites'),
  gallery: document.querySelector('#gallery'),
  logList: document.querySelector('#log-list'),
  lightbox: document.querySelector('#lightbox'),
  lightboxImage: document.querySelector('#lightbox-image'),
  lightboxCaption: document.querySelector('#lightbox-caption'),
};

init().catch((error) => {
  console.error(error);
  elements.apiStatus.textContent = error.message || 'Erreur';
});

async function init() {
  await fetchDefaults();
  bindEvents();
  await refreshCampaigns();

  if (state.campaigns[0]) {
    await selectCampaign(state.campaigns[0].id);
  } else {
    renderCampaignList();
    renderWorkspace();
  }
}

function bindEvents() {
  elements.campaignForm.addEventListener('submit', handleCampaignSubmit);
  elements.resumeButton.addEventListener('click', handleResume);
  elements.refineButton.addEventListener('click', handleRefine);
  elements.favoritesOnly.addEventListener('change', () => {
    state.favoritesOnly = elements.favoritesOnly.checked;
    renderWorkspace();
  });

  elements.exportFavorites.addEventListener('click', handleExportFavorites);

  elements.gallery.addEventListener('click', async (event) => {
    const favoriteButton = event.target.closest('[data-favorite-id]');
    if (favoriteButton) {
      await toggleFavorite(favoriteButton.dataset.favoriteId);
      return;
    }

    const previewButton = event.target.closest('[data-preview-src]');
    if (previewButton) {
      openLightbox(previewButton.dataset.previewSrc, previewButton.dataset.previewCaption);
    }
  });
}

async function fetchDefaults() {
  const health = await fetchJson('/api/health');
  state.defaults = health.defaults;
  populateForm(state.defaults);
  elements.apiStatus.textContent = health.defaults.hasApiKey ? 'API key detectee' : 'API key manquante';
  elements.defaultImageModel.textContent = health.defaults.image.model;
  elements.defaultPromptModel.textContent = health.defaults.prompt.model;
}

function populateForm(defaults) {
  elements.campaignForm.elements.count.value = defaults.count;
  elements.campaignForm.elements.replicasPerPrompt.value = defaults.prompt.replicasPerPrompt;
  elements.campaignForm.elements.batchSize.value = defaults.prompt.batchSize;
  elements.campaignForm.elements.variationStrength.value = defaults.prompt.variationStrength;
  elements.campaignForm.elements.includeBasePrompt.checked = defaults.prompt.includeBasePrompt;
  elements.campaignForm.elements.concurrency.value = defaults.image.concurrency;
  elements.campaignForm.elements.size.value = defaults.image.size;
  elements.campaignForm.elements.quality.value = defaults.image.quality;
  elements.campaignForm.elements.background.value = defaults.image.background;
  elements.campaignForm.elements.outputFormat.value = defaults.image.outputFormat;
}

async function refreshCampaigns() {
  state.campaigns = await fetchJson('/api/campaigns');
  renderCampaignList();
}

async function selectCampaign(campaignId) {
  stopPolling();
  state.currentCampaign = await fetchJson(`/api/campaigns/${campaignId}`);
  renderCampaignList();
  renderWorkspace();
  schedulePoll();
}

function renderCampaignList() {
  if (state.campaigns.length === 0) {
    elements.campaignList.innerHTML = '<p class="muted">Aucune campagne pour le moment.</p>';
    return;
  }

  elements.campaignList.innerHTML = state.campaigns
    .map((campaign) => {
      const isActive = state.currentCampaign && state.currentCampaign.id === campaign.id;
      return `
        <button class="campaign-item ${isActive ? 'active' : ''}" type="button" data-campaign-id="${campaign.id}">
          <span class="campaign-title">${escapeHtml(campaign.name)}</span>
          <small>${escapeHtml(campaign.basePrompt.slice(0, 84))}</small>
          <small>${campaign.completedCount}/${campaign.totalRequested} succes · ${campaign.status}</small>
        </button>
      `;
    })
    .join('');

  elements.campaignList.querySelectorAll('[data-campaign-id]').forEach((button) => {
    button.addEventListener('click', () => selectCampaign(button.dataset.campaignId));
  });
}

function renderWorkspace() {
  const campaign = state.currentCampaign;
  if (!campaign) {
    elements.workspaceTitle.textContent = 'Selectionnez une campagne';
    elements.workspaceSubtitle.textContent = 'La galerie et les iterations apparaitront ici.';
    elements.campaignSummary.innerHTML = '';
    elements.resumeButton.disabled = true;
    elements.refineButton.disabled = true;
    elements.gallery.className = 'gallery empty-state';
    elements.gallery.textContent = 'Lancez une campagne pour voir apparaitre la galerie.';
    elements.logList.innerHTML = '';
    elements.favoritesCount.textContent = '0 favori selectionne';
    return;
  }

  const favorites = campaign.generations.filter((generation) => generation.favorite);
  const filteredGenerations = state.favoritesOnly
    ? campaign.generations.filter((generation) => generation.favorite)
    : campaign.generations;

  elements.workspaceTitle.textContent = campaign.name;
  elements.workspaceSubtitle.textContent = campaign.basePrompt;
  elements.refineCount.value = campaign.totalRequested;
  elements.resumeButton.disabled = !['interrupted', 'failed', 'completed_with_errors'].includes(campaign.status);
  elements.refineButton.disabled = favorites.length === 0;
  elements.exportFavorites.disabled = favorites.length === 0;
  elements.favoritesCount.textContent = `${favorites.length} favori(s) selectionne(s)`;

  elements.campaignSummary.innerHTML = `
    ${renderSummaryCard('Statut', campaign.status)}
    ${renderSummaryCard('Succes', `${campaign.completedCount}/${campaign.totalRequested}`)}
    ${renderSummaryCard('Echecs', String(campaign.failedCount))}
    ${renderSummaryCard('Prompts', String(campaign.plannedPromptCount))}
  `;

  renderGallery(filteredGenerations);
  renderLogs(campaign.logs);
}

function renderSummaryCard(label, value) {
  return `
    <div class="summary-card">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
    </div>
  `;
}

function renderGallery(generations) {
  const campaign = state.currentCampaign;

  if (!generations.length) {
    elements.gallery.className = 'gallery empty-state';
    elements.gallery.textContent = state.favoritesOnly
      ? 'Aucun favori a afficher.'
      : 'Les images apparaitront ici au fur et a mesure.';
    return;
  }

  const blueprints = new Map(campaign.blueprints.map((blueprint) => [blueprint.id, blueprint]));

  elements.gallery.className = 'gallery';
  elements.gallery.innerHTML = generations
    .map((generation) => {
      const blueprint = blueprints.get(generation.blueprintId);
      const imageUrl = generation.relativeFilePath
        ? `/storage/campaigns/${campaign.id}/${generation.relativeFilePath}`
        : '';
      const isReady = generation.status === 'succeeded' && imageUrl;

      return `
        <article class="image-card">
          <div class="image-thumb">
            ${
              isReady
                ? `
                  <button
                    type="button"
                    class="preview"
                    data-preview-src="${imageUrl}"
                    data-preview-caption="${escapeHtmlAttribute(generation.prompt)}"
                  >
                    <img src="${imageUrl}" alt="${escapeHtmlAttribute(generation.prompt)}" loading="lazy" />
                  </button>
                `
                : `<div class="image-placeholder">${escapeHtml(generation.status)}</div>`
            }
          </div>

          <div class="image-body">
            <div class="image-meta">
              <span class="status-badge ${escapeHtml(generation.status)}">${escapeHtml(generation.status)}</span>
              <button
                class="favorite-button ${generation.favorite ? 'active' : ''}"
                type="button"
                data-favorite-id="${generation.id}"
              >
                ${generation.favorite ? 'Favori' : 'Ajouter'}
              </button>
            </div>

            <div class="focus-copy"><strong>Focus:</strong> ${escapeHtml(blueprint?.focus || 'pending')}</div>
            <div class="prompt-copy"><strong>Prompt:</strong> ${escapeHtml(generation.prompt)}</div>
            <div class="rationale-copy"><strong>Raison:</strong> ${escapeHtml(blueprint?.rationale || '-')}</div>
            ${
              generation.errorMessage
                ? `<div class="error-copy"><strong>Erreur:</strong> ${escapeHtml(generation.errorMessage)}</div>`
                : ''
            }
            <div class="tag-list">
              ${(blueprint?.tags || []).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderLogs(logs) {
  const reversedLogs = [...logs].reverse().slice(0, 60);

  elements.logList.innerHTML = reversedLogs
    .map(
      (entry) => `
        <div class="log-entry">
          <time>${new Date(entry.timestamp).toLocaleString('fr-FR')}</time>
          <strong>${escapeHtml(entry.level)}</strong>
          <div>${escapeHtml(entry.message)}</div>
        </div>
      `,
    )
    .join('');
}

async function handleCampaignSubmit(event) {
  event.preventDefault();
  const formData = new FormData(elements.campaignForm);
  const payload = {
    name: readString(formData, 'name'),
    basePrompt: readRequiredString(formData, 'basePrompt'),
    note: readString(formData, 'note'),
    count: Number(formData.get('count')),
    image: {
      concurrency: Number(formData.get('concurrency')),
      size: formData.get('size'),
      quality: formData.get('quality'),
      background: formData.get('background'),
      outputFormat: formData.get('outputFormat'),
    },
    prompt: {
      replicasPerPrompt: Number(formData.get('replicasPerPrompt')),
      batchSize: Number(formData.get('batchSize')),
      variationStrength: formData.get('variationStrength'),
      includeBasePrompt: formData.get('includeBasePrompt') === 'on',
    },
  };

  const created = await fetchJson('/api/campaigns', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  await refreshCampaigns();
  await selectCampaign(created.id);
  elements.campaignForm.reset();
  populateForm(state.defaults);
}

async function handleResume() {
  if (!state.currentCampaign) {
    return;
  }

  await fetchJson(`/api/campaigns/${state.currentCampaign.id}/resume`, {
    method: 'POST',
    body: JSON.stringify({}),
  });

  await selectCampaign(state.currentCampaign.id);
}

async function handleRefine() {
  if (!state.currentCampaign) {
    return;
  }

  const favorites = state.currentCampaign.generations.filter((generation) => generation.favorite);
  if (favorites.length === 0) {
    return;
  }

  const payload = {
    imageIds: favorites.map((generation) => generation.id),
    note: elements.refineNote.value.trim() || undefined,
    count: Number(elements.refineCount.value || state.currentCampaign.totalRequested),
  };

  const created = await fetchJson(`/api/campaigns/${state.currentCampaign.id}/refinements`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  elements.refineNote.value = '';
  await refreshCampaigns();
  await selectCampaign(created.id);
}

async function handleExportFavorites() {
  if (typeof window.showDirectoryPicker !== 'function') {
    alert(
      "L'export de fichiers necessite Chrome ou Edge. " +
        'Votre navigateur ne supporte pas cette fonctionnalite.',
    );
    return;
  }

  const campaign = state.currentCampaign;
  if (!campaign) return;

  const favorites = campaign.generations.filter(
    (g) => g.favorite && g.status === 'succeeded' && g.relativeFilePath,
  );
  if (favorites.length === 0) return;

  let directoryHandle;
  try {
    directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err.name === 'AbortError') return;
    throw err;
  }

  const blueprints = new Map(campaign.blueprints.map((bp) => [bp.id, bp]));

  let copiedCount = 0;
  for (const generation of favorites) {
    try {
      const imageUrl = `/storage/campaigns/${campaign.id}/${generation.relativeFilePath}`;
      const response = await fetch(imageUrl);
      if (!response.ok) continue;

      const blob = await response.blob();
      const fileHandle = await directoryHandle.getFileHandle(generation.fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      copiedCount++;
    } catch (err) {
      console.warn(`Export echoue pour ${generation.fileName}:`, err);
    }
  }

  try {
    const markdown = buildExportMarkdown(campaign, favorites, blueprints);
    const mdHandle = await directoryHandle.getFileHandle('favorites.md', { create: true });
    const mdWritable = await mdHandle.createWritable();
    await mdWritable.write(new Blob([markdown], { type: 'text/markdown' }));
    await mdWritable.close();
  } catch (err) {
    console.warn('Export du fichier markdown echoue:', err);
  }

  alert(`Export termine : ${copiedCount} image(s) et 1 fichier markdown exportes.`);
}

function buildExportMarkdown(campaign, favorites, blueprints) {
  const lines = [];

  lines.push(`# ${campaign.name}`);
  lines.push('');
  lines.push(`**Prompt de base :** ${campaign.basePrompt}`);
  lines.push('');
  if (campaign.note) {
    lines.push(`**Note :** ${campaign.note}`);
    lines.push('');
  }
  lines.push(`**Nombre de favoris :** ${favorites.length}`);
  lines.push(`**Date d'export :** ${new Date().toLocaleString('fr-FR')}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const generation of favorites) {
    const blueprint = blueprints.get(generation.blueprintId);

    lines.push(`## ${generation.fileName}`);
    lines.push('');
    lines.push(`![${generation.fileName}](./${generation.fileName})`);
    lines.push('');
    lines.push(`**Prompt :** ${generation.prompt}`);
    lines.push('');

    if (generation.revisedPrompt) {
      lines.push(`**Prompt revise (OpenAI) :** ${generation.revisedPrompt}`);
      lines.push('');
    }

    if (blueprint) {
      lines.push(`**Focus :** ${blueprint.focus}`);
      lines.push('');
      lines.push(`**Raison :** ${blueprint.rationale}`);
      lines.push('');
      if (blueprint.tags.length > 0) {
        lines.push(`**Tags :** ${blueprint.tags.join(', ')}`);
        lines.push('');
      }
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

async function toggleFavorite(imageId) {
  if (!state.currentCampaign) {
    return;
  }

  const updated = await fetchJson(
    `/api/campaigns/${state.currentCampaign.id}/images/${imageId}/favorite`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );

  state.currentCampaign = updated;
  renderCampaignList();
  renderWorkspace();
}

function schedulePoll() {
  stopPolling();

  if (!state.currentCampaign || !['queued', 'planning', 'running'].includes(state.currentCampaign.status)) {
    return;
  }

  state.pollHandle = window.setTimeout(async () => {
    await refreshCampaigns();

    if (state.currentCampaign) {
      state.currentCampaign = await fetchJson(`/api/campaigns/${state.currentCampaign.id}`);
      renderCampaignList();
      renderWorkspace();
      schedulePoll();
    }
  }, 3000);
}

function stopPolling() {
  if (state.pollHandle) {
    window.clearTimeout(state.pollHandle);
    state.pollHandle = null;
  }
}

function openLightbox(src, caption) {
  elements.lightboxImage.src = src;
  elements.lightboxCaption.textContent = caption || '';
  elements.lightbox.showModal();
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    throw new Error(payload.error || `HTTP ${response.status}`);
  }

  return response.json();
}

function readString(formData, key) {
  const value = formData.get(key);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readRequiredString(formData, key) {
  const value = readString(formData, key);
  if (!value) {
    throw new Error(`${key} is required`);
  }
  return value;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeHtmlAttribute(value) {
  return escapeHtml(value ?? '');
}
