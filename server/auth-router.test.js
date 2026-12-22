const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const test = require('node:test');

let tempDir;
let server;
let baseUrl;

test.before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecomapa-auth-api-'));
  process.env.ECOMAPA_USERS_FILE = path.join(tempDir, 'usuarios.json');
  process.env.GEMINI_API_KEY ||= 'test-only-placeholder';
  process.env.FRONTEND_ORIGIN = 'https://ecomapaia.vercel.app';
  const app = require('../server.js');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    server.close();
    await once(server, 'close');
  }
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

async function postJson(route, payload, cookie) {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:4200',
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(payload),
  });
}

test('API autentica, protege a sessão, valida a origem e troca senha via cookie HttpOnly', async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  const residuos = await fetch(`${baseUrl}/api/residuos`);
  assert.equal(residuos.status, 200);
  assert.ok(Array.isArray((await residuos.json()).categorias));

  const productionPreflight = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://ecomapaia.vercel.app',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(productionPreflight.status, 204);
  assert.equal(productionPreflight.headers.get('access-control-allow-origin'), 'https://ecomapaia.vercel.app');
  assert.equal(productionPreflight.headers.get('access-control-allow-credentials'), 'true');

  const blockedOrigin = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { Origin: 'https://nao-autorizado.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome: 'Teste', email: 'origem@example.com', senha: 'Senha-teste-123' }),
  });
  assert.equal(blockedOrigin.status, 403);

  const registration = await postJson('/api/auth/register', {
    nome: 'Pessoa de Teste', email: 'teste.api@example.com', senha: 'Senha-atual-123',
  });
  assert.equal(registration.status, 201);
  const publicUser = (await registration.json()).usuario;
  assert.equal(publicUser.email, 'teste.api@example.com');
  assert.equal(Object.hasOwn(publicUser, 'passwordHash'), false);

  const login = await postJson('/api/auth/login', {
    email: 'teste.api@example.com', senha: 'Senha-atual-123',
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(';', 1)[0];
  assert.match(cookie, /^ecomapa_session=/);

  const identity = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(identity.status, 200);
  assert.equal((await identity.json()).usuario.id, publicUser.id);

  const updateWithoutSession = await fetch(`${baseUrl}/api/auth/profile`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:4200', 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome: 'Nome Alterado' }),
  });
  assert.equal(updateWithoutSession.status, 401);

  const invalidProfile = await fetch(`${baseUrl}/api/auth/profile`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:4200', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ nome: 'x' }),
  });
  assert.equal(invalidProfile.status, 400);

  const profileUpdate = await fetch(`${baseUrl}/api/auth/profile`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:4200', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ nome: 'Pessoa Atualizada' }),
  });
  assert.equal(profileUpdate.status, 200);
  assert.equal((await profileUpdate.json()).usuario.nome, 'Pessoa Atualizada');
  const updatedIdentity = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal((await updatedIdentity.json()).usuario.nome, 'Pessoa Atualizada');

  const wrongCurrentPassword = await fetch(`${baseUrl}/api/auth/password`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:4200', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ senhaAtual: 'senha-errada-123', novaSenha: 'Senha-nova-456' }),
  });
  assert.equal(wrongCurrentPassword.status, 400);

  const change = await fetch(`${baseUrl}/api/auth/password`, {
    method: 'PATCH',
    headers: { Origin: 'http://localhost:4200', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ senhaAtual: 'Senha-atual-123', novaSenha: 'Senha-nova-456' }),
  });
  assert.equal(change.status, 200);
  const rotatedCookie = (change.headers.get('set-cookie') || '').split(';', 1)[0];
  assert.match(rotatedCookie, /^ecomapa_session=/);

  const invalidatedSession = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(invalidatedSession.status, 401);
  const oldPasswordLogin = await postJson('/api/auth/login', {
    email: 'teste.api@example.com', senha: 'Senha-atual-123',
  });
  assert.equal(oldPasswordLogin.status, 401);
  const newPasswordLogin = await postJson('/api/auth/login', {
    email: 'teste.api@example.com', senha: 'Senha-nova-456',
  });
  assert.equal(newPasswordLogin.status, 200);

  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'http://localhost:4200', Cookie: rotatedCookie },
  });
  assert.equal(logout.status, 204);
  const afterLogout = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: rotatedCookie } });
  assert.equal(afterLogout.status, 401);

  const users = JSON.parse(await fs.readFile(process.env.ECOMAPA_USERS_FILE, 'utf8'));
  assert.equal(JSON.stringify(users).includes('Senha-atual-123'), false);
  assert.equal(JSON.stringify(users).includes('Senha-nova-456'), false);
});
