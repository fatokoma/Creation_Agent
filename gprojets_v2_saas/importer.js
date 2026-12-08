/**
 * importer.js
 * Import d'un document projet (TDR, ProDoc, PDF, DOCX, TXT, JSON, CSV, XLSX) et
 * pré-remplissage automatique de l'état du projet :
 *   titre / code, budget global, lignes budgétaires, indicateurs, activités (AWP), jalons.
 *
 * Chaîne de traitement :
 *   1. Extraction du texte dans le navigateur (aucune dépendance externe).
 *   2. Analyse IA via POST /api/analyze-tdr { mode: "project" } (clé Gemini côté serveur).
 *   3. Repli : analyse heuristique locale (mots-clés / expressions régulières).
 *   4. Normalisation avec valeurs par défaut sûres (0, "", []).
 *   5. Application à l'état du projet + sauvegarde (PUT /api/projects/:id via UNDP_DB.saveDbState).
 */
(function () {
    const MAX_FILE_BYTES = 7 * 1024 * 1024; // limite JSON serveur = 10 Mo (base64 ≈ +33 %)

    // ==================================================================
    //  1. Extraction de texte
    // ==================================================================
    function extOf(name) {
        const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
        return m ? m[1] : '';
    }

    function arrayBufferToBase64(buf) {
        const bytes = new Uint8Array(buf);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
    }

    async function inflate(bytes, format) {
        if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream indisponible');
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    // Lecteur ZIP minimal (DOCX / XLSX) basé sur le répertoire central
    async function readZipEntries(buf, wanted) {
        const view = new DataView(buf);
        const bytes = new Uint8Array(buf);
        let eocd = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) throw new Error('Archive ZIP invalide');
        const count = view.getUint16(eocd + 10, true);
        let ptr = view.getUint32(eocd + 16, true);
        const out = {};
        const dec = new TextDecoder('utf-8');
        for (let n = 0; n < count; n++) {
            if (view.getUint32(ptr, true) !== 0x02014b50) break;
            const method = view.getUint16(ptr + 10, true);
            const compSize = view.getUint32(ptr + 20, true);
            const nameLen = view.getUint16(ptr + 28, true);
            const extraLen = view.getUint16(ptr + 30, true);
            const commentLen = view.getUint16(ptr + 32, true);
            const localOff = view.getUint32(ptr + 42, true);
            const name = dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
            ptr += 46 + nameLen + extraLen + commentLen;
            if (!wanted(name)) continue;
            const lNameLen = view.getUint16(localOff + 26, true);
            const lExtraLen = view.getUint16(localOff + 28, true);
            const dataStart = localOff + 30 + lNameLen + lExtraLen;
            const data = bytes.subarray(dataStart, dataStart + compSize);
            const raw = method === 0 ? data : await inflate(data, 'deflate-raw');
            out[name] = dec.decode(raw);
        }
        return out;
    }

    function decodeXmlEntities(s) {
        return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');
    }

    async function docxToText(buf) {
        const files = await readZipEntries(buf, n => n === 'word/document.xml');
        const xml = files['word/document.xml'] || '';
        return decodeXmlEntities(
            xml.replace(/<w:tab\/>/g, '\t')
               .replace(/<\/w:tc>/g, ' | ')
               .replace(/<\/w:p>/g, '\n')
               .replace(/<[^>]+>/g, '')
        );
    }

    async function xlsxToText(buf) {
        const files = await readZipEntries(buf, n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
        const shared = [];
        (files['xl/sharedStrings.xml'] || '').replace(/<si>([\s\S]*?)<\/si>/g, (_, si) => {
            shared.push(decodeXmlEntities(si.replace(/<[^>]+>/g, '')));
        });
        const lines = [];
        Object.keys(files).filter(n => n.includes('worksheets')).sort().forEach(n => {
            files[n].replace(/<row[^>]*>([\s\S]*?)<\/row>/g, (_, row) => {
                const cells = [];
                row.replace(/<c([^>]*)>([\s\S]*?)<\/c>/g, (__, attrs, inner) => {
                    const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
                    const t = (inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1];
                    if (/t="s"/.test(attrs) && v !== undefined) cells.push(shared[+v] || '');
                    else cells.push(decodeXmlEntities(t !== undefined ? t : (v || '')));
                });
                lines.push(cells.join(';'));
            });
        });
        return lines.join('\n');
    }

    // Extraction de texte PDF « best effort » (flux FlateDecode + opérateurs Tj/TJ)
    async function pdfToText(buf) {
        const bytes = new Uint8Array(buf);
        const latin = new TextDecoder('latin1').decode(bytes);
        const chunks = [];
        const re = /stream\r?\n/g;
        let m;
        while ((m = re.exec(latin))) {
            const start = m.index + m[0].length;
            const end = latin.indexOf('endstream', start);
            if (end < 0) break;
            const header = latin.slice(Math.max(0, m.index - 300), m.index);
            let content = null;
            if (/FlateDecode/.test(header)) {
                try { content = new TextDecoder('latin1').decode(await inflate(bytes.subarray(start, end), 'deflate')); } catch (e) { content = null; }
            } else if (!/Filter/.test(header)) {
                content = latin.slice(start, end);
            }
            if (content && /T[jJ]/.test(content)) {
                const parts = [];
                content.replace(/\[(.*?)\]\s*TJ|\((.*?)(?<!\\)\)\s*Tj|(T\*|ET|Td|TD)/g, (all, arr, str, nl) => {
                    if (nl) { parts.push('\n'); return; }
                    if (str !== undefined) parts.push(str);
                    if (arr !== undefined) arr.replace(/\((.*?)(?<!\\)\)/g, (_, s) => parts.push(s));
                });
                chunks.push(parts.join('').replace(/\\([()\\])/g, '$1').replace(/\\n/g, '\n'));
            }
            re.lastIndex = end;
        }
        return chunks.join('\n').replace(/\n{3,}/g, '\n\n');
    }

    async function readDocument(file) {
        if (file.size > MAX_FILE_BYTES) throw new Error('Fichier trop volumineux (7 Mo maximum).');
        const ext = extOf(file.name);
        const result = { name: file.name, ext, text: '', base64: null, mimeType: null, json: null };
        if (['txt', 'md', 'csv', 'tsv', 'json'].includes(ext)) {
            result.text = await file.text();
            if (ext === 'json') { try { result.json = JSON.parse(result.text); } catch (e) { /* texte brut */ } }
        } else if (ext === 'docx') {
            result.text = await docxToText(await file.arrayBuffer());
        } else if (ext === 'xlsx') {
            result.text = await xlsxToText(await file.arrayBuffer());
        } else if (ext === 'pdf') {
            const buf = await file.arrayBuffer();
            result.base64 = arrayBufferToBase64(buf);   // Gemini lit le PDF nativement
            result.mimeType = 'application/pdf';
            try { result.text = await pdfToText(buf); } catch (e) { result.text = ''; }
        } else if (ext === 'doc' || ext === 'xls') {
            throw new Error('Format binaire Office ancien (.doc/.xls) non pris en charge : enregistrez-le en .docx/.xlsx ou .pdf.');
        } else {
            result.text = await file.text();
        }
        return result;
    }

    // ==================================================================
    //  2. Analyse heuristique locale (repli sans Gemini)
    // ==================================================================
    function parseAmount(str) {
        if (str === null || str === undefined) return 0;
        if (typeof str === 'number') return isFinite(str) ? Math.round(str) : 0;
        let s = String(str).replace(/[^\d.,\s\u00a0\u202f-]/g, '').trim();
        if (!s) return 0;
        let mult = 1;
        if (/\b(millions?|M)\b/i.test(String(str))) mult = 1e6;
        else if (/\b(milliards?|Md)\b/i.test(String(str))) mult = 1e9;
        s = s.replace(/[\s\u00a0\u202f]/g, '');
        // 1.250.000 / 1,250,000 → séparateurs de milliers ; 1250,50 → décimale
        if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
        else s = s.replace(',', '.');
        const n = parseFloat(s);
        return isFinite(n) ? Math.round(n * mult) : 0;
    }

    const AMOUNT_RE = /(\d[\d\s\u00a0\u202f.,]*\d|\d)\s*(millions?|milliards?)?\s*(USD|\$|EUR|€|FCFA|XOF|F\s?CFA)?/i;

    function detectCurrency(text) {
        if (/FCFA|F\s?CFA|XOF/i.test(text)) return 'XOF';
        if (/EUR|€/.test(text)) return 'EUR';
        return 'USD';
    }

    function toIsoDate(s) {
        if (!s) return '';
        let m = String(s).match(/(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = String(s).match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
        if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        return '';
    }

    function quarterOf(line, fallbackDate) {
        const m = String(line).match(/\b(Q|T)\s?([1-4])\b/i) || String(line).match(/\b([1-4])(?:er|e|ème)?\s*trimestre/i);
        if (m) return 'Q' + (m[2] || m[1]);
        const d = toIsoDate(fallbackDate || line);
        if (d) return 'Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1);
        return 'Q1';
    }

    function valueAfter(line, labels) {
        const re = new RegExp('(?:' + labels.join('|') + ')\\s*(?:\\([^)]*\\))?\\s*[:=\\-–]?\\s*([^;|\\n]+)', 'i');
        const m = line.match(re);
        return m ? m[1].trim() : '';
    }

    // Premier nombre (avec séparateurs de milliers) suivant un libellé
    function numAfter(line, labels) {
        const re = new RegExp('(?:' + labels.join('|') + ')\\s*(?:\\([^)]*\\))?\\s*[:=\\-–]?\\s*(\\d{1,3}(?:[\\s\\u00a0\\u202f.,]\\d{3})+(?![\\d])|\\d+(?:[.,]\\d+)?)', 'i');
        const m = line.match(re);
        return m ? parseAmount(m[1]) : 0;
    }

    const TITLE_CUT_RE = /\s*[-–,;|]?\s*\(?\b(budget|coût|cout|montant|référence|reference|baseline|cible|target|valeur|ODD)\b.*$/i;
    function cleanTitle(s) {
        return String(s).replace(/\s[|;]\s.*$/, '').replace(TITLE_CUT_RE, '').replace(/\s*\((?:T|Q)[1-4]\)\s*/i, ' ').replace(/[\s\-–:,;]+$/, '').trim();
    }

    function parseCSV(text) {
        const firstLine = text.split(/\r?\n/)[0] || '';
        const sep = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ';' : (firstLine.includes('\t') ? '\t' : ',');
        return text.split(/\r?\n/).filter(l => l.trim()).map(l => {
            const cells = []; let cur = ''; let q = false;
            for (const ch of l) {
                if (ch === '"') q = !q;
                else if (ch === sep && !q) { cells.push(cur.trim()); cur = ''; }
                else cur += ch;
            }
            cells.push(cur.trim());
            return cells;
        });
    }

    // CSV / XLSX tabulaire : routage des lignes selon les en-têtes ou une colonne "type"
    function heuristicFromTable(rows) {
        const out = emptyExtraction();
        if (rows.length < 2) return out;
        const head = rows[0].map(h => h.toLowerCase());
        const col = (...keys) => head.findIndex(h => keys.some(k => h.includes(k)));
        const cType = col('type', 'rubrique', 'catégorie');
        const cTitle = col('titre', 'intitul', 'libell', 'description', 'activit', 'indicateur', 'nom');
        const cBudget = col('budget', 'montant', 'coût', 'cout', 'amount');
        const cSpent = col('dépens', 'depens', 'spent', 'décaiss', 'réalis');
        const cQuarter = col('trimestre', 'quarter', 'période');
        const cBase = col('référence', 'reference', 'baseline');
        const cTarget = col('cible', 'target');
        const cCurrent = col('actuel', 'current', 'valeur');
        const cUnit = col('unité', 'unite', 'unit');
        const cSdg = col('odd', 'sdg');
        const cDate = col('date', 'échéance', 'echeance');
        const cOutput = col('produit', 'output', 'composante', 'résultat');
        const cCode = head.findIndex(h => h === 'code' || h.startsWith('code') || h === 'réf' || h === 'ref');
        const cLevel = col('niveau', 'level');
        const cFreq = col('fréquence', 'frequence', 'périodicité', 'periodicite');
        const cSource = col('source', 'vérification', 'verification', 'mov');
        const cResp = col('responsable', 'point focal', 'owner');
        const cLearn = col('leçon', 'lecon', 'redevabilit', 'apprentissage');
        const isInd = cTarget >= 0 || head.some(h => h.includes('indicateur'));
        const isMilestone = head.some(h => h.includes('jalon') || h.includes('milestone'));
        const isFin = !isInd && cSpent < 0 && head.some(h => h.includes('montant') || h.includes('dépense') || h.includes('ligne'));

        rows.slice(1).forEach(r => {
            const get = i => (i >= 0 ? (r[i] || '') : '');
            const type = get(cType).toLowerCase();
            const title = get(cTitle);
            if (!title && !type) return;
            if (/projet|project/.test(type)) {
                if (/budget/.test(title.toLowerCase())) out.project.budget = parseAmount(get(cBudget) || title);
                else if (!out.project.name) out.project.name = title;
                return;
            }
            if (/indic/.test(type) || (!type && isInd)) {
                out.indicators.push({
                    code: get(cCode), titre: title, name: title,
                    niveau: get(cLevel),
                    baseline: parseAmount(get(cBase)), target: parseAmount(get(cTarget)),
                    currentValue: parseAmount(get(cCurrent) || get(cBase)),
                    unite: get(cUnit), unit: get(cUnit),
                    frequence: get(cFreq), sourceVerification: get(cSource),
                    responsable: get(cResp), leconsApprises: get(cLearn),
                    sdg: get(cSdg), outputId: get(cOutput)
                });
            } else if (/jalon|milestone|événement|evenement|calend/.test(type) || (!type && isMilestone)) {
                out.milestones.push({ date: toIsoDate(get(cDate)), title, description: '', type: 'milestone' });
            } else if (/d[ée]pense|transaction|ligne|financ/.test(type) || (!type && isFin)) {
                const isPlanned = /ligne|pr[ée]vision|budget/.test(type) && !/d[ée]pense|pay[ée]|liquid|approuv/.test(type + ' ' + title);
                out.financials.push({ date: toIsoDate(get(cDate)), description: title, amount: parseAmount(get(cBudget)), activityCode: get(cCode), status: isPlanned ? 'pending' : 'approved' });
            } else {
                out.activities.push({ code: get(cCode), title, output: get(cOutput), quarter: quarterOf(get(cQuarter), get(cDate)), budget: parseAmount(get(cBudget)), spent: parseAmount(get(cSpent)) });
            }
        });
        return out;
    }

    function heuristicFromText(text, fileName) {
        const out = emptyExtraction();
        const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
        const full = lines.join('\n');
        out.project.currency = detectCurrency(full);

        // Titre / code / agence / dates
        for (const l of lines.slice(0, 80)) {
            if (!out.project.name) {
                const v = valueAfter(l, ['intitulé du projet', 'titre du projet', 'nom du projet', 'titre', 'intitulé', 'projet']);
                if (v && v.length > 8 && !/^\d/.test(v)) out.project.name = v;
            }
            if (!out.project.code) {
                const v = valueAfter(l, ['code projet', 'code du projet', 'n° projet', 'numéro du projet', 'award id', 'project id', 'code']);
                const m = v.match(/[A-Z0-9][A-Z0-9\-_/]{3,}/i);
                if (m) out.project.code = m[0];
            }
            if (!out.project.agency) {
                const v = valueAfter(l, ['agence d\'exécution', 'partenaire de mise en œuvre', 'partenaire d\'exécution', 'maître d\'ouvrage', 'agence']);
                if (v) out.project.agency = v;
            }
            if (!out.project.startDate) { const v = valueAfter(l, ['date de début', 'début']); if (toIsoDate(v)) out.project.startDate = toIsoDate(v); }
            if (!out.project.endDate) { const v = valueAfter(l, ['date de fin', 'fin', 'clôture']); if (toIsoDate(v)) out.project.endDate = toIsoDate(v); }
        }
        if (!out.project.name) {
            const first = lines.find(l => l.length > 15 && l.length < 200 && !/^(page|\d)/i.test(l));
            out.project.name = first || String(fileName || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
        }

        // Budget global
        const budgetLine = lines.find(l => /budget\s*(total|global|du projet|prévisionnel|estimé)|coût\s*total|montant\s*total/i.test(l))
            || lines.find(l => /budget/i.test(l) && AMOUNT_RE.test(l));
        if (budgetLine) {
            const after = budgetLine.replace(/^.*?(budget|coût|montant)[^\d]*/i, '');
            const m = after.match(AMOUNT_RE);
            if (m) out.project.budget = parseAmount(m[0]);
        }

        // Activités, indicateurs, lignes budgétaires, jalons (lignes typées)
        let currentOutput = '';
        lines.forEach(l => {
            const outM = l.match(/^(produit|output|résultat|composante|effet)\s*(\d+)\s*[:.\-–]?\s*(.*)$/i);
            if (outM) { currentOutput = `Produit ${outM[2]} : ${outM[3] || ''}`.trim(); return; }

            const actM = l.match(/^(?:act(?:ivit[ée]s?)?\.?)\s*(\d+(?:\.\d+)*)\s*[:.\-–)]\s*(.+)$/i);
            if (actM) {
                const body = actM[2];
                const amt = (body.match(/(\d{1,3}(?:[\s\u00a0\u202f.,]\d{3})+|\d+)\s*(millions?)?\s*(USD|\$|EUR|€|FCFA|XOF)/i) || [])[0];
                out.activities.push({
                    code: 'Act. ' + actM[1],
                    title: cleanTitle(body),
                    output: currentOutput,
                    quarter: quarterOf(body),
                    budget: amt ? parseAmount(amt) : numAfter(body, ['budget', 'coût', 'montant']),
                    spent: numAfter(body, ['dépensé', 'dépenses', 'décaissé', 'réalisé'])
                });
                return;
            }

            const indM = l.match(/^(?:ind(?:icateur)?s?\.?)\s*(\d+(?:\.\d+)*)\s*[:.\-–)]\s*(.+)$/i);
            if (indM) {
                const body = indM[2];
                const unitParen = (body.match(/\(([^)0-9]{1,20})\)/) || [])[1];
                const unit = /%/.test(body) ? '%' : (valueAfter(body, ['unité']).split(/\s/)[0] || unitParen || '');
                const sdg = (body.match(/ODD\s*\d+[^;|,)]*/i) || [''])[0].trim();
                const titre = cleanTitle(body).replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*%$/, '');
                const niveau = valueAfter(body, ['niveau']) || (/impact|odd/i.test(body) ? 'ODD / Impact' : /effet|outcome/i.test(body) ? 'Effet' : /activit/i.test(body) ? 'Activité' : 'Produit');
                const frequence = valueAfter(body, ['fréquence', 'frequence', 'périodicité']) || 'Trimestrielle';
                const sourceVerification = valueAfter(body, ['source de vérification', 'moyen de vérification', 'source']);
                const responsable = valueAfter(body, ['responsable', 'point focal']);
                out.indicators.push({
                    code: 'Ind ' + indM[1],
                    titre,
                    name: titre,
                    niveau,
                    baseline: numAfter(body, ['situation de référence', 'valeur de base', 'référence', 'reference', 'baseline']),
                    target: numAfter(body, ['valeur cible', 'cible', 'target']),
                    currentValue: numAfter(body, ['valeur actuelle', 'valeur réalisée', 'actuel', 'réalisé']),
                    unite: unit,
                    unit,
                    frequence,
                    sourceVerification,
                    responsable,
                    sdg,
                    outputId: currentOutput.split(' :')[0]
                });
                return;
            }

            if (/^(ligne budgétaire|dépense|depense|décaissement|paiement|transaction)\b/i.test(l)) {
                const actRef = (l.match(/act(?:ivit[ée])?\.?\s*(\d+(?:\.\d+)*)/i) || [])[1];
                const rest = l.replace(/^[^:]*:\s*/, '').replace(/act(?:ivit[ée])?\.?\s*\d+(?:\.\d+)*/i, '');
                const m = rest.match(/(\d{1,3}(?:[\s\u00a0\u202f.,]\d{3})+|\d+)\s*(millions?)?\s*(USD|\$|EUR|€|FCFA|XOF)?\s*$/i) || rest.match(AMOUNT_RE);
                const isPlanned = (/^ligne budgétaire\b/i.test(l) && !/liquid|pay[ée]|décaiss|approuv/i.test(l)) || /en attente|pending|prévisionnel|provision/i.test(l);
                out.financials.push({
                    date: toIsoDate(l),
                    description: (m ? rest.replace(m[0], '') : rest).replace(/(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})/, '').replace(/[\s|;:–-]+$/, '').trim() || l,
                    amount: parseAmount(m ? m[0] : ''),
                    activityCode: actRef ? 'Act. ' + actRef : '',
                    status: isPlanned ? 'pending' : 'approved'
                });
                return;
            }

            if (/^(jalon|milestone|livrable|échéance|comité de pilotage|atelier|mission|audit|revue)\b/i.test(l) && toIsoDate(l)) {
                out.milestones.push({
                    date: toIsoDate(l),
                    title: l.replace(/^(jalon|milestone|échéance)\s*:\s*/i, '').replace(/^audit\s*:\s*/i, '')
                        .replace(/(\s+(le|du|au|prévu le|prévue le))?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})/i, '')
                        .replace(/[\s|;:–-]+$/, '').trim() || l,
                    description: '',
                    type: /audit/i.test(l) ? 'audit' : /mission/i.test(l) ? 'mission' : /comité|atelier|revue/i.test(l) ? 'meeting' : 'milestone'
                });
            }
        });

        // Secteur (même logique que l'agent spécialiste)
        const t = full.toLowerCase();
        if (/solair|énergi|climat|photovol|environn/.test(t)) out.project.sector = 'Environnement & Énergie';
        else if (/agri|coopérativ|rural|élevage|irrigation/.test(t)) out.project.sector = 'Agriculture & Développement Rural';
        else if (/femme|genre|parité|inclusion/.test(t)) out.project.sector = 'Genre & Développement Social';
        else if (/santé|clinique|hygiène|eau potable/.test(t)) out.project.sector = 'Santé & Hygiène Communautaire';
        return out;
    }

    // ==================================================================
    //  3. Normalisation (valeurs par défaut sûres)
    // ==================================================================
    function emptyExtraction() {
        return {
            project: { name: '', code: '', agency: '', budget: 0, currency: '', startDate: '', endDate: '', sector: '' },
            activities: [], indicators: [], financials: [], milestones: []
        };
    }

    const str = v => (v === null || v === undefined) ? '' : String(v).trim();
    const num = v => parseAmount(v);
    const arr = v => Array.isArray(v) ? v : [];

    function normalizeExtraction(raw) {
        const base = emptyExtraction();
        if (!raw || typeof raw !== 'object') return base;
        const p = raw.project || {};
        base.project = {
            name: str(p.name), code: str(p.code), agency: str(p.agency),
            budget: num(p.budget), currency: str(p.currency).toUpperCase().slice(0, 4),
            startDate: toIsoDate(p.startDate), endDate: toIsoDate(p.endDate), sector: str(p.sector)
        };
        base.activities = arr(raw.activities).filter(a => a && str(a.title)).map(a => ({
            id: str(a.id),
            code: str(a.code), title: str(a.title), output: str(a.output),
            quarter: /^Q[1-4]$/.test(str(a.quarter).toUpperCase()) ? str(a.quarter).toUpperCase() : 'Q1',
            budget: num(a.budget), spent: num(a.spent),
            status: ['todo', 'in_progress', 'done'].includes(a.status) ? a.status : 'todo',
            assignedTo: str(a.assignedTo) || 'Programme'
        }));
        base.indicators = arr(raw.indicators).filter(i => i && (str(i.titre) || str(i.name))).map((i, idx) => {
            const titre = str(i.titre) || str(i.name);
            const unite = str(i.unite) || str(i.unit);
            const baseline = num(i.baseline);
            const target = num(i.target);
            const rawCur = i.currentValue !== undefined ? i.currentValue : i.current;
            const currentValue = (rawCur === undefined || rawCur === null || rawCur === '') ? baseline : num(rawCur);
            const rawObj = {
                id: str(i.id),
                code: str(i.code),
                titre,
                name: titre,
                niveau: str(i.niveau),
                baseline,
                target,
                currentValue,
                current: currentValue,
                unite,
                unit: unite,
                frequence: str(i.frequence),
                sourceVerification: str(i.sourceVerification),
                responsable: str(i.responsable),
                leconsApprises: str(i.leconsApprises),
                statut: str(i.statut),
                historique: arr(i.historique),
                sdg: str(i.sdg),
                category: str(i.category) || 'Général',
                outputId: str(i.outputId)
            };
            return (window.GPROJETS_API && window.GPROJETS_API.normalizeMealIndicator)
                ? window.GPROJETS_API.normalizeMealIndicator(rawObj, idx)
                : rawObj;
        });
        base.financials = arr(raw.financials).filter(f => f && (str(f.description) || num(f.amount))).map(f => ({
            date: toIsoDate(f.date), description: str(f.description) || 'Ligne budgétaire importée',
            amount: num(f.amount), activityCode: str(f.activityCode), activityId: str(f.activityId),
            type: str(f.type) || 'expense', status: f.status === 'pending' ? 'pending' : 'approved'
        }));
        base.milestones = arr(raw.milestones || raw.calendar).filter(m => m && str(m.title)).map(m => ({
            date: toIsoDate(m.date), title: str(m.title), description: str(m.description),
            type: ['meeting', 'mission', 'audit', 'milestone'].includes(m.type) ? m.type : 'milestone'
        }));
        return base;
    }

    // Complète les rubriques vides de "primary" avec celles de "secondary"
    function mergeExtractions(primary, secondary) {
        const out = JSON.parse(JSON.stringify(primary));
        Object.keys(out.project).forEach(k => { if (!out.project[k] && secondary.project[k]) out.project[k] = secondary.project[k]; });
        ['activities', 'indicators', 'financials', 'milestones'].forEach(k => { if (!out[k].length) out[k] = secondary[k]; });
        return out;
    }

    // ==================================================================
    //  4. Analyse d'un fichier (IA serveur + repli local)
    // ==================================================================
    async function analyzeFile(file) {
        const doc = await readDocument(file);

        // JSON déjà structuré (export G-PROJETS ou format d'extraction) : pas besoin d'IA
        if (doc.json && (doc.json.project || doc.json.activities || doc.json.indicators)) {
            const j = doc.json;
            return { doc, source: 'json', extraction: normalizeExtraction({ ...j, milestones: j.milestones || j.calendar }) };
        }

        const local = (doc.ext === 'csv' || doc.ext === 'tsv' || doc.ext === 'xlsx')
            ? mergeExtractions(normalizeExtraction(heuristicFromTable(parseCSV(doc.text))), normalizeExtraction(heuristicFromText(doc.text, doc.name)))
            : normalizeExtraction(heuristicFromText(doc.text, doc.name));

        let ai = null;
        let aiError = null;
        if (window.USE_BACKEND && (doc.text.trim() || doc.base64)) {
            try {
                const res = await window.GPROJETS_API.apiFetch('/api/analyze-tdr', {
                    method: 'POST',
                    body: JSON.stringify({
                        mode: 'project',
                        tdrText: doc.text ? doc.text.slice(0, 200000) : undefined,
                        fileBase64: doc.base64 || undefined,
                        mimeType: doc.mimeType || undefined
                    })
                });
                if (res && !res.error) ai = normalizeExtraction(res);
                else aiError = res && res.error;
            } catch (err) {
                if (err && (err.status === 402 || err.status === 429 || err.code === 'QUOTA_EXCEEDED')) {
                    throw err;
                }
                aiError = err.message;
            }
        }

        if (ai) return { doc, source: 'gemini', extraction: mergeExtractions(ai, local) };
        if (!doc.text.trim()) {
            throw new Error(aiError === 'apiKey_missing'
                ? "Texte du PDF non lisible localement et clé Gemini absente du .env : l'extraction automatique est impossible pour ce fichier."
                : "Aucun texte exploitable dans ce document" + (aiError ? ` (IA : ${aiError})` : '') + '.');
        }
        return { doc, source: 'local', aiError, extraction: local };
    }

    // ==================================================================
    //  5. Application à l'état du projet
    // ==================================================================
    function applyExtractionToState(state, ext, opts = {}) {
        const s = state;
        const stamp = Date.now();
        const p = ext.project;
        const today = new Date().toISOString().split('T')[0];
        // Par défaut : remplacement propre des données du projet (sauf demande explicite replace: false)
        const replace = opts.replace !== false;

        if (replace) {
            s.activities = [];
            s.indicators = [];
            s.financials = [];
            s.calendar = [];
            s.emails = [];
            s.documents = [];
        }

        // Métadonnées projet
        if (p.name) s.project.name = p.name;
        if (p.code) s.project.code = p.code;
        if (replace) {
            s.project.agency = p.agency || '';
            s.project.currency = p.currency || 'USD';
            s.project.startDate = p.startDate || '';
            s.project.endDate = p.endDate || '';
        } else {
            if (p.agency) s.project.agency = p.agency;
            if (p.currency) s.project.currency = p.currency;
            if (p.startDate) s.project.startDate = p.startDate;
            if (p.endDate) s.project.endDate = p.endDate;
        }

        // Budget global cohérent avec le document (sans conserver un ancien budget d'exemple en mode remplacement)
        const activitiesBudget = ext.activities.reduce((sum, a) => sum + (Number(a.budget) || 0), 0);
        const financialsTotal = ext.financials.reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
        if (p.budget > 0) {
            s.project.budget = p.budget;
        } else if (replace) {
            s.project.budget = activitiesBudget > 0 ? activitiesBudget : financialsTotal;
        } else if (!(Number(s.project.budget) > 0)) {
            s.project.budget = activitiesBudget > 0 ? activitiesBudget : financialsTotal;
        }
        s.project.budget = Number(s.project.budget) || 0;

        // Spécialiste sectoriel
        if (p.sector) {
            s.project.specialist = Object.assign({}, s.project.specialist || {}, {
                sector: p.sector,
                title: `Spécialiste ${p.sector}`,
                bio: `Expert sectoriel en ${p.sector} configuré automatiquement depuis le document projet.`
            });
        } else if (replace) {
            s.project.specialist = {
                sector: 'Non initialisé',
                title: 'Spécialiste Sectoriel',
                avatar: '🧬',
                color: '#64748b',
                bio: "Cet agent s'adapte automatiquement à votre projet après analyse des TDR."
            };
        }

        // Activités (AWP)
        const codeToId = {};
        const oldIdToNewId = {};
        s.activities.forEach(a => { codeToId[String(a.code).toLowerCase()] = a.id; });
        ext.activities.forEach((a, i) => {
            const id = `act_${stamp}_${i}`;
            const code = a.code || `Act. ${s.activities.length + 1}`;
            s.activities.push({
                id, code, title: a.title, output: a.output || 'Produit 1',
                status: a.status, quarter: a.quarter,
                budget: Number(a.budget) || 0, spent: Number(a.spent) || 0,
                assignedTo: a.assignedTo
            });
            codeToId[code.toLowerCase()] = id;
            if (a.id) oldIdToNewId[a.id] = id;
        });

        // Indicateurs MEAL normalisés dès l'import
        ext.indicators.forEach((ind, i) => {
            const candidate = {
                ...ind,
                id: `ind_${stamp}_${i}`,
                code: ind.code || `Ind ${s.indicators.length + 1}.1`,
                titre: ind.titre || ind.name,
                name: ind.titre || ind.name,
                unite: ind.unite !== undefined ? ind.unite : ind.unit,
                unit: ind.unite !== undefined ? ind.unite : ind.unit,
                baseline: Number(ind.baseline) || 0,
                target: Number(ind.target) || 0,
                currentValue: Number(ind.currentValue !== undefined ? ind.currentValue : ind.current) || 0,
                current: Number(ind.currentValue !== undefined ? ind.currentValue : ind.current) || 0,
                outputId: ind.outputId || 'Produit 1',
                sdg: ind.sdg || 'Non spécifié',
                category: ind.category || 'Général',
                lastUpdated: today
            };
            s.indicators.push(
                (window.GPROJETS_API && window.GPROJETS_API.normalizeMealIndicator)
                    ? window.GPROJETS_API.normalizeMealIndicator(candidate, s.indicators.length)
                    : candidate
            );
        });

        // Lignes budgétaires / dépenses (pas de double comptage du "spent" déjà renseigné sur l'activité)
        const initialSpentById = {};
        s.activities.forEach(a => { initialSpentById[a.id] = Number(a.spent) || 0; });

        ext.financials.forEach((f, i) => {
            let activityId = '';
            if (f.activityId && oldIdToNewId[f.activityId]) activityId = oldIdToNewId[f.activityId];
            else if (f.activityCode) activityId = codeToId[f.activityCode.toLowerCase()] || '';
            const amt = Number(f.amount) || 0;
            s.financials.push({
                id: `tx_${stamp}_${i}`, date: f.date || today, activityId, description: f.description,
                amount: amt, type: f.type, status: f.status, loggedBy: 'Import document'
            });
            if (activityId && f.status === 'approved' && (f.type === 'expense' || !f.type) && !initialSpentById[activityId]) {
                const act = s.activities.find(a => a.id === activityId);
                if (act) act.spent = (Number(act.spent) || 0) + amt;
            }
        });

        // Jalons → calendrier
        ext.milestones.forEach((m, i) => {
            s.calendar.push({ id: `cal_${stamp}_${i}`, date: m.date || '', title: m.title, description: m.description, type: m.type });
        });

        // Traçabilité : document importé
        if (opts.fileName) {
            s.documents.unshift({
                id: `doc_${stamp}`, date: today, name: opts.fileName, type: 'Document projet (import)',
                size: opts.fileSize ? (opts.fileSize > 1048576 ? (opts.fileSize / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(opts.fileSize / 1024)) + ' KB') : '—',
                uploadedBy: opts.source === 'gemini' ? 'Import (Gemini)' : 'Import (analyse locale)'
            });
        }
        return s;
    }

    function summarize(ext) {
        const p = ext.project;
        return {
            name: p.name || '—', code: p.code || '—', budget: p.budget || 0, currency: p.currency || 'USD',
            activities: ext.activities.length, indicators: ext.indicators.length,
            financials: ext.financials.length, milestones: ext.milestones.length
        };
    }

    window.GPROJETS_IMPORTER = {
        readDocument,
        analyzeFile,
        normalizeExtraction,
        applyExtractionToState,
        summarize,
        // exposés pour tests
        _heuristicFromText: heuristicFromText,
        _heuristicFromTable: heuristicFromTable,
        _parseCSV: parseCSV,
        _parseAmount: parseAmount
    };
})();
