/**
 * app.js
 * Contrôleur d'interface utilisateur et orchestrateur de l'application multi-agents GESTION DES PROJETS ET PROGRAMME DU MALI.
 */

const app = (function() {
    // Raccourcis d'accès aux modules globaux
    const DB = window.UNDP_DB;
    const AGENTS = window.UNDP_AGENTS;
    
    // État local de la page active
    let activeTab = 'dashboard';
    let activeDbTable = 'activities';
    let currentTDRProposal = null;

    // --- Initialisation ---
    async function init() {
        let session = { authenticated: false };
        try {
            session = await DB.initDatabase();
        } catch (err) {
            console.error('[App] Échec initialisation DB :', err);
        }
        if (AGENTS && AGENTS.updateAgentSPECFromDb) AGENTS.updateAgentSPECFromDb();

        setupEventListeners();
        setupSessionListeners();
        renderSessionPanel(session);
        renderAll();
        if (session.authenticated) {
            await refreshBillingStatus();
        }
        
        // Message d'accueil du Chef de Projet
        sendAgentInitialWelcome();

        if (!session.authenticated && !session.offlineDemo) {
            showAuthModal(window.USE_BACKEND ? 'login' : 'offline');
        } else if (session.authenticated && !session.projectId) {
            showProjectModal();
        }
    }

    // --- Session, authentification & multi-projets ---
    const API = window.GPROJETS_API;

    function setupSessionListeners() {
        window.addEventListener('db-sync-status', (e) => {
            const el = document.getElementById('sync-status');
            if (!el) return;
            const map = { saving: '⏳ Synchronisation…', saved: '✅ Enregistré sur le serveur', error: '⚠️ Échec de synchronisation' };
            el.innerText = map[e.detail] || '';
            el.className = 'sync-status sync-' + e.detail;
        });
    }

    function renderSessionPanel(session) {
        const user = window.CURRENT_USER;
        const userBox = document.getElementById('session-user');
        const authBtn = document.getElementById('session-auth-btn');
        const projectRow = document.getElementById('session-project-row');
        const select = document.getElementById('project-selector');
        if (!userBox) return;

        if (user) {
            const normalizedPlan = normalizePlanClient(user.plan);
            userBox.innerHTML = `<span class="session-avatar">👤</span><span class="session-name"></span><span class="session-plan"></span>`;
            userBox.querySelector('.session-name').innerText = user.name || user.email;
            const planEl = userBox.querySelector('.session-plan');
            planEl.innerText = normalizedPlan;
            planEl.className = 'session-plan plan-' + normalizedPlan.toLowerCase();
            authBtn.innerText = '🚪 Déconnexion';
            authBtn.onclick = logout;
            projectRow.classList.remove('hidden');

            // Afficher immédiatement le bloc quotas & bouton Pro/Facture dès que l'utilisateur est connecté
            const fallbackBilling = window.BILLING_STATUS || buildFallbackBilling(user);
            renderBillingSidebar(fallbackBilling);

            select.innerHTML = '';
            const projects = window.USER_PROJECTS || [];
            if (projects.length === 0) {
                const opt = document.createElement('option');
                opt.value = ''; opt.innerText = '— Aucun projet —';
                select.appendChild(opt);
            }
            projects.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.innerText = `${p.code} — ${p.name}`;
                if (p.id === window.CURRENT_PROJECT_ID) opt.selected = true;
                select.appendChild(opt);
            });
        } else {
            userBox.innerHTML = (session && session.offlineDemo)
                ? `<span class="session-avatar">🧪</span><span class="session-name">Mode démo hors-ligne</span>`
                : `<span class="session-avatar">🔒</span><span class="session-name">Non connecté</span>`;
            authBtn.innerText = '🔑 Connexion / Inscription';
            authBtn.onclick = () => showAuthModal('login');
            projectRow.classList.add('hidden');
            const billingBox = document.getElementById('session-billing-box');
            if (billingBox) billingBox.classList.add('hidden');
        }
    }

    // --- Monétisation, quotas & demande de licence (MAÏDJOUR CONSULTING) ---
    function normalizePlanClient(plan) {
        const raw = String(plan || '').trim().toUpperCase();
        if (raw === 'PRO') return 'PRO';
        if (raw === 'ENTERPRISE' || raw === 'ORGANISATION' || raw === 'ORGANIZATION' || raw === 'ORG') return 'ENTERPRISE';
        return 'FREE';
    }

    function buildFallbackBilling(user) {
        const plan = normalizePlanClient(user && user.plan);
        const defaults = {
            FREE: { planName: 'Découverte', watermark: true, maxProjects: 1, maxAiImportsPerMonth: 2, maxAgentMessagesPerDay: 10 },
            PRO: { planName: 'Consultant & PME Pro', watermark: false, maxProjects: 10, maxAiImportsPerMonth: 50, maxAgentMessagesPerDay: 200 },
            ENTERPRISE: { planName: 'ONG / Projet / Institution', watermark: false, maxProjects: 100, maxAiImportsPerMonth: 500, maxAgentMessagesPerDay: 2000 }
        };
        const cfg = defaults[plan] || defaults.FREE;
        return {
            plan,
            planName: cfg.planName,
            watermark: cfg.watermark,
            limits: {
                maxProjects: cfg.maxProjects,
                maxAiImportsPerMonth: cfg.maxAiImportsPerMonth,
                maxAgentMessagesPerDay: cfg.maxAgentMessagesPerDay
            },
            usage: {
                projects: Array.isArray(window.USER_PROJECTS) ? window.USER_PROJECTS.length : 0,
                aiImportsThisMonth: 0,
                agentMessagesToday: 0
            },
            pendingRequests: [],
            recentRequests: []
        };
    }

    function isQuotaError(errOrStatus, code) {
        if (errOrStatus && typeof errOrStatus === 'object') {
            return errOrStatus.status === 402 || errOrStatus.status === 429 || errOrStatus.code === 'QUOTA_EXCEEDED';
        }
        return errOrStatus === 402 || errOrStatus === 429 || code === 'QUOTA_EXCEEDED';
    }

    async function refreshBillingStatus() {
        if (!API || !API.isAuthenticated || !API.isAuthenticated()) return null;
        try {
            const raw = await API.getBillingStatus();
            const fallback = buildFallbackBilling(window.CURRENT_USER);
            const billing = Object.assign({}, fallback, raw || {}, {
                plan: normalizePlanClient((raw && raw.plan) || fallback.plan),
                limits: Object.assign({}, fallback.limits, (raw && raw.limits) || {}),
                usage: Object.assign({}, fallback.usage, (raw && raw.usage) || {})
            });
            window.BILLING_STATUS = billing;
            renderBillingSidebar(billing);
            return billing;
        } catch (err) {
            console.warn('[Billing] Impossible de charger les quotas :', err.message);
            const fallback = window.BILLING_STATUS || buildFallbackBilling(window.CURRENT_USER);
            renderBillingSidebar(fallback);
            return fallback;
        }
    }

    function setQuotaCounter(id, used, limit) {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerText = `${used} / ${limit}`;
        el.classList.toggle('quota-reached', limit > 0 && used >= limit);
        el.classList.toggle('quota-warn', limit > 0 && used < limit && (used / limit) >= 0.8);
    }

    function renderBillingSidebar(billing) {
        if (!billing) return;
        const box = document.getElementById('session-billing-box');
        if (box) box.classList.remove('hidden');

        const planBadge = document.querySelector('#session-user .session-plan');
        if (planBadge) {
            planBadge.innerText = billing.plan;
            planBadge.className = 'session-plan plan-' + String(billing.plan || 'FREE').toLowerCase();
        }

        const u = billing.usage || {};
        const l = billing.limits || {};
        setQuotaCounter('quota-projects', u.projects || 0, l.maxProjects || 1);
        setQuotaCounter('quota-ai', u.aiImportsThisMonth || 0, l.maxAiImportsPerMonth || 2);
        setQuotaCounter('quota-agents', u.agentMessagesToday || 0, l.maxAgentMessagesPerDay || 10);

        const pendingPill = document.getElementById('sidebar-pending-billing');
        if (pendingPill) {
            const count = Array.isArray(billing.pendingRequests) ? billing.pendingRequests.length : 0;
            pendingPill.classList.toggle('hidden', count === 0);
            if (count > 0) {
                pendingPill.innerText = `⏳ ${count} demande(s) en vérification`;
            }
        }

        const freeExportNote = document.getElementById('reports-free-export-note');
        if (freeExportNote) {
            freeExportNote.classList.toggle('hidden', !billing.watermark);
        }
    }

    function renderBillingModalSummary(billing, quotaMessage) {
        const box = document.getElementById('billing-current-summary');
        const pendingBox = document.getElementById('billing-pending-list');
        if (!box) return;

        let html = '';
        if (quotaMessage) {
            html += `<div class="billing-quota-alert">⚠️ ${escapeHtml(quotaMessage)}</div>`;
        }
        if (billing) {
            const u = billing.usage || {};
            const l = billing.limits || {};
            html += `
                <div class="billing-summary-row">
                    <span>Formule active : <strong>${escapeHtml(billing.planName || billing.plan)} (${escapeHtml(billing.plan)})</strong></span>
                    <span>Exports : <strong>${billing.watermark ? 'Avec filigrane' : 'Sans filigrane'}</strong></span>
                </div>
                <div class="billing-summary-metrics">
                    <span>📁 Projets : <strong>${u.projects || 0}/${l.maxProjects || 1}</strong></span>
                    <span>🤖 Imports IA (${escapeHtml(u.monthKey || 'mois')}) : <strong>${u.aiImportsThisMonth || 0}/${l.maxAiImportsPerMonth || 2}</strong></span>
                    <span>💬 Agents (aujourd'hui) : <strong>${u.agentMessagesToday || 0}/${l.maxAgentMessagesPerDay || 10}</strong></span>
                </div>`;
        } else {
            html += `<div>Connectez-vous pour consulter vos quotas et soumettre une demande de licence.</div>`;
        }
        box.innerHTML = html;

        if (pendingBox) {
            const reqs = (billing && Array.isArray(billing.recentRequests)) ? billing.recentRequests : [];
            if (reqs.length === 0) {
                pendingBox.classList.add('hidden');
                pendingBox.innerHTML = '';
            } else {
                pendingBox.classList.remove('hidden');
                pendingBox.innerHTML = `
                    <div class="billing-pending-title">Vos demandes récentes (${reqs.length})</div>
                    ${reqs.map(r => `
                        <div class="billing-req-item">
                            <div class="billing-req-info">
                                <div><strong>${escapeHtml(r.id)}</strong> — <strong>${escapeHtml(r.targetPlan)}</strong> (${escapeHtml(r.billingCycleLabel || formatCycleLabel(r.billingCycle))}) • <strong>${Number(r.amountFcfa || 0).toLocaleString()} FCFA</strong></div>
                                <div class="billing-req-meta">${escapeHtml(r.organizationName || '—')} • ${escapeHtml(r.paymentMethodLabel || r.paymentMethod)}${r.paymentReference ? ' • Réf : ' + escapeHtml(r.paymentReference) : ''}</div>
                            </div>
                            <div class="billing-req-actions">
                                <span class="req-status req-status-${String(r.status || '').toLowerCase()}">${r.status === 'APPROVED' ? '✅ Activée' : '⏳ En vérification'}</span>
                                <button type="button" class="btn-req-view" onclick="app.viewBillingRequest('${escapeHtml(r.id)}')">📄 Récap</button>
                            </div>
                        </div>
                    `).join('')}`;
            }
        }
    }

    let activeBillingReceipt = null;

    const CLIENT_PLAN_PRICING = {
        PRO: {
            name: 'Consultant & PME Pro',
            MONTHLY: { amount: 25000, standard: 25000 },
            QUARTERLY: { amount: 70000, standard: 75000 },
            ANNUAL: { amount: 240000, standard: 300000 }
        },
        ENTERPRISE: {
            name: 'ONG / Projet / Institution',
            MONTHLY: { amount: 120000, standard: 120000 },
            QUARTERLY: { amount: 330000, standard: 360000 },
            ANNUAL: { amount: 1200000, standard: 1440000 }
        }
    };

    function formatCycleLabel(cycle) {
        return ({ MONTHLY: 'Mensuel', QUARTERLY: 'Trimestriel', ANNUAL: 'Annuel' })[String(cycle || '').toUpperCase()] || cycle || 'Annuel';
    }

    function getClientPricing(plan, cycle) {
        const p = CLIENT_PLAN_PRICING[plan] || CLIENT_PLAN_PRICING.PRO;
        const c = ['MONTHLY', 'QUARTERLY', 'ANNUAL'].includes(cycle) ? cycle : 'ANNUAL';
        const row = p[c];
        return {
            planName: p.name,
            cycle: c,
            cycleLabel: formatCycleLabel(c),
            amountFcfa: row.amount,
            savingsFcfa: Math.max(0, row.standard - row.amount)
        };
    }

    async function showBillingModal(quotaMessage = '') {
        if (!API.isAuthenticated()) {
            showAuthModal('login');
            return;
        }
        document.getElementById('billing-error').innerText = '';
        document.getElementById('billing-success').innerText = '';
        const receiptBox = document.getElementById('billing-receipt-box');
        if (receiptBox && !activeBillingReceipt) receiptBox.classList.add('hidden');

        document.getElementById('billing-modal').classList.remove('hidden');
        selectBillingPlan(document.getElementById('billing-plan').value || 'PRO');
        renderBillingModalSummary(window.BILLING_STATUS, quotaMessage);

        const fresh = await refreshBillingStatus();
        if (fresh) renderBillingModalSummary(fresh, quotaMessage);
    }

    function closeBillingModal() {
        document.getElementById('billing-modal').classList.add('hidden');
    }

    function selectBillingPlan(planId) {
        const plan = planId === 'ENTERPRISE' ? 'ENTERPRISE' : 'PRO';
        const select = document.getElementById('billing-plan');
        if (select) select.value = plan;
        document.querySelectorAll('.billing-plan-card').forEach(card => {
            card.classList.toggle('selected', card.getAttribute('data-plan') === plan);
        });
        updateBillingPricePreview();
    }

    function updateBillingPricePreview() {
        const plan = document.getElementById('billing-plan').value;
        const cycleSelect = document.getElementById('billing-cycle');
        const method = document.getElementById('billing-payment-method').value;
        const amountBox = document.getElementById('billing-amount-box');
        const instrBox = document.getElementById('billing-instructions-box');
        const refGroup = document.getElementById('billing-ref-group');
        const refLabel = document.getElementById('billing-ref-label');
        const refInput = document.getElementById('billing-ref');
        const submitBtn = document.getElementById('billing-submit-btn');

        // Mettre à jour les libellés des 3 cycles pour le plan choisi
        ['MONTHLY', 'QUARTERLY', 'ANNUAL'].forEach(c => {
            const opt = cycleSelect.querySelector(`option[value="${c}"]`);
            if (!opt) return;
            const info = getClientPricing(plan, c);
            const saveTxt = info.savingsFcfa > 0 ? ` — économisez ${info.savingsFcfa.toLocaleString()} FCFA` : '';
            opt.disabled = false;
            opt.innerText = `${info.cycleLabel} (${info.amountFcfa.toLocaleString()} FCFA${saveTxt})`;
        });

        const pricing = getClientPricing(plan, cycleSelect.value);
        const amountStr = `${pricing.amountFcfa.toLocaleString()} FCFA`;

        if (amountBox) {
            amountBox.innerHTML = `
                <div class="billing-amount-main">
                    <span class="billing-amount-label">Plan <strong>${escapeHtml(plan)}</strong> (${escapeHtml(pricing.planName)}) • Cycle <strong>${escapeHtml(pricing.cycleLabel)}</strong></span>
                    <span class="billing-amount-value">${escapeHtml(amountStr)}</span>
                </div>
                ${pricing.savingsFcfa > 0 ? `<div class="billing-savings-badge">🎉 Économie de ${pricing.savingsFcfa.toLocaleString()} FCFA par rapport au tarif mensuel</div>` : ''}
            `;
        }

        const isMobile = method === 'ORANGE_MONEY' || method === 'MOOV_MONEY';
        const methodName = method === 'ORANGE_MONEY' ? 'Orange Money'
            : method === 'MOOV_MONEY' ? 'Moov Money'
            : method === 'PROFORMA' ? 'Facture Proforma'
            : method === 'PURCHASE_ORDER' ? 'Bon de commande'
            : 'Virement bancaire';

        if (instrBox) {
            if (isMobile) {
                instrBox.className = 'billing-instructions-box instr-mobile';
                instrBox.innerHTML = `
                    <div class="instr-title">📱 Instructions de transfert ${escapeHtml(methodName)}</div>
                    <p>Transférez exactement <strong>${escapeHtml(amountStr)}</strong> au numéro <strong>+223 74 70 54 75</strong> (bénéficiaire : <strong>MAÏDJOUR CONSULTING</strong>, Bamako, Mali), puis saisissez ci-dessous la <strong>référence de transaction</strong> reçue par SMS.</p>
                `;
            } else {
                instrBox.className = 'billing-instructions-box instr-admin';
                instrBox.innerHTML = `
                    <div class="instr-title">📄 Procédure administrative — ${escapeHtml(methodName)}</div>
                    <p>Aucun transfert mobile n'est requis immédiatement. Votre demande de <strong>${escapeHtml(methodName.toLowerCase())}</strong> au nom de <strong>MAÏDJOUR CONSULTING</strong> (montant : <strong>${escapeHtml(amountStr)}</strong>) sera enregistrée pour émission du document officiel (proforma / RIB / bon de commande) et règlement administratif.</p>
                `;
            }
        }

        if (refGroup && refLabel && refInput) {
            refGroup.classList.toggle('ref-highlight', isMobile);
            if (isMobile) {
                refLabel.innerText = `Référence de transaction ${methodName} (recommandée pour activation rapide)`;
                refInput.placeholder = `Ex : ID SMS ${methodName} (ex. MP260512.1430.A12345)`;
            } else {
                refLabel.innerText = 'Référence interne / N° bon de commande (optionnel)';
                refInput.placeholder = 'Optionnel — ex : BC-2026-042 ou laisser vide';
            }
            refInput.required = false;
        }

        if (submitBtn) {
            submitBtn.innerText = isMobile
                ? `Envoyer ma confirmation ${methodName} (${amountStr})`
                : `Enregistrer ma demande de ${methodName} (${amountStr})`;
        }
    }

    function renderBillingReceipt(req) {
        const box = document.getElementById('billing-receipt-box');
        if (!box || !req) return;
        activeBillingReceipt = req;
        const cycleLabel = req.billingCycleLabel || formatCycleLabel(req.billingCycle);
        const dateStr = req.created_at ? new Date(req.created_at).toLocaleString('fr-FR') : new Date().toLocaleString('fr-FR');
        const statusLabel = req.status === 'APPROVED' ? '✅ APPROVED (Activée)' : '⏳ PENDING_VERIFICATION (En attente de vérification)';

        box.classList.remove('hidden');
        box.innerHTML = `
            <div class="receipt-header">
                <strong>🧾 Récapitulatif de demande enregistrée</strong>
                <span class="req-status req-status-${String(req.status || '').toLowerCase()}">${statusLabel}</span>
            </div>
            <div class="receipt-grid">
                <div><span>Référence demande :</span> <strong>${escapeHtml(req.id)}</strong></div>
                <div><span>Date :</span> <strong>${escapeHtml(dateStr)}</strong></div>
                <div><span>Organisation / Structure :</span> <strong>${escapeHtml(req.organizationName || '—')}</strong></div>
                <div><span>Contact Tél / WhatsApp :</span> <strong>${escapeHtml(req.contactPhone || '—')}</strong></div>
                <div><span>Plan & Cycle :</span> <strong>${escapeHtml(req.targetPlan)} — ${escapeHtml(cycleLabel)}</strong></div>
                <div><span>Montant :</span> <strong class="text-primary">${Number(req.amountFcfa || 0).toLocaleString()} FCFA</strong>${req.savingsFcfa ? ` <small>(économie ${Number(req.savingsFcfa).toLocaleString()} FCFA)</small>` : ''}</div>
                <div><span>Mode de règlement :</span> <strong>${escapeHtml(req.paymentMethodLabel || req.paymentMethod)}</strong></div>
                <div><span>Réf. paiement / BC :</span> <strong>${escapeHtml(req.paymentReference || 'Non renseignée (règlement administratif)')}</strong></div>
            </div>
            <div class="receipt-operator">Opérateur : <strong>MAÏDJOUR CONSULTING</strong> — Bamako, Mali • 📞 +223 74 70 54 75 • ✉️ atokomabarry@gmail.com</div>
            <div class="receipt-actions">
                <button type="button" class="btn btn-secondary" id="btn-copy-receipt" onclick="app.copyBillingReceipt()">📋 Copier le récapitulatif</button>
                <button type="button" class="btn btn-primary" onclick="app.printBillingReceipt()">🖨️ Imprimer / Proforma PDF</button>
            </div>
        `;
    }

    function viewBillingRequest(reqId) {
        const reqs = (window.BILLING_STATUS && window.BILLING_STATUS.recentRequests) || [];
        const found = reqs.find(r => r.id === reqId);
        if (found) {
            renderBillingReceipt(found);
            const box = document.getElementById('billing-receipt-box');
            if (box) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    function buildReceiptPlainText(req) {
        const cycleLabel = req.billingCycleLabel || formatCycleLabel(req.billingCycle);
        const dateStr = req.created_at ? new Date(req.created_at).toLocaleString('fr-FR') : new Date().toLocaleString('fr-FR');
        return [
            '=== DEMANDE DE LICENCE / PROFORMA — G-PROJETS MALI ===',
            `Référence demande : ${req.id}`,
            `Date : ${dateStr}`,
            `Statut : ${req.status}`,
            `Compte utilisateur : ${req.userEmail || (window.CURRENT_USER && window.CURRENT_USER.email) || '—'}`,
            `Organisation / Structure : ${req.organizationName || '—'}`,
            `Téléphone / WhatsApp : ${req.contactPhone || '—'}`,
            `Plan : ${req.targetPlan} (${cycleLabel})`,
            `Montant : ${Number(req.amountFcfa || 0).toLocaleString()} FCFA`,
            `Mode de règlement : ${req.paymentMethodLabel || req.paymentMethod}`,
            `Référence paiement / BC : ${req.paymentReference || 'Optionnel / À émettre'}`,
            req.notes ? `Précisions : ${req.notes}` : null,
            '---',
            'Opérateur : MAÏDJOUR CONSULTING (Bamako, Mali)',
            'Contact : +223 74 70 54 75 | atokomabarry@gmail.com | https://www.gprojets.org'
        ].filter(Boolean).join('\n');
    }

    async function copyBillingReceipt() {
        if (!activeBillingReceipt) return;
        const text = buildReceiptPlainText(activeBillingReceipt);
        const btn = document.getElementById('btn-copy-receipt');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
            }
            if (btn) {
                const prev = btn.innerText;
                btn.innerText = '✅ Récapitulatif copié !';
                setTimeout(() => { btn.innerText = prev; }, 2200);
            }
        } catch (err) {
            alert('Copie impossible : ' + err.message);
        }
    }

    function printBillingReceipt() {
        if (!activeBillingReceipt) return;
        const r = activeBillingReceipt;
        const cycleLabel = r.billingCycleLabel || formatCycleLabel(r.billingCycle);
        const dateStr = r.created_at ? new Date(r.created_at).toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' }) : new Date().toLocaleDateString('fr-FR');
        const isMobile = r.paymentMethod === 'ORANGE_MONEY' || r.paymentMethod === 'MOOV_MONEY';
        const html = `
            <div class="report-header">
                <h2>MAÏDJOUR CONSULTING — G-PROJETS MALI</h2>
                <h3>RÉCAPITULATIF DE DEMANDE DE LICENCE / PRÉ-PROFORMA</h3>
                <hr style="border: 2px solid #006eb6;"/>
                <p class="report-meta">Référence : <strong>${escapeHtml(r.id)}</strong> | Date : ${escapeHtml(dateStr)} | Statut : <strong>${escapeHtml(r.status)}</strong></p>
            </div>
            <div class="report-section">
                <h5>1. Identification du Client / Bénéficiaire</h5>
                <table class="report-table">
                    <tr><td><strong>Organisation / Structure</strong></td><td>${escapeHtml(r.organizationName || '—')}</td></tr>
                    <tr><td><strong>Compte utilisateur</strong></td><td>${escapeHtml(r.userName || '—')} (${escapeHtml(r.userEmail || '—')})</td></tr>
                    <tr><td><strong>Téléphone / WhatsApp</strong></td><td>${escapeHtml(r.contactPhone || '—')}</td></tr>
                    ${r.notes ? `<tr><td><strong>Précisions / Facturation</strong></td><td>${escapeHtml(r.notes)}</td></tr>` : ''}
                </table>
            </div>
            <div class="report-section">
                <h5>2. Détail de la Licence Demandée</h5>
                <table class="report-table">
                    <thead><tr><th>Désignation</th><th>Cycle</th><th>Mode de règlement</th><th>Montant TTC</th></tr></thead>
                    <tbody>
                        <tr>
                            <td>Licence G-Projets Mali — Plan <strong>${escapeHtml(r.targetPlan)}</strong></td>
                            <td>${escapeHtml(cycleLabel)}</td>
                            <td>${escapeHtml(r.paymentMethodLabel || r.paymentMethod)}</td>
                            <td><strong>${Number(r.amountFcfa || 0).toLocaleString()} FCFA</strong></td>
                        </tr>
                    </tbody>
                </table>
                ${r.paymentReference ? `<p style="margin-top: 10px;"><strong>Référence de paiement / Bon de commande :</strong> ${escapeHtml(r.paymentReference)}</p>` : ''}
            </div>
            <div class="report-section">
                <h5>3. Coordonnées de l'Opérateur & Règlement</h5>
                <p><strong>MAÏDJOUR CONSULTING</strong> — Bamako, Mali<br/>
                Téléphone / WhatsApp : <strong>+223 74 70 54 75</strong> | E-mail : <strong>atokomabarry@gmail.com</strong> | Web : <strong>https://www.gprojets.org</strong></p>
                <p>${isMobile
                    ? `Règlement par ${escapeHtml(r.paymentMethodLabel || r.paymentMethod)} au +223 74 70 54 75 (MAÏDJOUR CONSULTING). Activation du compte dès vérification de la transaction.`
                    : `Ce récapitulatif sert de base pour l'émission de votre facture proforma officielle / traitement de votre bon de commande ou virement bancaire par MAÏDJOUR CONSULTING.`}</p>
            </div>
        `;
        closeBillingModal();
        document.getElementById('modal-report-title').innerText = `Récapitulatif Proforma — ${r.id}`;
        document.getElementById('modal-report-body').innerHTML = html;
        document.getElementById('report-modal').classList.remove('hidden');
    }

    async function submitBillingRequest(e) {
        e.preventDefault();
        const errorBox = document.getElementById('billing-error');
        const successBox = document.getElementById('billing-success');
        const btn = document.getElementById('billing-submit-btn');
        errorBox.innerText = '';
        successBox.innerText = '';
        btn.disabled = true;

        try {
            const payload = {
                targetPlan: document.getElementById('billing-plan').value,
                billingCycle: document.getElementById('billing-cycle').value,
                paymentMethod: document.getElementById('billing-payment-method').value,
                organizationName: document.getElementById('billing-org').value.trim(),
                contactPhone: document.getElementById('billing-phone').value.trim(),
                paymentReference: document.getElementById('billing-ref').value.trim(),
                notes: document.getElementById('billing-notes').value.trim()
            };
            const res = await API.requestUpgrade(payload);
            successBox.innerText = res.message || 'Demande enregistrée avec succès.';
            document.getElementById('billing-ref').value = '';
            document.getElementById('billing-notes').value = '';
            if (res.request) {
                renderBillingReceipt(res.request);
            }
            if (res.billing) {
                renderBillingSidebar(res.billing);
                renderBillingModalSummary(res.billing, '');
            }
        } catch (err) {
            errorBox.innerText = err.message || 'Impossible d\'enregistrer la demande.';
        } finally {
            btn.disabled = false;
        }
    }

    function showAuthModal(mode = 'login') {
        document.getElementById('auth-modal').classList.remove('hidden');
        switchAuthMode(mode);
    }

    function closeAuthModal() {
        document.getElementById('auth-modal').classList.add('hidden');
    }

    function switchAuthMode(mode) {
        const isRegister = mode === 'register';
        document.getElementById('auth-title').innerText = isRegister ? 'Créer un compte' : 'Connexion';
        document.getElementById('auth-name-group').classList.toggle('hidden', !isRegister);
        document.getElementById('auth-submit-btn').innerText = isRegister ? "S'inscrire" : 'Se connecter';
        document.getElementById('auth-switch-text').innerHTML = isRegister
            ? 'Déjà inscrit ? <a href="#" onclick="app.switchAuthMode(\'login\'); return false;">Se connecter</a>'
            : 'Pas encore de compte ? <a href="#" onclick="app.switchAuthMode(\'register\'); return false;">Créer un compte</a>';
        document.getElementById('auth-form').dataset.mode = isRegister ? 'register' : 'login';
        document.getElementById('auth-error').innerText = mode === 'offline'
            ? "Serveur injoignable. Lancez « npm start » puis rechargez, ou utilisez le mode démo hors-ligne."
            : '';
    }

    async function submitAuthForm(e) {
        e.preventDefault();
        const form = document.getElementById('auth-form');
        const errorBox = document.getElementById('auth-error');
        const btn = document.getElementById('auth-submit-btn');
        const email = document.getElementById('auth-email').value.trim();
        const password = document.getElementById('auth-password').value;
        const name = document.getElementById('auth-name').value.trim();
        errorBox.innerText = '';
        btn.disabled = true;
        try {
            if (form.dataset.mode === 'register') {
                await API.register(name, email, password);
            } else {
                await API.login(email, password);
            }
            location.reload();
        } catch (err) {
            errorBox.innerText = err.message || 'Erreur d\'authentification';
        } finally {
            btn.disabled = false;
        }
    }

    function startOfflineDemo() {
        API.enableOfflineDemo();
        location.reload();
    }

    async function logout() {
        await API.logout();
        location.reload();
    }

    async function changeProject(projectId) {
        if (!projectId || projectId === window.CURRENT_PROJECT_ID) return;
        await API.switchProject(projectId);
        location.reload();
    }

    function showProjectModal() {
        document.getElementById('project-error').innerText = '';
        onProjectSeedChange();
        document.getElementById('project-modal').classList.remove('hidden');
    }

    function closeProjectModal() {
        document.getElementById('project-modal').classList.add('hidden');
    }

    async function submitProjectForm(e) {
        e.preventDefault();
        const name = document.getElementById('proj-name').value.trim();
        const code = document.getElementById('proj-code').value.trim();
        const seed = document.getElementById('proj-seed').value;
        const seedDemo = seed === 'demo';
        const errorBox = document.getElementById('project-error');
        const submitBtn = document.querySelector('#project-form button[type="submit"]');
        errorBox.innerText = '';

        const fileInput = document.getElementById('proj-file');
        const file = seed === 'document' && fileInput ? fileInput.files[0] : null;
        if (seed === 'document' && !file) { errorBox.innerText = 'Sélectionnez un document projet à importer.'; return; }
        if (!file && !name) { errorBox.innerText = 'Le nom du projet est requis.'; return; }

        submitBtn.disabled = true;
        const originalLabel = submitBtn.innerText;
        try {
            let analysis = null;
            if (file) {
                submitBtn.innerText = '⏳ Analyse du document…';
                analysis = await window.GPROJETS_IMPORTER.analyzeFile(file);
            }
            const ext = analysis ? analysis.extraction : null;
            const finalName = name || (ext && ext.project.name) || file.name.replace(/\.[^.]+$/, '');
            const finalCode = code || (ext && ext.project.code) || '';

            submitBtn.innerText = '⏳ Création du projet…';
            const meta = await API.createProject({ name: finalName, code: finalCode, seedDemo });

            if (ext) {
                await API.loadProject(meta.id);
                const state = DB.getDbState();
                window.GPROJETS_IMPORTER.applyExtractionToState(state, ext, {
                    replace: true, fileName: file.name, fileSize: file.size, source: analysis.source
                });
                if (name) state.project.name = name;   // la saisie manuelle prime
                if (code) state.project.code = code;
                DB.saveDbState(state);
                DB.logEvent('SYSTEM', importLogText(analysis, file.name));
                await API.flushPendingSave();
            }
            await API.switchProject(meta.id);
            location.reload();
        } catch (err) {
            if (isQuotaError(err)) {
                errorBox.innerHTML = `${escapeHtml(err.message)} <button type="button" class="btn-link-upgrade" onclick="app.closeProjectModal(); app.showBillingModal(${JSON.stringify(err.message).replace(/"/g, '&quot;')});">⭐ Passer Pro / Facture</button>`;
                refreshBillingStatus();
            } else {
                errorBox.innerText = err.message;
            }
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerText = originalLabel;
        }
    }

    function onProjectSeedChange() {
        const isDoc = document.getElementById('proj-seed').value === 'document';
        document.getElementById('proj-file-group').classList.toggle('hidden', !isDoc);
        document.getElementById('proj-name').placeholder = isDoc
            ? 'Laisser vide pour utiliser le titre extrait du document'
            : "Ex: Programme d'Appui à la Résilience Agricole";
    }

    function importLogText(analysis, fileName) {
        const s = window.GPROJETS_IMPORTER.summarize(analysis.extraction);
        const via = analysis.source === 'gemini' ? 'Gemini' : analysis.source === 'json' ? 'JSON structuré' : 'analyse locale';
        return `Document « ${fileName} » importé (${via}) : ${s.activities} activité(s), ${s.indicators} indicateur(s), ${s.financials} ligne(s) budgétaire(s), ${s.milestones} jalon(s), budget ${s.budget.toLocaleString()} ${s.currency}.`;
    }

    // --- Import d'un document projet dans le projet actif (Centre de Documents) ---
    let pendingImport = null;

    function escapeHtml(v) {
        return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    async function importProjectDocument() {
        const input = document.getElementById('documentFileInput');
        const status = document.getElementById('uploadStatus');
        const file = input && input.files[0];
        status.classList.remove('hidden');
        if (!file) { status.innerHTML = '<span class="import-error">Sélectionnez d\'abord un fichier.</span>'; return; }

        status.innerHTML = `⏳ Lecture et analyse de <strong>${escapeHtml(file.name)}</strong>…`;
        try {
            const analysis = await window.GPROJETS_IMPORTER.analyzeFile(file);
            if (analysis && analysis.source === 'gemini') refreshBillingStatus();
            pendingImport = { analysis, file };
            const s = window.GPROJETS_IMPORTER.summarize(analysis.extraction);
            const via = analysis.source === 'gemini' ? '🤖 Gemini (serveur)' : analysis.source === 'json' ? '🧾 JSON structuré' : '🔎 Analyse locale (repli)';
            status.innerHTML = `
                <div class="import-preview">
                    <div class="import-source">${via}${analysis.aiError && analysis.aiError !== 'apiKey_missing' ? ' — IA : ' + escapeHtml(analysis.aiError) : ''}</div>
                    <div class="tdr-field"><span class="label">Projet :</span> <span class="val">${escapeHtml(s.name)}</span></div>
                    <div class="tdr-field"><span class="label">Code :</span> <span class="val">${escapeHtml(s.code)}</span></div>
                    <div class="tdr-field"><span class="label">Budget global :</span> <span class="val text-primary">${s.budget.toLocaleString()} ${escapeHtml(s.currency)}</span></div>
                    <div class="import-counts">
                        <span>📋 ${s.activities} activité(s)</span><span>🎯 ${s.indicators} indicateur(s)</span>
                        <span>💰 ${s.financials} ligne(s) budgétaire(s)</span><span>📅 ${s.milestones} jalon(s)</span>
                    </div>
                    <label class="import-replace"><input type="checkbox" id="import-merge"> Fusionner avec les données existantes (par défaut : remplacement propre du projet)</label>
                    <div class="d-flex gap-15 mt-10">
                        <button class="btn btn-success" onclick="app.applyPendingImport()">✅ Appliquer au projet actif</button>
                        <button class="btn btn-secondary" onclick="app.cancelPendingImport()">Annuler</button>
                    </div>
                </div>`;
        } catch (err) {
            pendingImport = null;
            if (isQuotaError(err)) {
                status.innerHTML = `
                    <div class="billing-quota-alert">
                        <div>⚠️ ${escapeHtml(err.message)}</div>
                        <button class="btn btn-primary mt-10" onclick="app.showBillingModal()">⭐ Passer Pro / Demander une facture</button>
                    </div>`;
                refreshBillingStatus();
            } else {
                status.innerHTML = `<span class="import-error">❌ ${escapeHtml(err.message)}</span>`;
            }
        }
    }

    async function applyPendingImport() {
        if (!pendingImport) return;
        const { analysis, file } = pendingImport;
        // Par défaut : remplacement propre des données du projet (évite la fusion d'anciennes données d'exemple)
        const merge = !!(document.getElementById('import-merge') || {}).checked;
        const replace = !merge;

        const state = DB.getDbState();
        window.GPROJETS_IMPORTER.applyExtractionToState(state, analysis.extraction, {
            replace, fileName: file.name, fileSize: file.size, source: analysis.source
        });
        DB.saveDbState(state);
        DB.logEvent('SYSTEM', importLogText(analysis, file.name));
        if (AGENTS && AGENTS.updateAgentSPECFromDb) AGENTS.updateAgentSPECFromDb();
        await API.flushPendingSave();

        pendingImport = null;
        document.getElementById('documentFileInput').value = '';
        document.getElementById('uploadStatus').innerHTML = window.CURRENT_USER
            ? `✅ Données ${replace ? 'remplacées' : 'fusionnées'} et enregistrées sur le serveur.`
            : `✅ Données ${replace ? 'remplacées' : 'fusionnées'} (mode local).`;
        renderAll();
        refreshProjectSelectorLabel();
    }

    function cancelPendingImport() {
        pendingImport = null;
        const status = document.getElementById('uploadStatus');
        status.innerHTML = '';
        status.classList.add('hidden');
    }

    function refreshProjectSelectorLabel() {
        const select = document.getElementById('project-selector');
        const state = DB.getDbState();
        if (!select || !window.CURRENT_PROJECT_ID) return;
        const opt = Array.from(select.options).find(o => o.value === window.CURRENT_PROJECT_ID);
        if (opt) opt.innerText = `${state.project.code} — ${state.project.name}`;
    }

    async function deleteCurrentProject() {
        const id = window.CURRENT_PROJECT_ID;
        if (!id) return;
        if (!confirm('Supprimer définitivement ce projet du serveur ?')) return;
        try {
            await API.deleteProject(id);
            localStorage.removeItem('gprojets_active_project');
            location.reload();
        } catch (err) {
            alert('Suppression impossible : ' + err.message);
        }
    }

    async function resetCurrentProject() {
        const msg = window.CURRENT_USER
            ? 'Remplacer le contenu du projet actif par le jeu de données de démonstration ?'
            : 'Réinitialiser la base de démonstration locale ?';
        if (!confirm(msg)) return;
        await DB.resetDatabase();
        location.reload();
    }

    // En-têtes pour les appels IA (le JWT est transmis si présent ; la clé Gemini reste côté serveur)
    function authHeaders() {
        const h = { 'Content-Type': 'application/json' };
        const t = API.getToken();
        if (t) h['Authorization'] = 'Bearer ' + t;
        return h;
    }

    // --- Écouteurs d'événements ---
    function setupEventListeners() {
        // Changement d'onglets principaux
        document.querySelectorAll('.nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                const tab = item.getAttribute('data-tab');
                switchTab(tab);
            });
        });

        // Onglets d'exploration de la base de données
        document.querySelectorAll('.table-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                document.querySelectorAll('.table-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                activeDbTable = tab.getAttribute('data-table');
                renderDatabaseTable();
            });
        });

        // Écouteur de filtres Kanban
        document.getElementById('kanban-quarter-filter').addEventListener('change', () => {
            renderKanban();
        });

        // Écouteur d'événements de log de la DB
        window.addEventListener('db-log-added', (e) => {
            // Re-rendre le journal des logs sur le tableau de bord
            renderLogFeed();
            // Re-rendre le compteur de logs
            const state = DB.getDbState();
            document.getElementById('log-count').innerText = `${state.logs.length} logs`;
        });
    }

    // --- Navigation ---
    function switchTab(tabId) {
        activeTab = tabId;
        
        // Classes actives de la barre latérale
        document.querySelectorAll('.nav-item').forEach(item => {
            item.classList.remove('active');
            if (item.getAttribute('data-tab') === tabId) {
                item.classList.add('active');
            }
        });

        // Visibilité des sections de contenu
        document.querySelectorAll('.tab-panel').forEach(panel => {
            panel.classList.remove('active');
        });
        
        const targetPanel = document.getElementById(`tab-${tabId}`);
        if (targetPanel) {
            targetPanel.classList.add('active');
        }

        // Mettre à jour le titre de la page
        const titles = {
            dashboard: 'Tableau de Bord du Projet',
            logframe: 'Cadre Logique & Indicateurs (ODD)',
            kanban: 'Plan de Travail Annuel (AWP)',
            documents: 'Centre de Gestion Documentaire',
            reports: 'Centre de Rapports & Exports PDF',
            chat: 'Console de Coordination Multi-Agents',
            database: 'Explorateur de Base de Données'
        };
        document.getElementById('page-title').innerText = titles[tabId] || 'Gestion de Projet';

        // Re-rendre les éléments spécifiques à l'onglet
        renderAll();
    }

    function formatCompactAmount(val) {
        const n = Number(val) || 0;
        if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + 'M';
        if (n >= 1000) return (n / 1000).toFixed(n >= 100000 || n % 1000 === 0 ? 0 : 1) + 'k';
        return String(Math.round(n));
    }

    async function editProjectBudget() {
        const state = DB.getDbState();
        const cur = Number(state.project.budget) || 0;
        const currency = state.project.currency || 'USD';
        const input = prompt(`Budget global du projet (${currency}) :`, String(cur));
        if (input === null) return;
        const parsed = Number(String(input).replace(/[\s\u00a0]/g, '').replace(',', '.'));
        if (!isFinite(parsed) || parsed < 0) {
            alert('Montant invalide.');
            return;
        }
        state.project.budget = Math.round(parsed);
        DB.saveDbState(state);
        DB.logEvent('Finances', `Budget global du projet mis à jour manuellement : ${state.project.budget.toLocaleString()} ${currency}.`);
        await API.flushPendingSave();
        renderAll();
    }

    // --- Rendu Global ---
    function renderAll() {
        const state = DB.getDbState();
        const fin = API.computeFinancialSummary(state);

        // Métadonnées projet
        document.getElementById('sidebar-project-code').innerText = `${state.project.code || '—'} - AWP`;
        document.getElementById('project-fullname').innerText = state.project.name || 'Sans titre';
        document.getElementById('header-budget').innerText = `${fin.budgetGlobal.toLocaleString()} ${fin.currency}`;
        document.getElementById('header-delivery-rate').innerText = `${fin.deliveryRate}%`;
        const sidebarBadge = document.getElementById('sidebar-delivery-badge');
        if (sidebarBadge) sidebarBadge.innerText = `Delivery: ${fin.deliveryRate}%`;

        // Mettre à jour les labels de l'agent spécialiste dynamique dans l'onglet rapports et générateur
        const dbSpec = DB.getSpecialistAgent();
        const specNameElem = document.getElementById('report-spec-name');
        if (specNameElem && dbSpec) {
            specNameElem.innerText = dbSpec.title;
            document.getElementById('report-spec-role').innerText = dbSpec.sector === "Non initialisé" ? "Expert IA" : `Expert en ${dbSpec.sector}`;
            
            const tdrSpecOpt = document.getElementById('tdr-spec-option');
            if (tdrSpecOpt) {
                tdrSpecOpt.innerText = `${dbSpec.title} - Mission d'Expertise Sectorielle (IA)`;
            }
        }

        // Rendu de l'onglet actif
        if (activeTab === 'dashboard') {
            renderDashboardKPIs(fin, state);
            renderBudgetChart(state, fin);
            renderAgentsStatusList();
            renderDashboardCalendar(state.calendar);
            renderLogFeed();
        } else if (activeTab === 'logframe') {
            renderIndicators();
        } else if (activeTab === 'kanban') {
            renderKanban();
        } else if (activeTab === 'documents') {
            renderDocumentsTable(state.documents);
        } else if (activeTab === 'chat') {
            renderChatAgentsList();
        } else if (activeTab === 'database') {
            renderDatabaseTable();
        }
    }

    // --- RENDU D'ONGLET : Dashboard ---
    function renderDashboardKPIs(fin, state) {
        document.getElementById('kpi-spent').innerText = `${fin.totalSpent.toLocaleString()} ${fin.currency}`;
        document.getElementById('kpi-spent-rate').innerText = `${fin.deliveryRate}% du budget global consommé`;

        // Calcul des indicateurs MEAL atteints (cohérent avec tauxAtteinte)
        const indicators = (state.indicators || []).map((ind, idx) => API.normalizeMealIndicator(ind, idx));
        let completedTargets = 0;
        let sumProgress = 0;
        indicators.forEach(i => {
            const pct = Number(i.tauxAtteinte) || 0;
            sumProgress += Math.max(0, Math.min(100, pct));
            if (pct >= 100 || i.statut === 'Atteint') completedTargets++;
        });
        const avgProgress = indicators.length > 0 ? (sumProgress / indicators.length).toFixed(1) : '0.0';

        document.getElementById('kpi-targets').innerText = `${completedTargets} / ${indicators.length}`;
        document.getElementById('kpi-targets-avg').innerText = `${avgProgress}% d'atteinte moyenne MEAL`;

        // Activités Kanban
        const totalActs = state.activities.length;
        const doneActs = state.activities.filter(a => a.status === 'done').length;
        document.getElementById('kpi-activities').innerText = `${doneActs} / ${totalActs}`;
        document.getElementById('kpi-activities-status').innerText = `${state.activities.filter(a => a.status === 'in_progress').length} en cours, ${state.activities.filter(a => a.status === 'todo').length} planifiées`;

        // Événements calendrier
        document.getElementById('kpi-calendar').innerText = `${state.calendar.length} Jalons`;
        const upcoming = state.calendar.slice(0, 1)[0];
        document.getElementById('kpi-calendar-next').innerText = upcoming ? `Prochain: ${upcoming.title} (${upcoming.date})` : 'Aucun jalon planifié';
    }

    function renderBudgetChart(state, fin) {
        const container = document.getElementById('budget-chart-container');
        container.innerHTML = '';

        // Regrouper dynamiquement par produits/composantes réels du projet actif
        const groups = new Map();
        (state.activities || []).forEach(act => {
            const raw = String(act.output || '').trim() || 'Activités générales';
            const prefix = raw.split(/\s*[:\-–]\s*/)[0].trim();
            const key = prefix.toLowerCase();
            if (!groups.has(key)) {
                groups.set(key, { title: raw, budget: 0, spent: 0 });
            } else if (raw.length > groups.get(key).title.length) {
                groups.get(key).title = raw;
            }
            const g = groups.get(key);
            g.budget += Number(act.budget) || 0;
            g.spent += (fin.activityEffectiveSpent && fin.activityEffectiveSpent[act.id]) || 0;
        });

        // Inclure les dépenses approuvées non rattachées à une activité spécifique
        if (fin.unlinkedApprovedSpent > 0) {
            if (groups.size === 0) {
                groups.set('__global__', {
                    title: 'Budget Global du Projet',
                    budget: fin.budgetGlobal,
                    spent: fin.unlinkedApprovedSpent
                });
            } else {
                const unallocatedBudget = Math.max(0, fin.budgetGlobal - fin.activitiesBudget);
                groups.set('__unlinked__', {
                    title: 'Frais généraux / Hors produit',
                    budget: unallocatedBudget,
                    spent: fin.unlinkedApprovedSpent
                });
            }
        }

        // Si aucune activité mais un budget global défini, afficher le budget global du projet
        if (groups.size === 0 && fin.budgetGlobal > 0) {
            groups.set('__global__', {
                title: state.project.name ? state.project.name.slice(0, 32) : 'Budget Global',
                budget: fin.budgetGlobal,
                spent: fin.totalSpent
            });
        }

        const entries = Array.from(groups.values());
        if (entries.length === 0) {
            container.innerHTML = '<div style="margin:auto; text-align:center; color:var(--text-muted); font-size:0.85rem;">Aucune donnée budgétaire par produit pour ce projet.<br>Importez un document projet ou ajoutez une activité.</div>';
            return;
        }

        // Assurer la cohérence des budgets affichés avec le budget global du projet
        const totalEntryBudget = entries.reduce((sum, e) => sum + e.budget, 0);
        const scaleFactor = (fin.budgetGlobal > 0 && totalEntryBudget > fin.budgetGlobal)
            ? (fin.budgetGlobal / totalEntryBudget)
            : 1;

        const normalizedEntries = entries.map(e => ({
            title: e.title.length > 34 ? e.title.slice(0, 31) + '…' : e.title,
            fullTitle: e.title,
            budget: Math.round(e.budget * scaleFactor),
            spent: Math.round(e.spent)
        }));

        // Échelle verticale basée sur le maximum réel (et au moins 1)
        let maxVal = 1;
        normalizedEntries.forEach(out => {
            if (out.budget > maxVal) maxVal = out.budget;
            if (out.spent > maxVal) maxVal = out.spent;
        });

        normalizedEntries.forEach(data => {
            const budgetHeight = Math.min(82, (data.budget / maxVal) * 80);
            const spentHeight = Math.min(82, (data.spent / maxVal) * 80);
            const rate = data.budget > 0 ? ((data.spent / data.budget) * 100).toFixed(0) : (data.spent > 0 ? '100' : '0');

            const group = document.createElement('div');
            group.className = 'chart-bar-group';
            group.innerHTML = `
                <div class="chart-bars">
                    <div class="bar-budget" style="height: ${budgetHeight}%;" title="${escapeHtml(data.fullTitle)} — Budget: ${data.budget.toLocaleString()} ${escapeHtml(fin.currency)}">
                        <span class="chart-bar-value" style="color: var(--color-primary-light);">${formatCompactAmount(data.budget)}</span>
                    </div>
                    <div class="bar-spent" style="height: ${spentHeight}%;" title="${escapeHtml(data.fullTitle)} — Dépense liquidée: ${data.spent.toLocaleString()} ${escapeHtml(fin.currency)}">
                        <span class="chart-bar-value" style="color: var(--color-rose);">${formatCompactAmount(data.spent)}</span>
                    </div>
                </div>
                <div class="chart-label" title="${escapeHtml(data.fullTitle)}">
                    <div>${escapeHtml(data.title)}</div>
                    <strong style="color: var(--color-emerald); font-size: 0.75rem;">DR: ${rate}%</strong>
                </div>
            `;
            container.appendChild(group);
        });
    }

    function renderAgentsStatusList() {
        if (AGENTS.updateAgentSPECFromDb) AGENTS.updateAgentSPECFromDb();
        const list = document.getElementById('agents-status-list');
        list.innerHTML = '';

        for (const [id, agent] of Object.entries(AGENTS.AGENTS)) {
            const item = document.createElement('div');
            item.className = 'agent-status-item';
            item.innerHTML = `
                <div class="agent-avatar-circle" style="border-color: ${agent.color}; background: ${agent.color}20;">
                    ${agent.avatar}
                </div>
                <div class="agent-meta-info">
                    <div class="agent-meta-name">${agent.name}</div>
                    <div class="agent-meta-role">${agent.role}</div>
                </div>
                <div class="agent-status-pulse" style="background-color: ${agent.color}; box-shadow: 0 0 8px ${agent.color};"></div>
            `;
            list.appendChild(item);
        }
    }

    function renderDashboardCalendar(events) {
        const list = document.getElementById('dashboard-calendar-list');
        list.innerHTML = '';
        
        events.slice(0, 3).forEach(e => {
            const item = document.createElement('li');
            item.className = 'calendar-item';
            
            let color = 'var(--color-primary)';
            if (e.type === 'mission') color = 'var(--color-rose)';
            if (e.type === 'audit') color = 'var(--color-amber)';

            item.style.borderLeftColor = color;
            item.innerHTML = `
                <div class="cal-details">
                    <span class="cal-title">${e.title}</span>
                    <span class="cal-desc">${e.description}</span>
                </div>
                <span class="cal-date-badge">${new Date(e.date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}</span>
            `;
            list.appendChild(item);
        });
    }

    function renderLogFeed() {
        const feed = document.getElementById('dashboard-log-feed');
        if (!feed) return;
        feed.innerHTML = '';

        const state = DB.getDbState();
        state.logs.slice(0, 10).forEach(log => {
            const time = new Date(log.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const entry = document.createElement('div');
            entry.className = `log-entry log-${log.category.replace(/ /g, '')}`;
            entry.innerHTML = `
                <span class="log-timestamp">[${time}]</span>
                <span class="log-cat" style="color: ${getAgentColor(log.category)};">${log.category} :</span>
                <span class="log-text">${log.text}</span>
            `;
            feed.appendChild(entry);
        });
    }

    function getAgentColor(catName) {
        if (catName === 'Chef de Projet') return 'var(--color-indigo)';
        if (catName === 'Suivi-Evaluation') return 'var(--color-rose)';
        if (catName === 'Programme') return 'var(--color-cyan)';
        if (catName === 'Comptable') return 'var(--color-amber)';
        if (catName === 'Finances') return 'var(--color-emerald)';
        return 'var(--color-primary-light)';
    }

    // --- RENDU D'ONGLET : Cadre Logique & Indicateurs MEAL ---
    function mealStatusClass(statut) {
        if (statut === 'Atteint') return 'meal-status-atteint';
        if (statut === 'En bonne voie') return 'meal-status-bonnevoie';
        if (statut === 'À risque') return 'meal-status-risque';
        return 'meal-status-retard';
    }

    function renderIndicators() {
        const grid = document.getElementById('indicators-grid');
        const summaryStrip = document.getElementById('meal-summary-strip');
        if (!grid) return;
        grid.innerHTML = '';

        const all = (DB.getIndicators() || []).map((ind, idx) => API.normalizeMealIndicator(ind, idx));
        const niveauFilter = (document.getElementById('meal-filter-niveau') || {}).value || 'all';
        const statutFilter = (document.getElementById('meal-filter-statut') || {}).value || 'all';

        // Bandeau de synthèse MEAL
        if (summaryStrip) {
            const counts = { 'Atteint': 0, 'En bonne voie': 0, 'À risque': 0, 'En retard': 0 };
            let sumPct = 0;
            all.forEach(i => {
                if (counts[i.statut] !== undefined) counts[i.statut]++;
                sumPct += Math.min(100, Math.max(0, Number(i.tauxAtteinte) || 0));
            });
            const avg = all.length > 0 ? (sumPct / all.length).toFixed(1) : '0.0';
            summaryStrip.innerHTML = `
                <div class="meal-stat-pill"><span>Total</span><strong>${all.length}</strong></div>
                <div class="meal-stat-pill meal-pill-atteint"><span>✅ Atteint</span><strong>${counts['Atteint']}</strong></div>
                <div class="meal-stat-pill meal-pill-bonnevoie"><span>🟢 En bonne voie</span><strong>${counts['En bonne voie']}</strong></div>
                <div class="meal-stat-pill meal-pill-risque"><span>🟡 À risque</span><strong>${counts['À risque']}</strong></div>
                <div class="meal-stat-pill meal-pill-retard"><span>🔴 En retard</span><strong>${counts['En retard']}</strong></div>
                <div class="meal-stat-pill meal-pill-avg"><span>Taux moyen</span><strong>${avg}%</strong></div>
            `;
        }

        const filtered = all.filter(ind => {
            if (niveauFilter !== 'all' && ind.niveau !== niveauFilter) return false;
            if (statutFilter !== 'all' && ind.statut !== statutFilter) return false;
            return true;
        });

        if (filtered.length === 0) {
            grid.innerHTML = `<div class="meal-empty-state">${all.length === 0
                ? 'Aucun indicateur MEAL enregistré sur ce projet. Cliquez sur « + Nouvel Indicateur MEAL » pour commencer.'
                : 'Aucun indicateur ne correspond aux filtres sélectionnés.'}</div>`;
            return;
        }

        filtered.forEach(ind => {
            const pct = Number(ind.tauxAtteinte) || 0;
            const cappedPercent = Math.min(100, Math.max(0, pct));
            const statusCls = mealStatusClass(ind.statut);
            const readingsCount = Array.isArray(ind.historique) ? ind.historique.length : 0;
            const latestReading = readingsCount > 0 ? ind.historique[0] : null;
            const unitTxt = ind.unite ? ' ' + escapeHtml(ind.unite) : '';

            const card = document.createElement('div');
            card.className = 'indicator-card meal-card';
            card.innerHTML = `
                <div class="ind-card-header">
                    <div class="meal-badges-left">
                        <span class="ind-code-badge">${escapeHtml(ind.code)}</span>
                        <span class="meal-level-badge">${escapeHtml(ind.niveau)}</span>
                    </div>
                    <span class="meal-status-badge ${statusCls}">${escapeHtml(ind.statut)}</span>
                </div>

                <div class="ind-name">${escapeHtml(ind.titre)}</div>
                <div class="meal-sdg-line">${escapeHtml(ind.sdg)}</div>

                <div class="ind-progress-section">
                    <div class="meal-progress-headline">
                        <span class="meal-ratio"><strong>${Number(ind.currentValue).toLocaleString()}</strong> / ${Number(ind.target).toLocaleString()}${unitTxt}</span>
                        <span class="meal-percent ${statusCls}">${pct.toFixed(1)}%</span>
                    </div>
                    <div class="ind-progress-bar-bg">
                        <div class="ind-progress-bar-fill ${statusCls}" style="width: ${cappedPercent}%;"></div>
                    </div>
                    <div class="ind-values-row">
                        <span>Base : ${Number(ind.baseline).toLocaleString()}${unitTxt}</span>
                        <span>Fréq. : ${escapeHtml(ind.frequence)}</span>
                        <span>Màj : ${escapeHtml(ind.lastUpdated || '—')}</span>
                    </div>
                </div>

                <div class="meal-meta-grid">
                    <div><span>Responsable :</span> <strong>${escapeHtml(ind.responsable || 'Non défini')}</strong></div>
                    <div><span>Source :</span> <strong>${escapeHtml(ind.sourceVerification || 'Non renseignée')}</strong></div>
                </div>

                ${ind.leconsApprises ? `<div class="meal-learning-box"><strong>💡 Redevabilité / Apprentissage :</strong> ${escapeHtml(ind.leconsApprises)}</div>` : ''}
                ${latestReading ? `<div class="meal-last-reading">🗂️ Dernier relevé (${escapeHtml(latestReading.date)}) : <strong>${Number(latestReading.valeur).toLocaleString()}${unitTxt}</strong>${latestReading.commentaire ? ' — ' + escapeHtml(latestReading.commentaire) : ''} <small>(${readingsCount} relevé${readingsCount > 1 ? 's' : ''})</small></div>` : ''}

                <div class="ind-footer-row meal-card-actions">
                    <button class="btn btn-primary btn-sm" onclick="app.showMealReadingModal('${escapeHtml(ind.id)}')">
                        📊 Relevé (${readingsCount})
                    </button>
                    <button class="btn btn-outline-primary btn-sm" onclick="app.showEditIndicatorModal('${escapeHtml(ind.id)}')">
                        ✏️ Modifier
                    </button>
                    <button class="btn btn-outline-danger btn-sm" onclick="app.deleteIndicator('${escapeHtml(ind.id)}')" title="Supprimer cet indicateur">
                        🗑️
                    </button>
                </div>
            `;
            grid.appendChild(card);
        });
    }

    function showUpdateIndicatorPrompt(indId) {
        showMealReadingModal(indId);
    }

    function showMealReadingModal(indId) {
        const list = (DB.getIndicators() || []).map((ind, idx) => API.normalizeMealIndicator(ind, idx));
        const ind = list.find(i => i.id === indId);
        if (!ind) return;

        document.getElementById('reading-error').innerText = '';
        document.getElementById('reading-ind-id').value = ind.id;
        document.getElementById('reading-date').value = new Date().toISOString().split('T')[0];
        document.getElementById('reading-value').value = ind.currentValue;
        document.getElementById('reading-status').value = 'AUTO';
        document.getElementById('reading-comment').value = '';
        document.getElementById('reading-lecons').value = ind.leconsApprises || '';

        const unitTxt = ind.unite ? ' ' + escapeHtml(ind.unite) : '';
        document.getElementById('meal-reading-header').innerHTML = `
            <div class="meal-reading-title"><strong>${escapeHtml(ind.code)}</strong> — ${escapeHtml(ind.titre)}</div>
            <div class="meal-reading-stats">
                <span>Niveau : <strong>${escapeHtml(ind.niveau)}</strong></span>
                <span>Progression : <strong>${Number(ind.currentValue).toLocaleString()} / ${Number(ind.target).toLocaleString()}${unitTxt} (${Number(ind.tauxAtteinte).toFixed(1)}%)</strong></span>
                <span class="meal-status-badge ${mealStatusClass(ind.statut)}">${escapeHtml(ind.statut)}</span>
            </div>
        `;

        const histBox = document.getElementById('meal-history-list');
        const hist = Array.isArray(ind.historique) ? ind.historique : [];
        if (hist.length === 0) {
            histBox.innerHTML = '<div class="meal-history-empty">Aucun relevé terrain enregistré pour cet indicateur.</div>';
        } else {
            histBox.innerHTML = hist.map(r => `
                <div class="meal-history-item">
                    <div class="meal-history-top">
                        <strong>📅 ${escapeHtml(r.date)}</strong>
                        <span class="meal-history-val">${Number(r.valeur).toLocaleString()}${unitTxt}</span>
                    </div>
                    ${r.commentaire ? `<div class="meal-history-comment">${escapeHtml(r.commentaire)}</div>` : ''}
                    <div class="meal-history-author">Saisi par : ${escapeHtml(r.auteur || 'Suivi-Evaluation')}</div>
                </div>
            `).join('');
        }

        document.getElementById('meal-reading-modal').classList.remove('hidden');
    }

    function closeMealReadingModal() {
        document.getElementById('meal-reading-modal').classList.add('hidden');
    }

    async function submitMealReadingForm(e) {
        e.preventDefault();
        const indId = document.getElementById('reading-ind-id').value;
        const date = document.getElementById('reading-date').value;
        const valeur = Number(document.getElementById('reading-value').value);
        const statut = document.getElementById('reading-status').value;
        const commentaire = document.getElementById('reading-comment').value.trim();
        const leconsApprises = document.getElementById('reading-lecons').value.trim();
        const errBox = document.getElementById('reading-error');
        const btn = document.getElementById('reading-submit-btn');

        errBox.innerText = '';
        if (!isFinite(valeur)) {
            errBox.innerText = 'Veuillez saisir une valeur numérique valide.';
            return;
        }
        btn.disabled = true;
        try {
            await API.addMealReading(indId, { date, valeur, commentaire, leconsApprises, statut });
            renderAll();
            showMealReadingModal(indId);
        } catch (err) {
            errBox.innerText = err.message || 'Impossible d\'enregistrer le relevé.';
        } finally {
            btn.disabled = false;
        }
    }

    async function deleteIndicator(indId) {
        const list = DB.getIndicators() || [];
        const ind = list.find(i => i.id === indId);
        if (!ind) return;
        if (!confirm(`Supprimer définitivement l'indicateur « ${ind.code} — ${ind.titre || ind.name} » ?`)) return;
        try {
            await API.deleteMealIndicator(indId);
            renderAll();
        } catch (err) {
            alert('Suppression impossible : ' + err.message);
        }
    }

    // --- RENDU D'ONGLET : Kanban ---
    function renderKanban() {
        const filter = document.getElementById('kanban-quarter-filter').value;
        
        // Vider les colonnes
        document.getElementById('cards-todo').innerHTML = '';
        document.getElementById('cards-in_progress').innerHTML = '';
        document.getElementById('cards-review').innerHTML = '';
        document.getElementById('cards-done').innerHTML = '';

        const activities = DB.getActivities();
        const counts = { todo: 0, in_progress: 0, review: 0, done: 0 };

        activities.forEach(act => {
            // Filtrer par trimestre
            if (filter !== 'all' && act.quarter !== filter) return;

            counts[act.status]++;

            const card = document.createElement('div');
            card.className = 'kanban-card';
            card.setAttribute('draggable', 'true');
            card.innerHTML = `
                <div class="kcard-header">
                    <span class="kcard-code">${act.code}</span>
                    <span class="kcard-quarter">${act.quarter}</span>
                </div>
                <div class="kcard-title">${act.title}</div>
                <div class="kcard-meta">
                    <span class="kcard-budget" title="Budget engagé">${act.budget.toLocaleString()} $</span>
                    <span class="kcard-agent">${act.assignedTo}</span>
                    <select class="kcard-status-select" onchange="app.changeActivityStatus('${act.id}', this.value)">
                        <option value="todo" ${act.status === 'todo' ? 'selected' : ''}>À Faire</option>
                        <option value="in_progress" ${act.status === 'in_progress' ? 'selected' : ''}>En Cours</option>
                        <option value="review" ${act.status === 'review' ? 'selected' : ''}>En Revue</option>
                        <option value="done" ${act.status === 'done' ? 'selected' : ''}>Terminé</option>
                    </select>
                </div>
            `;
            
            document.getElementById(`cards-${act.status}`).appendChild(card);
        });

        // Renseigner les compteurs
        document.getElementById('count-todo').innerText = counts.todo;
        document.getElementById('count-in_progress').innerText = counts.in_progress;
        document.getElementById('count-review').innerText = counts.review;
        document.getElementById('count-done').innerText = counts.done;
    }

    function changeActivityStatus(actId, newStatus) {
        DB.updateActivity(actId, { status: newStatus });

        // Ajuster automatiquement les dépenses liquidées lors de la complétion si non encore enregistrées
        const activities = DB.getActivities();
        const act = activities.find(a => a.id === actId);

        if (newStatus === 'done' && act && Number(act.spent) === 0 && Number(act.budget) > 0) {
            DB.addTransaction({
                activityId: act.id,
                description: `Liquidation activité ${act.code} : ${act.title}`,
                amount: Number(act.budget),
                type: "expense",
                status: "approved",
                loggedBy: "Comptable"
            });
        }

        renderAll();
    }

    // --- RENDU D'ONGLET : Centre de Documents ---
    function renderDocumentsTable(documents) {
        const tbody = document.getElementById('documents-table-body');
        tbody.innerHTML = '';

        documents.forEach(doc => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>📁 ${doc.name}</strong></td>
                <td>${doc.date}</td>
                <td><span class="badge-review">${doc.type}</span></td>
                <td>${doc.size}</td>
                <td>${doc.uploadedBy}</td>
                <td>
                    <button class="btn btn-outline-primary btn-sm" onclick="alert('Téléchargement du fichier de terrain (${doc.name}) simulé avec succès.')">
                        ⬇ Ouvrir
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    }

    function getSectorAvatar(sector) {
        if (sector.includes("Environnement")) return "🌿";
        if (sector.includes("Agri")) return "🚜";
        if (sector.includes("Genre")) return "♀";
        if (sector.includes("Santé")) return "🏥";
        return "🧬";
    }
    function getSectorColor(sector) {
        if (sector.includes("Environnement")) return "#22c55e";
        if (sector.includes("Agri")) return "#eab308";
        if (sector.includes("Genre")) return "#ec4899";
        if (sector.includes("Santé")) return "#ef4444";
        return "#64748b";
    }
    function getSectorSDG(sector) {
        if (sector.includes("Environnement")) return "ODD 7 / ODD 13";
        if (sector.includes("Agri")) return "ODD 2 / ODD 15";
        if (sector.includes("Genre")) return "ODD 5 - Égalité des Sexes";
        if (sector.includes("Santé")) return "ODD 3 - Bonne Santé";
        return "ODD 11 - Villes Durables";
    }

    // Traiter la soumission d'un TDR (Appel API externe ou locale)
    async function processTDRSubmission() {
        const text = document.getElementById('tdr-input-text').value;
        if (!text.trim()) {
            alert("Veuillez coller le contenu des Termes de Référence (TDR) avant d'analyser.");
            return;
        }

        const btn = document.querySelector('button[onclick="app.processTDRSubmission()"]');
        const originalText = btn.innerHTML;
        btn.innerHTML = "⏳ Analyse en cours via API...";
        btn.disabled = true;

        try {
            let proposal = null;
            let sectorDetected = null;

            if (window.USE_BACKEND) {
                // Tenter d'utiliser Gemini via le serveur backend
                const apiRes = await fetch('/api/analyze-tdr', {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({ tdrText: text })
                });

                const data = await apiRes.json().catch(() => ({}));
                if (isQuotaError(apiRes.status, data.code)) {
                    DB.logEvent("SYSTEM", `Quota IA atteint : ${data.error}`);
                    refreshBillingStatus();
                    showBillingModal(data.error || "Quota mensuel d'analyses IA atteint.");
                    return;
                }
                if (!apiRes.ok || data.error) {
                    if (data.error === "apiKey_missing") {
                        DB.logEvent("SYSTEM", "Clé API Gemini absente côté serveur (.env). Analyse sectorielle de repli activée.");
                    } else {
                        DB.logEvent("SYSTEM", `Analyse Gemini indisponible (${data.error || 'HTTP ' + apiRes.status}). Repli local.`);
                    }
                    await AGENTS.analyzeTDRWithExternalAPI(text);
                } else if (data.sector) {
                        refreshBillingStatus();
                        sectorDetected = data.sector;
                        DB.logEvent("SYSTEM", `TDR analysé par Gemini ! Secteur détecté : ${data.sector}`);
                        
                        // Mettre à jour les métadonnées de l'agent spécialiste dans la DB
                        DB.updateSpecialistAgent({
                            sector: data.sector,
                            title: data.title || `Expert en ${data.sector}`,
                            avatar: getSectorAvatar(data.sector),
                            color: getSectorColor(data.sector),
                            bio: `Analyste d'expertise sectorielle en ${data.sector} pour la GESTION DES PROJETS ET PROGRAMME DU MALI.`,
                            sdg: getSectorSDG(data.sector),
                            recommendation: data.recommendation
                        });
                        
                        // Mettre à jour l'agent en mémoire
                        AGENTS.updateAgentSPECFromDb();
                }
            } else {
                // Serveur injoignable : analyse sémantique locale (mots-clés)
                await AGENTS.analyzeTDRWithExternalAPI(text);
            }

            // Générer la proposition d'activité locale à insérer
            proposal = AGENTS.analyzeTDR(text);
            proposal.assignedTo = "Spécialiste";
            currentTDRProposal = proposal;

            // Afficher l'aperçu du résultat
            document.getElementById('tdr-res-title').innerText = proposal.title;
            document.getElementById('tdr-res-budget').innerText = `${proposal.budget.toLocaleString()} USD`;
            document.getElementById('tdr-res-quarter').innerText = proposal.quarter;
            document.getElementById('tdr-res-output').innerText = proposal.output;
            
            document.getElementById('tdr-result-container').classList.remove('hidden');
            
            // Re-rendre le tableau de bord
            renderAll();
        } catch (err) {
            alert("Erreur lors de l'analyse : " + err.message);
        } finally {
            btn.innerHTML = originalText;
            btn.disabled = false;
        }
    }

    function confirmTDRActivity() {
        if (!currentTDRProposal) return;

        // 1. Ajouter l'activité dans le Kanban
        const newAct = DB.addActivity({
            title: currentTDRProposal.title,
            budget: currentTDRProposal.budget,
            quarter: currentTDRProposal.quarter,
            output: currentTDRProposal.output,
            assignedTo: currentTDRProposal.assignedTo
        });

        // 2. Ajouter un enregistrement de document dans le centre documentaire
        DB.addDocument({
            name: `TDR_Atelier_${newAct.code.replace(/ /g, '')}.pdf`,
            type: "TDR Analysé",
            size: "145 KB",
            uploadedBy: "Programme (IA)"
        });

        // 3. Ajouter une provision budgétaire (engagement prévisionnel, non encore liquidé)
        DB.addTransaction({
            activityId: newAct.id,
            description: `Provision budgétaire : ${newAct.title}`,
            amount: newAct.budget,
            type: "provision",
            status: "pending",
            loggedBy: "Comptable"
        });

        alert(`Succès ! Nouvelle activité ${newAct.code} insérée dans le plan de travail. Budget alloué.`);
        
        // Reset l'UI du formulaire
        document.getElementById('tdr-input-text').value = '';
        document.getElementById('tdr-result-container').classList.add('hidden');
        currentTDRProposal = null;
        
        renderAll();
    }

    // Traiter un fichier de données terrain CSV
    function processCSVSubmission() {
        const text = document.getElementById('csv-input-text').value;
        if (!text.trim()) {
            alert("Veuillez copier/coller les lignes CSV pour l'analyse.");
            return;
        }

        try {
            const results = AGENTS.analyzeCSVData(text);
            
            // Rendre le tableau
            const tbody = document.getElementById('csv-res-tbody');
            tbody.innerHTML = '';

            results.forEach(res => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td><strong>${res.code}</strong></td>
                    <td>${res.count} relevés</td>
                    <td><strong class="text-primary">${res.mean} ${res.unit}</strong></td>
                    <td>± ${res.stdDev}</td>
                    <td><span class="text-green">${res.progressPercent}% cible</span></td>
                `;
                tbody.appendChild(tr);
            });

            // Insérer le document
            DB.addDocument({
                name: `Donnees_Terrain_Collecte_${Date.now().toString().substring(8)}.csv`,
                type: "Données de Terrain",
                size: `${Math.round(text.length / 100) / 10} KB`,
                uploadedBy: "Suivi-Évaluation (IA)"
            });

            document.getElementById('csv-result-container').classList.remove('hidden');
            document.getElementById('csv-input-text').value = '';
            
            // Re-rendre
            renderAll();
            alert("Données statistiques de terrain intégrées avec succès. Indicateurs réévalués !");
        } catch (e) {
            alert("Erreur lors de l'analyse statistique : " + e.message);
        }
    }

    // --- RENDU D'ONGLET : Rapports ---
    function previewAgentReport(agentId) {
        const report = AGENTS.generateAgentReport(agentId);
        showReportModal(report.title, report.contentHtml);
    }

    function previewFinalReport() {
        const report = AGENTS.generateFinalDecisionReport();
        showReportModal(report.title, report.contentHtml);
    }

    function previewAgentTDR() {
        const agentId = document.getElementById('tdr-agent-selector').value;
        const report = AGENTS.generateAgentTDR(agentId);
        showReportModal(report.title, report.contentHtml);
    }

    function showReportModal(title, html) {
        document.getElementById('modal-report-title').innerText = title;
        const plan = (window.BILLING_STATUS && window.BILLING_STATUS.plan)
            || (window.CURRENT_USER && String(window.CURRENT_USER.plan || 'FREE').toUpperCase())
            || 'FREE';
        const hasWatermark = window.BILLING_STATUS ? !!window.BILLING_STATUS.watermark : (plan === 'FREE');
        const watermarkHtml = hasWatermark
            ? `<div class="report-free-watermark">🔒 Export Découverte (Plan FREE) — G-Projets Mali • Passez au plan PRO ou ENTERPRISE pour des exports officiels sans filigrane — MAÏDJOUR CONSULTING (+223 74 70 54 75)</div>`
            : '';
        document.getElementById('modal-report-body').innerHTML = html + watermarkHtml;
        document.getElementById('report-modal').classList.remove('hidden');
    }

    function closeReportModal() {
        document.getElementById('report-modal').classList.add('hidden');
    }

    function setExportFeedback(html, isError = false) {
        ['meal-export-feedback', 'reports-export-feedback'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.classList.remove('hidden');
            el.classList.toggle('export-feedback-error', !!isError);
            el.innerHTML = html;
        });
    }

    async function exportProjectReport(format, btnEl) {
        if (!API.isAuthenticated() || !window.CURRENT_PROJECT_ID) {
            setExportFeedback('🔒 Connectez-vous et sélectionnez un projet enregistré sur le serveur pour générer un export Excel/Word.', true);
            if (!API.isAuthenticated()) showAuthModal('login');
            return;
        }

        const isExcel = format === 'excel';
        const label = isExcel ? 'Excel (.xlsx)' : 'Word (.docx)';
        const prevText = btnEl ? btnEl.innerHTML : '';
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = isExcel ? '⏳ Génération Excel…' : '⏳ Génération Word…';
        }
        setExportFeedback(`⏳ Génération du rapport ${label} en cours…`);

        try {
            // S'assurer que les dernières modifications locales sont persistées avant l'export
            await API.flushPendingSave();
            const url = `/api/projects/${encodeURIComponent(window.CURRENT_PROJECT_ID)}/export/${isExcel ? 'excel' : 'word'}`;
            const res = await fetch(url, {
                method: 'GET',
                headers: { 'Authorization': 'Bearer ' + API.getToken() }
            });
            if (!res.ok) {
                const errBody = await res.json().catch(() => ({}));
                throw new Error(errBody.error || `HTTP ${res.status}`);
            }

            const blob = await res.blob();
            const dispo = res.headers.get('Content-Disposition') || '';
            const match = dispo.match(/filename="([^"]+)"/i);
            const filename = match ? match[1] : `Rapport_MEAL.${isExcel ? 'xlsx' : 'docx'}`;
            const watermarked = res.headers.get('X-Export-Watermark') === 'FREE';

            const dlUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = dlUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);

            DB.logEvent('SYSTEM', `Rapport ${label} téléchargé (${filename}${watermarked ? ' — filigrane FREE' : ' — export officiel'}).`);

            if (watermarked) {
                setExportFeedback(
                    `✅ Fichier <strong>${escapeHtml(filename)}</strong> téléchargé (avec mention d'évaluation FREE). ` +
                    `<button type="button" class="btn-link-upgrade" onclick="app.showBillingModal()">⭐ Passer Pro / Facture pour retirer le filigrane</button>`
                );
            } else {
                setExportFeedback(`✅ Livrable officiel <strong>${escapeHtml(filename)}</strong> téléchargé sans filigrane.`);
            }
        } catch (err) {
            setExportFeedback(`❌ Échec de l'export ${label} : ${escapeHtml(err.message)}`, true);
        } finally {
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = prevText;
            }
        }
    }

    // --- RENDU D'ONGLET : Console de Coordination (Chat) ---
    function renderChatAgentsList() {
        if (AGENTS.updateAgentSPECFromDb) AGENTS.updateAgentSPECFromDb();
        const list = document.getElementById('chat-members-list');
        list.innerHTML = '';

        for (const [id, agent] of Object.entries(AGENTS.AGENTS)) {
            const card = document.createElement('div');
            card.className = 'chat-member-card';
            card.innerHTML = `
                <span class="cmc-avatar">${agent.avatar}</span>
                <div>
                    <div class="cmc-name">${agent.name}</div>
                    <div style="font-size: 0.7rem; color: var(--text-muted);">${agent.role}</div>
                </div>
            `;
            list.appendChild(card);
        }
    }

    function sendAgentInitialWelcome() {
        const container = document.getElementById('chat-messages-container');
        container.innerHTML = '';
        appendChatMessage("PM", "Bonjour ! Je suis le Chef de Projet (PM) de l'équipe de coordination de la GESTION DES PROJETS ET PROGRAMME DU MALI.\n\nMes collaborateurs Comptable, Financier, Programme, Suivi-Évaluation et Spécialiste Sectoriel sont connectés. Comment puis-je vous aider ?\n\nVous pouvez me demander un bilan financier, un bilan d'évaluation ODD, lancer une réunion d'alignement inter-agents (tapez 'lancer une réunion'), ou déposer vos TDR pour analyse.");
    }

    function appendChatMessage(senderId, text) {
        const container = document.getElementById('chat-messages-container');
        const bubble = document.createElement('div');
        
        const isUser = senderId === 'USER';
        bubble.className = `chat-bubble ${isUser ? 'user-bubble' : ''}`;
        
        const avatar = isUser ? '👤' : AGENTS.AGENTS[senderId].avatar;
        const name = isUser ? 'Vous (Directeur National)' : AGENTS.AGENTS[senderId].name;
        
        bubble.innerHTML = `
            <div class="bubble-avatar">${avatar}</div>
            <div class="bubble-content">
                <div class="bubble-sender sender-${senderId}">${name}</div>
                <div class="bubble-text">${text}</div>
            </div>
        `;
        
        container.appendChild(bubble);
        container.scrollTop = container.scrollHeight;
    }

    async function sendUserMessage() {
        const input = document.getElementById('chat-user-input');
        const text = input.value.trim();
        if (!text) return;

        appendChatMessage('USER', text);
        input.value = '';

        if (window.USE_BACKEND) {
            // Extraire l'historique récent de l'UI
            const history = [];
            const bubbles = document.querySelectorAll('.chat-bubble');
            bubbles.forEach(b => {
                const nameNode = b.querySelector('.bubble-sender');
                const textNode = b.querySelector('.bubble-text');
                if (nameNode && textNode) {
                    history.push({
                        sender: nameNode.innerText,
                        text: textNode.innerText
                    });
                }
            });

            // Afficher l'indicateur de saisie global
            const indicator = document.getElementById('agent-typing-indicator');
            document.getElementById('typing-avatar').innerText = "🧬";
            document.getElementById('typing-name').innerText = "Coordination IA";
            indicator.classList.remove('hidden');

            try {
                const dbSpec = DB.getSpecialistAgent();
                const chatRes = await fetch('/api/chat', {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({
                        message: text,
                        history: history,
                        currentSector: dbSpec.sector
                    })
                });

                const steps = await chatRes.json().catch(() => ({}));
                indicator.classList.add('hidden');
                if (isQuotaError(chatRes.status, steps.code)) {
                    DB.logEvent("SYSTEM", `Quota console d'agents atteint : ${steps.error}`);
                    refreshBillingStatus();
                    const container = document.getElementById('chat-messages-container');
                    const bubble = document.createElement('div');
                    bubble.className = 'chat-bubble';
                    bubble.innerHTML = `
                        <div class="bubble-avatar">🔒</div>
                        <div class="bubble-content">
                            <div class="bubble-sender sender-PM">Limite de Quota Atteinte</div>
                            <div class="bubble-text">
                                ${escapeHtml(steps.error || "Votre quota journalier de messages d'agents est atteint.")}
                                <div class="mt-10"><button class="btn btn-primary" onclick="app.showBillingModal()">⭐ Passer Pro / Demander une facture</button></div>
                            </div>
                        </div>`;
                    container.appendChild(bubble);
                    container.scrollTop = container.scrollHeight;
                    return;
                }
                if (chatRes.ok && Array.isArray(steps)) {
                    refreshBillingStatus();
                    executeCoordinationSequence(steps.filter(s => AGENTS.AGENTS[s.agent]), 0);
                } else {
                    DB.logEvent("SYSTEM", steps.error === "apiKey_missing"
                        ? "Clé API Gemini absente côté serveur (.env). Réponses de coordination simulées."
                        : `IA serveur indisponible (${steps.error || 'HTTP ' + chatRes.status}). Réponses simulées.`);
                    const localSteps = AGENTS.runAgentCoordination(text);
                    executeCoordinationSequence(localSteps, 0);
                }
            } catch (err) {
                console.error("[Chat API Error]", err);
                indicator.classList.add('hidden');
                const localSteps = AGENTS.runAgentCoordination(text);
                executeCoordinationSequence(localSteps, 0);
            }
        } else {
            // Simulation locale
            const steps = AGENTS.runAgentCoordination(text);
            executeCoordinationSequence(steps, 0);
        }
    }

    function sendSuggestedQuery(text) {
        const input = document.getElementById('chat-user-input');
        if (input) {
            input.value = text;
            sendUserMessage();
        }
    }

    function executeCoordinationSequence(steps, index) {
        const indicator = document.getElementById('agent-typing-indicator');
        
        if (index >= steps.length) {
            indicator.classList.add('hidden');
            return;
        }

        const step = steps[index];
        const agent = AGENTS.AGENTS[step.agent];

        // Configurer l'indicateur de saisie
        document.getElementById('typing-avatar').innerText = agent.avatar;
        document.getElementById('typing-name').innerText = agent.name;
        indicator.classList.remove('hidden');
        
        // Auto-scroll pour voir l'indicateur
        const container = document.getElementById('chat-messages-container');
        container.scrollTop = container.scrollHeight;

        // Délai de réflexion simulé
        setTimeout(() => {
            indicator.classList.add('hidden');
            
            // Enregistrer la pensée dans les logs techniques
            DB.logEvent(agent.name, `[Pensée de coordination] ${step.thought}`);
            
            // Afficher le message d'agent
            appendChatMessage(step.agent, step.message);
            
            // Étape suivante
            executeCoordinationSequence(steps, index + 1);
        }, 1500);
    }

    function clearChat() {
        sendAgentInitialWelcome();
    }

    // --- RENDU D'ONGLET : Exploration Database ---
    function renderDatabaseTable() {
        const tableData = DB.getDbState()[activeDbTable] || [];
        
        const thead = document.querySelector('#db-data-table thead');
        const tbody = document.querySelector('#db-data-table tbody');
        
        thead.innerHTML = '';
        tbody.innerHTML = '';

        if (tableData.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted);">Table vide.</td></tr>';
            return;
        }

        // Récupérer les clés pour former les en-têtes
        const keys = Object.keys(tableData[0]);
        
        const headerTr = document.createElement('tr');
        keys.forEach(k => {
            const th = document.createElement('th');
            th.innerText = k;
            headerTr.appendChild(th);
        });
        thead.appendChild(headerTr);

        // Peupler le tableau
        tableData.forEach(row => {
            const tr = document.createElement('tr');
            keys.forEach(k => {
                const td = document.createElement('td');
                const val = row[k];
                if (typeof val === 'object' && val !== null) {
                    td.innerText = JSON.stringify(val);
                } else {
                    td.innerText = val;
                }
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });
    }

    // Exporter la DB locale en fichier JSON
    function exportDatabase() {
        const stateStr = JSON.stringify(DB.getDbState(), null, 2);
        if (!stateStr) return;

        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(stateStr);
        const downloadAnchor = document.createElement('a');
        downloadAnchor.setAttribute("href", dataStr);
        downloadAnchor.setAttribute("download", "pnud_db_backup.json");
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        
        DB.logEvent("SYSTEM", "Base de données exportée avec succès sous format JSON.");
    }

    // Importer une DB locale depuis un fichier JSON
    function importDatabase(event) {
        const file = event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async function(e) {
            try {
                const parsed = JSON.parse(e.target.result);
                // Vérification simple du schéma
                if (parsed.project && parsed.activities && parsed.indicators) {
                    delete parsed._meta;
                    DB.saveDbState(parsed);
                    if (window.GPROJETS_API) await window.GPROJETS_API.flushPendingSave();
                    alert("Import de la base de données de la GESTION DES PROJETS ET PROGRAMME DU MALI effectué avec succès. Rechargement...");
                    location.reload();
                } else {
                    alert("Erreur de schéma : Le fichier JSON ne correspond pas à une base de GESTION DES PROJETS ET PROGRAMME DU MALI valide.");
                }
            } catch (err) {
                alert("Erreur lors de la lecture du fichier JSON : " + err.message);
            }
        };
        reader.readAsText(file);
    }

    // --- Gestion des Formulaires et Modals ---
    function showNewActivityModal() {
        const select = document.getElementById('act-output');
        if (select) {
            const state = DB.getDbState();
            const existing = [...new Set((state.activities || []).map(a => String(a.output || '').trim()).filter(Boolean))];
            const options = existing.length > 0
                ? existing
                : ['Produit 1 : Composante Principale', 'Produit 2 : Renforcement & Inclusion', 'Produit 3 : Suivi & Gouvernance'];
            select.innerHTML = '';
            options.forEach(label => {
                const opt = document.createElement('option');
                opt.value = label;
                opt.innerText = label;
                select.appendChild(opt);
            });
        }
        document.getElementById('activity-modal').classList.remove('hidden');
    }

    function closeActivityModal() {
        document.getElementById('activity-modal').classList.add('hidden');
    }

    function submitActivityForm(e) {
        e.preventDefault();
        const title = document.getElementById('act-title').value;
        const budget = parseInt(document.getElementById('act-budget').value);
        const quarter = document.getElementById('act-quarter').value;
        const output = document.getElementById('act-output').value;
        const assignedTo = document.getElementById('act-assigned').value;

        const newAct = DB.addActivity({ title, budget, quarter, output, assignedTo });

        // Enregistrer la provision budgétaire (prévisionnelle, non encore liquidée)
        DB.addTransaction({
            activityId: newAct.id,
            description: `Provision : ${title}`,
            amount: budget,
            type: "provision",
            status: "pending",
            loggedBy: "Comptable"
        });

        closeActivityModal();
        document.getElementById('activity-form').reset();
        renderAll();

        alert("Activité enregistrée avec succès.");
    }

    function showNewIndicatorModal() {
        document.getElementById('indicator-form').reset();
        document.getElementById('ind-id').value = '';
        document.getElementById('ind-baseline').value = '0';
        document.getElementById('ind-current').value = '0';
        document.getElementById('ind-niveau').value = 'Produit';
        document.getElementById('ind-frequence').value = 'Trimestrielle';
        document.getElementById('ind-statut').value = 'AUTO';
        document.getElementById('ind-error').innerText = '';
        document.getElementById('indicator-modal-title').innerText = 'Créer un Nouvel Indicateur MEAL';
        document.getElementById('ind-submit-btn').innerText = 'Enregistrer l\'Indicateur MEAL';
        document.getElementById('indicator-modal').classList.remove('hidden');
    }

    function showEditIndicatorModal(indId) {
        const list = (DB.getIndicators() || []).map((ind, idx) => API.normalizeMealIndicator(ind, idx));
        const ind = list.find(i => i.id === indId);
        if (!ind) return;

        document.getElementById('ind-id').value = ind.id;
        document.getElementById('ind-code').value = ind.code || '';
        document.getElementById('ind-name').value = ind.titre || '';
        document.getElementById('ind-niveau').value = ind.niveau || 'Produit';
        document.getElementById('ind-baseline').value = ind.baseline;
        document.getElementById('ind-target').value = ind.target;
        document.getElementById('ind-current').value = ind.currentValue;
        document.getElementById('ind-unit').value = ind.unite || '';
        document.getElementById('ind-frequence').value = ind.frequence || 'Trimestrielle';
        document.getElementById('ind-statut').value = ind.statut || 'AUTO';
        const sdgSel = document.getElementById('ind-sdg');
        if (sdgSel && Array.from(sdgSel.options).some(o => o.value === ind.sdg)) {
            sdgSel.value = ind.sdg;
        }
        document.getElementById('ind-responsable').value = ind.responsable || '';
        document.getElementById('ind-source').value = ind.sourceVerification || '';
        document.getElementById('ind-lecons').value = ind.leconsApprises || '';
        document.getElementById('ind-error').innerText = '';
        document.getElementById('indicator-modal-title').innerText = `Modifier l'Indicateur ${ind.code}`;
        document.getElementById('ind-submit-btn').innerText = 'Mettre à jour l\'Indicateur MEAL';
        document.getElementById('indicator-modal').classList.remove('hidden');
    }

    document.closeIndicatorModal = function() {
        document.getElementById('indicator-modal').classList.add('hidden');
    }

    async function submitIndicatorForm(e) {
        e.preventDefault();
        const indId = document.getElementById('ind-id').value.trim();
        const errBox = document.getElementById('ind-error');
        const btn = document.getElementById('ind-submit-btn');
        errBox.innerText = '';

        const baseline = Number(document.getElementById('ind-baseline').value) || 0;
        const target = Number(document.getElementById('ind-target').value);
        const curRaw = document.getElementById('ind-current').value;
        const currentValue = curRaw === '' ? baseline : Number(curRaw);

        const payload = {
            code: document.getElementById('ind-code').value.trim(),
            titre: document.getElementById('ind-name').value.trim(),
            niveau: document.getElementById('ind-niveau').value,
            baseline,
            target: isFinite(target) ? target : 0,
            currentValue: isFinite(currentValue) ? currentValue : baseline,
            unite: document.getElementById('ind-unit').value.trim(),
            frequence: document.getElementById('ind-frequence').value,
            statut: document.getElementById('ind-statut').value,
            sdg: document.getElementById('ind-sdg').value,
            responsable: document.getElementById('ind-responsable').value.trim(),
            sourceVerification: document.getElementById('ind-source').value.trim(),
            leconsApprises: document.getElementById('ind-lecons').value.trim()
        };

        btn.disabled = true;
        try {
            if (indId) {
                await API.updateMealIndicator(indId, payload);
            } else {
                await API.createMealIndicator(payload);
            }
            document.getElementById('indicator-modal').classList.add('hidden');
            document.getElementById('indicator-form').reset();
            renderAll();
        } catch (err) {
            errBox.innerText = err.message || 'Impossible d\'enregistrer l\'indicateur.';
        } finally {
            btn.disabled = false;
        }
    }

    // Rendre les fonctions d'interface accessibles à l'objet global window
    return {
        init,
        changeActivityStatus,
        processTDRSubmission,
        confirmTDRActivity,
        processCSVSubmission,
        previewAgentReport,
        previewFinalReport,
        closeReportModal,
        exportProjectReport,
        sendUserMessage,
        sendSuggestedQuery,
        clearChat,
        exportDatabase,
        importDatabase,
        showNewActivityModal,
        closeActivityModal,
        submitActivityForm,
        showNewIndicatorModal,
        showEditIndicatorModal,
        closeIndicatorModal: function() { document.getElementById('indicator-modal').classList.add('hidden'); },
        submitIndicatorForm,
        showUpdateIndicatorPrompt,
        renderIndicators,
        showMealReadingModal,
        closeMealReadingModal,
        submitMealReadingForm,
        deleteIndicator,
        previewAgentTDR,
        renderAll,
        showAuthModal,
        closeAuthModal,
        switchAuthMode,
        submitAuthForm,
        startOfflineDemo,
        logout,
        changeProject,
        showProjectModal,
        closeProjectModal,
        submitProjectForm,
        onProjectSeedChange,
        importProjectDocument,
        applyPendingImport,
        cancelPendingImport,
        editProjectBudget,
        showBillingModal,
        closeBillingModal,
        selectBillingPlan,
        updateBillingPricePreview,
        submitBillingRequest,
        viewBillingRequest,
        copyBillingReceipt,
        printBillingReceipt,
        deleteCurrentProject,
        resetCurrentProject
    };
})();
window.app = app;

// Lancer au chargement de la page
window.addEventListener('DOMContentLoaded', () => {
    app.init();
});
