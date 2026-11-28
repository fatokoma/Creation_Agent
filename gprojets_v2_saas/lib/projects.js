/**
 * projects.js - Gestion multi-tenant des projets
 * Chaque utilisateur a ses propres projets isolés
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
function uuidv4() { return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'); }

const PROJECTS_DIR = path.join(__dirname, '..', 'data', 'projects');
const INDEX_PATH = path.join(PROJECTS_DIR, 'index.json');

const INITIAL_PROJECT_DATA = {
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
  emails: [],
  calendar: [],
  documents: [],
  logs: []
};

function ensureDirs() {
  if (!fs.existsSync(PROJECTS_DIR)) {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  }
  if (!fs.existsSync(INDEX_PATH)) {
    fs.writeFileSync(INDEX_PATH, JSON.stringify({ projects: [] }, null, 2));
  }
}

function loadIndex() {
  ensureDirs();
  try {
    return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
  } catch (e) {
    return { projects: [] };
  }
}

function saveIndex(index) {
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2));
}

function projectPath(projectId) {
  return path.join(PROJECTS_DIR, `${projectId}.json`);
}

function getUserProjects(userId) {
  const index = loadIndex();
  return index.projects.filter(p => p.user_id === userId);
}

function getProjectMeta(projectId) {
  const index = loadIndex();
  return index.projects.find(p => p.id === projectId);
}

function loadProjectData(projectId) {
  const file = projectPath(projectId);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function saveProjectData(projectId, data) {
  ensureDirs();
  fs.writeFileSync(projectPath(projectId), JSON.stringify(data, null, 2));
}

function createProject(userId, options = {}) {
  ensureDirs();
  const id = uuidv4();
  const now = new Date().toISOString();

  const meta = {
    id,
    user_id: userId,
    name: options.name || INITIAL_PROJECT_DATA.project.name,
    code: options.code || INITIAL_PROJECT_DATA.project.code,
    created_at: now,
    updated_at: now
  };

  // Seed with demo data or empty structure
  const data = options.seedDemo !== false
    ? JSON.parse(JSON.stringify(INITIAL_PROJECT_DATA))
    : {
        project: {
          name: meta.name,
          code: meta.code,
          agency: options.agency || '',
          budget: options.budget || 0,
          currency: 'USD',
          startDate: options.startDate || now.split('T')[0],
          endDate: options.endDate || '',
          specialist: {
            sector: 'Non initialisé',
            title: 'Spécialiste Sectoriel',
            avatar: '🧬',
            color: '#64748b',
            bio: 'Cet agent s\'adapte automatiquement à votre projet après analyse des TDR.'
          }
        },
        activities: [],
        indicators: [],
        financials: [],
        emails: [],
        calendar: [],
        documents: [],
        logs: []
      };

  if (options.name) data.project.name = options.name;
  if (options.code) data.project.code = options.code;

  const index = loadIndex();
  index.projects.push(meta);
  saveIndex(index);
  saveProjectData(id, data);

  return { meta, data };
}

function deleteProject(userId, projectId) {
  const index = loadIndex();
  const meta = index.projects.find(p => p.id === projectId && p.user_id === userId);
  if (!meta) return false;

  index.projects = index.projects.filter(p => p.id !== projectId);
  saveIndex(index);

  const file = projectPath(projectId);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  return true;
}

function updateProjectData(userId, projectId, data) {
  const meta = getProjectMeta(projectId);
  if (!meta || meta.user_id !== userId) {
    throw new Error('Projet introuvable ou accès refusé');
  }
  data.project = data.project || {};
  meta.name = data.project.name || meta.name;
  meta.code = data.project.code || meta.code;
  meta.updated_at = new Date().toISOString();

  const index = loadIndex();
  const idx = index.projects.findIndex(p => p.id === projectId);
  if (idx !== -1) index.projects[idx] = meta;
  saveIndex(index);
  saveProjectData(projectId, data);
  return data;
}

function getOrCreateDefaultProject(userId) {
  const projects = getUserProjects(userId);
  if (projects.length > 0) {
    const meta = projects[0];
    const data = loadProjectData(meta.id);
    return { meta, data: data || INITIAL_PROJECT_DATA };
  }
  return createProject(userId, { seedDemo: true });
}

module.exports = {
  getUserProjects,
  getProjectMeta,
  loadProjectData,
  saveProjectData,
  createProject,
  deleteProject,
  updateProjectData,
  getOrCreateDefaultProject,
  INITIAL_PROJECT_DATA
};
