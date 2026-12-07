/**
 * db.js
 * Couche de données de l'application multi-agents GESTION DES PROJETS ET PROGRAMME DU MALI.
 *
 * Mode SaaS : l'état du projet actif est chargé depuis le serveur (JWT) et
 * chaque écriture est synchronisée vers l'API (PUT /api/projects/:id, repli POST /api/state).
 * Les getters restent synchrones : ils lisent un cache mémoire (window.STATE_CACHE)
 * alimenté par initDatabase().
 *
 * Mode démo hors-ligne (optionnel, si l'utilisateur le choisit explicitement) :
 * données PATEDD stockées dans le LocalStorage, comme dans la version précédente.
 */

const DB_KEY = 'pnud_multiagent_db_state';
const TOKEN_KEY = 'gprojets_token';
const ACTIVE_PROJECT_KEY = 'gprojets_active_project';
const OFFLINE_DEMO_KEY = 'gprojets_offline_demo';

// Données de démonstration PATEDD (utilisées UNIQUEMENT en mode démo hors-ligne)
const INITIAL_DATA = {
    project: {
        name: "Projet d'Appui à la Transition Énergétique et au Développement Durable (PATEDD)",
        code: "00123456",
        agency: "GESTION DES PROJETS ET PROGRAMME DU MALI / Ministère de l'Énergie",
        budget: 500000,
        currency: "USD",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        specialist: {
            sector: "Non initialisé",
            title: "Spécialiste Sectoriel",
            avatar: "🧬",
            color: "#64748b",
            bio: "Cet agent s'adapte automatiquement à votre projet après analyse des TDR via API externe."
        }
    },
    activities: [
        { id: "act_1_1", code: "Act. 1.1", title: "Installation de mini-réseaux solaires dans 5 communes pilotes", output: "Produit 1 : Énergie Propre", status: "in_progress", quarter: "Q1", budget: 150000, spent: 120000, assignedTo: "Programme" },
        { id: "act_1_2", code: "Act. 1.2", title: "Formation technique de 20 électriciens communautaires (50% femmes)", output: "Produit 1 : Énergie Propre", status: "done", quarter: "Q1", budget: 30000, spent: 28500, assignedTo: "Programme" },
        { id: "act_2_1", code: "Act. 2.1", title: "Mise en place d'une ligne de micro-crédits pour l'entrepreneuriat vert", output: "Produit 2 : Inclusion Financière", status: "in_progress", quarter: "Q2", budget: 200000, spent: 85000, assignedTo: "Finances" },
        { id: "act_2_2", code: "Act. 2.2", title: "Accompagnement et structuration de 10 coopératives agricoles durables", output: "Produit 2 : Inclusion Financière", status: "todo", quarter: "Q3", budget: 60000, spent: 0, assignedTo: "Programme" },
        { id: "act_3_1", code: "Act. 3.1", title: "Évaluation finale d'impact social et environnemental du projet", output: "Produit 3 : Suivi & Gouvernance", status: "todo", quarter: "Q4", budget: 40000, spent: 0, assignedTo: "Suivi-Evaluation" }
    ],
    indicators: [
        { id: "ind_1", code: "Ind 1.1", name: "Taux d'accès à l'électricité renouvelable dans les communes pilotes", baseline: 5, target: 45, current: 28, unit: "%", outputId: "Produit 1", sdg: "ODD 7 - Énergie Propre", category: "Énergie", lastUpdated: "2026-06-15" },
        { id: "ind_2", code: "Ind 1.2", name: "Nombre de jeunes techniciens certifiés en installation solaire", baseline: 0, target: 20, current: 20, unit: "personnes", outputId: "Produit 1", sdg: "ODD 8 - Travail Décent", category: "Éducation", lastUpdated: "2026-04-02" },
        { id: "ind_3", code: "Ind 2.1", name: "Volume cumulé des micro-financements octroyés aux micro-entreprises vertes", baseline: 0, target: 150000, current: 75000, unit: "USD", outputId: "Produit 2", sdg: "ODD 1 - Pas de Pauvreté", category: "Finance", lastUpdated: "2026-07-10" },
        { id: "ind_4", code: "Ind 2.2", name: "Pourcentage de femmes membres des comités de gestion des coopératives", baseline: 12, target: 40, current: 30, unit: "%", outputId: "Produit 2", sdg: "ODD 5 - Égalité des Sexes", category: "Genre", lastUpdated: "2026-07-20" }
    ],
    financials: [
        { id: "tx_1", date: "2026-01-20", activityId: "act_1_1", description: "Achat de panneaux photovoltaïques et batteries - Lot 1", amount: 80000, type: "expense", status: "approved", loggedBy: "Comptable" },
        { id: "tx_2", date: "2026-02-14", activityId: "act_1_1", description: "Frais logistiques de transport de matériel solaire vers les communes", amount: 40000, type: "expense", status: "approved", loggedBy: "Comptable" },
        { id: "tx_3", date: "2026-03-01", activityId: "act_1_2", description: "Paiement du cabinet de formation en électricité photovoltaïque", amount: 22000, type: "expense", status: "approved", loggedBy: "Comptable" },
        { id: "tx_4", date: "2026-03-25", activityId: "act_1_2", description: "Achat de kits d'outillage pour les électriciens certifiés", amount: 6500, type: "expense", status: "approved", loggedBy: "Comptable" },
        { id: "tx_5", date: "2026-05-10", activityId: "act_2_1", description: "Première tranche du fonds de garantie de micro-crédits de la banque locale", amount: 85000, type: "expense", status: "approved", loggedBy: "Comptable" },
        { id: "tx_6", date: "2026-07-15", activityId: "act_2_1", description: "Frais d'évaluation technique préalable des demandes de crédit", amount: 1200, type: "expense", status: "pending", loggedBy: "Comptable" }
    ],
    emails: [
        { id: "mail_1", date: "2026-07-15T09:12:00Z", from: "Chef de Projet", to: "Agent Financier", subject: "Revue budgétaire du Q2 et préparation du Comité de Pilotage", content: "Bonjour, nous devons consolider les chiffres du Q2. Pouvez-vous préparer le rapport financier global et le taux de livraison ? Merci.", read: true },
        { id: "mail_2", date: "2026-07-16T14:35:00Z", from: "Agent Suivi-Évaluation", to: "Chef de Projet", subject: "Retard potentiel de collecte des données - Indicateur 2.2 (Coopératives)", content: "Bonjour, les données de terrain concernant le pourcentage de femmes dans la gestion des coopératives n'ont pas été entièrement reçues pour la zone Nord. Je propose d'organiser une mission de collecte d'urgence.", read: true },
        { id: "mail_3", date: "2026-07-20T10:00:00Z", from: "Agent Financier", to: "Chef de Projet", subject: "Bilan Provisoire Q2 - Delivery Rate stable", content: "Bonjour. J'ai calculé le Delivery Rate pour le Q2. Nous sommes à environ 46.7% d'exécution financière du budget annuel total engagé. Les détails sont disponibles dans la base de données.", read: false }
    ],
    calendar: [
        { id: "cal_1", date: "2026-07-25", title: "Comité de Pilotage Semestriel", description: "Présentation des résultats aux ministères et bailleurs de fonds.", type: "meeting" },
        { id: "cal_2", date: "2026-08-05", title: "Mission d'évaluation technique de terrain", description: "Visite de contrôle des installations solaires par l'Agent M&E.", type: "mission" },
        { id: "cal_3", date: "2026-08-20", title: "Audit Financier Annuel Obligatoire", description: "Contrôle des pièces comptables et conformité de la GESTION DES PROJETS ET PROGRAMME DU MALI.", type: "audit" }
    ],
    documents: [
        { id: "doc_1", date: "2026-01-10", name: "Prodoc_PATEDD_Signe.pdf", type: "Prodoc", size: "2.4 MB", uploadedBy: "Chef de Projet" },
        { id: "doc_2", date: "2026-02-15", name: "TDR_Formation_Electriciens_V3.pdf", type: "TDR", size: "450 KB", uploadedBy: "Programme" }
    ],
    logs: [
        { id: "log_1", timestamp: "2026-07-21T18:00:00Z", category: "SYSTEM", text: "Base de données initialisée avec succès dans le LocalStorage." },
        { id: "log_2", timestamp: "2026-07-21T18:05:00Z", category: "Chef de Projet", text: "Vérification de la conformité du plan de travail annuel avec le Prodoc." }
    ]
};

// Structure vide (affichée tant qu'aucun projet serveur n'est chargé)
function emptyState() {
    return {
        project: {
            name: "Aucun projet chargé",
            code: "—",
            agency: "",
            budget: 0,
            currency: "USD",
            startDate: "",
            endDate: "",
            specialist: {
                sector: "Non initialisé",
                title: "Spécialiste Sectoriel",
                avatar: "🧬",
                color: "#64748b",
                bio: "Cet agent s'adapte automatiquement à votre projet après analyse des TDR."
            }
        },
        activities: [], indicators: [], financials: [], emails: [], calendar: [], documents: [], logs: []
    };
}

const MEAL_LEVELS_CLIENT = ['ODD / Impact', 'Effet', 'Produit', 'Activité'];
const MEAL_STATUSES_CLIENT = ['En bonne voie', 'À risque', 'En retard', 'Atteint'];
const MEAL_FREQUENCIES_CLIENT = ['Mensuelle', 'Trimestrielle', 'Semestrielle', 'Annuelle', 'Ponctuelle'];

function computeMealTaux(currentValue, target) {
    const tgt = Number(target) || 0;
    const cur = Number(currentValue) || 0;
    if (tgt <= 0) return 0;
    const pct = (cur / tgt) * 100;
    return isFinite(pct) && pct >= 0 ? Number(pct.toFixed(1)) : 0;
}

function inferMealStatusClient(tauxAtteinte, explicitStatus) {
    if (explicitStatus && MEAL_STATUSES_CLIENT.includes(explicitStatus)) return explicitStatus;
    if (tauxAtteinte >= 100) return 'Atteint';
    if (tauxAtteinte >= 60) return 'En bonne voie';
    if (tauxAtteinte >= 30) return 'À risque';
    return 'En retard';
}

function normalizeMealIndicator(raw, index = 0) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const titre = String(src.titre !== undefined ? src.titre : (src.name || '')).trim() || 'Indicateur sans titre';
    const unite = String(src.unite !== undefined ? src.unite : (src.unit || '')).trim();
    const baseline = Number(src.baseline) || 0;
    const target = Number(src.target) || 0;
    const hasCur = src.currentValue !== undefined || src.current !== undefined;
    const currentValue = hasCur ? (Number(src.currentValue !== undefined ? src.currentValue : src.current) || 0) : baseline;
    const tauxAtteinte = computeMealTaux(currentValue, target);
    const niveau = MEAL_LEVELS_CLIENT.includes(src.niveau)
        ? src.niveau
        : (/odd|impact/i.test(String(src.sdg || '')) && !src.outputId ? 'ODD / Impact' : 'Produit');
    const frequence = MEAL_FREQUENCIES_CLIENT.includes(src.frequence) ? src.frequence : 'Trimestrielle';
    const statut = inferMealStatusClient(tauxAtteinte, MEAL_STATUSES_CLIENT.includes(src.statut) ? src.statut : null);
    const historique = Array.isArray(src.historique)
        ? src.historique.filter(r => r && typeof r === 'object').map(r => ({
            id: r.id || ('rel_' + Date.now()),
            date: r.date || new Date().toISOString().split('T')[0],
            valeur: Number(r.valeur !== undefined ? r.valeur : r.value) || 0,
            commentaire: String(r.commentaire !== undefined ? r.commentaire : (r.comment || '')).trim(),
            auteur: String(r.auteur || r.author || 'Suivi-Evaluation').trim()
        })).sort((a, b) => String(b.date).localeCompare(String(a.date)))
        : [];
    const lastUpdated = src.lastUpdated || (historique[0] ? historique[0].date : new Date().toISOString().split('T')[0]);
    return {
        id: src.id || ('ind_' + Date.now() + '_' + index),
        code: String(src.code || `Ind ${index + 1}.1`).trim(),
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
        sourceVerification: String(src.sourceVerification || '').trim(),
        responsable: String(src.responsable || '').trim(),
        leconsApprises: String(src.leconsApprises || '').trim(),
        historique,
        sdg: String(src.sdg || 'Non spécifié').trim(),
        outputId: String(src.outputId || 'Produit 1').trim(),
        category: String(src.category || 'Général').trim(),
        lastUpdated
    };
}

// Garantit que toutes les collections attendues par l'UI existent et que les montants sont numériques
function normalizeState(data) {
    const base = emptyState();
    const s = Object.assign({}, base, data || {});
    s.project = Object.assign({}, base.project, s.project || {});
    s.project.budget = Number(s.project.budget) || 0;
    s.project.currency = s.project.currency || 'USD';
    s.project.specialist = Object.assign({}, base.project.specialist, s.project.specialist || {});
    ['activities', 'indicators', 'financials', 'emails', 'calendar', 'documents', 'logs'].forEach(k => {
        if (!Array.isArray(s[k])) s[k] = [];
    });
    s.activities.forEach(a => {
        if (!a) return;
        a.budget = Number(a.budget) || 0;
        a.spent = Number(a.spent) || 0;
    });
    s.financials.forEach(f => {
        if (!f) return;
        f.amount = Number(f.amount) || 0;
    });
    s.indicators = s.indicators.filter(Boolean).map((ind, idx) => normalizeMealIndicator(ind, idx));
    return s;
}

// Calcul financier consolidé et cohérent (Dashboard, graphique produits, rapports)
function computeFinancialSummary(state) {
    const s = state || emptyState();
    const activities = Array.isArray(s.activities) ? s.activities : [];
    const financials = Array.isArray(s.financials) ? s.financials : [];
    const currency = (s.project && s.project.currency) || 'USD';

    // Dépenses réellement liquidées / approuvées (exclut les provisions et lignes en attente)
    const approvedExpenses = financials.filter(tx =>
        tx &&
        tx.status === 'approved' &&
        (tx.type === 'expense' || !tx.type)
    );

    const activityIds = new Set(activities.map(a => a.id));
    const txByActivity = {};
    let unlinkedApprovedSpent = 0;

    approvedExpenses.forEach(tx => {
        const amt = Number(tx.amount) || 0;
        if (tx.activityId && activityIds.has(tx.activityId)) {
            txByActivity[tx.activityId] = (txByActivity[tx.activityId] || 0) + amt;
        } else {
            unlinkedApprovedSpent += amt;
        }
    });

    let activitiesSpent = 0;
    let activitiesBudget = 0;
    const activityEffectiveSpent = {};

    activities.forEach(a => {
        const b = Number(a.budget) || 0;
        const directSpent = Number(a.spent) || 0;
        const txSpent = txByActivity[a.id] || 0;
        const effSpent = txSpent > 0 ? Math.max(txSpent, directSpent) : directSpent;
        activityEffectiveSpent[a.id] = effSpent;
        activitiesSpent += effSpent;
        activitiesBudget += b;
    });

    const totalSpent = activitiesSpent + unlinkedApprovedSpent;
    const projectBudget = Number(s.project && s.project.budget) || 0;
    const budgetGlobal = projectBudget > 0 ? projectBudget : activitiesBudget;
    const deliveryRateNum = budgetGlobal > 0 ? (totalSpent / budgetGlobal) * 100 : 0;

    return {
        currency,
        projectBudget,
        budgetGlobal,
        activitiesBudget,
        activitiesSpent,
        unlinkedApprovedSpent,
        totalSpent,
        remainingBudget: budgetGlobal - totalSpent,
        activityEffectiveSpent,
        deliveryRateNum,
        deliveryRate: deliveryRateNum.toFixed(1)
    };
}

// --- Variables globales (compatibilité avec app.js) ---
window.USE_BACKEND = false;      // true dès que le serveur répond (active Gemini via /api/*)
window.STATE_CACHE = null;       // état du projet actif
window.CURRENT_USER = null;
window.CURRENT_PROJECT_ID = null;
window.USER_PROJECTS = [];

// ======================================================================
//  Client API (auth + projets) — exposé sur window.GPROJETS_API
// ======================================================================
function getToken() { return localStorage.getItem(TOKEN_KEY); }
function isOfflineDemo() { return localStorage.getItem(OFFLINE_DEMO_KEY) === '1'; }
function isAuthenticated() { return !!(getToken() && window.CURRENT_USER); }

async function apiFetch(url, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    const token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(url, Object.assign({}, options, { headers }));
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (res.status === 401 && token) {
        // Token expiré / invalide → on purge la session
        localStorage.removeItem(TOKEN_KEY);
        window.CURRENT_USER = null;
    }
    if (!res.ok) {
        const err = new Error((body && body.error) || ('HTTP ' + res.status));
        err.status = res.status;
        err.code = body && body.code;
        err.quota = body && body.quota;
        throw err;
    }
    return body;
}

async function login(email, password) {
    const data = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.removeItem(OFFLINE_DEMO_KEY);
    localStorage.removeItem(ACTIVE_PROJECT_KEY);
    window.CURRENT_USER = data.user;
    return data;
}

async function register(name, email, password) {
    const data = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) });
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.removeItem(OFFLINE_DEMO_KEY);
    if (data.defaultProjectId) localStorage.setItem(ACTIVE_PROJECT_KEY, data.defaultProjectId);
    window.CURRENT_USER = data.user;
    return data;
}

async function logout() {
    await flushPendingSave();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ACTIVE_PROJECT_KEY);
    localStorage.removeItem(OFFLINE_DEMO_KEY);
    window.CURRENT_USER = null;
    window.CURRENT_PROJECT_ID = null;
    window.STATE_CACHE = null;
}

async function listProjects() {
    const data = await apiFetch('/api/projects');
    window.USER_PROJECTS = data.projects || [];
    return window.USER_PROJECTS;
}

async function createProject({ name, code, seedDemo }) {
    const data = await apiFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name, code, seedDemo: !!seedDemo })
    });
    return data.meta;
}

async function deleteProject(projectId) {
    return apiFetch('/api/projects/' + encodeURIComponent(projectId), { method: 'DELETE' });
}

async function loadProject(projectId) {
    const data = await apiFetch('/api/projects/' + encodeURIComponent(projectId));
    window.CURRENT_PROJECT_ID = data.meta.id;
    localStorage.setItem(ACTIVE_PROJECT_KEY, data.meta.id);
    window.STATE_CACHE = normalizeState(data.data);
    return window.STATE_CACHE;
}

async function switchProject(projectId) {
    await flushPendingSave();
    localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
}

async function getBillingStatus() {
    const data = await apiFetch('/api/billing/status');
    window.BILLING_STATUS = data;
    return data;
}

async function requestUpgrade(payload) {
    const data = await apiFetch('/api/billing/request-upgrade', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
    if (data && data.billing) window.BILLING_STATUS = data.billing;
    return data;
}

// --- API REST Indicateurs MEAL (avec repli local en mode démo hors-ligne) ---
async function createMealIndicator(payload) {
    if (isAuthenticated() && window.CURRENT_PROJECT_ID) {
        await flushPendingSave();
        setSyncStatus('saving');
        const res = await apiFetch('/api/projects/' + encodeURIComponent(window.CURRENT_PROJECT_ID) + '/indicators', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        const state = getDbState();
        state.indicators = (res.indicators || []).map((ind, idx) => normalizeMealIndicator(ind, idx));
        window.STATE_CACHE = state;
        setSyncStatus('saved');
        return res.indicator;
    }
    const state = getDbState();
    const ind = normalizeMealIndicator({
        ...payload,
        id: 'ind_' + Date.now(),
        code: payload.code || `Ind ${state.indicators.length + 1}.1`,
        lastUpdated: new Date().toISOString().split('T')[0]
    }, state.indicators.length);
    state.indicators.push(ind);
    saveDbState(state);
    logEvent('Suivi-Evaluation', `Indicateur MEAL créé : ${ind.code} — ${ind.titre}`);
    return ind;
}

async function updateMealIndicator(indicatorId, payload) {
    if (isAuthenticated() && window.CURRENT_PROJECT_ID) {
        await flushPendingSave();
        setSyncStatus('saving');
        const res = await apiFetch(
            '/api/projects/' + encodeURIComponent(window.CURRENT_PROJECT_ID) + '/indicators/' + encodeURIComponent(indicatorId),
            { method: 'PUT', body: JSON.stringify(payload) }
        );
        const state = getDbState();
        state.indicators = (res.indicators || []).map((ind, idx) => normalizeMealIndicator(ind, idx));
        window.STATE_CACHE = state;
        setSyncStatus('saved');
        return res.indicator;
    }
    const state = getDbState();
    const idx = state.indicators.findIndex(i => i.id === indicatorId);
    if (idx === -1) throw new Error('Indicateur introuvable');
    const merged = Object.assign({}, state.indicators[idx], payload);
    if (payload.statut === 'AUTO') delete merged.statut;
    state.indicators[idx] = normalizeMealIndicator(merged, idx);
    saveDbState(state);
    logEvent('Suivi-Evaluation', `Indicateur MEAL mis à jour : ${state.indicators[idx].code}`);
    return state.indicators[idx];
}

async function addMealReading(indicatorId, payload) {
    if (isAuthenticated() && window.CURRENT_PROJECT_ID) {
        await flushPendingSave();
        setSyncStatus('saving');
        const res = await apiFetch(
            '/api/projects/' + encodeURIComponent(window.CURRENT_PROJECT_ID) + '/indicators/' + encodeURIComponent(indicatorId) + '/readings',
            { method: 'POST', body: JSON.stringify(payload) }
        );
        const state = getDbState();
        state.indicators = (res.indicators || []).map((ind, idx) => normalizeMealIndicator(ind, idx));
        window.STATE_CACHE = state;
        setSyncStatus('saved');
        return res.indicator;
    }
    const state = getDbState();
    const idx = state.indicators.findIndex(i => i.id === indicatorId);
    if (idx === -1) throw new Error('Indicateur introuvable');
    const ind = normalizeMealIndicator(state.indicators[idx], idx);
    const val = Number(payload.valeur !== undefined ? payload.valeur : payload.value) || 0;
    const date = payload.date || new Date().toISOString().split('T')[0];
    ind.historique.unshift({
        id: 'rel_' + Date.now(),
        date,
        valeur: val,
        commentaire: String(payload.commentaire || '').trim(),
        auteur: 'Suivi-Evaluation'
    });
    ind.currentValue = val;
    ind.current = val;
    ind.lastUpdated = date;
    if (payload.leconsApprises !== undefined) ind.leconsApprises = String(payload.leconsApprises).trim();
    ind.tauxAtteinte = computeMealTaux(val, ind.target);
    ind.statut = inferMealStatusClient(ind.tauxAtteinte, payload.statut && payload.statut !== 'AUTO' ? payload.statut : null);
    state.indicators[idx] = ind;
    saveDbState(state);
    logEvent('Suivi-Evaluation', `Relevé terrain MEAL (${date}) sur ${ind.code} : ${val} ${ind.unite} (${ind.tauxAtteinte}%)`);
    return ind;
}

async function deleteMealIndicator(indicatorId) {
    if (isAuthenticated() && window.CURRENT_PROJECT_ID) {
        await flushPendingSave();
        setSyncStatus('saving');
        const res = await apiFetch(
            '/api/projects/' + encodeURIComponent(window.CURRENT_PROJECT_ID) + '/indicators/' + encodeURIComponent(indicatorId),
            { method: 'DELETE' }
        );
        const state = getDbState();
        state.indicators = (res.indicators || []).map((ind, idx) => normalizeMealIndicator(ind, idx));
        window.STATE_CACHE = state;
        setSyncStatus('saved');
        return true;
    }
    const state = getDbState();
    state.indicators = state.indicators.filter(i => i.id !== indicatorId);
    saveDbState(state);
    logEvent('Suivi-Evaluation', `Indicateur MEAL supprimé (${indicatorId})`);
    return true;
}

// ======================================================================
//  Synchronisation serveur (écritures regroupées / debounce)
// ======================================================================
let saveTimer = null;
let saveInFlight = Promise.resolve();

function setSyncStatus(status) {
    window.dispatchEvent(new CustomEvent('db-sync-status', { detail: status }));
}

function pushStateToServer(keepalive = false) {
    if (!isAuthenticated() || !window.STATE_CACHE) return Promise.resolve();
    const state = JSON.parse(JSON.stringify(window.STATE_CACHE));
    const projectId = window.CURRENT_PROJECT_ID;
    const url = projectId ? '/api/projects/' + encodeURIComponent(projectId) : '/api/state';
    const method = projectId ? 'PUT' : 'POST';
    // Synchroniser aussi le cache local de métadonnées (nom / code dans le sélecteur)
    if (projectId && Array.isArray(window.USER_PROJECTS)) {
        const meta = window.USER_PROJECTS.find(p => p.id === projectId);
        if (meta && state.project) {
            if (state.project.name) meta.name = state.project.name;
            if (state.project.code) meta.code = state.project.code;
        }
    }
    setSyncStatus('saving');
    saveInFlight = saveInFlight.then(() =>
        fetch(url, {
            method,
            keepalive,
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getToken() },
            body: JSON.stringify(state)
        }).then(res => {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            setSyncStatus('saved');
        }).catch(err => {
            console.error('[DB] Échec de la synchronisation serveur:', err);
            setSyncStatus('error');
        })
    );
    return saveInFlight;
}

function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; pushStateToServer(); }, 400);
}

function flushPendingSave() {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        return pushStateToServer();
    }
    return saveInFlight;
}

// Ne pas perdre les dernières modifications à la fermeture de l'onglet
window.addEventListener('pagehide', () => {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        pushStateToServer(true);
    }
});

// ======================================================================
//  API publique historique (window.UNDP_DB) — signatures inchangées
// ======================================================================

// Initialisation : vérifie la session JWT et charge le projet actif depuis le serveur.
// Retourne une Promise résolue avec { authenticated, user, projects, projectId }.
async function initDatabase() {
    // 1. Le serveur est-il joignable ?
    try {
        const health = await fetch('/api/health');
        window.USE_BACKEND = health.ok;
    } catch (e) {
        window.USE_BACKEND = false;
    }

    // 2. Session JWT
    const token = getToken();
    if (window.USE_BACKEND && token) {
        try {
            const me = await apiFetch('/api/auth/me');
            window.CURRENT_USER = me.user;

            const projects = await listProjects();
            if (projects.length === 0) {
                // Aucun projet : état vide, l'UI proposera d'en créer un
                window.CURRENT_PROJECT_ID = null;
                window.STATE_CACHE = emptyState();
                return { authenticated: true, user: me.user, projects, projectId: null };
            }

            const stored = localStorage.getItem(ACTIVE_PROJECT_KEY);
            const target = projects.find(p => p.id === stored) || projects[0];
            await loadProject(target.id);
            console.log('[DB] Projet chargé depuis le serveur :', target.name);
            return { authenticated: true, user: me.user, projects, projectId: target.id };
        } catch (err) {
            console.warn('[DB] Session invalide :', err.message);
            localStorage.removeItem(TOKEN_KEY);
            window.CURRENT_USER = null;
        }
    }

    // 3. Mode démo hors-ligne explicitement choisi
    if (isOfflineDemo()) {
        if (!localStorage.getItem(DB_KEY)) {
            localStorage.setItem(DB_KEY, JSON.stringify(INITIAL_DATA));
        }
        try {
            window.STATE_CACHE = normalizeState(JSON.parse(localStorage.getItem(DB_KEY)));
        } catch (e) {
            window.STATE_CACHE = normalizeState(JSON.parse(JSON.stringify(INITIAL_DATA)));
        }
        return { authenticated: false, offlineDemo: true, user: null, projects: [], projectId: null };
    }

    // 4. Non authentifié : aucune donnée fictive
    window.STATE_CACHE = emptyState();
    return { authenticated: false, user: null, projects: [], projectId: null };
}

// Réinitialisation : remplace le contenu du projet actif par le jeu de démonstration.
// Retourne une Promise (attendre avant un éventuel location.reload()).
async function resetDatabase() {
    const fresh = JSON.parse(JSON.stringify(INITIAL_DATA));
    if (isAuthenticated() && window.CURRENT_PROJECT_ID) {
        // Conserver l'identité du projet (nom / code) côté serveur
        const current = window.STATE_CACHE || emptyState();
        fresh.project.name = current.project.name || fresh.project.name;
        fresh.project.code = current.project.code || fresh.project.code;
        fresh.logs = [];
        window.STATE_CACHE = normalizeState(fresh);
        logEvent("SYSTEM", "Projet réinitialisé avec le jeu de données de démonstration.");
        await flushPendingSave();
        return;
    }
    window.STATE_CACHE = normalizeState(fresh);
    localStorage.setItem(DB_KEY, JSON.stringify(window.STATE_CACHE));
    logEvent("SYSTEM", "Base de données réinitialisée aux valeurs d'usine de la GESTION DES PROJETS ET PROGRAMME DU MALI.");
}

// Lecture globale de l'état (synchrone, depuis le cache)
function getDbState() {
    if (!window.STATE_CACHE) window.STATE_CACHE = emptyState();
    return window.STATE_CACHE;
}

// Sauvegarde globale de l'état
function saveDbState(state) {
    window.STATE_CACHE = normalizeState(state);
    if (isAuthenticated()) {
        scheduleSave();
    } else if (isOfflineDemo()) {
        localStorage.setItem(DB_KEY, JSON.stringify(window.STATE_CACHE));
    }
    // Non connecté et pas en démo : rien n'est persisté
}

// Ajouter une ligne de log
function logEvent(category, text) {
    const state = getDbState();
    const newLog = {
        id: "log_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
        timestamp: new Date().toISOString(),
        category: category,
        text: text
    };
    state.logs.unshift(newLog);
    // Garder seulement les 200 derniers logs
    if (state.logs.length > 200) {
        state.logs = state.logs.slice(0, 200);
    }
    saveDbState(state);

    // Dispatch d'un événement global pour l'UI
    window.dispatchEvent(new CustomEvent('db-log-added', { detail: newLog }));
}

// --- Fonctions utilitaires CRUD pour l'application ---

// Activités
function getActivities() {
    return getDbState().activities;
}

function updateActivity(activityId, updates) {
    const state = getDbState();
    const index = state.activities.findIndex(a => a.id === activityId);
    if (index !== -1) {
        state.activities[index] = { ...state.activities[index], ...updates };
        saveDbState(state);
        logEvent("DATABASE", `Activité ${state.activities[index].code} mise à jour par l'agent.`);
        return state.activities[index];
    }
    return null;
}

function addActivity(activity) {
    const state = getDbState();
    const newActivity = {
        id: "act_" + Date.now(),
        code: `Act. ${state.activities.length + 1}`,
        status: "todo",
        spent: 0,
        ...activity
    };
    state.activities.push(newActivity);
    saveDbState(state);
    logEvent("DATABASE", `Nouvelle activité créée : ${newActivity.code} - ${newActivity.title}`);
    return newActivity;
}

// Indicateurs
function getIndicators() {
    return getDbState().indicators;
}

function updateIndicator(indicatorId, value, agentName = "Suivi-Evaluation") {
    const state = getDbState();
    const index = state.indicators.findIndex(i => i.id === indicatorId);
    if (index !== -1) {
        const ind = normalizeMealIndicator(state.indicators[index], index);
        const oldVal = ind.currentValue;
        const nextVal = Number(value);
        const today = new Date().toISOString().split('T')[0];
        ind.current = nextVal;
        ind.currentValue = nextVal;
        ind.lastUpdated = today;
        ind.tauxAtteinte = computeMealTaux(nextVal, ind.target);
        ind.statut = inferMealStatusClient(ind.tauxAtteinte, null);
        ind.historique.unshift({
            id: 'rel_' + Date.now(),
            date: today,
            valeur: nextVal,
            commentaire: `Mise à jour rapide (${agentName})`,
            auteur: agentName
        });
        state.indicators[index] = ind;
        saveDbState(state);
        logEvent(agentName, `Indicateur ${ind.code} mis à jour : ${oldVal} ${ind.unite} -> ${nextVal} ${ind.unite} (${ind.tauxAtteinte}%)`);
        return ind;
    }
    return null;
}

// Finances
function getTransactions() {
    return getDbState().financials;
}

function addTransaction(tx) {
    const state = getDbState();
    const newTx = {
        id: "tx_" + Date.now(),
        date: new Date().toISOString().split('T')[0],
        status: "approved",
        ...tx
    };
    state.financials.push(newTx);

    // Mettre à jour automatiquement le "spent" de l'activité liée si approuvé
    if (newTx.status === "approved" && newTx.activityId) {
        const actIndex = state.activities.findIndex(a => a.id === newTx.activityId);
        if (actIndex !== -1) {
            state.activities[actIndex].spent += Number(newTx.amount);
        }
    }

    saveDbState(state);
    logEvent("Comptable", `Transaction financière enregistrée : ${newTx.description} (${newTx.amount} USD)`);
    return newTx;
}

// Emails
function getEmails() {
    return getDbState().emails;
}

function sendEmail(email) {
    const state = getDbState();
    const newEmail = {
        id: "mail_" + Date.now(),
        date: new Date().toISOString(),
        read: false,
        ...email
    };
    state.emails.unshift(newEmail);
    saveDbState(state);
    logEvent(newEmail.from, `E-mail envoyé à ${newEmail.to} : "${newEmail.subject}"`);
    return newEmail;
}

// Calendrier
function getCalendarEvents() {
    return getDbState().calendar;
}

function addCalendarEvent(event) {
    const state = getDbState();
    const newEvent = {
        id: "cal_" + Date.now(),
        ...event
    };
    state.calendar.push(newEvent);
    saveDbState(state);
    logEvent("Gestion de Projet", `Événement planifié : ${newEvent.title} le ${newEvent.date}`);
    return newEvent;
}

// Documents
function getDocuments() {
    return getDbState().documents;
}

function addDocument(doc) {
    const state = getDbState();
    const newDoc = {
        id: "doc_" + Date.now(),
        date: new Date().toISOString().split('T')[0],
        ...doc
    };
    state.documents.unshift(newDoc);
    saveDbState(state);
    logEvent("SYSTEM", `Document déposé : ${newDoc.name} (${newDoc.size})`);
    return newDoc;
}

// Spécialiste Sectoriel
function getSpecialistAgent() {
    return getDbState().project.specialist;
}

function updateSpecialistAgent(updates) {
    const state = getDbState();
    state.project.specialist = { ...state.project.specialist, ...updates };
    saveDbState(state);
    logEvent("SYSTEM", `Profil de l'Agent Spécialiste Dynamique mis à jour : ${state.project.specialist.title}`);
    return state.project.specialist;
}

// Exportation des fonctions sur l'objet window pour les rendre disponibles globalement
window.UNDP_DB = {
    initDatabase,
    resetDatabase,
    getDbState,
    saveDbState,
    logEvent,
    getActivities,
    updateActivity,
    addActivity,
    getIndicators,
    updateIndicator,
    getTransactions,
    addTransaction,
    getEmails,
    sendEmail,
    getCalendarEvents,
    addCalendarEvent,
    getDocuments,
    addDocument,
    getSpecialistAgent,
    updateSpecialistAgent
};

// Client SaaS (auth / multi-projets / appels IA authentifiés)
window.GPROJETS_API = {
    apiFetch,
    getToken,
    isAuthenticated,
    isOfflineDemo,
    enableOfflineDemo: () => localStorage.setItem(OFFLINE_DEMO_KEY, '1'),
    login,
    register,
    logout,
    listProjects,
    createProject,
    deleteProject,
    loadProject,
    switchProject,
    flushPendingSave,
    computeFinancialSummary,
    getBillingStatus,
    requestUpgrade,
    normalizeMealIndicator,
    createMealIndicator,
    updateMealIndicator,
    addMealReading,
    deleteMealIndicator
};
