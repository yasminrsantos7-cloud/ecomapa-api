const express = require('express');
const path = require('node:path');
const { AuthService } = require('./auth-service');

const AUTH_COOKIE = 'ecomapa_session';
const allowedOrigins = new Set([
  'http://localhost:4200',
  'https://ecomapaia.vercel.app',
  ...(process.env.FRONTEND_ORIGIN ? [process.env.FRONTEND_ORIGIN] : []),
]);

function readCookie(request, name) {
  const cookies = request.headers.cookie?.split(';') ?? [];
  const entry = cookies.map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : '';
}

function setSessionCookie(response, token) {
  const attributes = [
    `${AUTH_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/api/auth',
    'SameSite=Strict',
    'Max-Age=43200',
  ];
  if (process.env.NODE_ENV === 'production') attributes.push('Secure');
  response.setHeader('Set-Cookie', attributes.join('; '));
}

function clearSessionCookie(response) {
  const attributes = [`${AUTH_COOKIE}=`, 'HttpOnly', 'Path=/api/auth', 'SameSite=Strict', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production') attributes.push('Secure');
  response.setHeader('Set-Cookie', attributes.join('; '));
}

function createAuthRouter(options = {}) {
  const usersFile = options.usersFile
    || process.env.ECOMAPA_USERS_FILE
    || path.join(__dirname, '..', 'data', 'usuarios.json');
  const accountService = options.accountService || new AuthService(usersFile);
  const router = express.Router();

  router.use(express.json({ limit: '16kb' }));

  function validateOrigin(request, response, next) {
    const origin = request.get('Origin');
    if (origin && !allowedOrigins.has(origin)) {
      return response.status(403).json({ erro: 'Origem da solicitação não permitida.' });
    }
    return next();
  }

  async function requireSession(request, response, next) {
    try {
      const token = readCookie(request, AUTH_COOKIE);
      const user = await accountService.getSessionUser(token);
      if (!user) {
        clearSessionCookie(response);
        return response.status(401).json({ erro: 'Sessão expirada. Entre novamente.' });
      }
      request.usuario = user;
      request.tokenSessao = token;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  router.post('/register', validateOrigin, async (request, response) => {
    try {
      const usuario = await accountService.register({
        nome: request.body?.nome,
        email: request.body?.email,
        senha: request.body?.senha,
      });
      return response.status(201).json({ usuario });
    } catch (error) {
      return response.status(error.status || 500).json({
        erro: error.status ? error.message : 'Não foi possível criar a conta.',
      });
    }
  });

  router.post('/login', validateOrigin, async (request, response) => {
    try {
      const result = await accountService.login({
        email: request.body?.email,
        senha: request.body?.senha,
      });
      setSessionCookie(response, result.token);
      return response.json({ usuario: result.usuario });
    } catch (error) {
      return response.status(error.status || 500).json({
        erro: error.status ? error.message : 'Não foi possível entrar.',
      });
    }
  });

  router.get('/me', requireSession, (request, response) => {
    response.json({ usuario: request.usuario });
  });

  router.patch('/profile', validateOrigin, requireSession, async (request, response) => {
    try {
      const usuario = await accountService.updateName(request.usuario.id, request.body?.nome);
      return response.json({ usuario });
    } catch (error) {
      return response.status(error.status || 500).json({
        erro: error.status ? error.message : 'Não foi possível atualizar o perfil.',
      });
    }
  });

  router.patch('/password', validateOrigin, requireSession, async (request, response) => {
    try {
      await accountService.changePassword(
        request.usuario.id,
        request.body?.senhaAtual,
        request.body?.novaSenha,
      );
      accountService.revokeUserSessions(request.usuario.id);
      const token = accountService.createSession(request.usuario.id);
      setSessionCookie(response, token);
      return response.json({ mensagem: 'Senha alterada com sucesso.' });
    } catch (error) {
      return response.status(error.status || 500).json({
        erro: error.status ? error.message : 'Não foi possível alterar a senha.',
      });
    }
  });

  router.post('/logout', validateOrigin, (request, response) => {
    accountService.revokeSession(readCookie(request, AUTH_COOKIE));
    clearSessionCookie(response);
    return response.status(204).end();
  });

  router.use((error, _request, response, _next) => {
    if (error instanceof SyntaxError && Object.prototype.hasOwnProperty.call(error, 'body')) {
      return response.status(400).json({ erro: 'O corpo JSON da solicitação é inválido.' });
    }
    console.error('Falha nas rotas de autenticação:', error);
    return response.status(500).json({ erro: 'Falha na API de autenticação.' });
  });

  return router;
}

module.exports = { createAuthRouter };
