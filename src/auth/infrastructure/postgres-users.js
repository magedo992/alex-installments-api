const { AuthError } = require('../domain/input');

function createPostgresUsers(pool) {
  function translateUniqueViolation(error) {
    if (error.code === '23505') {
      if (error.constraint === 'users_email_key') {
        throw new AuthError('DUPLICATE_EMAIL', 'البريد الإلكتروني مسجل مسبقاً', 'email');
      }
      if (error.constraint === 'users_username_key') {
        throw new AuthError('DUPLICATE_USERNAME', 'اسم المستخدم مسجل مسبقاً', 'username');
      }
    }
    throw error;
  }

  async function create({ username, email, passwordHash, deviceId, role = 'employee', branchId = null }) {
    try {
      const { rows: [user] } = await pool.query(
        'INSERT INTO public.users (username, email, password, device_id, role, branch_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, username, email, role, branch_id AS "branchId", arabic_name AS "arabicName"',
        [username, email, passwordHash, deviceId, role, branchId]
      );
      return user;
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async function findByUsername(username) {
    const { rows: [user] } = await pool.query(
      'SELECT id, username, email, role, arabic_name AS "arabicName", token, device_id AS "deviceId", branch_id AS "branchId", password AS "passwordHash" FROM public.users WHERE username = $1',
      [username]
    );
    return user;
  }

  async function findByEmail(email) {
    const { rows: [user] } = await pool.query(
      'SELECT id, username, email, role, arabic_name AS "arabicName", token, device_id AS "deviceId", branch_id AS "branchId", password AS "passwordHash" FROM public.users WHERE email = $1',
      [email]
    );
    return user;
  }

  async function findByUsernameOrEmail(loginId) {
    const { rows: [user] } = await pool.query(
      'SELECT id, username, email, role, arabic_name AS "arabicName", token, device_id AS "deviceId", branch_id AS "branchId", password AS "passwordHash" FROM public.users WHERE username = $1 OR LOWER(email) = LOWER($1) LIMIT 1',
      [loginId]
    );
    return user;
  }

  async function listUsers() {
    const { rows } = await pool.query(
      'SELECT id, username, email, role, arabic_name, branch_id, device_id FROM public.users ORDER BY username ASC'
    );
    return rows;
  }

  async function findById(id) {
    const { rows: [user] } = await pool.query(
      'SELECT id, username, email, role, arabic_name AS "arabicName", branch_id AS "branchId" FROM public.users WHERE id = $1',
      [id]
    );
    return user;
  }

  async function updateUser(id, changes) {
    const columns = {
      username: 'username',
      email: 'email',
      role: 'role',
      branchId: 'branch_id',
      deviceId: 'device_id',
    };
    const entries = Object.entries(columns).filter(([key]) => Object.hasOwn(changes, key));
    if (entries.length === 0) return findById(id);

    const values = entries.map(([key]) => changes[key]);
    const setters = entries.map(([, column], index) => `${column} = $${index + 1}`);
    if (Object.hasOwn(changes, 'deviceId') && changes.deviceId === null) {
      setters.push('token = NULL');
    }
    values.push(id);
    try {
      const { rows: [user] } = await pool.query(
        `UPDATE public.users SET ${setters.join(', ')} WHERE id = $${values.length} RETURNING id, username, email, role, arabic_name AS "arabicName", branch_id AS "branchId"`,
        values
      );
      return user;
    } catch (error) {
      translateUniqueViolation(error);
    }
  }

  async function updateArabicName(id, arabicName) {
    const { rows: [user] } = await pool.query(
      'UPDATE public.users SET arabic_name = $1 WHERE id = $2 RETURNING id, username, email, role, arabic_name AS "arabicName", branch_id AS "branchId"',
      [arabicName, id]
    );
    return user;
  }

  async function deleteUser(id) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('alex-project-admin-user-deletion'))");
      const { rows: [target] } = await client.query(
        'SELECT role FROM public.users WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!target) {
        await client.query('COMMIT');
        return undefined;
      }
      if (target.role === 'admin') {
        const { rows: [result] } = await client.query(
          `SELECT COUNT(*)::integer AS count FROM public.users WHERE role = 'admin'`
        );
        if (result.count <= 1) {
          throw new AuthError('LAST_ADMIN', 'لا يمكن حذف آخر حساب أدمن في النظام');
        }
      }
      const { rows: [deleted] } = await client.query(
        'DELETE FROM public.users WHERE id = $1 RETURNING id',
        [id]
      );
      await client.query('COMMIT');
      return deleted;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function listBranches() {
    const { rows } = await pool.query(
      'SELECT id, name FROM public.branches ORDER BY id ASC'
    );
    return rows;
  }

  async function replaceToken(id, previousToken, token, deviceId, { isAdmin = false } = {}) {
    if (isAdmin) {
      const { rowCount } = await pool.query(
        'UPDATE public.users SET token = $1 WHERE id = $2 AND token IS NOT DISTINCT FROM $3',
        [token, id, previousToken]
      );
      return rowCount === 1;
    }
    const { rowCount } = await pool.query(
      'UPDATE public.users SET token = $1, device_id = COALESCE(device_id, $4) WHERE id = $2 AND token IS NOT DISTINCT FROM $3 AND (device_id IS NULL OR device_id = $4)',
      [token, id, previousToken, deviceId]
    );
    return rowCount === 1;
  }

  async function findSession(id) {
    const { rows: [session] } = await pool.query(
      'SELECT username, email, role, token, arabic_name AS "arabicName", device_id AS "deviceId", branch_id AS "branchId" FROM public.users WHERE id = $1', [id]
    );
    return session;
  }

  async function branchExists(branchId) {
    if (!branchId) return false;
    const { rows } = await pool.query('SELECT 1 FROM public.branches WHERE id = $1', [branchId]);
    return rows.length > 0;
  }

  return { create, findByUsername, findByEmail, findByUsernameOrEmail, listUsers, findById, updateUser, updateArabicName, deleteUser, listBranches, replaceToken, findSession, branchExists };
}

module.exports = { createPostgresUsers };
