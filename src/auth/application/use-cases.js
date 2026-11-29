const { AuthError, registrationInput, loginInput, isDeviceId, validUsername, emailAddress } = require('../domain/input');

function publicUser({ id, username, email, role, branchId, branch_id, arabicName, arabic_name }) {
  return {
    id,
    username,
    email,
    role,
    arabic_name: arabicName ?? arabic_name ?? null,
    branch_id: branchId ?? branch_id ?? null,
  };
}

function createAuthUseCases({ users, passwords, tokens, branches }) {
  async function register(input) {
    const { username, email, password, deviceId, role, branchId } = registrationInput(input);
    if (branchId != null) {
      const checkBranch = branches?.exists || users?.branchExists;
      if (checkBranch) {
        const exists = await checkBranch(branchId);
        if (!exists) {
          throw new AuthError('INVALID_INPUT', 'الفرع المحدد غير موجود', 'branch_id');
        }
      }
    }
    const passwordHash = await passwords.hash(password);
    return publicUser(await users.create({ username, email, passwordHash, deviceId, role, branchId }));
  }

  async function login(input) {
    const { loginId, password, deviceId } = loginInput(input);
    const user = users.findByUsernameOrEmail
      ? await users.findByUsernameOrEmail(loginId)
      : await users.findByUsername(loginId);
    if (!user || !(await passwords.matches(password, user.passwordHash))) {
      throw new AuthError('INVALID_CREDENTIALS', 'بيانات الدخول غير صحيحة');
    }
    const isAdmin = user.role === 'admin';
    if (!isAdmin) {
      if (!isDeviceId(deviceId)) {
        throw new AuthError('INVALID_INPUT', 'معرف الجهاز (x-device-id) مفقود أو غير صالح', 'x-device-id');
      }
      const previousDevice = user.deviceId || (user.token && tokens.readDevice(user.token));
      if (previousDevice && previousDevice !== deviceId) {
        throw new AuthError('DEVICE_MISMATCH', 'هذا الحساب مربوط بجهاز آخر');
      }
    }
    const profile = publicUser(user);
    const effectiveDeviceId = isAdmin ? null : deviceId;
    const token = tokens.issue({ ...profile, deviceId: effectiveDeviceId });
    if (!(await users.replaceToken(user.id, user.token, token, effectiveDeviceId, { isAdmin }))) {
      throw new AuthError('LOGIN_CONFLICT', 'Login changed concurrently. Try again.');
    }
    return { token, user: profile };
  }

  async function authenticate({ token, deviceId }) {
    if (!token) {
      throw new AuthError('UNAUTHENTICATED', 'غير مصرح بالدخول');
    }
    const claims = tokens.verify(token);
    const session = await users.findSession(claims.id);
    if (!session) {
      throw new AuthError('UNAUTHENTICATED', 'المستخدم غير موجود أو تم حذفه');
    }
    if (session.isActive === false || session.is_active === false) {
      throw new AuthError('UNAUTHENTICATED', 'تم تعطيل هذا الحساب');
    }
    if (session.token !== token) {
      throw new AuthError('SESSION_REPLACED', 'التوكين غير صالح أو تم الدخول من جهاز آخر');
    }
    if (session.role !== 'admin') {
      if (!isDeviceId(deviceId)) {
        throw new AuthError('UNAUTHENTICATED', 'غير مصرح بالدخول');
      }
      if (claims.deviceId !== deviceId) {
        throw new AuthError('DEVICE_MISMATCH', 'الجهاز غير مطابق للتوكين');
      }
      if (session.deviceId && session.deviceId !== deviceId) {
        throw new AuthError('DEVICE_MISMATCH', 'هذا الحساب مربوط بجهاز آخر');
      }
    }
    return {
      ...claims,
      username: session.username ?? claims.username,
      email: session.email ?? claims.email,
      role: session.role,
      arabic_name: Object.hasOwn(session, 'arabicName')
        ? session.arabicName
        : (Object.hasOwn(session, 'arabic_name') ? session.arabic_name : (claims.arabic_name ?? null)),
      branch_id: session.branchId ?? session.branch_id ?? null,
      branchId: session.branchId ?? session.branch_id ?? null,
    };
  }

  async function updateUser(id, input) {
    if (!users.findById || !users.updateUser) {
      throw new Error('User updates are unavailable');
    }
    const current = await users.findById(id);
    if (!current) throw new AuthError('USER_NOT_FOUND', 'المستخدم غير موجود');

    const changes = {};
    if (Object.hasOwn(input, 'username')) changes.username = validUsername(input.username);
    if (Object.hasOwn(input, 'email')) changes.email = emailAddress(input.email);
    if (Object.hasOwn(input, 'role')) changes.role = input.role;
    if (Object.hasOwn(input, 'branchId')) changes.branchId = input.branchId;
    if (Object.hasOwn(input, 'deviceId')) {
      if (input.deviceId !== null && !isDeviceId(input.deviceId)) {
        throw new AuthError('INVALID_INPUT', 'بصمة الجهاز غير صالحة', 'device_id');
      }
      changes.deviceId = input.deviceId;
    }

    const role = changes.role ?? current.role;
    const branchId = Object.hasOwn(changes, 'branchId') ? changes.branchId : (current.branchId ?? current.branch_id ?? null);
    if (role === 'employee' && branchId == null) {
      throw new AuthError('INVALID_INPUT', 'حقل الفرع (branch_id) إلزامي لموظف الفرع', 'branch_id');
    }
    if (branchId != null) {
      const checkBranch = branches?.exists || users.branchExists;
      if (checkBranch && !(await checkBranch(branchId))) {
        throw new AuthError('INVALID_INPUT', 'الفرع المحدد غير موجود', 'branch_id');
      }
    }

    const user = await users.updateUser(id, changes);
    if (!user) throw new AuthError('USER_NOT_FOUND', 'المستخدم غير موجود');
    return publicUser(user);
  }

  async function updateArabicName(id, arabicName) {
    if (!users.updateArabicName) throw new Error('Arabic user names are unavailable');
    const user = await users.updateArabicName(id, arabicName);
    if (!user) throw new AuthError('USER_NOT_FOUND', 'المستخدم غير موجود');
    return publicUser(user);
  }

  async function deleteUser(id, actorId) {
    if (!users.findById || !users.deleteUser) {
      throw new Error('User deletion is unavailable');
    }
    const current = await users.findById(id);
    if (!current) throw new AuthError('USER_NOT_FOUND', 'المستخدم غير موجود');
    if (String(id) === String(actorId)) {
      throw new AuthError('SELF_DELETE', 'لا يمكن حذف حساب الأدمن المستخدم حالياً');
    }
    const deleted = await users.deleteUser(id);
    if (!deleted) throw new AuthError('USER_NOT_FOUND', 'المستخدم غير موجود');
    return { id: deleted.id ?? id };
  }

  async function listUsers() {
    if (!users.listUsers) return [];
    return users.listUsers();
  }

  async function listBranches() {
    if (!users.listBranches) return [];
    return users.listBranches();
  }

  return { register, login, authenticate, listUsers, listBranches, updateUser, updateArabicName, deleteUser };
}

module.exports = { createAuthUseCases };
