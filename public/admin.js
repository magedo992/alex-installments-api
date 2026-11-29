(() => {
  const TOKEN_KEY = 'alex_admin_token';
  const USER_KEY = 'alex_admin_user';

  const loginSection = document.getElementById('login-section');
  const dashboardSection = document.getElementById('dashboard-section');
  const sessionBar = document.getElementById('session-bar');
  const adminBadge = document.getElementById('admin-badge');
  const logoutBtn = document.getElementById('logout-btn');
  const globalStatus = document.getElementById('global-status');

  const loginForm = document.getElementById('login-form');
  const loginSubmit = document.getElementById('login-submit');
  const createUserForm = document.getElementById('create-user-form');
  const createUserSubmit = document.getElementById('create-user-submit');

  const roleSelect = document.getElementById('new-role');
  const branchField = document.getElementById('branch-field');
  const branchSelect = document.getElementById('new-branch-select');
  const branchInput = document.getElementById('new-branch-input');
  const deviceInput = document.getElementById('new-device-id');
  const refreshUsersBtn = document.getElementById('refresh-users-btn');
  const usersTbody = document.getElementById('users-tbody');
  const usersSummary = document.getElementById('users-summary');
  const editUserSection = document.getElementById('edit-user-section');
  const editUserForm = document.getElementById('edit-user-form');
  const editUserSubmit = document.getElementById('edit-user-submit');
  const cancelEditUserBtn = document.getElementById('cancel-edit-user');
  const editUserIdentity = document.getElementById('edit-user-identity');
  const editRoleSelect = document.getElementById('edit-role');
  const editBranchField = document.getElementById('edit-branch-field');
  const editBranchSelect = document.getElementById('edit-branch-select');
  const editBranchInput = document.getElementById('edit-branch-input');
  const editArabicName = document.getElementById('edit-arabic-name');
  const clearArabicName = document.getElementById('edit-clear-arabic-name');
  const editDeviceId = document.getElementById('edit-device-id');
  const clearDeviceId = document.getElementById('edit-clear-device-id');

  let useManualBranch = false;
  let cachedBranches = [];
  let cachedUsers = [];
  let editingUserId = null;

  function showStatus(message, type) {
    globalStatus.textContent = message;
    globalStatus.className = `status-banner ${type}`;
    globalStatus.hidden = false;
  }

  function clearStatus() {
    globalStatus.hidden = true;
    globalStatus.textContent = '';
  }

  function getToken() {
    return localStorage.getItem(TOKEN_KEY);
  }

  function getCurrentUser() {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    } catch {
      return null;
    }
  }

  function setSession(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  }

  function syncBranchRequirement() {
    const isEmployee = roleSelect.value === 'employee';
    branchField.hidden = !isEmployee;

    if (useManualBranch) {
      branchSelect.hidden = true;
      branchSelect.required = false;
      branchInput.hidden = false;
      branchInput.required = isEmployee;
    } else {
      branchInput.hidden = true;
      branchInput.required = false;
      branchSelect.hidden = false;
      branchSelect.required = isEmployee;
    }
  }

  async function apiFetch(url, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    const token = getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function loadBranches() {
    try {
      const { res, data } = await apiFetch('/api/auth/branches');
      if (!res.ok) {
        useManualBranch = true;
        cachedBranches = [];
        populateEditBranches();
        syncBranchRequirement();
        return;
      }

      const branches = Array.isArray(data.data) ? data.data : [];
      cachedBranches = branches;
      branchSelect.innerHTML = '';
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'اختر الفرع...';
      branchSelect.appendChild(placeholder);

      if (branches.length === 0) {
        useManualBranch = true;
      } else {
        useManualBranch = false;
        for (const b of branches) {
          const opt = document.createElement('option');
          opt.value = String(b.id);
          opt.textContent = `${b.name || 'فرع'} (#${b.id})`;
          branchSelect.appendChild(opt);
        }
      }
      populateEditBranches();
      syncBranchRequirement();
    } catch {
      useManualBranch = true;
      cachedBranches = [];
      populateEditBranches();
      syncBranchRequirement();
    }
  }

  function populateEditBranches(selectedId = editBranchSelect.value) {
    editBranchSelect.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'بدون فرع';
    editBranchSelect.appendChild(placeholder);
    for (const branch of cachedBranches) {
      const option = document.createElement('option');
      option.value = String(branch.id);
      option.textContent = `${branch.name || 'فرع'} (#${branch.id})`;
      editBranchSelect.appendChild(option);
    }
    editBranchSelect.hidden = useManualBranch;
    editBranchInput.hidden = !useManualBranch;
    if (selectedId != null && selectedId !== '') {
      if (useManualBranch) editBranchInput.value = String(selectedId);
      else editBranchSelect.value = String(selectedId);
    }
  }

  function syncEditBranchRequirement() {
    const required = editRoleSelect.value === 'employee';
    editBranchField.classList.toggle('required-field', required);
    editBranchSelect.required = required && !useManualBranch;
    editBranchInput.required = required && useManualBranch;
  }

  function closeEditUser() {
    editingUserId = null;
    editUserForm.reset();
    editUserSection.hidden = true;
  }

  function openEditUser(user) {
    editingUserId = user.id;
    document.getElementById('edit-username').value = user.username || '';
    document.getElementById('edit-email').value = user.email || '';
    editArabicName.value = user.arabic_name || '';
    editArabicName.disabled = false;
    clearArabicName.checked = false;
    editRoleSelect.value = user.role || 'employee';
    populateEditBranches(user.branch_id);
    editBranchInput.value = !useManualBranch && user.branch_id != null ? String(user.branch_id) : '';
    editDeviceId.value = user.device_id || '';
    clearDeviceId.checked = false;
    editDeviceId.disabled = false;
    clearArabicName.disabled = false;
    editUserIdentity.textContent = `${user.username} — ${user.email}`;
    editUserSection.hidden = false;
    syncEditBranchRequirement();
    editUserSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('edit-username').focus({ preventScroll: true });
  }

  async function loadUsers() {
    usersTbody.innerHTML = '';
    const loadingRow = document.createElement('tr');
    const loadingCell = document.createElement('td');
    loadingCell.colSpan = 7;
    loadingCell.className = 'empty-cell';
    loadingCell.textContent = 'جارٍ تحميل المستخدمين...';
    loadingRow.appendChild(loadingCell);
    usersTbody.appendChild(loadingRow);
    usersSummary.textContent = 'جارٍ تحميل قائمة الحسابات...';

    try {
      const { res, data } = await apiFetch('/api/auth/users');
      if (res.status === 401 || res.status === 403) {
        clearSession();
        renderView();
        showStatus('انتهت الجلسة أو ليس لديك صلاحية الأدمن. يرجى تسجيل الدخول مجدداً.', 'error');
        return;
      }
      if (!res.ok) {
        throw new Error(data.message || 'تعذر تحميل المستخدمين');
      }

      const users = Array.isArray(data.data) ? data.data : [];
      cachedUsers = users;
      usersTbody.innerHTML = '';

      if (users.length === 0) {
        usersSummary.textContent = 'لا توجد حسابات مستخدمين حتى الآن.';
        const emptyRow = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.colSpan = 7;
        emptyCell.className = 'empty-cell';
        emptyCell.textContent = 'لا يوجد مستخدمون مسجلون حالياً.';
        emptyRow.appendChild(emptyCell);
        usersTbody.appendChild(emptyRow);
        return;
      }

      usersSummary.textContent = `${users.length} ${users.length === 1 ? 'حساب' : 'حسابات'} مسجلة في النظام`;

      for (const u of users) {
        const tr = document.createElement('tr');

        const tdUser = document.createElement('td');
        tdUser.textContent = u.username;

        const tdArabicName = document.createElement('td');
        tdArabicName.textContent = u.arabic_name || '—';

        const tdEmail = document.createElement('td');
        tdEmail.textContent = u.email;

        const tdRole = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = `role-pill ${u.role}`;
        badge.textContent = u.role;
        tdRole.appendChild(badge);

        const tdBranch = document.createElement('td');
        tdBranch.textContent = u.branch_id != null ? String(u.branch_id) : '—';

        const tdDevice = document.createElement('td');
        tdDevice.textContent = u.device_id ? String(u.device_id) : '—';
        tdDevice.dir = 'ltr';
        tdDevice.className = 'device-cell';

        const tdActions = document.createElement('td');
        tdActions.className = 'actions-cell';
        const actionButtons = document.createElement('div');
        actionButtons.className = 'action-buttons';
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'btn btn-secondary btn-small';
        editButton.dataset.editUserId = u.id;
        editButton.textContent = 'تعديل';
        editButton.setAttribute('aria-label', `تعديل بيانات ${u.username}`);
        actionButtons.appendChild(editButton);

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'btn btn-danger btn-small';
        deleteButton.dataset.deleteUserId = u.id;
        deleteButton.textContent = 'حذف';
        deleteButton.setAttribute('aria-label', `حذف المستخدم ${u.username}`);
        const currentUser = getCurrentUser();
        if (currentUser && String(currentUser.id) === String(u.id)) {
          deleteButton.disabled = true;
          deleteButton.title = 'لا يمكن حذف حساب الأدمن المستخدم حالياً';
        }
        actionButtons.appendChild(deleteButton);
        tdActions.appendChild(actionButtons);

        tr.append(tdUser, tdArabicName, tdEmail, tdRole, tdBranch, tdDevice, tdActions);
        usersTbody.appendChild(tr);
      }
    } catch (err) {
      usersTbody.innerHTML = '';
      const errRow = document.createElement('tr');
      const errCell = document.createElement('td');
      errCell.colSpan = 7;
      errCell.className = 'empty-cell';
      errCell.textContent = err.message || 'حدث خطأ أثناء تحميل القائمة';
      errRow.appendChild(errCell);
      usersTbody.appendChild(errRow);
    }
  }

  function renderView() {
    const token = getToken();
    let user = null;
    try {
      user = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    } catch {
      user = null;
    }

    const isAdmin = Boolean(token && user && user.role === 'admin');
    loginSection.hidden = isAdmin;
    dashboardSection.hidden = !isAdmin;
    sessionBar.hidden = !isAdmin;

    if (isAdmin) {
      adminBadge.textContent = `${user.username} (${user.role})`;
      syncBranchRequirement();
      loadBranches();
      loadUsers();
    }
  }

  document.querySelectorAll('.toggle-pw').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const show = target.type === 'password';
      target.type = show ? 'text' : 'password';
      btn.textContent = show ? 'إخفاء' : 'إظهار';
      btn.setAttribute('aria-pressed', String(show));
    });
  });

  roleSelect.addEventListener('change', syncBranchRequirement);
  refreshUsersBtn.addEventListener('click', loadUsers);
  editRoleSelect.addEventListener('change', syncEditBranchRequirement);
  cancelEditUserBtn.addEventListener('click', closeEditUser);
  clearArabicName.addEventListener('change', () => {
    editArabicName.disabled = clearArabicName.checked;
    if (clearArabicName.checked) {
      editArabicName.dataset.previousValue = editArabicName.value;
      editArabicName.value = '';
    } else {
      editArabicName.value = editArabicName.dataset.previousValue || '';
    }
  });
  clearDeviceId.addEventListener('change', () => {
    editDeviceId.disabled = clearDeviceId.checked;
    if (clearDeviceId.checked) {
      editDeviceId.dataset.previousValue = editDeviceId.value;
      editDeviceId.value = '';
    } else {
      editDeviceId.value = editDeviceId.dataset.previousValue || '';
    }
  });
  usersTbody.addEventListener('click', (event) => {
    const button = event.target.closest('[data-edit-user-id]');
    if (!button) return;
    const user = cachedUsers.find((entry) => String(entry.id) === button.dataset.editUserId);
    if (user) openEditUser(user);
  });

  usersTbody.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-delete-user-id]');
    if (!button || button.disabled) return;
    const user = cachedUsers.find((entry) => String(entry.id) === button.dataset.deleteUserId);
    if (!user) return;
    const confirmed = window.confirm(`سيتم حذف المستخدم «${user.username}» نهائياً وإنهاء جلساته الحالية. هل تريد المتابعة؟`);
    if (!confirmed) return;

    button.disabled = true;
    clearStatus();
    try {
      const { res, data } = await apiFetch(`/api/auth/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
      if (res.status === 401 || res.status === 403) {
        clearSession();
        renderView();
        showStatus('انتهت الجلسة أو ليس لديك صلاحية حذف المستخدمين.', 'error');
        return;
      }
      if (!res.ok) throw new Error(data.message || 'فشل حذف المستخدم');
      if (editingUserId && String(editingUserId) === String(user.id)) closeEditUser();
      await loadUsers();
      showStatus(`تم حذف المستخدم (${user.username}) وإنهاء جلساته بنجاح.`, 'success');
    } catch (error) {
      button.disabled = false;
      showStatus(error.message || 'تعذر حذف المستخدم.', 'error');
    }
  });

  usersTbody.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-delete-user-id]');
    if (!button || button.disabled) return;
    const user = cachedUsers.find((entry) => String(entry.id) === button.dataset.deleteUserId);
    if (!user) return;
    const confirmed = window.confirm(`سيتم حذف المستخدم «${user.username}» نهائياً وإنهاء جلساته الحالية. هل تريد المتابعة؟`);
    if (!confirmed) return;

    button.disabled = true;
    clearStatus();
    try {
      const { res, data } = await apiFetch(`/api/auth/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
      if (res.status === 401 || res.status === 403) {
        clearSession();
        renderView();
        showStatus('انتهت الجلسة أو ليس لديك صلاحية حذف المستخدمين.', 'error');
        return;
      }
      if (!res.ok) throw new Error(data.message || 'فشل حذف المستخدم');
      if (editingUserId && String(editingUserId) === String(user.id)) closeEditUser();
      await loadUsers();
      showStatus(`تم حذف المستخدم (${user.username}) وإنهاء جلساته بنجاح.`, 'success');
    } catch (error) {
      button.disabled = false;
      showStatus(error.message || 'تعذر حذف المستخدم.', 'error');
    }
  });

  editUserForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearStatus();
    syncEditBranchRequirement();
    if (!editingUserId || !editUserForm.checkValidity()) {
      editUserForm.querySelector(':invalid')?.focus();
      return;
    }

    const original = cachedUsers.find((user) => String(user.id) === editingUserId);
    if (!original) {
      showStatus('تعذر العثور على المستخدم في القائمة. حدّث القائمة وحاول مجدداً.', 'error');
      return;
    }

    const branchValue = useManualBranch ? editBranchInput.value.trim() : editBranchSelect.value;
    const branchId = branchValue ? Number(branchValue) : null;
    const details = {};
    const username = document.getElementById('edit-username').value.trim();
    const email = document.getElementById('edit-email').value.trim();
    if (username !== original.username) details.username = username;
    if (email !== original.email) details.email = email;
    if (editRoleSelect.value !== original.role) details.role = editRoleSelect.value;
    if ((original.branch_id == null ? null : Number(original.branch_id)) !== branchId) details.branch_id = branchId;

    const deviceId = clearDeviceId.checked ? null : editDeviceId.value.trim();
    const originalDeviceId = original.device_id || null;
    if (deviceId !== originalDeviceId) details.device_id = deviceId || null;

    const arabicName = clearArabicName.checked ? null : editArabicName.value.trim();
    const originalArabicName = original.arabic_name || null;
    const arabicNameChanged = arabicName !== originalArabicName;
    if (Object.keys(details).length === 0 && !arabicNameChanged) {
      showStatus('لم يتم تغيير أي بيانات.', 'success');
      return;
    }

    editUserSubmit.disabled = true;
    let detailsSaved = false;
    try {
      if (Object.keys(details).length > 0) {
        const { res, data } = await apiFetch(`/api/auth/users/${encodeURIComponent(editingUserId)}`, {
          method: 'PATCH',
          body: JSON.stringify(details),
        });
        if (!res.ok) throw new Error(data.message || 'فشل تعديل بيانات الحساب');
        detailsSaved = true;
      }

      if (arabicNameChanged) {
        const { res, data } = await apiFetch(`/api/auth/users/${encodeURIComponent(editingUserId)}/arabic-name`, {
          method: 'PATCH',
          body: JSON.stringify({ arabic_name: arabicName || null }),
        });
        if (!res.ok) {
          if (detailsSaved) {
            await loadUsers();
            showStatus(`تم حفظ بيانات الحساب، لكن تعذر حفظ الاسم العربي: ${data.message || 'خطأ غير معروف'}`, 'error');
            return;
          }
          throw new Error(data.message || 'فشل تعديل الاسم العربي');
        }
      }

      closeEditUser();
      await loadUsers();
      showStatus('تم حفظ تعديلات المستخدم بنجاح.', 'success');
    } catch (error) {
      if (detailsSaved && arabicNameChanged) {
        await loadUsers();
        showStatus(`تم حفظ بيانات الحساب، لكن تعذر حفظ الاسم العربي: ${error.message || 'تعذر الاتصال بالخادم'}`, 'error');
      } else {
        showStatus(error.message || 'تعذر حفظ تعديلات المستخدم.', 'error');
      }
    } finally {
      editUserSubmit.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', () => {
    clearSession();
    clearStatus();
    loginForm.reset();
    renderView();
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearStatus();

    if (!loginForm.checkValidity()) {
      const firstInvalid = loginForm.querySelector(':invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const identifier = document.getElementById('login-identifier').value.trim();
    const password = document.getElementById('login-password').value;

    loginSubmit.disabled = true;
    try {
      const { res, data } = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: identifier, password }),
      });

      if (!res.ok) {
        showStatus(data.message || 'بيانات الدخول غير صحيحة', 'error');
        return;
      }

      if (!data.user || data.user.role !== 'admin') {
        showStatus('هذا الحساب لا يملك صلاحية الأدمن للدخول إلى لوحة الإدارة.', 'error');
        return;
      }

      setSession(data.token, data.user);
      loginForm.reset();
      showStatus('تم تسجيل دخول الأدمن بنجاح.', 'success');
      renderView();
    } catch {
      showStatus('تعذر الاتصال بالخادم، حاول مرة أخرى.', 'error');
    } finally {
      loginSubmit.disabled = false;
    }
  });

  createUserForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearStatus();

    if (!createUserForm.checkValidity()) {
      const firstInvalid = createUserForm.querySelector(':invalid');
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    const username = document.getElementById('new-username').value.trim();
    const email = document.getElementById('new-email').value.trim();
    const password = document.getElementById('new-password').value;
    const role = roleSelect.value;

    let branchId = null;
    if (role === 'employee') {
      const rawBranch = useManualBranch ? branchInput.value : branchSelect.value;
      branchId = Number(rawBranch);
    }

    const rawDeviceId = deviceInput.value.trim();
    const deviceId = rawDeviceId ? rawDeviceId : null;

    createUserSubmit.disabled = true;
    try {
      const { res, data } = await apiFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          username,
          email,
          password,
          role,
          branch_id: branchId,
          device_id: deviceId,
        }),
      });

      if (!res.ok) {
        const firstErr = Array.isArray(data.errors) && data.errors[0]?.message;
        showStatus(firstErr || data.message || 'فشل إنشاء المستخدم', 'error');
        return;
      }

      showStatus(`تم إنشاء المستخدم (${data.user.username}) بصلاحية (${data.user.role}) بنجاح.`, 'success');
      createUserForm.reset();
      syncBranchRequirement();
      await loadUsers();
    } catch {
      showStatus('تعذر الاتصال بالخادم أثناء إنشاء المستخدم.', 'error');
    } finally {
      createUserSubmit.disabled = false;
    }
  });

  // Consistent ARIA + :user-invalid fallback from modern-web-guidance
  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.classList.add('visually-hidden');
  document.body.append(announcer);
  let announceTimer;
  let announcedField;

  const spokenText = (node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => n.replaceWith(`${n.getAttribute('aria-label')}: `));
    return copy.textContent.replace(/\s+/g, ' ').trim();
  };

  const announceError = (el) => {
    const error = document.getElementById(el.dataset.error);
    if (!error) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => { announcer.textContent = label + spokenText(error); }, 500);
  };

  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirtyState = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();

  const syncAria = (el, announce = false) => {
    if (!el.matches?.('input, select, textarea')) return;
    const invalid = supportsUserInvalid
      ? el.matches(':user-invalid')
      : el.classList.contains('user-invalid-fallback');
    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  if (!supportsUserInvalid) {
    const updateFallback = (input) => {
      const isValid = input.validity.valid;
      input.classList.toggle('user-invalid-fallback', !isValid);
      input.classList.toggle('user-valid-fallback', isValid);
    };
    document.addEventListener('blur', (e) => {
      if (!e.target.checkValidity) return;
      const state = dirtyState.get(e.target) || { hasInteracted: false, hasBlurred: false };
      state.hasBlurred = true;
      dirtyState.set(e.target, state);
      if (state.hasInteracted) updateFallback(e.target);
    }, true);
    document.addEventListener('input', (e) => {
      if (!e.target.checkValidity) return;
      const state = dirtyState.get(e.target) || { hasInteracted: false, hasBlurred: false };
      state.hasInteracted = true;
      dirtyState.set(e.target, state);
      if (state.hasBlurred) updateFallback(e.target);
    });
    document.addEventListener('invalid', (e) => {
      if (!e.target.checkValidity) return;
      dirtyState.set(e.target, { hasInteracted: true, hasBlurred: true });
      updateFallback(e.target);
    }, true);
  }

  document.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));
  document.addEventListener('blur', (e) => syncAria(e.target, true), true);
  document.addEventListener('input', (e) => {
    if (e.target.hasAttribute('aria-invalid')) syncAria(e.target);
  });
  document.addEventListener('change', (e) => syncAria(e.target, true), true);
  document.addEventListener('invalid', (e) => {
    announced.add(e.target);
    syncAria(e.target);
  }, true);
  document.addEventListener('reset', (e) => {
    setTimeout(() => [...e.target.elements].forEach((el) => {
      dirtyState.delete(el);
      el.classList.remove('user-invalid-fallback', 'user-valid-fallback');
      syncAria(el);
    }));
  }, true);

  renderView();
})();
