/**
 * lib/exporter.js - Génération des rapports MEAL & AWP téléchargeables (Excel .xlsx et Word .docx)
 * Opéré par MAÏDJOUR CONSULTING — G-Projets Mali (Bamako, Mali)
 */
const ExcelJS = require('exceljs');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  HeadingLevel,
  AlignmentType,
  WidthType,
  BorderStyle,
  ShadingType,
  Header,
  Footer,
  PageNumber
} = require('docx');

const { normalizeIndicator, summarizeMealIndicators } = require('./meal');
const { getPlanConfig, OPERATOR_CONTACT } = require('./monetization');

const FREE_WATERMARK_TEXT =
  "Version d'évaluation — G-Projets Mali (Passez au plan PRO ou ONG/Projet pour un rapport officiel sans filigrane)";

function safeFileSlug(str) {
  return String(str || 'PROJET')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'PROJET';
}

function computeServerFinancials(projectData) {
  const s = projectData || {};
  const project = s.project || {};
  const activities = Array.isArray(s.activities) ? s.activities : [];
  const financials = Array.isArray(s.financials) ? s.financials : [];
  const currency = project.currency || 'USD';

  const approvedExpenses = financials.filter(tx =>
    tx && tx.status === 'approved' && (tx.type === 'expense' || !tx.type)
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
  const projectBudget = Number(project.budget) || 0;
  const budgetGlobal = projectBudget > 0 ? projectBudget : activitiesBudget;
  const deliveryRateNum = budgetGlobal > 0 ? (totalSpent / budgetGlobal) * 100 : 0;

  return {
    currency,
    budgetGlobal,
    activitiesBudget,
    totalSpent,
    remainingBudget: budgetGlobal - totalSpent,
    activityEffectiveSpent,
    deliveryRate: Number(deliveryRateNum.toFixed(1))
  };
}

function formatNum(n) {
  return (Number(n) || 0).toLocaleString('fr-FR');
}

function statusLabelAwp(status) {
  if (status === 'done') return 'Complétée';
  if (status === 'in_progress') return 'En cours';
  if (status === 'review') return 'En révision';
  return 'Planifiée';
}

function collectAllReadings(indicators) {
  const rows = [];
  indicators.forEach(ind => {
    (ind.historique || []).forEach(r => {
      rows.push({
        date: r.date || '',
        code: ind.code,
        titre: ind.titre,
        niveau: ind.niveau,
        valeur: Number(r.valeur) || 0,
        unite: ind.unite || '',
        commentaire: r.commentaire || '',
        auteur: r.auteur || 'Suivi-Evaluation'
      });
    });
  });
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// ======================================================================
//  1. EXPORT EXCEL (.xlsx) — 4 onglets structurés
// ======================================================================
async function buildExcelReport(projectData, user) {
  const planConfig = getPlanConfig(user && user.plan);
  const isFree = !!planConfig.watermark;

  const project = (projectData && projectData.project) || {};
  const activities = Array.isArray(projectData && projectData.activities) ? projectData.activities : [];
  const indicators = (Array.isArray(projectData && projectData.indicators) ? projectData.indicators : [])
    .map((ind, i) => normalizeIndicator(ind, i));
  const mealStats = summarizeMealIndicators(indicators);
  const fin = computeServerFinancials(projectData);
  const allReadings = collectAllReadings(indicators);
  const todayStr = new Date().toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' });

  const wb = new ExcelJS.Workbook();
  wb.creator = `${OPERATOR_CONTACT.company} — G-Projets Mali`;
  wb.created = new Date();
  wb.modified = new Date();

  const headerFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF006EB6' } };
  const subHeaderFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
  const zebraFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  const watermarkFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  const thinBorder = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
  };

  function styleHeaderRow(row) {
    row.height = 24;
    row.eachCell(cell => {
      cell.fill = headerFill;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = thinBorder;
    });
  }

  function addFreeBannerIfNeeded(ws, colCount) {
    if (!isFree) return 0;
    const r = ws.addRow([FREE_WATERMARK_TEXT]);
    ws.mergeCells(r.number, 1, r.number, colCount);
    r.height = 24;
    const cell = r.getCell(1);
    cell.fill = watermarkFill;
    cell.font = { bold: true, italic: true, color: { argb: 'FF92400E' }, size: 10 };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = thinBorder;
    ws.headerFooter.oddFooter = `&C&I${FREE_WATERMARK_TEXT}`;
    return 1;
  }

  // ---------- Onglet 1 : Synthèse Projet ----------
  const wsSummary = wb.addWorksheet('Synthèse Projet');
  wsSummary.columns = [{ width: 34 }, { width: 48 }, { width: 22 }];
  addFreeBannerIfNeeded(wsSummary, 3);

  const titleRow = wsSummary.addRow([`RAPPORT MEAL & SUIVI DE PROJET — ${project.name || 'Sans titre'}`]);
  wsSummary.mergeCells(titleRow.number, 1, titleRow.number, 3);
  titleRow.height = 28;
  titleRow.getCell(1).fill = headerFill;
  titleRow.getCell(1).font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 13 };
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

  const subRow = wsSummary.addRow([
    `${OPERATOR_CONTACT.company} — G-Projets Mali (${OPERATOR_CONTACT.location}) | Édité le ${todayStr}`
  ]);
  wsSummary.mergeCells(subRow.number, 1, subRow.number, 3);
  subRow.getCell(1).font = { italic: true, color: { argb: 'FF475569' }, size: 9.5 };
  wsSummary.addRow([]);

  function addSectionTable(sectionTitle, rows) {
    const secRow = wsSummary.addRow([sectionTitle, '', '']);
    wsSummary.mergeCells(secRow.number, 1, secRow.number, 3);
    secRow.height = 22;
    secRow.getCell(1).fill = subHeaderFill;
    secRow.getCell(1).font = { bold: true, color: { argb: 'FF0F172A' }, size: 10.5 };
    secRow.getCell(1).border = thinBorder;

    rows.forEach(([label, val, note]) => {
      const r = wsSummary.addRow([label, val, note || '']);
      r.height = 20;
      r.getCell(1).font = { bold: true, size: 10 };
      r.getCell(2).font = { size: 10 };
      r.getCell(3).font = { italic: true, color: { argb: 'FF64748B' }, size: 9 };
      r.eachCell(c => {
        c.border = thinBorder;
        c.alignment = { vertical: 'middle', wrapText: true };
      });
    });
    wsSummary.addRow([]);
  }

  addSectionTable('1. Fiche Signalétique du Projet', [
    ['Intitulé du projet', project.name || '—', ''],
    ['Code projet', project.code || '—', ''],
    ['Agence / Structure d\'exécution', project.agency || '—', ''],
    ['Période', `${project.startDate || '—'} au ${project.endDate || '—'}`, ''],
    ['Devise', fin.currency, ''],
    ['Formule G-Projets Mali', `${planConfig.name} (${planConfig.id})`, isFree ? 'Avec filigrane' : 'Export officiel']
  ]);

  addSectionTable('2. Synthèse Financière', [
    ['Budget Global du projet', `${formatNum(fin.budgetGlobal)} ${fin.currency}`, 'Budget consolidé'],
    ['Dépenses Liquidées (approuvées)', `${formatNum(fin.totalSpent)} ${fin.currency}`, 'Hors provisions en attente'],
    ['Solde disponible', `${formatNum(fin.remainingBudget)} ${fin.currency}`, ''],
    ['Taux d\'Exécution Financière (DR)', `${fin.deliveryRate.toFixed(1)} %`, 'Dépenses / Budget Global']
  ]);

  addSectionTable('3. Synthèse MEAL (Indicateurs & Redevabilité)', [
    ['Total des indicateurs MEAL', mealStats.total, ''],
    ['Taux moyen d\'atteinte', `${mealStats.averageTauxAtteinte.toFixed(1)} %`, 'Moyenne plafonnée à 100 %'],
    ['Atteint / En bonne voie', `${mealStats.byStatus['Atteint']} atteint(s) • ${mealStats.byStatus['En bonne voie']} en bonne voie`, ''],
    ['À risque / En retard', `${mealStats.byStatus['À risque']} à risque • ${mealStats.byStatus['En retard']} en retard`, ''],
    ['Relevés terrain datés enregistrés', allReadings.length, 'Voir onglet Historique Relevés']
  ]);

  const doneActs = activities.filter(a => a.status === 'done').length;
  const inProgActs = activities.filter(a => a.status === 'in_progress').length;
  const todoActs = activities.filter(a => a.status === 'todo' || !a.status).length;
  addSectionTable('4. Plan de Travail Annuel (AWP)', [
    ['Total des activités AWP', activities.length, ''],
    ['Complétées / En cours / Planifiées', `${doneActs} / ${inProgActs} / ${todoActs}`, 'Voir onglet Plan de Travail AWP'],
    ['Contact opérateur', `${OPERATOR_CONTACT.company} — ${OPERATOR_CONTACT.phone} — ${OPERATOR_CONTACT.email}`, OPERATOR_CONTACT.website]
  ]);

  // ---------- Onglet 2 : Indicateurs MEAL ----------
  const wsMeal = wb.addWorksheet('Indicateurs MEAL');
  wsMeal.columns = [
    { key: 'code', width: 12 },
    { key: 'niveau', width: 15 },
    { key: 'titre', width: 38 },
    { key: 'sdg', width: 22 },
    { key: 'unite', width: 12 },
    { key: 'baseline', width: 12 },
    { key: 'target', width: 12 },
    { key: 'currentValue', width: 13 },
    { key: 'taux', width: 14 },
    { key: 'statut', width: 15 },
    { key: 'frequence', width: 14 },
    { key: 'responsable', width: 20 },
    { key: 'sourceVerification', width: 26 },
    { key: 'leconsApprises', width: 34 },
    { key: 'lastUpdated', width: 13 }
  ];
  addFreeBannerIfNeeded(wsMeal, 15);
  const mealHeader = wsMeal.addRow([
    'Code', 'Niveau', 'Titre de l\'indicateur', 'ODD', 'Unité',
    'Base', 'Cible', 'Réalisé', 'Taux (%)', 'Statut',
    'Fréquence', 'Responsable', 'Source de vérification', 'Leçons apprises / Redevabilité', 'Dernière Màj'
  ]);
  styleHeaderRow(mealHeader);

  const statusColorMap = {
    'Atteint': 'FFDCFCE7',
    'En bonne voie': 'FFE0F2FE',
    'À risque': 'FFFEF3C7',
    'En retard': 'FFFFE4E6'
  };

  indicators.forEach((ind, idx) => {
    const r = wsMeal.addRow([
      ind.code, ind.niveau, ind.titre, ind.sdg, ind.unite,
      ind.baseline, ind.target, ind.currentValue, null, ind.statut,
      ind.frequence, ind.responsable || '—', ind.sourceVerification || '—',
      ind.leconsApprises || '—', ind.lastUpdated || '—'
    ]);
    const rowNum = r.number;
    r.getCell(9).value = {
      formula: `IF(G${rowNum}>0,H${rowNum}/G${rowNum},0)`,
      result: ind.target > 0 ? Number((ind.currentValue / ind.target).toFixed(4)) : 0
    };
    r.getCell(6).numFmt = '#,##0.##';
    r.getCell(7).numFmt = '#,##0.##';
    r.getCell(8).numFmt = '#,##0.##';
    r.getCell(9).numFmt = '0.0%';
    r.eachCell((cell, colNum) => {
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle', wrapText: true, horizontal: (colNum >= 6 && colNum <= 9) ? 'right' : 'left' };
      if (idx % 2 === 1) cell.fill = zebraFill;
    });
    if (statusColorMap[ind.statut]) {
      r.getCell(10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusColorMap[ind.statut] } };
      r.getCell(10).font = { bold: true, size: 10 };
      r.getCell(10).alignment = { vertical: 'middle', horizontal: 'center' };
    }
  });

  if (indicators.length === 0) {
    const emptyR = wsMeal.addRow(['Aucun indicateur MEAL enregistré pour ce projet.']);
    wsMeal.mergeCells(emptyR.number, 1, emptyR.number, 15);
    emptyR.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
  }

  // ---------- Onglet 3 : Historique Relevés ----------
  const wsHist = wb.addWorksheet('Historique Relevés');
  wsHist.columns = [
    { width: 14 }, { width: 12 }, { width: 36 }, { width: 15 },
    { width: 14 }, { width: 12 }, { width: 42 }, { width: 20 }
  ];
  addFreeBannerIfNeeded(wsHist, 8);
  const histHeader = wsHist.addRow([
    'Date', 'Code', 'Indicateur', 'Niveau', 'Valeur relevée', 'Unité', 'Commentaire terrain', 'Auteur'
  ]);
  styleHeaderRow(histHeader);

  allReadings.forEach((rel, idx) => {
    const r = wsHist.addRow([
      rel.date, rel.code, rel.titre, rel.niveau, rel.valeur, rel.unite, rel.commentaire || '—', rel.auteur
    ]);
    r.getCell(5).numFmt = '#,##0.##';
    r.eachCell((cell, colNum) => {
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle', wrapText: true, horizontal: colNum === 5 ? 'right' : 'left' };
      if (idx % 2 === 1) cell.fill = zebraFill;
    });
  });

  if (allReadings.length === 0) {
    const emptyH = wsHist.addRow(['Aucun relevé terrain daté enregistré pour ce projet.']);
    wsHist.mergeCells(emptyH.number, 1, emptyH.number, 8);
    emptyH.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
  }

  // ---------- Onglet 4 : Plan de Travail AWP ----------
  const wsAwp = wb.addWorksheet('Plan de Travail AWP');
  wsAwp.columns = [
    { width: 12 }, { width: 28 }, { width: 40 }, { width: 11 },
    { width: 18 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 14 }
  ];
  addFreeBannerIfNeeded(wsAwp, 9);
  const awpHeader = wsAwp.addRow([
    'Code', 'Produit / Composante', 'Activité', 'Trimestre', 'Responsable',
    'Statut', `Budget (${fin.currency})`, `Dépensé (${fin.currency})`, 'Exécution (%)'
  ]);
  styleHeaderRow(awpHeader);

  const firstActRow = awpHeader.number + 1;
  activities.forEach((act, idx) => {
    const effSpent = fin.activityEffectiveSpent[act.id] || 0;
    const budget = Number(act.budget) || 0;
    const r = wsAwp.addRow([
      act.code || `Act. ${idx + 1}`,
      act.output || 'Produit 1',
      act.title || '',
      act.quarter || 'Q1',
      act.assignedTo || 'Programme',
      statusLabelAwp(act.status),
      budget,
      effSpent,
      null
    ]);
    const rn = r.number;
    r.getCell(9).value = {
      formula: `IF(G${rn}>0,H${rn}/G${rn},0)`,
      result: budget > 0 ? Number((effSpent / budget).toFixed(4)) : 0
    };
    r.getCell(7).numFmt = '#,##0';
    r.getCell(8).numFmt = '#,##0';
    r.getCell(9).numFmt = '0.0%';
    r.eachCell((cell, colNum) => {
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle', wrapText: true, horizontal: colNum >= 7 ? 'right' : 'left' };
      if (idx % 2 === 1) cell.fill = zebraFill;
    });
  });

  if (activities.length > 0) {
    const lastActRow = firstActRow + activities.length - 1;
    const totalRow = wsAwp.addRow([
      'TOTAL', '', `${activities.length} activité(s) AWP`, '', '', '',
      { formula: `SUM(G${firstActRow}:G${lastActRow})`, result: fin.activitiesBudget },
      { formula: `SUM(H${firstActRow}:H${lastActRow})`, result: fin.totalSpent },
      { formula: `IF(G${lastActRow + 1}>0,H${lastActRow + 1}/G${lastActRow + 1},0)`, result: fin.activitiesBudget > 0 ? Number((fin.totalSpent / fin.activitiesBudget).toFixed(4)) : 0 }
    ]);
    totalRow.height = 22;
    totalRow.getCell(7).numFmt = '#,##0';
    totalRow.getCell(8).numFmt = '#,##0';
    totalRow.getCell(9).numFmt = '0.0%';
    totalRow.eachCell((cell, colNum) => {
      cell.fill = subHeaderFill;
      cell.font = { bold: true, size: 10 };
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle', horizontal: colNum >= 7 ? 'right' : 'left' };
    });
  } else {
    const emptyA = wsAwp.addRow(['Aucune activité AWP enregistrée pour ce projet.']);
    wsAwp.mergeCells(emptyA.number, 1, emptyA.number, 9);
    emptyA.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
  }

  const buffer = await wb.xlsx.writeBuffer();
  const filename = `Rapport_MEAL_${safeFileSlug(project.code || project.name)}.xlsx`;
  return { buffer: Buffer.from(buffer), filename, isFree };
}

// ======================================================================
//  2. EXPORT WORD (.docx) — Rapport narratif MEAL & AWP structuré
// ======================================================================
function makeCell(text, opts = {}) {
  return new TableCell({
    width: opts.widthPct ? { size: opts.widthPct, type: WidthType.PERCENTAGE } : undefined,
    shading: opts.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: opts.fill } : undefined,
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    children: [
      new Paragraph({
        alignment: opts.align || AlignmentType.LEFT,
        children: [
          new TextRun({
            text: String(text !== undefined && text !== null ? text : '—'),
            bold: !!opts.bold,
            italics: !!opts.italics,
            size: opts.size || 18,
            color: opts.color || '0F172A'
          })
        ]
      })
    ]
  });
}

function makeStyledTable(headers, rows, colWidths) {
  const borders = {
    top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' },
    insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0' }
  };

  const tableRows = [
    new TableRow({
      tableHeader: true,
      children: headers.map((h, i) =>
        makeCell(h, { bold: true, fill: '006EB6', color: 'FFFFFF', size: 17, widthPct: colWidths && colWidths[i] })
      )
    }),
    ...rows.map((row, rIdx) =>
      new TableRow({
        children: row.map((val, cIdx) =>
          makeCell(val, { fill: rIdx % 2 === 1 ? 'F8FAFC' : undefined, size: 17, widthPct: colWidths && colWidths[cIdx] })
        )
      })
    )
  ];

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders,
    rows: tableRows
  });
}

async function buildWordReport(projectData, user) {
  const planConfig = getPlanConfig(user && user.plan);
  const isFree = !!planConfig.watermark;

  const project = (projectData && projectData.project) || {};
  const activities = Array.isArray(projectData && projectData.activities) ? projectData.activities : [];
  const indicators = (Array.isArray(projectData && projectData.indicators) ? projectData.indicators : [])
    .map((ind, i) => normalizeIndicator(ind, i));
  const mealStats = summarizeMealIndicators(indicators);
  const fin = computeServerFinancials(projectData);
  const allReadings = collectAllReadings(indicators);
  const todayStr = new Date().toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' });

  const children = [];

  // Bandeau d'évaluation pour le plan FREE
  if (isFree) {
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 6, color: 'D97706' },
          bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D97706' },
          left: { style: BorderStyle.SINGLE, size: 6, color: 'D97706' },
          right: { style: BorderStyle.SINGLE, size: 6, color: 'D97706' }
        },
        rows: [
          new TableRow({
            children: [
              makeCell(FREE_WATERMARK_TEXT, {
                bold: true,
                italics: true,
                fill: 'FEF3C7',
                color: '92400E',
                size: 18,
                align: AlignmentType.CENTER
              })
            ]
          })
        ]
      }),
      new Paragraph({ text: '' })
    );
  }

  // En-tête de titre du document
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({ text: `${OPERATOR_CONTACT.company} — G-PROJETS MALI`, bold: true, size: 22, color: '006EB6' })
      ]
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 100, after: 80 },
      children: [
        new TextRun({ text: 'RAPPORT NARRATIF MEAL & SUIVI D\'AVANCEMENT (AWP)', bold: true, size: 28, color: '0F172A' })
      ]
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
      children: [
        new TextRun({ text: `${project.name || 'Projet sans titre'} (${project.code || '—'})`, bold: true, size: 22, color: '334155' }),
        new TextRun({ text: `\nDate d'édition : ${todayStr} • ${OPERATOR_CONTACT.location} • ${OPERATOR_CONTACT.website}`, italics: true, size: 17, color: '64748B', break: 1 })
      ]
    })
  );

  // Section 1 : Fiche signalétique & budget
  children.push(
    new Paragraph({
      text: '1. Fiche Signalétique et Synthèse Financière du Projet',
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 200, after: 120 }
    }),
    makeStyledTable(
      ['Paramètre', 'Valeur'],
      [
        ['Intitulé du projet', project.name || '—'],
        ['Code projet', project.code || '—'],
        ['Structure / Agence d\'exécution', project.agency || '—'],
        ['Période d\'exécution', `${project.startDate || '—'} au ${project.endDate || '—'}`],
        ['Budget Global', `${formatNum(fin.budgetGlobal)} ${fin.currency}`],
        ['Dépenses Liquidées (approuvées)', `${formatNum(fin.totalSpent)} ${fin.currency}`],
        ['Solde disponible', `${formatNum(fin.remainingBudget)} ${fin.currency}`],
        ['Taux d\'Exécution Financière (Delivery Rate)', `${fin.deliveryRate.toFixed(1)} %`],
        ['Performance MEAL globale', `${mealStats.averageTauxAtteinte.toFixed(1)} % (${mealStats.total} indicateur(s) : ${mealStats.byStatus['Atteint']} atteint(s), ${mealStats.byStatus['En bonne voie']} en bonne voie, ${mealStats.byStatus['À risque']} à risque, ${mealStats.byStatus['En retard']} en retard)`]
      ],
      [35, 65]
    )
  );

  // Section 2 : Tableau complet des indicateurs MEAL
  children.push(
    new Paragraph({
      text: '2. Tableau Complet des Indicateurs MEAL',
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 280, after: 120 }
    })
  );

  if (indicators.length > 0) {
    children.push(
      makeStyledTable(
        ['Code', 'Niveau', 'Indicateur', 'Base / Cible / Réalisé', 'Taux', 'Statut', 'Fréq. / Resp. / Source'],
        indicators.map(ind => [
          ind.code,
          ind.niveau,
          `${ind.titre}${ind.sdg && ind.sdg !== 'Non spécifié' ? ` (${ind.sdg})` : ''}`,
          `${ind.baseline} / ${ind.target} / ${ind.currentValue} ${ind.unite}`.trim(),
          `${Number(ind.tauxAtteinte).toFixed(1)} %`,
          ind.statut,
          `${ind.frequence} | ${ind.responsable || '—'} | ${ind.sourceVerification || '—'}`
        ]),
        [9, 12, 26, 15, 8, 11, 19]
      )
    );
  } else {
    children.push(new Paragraph({ text: 'Aucun indicateur MEAL enregistré sur ce projet.' }));
  }

  // Section 3 : Relevés terrain & Leçons apprises
  children.push(
    new Paragraph({
      text: '3. Relevés Terrain Datés, Redevabilité et Leçons Apprises',
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 280, after: 120 }
    })
  );

  const indicatorsWithLearning = indicators.filter(i => i.leconsApprises);
  if (indicatorsWithLearning.length > 0) {
    children.push(
      new Paragraph({
        spacing: { after: 80 },
        children: [new TextRun({ text: '3.1 Synthèse Redevabilité & Apprentissage (Learning)', bold: true, size: 20, color: '006EB6' })]
      })
    );
    indicatorsWithLearning.forEach(ind => {
      children.push(
        new Paragraph({
          spacing: { after: 80 },
          children: [
            new TextRun({ text: `${ind.code} — ${ind.titre} : `, bold: true, size: 19 }),
            new TextRun({ text: ind.leconsApprises, size: 19 })
          ]
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        spacing: { after: 100 },
        children: [new TextRun({ text: 'Aucune note de redevabilité / leçon apprise renseignée à ce stade.', italics: true, size: 18, color: '64748B' })]
      })
    );
  }

  children.push(
    new Paragraph({
      spacing: { before: 120, after: 80 },
      children: [new TextRun({ text: '3.2 Historique des Relevés de Terrain', bold: true, size: 20, color: '006EB6' })]
    })
  );

  if (allReadings.length > 0) {
    children.push(
      makeStyledTable(
        ['Date', 'Indicateur', 'Valeur relevée', 'Commentaire terrain', 'Auteur'],
        allReadings.map(r => [
          r.date,
          `${r.code} — ${r.titre}`,
          `${formatNum(r.valeur)} ${r.unite}`.trim(),
          r.commentaire || '—',
          r.auteur
        ]),
        [13, 30, 15, 29, 13]
      )
    );
  } else {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: 'Aucun relevé terrain daté enregistré pour ce projet.', italics: true, size: 18, color: '64748B' })]
      })
    );
  }

  // Section 4 : État d'avancement AWP
  children.push(
    new Paragraph({
      text: '4. État d\'Avancement du Plan de Travail Annuel (AWP)',
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 280, after: 120 }
    })
  );

  if (activities.length > 0) {
    children.push(
      makeStyledTable(
        ['Code', 'Produit / Composante', 'Activité', 'Trim.', 'Statut', `Budget (${fin.currency})`, `Dépensé (${fin.currency})`],
        activities.map((a, idx) => {
          const eff = fin.activityEffectiveSpent[a.id] || 0;
          return [
            a.code || `Act. ${idx + 1}`,
            a.output || 'Produit 1',
            a.title || '',
            a.quarter || 'Q1',
            statusLabelAwp(a.status),
            formatNum(a.budget),
            formatNum(eff)
          ];
        }),
        [9, 19, 30, 7, 11, 12, 12]
      )
    );
  } else {
    children.push(new Paragraph({ text: 'Aucune activité AWP enregistrée sur ce projet.' }));
  }

  // Pied de page & en-tête Word
  const headerChildren = [
    new Paragraph({
      alignment: AlignmentType.RIGHT,
      children: [
        new TextRun({
          text: isFree
            ? `${FREE_WATERMARK_TEXT}`
            : `${OPERATOR_CONTACT.company} — G-Projets Mali | ${project.code || 'Projet'}`,
          italics: true,
          size: 15,
          color: isFree ? 'B45309' : '64748B'
        })
      ]
    })
  ];

  const footerChildren = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({
          text: isFree
            ? `${FREE_WATERMARK_TEXT}  •  Page `
            : `${OPERATOR_CONTACT.company} (${OPERATOR_CONTACT.location}) • ${OPERATOR_CONTACT.phone} • ${OPERATOR_CONTACT.email}  •  Page `,
          size: 15,
          italics: isFree,
          color: isFree ? 'B45309' : '64748B'
        }),
        new TextRun({ children: [PageNumber.CURRENT], size: 15, color: '64748B' })
      ]
    })
  ];

  const doc = new Document({
    creator: `${OPERATOR_CONTACT.company} — G-Projets Mali`,
    title: `Rapport MEAL — ${project.name || 'Projet'}`,
    sections: [
      {
        headers: { default: new Header({ children: headerChildren }) },
        footers: { default: new Footer({ children: footerChildren }) },
        children
      }
    ]
  });

  const buffer = await Packer.toBuffer(doc);
  const filename = `Rapport_MEAL_${safeFileSlug(project.code || project.name)}.docx`;
  return { buffer, filename, isFree };
}

module.exports = {
  FREE_WATERMARK_TEXT,
  buildExcelReport,
  buildWordReport
};
