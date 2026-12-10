const settingsEndpoint = '/api/admin/settings';
const maxDepartments = 50;
const maxSections = 20;

export function validateHotlineInput(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '请填写护理咨询热线';
  if ([...trimmed].length > 25) return '护理咨询热线不能超过 25 个字符';
  if (!/^\+?[0-9 ()-]+$/.test(trimmed)) return '请输入有效的联系电话（仅支持数字、空格、括号和连字符）';
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (!/^[0-9]{7,15}$/.test(digits)) return '联系电话需包含 7 至 15 位数字';
  return '';
}

export function validateDepartmentName(value, existing = [], excludeId = '') {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '请填写科室名称';
  if ([...trimmed].length > 40) return '科室名称不能超过 40 个字符';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '科室名称包含不支持的字符';
  if (existing.some(item => item.id !== excludeId && item.name === trimmed)) return '该科室名称已存在';
  return '';
}

export function validateAgreementDraft(draft) {
  const errors = {};
  const checks = [
    ['title', '协议标题', true, 60],
    ['partyA', '甲方名称', true, 40],
    ['partyB', '乙方名称', true, 40],
    ['company', '护理公司名称', true, 80],
    ['notice', '协议顶部提示', false, 300],
  ];
  for (const [key, label, required, limit] of checks) {
    const text = String(draft?.[key] ?? '').trim();
    if (required && !text) errors[key] = '请填写' + label;
    else if ([...text].length > limit) errors[key] = label + '不能超过 ' + limit + ' 个字符';
  }
  const sections = Array.isArray(draft?.sections) ? draft.sections : [];
  if (!sections.length) {
    errors.sections = '请至少填写一条协议条款';
  } else if (sections.length > maxSections) {
    errors.sections = '协议条款不能超过 ' + maxSections + ' 条';
  } else {
    sections.forEach((section, index) => {
      const title = String(section?.title ?? '').trim();
      const content = String(section?.content ?? '').trim();
      if (!title) errors[`sections.${index}.title`] = '请填写条款标题';
      else if ([...title].length > 60) errors[`sections.${index}.title`] = '条款标题不能超过 60 个字符';
      if (!content) errors[`sections.${index}.content`] = '请填写条款正文';
      else if ([...content].length > 1500) errors[`sections.${index}.content`] = '条款正文不能超过 1500 个字符';
    });
  }
  return errors;
}

export function createSystemSettingsEditor(section, { api, handleSessionError, escape, formatDate }) {
  const topMessage = section.querySelector('[data-settings-message]');
  const topRetry = section.querySelector('[data-settings-retry]');
  const body = section.querySelector('[data-settings-body]');

  let current = null;
  let loadController = null;
  let savingSection = '';
  let editingDeptId = '';
  let editingDeptValue = '';
  let editingDeptError = '';
  let newDeptValue = '';
  let newDeptError = '';
  let hotlineValue = '';
  let hotlineError = '';
  let hotlineDirty = false;
  let agreementDraft = null;
  let agreementErrors = {};
  let agreementDirty = false;
  let sectionFeedback = { hotline: null, department: null, agreement: null };
  let stale = false;

  function setTopStatus(message, { error = false, retryLabel = '' } = {}) {
    topMessage.classList.toggle('admin-price-error', error);
    topMessage.textContent = message;
    topRetry.textContent = retryLabel;
    topRetry.hidden = !retryLabel;
  }

  function cloneAgreement(agreement) {
    return {
      title: agreement?.title ?? '',
      partyA: agreement?.partyA ?? '',
      partyB: agreement?.partyB ?? '',
      company: agreement?.company ?? '',
      notice: agreement?.notice ?? '',
      sections: (agreement?.sections ?? []).map(item => ({ title: item.title ?? '', content: item.content ?? '' })),
    };
  }

  function applyLoaded(data, { forceDrafts = false } = {}) {
    current = data;
    stale = false;
    if (forceDrafts || !hotlineDirty) {
      hotlineValue = data.companyPhone || '';
      hotlineError = '';
      hotlineDirty = false;
    }
    if (forceDrafts || !agreementDirty) {
      agreementDraft = cloneAgreement(data.agreement);
      agreementErrors = {};
      agreementDirty = false;
    }
    if (editingDeptId && !data.departments.some(item => item.id === editingDeptId)) {
      editingDeptId = '';
      editingDeptValue = '';
      editingDeptError = '';
    }
    render();
  }

  function feedbackMarkup(kind) {
    const info = sectionFeedback[kind];
    if (!info?.text) return '';
    return `<p class="admin-settings-feedback${info.error ? ' admin-price-error' : ''}" role="${info.error ? 'alert' : 'status'}">${escape(info.text)}</p>`;
  }

  function render() {
    if (!current) {
      body.innerHTML = '';
      return;
    }
    const busy = Boolean(savingSection);
    const activeCount = current.departments.filter(item => item.active).length;
    const versionText = current.agreement?.version || '默认版本';
    const updatedMeta = current.updatedAt
      ? `最近更新：${formatDate(current.updatedAt)}${current.updatedBy ? '（' + escape(current.updatedBy) + '）' : ''}`
      : '';

    body.innerHTML = `
      <article class="admin-settings-card" aria-labelledby="settings-hotline-title">
        <div class="admin-settings-card-head">
          <div>
            <h2 id="settings-hotline-title">护理咨询热线</h2>
            <p class="admin-price-muted">用于患者端首页与居家预约成功页的一键拨打，保存后立即生效。</p>
          </div>
          ${updatedMeta ? `<span class="admin-price-muted">${updatedMeta}</span>` : ''}
        </div>
        <form class="admin-settings-inline-form" data-settings-hotline-form novalidate>
          <label class="admin-price-form-field">
            <span>咨询电话</span>
            <input name="companyPhone" type="tel" maxlength="25" value="${escape(hotlineValue)}"
              placeholder="例如 13694770135" aria-invalid="${hotlineError ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
            <span class="admin-price-error" role="alert">${escape(hotlineError)}</span>
          </label>
          <button type="submit" class="admin-primary-button" ${busy || stale ? 'disabled' : ''}>
            ${savingSection === 'hotline' ? '保存中…' : '保存热线'}
          </button>
        </form>
        ${feedbackMarkup('hotline')}
      </article>

      <article class="admin-settings-card" aria-labelledby="settings-dept-title">
        <div class="admin-settings-card-head">
          <div>
            <h2 id="settings-dept-title">医院病区 / 科室设置</h2>
            <p class="admin-price-muted">患者端医院陪护仅显示启用中的科室；停用或删除不会影响历史订单。</p>
          </div>
          <span class="admin-price-muted">启用 ${activeCount} / 共 ${current.departments.length} 个</span>
        </div>
        <form class="admin-settings-inline-form" data-settings-dept-create-form novalidate>
          <label class="admin-price-form-field">
            <span>新增病区或科室</span>
            <input name="departmentName" type="text" maxlength="40" value="${escape(newDeptValue)}"
              placeholder="输入科室名称，例如 心内科病区" aria-invalid="${newDeptError ? 'true' : 'false'}"
              ${busy || stale || current.departments.length >= maxDepartments ? 'disabled' : ''}>
            <span class="admin-price-error" role="alert">${escape(newDeptError)}</span>
          </label>
          <button type="submit" class="admin-primary-button" ${busy || stale || current.departments.length >= maxDepartments ? 'disabled' : ''}>
            ${savingSection === 'department-create' ? '添加中…' : '新增科室'}
          </button>
        </form>
        ${feedbackMarkup('department')}
        <table class="admin-price-table admin-settings-dept-table" role="table" aria-label="医院病区和科室列表">
          <thead>
            <tr><th scope="col">病区 / 科室名称</th><th scope="col">状态</th><th scope="col">操作</th></tr>
          </thead>
          <tbody>
            ${current.departments.map(dept => {
              const isEditing = editingDeptId === dept.id;
              const isLastActive = dept.active && activeCount <= 1;
              if (isEditing) {
                return `<tr class="admin-price-row-editing" data-dept-id="${escape(dept.id)}">
                  <td>
                    <div class="admin-price-form-field admin-price-inline-field">
                      <input type="text" maxlength="40" data-dept-edit-input value="${escape(editingDeptValue)}"
                        aria-label="编辑科室名称" aria-invalid="${editingDeptError ? 'true' : 'false'}" ${busy ? 'disabled' : ''}>
                      <span class="admin-price-error" role="alert">${escape(editingDeptError)}</span>
                    </div>
                  </td>
                  <td><span class="admin-status admin-status--${dept.active ? 'paid' : 'refunded'}">${dept.active ? '启用中' : '已停用'}</span></td>
                  <td class="admin-settings-dept-actions">
                    <button type="button" class="admin-text-button" data-dept-action="save" data-dept-id="${escape(dept.id)}" ${busy ? 'disabled' : ''}>保存</button>
                    <button type="button" class="admin-text-button" data-dept-action="cancel" ${busy ? 'disabled' : ''}>取消</button>
                  </td>
                </tr>`;
              }
              return `<tr data-dept-id="${escape(dept.id)}">
                <th scope="row">${escape(dept.name)}</th>
                <td><span class="admin-status admin-status--${dept.active ? 'paid' : 'refunded'}">${dept.active ? '启用中' : '已停用'}</span></td>
                <td class="admin-settings-dept-actions">
                  <button type="button" class="admin-text-button" data-dept-action="edit" data-dept-id="${escape(dept.id)}" ${busy || stale ? 'disabled' : ''}>编辑</button>
                  <button type="button" class="admin-text-button" data-dept-action="toggle" data-dept-id="${escape(dept.id)}"
                    data-dept-next="${dept.active ? 'false' : 'true'}"
                    ${busy || stale || isLastActive ? 'disabled' : ''}
                    ${isLastActive ? 'title="至少保留一个启用中的科室"' : ''}>${dept.active ? '停用' : '启用'}</button>
                  <button type="button" class="admin-text-button admin-settings-danger" data-dept-action="delete" data-dept-id="${escape(dept.id)}"
                    ${busy || stale || isLastActive ? 'disabled' : ''}
                    ${isLastActive ? 'title="至少保留一个启用中的科室"' : ''}>删除</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </article>

      <article class="admin-settings-card" aria-labelledby="settings-agreement-title">
        <div class="admin-settings-card-head">
          <div>
            <h2 id="settings-agreement-title">住院陪护服务知情同意书</h2>
            <p class="admin-price-muted">保存后自动升级版本号；新下单强制签署新版，历史订单保留当时签署的原文与笔迹。</p>
          </div>
          <span class="admin-status admin-status--reserved">当前版本：${escape(versionText)}</span>
        </div>
        <form class="admin-settings-agreement-form" data-settings-agreement-form novalidate>
          <div class="admin-settings-grid">
            <label class="admin-price-form-field">
              <span>协议标题</span>
              <input name="title" type="text" maxlength="60" value="${escape(agreementDraft.title)}"
                aria-invalid="${agreementErrors.title ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
              <span class="admin-price-error" role="alert">${escape(agreementErrors.title || '')}</span>
            </label>
            <label class="admin-price-form-field">
              <span>护理公司名称</span>
              <input name="company" type="text" maxlength="80" value="${escape(agreementDraft.company)}"
                aria-invalid="${agreementErrors.company ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
              <span class="admin-price-error" role="alert">${escape(agreementErrors.company || '')}</span>
            </label>
            <label class="admin-price-form-field">
              <span>甲方名称</span>
              <input name="partyA" type="text" maxlength="40" value="${escape(agreementDraft.partyA)}"
                aria-invalid="${agreementErrors.partyA ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
              <span class="admin-price-error" role="alert">${escape(agreementErrors.partyA || '')}</span>
            </label>
            <label class="admin-price-form-field">
              <span>乙方名称</span>
              <input name="partyB" type="text" maxlength="40" value="${escape(agreementDraft.partyB)}"
                aria-invalid="${agreementErrors.partyB ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
              <span class="admin-price-error" role="alert">${escape(agreementErrors.partyB || '')}</span>
            </label>
          </div>
          <label class="admin-price-form-field">
            <span>协议顶部说明（选填）</span>
            <textarea name="notice" rows="2" maxlength="300"
              aria-invalid="${agreementErrors.notice ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>${escape(agreementDraft.notice)}</textarea>
            <span class="admin-price-error" role="alert">${escape(agreementErrors.notice || '')}</span>
          </label>
          <div class="admin-settings-clauses">
            <div class="admin-settings-clauses-head">
              <strong>协议条款（${agreementDraft.sections.length} 条）</strong>
              <button type="button" class="admin-text-button" data-agreement-action="add-section"
                ${busy || stale || agreementDraft.sections.length >= maxSections ? 'disabled' : ''}>+ 新增条款</button>
            </div>
            ${agreementErrors.sections ? `<p class="admin-price-error" role="alert">${escape(agreementErrors.sections)}</p>` : ''}
            ${agreementDraft.sections.map((item, index) => `
              <div class="admin-settings-clause" data-clause-index="${index}">
                <div class="admin-settings-clause-head">
                  <label class="admin-price-form-field">
                    <span>条款 ${index + 1} 标题</span>
                    <input type="text" maxlength="60" data-clause-field="title" data-clause-index="${index}" value="${escape(item.title)}"
                      aria-invalid="${agreementErrors[`sections.${index}.title`] ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>
                    <span class="admin-price-error" role="alert">${escape(agreementErrors[`sections.${index}.title`] || '')}</span>
                  </label>
                  <button type="button" class="admin-text-button admin-settings-danger" data-agreement-action="remove-section"
                    data-clause-index="${index}" ${busy || stale || agreementDraft.sections.length <= 1 ? 'disabled' : ''}>删除</button>
                </div>
                <label class="admin-price-form-field">
                  <span>条款正文</span>
                  <textarea rows="3" maxlength="1500" data-clause-field="content" data-clause-index="${index}"
                    aria-invalid="${agreementErrors[`sections.${index}.content`] ? 'true' : 'false'}" ${busy || stale ? 'disabled' : ''}>${escape(item.content)}</textarea>
                  <span class="admin-price-error" role="alert">${escape(agreementErrors[`sections.${index}.content`] || '')}</span>
                </label>
              </div>
            `).join('')}
          </div>
          ${feedbackMarkup('agreement')}
          <div class="admin-price-actions">
            <button type="button" class="admin-text-button" data-agreement-action="reset" ${busy || !agreementDirty ? 'disabled' : ''}>还原未保存内容</button>
            <button type="submit" class="admin-primary-button" ${busy || stale ? 'disabled' : ''}>
              ${savingSection === 'agreement' ? '保存中…' : '保存同意书'}
            </button>
          </div>
        </form>
      </article>
    `;
  }

  async function load({ forceDrafts = false } = {}) {
    if (loadController) loadController.abort();
    const controller = new AbortController();
    loadController = controller;
    section.setAttribute('aria-busy', 'true');
    if (!current) setTopStatus('正在加载系统设置…');
    try {
      const data = await api(settingsEndpoint, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setTopStatus('');
      applyLoaded(data, { forceDrafts });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (handleSessionError(error)) return;
      setTopStatus(error.message || '暂时无法加载系统设置。', { error: true, retryLabel: '重试' });
    } finally {
      if (loadController === controller) {
        loadController = null;
        section.removeAttribute('aria-busy');
      }
    }
  }

  async function save(kind, payload, { busyKey = kind, onSuccess } = {}) {
    if (!current || savingSection) return;
    savingSection = busyKey;
    sectionFeedback[kind] = null;
    render();
    try {
      const updated = await api(settingsEndpoint, {
        method: 'POST',
        data: { revision: current.revision, ...payload },
      });
      savingSection = '';
      if (onSuccess) onSuccess(updated);
      applyLoaded(updated, { forceDrafts: kind === 'agreement' || kind === 'hotline' });
    } catch (error) {
      savingSection = '';
      if (handleSessionError(error)) return;
      if (error.code === 'SYSTEM_SETTINGS_CONFLICT') {
        stale = true;
        setTopStatus('系统设置已被其他操作更新，请先重新加载再保存。', { error: true, retryLabel: '重新加载' });
      } else {
        sectionFeedback[kind] = { error: true, text: error.message || '保存失败，请重试。' };
        if (kind === 'hotline' && error.fields?.companyPhone) hotlineError = error.fields.companyPhone;
        if (kind === 'department' && error.fields?.name) {
          if (busyKey === 'department-create') newDeptError = error.fields.name;
          else editingDeptError = error.fields.name;
        }
        if (kind === 'agreement' && error.fields) agreementErrors = error.fields;
      }
      render();
    }
  }

  body.addEventListener('input', (event) => {
    const target = event.target;
    if (target.closest('[data-settings-hotline-form]')) {
      hotlineValue = target.value;
      hotlineDirty = true;
      hotlineError = '';
      sectionFeedback.hotline = null;
      return;
    }
    if (target.closest('[data-settings-dept-create-form]')) {
      newDeptValue = target.value;
      newDeptError = '';
      sectionFeedback.department = null;
      return;
    }
    if (target.matches('[data-dept-edit-input]')) {
      editingDeptValue = target.value;
      editingDeptError = '';
      return;
    }
    if (target.closest('[data-settings-agreement-form]') && agreementDraft) {
      agreementDirty = true;
      sectionFeedback.agreement = null;
      if (target.dataset.clauseField) {
        const index = Number(target.dataset.clauseIndex);
        const field = target.dataset.clauseField;
        if (agreementDraft.sections[index]) {
          agreementDraft.sections[index][field] = target.value;
          delete agreementErrors[`sections.${index}.${field}`];
        }
      } else if (Object.hasOwn(agreementDraft, target.name)) {
        agreementDraft[target.name] = target.value;
        delete agreementErrors[target.name];
      }
    }
  });

  body.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!current || savingSection || stale) return;
    if (event.target.matches('[data-settings-hotline-form]')) {
      hotlineError = validateHotlineInput(hotlineValue);
      if (hotlineError) {
        render();
        return;
      }
      void save('hotline', { section: 'hotline', companyPhone: hotlineValue.trim() }, {
        onSuccess() {
          hotlineDirty = false;
          sectionFeedback.hotline = { error: false, text: '护理咨询热线已保存，小程序已同步生效。' };
        },
      });
      return;
    }
    if (event.target.matches('[data-settings-dept-create-form]')) {
      newDeptError = validateDepartmentName(newDeptValue, current.departments);
      if (newDeptError) {
        render();
        return;
      }
      void save('department', { section: 'department', action: 'create', name: newDeptValue.trim() }, {
        busyKey: 'department-create',
        onSuccess() {
          newDeptValue = '';
          newDeptError = '';
          sectionFeedback.department = { error: false, text: '新科室已添加并启用。' };
        },
      });
      return;
    }
    if (event.target.matches('[data-settings-agreement-form]')) {
      agreementErrors = validateAgreementDraft(agreementDraft);
      if (Object.keys(agreementErrors).length) {
        sectionFeedback.agreement = { error: true, text: '请先修正标红的同意书内容。' };
        render();
        return;
      }
      const prevVersion = current.agreement?.version;
      void save('agreement', { section: 'agreement', ...agreementDraft }, {
        onSuccess(updated) {
          agreementDirty = false;
          const version = updated.agreement?.version;
          sectionFeedback.agreement = {
            error: false,
            text: version && version !== prevVersion
              ? `知情同意书已保存，版本已更新为 ${version}。`
              : '知情同意书内容无变化。',
          };
        },
      });
    }
  });

  body.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled || !current || savingSection) return;
    const deptAction = button.dataset.deptAction;
    if (deptAction) {
      const id = button.dataset.deptId;
      const target = current.departments.find(item => item.id === id);
      if (deptAction === 'edit' && target) {
        editingDeptId = id;
        editingDeptValue = target.name;
        editingDeptError = '';
        sectionFeedback.department = null;
        render();
        body.querySelector('[data-dept-edit-input]')?.focus();
      } else if (deptAction === 'cancel') {
        editingDeptId = '';
        editingDeptValue = '';
        editingDeptError = '';
        render();
      } else if (deptAction === 'save' && target) {
        editingDeptError = validateDepartmentName(editingDeptValue, current.departments, id);
        if (editingDeptError) {
          render();
          return;
        }
        void save('department', { section: 'department', action: 'update', id, name: editingDeptValue.trim() }, {
          busyKey: 'department-update',
          onSuccess() {
            editingDeptId = '';
            editingDeptValue = '';
            editingDeptError = '';
            sectionFeedback.department = { error: false, text: '科室名称已更新。' };
          },
        });
      } else if (deptAction === 'toggle' && target) {
        const active = button.dataset.deptNext === 'true';
        void save('department', { section: 'department', action: 'toggle', id, active }, {
          busyKey: 'department-toggle',
          onSuccess() {
            sectionFeedback.department = { error: false, text: `已${active ? '启用' : '停用'}「${target.name}」。` };
          },
        });
      } else if (deptAction === 'delete' && target) {
        void save('department', { section: 'department', action: 'delete', id }, {
          busyKey: 'department-delete',
          onSuccess() {
            sectionFeedback.department = { error: false, text: `已删除科室「${target.name}」。` };
          },
        });
      }
      return;
    }

    const agreementAction = button.dataset.agreementAction;
    if (agreementAction && agreementDraft) {
      if (agreementAction === 'add-section' && agreementDraft.sections.length < maxSections) {
        agreementDraft.sections.push({ title: '', content: '' });
        agreementDirty = true;
        delete agreementErrors.sections;
        render();
      } else if (agreementAction === 'remove-section' && agreementDraft.sections.length > 1) {
        const index = Number(button.dataset.clauseIndex);
        agreementDraft.sections.splice(index, 1);
        agreementDirty = true;
        agreementErrors = {};
        render();
      } else if (agreementAction === 'reset') {
        agreementDraft = cloneAgreement(current.agreement);
        agreementErrors = {};
        agreementDirty = false;
        sectionFeedback.agreement = null;
        render();
      }
    }
  });

  topRetry.addEventListener('click', () => {
    void load({ forceDrafts: stale });
  });

  return {
    open() {
      if (!savingSection) void load();
    },
    close() {
      if (loadController) loadController.abort();
      loadController = null;
    },
  };
}
