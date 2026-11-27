/*!
 * 前列腺癌随访与科研数据库 · Worker 线程非阻塞科研 ZIP 导出器 (M2)
 * Copyright © 2026 张子众 (Zhang Zizhong)
 * SPDX-License-Identifier: Apache-2.0
 */
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function loadExportCore() {
  const sandbox = {
    module: { exports: {} }, console, TextEncoder, Uint8Array, Uint32Array,
    Date, Math, Number, String, Array, Object, Set, Map, RegExp, JSON, isNaN, parseFloat, parseInt
  };
  sandbox.globalThis = sandbox;
  const run = rel => {
    sandbox.module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8'), sandbox, { filename: rel });
    return sandbox.module.exports;
  };
  const ClinicalCore = run('clinical-core.js');
  sandbox.ClinicalCore = ClinicalCore;
  const RecordCore = run('record-core.js');
  sandbox.RecordCore = RecordCore;
  const ExportCore = run('export-core.js');
  return { ClinicalCore, RecordCore, ExportCore };
}

function groupBy(rows, key = 'patient_id') {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

function safeJsonArr(s) {
  try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}

function batchLoadPatients(db, ids) {
  if (!ids.length) return [];
  const out = [];
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const qs = slice.map(() => '?').join(',');
    const pRows = db.prepare(`SELECT * FROM patients WHERE id IN (${qs}) AND deleted_at IS NULL ORDER BY id`).all(...slice);
    const psaM = groupBy(db.prepare(`SELECT * FROM psa_records WHERE patient_id IN (${qs}) ORDER BY rec_date, id`).all(...slice));
    const testoM = groupBy(db.prepare(`SELECT * FROM testosterone_records WHERE patient_id IN (${qs}) ORDER BY rec_date, id`).all(...slice));
    const medM = groupBy(db.prepare(`SELECT * FROM medication_records WHERE patient_id IN (${qs}) ORDER BY start_date, id`).all(...slice));
    const tlRows = db.prepare(`SELECT * FROM treatment_lines WHERE patient_id IN (${qs}) ORDER BY line_no, start_date, id`).all(...slice);
    const tlM = groupBy(tlRows);
    const lineIds = tlRows.map(x => x.id);
    const taM = lineIds.length
      ? groupBy(db.prepare(`SELECT * FROM treatment_agents WHERE line_id IN (${lineIds.map(() => '?').join(',')}) ORDER BY id`).all(...lineIds), 'line_id')
      : new Map();
    const labM = groupBy(db.prepare(`SELECT * FROM lab_values WHERE patient_id IN (${qs}) ORDER BY rec_date, id`).all(...slice));
    const crM = groupBy(db.prepare(`SELECT * FROM clinical_records WHERE patient_id IN (${qs}) ORDER BY category, rec_date, id`).all(...slice));
    const evM = groupBy(db.prepare(`SELECT * FROM timeline_events WHERE patient_id IN (${qs}) ORDER BY event_date, id`).all(...slice));
    const pathM = groupBy(db.prepare(`SELECT * FROM pathology_reports WHERE patient_id IN (${qs}) ORDER BY is_primary DESC, report_date, id`).all(...slice));
    const imgM = groupBy(db.prepare(`SELECT * FROM imaging_studies WHERE patient_id IN (${qs}) ORDER BY study_date, id`).all(...slice));
    const rtM = groupBy(db.prepare(`SELECT * FROM radiation_records WHERE patient_id IN (${qs}) ORDER BY start_date, id`).all(...slice));
    const outM = groupBy(db.prepare(`SELECT * FROM patient_outcomes WHERE patient_id IN (${qs}) ORDER BY event_date, id`).all(...slice));
    const specM = groupBy(db.prepare(`SELECT * FROM specimens WHERE patient_id IN (${qs}) ORDER BY collection_date, id`).all(...slice));
    const genM = groupBy(db.prepare(`SELECT * FROM genomic_tests WHERE patient_id IN (${qs}) ORDER BY test_date, id`).all(...slice));
    const ihcM = groupBy(db.prepare(`SELECT * FROM ihc_results WHERE patient_id IN (${qs}) ORDER BY id`).all(...slice));
    const epM = groupBy(db.prepare(`SELECT * FROM treatment_episodes WHERE patient_id IN (${qs}) ORDER BY start_date, id`).all(...slice));
    const vM = groupBy(db.prepare(`SELECT * FROM visits WHERE patient_id IN (${qs}) ORDER BY visit_date, id`).all(...slice));
    const vrM = groupBy(db.prepare(`SELECT r.*, v.patient_id FROM visit_episode_rows r JOIN visits v ON v.id=r.visit_id WHERE v.patient_id IN (${qs}) ORDER BY v.visit_date, r.visit_no, r.id`).all(...slice));
    const aeM = groupBy(db.prepare(`SELECT * FROM adverse_events WHERE patient_id IN (${qs}) ORDER BY id`).all(...slice));
    const surgM = groupBy(db.prepare(`SELECT * FROM surgery_records WHERE patient_id IN (${qs}) ORDER BY surgery_date, id`).all(...slice));
    const chemoM = groupBy(db.prepare(`SELECT * FROM chemo_cycles WHERE patient_id IN (${qs}) ORDER BY cycle_date, cycle_no, id`).all(...slice));
    const admM = groupBy(db.prepare(`SELECT * FROM medication_administrations WHERE patient_id IN (${qs}) ORDER BY admin_date, id`).all(...slice));
    const comM = groupBy(db.prepare(`SELECT * FROM comorbidities WHERE patient_id IN (${qs}) ORDER BY system, disease_code`).all(...slice));
    const dsM = groupBy(db.prepare(`SELECT * FROM disease_states WHERE patient_id IN (${qs}) ORDER BY since_date, id`).all(...slice));

    for (const p of pRows) {
      const id = p.id;
      out.push({
        id, name: p.name, age: p.age, birth: p.birth_date || null, date: p.diag_date || '',
        createdAt: p.created_at || '', surgDate: p.surg_date || null, rtEndDate: p.rt_end_date || null,
        adtStartDate: p.adt_start_date || null, lastFollowupDate: p.last_followup_date || null,
        clinicalStage: p.clinical_stage || (p.stage && !/^p/i.test(p.stage) ? p.stage : ''),
        pathologicStage: p.pathologic_stage || (p.stage && /^p/i.test(p.stage) ? p.stage : ''),
        stage: p.clinical_stage || p.pathologic_stage || p.stage || '',
        gleason: p.gleason || '', gleasonSource: p.gleason_source || '',
        pathologicStageSource: p.pathologic_stage_source || '',
        treatment: p.treatment || '', followupStatus: p.followup_status || '在访',
        castration: p.castration_status == null ? null : !!p.castration_status,
        ecog: p.ecog, charlson: p.charlson, bmi: p.bmi, smoking: p.smoking || '',
        race: p.race || '', ethnicity: p.ethnicity || '', centerId: p.center_id || '',
        dreResult: p.dre_result || '', mainSymptom: p.main_symptom || '',
        familyHistory: p.family_history == null ? null : !!p.family_history,
        researchConsent: p.research_consent == null ? null : !!p.research_consent,
        dataSharing: p.data_sharing == null ? null : !!p.data_sharing,
        metCount: p.met_count, metExtraPelvis: p.met_extra_pelvis == null ? null : !!p.met_extra_pelvis,
        visceralMet: p.visceral_met == null ? null : !!p.visceral_met, oligoType: p.oligo_type || '',
        owner: p.created_by || '',
        psa: (psaM.get(id) || []).map(r => ({
          id: r.id, date: r.rec_date, val: r.value, isInitial: !!r.is_initial,
          belowLod: !!r.is_below_lod, lod: r.lod_value, freeVal: r.free_value, freeBelowLod: !!r.free_below_lod
        })),
        testo: (testoM.get(id) || []).map(r => ({
          id: r.id, date: r.rec_date, val: r.value, enteredVal: r.entered_value ?? r.value,
          unit: r.unit || 'ng/dl', assayMethod: r.assay_method || '', lab: r.lab || '', sampleTime: r.sample_time || ''
        })),
        medications: (medM.get(id) || []).map(r => ({
          id: r.id, category: r.category, drug: r.drug_name, startDate: r.start_date, endDate: r.end_date || '',
          dose: r.dose || '', schedule: r.schedule || '', lineId: r.line_id, source: r.source || '', notes: r.notes || ''
        })),
        treatmentLines: (tlM.get(id) || []).map(l => ({
          id: l.id, lineNo: l.line_no, setting: l.setting || '', regimen: l.regimen || '',
          startDate: l.start_date || '', endDate: l.end_date || '', stopReason: l.stop_reason || '',
          stopReasonCode: l.stop_reason_code || '', response: l.response || '', responseCode: l.response_code || '',
          agents: (taM.get(l.id) || []).map(a => ({
            id: a.id, drug: a.drug, dose: a.dose || '', schedule: a.schedule || '',
            startDate: a.start_date || '', endDate: a.end_date || ''
          }))
        })),
        labValues: (labM.get(id) || []).map(r => ({
          id: r.id, date: r.rec_date, itemCode: r.item_code, item: r.item_label || r.item_code,
          value: r.value, unit: r.unit || '', lab: r.lab || '', method: r.method || '',
          refRange: r.ref_range || '', flag: r.flag || '', note: r.note || '', source: r.source || ''
        })),
        clinicalRecords: (crM.get(id) || []).map(r => ({
          id: r.id, category: r.category, item: r.item, date: r.rec_date, val: r.value,
          unit: r.unit || '', status: r.status || '', note: r.note || ''
        })),
        events: (evM.get(id) || []).map(r => ({
          id: r.id, date: r.event_date, type: r.event_type, gleason: r.gleason || '', stage: r.stage || '',
          isSurgery: !!r.is_surgery, psaRecordId: r.psa_record_id, testoRecordId: r.testo_record_id,
          labRecordId: r.lab_record_id, notes: r.notes || ''
        })),
        pathologyReports: (pathM.get(id) || []).map(r => ({
          id: r.id, eventId: r.event_id, specimenType: r.specimen_type, reportDate: r.report_date,
          coresTotal: r.cores_total, coresPositive: r.cores_positive, coresPositivePct: r.cores_positive_pct,
          gleasonPrimary: r.gleason_primary, gleasonSecondary: r.gleason_secondary, gleasonTotal: r.gleason_total,
          isup: r.isup, ptnm: r.ptnm || '', marginStatus: r.margin_status || 'unknown', marginSite: r.margin_site || '',
          ece: r.ece == null ? null : !!r.ece, svi: r.svi == null ? null : !!r.svi,
          lnPositive: r.ln_positive, lnExamined: r.ln_examined,
          idcP: r.idc_p == null ? null : !!r.idc_p, cribriform: r.cribriform == null ? null : !!r.cribriform,
          dac: r.dac == null ? null : !!r.dac, nepc: r.nepc == null ? null : !!r.nepc, nepcDetail: r.nepc_detail || '',
          pni: r.pni == null ? null : !!r.pni, tumorVolumePct: r.tumor_volume_pct, tumorCellPct: r.tumor_cell_pct,
          isPrimary: !!r.is_primary, notes: r.notes || ''
        })),
        imagingStudies: (imgM.get(id) || []).map(r => ({
          id: r.id, eventId: r.event_id, modality: r.modality, studyDate: r.study_date, region: r.region || '',
          lesionCount: r.lesion_count, metastaticSites: r.metastatic_sites || '',
          extraPelvic: r.extra_pelvic == null ? null : !!r.extra_pelvic, newLesion: r.new_lesion == null ? null : !!r.new_lesion,
          pirads: r.pirads, psmaPositive: r.psma_positive == null ? null : !!r.psma_positive,
          psmaSuvmax: r.psma_suvmax, psmaLesionCount: r.psma_lesion_count, recist: r.recist || '', pcwg: r.pcwg || '',
          flare: r.flare == null ? null : !!r.flare, oligoStatus: r.oligo_status || '', isCurrent: !!r.is_current,
          notes: r.notes || '', prostateVolumeMl: r.prostate_volume_ml,
          dimTransverseCm: r.dim_transverse_cm, dimApCm: r.dim_ap_cm, dimCranialCm: r.dim_cranial_cm
        })),
        radiationRecords: (rtM.get(id) || []).map(r => ({
          id: r.id, eventId: r.event_id, rtType: r.rt_type, startDate: r.start_date, endDate: r.end_date || '',
          doseGy: r.dose_gy, fractions: r.fractions, target: r.target || '',
          concurrentAdt: r.concurrent_adt == null ? null : !!r.concurrent_adt, adtDurationMonths: r.adt_duration_months,
          technique: r.technique || '', toxicityGrade: r.toxicity_grade || '', isCurrent: !!r.is_current, notes: r.notes || ''
        })),
        outcomes: (outM.get(id) || []).map(r => ({
          id: r.id, eventId: r.event_id, outcomeType: r.outcome_type, eventDate: r.event_date,
          subtype: r.subtype || '', basis: r.basis || '', psaValue: r.psa_value,
          imagingNegative: r.imaging_negative == null ? null : !!r.imaging_negative,
          metastaticSites: r.metastatic_sites || '', lesionCount: r.lesion_count, oligoStatus: r.oligo_status || '',
          deathCause: r.death_cause || '', lostReason: r.lost_reason || '', lastContactDate: r.last_contact_date || '', note: r.note || ''
        })),
        specimens: (specM.get(id) || []).map(r => ({
          id: r.id, sampleType: r.sample_type, collectionDate: r.collection_date, timepoint: r.timepoint || '',
          treatmentStatus: r.treatment_status || '', storage: r.storage || '', tumorCellPct: r.tumor_cell_pct,
          nucleicQuality: r.nucleic_quality || '', libraryId: r.library_id || '', biobankId: r.biobank_id || '', notes: r.notes || ''
        })),
        genomicTests: (genM.get(id) || []).map(r => ({
          id: r.id, specimenId: r.specimen_id, testType: r.test_type, testDate: r.test_date,
          lab: r.lab || '', platform: r.platform || '', genes: r.genes || '', hrrStatus: r.hrr_status || '',
          msiStatus: r.msi_status || '', tmbValue: r.tmb_value, arStatus: r.ar_status || '',
          tp53Status: r.tp53_status || '', ptenStatus: r.pten_status || '', rb1Status: r.rb1_status || '',
          resultSummary: r.result_summary || '', notes: r.notes || ''
        })),
        ihcResults: (ihcM.get(id) || []).map(r => ({
          id: r.id, specimenId: r.specimen_id, marker: r.marker, result: r.result,
          percent: r.percent, intensity: r.intensity || '', testDate: r.test_date || '', lab: r.lab || '', notes: r.notes || ''
        })),
        workspace: {
          episodes: (epM.get(id) || []).map(r => ({
            id: r.id, episodeType: r.episode_type, templateCode: r.template_code, label: r.label || '',
            intent: r.intent || '', lineId: r.line_id, guidelineScenario: r.guideline_scenario || '',
            guidelineOptionId: r.guideline_option_id || '', recommendationLevel: r.recommendation_level || '',
            guidelineRef: r.guideline_ref || '', startDate: r.start_date, endDate: r.end_date || '',
            status: r.status, stopReasonCode: r.stop_reason_code || '', followupIntervalDays: r.followup_interval_days,
            source: r.source || '', notes: r.notes || ''
          })),
          visits: (vM.get(id) || []).map(r => ({
            id: r.id, visitDate: r.visit_date, visitType: r.visit_type, department: r.department || '',
            physician: r.physician || '', ecog: r.ecog, painNrs: r.pain_nrs, summary: r.summary || '',
            nextPlan: r.next_plan || '', nextVisitDate: r.next_visit_date || '',
            mdtParticipants: r.mdt_participants || '', mdtConclusion: r.mdt_conclusion || '',
            source: r.source || '', status: r.status || ''
          })),
          rows: (vrM.get(id) || []).map(r => ({
            id: r.id, visitId: r.visit_id, episodeId: r.episode_id, visitNo: r.visit_no, rowType: r.row_type,
            overallResponse: r.overall_response, responseBasis: r.response_basis, psaResponse: r.psa_response || '',
            imagingResponse: r.imaging_response || '', clinicalResponse: r.clinical_response || '',
            ecog: r.ecog, painNrs: r.pain_nrs, symptomStatus: r.symptom_status || '',
            summary: r.summary || '', notes: r.notes || '', nextVisitDate: r.next_visit_date || ''
          })),
          adverseEvents: (aeM.get(id) || []).map(r => ({
            id: r.id, visitId: r.visit_id, episodeRowId: r.episode_row_id, chemoCycleId: r.chemo_cycle_id,
            episodeId: r.episode_id, termCode: r.term_code, termLabel: r.term_label, grade: r.grade,
            ctcaeVersion: r.ctcae_version || '', gradeBasis: r.grade_basis || '', onsetDate: r.onset_date || '',
            resolutionDate: r.resolution_date || '', recoveryStatus: r.recovery_status || '', auxMeds: r.aux_meds || '',
            management: r.management || '', action: r.action || '', causality: r.causality || '', notes: r.notes || ''
          })),
          surgeryRecords: (surgM.get(id) || []).map(r => ({
            id: r.id, episodeId: r.episode_id, surgeryDate: r.surgery_date, surgeon: r.surgeon || '',
            procedure: r.procedure || '', approach: r.approach || '', nerveSparing: r.nerve_sparing || '',
            lnDissection: r.ln_dissection || '', lnExaminedLeft: r.ln_examined_left, lnPositiveLeft: r.ln_positive_left,
            lnExaminedRight: r.ln_examined_right, lnPositiveRight: r.ln_positive_right,
            catheterDays: r.catheter_days, drainDays: r.drain_days, complications: safeJsonArr(r.complications_json),
            complicationManagement: r.complication_management || '', conversion: !!r.conversion,
            bloodLossMl: r.blood_loss_ml, hospitalDays: r.hospital_days, notes: r.notes || ''
          })),
          chemoCycles: (chemoM.get(id) || []).map(r => ({
            id: r.id, episodeId: r.episode_id, lineId: r.line_id, cycleNo: r.cycle_no, cycleDate: r.cycle_date,
            regimen: r.regimen || '', agents: safeJsonArr(r.agents_json), bsa: r.bsa,
            plannedDose: r.planned_dose || '', actualDose: r.actual_dose || '', doseReductionPct: r.dose_reduction_pct,
            delayDays: r.delay_days, delayReason: r.delay_reason || '', gcsf: !!r.gcsf, ecog: r.ecog,
            nextCycleDate: r.next_cycle_date || '', notes: r.notes || ''
          })),
          administrations: (admM.get(id) || []).map(r => ({
            id: r.id, medicationId: r.medication_id, episodeId: r.episode_id, adminDate: r.admin_date,
            drug: r.drug, dose: r.dose || '', route: r.route || '', site: r.site || '', lot: r.lot || '',
            nextDueDate: r.next_due_date || '', notes: r.notes || ''
          })),
          comorbidities: (comM.get(id) || []).map(r => ({
            id: r.id, system: r.system || '', diseaseCode: r.disease_code, diseaseLabel: r.disease_label || '',
            status: r.status, severity: r.severity || '', diagnosedDate: r.diagnosed_date || '', notes: r.notes || ''
          })),
          diseaseStates: (dsM.get(id) || []).map(r => ({
            id: r.id, stateCode: r.state_code, stateLabel: r.state_label || '', sinceDate: r.since_date,
            basis: r.basis || '', status: r.status, isCurrent: !!r.is_current, confirmedAt: r.confirmed_at || ''
          }))
        }
      });
    }
  }
  return out;
}

if (parentPort) {
  const { dbFile, ids, deidentify, exportedBy, today } = workerData;
  const db = new Database(dbFile, { readonly: true });
  try {
    db.pragma('busy_timeout = 15000');
    const { ClinicalCore, ExportCore } = loadExportCore();
    const patients = batchLoadPatients(db, ids);
    const bundle = ExportCore.buildBundle(patients, {
      deidentify: !!deidentify,
      today,
      appVersion: '2.2',
      dictionaryVersion: '2026-11-27',
      exportedBy: exportedBy || '',
      derived: p => {
        const a = ClinicalCore.assess(p, today);
        const tb = ClinicalCore.tumorBurden(p);
        return {
          risk: (a.strata && a.strata.strata) || '',
          riskBasis: (a.strata && a.strata.why) || '',
          tumorBurden: tb ? tb.label : '',
          tumorBurdenBasis: tb ? tb.basis : ''
        };
      }
    });
    parentPort.postMessage({
      ok: true,
      count: patients.length,
      fileCount: bundle.files.length,
      zip: bundle.zip
    });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    db.close();
  }
}
