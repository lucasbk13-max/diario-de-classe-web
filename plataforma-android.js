/* Camada Android do Diário de Classe.
   Oferece à tela (app.js) a mesma interface window.diario que o app de Windows recebe do Electron:
   arquivo local com cópias diárias, sincronização com o Google Drive e salvar/compartilhar arquivos. */
(() => {
'use strict';
const Cap = window.Capacitor;
if (!Cap || typeof Cap.registerPlugin !== 'function') {
  // Sem a ponte do Android a tela não consegue gravar nada: avisa em vez de falhar calada.
  document.addEventListener('DOMContentLoaded', () => {
    const p = document.getElementById('page');
    if (p) p.innerHTML = '<div class="empty"><p class="big">O app não conseguiu iniciar.</p><p class="hint">Feche e abra de novo. Se continuar, reinstale o Diário de Classe.</p></div>';
  });
  return;
}
const Filesystem = Cap.registerPlugin('Filesystem');
const Share = Cap.registerPlugin('Share');
const App = Cap.registerPlugin('App');
const DriveAuth = Cap.registerPlugin('DriveAuth');
document.documentElement.classList.add('android');

const DATA = 'DATA', CACHE = 'CACHE', UTF8 = 'utf8';
const ARQ = 'diario.json', PASTA_BK = 'backups', CONTA = 'google-conta.json';
const MAX_BACKUPS = 30;
const DRIVE = 'https://www.googleapis.com/drive/v3', UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const NOME_PASTA = 'Diário de Classe', NOME_ARQUIVO = 'diario-de-classe-dados.json';
const INTERVALO_SYNC = 30 * 60 * 1000;

/* ---------- dados no aparelho ---------- */
const vazio = () => ({ versao: 1, turmas: [], excluidas: {}, perfil: null });
// O perfil guarda os dados do professor e da escola (foto, brasão e cores).
const perfilValido = p => p && typeof p === 'object' && !Array.isArray(p) ? p : null;
function normalizar(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.turmas)) throw new Error('Arquivo de dados inválido');
  return { versao: 1, turmas: d.turmas, excluidas: d.excluidas && typeof d.excluidas === 'object' ? d.excluidas : {}, perfil: perfilValido(d.perfil) };
}
// Fica o perfil alterado por último.
function maisNovo(a, b) {
  a = perfilValido(a); b = perfilValido(b);
  if (!a || !b) return a || b || null;
  return (b.atualizadoEm || 0) > (a.atualizadoEm || 0) ? b : a;
}
// Mesma regra do app de Windows: fica a versão de cada turma alterada por último.
function mesclar(a, b) {
  const excluidas = { ...a.excluidas };
  Object.entries(b.excluidas || {}).forEach(([id, ts]) => { excluidas[id] = Math.max(excluidas[id] || 0, ts); });
  const porId = new Map();
  [...a.turmas, ...b.turmas].forEach(t => { const x = porId.get(t.id); if (!x || (t.atualizadoEm || 0) > (x.atualizadoEm || 0)) porId.set(t.id, t); });
  const turmas = [...porId.values()].filter(t => !(excluidas[t.id] && excluidas[t.id] >= (t.atualizadoEm || 0))).sort((x, y) => (x.criadoEm || 0) - (y.criadoEm || 0));
  return { versao: 1, turmas, excluidas, perfil: maisNovo(a.perfil, b.perfil) };
}
async function ler(path, dir = DATA) { return (await Filesystem.readFile({ path, directory: dir, encoding: UTF8 })).data; }
async function gravar(path, data, dir = DATA) { return Filesystem.writeFile({ path, data, directory: dir, encoding: UTF8, recursive: true }); }
async function listarBackups() {
  try { return (await Filesystem.readdir({ path: PASTA_BK, directory: DATA })).files.map(f => f.name || f).filter(n => /\.json$/.test(n)).sort().reverse(); }
  catch (_) { return []; }
}
async function carregarLocal() {
  try { return normalizar(JSON.parse(await ler(ARQ))); }
  catch (e) {
    // Sem arquivo ainda, ou arquivo danificado: tenta o backup diário mais recente.
    for (const n of (await listarBackups()).filter(n => n.startsWith('diario-'))) {
      try { return normalizar(JSON.parse(await ler(PASTA_BK + '/' + n))); } catch (_) { /* próximo */ }
    }
    return vazio();
  }
}
let filaGravacao = Promise.resolve();
function salvarLocal(dados) {
  const d = normalizar(dados), txt = JSON.stringify(d);
  // Uma gravação de cada vez, na ordem em que chegaram.
  filaGravacao = filaGravacao.then(async () => {
    await gravar(ARQ + '.tmp', txt);
    await Filesystem.rename({ from: ARQ + '.tmp', to: ARQ, directory: DATA, toDirectory: DATA });
    const hoje = new Date().toISOString().slice(0, 10);
    await gravar(`${PASTA_BK}/diario-${hoje}.json`, txt);
    const diarios = (await listarBackups()).filter(n => n.startsWith('diario-'));
    for (const velho of diarios.slice(MAX_BACKUPS)) { try { await Filesystem.deleteFile({ path: PASTA_BK + '/' + velho, directory: DATA }); } catch (_) { /* ignora */ } }
  }).catch(e => { console.error(e); throw e; });
  return filaGravacao.then(() => d);
}

/* ---------- conta Google e Drive ---------- */
let conta = null; // { email, pastaId, arquivoId }
let token = null, tokenExpira = 0;
async function lerConta() { try { conta = JSON.parse(await ler(CONTA)); } catch (_) { conta = null; } }
async function gravarConta() { if (conta) await gravar(CONTA, JSON.stringify(conta)); else { try { await Filesystem.deleteFile({ path: CONTA, directory: DATA }); } catch (_) { /* já não existe */ } } }
async function accessToken() {
  if (!conta) throw new Error('Google Drive não conectado.');
  if (token && Date.now() < tokenExpira) return token;
  try {
    const r = await DriveAuth.autorizar({ interativo: false });
    token = r.accessToken; tokenExpira = Date.now() + 50 * 60 * 1000;
    return token;
  } catch (e) {
    // Versão web: a própria camada web explica o que fazer (e.renovar).
    if (e && e.renovar) throw e;
    throw new Error('A conexão com o Google expirou. Abra Segurança dos dados, desconecte e conecte de novo.');
  }
}
async function api(url, opts = {}, tentativa = 1) {
  const tk = await accessToken();
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + tk, ...(opts.headers || {}) } });
  if (r.status === 401 && tentativa === 1) {
    // Token vencido: descarta e tenta mais uma vez com um novo.
    await DriveAuth.descartarToken({ token: tk }).catch(() => {});
    token = null;
    return api(url, opts, 2);
  }
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const motivo = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '';
    let msg = 'Erro do Google Drive (' + r.status + (motivo ? ': ' + motivo : '') + ').';
    if (r.status === 401) { token = null; msg = 'O Google pediu login de novo. Tente sincronizar outra vez.'; }
    if (r.status === 403 && /insufficient|scope/i.test(motivo + ' ' + (j.error && j.error.message))) msg = 'Faltou a permissão do Google Drive. Desconecte e conecte de novo, marcando a permissão do Drive.';
    const err = new Error(msg); err.status = r.status; throw err;
  }
  return r;
}
async function acharPorTipo(tipo) {
  const q = `appProperties has { key='diarioDeClasse' and value='${tipo}' } and trashed=false`;
  const j = await (await api(`${DRIVE}/files?spaces=drive&fields=files(id,modifiedTime)&orderBy=modifiedTime desc&q=${encodeURIComponent(q)}`)).json();
  return j.files && j.files[0] ? j.files[0].id : null;
}
async function pasta() {
  if (conta.pastaId) return conta.pastaId;
  let id = await acharPorTipo('pasta');
  if (!id) {
    const r = await api(`${DRIVE}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: NOME_PASTA, mimeType: 'application/vnd.google-apps.folder', appProperties: { diarioDeClasse: 'pasta' } }) });
    id = (await r.json()).id;
  }
  conta.pastaId = id; await gravarConta(); return id;
}
async function arquivoId() {
  if (conta.arquivoId) return conta.arquivoId;
  const id = await acharPorTipo('dados');
  if (id) { conta.arquivoId = id; await gravarConta(); }
  return id;
}
async function baixar() {
  const id = await arquivoId(); if (!id) return null;
  try { return JSON.parse(await (await api(`${DRIVE}/files/${id}?alt=media`)).text()); }
  catch (e) { if (e.status === 404) { delete conta.arquivoId; await gravarConta(); return null; } throw e; }
}
async function enviar(dados) {
  const json = JSON.stringify(dados), id = await arquivoId();
  if (id) {
    try { await api(`${UPLOAD}/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json }); return; }
    catch (e) { if (e.status !== 404) throw e; delete conta.arquivoId; }
  }
  const pastaId = await pasta();
  const b = 'diario' + Math.random().toString(16).slice(2);
  const meta = { name: NOME_ARQUIVO, parents: [pastaId], mimeType: 'application/json', appProperties: { diarioDeClasse: 'dados' } };
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${b}--`;
  const r = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body });
  conta.arquivoId = (await r.json()).id; await gravarConta();
}

// Resumo do diário guardado no Drive: quantas turmas e alunos e quando foi salvo.
async function infoNuvem() {
  if (!conta) return { existe: false };
  try {
    const remoto = await baixar();
    if (!remoto) return { existe: false };
    const d = normalizar(remoto);
    let modificado = null;
    try { modificado = Date.parse((await (await api(`${DRIVE}/files/${conta.arquivoId}?fields=modifiedTime`)).json()).modifiedTime) || null; } catch (_) { /* sem data */ }
    return { existe: true, modificado, turmas: d.turmas.length, alunos: d.turmas.reduce((s, t) => s + (t.alunos || []).length, 0), nomes: d.turmas.map(t => t.nome) };
  } catch (e) { return { existe: false, erro: e.message }; }
}
// Troca o diário do celular pelo que está no Drive (com cópia de segurança antes).
async function carregarNuvem() {
  try {
    const remoto = await baixar();
    if (!remoto) return { ok: false, erro: 'Não há diário salvo no Google Drive desta conta.' };
    const nuvem = normalizar(remoto), local = await carregarLocal(), agora = Date.now();
    const quando = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    await gravar(`${PASTA_BK}/antes-de-carregar-nuvem-${quando}.json`, JSON.stringify(local, null, 1));
    const excluidas = { ...nuvem.excluidas };
    local.turmas.forEach(t => { if (!nuvem.turmas.some(x => x.id === t.id)) excluidas[t.id] = agora; });
    const final = await salvarLocal({ versao: 1, turmas: nuvem.turmas, excluidas, perfil: maisNovo(local.perfil, nuvem.perfil) });
    sync.pendente = true; sync.versao++;
    await sincronizar();
    return { ok: true, dados: final, status: status() };
  } catch (e) { return { ok: false, erro: e.message || 'Não foi possível carregar os dados da nuvem.' }; }
}

/* ---------- sincronização ---------- */
const sync = { estado: 'parado', erro: '', ultimo: null, rodando: null, pendente: false, versao: 0, proximo: null, timer: null };
const ouvintesSync = [], ouvintesDados = [];
// Na versão web o Drive ainda não existe (DriveAuth.disponivel === false).
const status = () => ({ configurado: DriveAuth.disponivel !== false, conectado: !!conta, email: conta ? conta.email : '', estado: sync.estado, erro: sync.erro, ultimo: sync.ultimo, pendente: sync.pendente, proximo: conta ? sync.proximo : null });
const avisar = () => ouvintesSync.forEach(f => f(status()));
function sincronizar() {
  if (!conta) return Promise.resolve();
  if (sync.rodando) return sync.rodando;
  sync.rodando = (async () => {
    sync.estado = 'sincronizando'; sync.erro = ''; avisar();
    const v = sync.versao;
    try {
      await filaGravacao.catch(() => {});
      const remoto = await baixar(), local = await carregarLocal();
      const unido = remoto ? mesclar(local, normalizar(remoto)) : local;
      if (JSON.stringify(unido) !== JSON.stringify(local)) { await salvarLocal(unido); ouvintesDados.forEach(f => f(unido)); }
      if (!remoto || JSON.stringify(unido) !== JSON.stringify(normalizar(remoto))) await enviar(unido);
      sync.estado = 'ok'; sync.ultimo = Date.now(); sync.pendente = sync.versao !== v;
    } catch (e) {
      sync.estado = 'erro';
      sync.erro = /network|failed to fetch|unable to resolve|timeout|offline/i.test(String(e && e.message)) ? 'Sem internet. Seus dados estão salvos no celular e serão enviados na próxima sincronização.' : (e && e.message) || 'Erro ao sincronizar.';
    } finally { sync.rodando = null; avisar(); }
  })();
  return sync.rodando;
}
function agendarAuto() {
  clearTimeout(sync.timer);
  sync.proximo = Date.now() + INTERVALO_SYNC;
  sync.timer = setTimeout(async () => { await sincronizar(); agendarAuto(); avisar(); }, INTERVALO_SYNC);
}

/* ---------- arquivos: salvar e compartilhar ---------- */
function paraBase64(dados) {
  const bytes = typeof dados === 'string' ? new TextEncoder().encode(dados) : new Uint8Array(dados);
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
async function compartilhar(nome, dados, titulo) {
  const r = await Filesystem.writeFile({ path: 'compartilhar/' + nome, data: paraBase64(dados), directory: CACHE, recursive: true });
  try { await Share.share({ title: titulo || nome, files: [r.uri], dialogTitle: 'Salvar ou enviar ' + nome }); }
  catch (e) { if (!/cancel/i.test(String(e && e.message))) throw e; return { ok: false }; }
  return { ok: true, mensagem: 'Arquivo pronto. Escolha onde salvar ou para quem enviar.' };
}

/* ---------- restaurar uma cópia ---------- */
function escolherArquivoJson() {
  return new Promise(res => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'application/json,.json';
    inp.onchange = async () => { const f = inp.files[0]; res(f ? await f.text() : null); };
    inp.click();
  });
}
async function aplicarRestauracao(txt) {
  const dados = normalizar(JSON.parse(txt)), agora = Date.now(), atuais = await carregarLocal(), excluidas = {};
  atuais.turmas.forEach(t => { if (!dados.turmas.some(x => x.id === t.id)) excluidas[t.id] = agora; });
  dados.turmas.forEach(t => { t.atualizadoEm = agora; });
  const perfil = dados.perfil ? { ...dados.perfil, atualizadoEm: agora } : atuais.perfil;
  const final = await salvarLocal({ versao: 1, turmas: dados.turmas, excluidas: { ...atuais.excluidas, ...excluidas }, perfil });
  sync.pendente = true; sync.versao++; avisar();
  return final;
}
function restaurarCopia() {
  return new Promise(async res => {
    const nomes = await listarBackups();
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rotulo = n => { const m = n.match(/(\d{4})-(\d{2})-(\d{2})(?:-(\d{2})-(\d{2}))?/); if (!m) return n; const d = `${m[3]}/${m[2]}/${m[1]}`; return n.startsWith('antes-de-apagar') ? `Antes de apagar tudo · ${d} ${m[4]}:${m[5]}` : n.startsWith('antes-de-carregar') ? `Antes de carregar da nuvem · ${d} ${m[4]}:${m[5]}` : `Cópia do dia ${d}`; };
    const fundo = document.createElement('div'); fundo.className = 'modal-bg'; fundo.style.zIndex = 70;
    fundo.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><h3>Escolha a cópia</h3>
      <div class="stack" style="gap:8px;max-height:50vh;overflow:auto">${nomes.length ? nomes.map(n => `<button class="btn" data-bk="${esc(n)}" style="justify-content:flex-start">${esc(rotulo(n))}</button>`).join('') : '<p class="hint">Ainda não há cópias guardadas neste celular.</p>'}</div>
      <div class="row" style="justify-content:space-between"><button class="btn ghost" data-x="arquivo">Escolher um arquivo…</button><button class="btn ghost" data-x="cancelar">Cancelar</button></div></div>`;
    document.body.appendChild(fundo);
    const fim = r => { fundo.remove(); res(r); };
    const tentar = async txt => { try { fim({ ok: true, dados: await aplicarRestauracao(txt) }); } catch (_) { fim({ ok: false, erro: 'Esse arquivo não é uma cópia válida do Diário de Classe.' }); } };
    fundo.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) { if (e.target === fundo) fim({ ok: false }); return; }
      if (b.dataset.bk) tentar(await ler(PASTA_BK + '/' + b.dataset.bk));
      else if (b.dataset.x === 'arquivo') { const txt = await escolherArquivoJson(); if (txt) tentar(txt); }
      else fim({ ok: false });
    });
  });
}

/* ---------- interface usada pela tela ---------- */
window.diario = {
  carregar: async () => { await lerConta(); return carregarLocal(); },
  salvar: async dados => { await salvarLocal(dados); sync.pendente = true; sync.versao++; avisar(); return true; },
  aoAtualizar: fn => ouvintesDados.push(fn),
  statusSync: async () => status(),
  sincronizar: async () => { await sincronizar(); agendarAuto(); return status(); },
  conectarGoogle: async () => {
    try {
      const u = await DriveAuth.autorizar({ interativo: true });
      token = u.accessToken; tokenExpira = Date.now() + 50 * 60 * 1000;
      conta = { email: u.email || '' };
      if (!conta.email) {
        // Alguns aparelhos não devolvem o e-mail junto: pergunta ao próprio Drive.
        try { const j = await (await fetch(`${DRIVE}/about?fields=user(emailAddress)`, { headers: { Authorization: 'Bearer ' + token } })).json(); conta.email = (j.user && j.user.emailAddress) || ''; } catch (_) { /* fica sem e-mail */ }
      }
      await gravarConta();
      agendarAuto();
      // A tela decide o que fazer com o diário que já estiver na nuvem (carregar ou juntar).
      return { ok: true, status: status(), nuvem: await infoNuvem() };
    } catch (e) {
      return { ok: false, erro: (e && e.message) || 'Não foi possível entrar no Google.', status: status() };
    }
  },
  desconectarGoogle: async () => {
    if (token) await DriveAuth.descartarToken({ token }).catch(() => {});
    conta = null; token = null; await gravarConta();
    clearTimeout(sync.timer); sync.estado = 'parado'; sync.erro = ''; sync.ultimo = null; sync.proximo = null;
    return status();
  },
  aoMudarSync: fn => ouvintesSync.push(fn),
  infoNuvem,
  carregarNuvem,
  salvarArquivo: (nome, dados) => compartilhar(nome, dados),
  abrirPastaBackups: async () => {},
  exportarCopia: async () => compartilhar(`diario-de-classe-copia-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await carregarLocal(), null, 1), 'Cópia do Diário de Classe'),
  restaurarCopia,
  backupSeguranca: async () => {
    const quando = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    await gravar(`${PASTA_BK}/antes-de-apagar-${quando}.json`, JSON.stringify(await carregarLocal(), null, 1));
    return { ok: true };
  }
};

/* ---------- ciclo de vida do app ---------- */
lerConta().then(() => { if (conta) agendarAuto(); avisar(); });
// Ao sair do app, envia o que ainda não foi para o Drive.
App.addListener('pause', () => { if (conta && sync.pendente) sincronizar(); });
// Botão "voltar" do Android: fecha a janela aberta, depois volta ao Início, depois sai.
App.addListener('backButton', () => {
  const modal = document.querySelector('#modalRoot .modal-bg') || document.querySelector('body > .modal-bg');
  if (modal) { if (modal.parentElement.id === 'modalRoot') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); else modal.querySelector('[data-x="cancelar"]').click(); return; }
  const inicio = document.querySelector('.tab[data-tab="inicio"]');
  if (inicio && inicio.getAttribute('aria-selected') !== 'true') { inicio.click(); return; }
  App.exitApp();
});
})();
