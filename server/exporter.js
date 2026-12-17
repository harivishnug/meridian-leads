import ExcelJS from 'exceljs';
import { C, now, parse, newId } from './store.js';
import { queryBusinesses } from './businesses.js';
import { classLabel, statusLabel, describeConfig, SITE_CONDITIONS, PLATFORMS } from '../shared/constants.js';
import { taxonomyLabel } from '../shared/taxonomy.js';
import { getProvider } from './providers/index.js';
import { countryName } from './geo.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
export const SCOPES = {
  search_all: 'All results of a search',
  search_qualified: 'Qualified leads of a search',
  search_high: 'High-potential leads of a search (score 75+)',
  saved: 'Saved leads',
  custom: 'Custom filtered results',
  selected: 'Selected rows',
};

const COLUMNS = [
  ['Business name', (b) => b.name, 34], ['Industry', (b) => b.industry_label, 22], ['Category', (b) => b.category, 22],
  ['Address', (b) => b.address, 40], ['City', (b) => b.city, 18], ['Region', (b) => b.region, 16], ['Postal code', (b) => b.postal_code, 12],
  ['Country', (b) => (b.country_code ? countryName(b.country_code) : null), 16], ['Found near', (b) => b.found_near, 22],
  ['Phone', (b) => b.phone, 20], ['Email', (b) => b.email, 30], ['Email source', (b) => b.email_source, 12],
  ['Website', (b) => b.website, 34], ['Website condition', (b) => SITE_CONDITIONS[b.site_condition] || b.site_condition, 20],
  ['Design', (b) => b.analysis?.summary?.design, 14], ['Mobile experience', (b) => b.analysis?.summary?.mobile, 14], ['SSL', (b) => b.analysis?.summary?.ssl, 10],
  ['Performance', (b) => b.analysis?.summary?.performance, 18], ['Call to action', (b) => b.analysis?.summary?.cta, 12], ['Contact form', (b) => b.analysis?.summary?.form, 12],
  ['Website weaknesses', (b) => (b.analysis?.weaknesses || []).join('; '), 50],
  ...PLATFORMS.map((p) => [p.label, (b) => b.social?.[p.id] || null, 30]),
  ['Rating', (b) => b.rating, 8], ['Review count', (b) => b.review_count, 12],
  ['Rating source', (b) => (b.rating == null ? null : { google_places: 'Google', serpapi: 'Google Maps via SerpApi', serper: 'Google Maps via Serper', website: 'Published on own website' }[b.rating_source || b.provider] || b.rating_source || null), 24],
  ['Review profiles', (b) => Object.values(b.review_links || {}).join(' ') || null, 40],
  ['Lead score', (b) => b.score, 10], ['Classification', (b) => (b.score_class ? classLabel(b.score_class) : null), 24], ['Why', (b) => b.score_detail?.headline, 60],
  ['Qualified', (b) => (b.qualified === undefined ? null : b.qualified == null ? 'Pending' : b.qualified ? 'Yes' : 'No'), 10],
  ['Lead status', (b) => (b.lead_status ? statusLabel(b.lead_status) : null), 16], ['Tags', (b) => (b.tags || []).join(', '), 20],
  ['Deal value', (b) => b.deal_value, 12], ['Currency', (b) => (b.deal_value != null ? b.lead_currency : null), 9], ['Follow-up date', (b) => b.follow_up_date, 14],
  ['Listing URL', (b) => b.maps_url, 40], ['Data source', (b) => getProvider(b.provider)?.name || b.provider, 20],
  ['First seen', (b) => b.first_seen_at, 22], ['Listing retrieved', (b) => b.source_fetched_at, 22], ['Website analyzed', (b) => b.analyzed_at, 22],
];

const csvCell = (v) => {
  if (v == null) return '';
  let s = String(v);
  // Neutralise spreadsheet formulas, but leave phone numbers such as "+49 30 123" readable.
  if (typeof v !== 'number' && (/^[=@\t\r]/.test(s) || /^[+\-](?![\d\s(])/.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function buildExport(userId, { format = 'csv', scope = 'saved', searchId = null, filters = {}, ids = [] }) {
  if (!['csv', 'xlsx', 'json'].includes(format)) throw bad('Choose CSV, Excel or JSON.');
  if (!SCOPES[scope]) throw bad('Unknown export scope.');
  let search = null;
  if (searchId) {
    search = await C.searches(userId).get(String(searchId));
    if (!search) throw bad('Search not found.', 404);
  }
  if (scope.startsWith('search_') && !search) throw bad('Choose a search to export.');
  if (scope === 'selected' && !ids.length) throw bad('Select at least one row.');

  const params = {
    search_all: { searchId }, search_qualified: { searchId, qualified: 'yes' }, search_high: { searchId, qualified: 'yes', minScore: 75 },
    saved: { ...filters, scope: 'saved' }, custom: { ...filters, ...(searchId ? { searchId } : {}) }, selected: { ids, ...(searchId ? { searchId } : {}) },
  }[scope];
  const { rows } = await queryBusinesses(userId, { sort: 'score', dir: 'desc', ...params }, { full: true });

  const exportedAt = now();
  const config = search ? parse(search.config, {}) : null;
  const conditions = config ? describeConfig(config, { industryLabel: taxonomyLabel, caps: getProvider(search.provider)?.capabilities }).filter((c) => !c.ignored).map((c) => `${c.group}: ${c.text}`) : [];
  const label = `${SCOPES[scope]}${search ? `: ${search.name}` : ''}`;
  const stamp = exportedAt.slice(0, 16).replace(/[:T]/g, '-');
  const base = `leads-${(search?.name || scope).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${stamp}`;
  const headers = COLUMNS.map((c) => c[0]);
  const values = rows.map((b) => COLUMNS.map((c) => c[1](b) ?? null));
  let buffer, mime, ext;

  if (format === 'csv') {
    const meta = ['Search', 'Search filters', 'Exported at'];
    const metaVals = [search?.name || '', conditions.join(' | '), exportedAt];
    const lines = [[...headers, ...meta].map(csvCell).join(',')];
    for (const v of values) lines.push([...v, ...metaVals].map(csvCell).join(','));
    buffer = Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8'); mime = 'text/csv; charset=utf-8'; ext = 'csv';
  } else if (format === 'json') {
    const keyOf = (h) => h.toLowerCase().replace(/[^a-z0-9]+(.)/g, (_, c) => c.toUpperCase());
    buffer = Buffer.from(JSON.stringify({
      exportedAt, scope: label, count: rows.length,
      search: search ? { id: search.id, name: search.name, ranAt: search.created_at, dataSource: getProvider(search.provider)?.name, filters: conditions, configuration: config } : null,
      leads: rows.map((b, i) => ({
        ...Object.fromEntries(headers.map((h, j) => [keyOf(h), values[i][j]])),
        scoreBreakdown: b.score_detail?.breakdown?.map((d) => ({ dimension: d.label, points: d.points, max: d.max, notes: d.notes })) || null,
        websiteFindings: b.analysis?.findings || null,
      })),
    }, null, 2), 'utf8');
    mime = 'application/json'; ext = 'json';
  } else {
    const wb = new ExcelJS.Workbook();
    wb.created = new Date();
    const ws = wb.addWorksheet('Leads', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
    ws.columns = COLUMNS.map(([header, , width]) => ({ header, width }));
    values.forEach((v) => ws.addRow(v));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9EDEB' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
    const info = wb.addWorksheet('Export info');
    info.columns = [{ width: 24 }, { width: 100 }];
    info.addRows([['Exported at', exportedAt], ['Scope', label], ['Leads', rows.length], ['Search', search?.name || '—'], ['Search run at', search?.created_at || '—'], ['Data source', search ? getProvider(search.provider)?.name : '—'], [], ['Search filters', '']]);
    conditions.forEach((c) => info.addRow(['', c]));
    info.getColumn(1).font = { bold: true };
    buffer = Buffer.from(await wb.xlsx.writeBuffer());
    mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'; ext = 'xlsx';
  }

  await C.exports(userId).set(newId(), { format, label, row_count: rows.length, params: JSON.stringify({ format, scope, searchId, filters, ids: scope === 'selected' ? ids : [] }), created_at: exportedAt });
  return { buffer, mime, filename: `${base}.${ext}`, rowCount: rows.length };
}

export const listExports = async (userId) => (await C.exports(userId).query({ orderBy: [['created_at', 'desc']], limit: 100 }))
  .map((e) => ({ id: e.id, format: e.format, label: e.label, rowCount: e.row_count, params: parse(e.params, {}), createdAt: e.created_at }));
