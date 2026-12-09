import { icon } from './demo-icons.js';

const maxPriceCents = 4294967295;
const priceEndpoint = '/api/admin/hospital-prices';
const units = ['12小时', '24小时', '天'];
const fields = { name: '陪护项目', unit: '单位', priceCents: '价格' };
const asYuan = (cents) => (cents / 100).toFixed(2);

export function priceCents(value) {
  const parts = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value);
  if (!parts) return null;
  const cents = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'));
  return cents > 0 && cents <= maxPriceCents ? cents : null;
}

function inputAmount(value, previous) {
  let normalized = value.normalize('NFKC');
  if (/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(normalized)) normalized = normalized.replaceAll(',', '');
  if (normalized.startsWith('.')) normalized = '0' + normalized;
  return /^\d{0,8}(\.\d{0,2})?$/.test(normalized) ? normalized : previous;
}

function draftValues(item) {
  return item
    ? { name: item.name, unit: item.unit, priceCents: asYuan(item.priceCents) }
    : { name: '', unit: '', priceCents: '' };
}

export function mergeHospitalTierDraft(previous, draft, latest, unresolved = new Set()) {
  const incoming = draftValues(latest);
  const values = { ...draft };
  const conflicts = new Set();
  for (const field of Object.keys(fields)) {
    const proposed = field === 'priceCents' ? priceCents(draft[field]) : draft[field].trim();
    if (proposed === previous[field] || proposed === latest[field]) {
      values[field] = incoming[field];
    } else if (latest[field] !== previous[field] || unresolved.has(field)) {
      conflicts.add(field);
    }
  }
  return { values, conflicts };
}

export function savedHospitalTier(submitted, items) {
  return items.find(item => (submitted.action === 'create' || submitted.id === item.id)
    && Object.keys(fields).every(field => submitted[field] === item[field]));
}

export function signaturePathMarkup(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0 || strokes.length > 64) return '';
  let remaining = 2400;
  const paths = [];
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length === 0 || stroke.length > remaining) return '';
    remaining -= stroke.length;
    const points = [];
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2
        || !point.every(value => Number.isInteger(value) && value >= 0 && value <= 1000)) return '';
      points.push(point[0] + ' ' + point[1]);
    }
    paths.push(`<path d="M${points[0]} L${points.length === 1 ? points[0] : points.slice(1).join(' ')}" />`);
  }
  return paths.join('');
}

export function agreementSignatureDetails(signature) {
  const role = signature.role === 'family' ? '家属' : signature.role === 'patient' ? '本人' : '';
  const fields = [['签署人', signature.name], ['签署身份', role], ['与被照护人关系', signature.relationship]]
    .filter(([, value]) => value);
  // New pads use the same scale for both axes. Older records were stretched into the full field.
  return { fields, aspect: fields.length ? 'none' : 'xMidYMid meet' };
}

function fieldValue(field, raw) {
  return field === 'priceCents' ? priceCents(raw) : raw.trim();
}

export function hospitalPriceFieldUpdate(item, revision, field, raw) {
  const { id, name, unit, priceCents: cents } = item;
  return { id, revision, action: 'update', name, unit, priceCents: cents, [field]: fieldValue(field, raw) };
}

export function createHospitalPriceEditor(section, { api, handleSessionError, escape, formatDate }) {
  const messages = section.querySelector('[data-price-message]');
  const retry = section.querySelector('[data-price-retry]');
  const feedbackRegion = messages.parentElement;
  const body = section.querySelector('[data-price-body]');
  body.innerHTML = `<div class="admin-price-toolbar" hidden>
      <button class="admin-primary-button admin-price-add" type="button" data-price-create>新增陪护项目</button>
    </div>
    <div class="admin-price-conflict" data-price-conflicts hidden>
      <p role="status"></p>
      <button class="admin-text-button" type="button" data-price-resolve="current">采用当前值</button>
      <button class="admin-text-button" type="button" data-price-resolve="mine">保留我的修改</button>
    </div>
    <table class="admin-price-table" role="table" aria-label="医院陪护项目" hidden>
      <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">陪护项目</th><th scope="col" role="columnheader">单位</th><th scope="col" role="columnheader">价格（元）</th><th scope="col" role="columnheader">操作</th></tr></thead>
      <tbody role="rowgroup"></tbody>
    </table>
    <details class="admin-price-history" hidden>
      <summary>调价记录</summary>
      <div data-price-history-content></div>
    </details>
    <dialog class="admin-dialog admin-price-create-dialog" data-price-create-dialog aria-labelledby="price-create-title"></dialog>`;
  const toolbar = body.querySelector('.admin-price-toolbar');
  const addButton = toolbar.querySelector('[data-price-create]');
  const conflictBox = body.querySelector('[data-price-conflicts]');
  const table = body.querySelector('.admin-price-table');
  table.after(feedbackRegion);
  const rows = table.querySelector('tbody');
  const history = body.querySelector('.admin-price-history');
  const historyContent = history.querySelector('[data-price-history-content]');
  const dialog = body.querySelector('[data-price-create-dialog]');
  let catalog;
  let editor;
  let request;
  let inFlight;
  let pendingCheck;
  let stale = false;

  function updateFeedback(text, reload, message, label, error) {
    text.classList.toggle('admin-price-error', error);
    text.textContent = message;
    reload.textContent = label;
    reload.hidden = !label;
  }

  function feedback(message, { reloadLabel = '', error = false } = {}) {
    const dialogMessage = dialog.querySelector('[data-price-create-message]');
    const dialogRetry = dialog.querySelector('[data-price-load-retry]');
    updateFeedback(messages, retry, dialog.open ? '' : message, dialog.open ? '' : reloadLabel, error);
    if (dialogMessage) {
      updateFeedback(dialogMessage, dialogRetry, message, reloadLabel, error);
      dialogMessage.parentElement.hidden = !message && !reloadLabel;
    }
  }

  function rowFor(id) {
    return [...rows.children].find(row => row.dataset.priceId === id);
  }

  function controls() {
    const busy = Boolean(request);
    section.setAttribute('aria-busy', String(busy));
    retry.disabled = busy;
    toolbar.hidden = !catalog;
    addButton.disabled = !catalog || busy || Boolean(editor) || stale;
    for (const button of rows.querySelectorAll('[data-price-edit]')) {
      button.disabled = busy || Boolean(editor) || stale;
    }
    if (!editor) return;
    if (editor.base) {
      editor.node.querySelector('[data-price-done]').textContent = inFlight ? '保存中…' : '完成';
      const retrySave = editor.node.querySelector('[data-price-save-retry]');
      retrySave.hidden = !editor.paused || !editor.queued.size || stale || editor.conflicts.size > 0;
      retrySave.disabled = busy;
      for (const button of conflictBox.querySelectorAll('button')) button.disabled = busy || stale;
    } else {
      const form = dialog.querySelector('form');
      form.querySelector('fieldset').disabled = Boolean(inFlight);
      form.querySelector('[data-price-cancel]').disabled = Boolean(inFlight);
      form.querySelector('[data-price-load-retry]').disabled = busy;
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = busy || stale;
      submit.textContent = inFlight ? '保存中…' : '保存项目';
    }
  }

  function formatTier(tier) {
    return `${escape(tier.name)} · ${asYuan(tier.priceCents)} 元 / ${escape(tier.unit)}`;
  }

  function historyChange(change) {
    if (change.action === 'create' && change.after) return `新增 ${formatTier(change.after)}`;
    if (change.before && change.after) return `${formatTier(change.before)} → ${formatTier(change.after)}`;
    return `<strong>${escape(change.name)}</strong> ${asYuan(change.beforeCents)} 元 → ${asYuan(change.afterCents)} 元 / ${escape(change.unit)}`;
  }

  function displayRow(row, item) {
    const wasFocused = row.contains(document.activeElement);
    row.dataset.priceId = item.id;
    row.setAttribute('role', 'row');
    row.classList.remove('admin-price-row-editing');
    row.innerHTML = `<th scope="row" role="rowheader" class="admin-price-name">${escape(item.name)}</th>
      <td role="cell" class="admin-price-unit"><span aria-hidden="true" class="admin-price-card-label">单位</span>${escape(item.unit)}</td>
      <td role="cell" class="admin-price-value"><span aria-hidden="true" class="admin-price-card-label">价格（元）</span>${asYuan(item.priceCents)}</td>
      <td role="cell" class="admin-price-row-actions"><button type="button" class="admin-text-button admin-price-edit"
        data-price-edit="${escape(item.id)}" aria-label="编辑 ${escape(item.name)} ${escape(item.unit)}">编辑</button></td>`;
    if (wasFocused) row.querySelector('button').focus({ preventScroll: true });
  }

  function renderCatalog(previous) {
    if (!catalog.items.length) {
      rows.innerHTML = '<tr role="row"><td class="admin-price-empty" role="cell" colspan="4">暂无陪护项目</td></tr>';
    } else {
      const oldRows = new Map([...rows.children].map(row => [row.dataset.priceId, row]));
      const oldItems = new Map((previous?.items ?? []).map(item => [item.id, item]));
      for (const [index, item] of catalog.items.entries()) {
        const row = oldRows.get(item.id) ?? document.createElement('tr');
        if (editor?.node !== row && Object.keys(fields).some(field => oldItems.get(item.id)?.[field] !== item[field])) {
          displayRow(row, item);
        }
        if (rows.children[index] !== row) rows.insertBefore(row, rows.children[index] ?? null);
        oldRows.delete(item.id);
      }
      for (const row of oldRows.values()) row.remove();
    }
    const expanded = new Set([...historyContent.querySelectorAll('details[open]')].map(detail => detail.dataset.priceRevision));
    historyContent.innerHTML = catalog.history.map(revision => {
      const key = String(revision.revision ?? revision.changedAt);
      return `<details class="admin-price-history-entry" data-price-revision="${escape(key)}"${expanded.has(key) ? ' open' : ''}>
        <summary><span>${formatDate(revision.changedAt)}</span><span>${escape(revision.changedBy)}</span></summary>
        <ul>${revision.changes.map(change => `<li>${historyChange(change)}</li>`).join('')}</ul>
      </details>`;
    }).join('') || '<p class="admin-price-muted">暂无调价记录</p>';
    table.hidden = false;
    history.hidden = false;
  }

  function assertCatalog(response) {
    if (!Number.isSafeInteger(response?.revision) || !Array.isArray(response.items) || !Array.isArray(response.history)) {
      throw new Error('价格目录返回不完整');
    }
  }

  function applyCatalog(response, commit) {
    assertCatalog(response);
    if (response.revision === catalog?.revision) return;
    const previous = catalog;
    catalog = response;
    renderCatalog(previous);
    if (!editor?.base) return;
    const latest = catalog.items.find(item => item.id === editor.base.id);
    if (!latest) {
      closeEditor();
      feedback('原项目已不可用，请重新选择。', { error: true });
      return;
    }
    // A later value typed in the same cell is a new draft after our own write, not a remote conflict.
    const base = commit?.field ? { ...editor.base, [commit.field]: commit.data[commit.field] } : editor.base;
    const merged = mergeHospitalTierDraft(base, editor.values, latest, editor.conflicts);
    Object.assign(editor, merged, { base: latest });
    syncEditor();
  }

  function fieldControl(field) {
    return editor?.node.querySelector(`[data-price-field="${field}"]`);
  }

  function fieldError(field, message) {
    const control = fieldControl(field);
    if (!control) return;
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    editor.node.querySelector(`[data-price-error="${field}"]`).textContent = message || '';
  }

  function syncEditor() {
    for (const field of ['name', 'priceCents']) {
      const control = fieldControl(field);
      if (control.value !== editor.values[field]) control.value = editor.values[field];
    }
    editor.node.querySelector('#price-unit-value').textContent = editor.values.unit || '请选择单位';
    for (const button of editor.node.querySelectorAll('[data-price-unit]')) {
      button.setAttribute('aria-pressed', String(button.dataset.priceUnit === editor.values.unit));
    }
    conflictBox.hidden = !editor.conflicts.size;
    if (editor.conflicts.size) {
      const changed = [...editor.conflicts].map(field => fields[field]).join('、');
      conflictBox.querySelector('p').textContent = `${changed}已被更新。当前项目为${editor.base.name} · ${editor.base.unit} · ${asYuan(editor.base.priceCents)} 元。`;
    }
  }

  function fieldMarkup(field, inline) {
    const id = { name: 'price-name', unit: 'price-unit', priceCents: 'price-amount' }[field];
    const label = field === 'priceCents' ? '价格（元）' : fields[field];
    const labelMarkup = `<label for="${id}"${inline ? ' class="admin-price-card-label"' : ''}>${label}</label>`;
    const unitMarkup = `<span${inline ? ' class="admin-price-card-label"' : ''}>单位</span>
      <details class="admin-dropdown admin-price-dropdown" data-price-unit-menu>
        <summary id="price-unit" data-price-field="unit" aria-label="单位" aria-describedby="price-error-unit">
          <span id="price-unit-value"></span>${icon('chevron')}
        </summary>
        <div class="admin-filter-options">${units.map(unit =>
          `<button type="button" data-price-unit="${unit}">${unit}</button>`).join('')}</div>
      </details>`;
    const inputMarkup = `${labelMarkup}<input id="${id}" data-price-field="${field}" type="text"
      ${field === 'priceCents' ? 'inputmode="decimal"' : ''} autocomplete="off" required
      ${inline ? `aria-label="${label}"` : ''} aria-describedby="price-error-${field}">`;
    return `<div class="admin-price-form-field${inline ? ' admin-price-inline-field' : field === 'name' ? ' admin-price-name-field' : ''}">
      ${field === 'unit' ? unitMarkup : inputMarkup}
      <p id="price-error-${field}" class="admin-price-error" data-price-error="${field}" aria-live="polite"></p>
    </div>`;
  }

  function openEditor(item) {
    const node = item ? rowFor(item.id) : dialog;
    if (!node) return;
    editor = { base: item, node, values: draftValues(item), conflicts: new Set(), queued: new Map(), paused: false };
    if (item) {
      node.classList.add('admin-price-row-editing');
      node.innerHTML = `<th scope="row" role="rowheader" class="admin-price-name">${fieldMarkup('name', true)}</th>
        <td role="cell" class="admin-price-unit">${fieldMarkup('unit', true)}</td>
        <td role="cell" class="admin-price-value">${fieldMarkup('priceCents', true)}</td>
        <td role="cell" class="admin-price-row-actions">
          <button class="admin-text-button admin-price-edit" type="button" data-price-done>完成</button>
          <button class="admin-text-button admin-price-edit" type="button" data-price-save-retry hidden>重试</button>
        </td>`;
      node.querySelector('.admin-price-name').append(feedbackRegion, conflictBox);
    } else {
      dialog.innerHTML = `<form class="admin-price-create-form" data-price-form novalidate>
        <h2 id="price-create-title" class="admin-price-create-heading">新增陪护项目</h2>
        <fieldset class="admin-price-create-fields" aria-labelledby="price-create-title">
          ${Object.keys(fields).map(field => fieldMarkup(field, false)).join('')}
        </fieldset>
        <div class="admin-price-feedback" hidden>
          <p role="status" data-price-create-message></p>
          <button type="button" class="admin-text-button" data-price-load-retry hidden></button>
        </div>
        <div class="admin-price-actions">
          <button class="admin-text-button" type="button" data-price-cancel>取消</button>
          <button class="admin-primary-button" type="submit">保存项目</button>
        </div>
      </form>`;
      dialog.showModal();
    }
    feedback('');
    syncEditor();
    controls();
    fieldControl('name').focus({ preventScroll: true });
  }

  function closeEditor() {
    const current = editor;
    if (!current) return;
    editor = null;
    conflictBox.hidden = true;
    if (current.base) {
      table.before(conflictBox);
      table.after(feedbackRegion);
      if (current.node.isConnected) displayRow(current.node, current.base);
    } else {
      dialog.close();
      dialog.replaceChildren();
    }
    controls();
    const focusTarget = current.base ? current.node.querySelector('[data-price-edit]') : addButton;
    focusTarget?.focus({ preventScroll: true });
  }

  function completeSave(response, commit, message) {
    pendingCheck = null;
    stale = false;
    applyCatalog(response, commit);
    if (!commit.field) closeEditor();
    feedback(message);
  }

  function pauseCommit(commit) {
    if (!commit.field || !editor?.base) return;
    if (!editor.queued.has(commit.field) && editor.values[commit.field] === commit.raw) {
      editor.queued.set(commit.field, commit.raw);
    }
    editor.paused = Boolean(editor.queued.size);
  }

  async function load() {
    if (request) return;
    const controller = new AbortController();
    request = controller;
    feedback(catalog ? '正在更新价格…' : '正在加载价格…');
    controls();
    try {
      const response = await api(priceEndpoint, { signal: controller.signal });
      if (controller.signal.aborted) return;
      assertCatalog(response);
      const saved = pendingCheck && savedHospitalTier(pendingCheck.data, response.items);
      if (saved) {
        completeSave(response, pendingCheck, '项目已保存。');
        if (editor?.base) editor.paused = false;
        return;
      }
      if (pendingCheck) pauseCommit(pendingCheck);
      pendingCheck = null;
      stale = false;
      applyCatalog(response);
      feedback(editor?.base && editor.paused ? '已读取最新目录，可核对后重试。' : '');
    } catch (error) {
      if (controller.signal.aborted || handleSessionError(error)) return;
      feedback('暂时无法加载价格，请重试。', { reloadLabel: '重新加载', error: true });
    } finally {
      request = null;
      controls();
      settleFields();
    }
  }

  function invalidFields(data, changedField) {
    const errors = {};
    if (!data.name || [...data.name].length > 60 || /[\u0000-\u001f\u007f]/.test(data.name)) {
      errors.name = '请填写有效的陪护项目名称，最多 60 个字符。';
    }
    if (!units.includes(data.unit)) errors.unit = '请选择计费单位。';
    if (data.priceCents === null) errors.priceCents = '请填写大于零的有效金额，最多两位小数。';
    if (!errors.name && !errors.unit && catalog.items.some(item =>
      item.name === data.name && item.unit === data.unit && item.id !== data.id)) {
      errors[changedField === 'unit' ? 'unit' : 'name'] = '相同名称和计费单位的陪护项目已存在。';
    }
    return errors;
  }

  function showErrors(errors, focus = false) {
    const invalid = Object.keys(fields).filter(field => errors[field]);
    for (const field of Object.keys(fields)) fieldError(field, errors[field]);
    if (focus && invalid.length) fieldControl(invalid[0]).focus();
    return invalid.length > 0;
  }

  async function verifySave(commit, controller) {
    const { data } = commit;
    const { signal } = controller;
    feedback('正在核对保存结果…');
    try {
      const latest = await api(priceEndpoint, { signal });
      if (signal.aborted) return;
      assertCatalog(latest);
      if (savedHospitalTier(data, latest.items)) {
        completeSave(latest, commit, '项目已保存。');
        return;
      }
      applyCatalog(latest);
      pauseCommit(commit);
      const unchanged = latest.revision === data.revision;
      feedback(unchanged ? '尚未保存，已保留输入，可重试。' : '价格目录已更新。已保留输入，请核对后重试。', { error: true });
    } catch (error) {
      if (signal.aborted || handleSessionError(error)) return;
      pendingCheck = commit;
      stale = true;
      feedback('暂时无法核对保存结果。请先读取最新价格。', { reloadLabel: '读取最新价格', error: true });
    }
  }

  async function save(commit) {
    const controller = new AbortController();
    const { signal } = controller;
    request = controller;
    inFlight = commit;
    feedback('正在保存项目…');
    controls();
    try {
      const response = await api(priceEndpoint, { method: 'POST', data: commit.data, signal });
      if (signal.aborted) return;
      assertCatalog(response);
      if (!savedHospitalTier(commit.data, response.items)) throw new Error('目录缺少已保存的项目');
      completeSave(response, commit, '项目已保存。');
    } catch (error) {
      if (signal.aborted || handleSessionError(error)) return;
      if ((error.status === 409 && error.code === 'HOSPITAL_PRICE_CHANGED') || !error.status || error.status >= 500) {
        await verifySave(commit, controller);
      } else {
        const errors = error.fields ?? (error.code === 'HOSPITAL_TIER_DUPLICATE' ? { name: error.message } : {});
        const member = commit.field;
        if (member) {
          if (editor.values[member] === commit.raw) fieldError(member, errors[member] || Object.values(errors)[0] || error.message);
          feedback('');
        } else {
          inFlight = null;
          controls();
          if (showErrors(errors, true)) feedback('');
          else feedback(error.message || '暂时无法保存项目，已保留输入，可重试。', { error: true });
        }
      }
    } finally {
      request = null;
      inFlight = null;
      controls();
      settleFields();
    }
  }

  function flushFields() {
    if (!editor?.base || request || stale || editor.paused || editor.conflicts.size) return;
    for (const [field, raw] of editor.queued) {
      editor.queued.delete(field);
      const data = hospitalPriceFieldUpdate(editor.base, catalog.revision, field, raw);
      const errors = invalidFields(data, field);
      const error = errors[field] || Object.values(errors)[0];
      if (error) {
        if (editor.values[field] === raw) fieldError(field, error);
        continue;
      }
      if (data[field] !== editor.base[field]) {
        void save({ field, raw, data });
        break;
      }
    }
  }

  function queueField(field) {
    editor.queued.set(field, editor.values[field]);
    flushFields();
  }

  function settleFields() {
    flushFields();
    if (!request && editor?.finishRequested) finishRow();
  }

  function resetField(field) {
    const saved = inFlight?.field === field ? inFlight.data : editor.base;
    editor.values[field] = draftValues(saved)[field];
    editor.queued.delete(field);
    editor.conflicts.delete(field);
    if (!editor.queued.size) editor.paused = false;
    fieldError(field, '');
    syncEditor();
    controls();
  }

  function finishRow() {
    editor.finishRequested = Boolean(request);
    if (request) return;
    const changed = Object.keys(fields).find(field => fieldValue(field, editor.values[field]) !== editor.base[field]);
    if (changed || stale || editor.conflicts.size) {
      if (changed) fieldControl(changed).focus({ preventScroll: true });
      feedback('请先处理未保存的修改。', { error: true, reloadLabel: stale ? '读取最新价格' : '' });
      return;
    }
    closeEditor();
    feedback('');
  }

  function resolveConflict(chooseCurrent) {
    for (const field of [...editor.conflicts]) {
      if (chooseCurrent) resetField(field);
      else {
        editor.conflicts.delete(field);
        editor.queued.set(field, editor.values[field]);
      }
    }
    editor.paused = false;
    feedback('');
    syncEditor();
    controls();
    flushFields();
  }

  function captureInput(event) {
    const input = event.target.closest('input[data-price-field]');
    if (!input || !editor?.node.contains(input) || event.isComposing) return;
    const field = input.dataset.priceField;
    const value = field === 'priceCents' ? inputAmount(input.value, editor.values[field]) : [...input.value].slice(0, 60).join('');
    if (value !== input.value) input.value = value;
    editor.values[field] = value;
    fieldError(field, '');
    if (!request && !stale && !editor.paused && !editor.conflicts.size) feedback('');
  }
  section.addEventListener('input', captureInput);
  section.addEventListener('compositionend', captureInput);

  section.addEventListener('click', (event) => {
    const menu = editor?.node.querySelector('[data-price-unit-menu]');
    if (menu && !menu.contains(event.target)) menu.open = false;
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.matches('[data-price-create]')) openEditor(null);
    else if (button.matches('[data-price-edit]')) {
      const item = catalog.items.find(entry => entry.id === button.dataset.priceEdit);
      if (item) openEditor(item);
    } else if (button.matches('[data-price-cancel]')) {
      closeEditor();
      feedback('');
    } else if (button.matches('[data-price-load-retry]')) void load();
    else if (button.matches('[data-price-done]')) finishRow();
    else if (button.matches('[data-price-save-retry]')) {
      editor.paused = false;
      flushFields();
      controls();
    } else if (button.dataset.priceResolve) resolveConflict(button.dataset.priceResolve === 'current');
    else if (button.dataset.priceUnit && editor && menu?.contains(button)) {
      editor.values.unit = button.dataset.priceUnit;
      fieldError('unit', '');
      syncEditor();
      menu.open = false;
      menu.querySelector('summary').focus({ preventScroll: true });
      if (editor.base) queueField('unit');
    }
  });

  section.addEventListener('focusout', (event) => {
    if (!editor?.node.contains(event.target)) return;
    const menu = event.target.closest('[data-price-unit-menu]');
    if (menu && !menu.contains(event.relatedTarget)) menu.open = false;
    if (editor.base && event.target.matches('input[data-price-field]')) {
      captureInput(event);
      queueField(event.target.dataset.priceField);
    }
  });
  section.addEventListener('keydown', (event) => {
    if (!editor?.node.contains(event.target) || event.isComposing) return;
    const menu = event.target.closest('[data-price-unit-menu][open]');
    if (event.key === 'Escape' && menu) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus({ preventScroll: true });
      return;
    }
    const field = event.target.closest('input[data-price-field], summary[data-price-field]')?.dataset.priceField;
    if (!editor.base || !field) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      resetField(field);
    } else if (event.key === 'Enter' && event.target.matches('input')) {
      event.preventDefault();
      event.target.blur();
    }
  });

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!inFlight) {
      closeEditor();
      feedback('');
    }
  });
  retry.addEventListener('click', () => void load());
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!editor || editor.base || request || stale) return;
    const data = { revision: catalog.revision, action: 'create' };
    for (const field of Object.keys(fields)) data[field] = fieldValue(field, editor.values[field]);
    if (!showErrors(invalidFields(data), true)) void save({ data });
  });

  return {
    open() { if (!editor) void load(); },
    close() {
      editor = null;
      pendingCheck = null;
      request?.abort();
      if (dialog.open) dialog.close();
    },
  };
}
