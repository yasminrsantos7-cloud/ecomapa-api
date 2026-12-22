const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

function publicUser(user) {
  return { id: user.id, nome: user.nome, email: user.email, criadoEm: user.criadoEm };
}

function validateCredentials({ nome, email, senha }, requireName = false) {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const normalizedName = typeof nome === 'string' ? nome.trim() : '';
  if (requireName && (normalizedName.length < 2 || normalizedName.length > 100)) {
    throw Object.assign(new Error('Informe um nome entre 2 e 100 caracteres.'), { status: 400 });
  }
  if (normalizedEmail.length > 254 || !EMAIL_REGEX.test(normalizedEmail)) {
    throw Object.assign(new Error('Informe um e-mail válido.'), { status: 400 });
  }
  if (typeof senha !== 'string' || senha.length < PASSWORD_MIN_LENGTH || senha.length > PASSWORD_MAX_LENGTH) {
    throw Object.assign(new Error(`A senha deve ter entre ${PASSWORD_MIN_LENGTH} e ${PASSWORD_MAX_LENGTH} caracteres.`), { status: 400 });
  }
  return { nome: normalizedName, email: normalizedEmail, senha };
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  const [saltHex, expectedHex] = String(storedHash || '').split(':');
  if (!/^[a-f\d]{32}$/i.test(saltHex || '') || !/^[a-f\d]{128}$/i.test(expectedHex || '')) {
    // Keep the work factor similar for unknown accounts without exposing whether an email exists.
    const fakeSalt = Buffer.alloc(16);
    await scrypt(typeof password === 'string' ? password : '', fakeSalt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return false;
  }
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, Buffer.from(expectedHex, 'hex'));
}

class AuthService {
  constructor(usersFile, sessionDurationMs = 12 * 60 * 60 * 1000) {
    this.usersFile = usersFile;
    this.sessionDurationMs = sessionDurationMs;
    this.sessions = new Map();
    this.mutationQueue = Promise.resolve();
  }

  async withMutationLock(operation) {
    const previous = this.mutationQueue;
    let release;
    this.mutationQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async readUsers() {
    try {
      const raw = await fs.readFile(this.usersFile, 'utf8');
      const users = JSON.parse(raw);
      if (!Array.isArray(users)) throw new Error('O arquivo local de contas está inválido.');
      return users;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async writeUsers(users) {
    const directory = path.dirname(this.usersFile);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryFile = `${this.usersFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryFile, JSON.stringify(users, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryFile, this.usersFile);
    await fs.chmod(this.usersFile, 0o600);
  }

  async register({ nome, email, senha }) {
    const credentials = validateCredentials({ nome, email, senha }, true);
    return this.withMutationLock(async () => {
      const users = await this.readUsers();
      if (users.some((user) => user.email === credentials.email)) {
        throw Object.assign(new Error('Já existe uma conta com este e-mail.'), { status: 409 });
      }
      const user = {
        id: crypto.randomUUID(),
        nome: credentials.nome,
        email: credentials.email,
        passwordHash: await hashPassword(credentials.senha),
        criadoEm: new Date().toISOString(),
      };
      users.push(user);
      await this.writeUsers(users);
      return publicUser(user);
    });
  }

  async login({ email, senha }) {
    const credentials = validateCredentials({ email, senha });
    const users = await this.readUsers();
    const user = users.find((candidate) => candidate.email === credentials.email);
    const passwordMatches = await verifyPassword(credentials.senha, user?.passwordHash);
    if (!user || !passwordMatches) {
      throw Object.assign(new Error('E-mail ou senha incorretos.'), { status: 401 });
    }
    return { usuario: publicUser(user), token: this.createSession(user.id) };
  }

  createSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, { userId, expiresAt: Date.now() + this.sessionDurationMs });
    return token;
  }

  async getSessionUser(token) {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    const user = (await this.readUsers()).find((candidate) => candidate.id === session.userId);
    return user ? publicUser(user) : null;
  }

  revokeSession(token) {
    if (token) this.sessions.delete(token);
  }

  revokeUserSessions(userId) {
    for (const [token, session] of this.sessions) {
      if (session.userId === userId) this.sessions.delete(token);
    }
  }

  async updateName(userId, name) {
    const normalizedName = typeof name === 'string' ? name.trim() : '';
    if (normalizedName.length < 2 || normalizedName.length > 100) {
      throw Object.assign(new Error('Informe um nome entre 2 e 100 caracteres.'), { status: 400 });
    }
    return this.withMutationLock(async () => {
      const users = await this.readUsers();
      const index = users.findIndex((candidate) => candidate.id === userId);
      if (index < 0) throw Object.assign(new Error('Conta não encontrada.'), { status: 404 });
      users[index] = { ...users[index], nome: normalizedName };
      await this.writeUsers(users);
      return publicUser(users[index]);
    });
  }

  async changePassword(userId, currentPassword, newPassword) {
    if (typeof newPassword !== 'string' || newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH) {
      throw Object.assign(new Error(`A nova senha deve ter entre ${PASSWORD_MIN_LENGTH} e ${PASSWORD_MAX_LENGTH} caracteres.`), { status: 400 });
    }
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw Object.assign(new Error('Informe sua senha atual.'), { status: 400 });
    }
    if (currentPassword === newPassword) {
      throw Object.assign(new Error('A nova senha deve ser diferente da senha atual.'), { status: 400 });
    }

    return this.withMutationLock(async () => {
      const users = await this.readUsers();
      const index = users.findIndex((candidate) => candidate.id === userId);
      if (index < 0 || !(await verifyPassword(currentPassword, users[index].passwordHash))) {
        throw Object.assign(new Error('A senha atual está incorreta.'), { status: 400 });
      }
      users[index] = { ...users[index], passwordHash: await hashPassword(newPassword) };
      await this.writeUsers(users);
      return publicUser(users[index]);
    });
  }
}

module.exports = { AuthService, PASSWORD_MIN_LENGTH, hashPassword, verifyPassword };
