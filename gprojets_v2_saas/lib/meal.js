/**
 * lib/meal.js - Modèle et logique métier des indicateurs MEAL
 * (Monitoring, Evaluation, Accountability & Learning) pour G-Projets Mali
 */
const crypto = require('crypto');

const MEAL_LEVELS = ['ODD / Impact', 'Effet', 'Produit', 'Activité'];
const MEAL_STATUSES = ['En bonne voie', 'À risque', 'En retard', 'Atteint'];
const MEAL_FREQUENCIES = ['Mensuelle', 'Trimestrielle', 'Semestrielle', 'Annuelle', 'Ponctuelle'];

function shortId(prefix) {
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}_${Date.now()}_${rand}`;
}

function toNum(v, fallback = 0) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(String(v).replace(/[\s\u00a0]/g, '').replace(',', '.'));
  return isFinite(n) ? n : fallback;
}

function toStr(v, fallback = '') {
  if (v === null || v === undefined) return fallback;
  const s = String(v).trim();
  return s || fallback;
}

function todayIso() {
  return new Date().toISOString().split('T')[0];
}

function computeTauxAtteinte(currentValue, target) {
  const tgt = toNum(target, 0);
  const cur = toNum(currentValue, 0);
  if (tgt <= 0) return 0;
  const pct = (cur / tgt) * 100;
  if (!isFinite(pct) || pct < 0) return 0;
  return Number(pct.toFixed(1));
}

function inferMealStatus(tauxAtteinte, explicitStatus) {
  const pct = toNum(tauxAtteinte, 0);
  if (explicitStatus && MEAL_STATUSES.includes(explicitStatus)) {
    return explicitStatus;
  }
  if (pct >= 100) return 'Atteint';
  if (pct >= 60) return 'En bonne voie';
  if (pct >= 30) return 'À risque';
  return 'En retard';
}

function normalizeReading(raw, defaultAuthor = 'Suivi-Evaluation') {
  if (!raw || typeof raw !== 'object') return null;
  const val = toNum(raw.valeur !== undefined ? raw.valeur : raw.value, NaN);
  if (!isFinite(val)) return null;
  return {
    id: toStr(raw.id) || shortId('rel'),
    date: toStr(raw.date) || todayIso(),
    valeur: val,
    commentaire: toStr(raw.commentaire !== undefined ? raw.commentaire : raw.comment),
    auteur: toStr(raw.auteur !== undefined ? raw.auteur : raw.author) || defaultAuthor
  };
}

/**
 * Normalise un indicateur (existant ou nouveau) vers le schéma MEAL complet
 * tout en conservant les alias historiques (name, unit, current, lastUpdated, sdg, outputId, category).
 */
function normalizeIndicator(raw, index = 0) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = toStr(src.id) || shortId('ind');
  const code = toStr(src.code) || `Ind ${index + 1}.1`;
  const titre = toStr(src.titre !== undefined ? src.titre : src.name) || 'Indicateur sans titre';
  const unite = toStr(src.unite !== undefined ? src.unite : src.unit);
  const baseline = toNum(src.baseline, 0);
  const target = toNum(src.target, 0);

  const hasCurrent = src.currentValue !== undefined || src.current !== undefined;
  let currentValue = hasCurrent
    ? toNum(src.currentValue !== undefined ? src.currentValue : src.current, baseline)
    : baseline;

  const rawHistory = Array.isArray(src.historique) ? src.historique : [];
  const historique = rawHistory
    .map(r => normalizeReading(r))
    .filter(Boolean)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  if (!hasCurrent && historique.length > 0) {
    currentValue = historique[0].valeur;
  }

  const tauxAtteinte = computeTauxAtteinte(currentValue, target);
  const rawNiveau = toStr(src.niveau);
  const niveau = MEAL_LEVELS.includes(rawNiveau)
    ? rawNiveau
    : (/odd|impact/i.test(toStr(src.sdg)) && !src.outputId ? 'ODD / Impact' : 'Produit');

  const rawFreq = toStr(src.frequence);
  const frequence = MEAL_FREQUENCIES.includes(rawFreq) ? rawFreq : 'Trimestrielle';

  const rawStatut = toStr(src.statut);
  const statut = inferMealStatus(tauxAtteinte, MEAL_STATUSES.includes(rawStatut) ? rawStatut : null);

  const lastUpdated = toStr(src.lastUpdated) || (historique[0] ? historique[0].date : todayIso());

  return {
    id,
    code,
    titre,
    name: titre,
    niveau,
    unite,
    unit: unite,
    baseline,
    target,
    currentValue,
    current: currentValue,
    tauxAtteinte,
    statut,
    frequence,
    sourceVerification: toStr(src.sourceVerification),
    responsable: toStr(src.responsable),
    leconsApprises: toStr(src.leconsApprises),
    historique,
    // Champs hérités conservés pour compatibilité (rapports, filtres ODD, etc.)
    sdg: toStr(src.sdg) || 'Non spécifié',
    outputId: toStr(src.outputId) || 'Produit 1',
    category: toStr(src.category) || 'Général',
    lastUpdated
  };
}

function createIndicator(payload = {}, existingCount = 0, author = 'Suivi-Evaluation') {
  const titre = toStr(payload.titre !== undefined ? payload.titre : payload.name);
  if (!titre) {
    throw new Error('Le titre de l\'indicateur est requis.');
  }
  const target = toNum(payload.target, NaN);
  if (!isFinite(target) || target < 0) {
    throw new Error('La valeur cible (target) doit être un nombre positif ou nul.');
  }

  const baseline = toNum(payload.baseline, 0);
  const hasCur = payload.currentValue !== undefined && payload.currentValue !== ''
    || (payload.current !== undefined && payload.current !== '');
  const currentValue = hasCur
    ? toNum(payload.currentValue !== undefined ? payload.currentValue : payload.current, baseline)
    : baseline;

  const historique = Array.isArray(payload.historique)
    ? payload.historique.map(r => normalizeReading(r, author)).filter(Boolean)
    : [];

  if (historique.length === 0 && currentValue !== baseline) {
    historique.push(normalizeReading({
      date: todayIso(),
      valeur: currentValue,
      commentaire: toStr(payload.commentaire) || 'Mesure initiale enregistrée à la création',
      auteur: author
    }, author));
  }

  return normalizeIndicator({
    ...payload,
    id: shortId('ind'),
    code: toStr(payload.code) || `Ind ${existingCount + 1}.1`,
    titre,
    baseline,
    target,
    currentValue,
    historique,
    lastUpdated: todayIso()
  }, existingCount);
}

function updateIndicatorRecord(existing, payload = {}, author = 'Suivi-Evaluation') {
  const base = normalizeIndicator(existing);
  const next = { ...base };

  if (payload.code !== undefined) next.code = toStr(payload.code) || base.code;
  if (payload.titre !== undefined || payload.name !== undefined) {
    const t = toStr(payload.titre !== undefined ? payload.titre : payload.name);
    if (!t) throw new Error('Le titre de l\'indicateur ne peut pas être vide.');
    next.titre = t;
    next.name = t;
  }
  if (payload.niveau !== undefined && MEAL_LEVELS.includes(toStr(payload.niveau))) {
    next.niveau = toStr(payload.niveau);
  }
  if (payload.unite !== undefined || payload.unit !== undefined) {
    const u = toStr(payload.unite !== undefined ? payload.unite : payload.unit);
    next.unite = u;
    next.unit = u;
  }
  if (payload.baseline !== undefined) next.baseline = toNum(payload.baseline, base.baseline);
  if (payload.target !== undefined) next.target = Math.max(0, toNum(payload.target, base.target));
  if (payload.frequence !== undefined && MEAL_FREQUENCIES.includes(toStr(payload.frequence))) {
    next.frequence = toStr(payload.frequence);
  }
  if (payload.sourceVerification !== undefined) next.sourceVerification = toStr(payload.sourceVerification);
  if (payload.responsable !== undefined) next.responsable = toStr(payload.responsable);
  if (payload.leconsApprises !== undefined) next.leconsApprises = toStr(payload.leconsApprises);
  if (payload.sdg !== undefined) next.sdg = toStr(payload.sdg) || base.sdg;
  if (payload.outputId !== undefined) next.outputId = toStr(payload.outputId) || base.outputId;
  if (payload.category !== undefined) next.category = toStr(payload.category) || base.category;

  // Relevé daté optionnel dans payload.reading / payload.releve
  const rawReading = payload.reading || payload.releve;
  let addedReading = null;
  if (rawReading && typeof rawReading === 'object') {
    addedReading = normalizeReading(rawReading, author);
    if (!addedReading) throw new Error('Valeur numérique requise pour le relevé terrain.');
    next.historique = [addedReading, ...next.historique];
    next.currentValue = addedReading.valeur;
    next.current = addedReading.valeur;
    next.lastUpdated = addedReading.date;
  } else if (payload.currentValue !== undefined || payload.current !== undefined) {
    const val = toNum(payload.currentValue !== undefined ? payload.currentValue : payload.current, base.currentValue);
    next.currentValue = val;
    next.current = val;
    next.lastUpdated = todayIso();
  }

  next.tauxAtteinte = computeTauxAtteinte(next.currentValue, next.target);

  // Recalcul automatique du statut si non forcé explicitement (ou si payload.statut === 'AUTO')
  const explicitStatus = toStr(payload.statut);
  if (explicitStatus && explicitStatus !== 'AUTO' && MEAL_STATUSES.includes(explicitStatus)) {
    next.statut = explicitStatus;
  } else if (addedReading || payload.currentValue !== undefined || payload.current !== undefined || payload.target !== undefined) {
    next.statut = inferMealStatus(next.tauxAtteinte, null);
  }

  return { indicator: normalizeIndicator(next), reading: addedReading };
}

function summarizeMealIndicators(indicators = []) {
  const list = indicators.map((ind, i) => normalizeIndicator(ind, i));
  const byStatus = { 'Atteint': 0, 'En bonne voie': 0, 'À risque': 0, 'En retard': 0 };
  const byLevel = { 'ODD / Impact': 0, 'Effet': 0, 'Produit': 0, 'Activité': 0 };
  let sumTaux = 0;

  list.forEach(ind => {
    if (byStatus[ind.statut] !== undefined) byStatus[ind.statut]++;
    if (byLevel[ind.niveau] !== undefined) byLevel[ind.niveau]++;
    sumTaux += Math.min(100, Math.max(0, ind.tauxAtteinte));
  });

  return {
    total: list.length,
    averageTauxAtteinte: list.length > 0 ? Number((sumTaux / list.length).toFixed(1)) : 0,
    byStatus,
    byLevel
  };
}

module.exports = {
  MEAL_LEVELS,
  MEAL_STATUSES,
  MEAL_FREQUENCIES,
  computeTauxAtteinte,
  inferMealStatus,
  normalizeReading,
  normalizeIndicator,
  createIndicator,
  updateIndicatorRecord,
  summarizeMealIndicators
};
