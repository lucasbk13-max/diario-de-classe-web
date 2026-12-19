/* Versão web do Diário de Classe (iPhone, iPad e qualquer navegador).
   Imita os plugins do Capacitor que a camada Android usa (Filesystem, Share, App, DriveAuth),
   guardando os arquivos no próprio navegador (IndexedDB). Assim a mesma plataforma-android.js
   funciona aqui sem mudanças: arquivo do diário, cópias diárias, exportar e restaurar cópias. */
(() => {
'use strict';
const BANCO = 'diario-de-classe', LOJA = 'arquivos';

/* ---------- arquivos guardados no navegador ---------- */
let bancoAberto = null;
function banco() {
  if (!bancoAberto) bancoAberto = new Promise((res, rej) => {
    const r = indexedDB.open(BANCO, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(LOJA);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error || new Error('Não foi possível abrir o armazenamento do navegador.'));
  });
  return bancoAberto;
}
async function op(modo, fn) {
  const db = await banco();
  return new Promise((res, rej) => {
    const tx = db.transaction(LOJA, modo), loja = tx.objectStore(LOJA);
    let resultado;
    const r = fn(loja);
    if (r) r.onsuccess = () => { resultado = r.result; };
    tx.oncomplete = () => res(resultado);
    tx.onerror = tx.onabort = () => rej(tx.error || new Error('Erro ao gravar no navegador.'));
  });
}
// Arquivos temporários (para compartilhar) ficam só na memória: assim o "compartilhar"
// acontece logo depois do toque, como o Safari exige.
const temporarios = {};
const chave = (directory, path) => directory + ':' + path;
const naoExiste = path => { const e = new Error('Arquivo não existe: ' + path); e.code = 'OS-PLUG-FILE-0008'; return e; };

const Filesystem = {
  async readFile({ path, directory }) {
    if (directory === 'CACHE') { if (!(path in temporarios)) throw naoExiste(path); return { data: temporarios[path] }; }
    const v = await op('readonly', l => l.get(chave(directory, path)));
    if (v == null) throw naoExiste(path);
    return { data: v };
  },
  async writeFile({ path, data, directory }) {
    if (directory === 'CACHE') { temporarios[path] = data; return { uri: 'web-cache://' + path }; }
    await op('readwrite', l => l.put(data, chave(directory, path)));
    return { uri: 'web://' + path };
  },
  async rename({ from, to, directory, toDirectory }) {
    const de = chave(directory, from), para = chave(toDirectory || directory, to);
    await op('readwrite', l => {
      const r = l.get(de);
      r.onsuccess = () => { if (r.result == null) return; l.put(r.result, para); l.delete(de); };
      return null;
    });
  },
  async readdir({ path, directory }) {
    const prefixo = chave(directory, path + '/');
    const chaves = await op('readonly', l => l.getAllKeys());
    return { files: (chaves || []).filter(k => typeof k === 'string' && k.startsWith(prefixo)).map(k => k.slice(prefixo.length)).filter(n => !n.includes('/')).map(name => ({ name })) };
  },
  async deleteFile({ path, directory }) {
    if (directory === 'CACHE') { delete temporarios[path]; return; }
    await op('readwrite', l => l.delete(chave(directory, path)));
  }
};

/* ---------- compartilhar / baixar arquivos ---------- */
const TIPOS = { pdf: 'application/pdf', json: 'application/json', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
function deBase64(b64) {
  const s = atob(b64), bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}
function baixarArquivo(arquivo) {
  const url = URL.createObjectURL(arquivo);
  const a = document.createElement('a'); a.href = url; a.download = arquivo.name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const Share = {
  async share({ title, files }) {
    const path = String(files[0]).replace('web-cache://', '');
    const nome = path.split('/').pop(), ext = nome.split('.').pop().toLowerCase();
    const arquivo = new File([deBase64(temporarios[path])], nome, { type: TIPOS[ext] || 'application/octet-stream' });
    delete temporarios[path];
    // iPhone/iPad: abre a folha de compartilhar (Salvar em Arquivos, WhatsApp, e-mail...).
    if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
      try { await navigator.share({ files: [arquivo], title: title || nome }); return; }
      catch (e) {
        if (e && e.name === 'AbortError') throw new Error('cancelado');
        // NotAllowedError: o navegador não deixou compartilhar agora; baixa o arquivo.
      }
    }
    baixarArquivo(arquivo);
  }
};

/* ---------- ciclo de vida ---------- */
const ouvintes = { pause: [] };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') ouvintes.pause.forEach(f => { try { f(); } catch (_) { /* ignora */ } }); });
const App = { addListener(ev, fn) { if (ouvintes[ev]) ouvintes[ev].push(fn); return { remove() {} }; }, exitApp() {} };

/* ---------- login no Google (Drive) ----------
   Usa o login do Google por redirecionamento (a página vai ao Google e volta), que funciona
   no Safari e no app da Tela de Início do iPhone sem depender de janelas pop-up.
   O ID abaixo é um "ID do cliente OAuth" do tipo Aplicativo da Web, do mesmo projeto do
   Google Cloud do app Android: assim o Drive deixa a versão web ler o mesmo arquivo do diário. */
const GOOGLE_CLIENT_ID = '1038206193382-25ndkjmbakihts7cgnt2273aucgtjdo2.apps.googleusercontent.com';
const ESCOPO = 'https://www.googleapis.com/auth/drive.file openid email';
const K_TOKEN = 'google-token-web', K_RETORNO = 'google-retorno-web', K_TENTOU = 'google-silencioso-tentado';
const enderecoApp = () => location.origin + location.pathname.replace(/index\.html$/, '');
const guardado = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } };
const guardar = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* sem localStorage */ } };
const tokenValido = () => { const t = guardado(K_TOKEN); return t && t.expira > Date.now() + 60000 ? t : null; };

// Volta do Google: o token vem no endereço (#access_token=...).
(() => {
  if (!/(^#|&)(access_token|error)=/.test(location.hash)) return;
  const p = new URLSearchParams(location.hash.slice(1)), ret = guardado(K_RETORNO) || {};
  history.replaceState(null, '', location.pathname + location.search);
  if (p.get('state') !== ret.state) return;
  guardar(K_RETORNO, null);
  if (p.get('access_token')) {
    guardar(K_TOKEN, { token: p.get('access_token'), expira: Date.now() + (Number(p.get('expires_in')) || 3600) * 1000, email: ret.email || '' });
    try { sessionStorage.removeItem(K_TENTOU); } catch (_) { /* ignora */ }
    // Se a ida ao Google foi para conectar a conta, termina a conexão pela própria tela.
    if (ret.motivo === 'conectar') window.__concluirConexaoGoogle = true;
    if (ret.motivo === 'sincronizar') window.__sincronizarAoVoltar = true;
  } else if (ret.motivo === 'conectar' && p.get('error') !== 'access_denied') {
    window.__erroLoginGoogle = 'Não foi possível entrar no Google (' + p.get('error') + ').';
  }
})();

function irAoGoogle(motivo, silencioso, email) {
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  guardar(K_RETORNO, { state, motivo, email: email || '' });
  const q = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: enderecoApp(), response_type: 'token', scope: ESCOPO, state, include_granted_scopes: 'true' });
  if (silencioso) q.set('prompt', 'none');
  else if (!email) q.set('prompt', 'select_account consent');
  if (email) q.set('login_hint', email);
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
}
async function contaSalva() { try { return JSON.parse(await Filesystem.readFile({ path: 'google-conta.json', directory: 'DATA' }).then(r => r.data)); } catch (_) { return null; } }
// Toque recente num botão de sincronizar: pode ir ao Google renovar o login.
let ultimoToqueSync = 0;
document.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-act="g-agora"]')) ultimoToqueSync = Date.now(); }, true);

const DriveAuth = {
  disponivel: !!GOOGLE_CLIENT_ID,
  async autorizar({ interativo }) {
    const t = tokenValido();
    if (t) return { accessToken: t.token, email: t.email };
    const conta = await contaSalva();
    if (interativo || Date.now() - ultimoToqueSync < 4000) {
      if (!navigator.onLine) throw new Error('Sem internet. Seus dados estão salvos neste aparelho e serão enviados na próxima sincronização.');
      irAoGoogle(interativo ? 'conectar' : 'sincronizar', false, conta && conta.email);
      return new Promise(() => {}); // a página vai ao Google e volta
    }
    const e = new Error('O login no Google venceu. Toque em Sincronizar para entrar de novo.'); e.renovar = true; throw e;
  },
  async descartarToken() { guardar(K_TOKEN, null); }
};

// Ao abrir o app conectado e com o login vencido, renova sozinho (uma vez por sessão, sem perguntar nada).
if (GOOGLE_CLIENT_ID && !window.__concluirConexaoGoogle && !tokenValido()) {
  let tentou = false; try { tentou = sessionStorage.getItem(K_TENTOU) === '1'; } catch (_) { /* ignora */ }
  if (!tentou && navigator.onLine) contaSalva().then(c => {
    if (!c) return;
    try { sessionStorage.setItem(K_TENTOU, '1'); } catch (_) { /* ignora */ }
    irAoGoogle('renovar', true, c.email);
  });
}
// Depois de voltar do Google: termina a conexão ou a sincronização pedida.
function quandoPronto(sel, fn, limite = 40) {
  const el = document.querySelector(sel);
  if (el) fn(el); else if (limite > 0) setTimeout(() => quandoPronto(sel, fn, limite - 1), 250);
}
window.addEventListener('load', () => {
  if (window.__concluirConexaoGoogle) {
    // Abre "Segurança dos dados" e toca em "Conectar": o login já está feito, então segue direto.
    quandoPronto('#sync', b => { b.click(); quandoPronto('#gConectar', c => c.click()); });
  } else if (window.__sincronizarAoVoltar) {
    quandoPronto('#btnSync:not([hidden])', b => b.click());
  } else if (window.__erroLoginGoogle) {
    setTimeout(() => alert(window.__erroLoginGoogle), 500);
  }
});

const plugins = { Filesystem, Share, App, DriveAuth };
window.Capacitor = { registerPlugin: nome => plugins[nome] || {} };
document.documentElement.classList.add('web');
window.DIARIO_TEXTO_SEM_NUVEM = `<p>Na versão web, o diário fica guardado neste aparelho, dentro do navegador. A sincronização com o Google Drive ainda não está ligada aqui.</p>
  <p class="hint">Para não perder nada: adicione o Diário à Tela de Início (no Safari, botão Compartilhar → <b>Adicionar à Tela de Início</b>) e, de vez em quando, use <b>Exportar cópia</b> e guarde o arquivo no app Arquivos ou no Drive. Com <b>Restaurar cópia</b> você também traz para cá uma cópia exportada do celular Android ou do computador.</p>`;

// Pede ao navegador para não apagar os dados quando faltar espaço.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Funciona sem internet depois da primeira visita.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// No iPhone/iPad, sugere adicionar à Tela de Início (aí ele abre como app e os dados ficam mais protegidos).
const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
if (ios && !instalado) {
  let fechado = false; try { fechado = localStorage.getItem('dica-tela-inicio') === '1'; } catch (_) { /* sem localStorage */ }
  if (!fechado) document.addEventListener('DOMContentLoaded', () => {
    const d = document.createElement('div'); d.className = 'dica-instalar';
    d.innerHTML = '<span>Para usar como app: toque em <b>Compartilhar</b> <span aria-hidden="true">⎙</span> e depois em <b>Adicionar à Tela de Início</b>.</span><button type="button" aria-label="Fechar dica">✕</button>';
    d.querySelector('button').onclick = () => { d.remove(); try { localStorage.setItem('dica-tela-inicio', '1'); } catch (_) { /* ignora */ } };
    document.body.appendChild(d);
  });
}
})();
