/**
 * lib/monetization.js - Monétisation, quotas d'usage et demandes de licence (G-Projets Mali)
 * Opéré par MAÏDJOUR CONSULTING (Bamako, Mali)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BILLING_PATH = path.join(__dirname, '..', 'data', 'billing.json');

const OPERATOR_CONTACT = {
  company: 'MAÏDJOUR CONSULTING',
  location: 'Bamako, Mali',
  email: 'atokomabarry@gmail.com',
  phone: '+223 74 70 54 75',
  website: 'https://www.gprojets.org'
};

const PAYMENT_METHODS = {
  ORANGE_MONEY: { id: 'ORANGE_MONEY', label: 'Orange Money', category: 'mobile', hint: 'Transfert Orange Money au +223 74 70 54 75 (MAÏDJOUR CONSULTING)' },
  MOOV_MONEY: { id: 'MOOV_MONEY', label: 'Moov Money', category: 'mobile', hint: 'Transfert Moov Money au +223 74 70 54 75 (MAÏDJOUR CONSULTING)' },
  PROFORMA: { id: 'PROFORMA', label: 'Facture Proforma', category: 'administrative', hint: 'Émission d\'une facture proforma officielle par MAÏDJOUR CONSULTING' },
  PURCHASE_ORDER: { id: 'PURCHASE_ORDER', label: 'Bon de commande', category: 'administrative', hint: 'Traitement sur bon de commande administratif au nom de MAÏDJOUR CONSULTING' },
  BANK_TRANSFER: { id: 'BANK_TRANSFER', label: 'Virement bancaire', category: 'administrative', hint: 'RIB transmis par MAÏDJOUR CONSULTING pour règlement par virement' }
};

const BILLING_CYCLES = ['MONTHLY', 'QUARTERLY', 'ANNUAL'];
const BILLING_CYCLE_LABELS = {
  MONTHLY: 'Mensuel',
  QUARTERLY: 'Trimestriel',
  ANNUAL: 'Annuel'
};

const PLANS = {
  FREE: {
    id: 'FREE',
    name: 'Découverte',
    tagline: 'Gratuit — idéal pour évaluer G-Projets Mali',
    priceMonthlyFcfa: 0,
    priceQuarterlyFcfa: 0,
    priceAnnualFcfa: 0,
    priceLabel: 'Gratuit',
    watermark: true,
    limits: {
      maxProjects: 1,
      maxAiImportsPerMonth: 2,
      maxAgentMessagesPerDay: 10
    },
    features: [
      '1 projet maximum',
      '2 analyses / imports IA par mois',
      '10 messages d\'agents par jour',
      'Filigrane sur les exports PDF / rapports'
    ]
  },
  PRO: {
    id: 'PRO',
    name: 'Consultant & PME Pro',
    tagline: 'Pour consultants indépendants, bureaux d\'études et PME',
    priceMonthlyFcfa: 25000,
    priceQuarterlyFcfa: 70000,
    priceAnnualFcfa: 240000,
    priceLabel: '25 000 FCFA/mois • 70 000 FCFA/trim. • 240 000 FCFA/an',
    watermark: false,
    limits: {
      maxProjects: 10,
      maxAiImportsPerMonth: 50,
      maxAgentMessagesPerDay: 200
    },
    features: [
      'Jusqu\'à 10 projets actifs',
      '50 analyses / imports IA par mois',
      '200 messages d\'agents par jour',
      'Exports complets sans filigrane'
    ]
  },
  ENTERPRISE: {
    id: 'ENTERPRISE',
    name: 'ONG / Projet / Institution',
    tagline: 'Pour ONG, unités de gestion de projet, ministères et bailleurs',
    priceMonthlyFcfa: 120000,
    priceQuarterlyFcfa: 330000,
    priceAnnualFcfa: 1200000,
    priceLabel: '120 000 FCFA/mois • 330 000 FCFA/trim. • 1 200 000 FCFA/an',
    watermark: false,
    limits: {
      maxProjects: 100,
      maxAiImportsPerMonth: 500,
      maxAgentMessagesPerDay: 2000
    },
    features: [
      'Jusqu\'à 100 projets actifs',
      '500 analyses / imports IA par mois',
      '2 000 messages d\'agents par jour',
      'Exports complets sans filigrane & Facturation institutionnelle'
    ]
  }
};

function calculatePlanPrice(plan, cycle = 'ANNUAL') {
  const planCfg = getPlanConfig(plan);
  const c = BILLING_CYCLES.includes(String(cycle || '').toUpperCase())
    ? String(cycle).toUpperCase()
    : 'ANNUAL';
  const monthly = Number(planCfg.priceMonthlyFcfa) || 0;
  let amountFcfa = 0;
  let standardAmountFcfa = 0;
  if (c === 'MONTHLY') {
    amountFcfa = monthly;
    standardAmountFcfa = monthly;
  } else if (c === 'QUARTERLY') {
    amountFcfa = Number(planCfg.priceQuarterlyFcfa) || (monthly * 3);
    standardAmountFcfa = monthly * 3;
  } else {
    amountFcfa = Number(planCfg.priceAnnualFcfa) || (monthly * 12);
    standardAmountFcfa = monthly * 12;
  }
  const savingsFcfa = Math.max(0, standardAmountFcfa - amountFcfa);
  return {
    plan: planCfg.id,
    billingCycle: c,
    billingCycleLabel: BILLING_CYCLE_LABELS[c],
    amountFcfa,
    standardAmountFcfa,
    savingsFcfa
  };
}

function uuidv4() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function getCurrentMonthKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function getCurrentDayKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizePlan(plan) {
  const raw = String(plan || '').trim().toUpperCase();
  if (raw === 'PRO') return 'PRO';
  if (raw === 'ENTERPRISE' || raw === 'ORGANISATION' || raw === 'ORGANIZATION' || raw === 'ORG') return 'ENTERPRISE';
  return 'FREE';
}

function getPlanConfig(plan) {
  return PLANS[normalizePlan(plan)] || PLANS.FREE;
}

function ensureBillingFile() {
  const dir = path.dirname(BILLING_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(BILLING_PATH)) {
    fs.writeFileSync(BILLING_PATH, JSON.stringify({ usage: {}, requests: [] }, null, 2));
  }
}

function loadBillingDb() {
  ensureBillingFile();
  try {
    const parsed = JSON.parse(fs.readFileSync(BILLING_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return { usage: {}, requests: [] };
    if (!parsed.usage || typeof parsed.usage !== 'object') parsed.usage = {};
    if (!Array.isArray(parsed.requests)) parsed.requests = [];
    return parsed;
  } catch (e) {
    return { usage: {}, requests: [] };
  }
}

function saveBillingDb(db) {
  ensureBillingFile();
  fs.writeFileSync(BILLING_PATH, JSON.stringify(db, null, 2));
}

function getUserUsage(userId, now = new Date()) {
  const monthKey = getCurrentMonthKey(now);
  const dayKey = getCurrentDayKey(now);
  if (!userId) {
    return { monthKey, dayKey, aiImportsThisMonth: 0, agentMessagesToday: 0 };
  }
  const db = loadBillingDb();
  const entry = db.usage[userId] || {};
  const monthly = (entry.monthly && entry.monthly[monthKey]) || {};
  const daily = (entry.daily && entry.daily[dayKey]) || {};
  return {
    monthKey,
    dayKey,
    aiImportsThisMonth: Number(monthly.ai_imports) || 0,
    agentMessagesToday: Number(daily.agent_messages) || 0
  };
}

/**
 * Vérifie si un utilisateur peut consommer une ressource selon son plan actif.
 * @param {object} user - objet utilisateur (id, plan, ...)
 * @param {'projects'|'ai_imports'|'agent_messages'} quotaType
 * @param {object} [context] - ex: { projectCount: number }
 */
function checkQuota(user, quotaType, context = {}) {
  const planConfig = getPlanConfig(user && user.plan);
  const usage = getUserUsage(user && user.id);

  if (quotaType === 'projects') {
    const used = Number(context.projectCount) || 0;
    const limit = planConfig.limits.maxProjects;
    const allowed = used < limit;
    return {
      allowed,
      plan: planConfig.id,
      planName: planConfig.name,
      quotaType,
      period: 'TOTAL',
      used,
      limit,
      remaining: Math.max(0, limit - used),
      message: allowed
        ? null
        : `Quota de projets atteint (${used}/${limit}) pour votre plan ${planConfig.name} (${planConfig.id}). Passez au plan Pro ou Entreprise pour créer davantage de projets.`
    };
  }

  if (quotaType === 'ai_imports') {
    const used = usage.aiImportsThisMonth;
    const limit = planConfig.limits.maxAiImportsPerMonth;
    const allowed = used < limit;
    return {
      allowed,
      plan: planConfig.id,
      planName: planConfig.name,
      quotaType,
      period: usage.monthKey,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      message: allowed
        ? null
        : `Quota mensuel d'analyses/imports IA atteint (${used}/${limit} pour ${usage.monthKey}) sur le plan ${planConfig.name}. Passez au plan Pro ou demandez une facture proforma.`
    };
  }

  if (quotaType === 'agent_messages') {
    const used = usage.agentMessagesToday;
    const limit = planConfig.limits.maxAgentMessagesPerDay;
    const allowed = used < limit;
    return {
      allowed,
      plan: planConfig.id,
      planName: planConfig.name,
      quotaType,
      period: usage.dayKey,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      message: allowed
        ? null
        : `Quota journalier de messages d'agents atteint (${used}/${limit} aujourd'hui) sur le plan ${planConfig.name}. Passez au plan Pro ou revenez demain.`
    };
  }

  return {
    allowed: true,
    plan: planConfig.id,
    planName: planConfig.name,
    quotaType,
    period: 'UNKNOWN',
    used: 0,
    limit: 0,
    remaining: 0,
    message: null
  };
}

/**
 * Incrémente la consommation persistée d'un utilisateur pour la période courante.
 * @param {string} userId
 * @param {'ai_imports'|'agent_messages'} quotaType
 * @param {number} [amount=1]
 */
function consumeQuota(userId, quotaType, amount = 1, now = new Date()) {
  if (!userId) return null;
  const inc = Math.max(1, Number(amount) || 1);
  const monthKey = getCurrentMonthKey(now);
  const dayKey = getCurrentDayKey(now);
  const db = loadBillingDb();

  if (!db.usage[userId]) db.usage[userId] = { monthly: {}, daily: {} };
  const entry = db.usage[userId];
  if (!entry.monthly) entry.monthly = {};
  if (!entry.daily) entry.daily = {};

  if (quotaType === 'ai_imports') {
    if (!entry.monthly[monthKey]) entry.monthly[monthKey] = { ai_imports: 0 };
    entry.monthly[monthKey].ai_imports = (Number(entry.monthly[monthKey].ai_imports) || 0) + inc;
  } else if (quotaType === 'agent_messages') {
    if (!entry.daily[dayKey]) entry.daily[dayKey] = { agent_messages: 0 };
    entry.daily[dayKey].agent_messages = (Number(entry.daily[dayKey].agent_messages) || 0) + inc;
  }

  entry.updated_at = now.toISOString();
  saveBillingDb(db);
  return getUserUsage(userId, now);
}

function createUpgradeRequest(user, payload = {}) {
  const targetPlan = normalizePlan(payload.targetPlan);
  if (targetPlan !== 'PRO' && targetPlan !== 'ENTERPRISE') {
    throw new Error('Plan cible invalide. Choisissez PRO ou ENTERPRISE.');
  }

  const billingCycle = String(payload.billingCycle || 'ANNUAL').trim().toUpperCase();
  if (!BILLING_CYCLES.includes(billingCycle)) {
    throw new Error('Cycle de facturation invalide (MONTHLY, QUARTERLY ou ANNUAL).');
  }

  const paymentMethod = String(payload.paymentMethod || '').trim().toUpperCase();
  if (!PAYMENT_METHODS[paymentMethod]) {
    throw new Error('Mode de paiement invalide (ORANGE_MONEY, MOOV_MONEY, PROFORMA, PURCHASE_ORDER ou BANK_TRANSFER).');
  }

  const organizationName = String(payload.organizationName || '').trim();
  const contactPhone = String(payload.contactPhone || '').trim();
  const paymentReference = String(payload.paymentReference || '').trim();
  const notes = String(payload.notes || '').trim();

  if (!organizationName) {
    throw new Error('Le nom de votre organisation, ONG, projet ou cabinet est requis.');
  }

  const pricing = calculatePlanPrice(targetPlan, billingCycle);
  const now = new Date().toISOString();
  const reqRecord = {
    id: 'req_' + uuidv4().slice(0, 12),
    userId: user.id,
    userEmail: user.email,
    userName: user.name || user.email,
    currentPlan: normalizePlan(user.plan),
    targetPlan,
    billingCycle: pricing.billingCycle,
    billingCycleLabel: pricing.billingCycleLabel,
    amountFcfa: pricing.amountFcfa,
    savingsFcfa: pricing.savingsFcfa,
    currency: 'FCFA',
    paymentMethod,
    paymentMethodLabel: PAYMENT_METHODS[paymentMethod].label,
    organizationName,
    contactPhone,
    paymentReference,
    notes,
    status: 'PENDING_VERIFICATION',
    created_at: now,
    updated_at: now
  };

  const db = loadBillingDb();
  db.requests.unshift(reqRecord);
  saveBillingDb(db);
  return reqRecord;
}

function approveUpgradeRequests({ requestId, userId, targetPlan, approvedBy }) {
  const db = loadBillingDb();
  const now = new Date().toISOString();
  const updated = [];

  db.requests.forEach(r => {
    const matchById = requestId && r.id === requestId;
    const matchByUser = !requestId && userId && r.userId === userId && r.status === 'PENDING_VERIFICATION'
      && (!targetPlan || r.targetPlan === normalizePlan(targetPlan));
    if (matchById || matchByUser) {
      r.status = 'APPROVED';
      r.approvedBy = approvedBy || OPERATOR_CONTACT.email;
      r.approvedAt = now;
      r.updated_at = now;
      updated.push(r);
    }
  });

  if (updated.length > 0) saveBillingDb(db);
  return updated;
}

function getUserRequests(userId) {
  if (!userId) return [];
  const db = loadBillingDb();
  return db.requests.filter(r => r.userId === userId);
}

function buildBillingSummary(user, projectCount = 0, options = {}) {
  const planConfig = getPlanConfig(user && user.plan);
  const usage = getUserUsage(user && user.id);
  const allUserRequests = getUserRequests(user && user.id);
  const pendingRequests = allUserRequests.filter(r => r.status === 'PENDING_VERIFICATION');
  const adminEmail = (options.adminEmail || process.env.ADMIN_EMAIL || OPERATOR_CONTACT.email).toLowerCase();
  const isAdmin = !!(user && user.email && user.email.toLowerCase() === adminEmail);

  return {
    plan: planConfig.id,
    planName: planConfig.name,
    status: (user && user.subscription_status) || 'active',
    stripe_customer_id: (user && user.stripe_customer_id) || null,
    watermark: planConfig.watermark,
    limits: { ...planConfig.limits },
    usage: {
      projects: Number(projectCount) || 0,
      aiImportsThisMonth: usage.aiImportsThisMonth,
      agentMessagesToday: usage.agentMessagesToday,
      monthKey: usage.monthKey,
      dayKey: usage.dayKey
    },
    pendingRequests,
    recentRequests: allUserRequests.slice(0, 5),
    plans: PLANS,
    paymentMethods: PAYMENT_METHODS,
    contact: OPERATOR_CONTACT,
    isAdmin
  };
}

module.exports = {
  PLANS,
  PAYMENT_METHODS,
  BILLING_CYCLES,
  BILLING_CYCLE_LABELS,
  OPERATOR_CONTACT,
  normalizePlan,
  getPlanConfig,
  calculatePlanPrice,
  getCurrentMonthKey,
  getCurrentDayKey,
  getUserUsage,
  checkQuota,
  consumeQuota,
  createUpgradeRequest,
  approveUpgradeRequests,
  getUserRequests,
  buildBillingSummary
};
