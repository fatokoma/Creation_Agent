/**
 * server.js - G-PROJETS MALI SaaS
 * Multi-tenant + Auth JWT + Stripe ready + Gemini
 */
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();

const { registerUser, loginUser, authMiddleware, optionalAuth, updateUserPlan, findUserById, findUserByEmail } = require('./lib/auth');
const {
  getUserProjects,
  loadProjectData,
  updateProjectData,
  createProject,
  deleteProject,
  getOrCreateDefaultProject,
  getProjectMeta
} = require('./lib/projects');
const {
  PLANS,
  OPERATOR_CONTACT,
  normalizePlan,
  checkQuota,
  consumeQuota,
  createUpgradeRequest,
  approveUpgradeRequests,
  buildBillingSummary
} = require('./lib/monetization');
const {
  normalizeIndicator,
  createIndicator,
  updateIndicatorRecord,
  summarizeMealIndicators
} = require('./lib/meal');
const { buildExcelReport, buildWordReport } = require('./lib/exporter');

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

// Stripe (optionnel - activé si clé présente)
let stripe = null;
if (process.env.STRIPE_SECRET_KEY) {
  try {
    stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
    console.log('[Stripe] Configuré');
  } catch (e) {
    console.warn('[Stripe] Module non disponible');
  }
}

// Middleware
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

// ---------- AUTH ----------
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    const user = await registerUser({ email, password, name });
    // Créer automatiquement un projet démo pour le nouvel utilisateur
    const { meta } = createProject(user.id, { seedDemo: true });
    const login = await loginUser(email, password);
    res.json({
      ...login,
      defaultProjectId: meta.id
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await loginUser(email, password);
    res.json(result);
  } catch (err) {
    res.status(401).json({ error: err.message });
  }
});

app.get('/api/auth/me', authMiddleware, (req, res) => {
  res.json({ user: req.user });
});

// ---------- PROJECTS (multi-tenant) ----------
app.get('/api/projects', authMiddleware, (req, res) => {
  const projects = getUserProjects(req.user.id);
  res.json({ projects });
});

app.post('/api/projects', authMiddleware, (req, res) => {
  try {
    const existingProjects = getUserProjects(req.user.id);
    const quota = checkQuota(req.user, 'projects', { projectCount: existingProjects.length });
    if (!quota.allowed) {
      return res.status(402).json({
        error: quota.message,
        code: 'QUOTA_EXCEEDED',
        quota
      });
    }

    const { name, code, seedDemo } = req.body;
    const result = createProject(req.user.id, {
      name: name || 'Nouveau Projet',
      code: code || 'PROJ-' + Date.now().toString().slice(-6),
      seedDemo: seedDemo !== false
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects/:id', authMiddleware, (req, res) => {
  const meta = getProjectMeta(req.params.id);
  if (!meta || meta.user_id !== req.user.id) {
    return res.status(404).json({ error: 'Projet introuvable' });
  }
  const data = loadProjectData(req.params.id);
  if (!data) return res.status(404).json({ error: 'Données projet introuvables' });
  res.json({ meta, data });
});

app.put('/api/projects/:id', authMiddleware, (req, res) => {
  try {
    const data = updateProjectData(req.user.id, req.params.id, req.body);
    res.json({ status: 'success', data });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

app.delete('/api/projects/:id', authMiddleware, (req, res) => {
  const ok = deleteProject(req.user.id, req.params.id);
  if (!ok) return res.status(404).json({ error: 'Projet introuvable' });
  res.json({ status: 'deleted' });
});

// ---------- INDICATEURS MEAL (multi-tenant par projet) ----------
function loadOwnedProject(req, res) {
  const meta = getProjectMeta(req.params.id);
  if (!meta || meta.user_id !== req.user.id) {
    res.status(404).json({ error: 'Projet introuvable ou accès refusé' });
    return null;
  }
  const data = loadProjectData(req.params.id);
  if (!data) {
    res.status(404).json({ error: 'Données du projet introuvables' });
    return null;
  }
  if (!Array.isArray(data.indicators)) data.indicators = [];
  if (!Array.isArray(data.logs)) data.logs = [];
  return { meta, data };
}

app.get('/api/projects/:id/indicators', authMiddleware, (req, res) => {
  const ctx = loadOwnedProject(req, res);
  if (!ctx) return;
  const indicators = ctx.data.indicators.map((ind, i) => normalizeIndicator(ind, i));
  res.json({
    projectId: ctx.meta.id,
    indicators,
    stats: summarizeMealIndicators(indicators)
  });
});

app.post('/api/projects/:id/indicators', authMiddleware, (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const author = req.user.name || req.user.email;
    const indicator = createIndicator(req.body || {}, ctx.data.indicators.length, author);
    ctx.data.indicators.push(indicator);
    ctx.data.logs.unshift({
      id: 'log_' + Date.now(),
      timestamp: new Date().toISOString(),
      category: 'Suivi-Evaluation',
      text: `Indicateur MEAL créé : ${indicator.code} — ${indicator.titre} (cible : ${indicator.target} ${indicator.unite})`
    });
    updateProjectData(req.user.id, ctx.meta.id, ctx.data);
    const indicators = ctx.data.indicators.map((ind, i) => normalizeIndicator(ind, i));
    res.status(201).json({
      indicator,
      indicators,
      stats: summarizeMealIndicators(indicators)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/projects/:id/indicators/:indicatorId', authMiddleware, (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const idx = ctx.data.indicators.findIndex(i => i && i.id === req.params.indicatorId);
    if (idx === -1) return res.status(404).json({ error: 'Indicateur introuvable dans ce projet' });

    const author = req.user.name || req.user.email;
    const { indicator, reading } = updateIndicatorRecord(ctx.data.indicators[idx], req.body || {}, author);
    ctx.data.indicators[idx] = indicator;
    ctx.data.logs.unshift({
      id: 'log_' + Date.now(),
      timestamp: new Date().toISOString(),
      category: 'Suivi-Evaluation',
      text: reading
        ? `Relevé terrain MEAL (${reading.date}) sur ${indicator.code} : ${reading.valeur} ${indicator.unite} (${indicator.tauxAtteinte}% — ${indicator.statut})`
        : `Indicateur MEAL mis à jour : ${indicator.code} — ${indicator.titre} (${indicator.tauxAtteinte}% — ${indicator.statut})`
    });
    updateProjectData(req.user.id, ctx.meta.id, ctx.data);
    const indicators = ctx.data.indicators.map((ind, i) => normalizeIndicator(ind, i));
    res.json({
      indicator,
      reading,
      indicators,
      stats: summarizeMealIndicators(indicators)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/indicators/:indicatorId/readings', authMiddleware, (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const idx = ctx.data.indicators.findIndex(i => i && i.id === req.params.indicatorId);
    if (idx === -1) return res.status(404).json({ error: 'Indicateur introuvable dans ce projet' });

    const body = req.body || {};
    const author = req.user.name || req.user.email;
    const payload = {
      reading: {
        date: body.date,
        valeur: body.valeur !== undefined ? body.valeur : body.value,
        commentaire: body.commentaire !== undefined ? body.commentaire : body.comment,
        auteur: body.auteur || author
      }
    };
    if (body.leconsApprises !== undefined) payload.leconsApprises = body.leconsApprises;
    if (body.statut !== undefined) payload.statut = body.statut;

    const { indicator, reading } = updateIndicatorRecord(ctx.data.indicators[idx], payload, author);
    ctx.data.indicators[idx] = indicator;
    ctx.data.logs.unshift({
      id: 'log_' + Date.now(),
      timestamp: new Date().toISOString(),
      category: 'Suivi-Evaluation',
      text: `Relevé terrain MEAL (${reading.date}) sur ${indicator.code} : ${reading.valeur} ${indicator.unite} (${indicator.tauxAtteinte}% — ${indicator.statut})`
    });
    updateProjectData(req.user.id, ctx.meta.id, ctx.data);
    const indicators = ctx.data.indicators.map((ind, i) => normalizeIndicator(ind, i));
    res.status(201).json({
      indicator,
      reading,
      indicators,
      stats: summarizeMealIndicators(indicators)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/projects/:id/indicators/:indicatorId', authMiddleware, (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const idx = ctx.data.indicators.findIndex(i => i && i.id === req.params.indicatorId);
    if (idx === -1) return res.status(404).json({ error: 'Indicateur introuvable dans ce projet' });

    const [removed] = ctx.data.indicators.splice(idx, 1);
    ctx.data.logs.unshift({
      id: 'log_' + Date.now(),
      timestamp: new Date().toISOString(),
      category: 'Suivi-Evaluation',
      text: `Indicateur MEAL supprimé : ${removed.code || removed.id} — ${removed.titre || removed.name || ''}`
    });
    updateProjectData(req.user.id, ctx.meta.id, ctx.data);
    const indicators = ctx.data.indicators.map((ind, i) => normalizeIndicator(ind, i));
    res.json({
      status: 'deleted',
      indicatorId: req.params.indicatorId,
      indicators,
      stats: summarizeMealIndicators(indicators)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- EXPORTS OFFICIELS EXCEL (.xlsx) & WORD (.docx) ----------
app.get('/api/projects/:id/export/excel', authMiddleware, async (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const { buffer, filename, isFree } = await buildExcelReport(ctx.data, req.user);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Export-Watermark', isFree ? 'FREE' : 'OFFICIAL');
    res.send(buffer);
  } catch (err) {
    console.error('Erreur export Excel:', err);
    res.status(500).json({ error: 'Échec de la génération du rapport Excel : ' + err.message });
  }
});

app.get('/api/projects/:id/export/word', authMiddleware, async (req, res) => {
  try {
    const ctx = loadOwnedProject(req, res);
    if (!ctx) return;
    const { buffer, filename, isFree } = await buildWordReport(ctx.data, req.user);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Export-Watermark', isFree ? 'FREE' : 'OFFICIAL');
    res.send(buffer);
  } catch (err) {
    console.error('Erreur export Word:', err);
    res.status(500).json({ error: 'Échec de la génération du rapport Word : ' + err.message });
  }
});

// ---------- STATE (compatibilité + multi-tenant) ----------
// GET /api/state → retourne le projet par défaut de l'utilisateur connecté
// ou un projet démo si non connecté (pour ne pas casser l'UI existante)
app.get('/api/state', optionalAuth, (req, res) => {
  try {
    if (req.user) {
      const { meta, data } = getOrCreateDefaultProject(req.user.id);
      return res.json({
        ...data,
        _meta: { projectId: meta.id, userId: req.user.id, plan: req.user.plan }
      });
    }

    // Mode non authentifié : retourne les données démo pour ne pas casser le front actuel
    const { INITIAL_PROJECT_DATA } = require('./lib/projects');
    return res.json({
      ...JSON.parse(JSON.stringify(INITIAL_PROJECT_DATA)),
      _meta: { projectId: null, guest: true }
    });
  } catch (err) {
    console.error('Erreur /api/state:', err);
    res.status(500).json({ error: 'Erreur chargement état' });
  }
});

// POST /api/state → sauvegarde (nécessite auth + projectId)
app.post('/api/state', authMiddleware, (req, res) => {
  try {
    const projectId = req.body._meta?.projectId || req.query.projectId || req.headers['x-project-id'];
    if (!projectId) {
      // Fallback : projet par défaut
      const { meta } = getOrCreateDefaultProject(req.user.id);
      updateProjectData(req.user.id, meta.id, req.body);
      return res.json({ status: 'success', projectId: meta.id });
    }
    updateProjectData(req.user.id, projectId, req.body);
    res.json({ status: 'success', projectId });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// ---------- GEMINI (inchangé, protégé + quotas) ----------
app.post('/api/analyze-tdr', optionalAuth, async (req, res) => {
  const { tdrText, mode, fileBase64, mimeType } = req.body;

  // Vérification quota mensuel d'analyses/imports IA
  if (req.user) {
    const quota = checkQuota(req.user, 'ai_imports');
    if (!quota.allowed) {
      return res.status(402).json({
        error: quota.message,
        code: 'QUOTA_EXCEEDED',
        quota
      });
    }
  }

  // ---- Mode "project" (optionnel) : extraction complète d'un document projet ----
  if (mode === 'project') {
    if (!tdrText && !fileBase64) return res.status(400).json({ error: 'Texte ou fichier du document requis.' });
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return res.json({ error: 'apiKey_missing' });
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });
      const instructions = `
Tu es un expert en gestion de projets de développement au Mali (gestion axée sur les résultats, MEAL, AWP, ODD, IPSAS).
Analyse le document projet fourni (TDR, ProDoc, plan de travail, cadre logique, budget...) et extrais les données structurées.
Règles strictes :
- N'invente rien : si une rubrique est absente, renvoie une chaîne vide, 0 ou un tableau vide.
- Montants : nombres entiers sans séparateur, dans la devise du document (USD, EUR, XOF...). Dates au format AAAA-MM-JJ.
- project.budget : budget global total du projet. La somme des activities[].budget doit correspondre aux produits/composantes réels du document et ne pas dépasser project.budget (évite les doubles comptages entre totaux et sous-lignes).
- activities[].output : nom réel du produit ou de la composante du projet (ex. "Produit 1 : Irrigation résiliente").
- activities[].spent : UNIQUEMENT le montant déjà réellement dépensé/liquidé (0 si le document est prévisionnel / pas encore exécuté).
- indicators[] : extrais les indicateurs MEAL complets lorsque présents dans le document :
  * niveau ∈ "ODD / Impact", "Effet", "Produit", "Activité"
  * baseline (valeur de base), target (cible), currentValue (valeur réalisée si connue, sinon égale à baseline)
  * unite (ex. "%", "ménages", "ha", "personnes", "USD")
  * frequence ∈ "Mensuelle", "Trimestrielle", "Semestrielle", "Annuelle", "Ponctuelle" (si non précisé : "Trimestrielle")
  * sourceVerification (source de vérification / moyen de vérification), responsable (responsable de suivi), leconsApprises (si mentionné)
- financials[].status : "approved" UNIQUEMENT pour les dépenses réellement liquidées/décaissées/payées ; "pending" pour les lignes budgétaires prévisionnelles ou engagements non encore liquidés.
- quarter ∈ "Q1","Q2","Q3","Q4". status d'activité ∈ "todo","in_progress","done".

Réponds EXCLUSIVEMENT par un objet JSON valide (sans markdown) de la forme :
{
  "project": { "name": "", "code": "", "agency": "", "budget": 0, "currency": "USD", "startDate": "", "endDate": "", "sector": "" },
  "activities": [ { "code": "Act. 1.1", "title": "", "output": "Produit 1 : ...", "quarter": "Q1", "budget": 0, "spent": 0, "status": "todo", "assignedTo": "Programme" } ],
  "indicators": [ { "code": "Ind 1.1", "titre": "", "name": "", "niveau": "Produit", "baseline": 0, "target": 0, "currentValue": 0, "unite": "", "frequence": "Trimestrielle", "sourceVerification": "", "responsable": "", "leconsApprises": "", "sdg": "ODD x - ...", "category": "", "outputId": "Produit 1" } ],
  "financials": [ { "date": "", "description": "", "amount": 0, "activityCode": "", "type": "expense", "status": "pending" } ],
  "milestones": [ { "date": "", "title": "", "description": "", "type": "meeting|mission|audit|milestone" } ]
}
`;
      const parts = [{ text: instructions }];
      if (fileBase64) parts.push({ inlineData: { data: fileBase64, mimeType: mimeType || 'application/pdf' } });
      if (tdrText) parts.push({ text: 'Document à analyser :\n' + String(tdrText).slice(0, 200000) });

      const result = await model.generateContent(parts);
      let text = result.response.text().trim();
      text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed.indicators)) {
        parsed.indicators = parsed.indicators.map((ind, i) => normalizeIndicator(ind, i));
      }
      if (req.user) consumeQuota(req.user.id, 'ai_imports');
      return res.json(parsed);
    } catch (err) {
      console.error('Erreur API Gemini (Projet):', err);
      return res.status(500).json({ error: 'Échec de l\'extraction Gemini : ' + err.message });
    }
  }

  if (!tdrText) return res.status(400).json({ error: 'Le texte du TDR est requis.' });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.json({ error: 'apiKey_missing' });
  }

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

    const prompt = `
Tu es un expert en gestion de projets et de programmes de développement au Mali.
Analyse ce document de Termes de Référence (TDR) brut pour en extraire les informations requises.

Identifie d'abord la thématique sectorielle principale parmi ces choix uniques :
1. "Environnement & Énergie" (si cela concerne le soleil, l'électricité solaire, le climat, les arbres, etc.)
2. "Agriculture & Développement Rural" (si cela concerne l'élevage, la culture, l'irrigation, les coopératives rurales)
3. "Genre & Développement Social" (si cela concerne les groupements de femmes, la parité, l'égalité des sexes)
4. "Santé & Hygiène Communautaire" (si cela concerne l'eau potable, les dispensaires, l'hygiène, les cliniques)

Extrais également le titre synthétique de l'activité, le budget prévisionnel en USD (un entier uniquement), et le trimestre cible (uniquement "Q1", "Q2", "Q3" ou "Q4").
Rédige enfin une recommandation technique sectorielle courte (1 phrase d'expert).

Réponds EXCLUSIVEMENT sous la forme d'un objet JSON valide contenant exactement ces clés. Ne mets aucun texte avant ou après, pas de balise markdown, juste le JSON brut :
{
  "sector": "Secteur identifié",
  "title": "Titre synthétique",
  "budget": 15000,
  "quarter": "Qx",
  "recommendation": "Ta recommandation d'expert ici..."
}

TDR à analyser :
${tdrText}
`;

    const result = await model.generateContent(prompt);
    let text = result.response.text().trim();
    text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const jsonRes = JSON.parse(text);
    if (req.user) consumeQuota(req.user.id, 'ai_imports');
    return res.json(jsonRes);
  } catch (err) {
    console.error('Erreur API Gemini (TDR):', err);
    return res.status(500).json({ error: 'Échec de l\'appel API Gemini : ' + err.message });
  }
});

app.post('/api/chat', optionalAuth, async (req, res) => {
  const { message, history, currentSector } = req.body;
  if (!message) return res.status(400).json({ error: 'Le message de l\'utilisateur est requis.' });

  // Vérification quota journalier de messages d'agents
  if (req.user) {
    const quota = checkQuota(req.user, 'agent_messages');
    if (!quota.allowed) {
      return res.status(429).json({
        error: quota.message,
        code: 'QUOTA_EXCEEDED',
        quota
      });
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.json({ error: 'apiKey_missing' });

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

    const prompt = `
Tu es une équipe de coordination multi-agents de la GESTION DES PROJETS ET PROGRAMME DU MALI.
Les agents de l'équipe sont :
- PM : Chef de projet, coordonnateur général axé sur la gestion par résultats (avatar: 👔).
- ME : Spécialiste Suivi-Évaluation et statistiques de terrain (avatar: 📊).
- PROG : Chargé de programme et d'assurance qualité du plan de travail annuel AWP (avatar: 📋).
- ACCT : Comptable certifié IPSAS (avatar: 🧮).
- FIN : Analyste financier (budget global, Delivery Rate, rapport CDR) (avatar: 📈).
- SPEC : Expert technique sectoriel de l'équipe (son domaine actuel est: ${currentSector || 'Développement Local'}, avatar: 🧬).

L'utilisateur (Directeur National) a envoyé ce message dans le canal : "${message}"

Historique récent du chat :
${JSON.stringify((history || []).slice(-6))}

Simule un échange de messages de coordination interactif et croisé entre ces agents pour répondre à l'utilisateur. 
Chaque agent qui intervient doit s'exprimer brièvement (2 à 3 phrases maximum sous un angle professionnel propre à son rôle). Tout le monde n'est pas obligé de parler, mais au moins 3 agents pertinents doivent intervenir, se répondant mutuellement et aboutissant à une conclusion claire par le PM.

Si l'utilisateur demande une "réunion", un "alignement" ou une "discussion inter-agents", fais-les dialoguer sur le démarrage des activités du trimestre.
Si l'utilisateur demande un "bilan financier" ou parle d'argent, fais intervenir en priorité FIN, ACCT et PM.
Si l'utilisateur demande des "statistiques" ou des "données", fais intervenir ME et PROG.

Réponds EXCLUSIVEMENT sous la forme d'un tableau JSON valide d'objets représentants chaque étape du dialogue. Ne mets aucun texte d'introduction, pas de balise markdown, juste le JSON brut :
[
  {
    "agent": "PM ou ME ou PROG ou ACCT ou FIN ou SPEC",
    "thought": "La réflexion stratégique interne de l'agent en 1 phrase",
    "message": "Le message adressé dans le canal de discussion"
  }
]
`;

    const result = await model.generateContent(prompt);
    let text = result.response.text().trim();
    text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const jsonRes = JSON.parse(text);
    if (req.user) consumeQuota(req.user.id, 'agent_messages');
    return res.json(jsonRes);
  } catch (err) {
    console.error('Erreur API Gemini (Chat):', err);
    return res.status(500).json({ error: 'Échec de la simulation IA : ' + err.message });
  }
});

// ---------- STRIPE (prêt à activer) ----------
app.post('/api/billing/create-checkout-session', authMiddleware, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe non configuré' });

  const { plan } = req.body; // 'pro' | 'organisation'
  const priceId = plan === 'organisation'
    ? process.env.STRIPE_PRICE_ORG
    : process.env.STRIPE_PRICE_PRO;

  if (!priceId) return res.status(400).json({ error: 'Prix Stripe non configuré' });

  try {
    let customerId = req.user.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: req.user.email,
        metadata: { userId: req.user.id }
      });
      customerId = customer.id;
      updateUserPlan(req.user.id, req.user.plan, req.user.subscription_status, customerId);
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${process.env.FRONTEND_URL || 'https://gprojets.org'}/?billing=success`,
      cancel_url: `${process.env.FRONTEND_URL || 'https://gprojets.org'}/?billing=cancel`,
      metadata: { userId: req.user.id, plan }
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe checkout error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/billing/create-portal-session', authMiddleware, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe non configuré' });
  if (!req.user.stripe_customer_id) {
    return res.status(400).json({ error: 'Aucun abonnement trouvé' });
  }

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: req.user.stripe_customer_id,
      return_url: process.env.FRONTEND_URL || 'https://gprojets.org'
    });
    res.json({ url: session.url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Webhook Stripe (raw body nécessaire)
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe) return res.status(503).send('Stripe not configured');

  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const userId = session.metadata?.userId;
        const plan = session.metadata?.plan || 'pro';
        if (userId) {
          updateUserPlan(userId, plan, 'active', session.customer);
          console.log(`[Stripe] User ${userId} upgraded to ${plan}`);
        }
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        // On peut enrichir plus tard avec lookup par customer_id
        console.log(`[Stripe] Subscription ${sub.id} → ${sub.status}`);
        break;
      }
      case 'invoice.payment_failed': {
        console.log('[Stripe] Payment failed');
        break;
      }
    }
  } catch (err) {
    console.error('Webhook handler error:', err);
  }

  res.json({ received: true });
});

// ---------- MONÉTISATION, QUOTAS & LICENCES (MARCHÉ MALIEN) ----------
app.get('/api/billing/status', authMiddleware, (req, res) => {
  try {
    const projectCount = getUserProjects(req.user.id).length;
    const summary = buildBillingSummary(req.user, projectCount);
    res.json(summary);
  } catch (err) {
    console.error('Erreur /api/billing/status:', err);
    res.status(500).json({ error: 'Impossible de charger le statut de facturation.' });
  }
});

app.post('/api/billing/request-upgrade', authMiddleware, (req, res) => {
  try {
    const requestRecord = createUpgradeRequest(req.user, req.body || {});
    const projectCount = getUserProjects(req.user.id).length;
    res.status(201).json({
      status: 'PENDING_VERIFICATION',
      message: `Demande d'activation ${requestRecord.targetPlan} enregistrée. MAÏDJOUR CONSULTING (${OPERATOR_CONTACT.phone} / ${OPERATOR_CONTACT.email}) procédera à la vérification et à l'activation.`,
      request: requestRecord,
      billing: buildBillingSummary(req.user, projectCount)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/billing/admin/activate', authMiddleware, (req, res) => {
  try {
    const adminEmail = (process.env.ADMIN_EMAIL || OPERATOR_CONTACT.email).trim().toLowerCase();
    if (!req.user || String(req.user.email || '').trim().toLowerCase() !== adminEmail) {
      return res.status(403).json({ error: 'Accès refusé : droits administrateur requis.' });
    }

    const { userId, email, targetPlan, plan, requestId } = req.body || {};
    const rawPlan = String(targetPlan || plan || '').trim().toUpperCase();
    if (!PLANS[rawPlan]) {
      return res.status(400).json({ error: 'Plan invalide. Valeurs autorisées : FREE, PRO, ENTERPRISE.' });
    }
    const normalizedPlan = normalizePlan(rawPlan);

    const targetUser = userId
      ? findUserById(userId)
      : (email ? findUserByEmail(email) : null);
    if (!targetUser) {
      return res.status(404).json({ error: 'Compte utilisateur cible introuvable (indiquez userId ou email).' });
    }

    const updatedUser = updateUserPlan(targetUser.id, normalizedPlan, 'active');
    const approvedRequests = approveUpgradeRequests({
      requestId,
      userId: targetUser.id,
      targetPlan: normalizedPlan,
      approvedBy: req.user.email
    });

    console.log(`[Billing Admin] ${req.user.email} a activé le plan ${normalizedPlan} pour ${targetUser.email}`);
    res.json({
      status: 'activated',
      plan: normalizedPlan,
      user: updatedUser,
      approvedRequests
    });
  } catch (err) {
    console.error('Erreur /api/billing/admin/activate:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- HEALTH ----------
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '2.0.0-saas',
    multiTenant: true,
    stripe: !!stripe,
    gemini: !!process.env.GEMINI_API_KEY,
    time: new Date().toISOString()
  });
});

// ---------- START ----------
function startServer(port) {
  const server = app.listen(port, () => {
    console.log('================================================================');
    console.log('🚀 G-PROJETS MALI SaaS v2 démarré !');
    console.log(`👉 URL : http://localhost:${port}`);
    console.log(`📁 Données : ${path.join(__dirname, 'data')}`);
    console.log(`🔐 Auth JWT : activée`);
    console.log(`💳 Stripe : ${stripe ? 'CONFIGURÉ' : 'non configuré'}`);
    console.log(`🤖 Gemini : ${process.env.GEMINI_API_KEY ? 'CONFIGURÉ' : 'non configuré'}`);
    console.log('================================================================');
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`[Port Occupé] Tentative sur le port ${port + 1}...`);
      startServer(port + 1);
    } else {
      console.error('Erreur critique :', err);
    }
  });
}

startServer(PORT);
