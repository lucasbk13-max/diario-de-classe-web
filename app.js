(() => {
'use strict';
/* ---------- utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmt = n => (n == null || isNaN(n)) ? '–' : (Math.round(n * 10) / 10).toFixed(1).replace('.', ',');
const parseNum = s => { s = String(s ?? '').trim().replace(',', '.'); if (s === '') return null; const n = Number(s); return isFinite(n) ? n : NaN; };
const byName = (a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' });
const fmtDate = d => d ? d.split('-').reverse().join('/') : '';
const BIMS = [1, 2, 3, 4];
const TIPOS = ['Prova', 'Trabalho', 'Atividade', 'Lista de exercícios', 'Seminário', 'Participação', 'Recuperação'];
const CORES = ['--tab2', '--tab4', '--tab3', '--tab5', '--tab1', '--tab6'];
const API = window.diario;
let toastTimer;
function toast(msg) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ---------- estado ---------- */
const S = { turmas: [], excluidas: {}, perfil: null, sel: null, tab: 'inicio', bim: 1, alunoBol: null, ready: false, importPreview: null, sync: null, cham: { modo: 'fazer' } };
const turma = () => S.turmas.find(t => t.id === S.sel) || null;
const alunosOrd = t => [...t.alunos].sort(byName);
// Situação da matrícula: alunos que saíram continuam na lista (riscados), com o mesmo número de chamada.
const STATUS = { '': 'Matriculado(a)', desistente: 'Deixou de frequentar', transferido: 'Transferido(a)', remanejado: 'Remanejado(a)' };
const inativo = al => !!(al && al.status && STATUS[al.status]);

/* ---------- cálculo de notas ---------- */
const maxNota = (t, at) => t.metodo === 'media' ? 10 : Number(at.valor) || 0;
function notaBim(t, alunoId, b) {
  const ats = t.atividades.filter(a => a.bimestre === b);
  if (!ats.length) return null;
  const vals = ats.map(a => t.notas?.[a.id]?.[alunoId]).filter(v => v != null);
  if (!vals.length) return null;
  if (t.metodo === 'media') return vals.reduce((s, v) => s + v, 0) / vals.length;
  return Math.min(10, vals.reduce((s, v) => s + v, 0));
}
// Notas e médias são arredondadas para uma casa decimal antes de comparar (5,95 conta como 6,0).
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
// Regras da escola, com os valores padrão para turmas criadas antes delas.
function normalizarTurma(t) {
  if (t.mediaAprov == null) t.mediaAprov = 6;
  if (t.mediaExame == null) t.mediaExame = 2.5;
  if (t.mediaFinal == null) t.mediaFinal = 5;
  // Chamada: horario = { dia da semana (0 = domingo): nº de aulas }; chamadas = { 'AAAA-MM-DD': { aulas, faltas: { alunoId: [nº das aulas] }, semAula } }.
  if (!t.horario) t.horario = {};
  if (!t.chamadas) t.chamadas = {};
}
function boletimAluno(t, alunoId) {
  const al = t.alunos.find(a => a.id === alunoId) || {};
  const bims = BIMS.map(b => r1(notaBim(t, alunoId, b)));
  const lancadas = bims.filter(v => v != null);
  // Um bimestre fecha quando todas as atividades dele têm nota; o ano fecha com os 4 fechados.
  const fechado = BIMS.map(b => { const ats = t.atividades.filter(a => a.bimestre === b); return ats.length > 0 && ats.every(a => t.notas?.[a.id]?.[alunoId] != null); });
  const completo = fechado.every(Boolean);
  // Aprovado antes do fim do ano: os bimestres fechados já somam os pontos da média anual
  // (6,0 × 4 = 24), então a MA fica ≥ 6,0 mesmo com zero no que falta.
  const pontos = r1(bims.reduce((s, v, i) => s + (fechado[i] && v != null ? v : 0), 0));
  const aprovadoAntes = !completo && pontos >= t.mediaAprov * 4;
  // MA = (n1 + n2 + n3 + n4) / 4; durante o ano, a média dos bimestres já lançados.
  const media = lancadas.length ? r1(lancadas.reduce((s, v) => s + v, 0) / (completo ? 4 : lancadas.length)) : null;
  const emExame = completo && media != null && media >= t.mediaExame && media < t.mediaAprov;
  const exame = emExame && al.exame != null ? al.exame : null;
  // MF = ((MA x 2) + (exame x 1)) / 3
  const mf = exame != null ? r1((media * 2 + exame) / 3) : null;
  const b = { bims, fechado, media, completo, pontos, aprovadoAntes, emExame, exame, mf };
  b.situacao = inativo(al) ? { cls: 'info', txt: STATUS[al.status] } : situacao(t, b);
  return b;
}
function situacao(t, b) {
  if (b.media == null) return { cls: 'info', txt: 'Sem notas' };
  if (!b.completo) {
    if (b.aprovadoAntes) return { cls: 'ok', txt: 'Aprovado(a) por média' };
    if (b.media >= t.mediaAprov) return { cls: 'ok', txt: 'Cursando · na média' };
    if (b.media >= t.mediaExame) return { cls: 'warn', txt: 'Cursando · rumo ao exame' };
    return { cls: 'bad', txt: 'Cursando · em risco' };
  }
  if (b.media >= t.mediaAprov) return { cls: 'ok', txt: 'Promovido(a)' };
  if (!b.emExame) return { cls: 'bad', txt: 'Retido(a)' };
  if (b.mf == null) return { cls: 'warn', txt: 'Exame final' };
  return b.mf >= t.mediaFinal ? { cls: 'ok', txt: 'Promovido(a) após exame' } : { cls: 'bad', txt: 'Retido(a) após exame' };
}
const pontosBim = (t, b) => t.atividades.filter(a => a.bimestre === b).reduce((s, a) => s + (Number(a.valor) || 0), 0);

/* ---------- armazenamento: arquivo no computador + Google Drive ---------- */
// Mesma regra do processo principal: fica a versão de cada turma alterada por último.
function mesclar(a, b) {
  const excluidas = { ...a.excluidas };
  Object.entries(b.excluidas || {}).forEach(([id, ts]) => { excluidas[id] = Math.max(excluidas[id] || 0, ts); });
  const porId = new Map();
  [...a.turmas, ...b.turmas].forEach(t => { const x = porId.get(t.id); if (!x || (t.atualizadoEm || 0) > (x.atualizadoEm || 0)) porId.set(t.id, t); });
  const turmas = [...porId.values()].filter(t => !(excluidas[t.id] && excluidas[t.id] >= (t.atualizadoEm || 0))).sort((x, y) => (x.criadoEm || 0) - (y.criadoEm || 0));
  // O perfil (professor e escola) que fica é o alterado por último.
  const pa = a.perfil || null, pb = b.perfil || null;
  const perfil = !pa || !pb ? pa || pb : (pb.atualizadoEm || 0) > (pa.atualizadoEm || 0) ? pb : pa;
  return { versao: 1, turmas, excluidas, perfil };
}
const Store = {
  timer: null,
  async init() {
    const d = await API.carregar();
    S.turmas = d.turmas; S.excluidas = d.excluidas || {}; S.perfil = d.perfil || null;
    aplicarTema();
    API.aoAtualizar(remoto => {
      const m = mesclar({ turmas: S.turmas, excluidas: S.excluidas, perfil: S.perfil }, remoto);
      const mudouPerfil = JSON.stringify(m.perfil) !== JSON.stringify(S.perfil);
      const mudou = mudouPerfil || JSON.stringify(m.turmas) !== JSON.stringify(S.turmas);
      S.turmas = m.turmas; S.excluidas = m.excluidas; S.perfil = m.perfil;
      if (mudouPerfil && !rascunho) aplicarTema();
      if (mudou) requestRender();
      if (JSON.stringify(m) !== JSON.stringify(remoto)) this.agendar();
    });
    API.aoMudarSync(s => { S.sync = s; mostrarSync(); });
    S.sync = await API.statusSync(); mostrarSync();
    S.ready = true; afterLoad();
  },
  dados() { return { versao: 1, turmas: S.turmas, excluidas: S.excluidas, perfil: S.perfil }; },
  agendar() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.timer = null; this.gravar(); }, 300); },
  async gravar() {
    try { await API.salvar(this.dados()); }
    catch (e) { toast('Não foi possível gravar no computador. Verifique se há espaço em disco.'); }
  },
  save(t) { t.atualizadoEm = Date.now(); this.agendar(); },
  remove(id) { S.turmas = S.turmas.filter(t => t.id !== id); S.excluidas[id] = Date.now(); this.agendar(); }
};
window.addEventListener('beforeunload', () => { if (Store.timer) { clearTimeout(Store.timer); Store.gravar(); } });

/* ---------- desfazer / refazer ---------- */
// Cada alteração guarda antes uma foto do diário inteiro (até 50 passos, só nesta sessão do app).
const Hist = { undo: [], redo: [], max: 50 };
const fotoAtual = rotulo => ({ rotulo, estado: JSON.stringify({ turmas: S.turmas, excluidas: S.excluidas }), sel: S.sel });
function marcar(rotulo) {
  Hist.undo.push(fotoAtual(rotulo));
  if (Hist.undo.length > Hist.max) Hist.undo.shift();
  Hist.redo = [];
  atualizarHist();
}
function aplicarFoto(foto) {
  const alvo = JSON.parse(foto.estado), agora = Date.now();
  const atual = new Map(S.turmas.map(t => [t.id, JSON.stringify(t)]));
  // A versão restaurada passa a ser a mais nova, para a sincronização com o Drive respeitá-la.
  alvo.turmas.forEach(t => { if (atual.get(t.id) !== JSON.stringify(t)) t.atualizadoEm = agora; delete alvo.excluidas[t.id]; });
  const ids = new Set(alvo.turmas.map(t => t.id));
  S.turmas.forEach(t => { if (!ids.has(t.id)) alvo.excluidas[t.id] = agora; });
  S.turmas = alvo.turmas; S.excluidas = alvo.excluidas;
  if (foto.sel && S.turmas.some(t => t.id === foto.sel)) S.sel = foto.sel;
  if (!turma()) S.sel = S.turmas[0]?.id || null;
  Store.agendar(); render(); atualizarHist();
}
function desfazer() {
  const foto = Hist.undo.pop();
  if (!foto) { toast('Não há nada para desfazer.'); return; }
  Hist.redo.push(fotoAtual(foto.rotulo));
  aplicarFoto(foto);
  toast('Desfeito: ' + foto.rotulo);
}
function refazer() {
  const foto = Hist.redo.pop();
  if (!foto) { toast('Não há nada para refazer.'); return; }
  Hist.undo.push(fotoAtual(foto.rotulo));
  aplicarFoto(foto);
  toast('Refeito: ' + foto.rotulo);
}
function atualizarHist() {
  const u = $('#btnDesfazer'), r = $('#btnRefazer');
  const ultU = Hist.undo[Hist.undo.length - 1], ultR = Hist.redo[Hist.redo.length - 1];
  u.disabled = !ultU; r.disabled = !ultR;
  u.title = ultU ? `Desfazer: ${ultU.rotulo} (Ctrl+Z)` : 'Nada para desfazer';
  r.title = ultR ? `Refazer: ${ultR.rotulo} (Ctrl+Y)` : 'Nada para refazer';
}

const hora = ts => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function setSync(txt, ok) { const el = $('#sync'); el.classList.toggle('ok', !!ok); el.lastElementChild.textContent = txt; }
function mostrarSync() {
  const s = S.sync; if (!s) return;
  if (!s.conectado) setSync(document.documentElement.classList.contains('android') ? 'Salvo só no celular' : 'Salvo só no computador', false);
  else if (s.estado === 'sincronizando') setSync('Sincronizando…', false);
  else if (s.estado === 'erro') setSync('Drive não sincronizado', false);
  else if (s.pendente) setSync('Alterações ainda não enviadas ao Drive', false);
  else setSync('Salvo no Google Drive' + (s.ultimo ? ' às ' + hora(s.ultimo) : ''), true);
  const b = $('#btnSync');
  b.hidden = !s.conectado;
  b.disabled = s.estado === 'sincronizando';
  b.title = s.proximo ? 'Próxima sincronização automática às ' + hora(s.proximo) : '';
  const p = $('#painelDados'); if (p) p.innerHTML = htmlPainel();
  if (S.ready && S.tab === 'inicio') requestRender();
  const aviso = $('#avisoDrive'); if (aviso && s.conectado) aviso.remove();
}
function htmlPainel() {
  const s = S.sync || {};
  let drive;
  if (!s.configurado) drive = window.DIARIO_TEXTO_SEM_NUVEM || `<p>A conexão com o Google ainda não foi configurada neste instalador. Quem gerou o instalador deve seguir o guia <b>LEIA-ME</b> para ativá-la.</p>`;
  else if (!s.conectado) drive = `<p>Conecte sua conta Google para guardar uma cópia do diário no seu Google Drive. Se o computador quebrar ou for trocado, é só instalar o app em outro computador e conectar a mesma conta.</p>
    <div class="row"><button class="btn primary" data-act="g-conectar" id="gConectar">Conectar ao Google Drive</button></div>`;
  else drive = `<p>Conectado como <b>${esc(s.email) || 'sua conta Google'}</b>. O diário é salvo na pasta <b>Diário de Classe</b> do seu Drive.</p>
    <p class="hint">${s.estado === 'sincronizando' ? 'Sincronizando agora…' : s.estado === 'erro' ? esc(s.erro) : s.ultimo ? 'Última sincronização às ' + hora(s.ultimo) + '.' : 'Ainda não sincronizado nesta sessão.'}
      ${s.pendente ? ' Há alterações ainda não enviadas.' : ''}</p>
    ${htmlNuvem()}
    <p class="hint">O Drive é atualizado quando você clica em <b>Sincronizar</b>, automaticamente a cada 30 minutos${s.proximo ? ' (próxima às ' + hora(s.proximo) + ')' : ''} e ao fechar o app.</p>
    <div class="row"><button class="btn primary" data-act="g-agora" ${s.estado === 'sincronizando' ? 'disabled' : ''}>Sincronizar agora</button><button class="btn ghost" data-act="g-desconectar">Desconectar</button></div>`;
  return `<h3>Segurança dos dados</h3>
    <div class="sheet stack" style="gap:8px"><h3 style="margin:0">Google Drive</h3>${drive}</div>
    <div class="sheet stack" style="gap:8px"><h3 style="margin:0">${document.documentElement.classList.contains('android') ? 'Neste celular' : 'Neste computador'}</h3>
      <p>Cada alteração é gravada na hora. Uma cópia por dia fica guardada na pasta de backups (últimos 30 dias).</p>
      <div class="row"><button class="btn" data-act="bk-exportar">Exportar cópia</button><button class="btn" data-act="bk-restaurar">Restaurar cópia</button><button class="btn ghost" data-act="bk-pasta">Abrir pasta de backups</button></div>
    </div>
    <div class="sheet stack" style="gap:8px;border-color:var(--bad)"><h3 style="margin:0;color:var(--bad)">Zerar o diário</h3>
      <p>Apaga todas as turmas, alunos, atividades e notas${s.conectado ? ', aqui e no Google Drive' : ''}. Antes, uma cópia de segurança é salva automaticamente.</p>
      <div class="row"><button class="btn danger" data-act="reset">Apagar tudo…</button></div>
    </div>
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" data-act="fechar">Fechar</button></div>`;
}
function confirmarReset() {
  const nA = S.turmas.reduce((s, t) => s + t.alunos.length, 0);
  const nN = S.turmas.reduce((s, t) => s + Object.values(t.notas || {}).reduce((x, m) => x + Object.keys(m).length, 0), 0);
  const drive = S.sync && S.sync.conectado;
  openModal(`<h3>Apagar tudo?</h3>
    <p>Isto apaga <b>${S.turmas.length} turma(s)</b>, <b>${nA} aluno(s)</b> e <b>${nN} nota(s)</b>${drive ? ' deste computador e do seu Google Drive' : ''}. O diário fica vazio, como novo.</p>
    <ul class="hint" style="margin:0;padding-left:18px">
      <li>Antes de apagar, uma cópia de segurança é salva na pasta de backups. Dá para trazer tudo de volta em <b>Restaurar cópia</b>.</li>
      <li>Logo depois, o botão <b>Desfazer</b> (Ctrl+Z) também traz tudo de volta.</li>
    </ul>
    <label class="field"><span>Para confirmar, digite APAGAR</span><input class="input" id="resetTxt" autocomplete="off"></label>
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" data-act="fechar">Cancelar</button><button class="btn danger" id="resetOk" data-act="reset-ok" disabled>Apagar tudo</button></div>`);
  $('#resetTxt').focus();
}
async function apagarTudo() {
  const r = await API.backupSeguranca().catch(() => null);
  if (!r || !r.ok) { toast('Não foi possível salvar a cópia de segurança. Nada foi apagado.'); return; }
  marcar('apagar tudo');
  const agora = Date.now();
  S.turmas.forEach(t => { S.excluidas[t.id] = agora; });
  S.turmas = []; S.sel = null; S.tab = 'turmas'; S.importPreview = null;
  Store.agendar(); closeModal(); render();
  toast('Tudo apagado. Se foi engano, clique em Desfazer.');
}
function painelDados() {
  openModal(`<div id="painelDados" class="stack">${htmlPainel()}</div>`);
  if (S.sync && S.sync.conectado) {
    S.nuvem = 'carregando';
    const atualizar = () => { const p = $('#painelDados'); if (p) p.innerHTML = htmlPainel(); };
    atualizar();
    API.infoNuvem().then(n => { S.nuvem = n; atualizar(); });
  }
}
const dataHora = ts => { const d = new Date(ts); return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' às ' + hora(ts); };
function htmlNuvem() {
  const n = S.nuvem;
  if (n === 'carregando') return '<p class="hint">Consultando o diário salvo na nuvem…</p>';
  if (!n) return '';
  if (!n.existe) return `<p class="hint">${n.erro ? esc(n.erro) : 'Ainda não há diário salvo nesta conta. Toque em <b>Sincronizar agora</b> para enviar o deste aparelho.'}</p>`;
  return `<div class="nuvem-resumo"><span>Salvo na nuvem${n.modificado ? ' em ' + dataHora(n.modificado) : ''}</span>
    <b>${n.turmas} turma(s) · ${n.alunos} aluno(s)</b>
    ${n.nomes && n.nomes.length ? `<small>${esc(n.nomes.slice(0, 5).join(', '))}${n.nomes.length > 5 ? '…' : ''}</small>` : ''}
    <div class="row" style="margin-top:6px"><button class="btn sm" data-act="nuvem-carregar">Carregar dados da nuvem</button></div></div>`;
}
// Logo depois de conectar: traz o diário da nuvem, ou pergunta se este aparelho já tem turmas.
function aposConectar(n) {
  if (!n || !n.existe) {
    toast(n && n.erro ? n.erro : 'Google Drive conectado. Enviando seu diário para a nuvem…');
    setSync('Sincronizando…', false);
    API.sincronizar().then(s => { S.sync = s; mostrarSync(); });
    return;
  }
  S.nuvem = n;
  if (!S.turmas.length) { carregarDaNuvem(); return; }
  openModal(`<h3>Encontramos seu diário na nuvem</h3>
    <div class="nuvem-resumo"><span>Salvo no Google Drive${n.modificado ? ' em ' + dataHora(n.modificado) : ''}</span>
      <b>${n.turmas} turma(s) · ${n.alunos} aluno(s)</b>${n.nomes && n.nomes.length ? `<small>${esc(n.nomes.slice(0, 5).join(', '))}${n.nomes.length > 5 ? '…' : ''}</small>` : ''}</div>
    <p style="margin:0">Este aparelho já tem ${S.turmas.length} turma(s). O que você quer fazer?</p>
    <div class="stack" style="gap:6px">
      <button class="btn primary" data-act="nuvem-usar">Usar os dados da nuvem</button>
      <span class="hint">Recomendado. As turmas deste aparelho são trocadas pelas da nuvem. Uma cópia de segurança do que está aqui fica guardada.</span>
      <button class="btn" data-act="nuvem-juntar" style="margin-top:6px">Juntar com as turmas deste aparelho</button>
      <span class="hint">As turmas dos dois lados ficam no diário e vão para a nuvem.</span>
    </div>`);
}
async function carregarDaNuvem() {
  toast('Carregando os dados da nuvem…');
  setSync('Sincronizando…', false);
  const r = await API.carregarNuvem();
  if (!r.ok) { toast(r.erro); S.sync = await API.statusSync(); mostrarSync(); return; }
  marcar('carregar os dados da nuvem');
  S.turmas = r.dados.turmas; S.excluidas = r.dados.excluidas; S.perfil = r.dados.perfil || S.perfil; S.sel = null; S.tab = 'inicio';
  aplicarTema();
  if (r.status) S.sync = r.status;
  S.nuvem = null; closeModal(); afterLoad(); mostrarSync();
  toast(`Dados da nuvem carregados: ${S.turmas.length} turma(s)`);
}
function afterLoad() {
  if (!S.sel && S.turmas.length) S.sel = S.turmas[0].id;
  render();
}

/* ---------- perfil do professor e da escola ---------- */
// S.perfil = { nome, disciplinas, formacao, email, telefone, registro, foto, escola, cidade, brasao,
//              cores: { principal, destaque }, usarCores, atualizadoEm }. Foto e brasão ficam como imagens data:.
const P = () => S.perfil || {};
const iniciais = nome => String(nome || '').trim().split(/\s+/).filter(w => w.length > 2 || /^[A-ZÀ-Ú]/.test(w)).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
const mesmaEscola = (a, b) => !a || !b || a.trim().toLowerCase() === b.trim().toLowerCase();
// Professor e escola de uma turma: o que foi preenchido na turma vale; se não, entra o perfil.
const profTurma = t => t.professor || P().nome || '';
const escolaTurma = t => t.escola || P().escola || '';
// O brasão só aparece nas turmas da escola do perfil (o professor pode dar aula em outra escola).
const brasaoTurma = t => P().brasao && mesmaEscola(t.escola, P().escola) ? P().brasao : null;

/* ----- cores ----- */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const hexRgb = h => { h = String(h || '').replace('#', ''); if (h.length === 3) h = h.replace(/./g, c => c + c); const n = parseInt(h, 16); return isNaN(n) || h.length !== 6 ? null : [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgbHex = c => '#' + c.map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
function rgbHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslRgb([h, s, l]) {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
const hsl = (h, s, l) => rgbHex(hslRgb([h, s, l]));
const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const contraste = (a, b) => { const x = lum(hexRgb(a)), y = lum(hexRgb(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// Muda só a claridade da cor até o texto ficar legível sobre o fundo (contraste mínimo de 4,5).
function legivel(cor, fundo, min = 4.5) {
  const [h, s, l0] = rgbHsl(hexRgb(cor)), escurecer = lum(hexRgb(fundo)) > 0.4;
  for (let l = l0; l >= 0 && l <= 1; l += escurecer ? -0.02 : 0.02) { const c = hsl(h, s, l); if (contraste(c, fundo) >= min) return c; }
  return escurecer ? '#000000' : '#ffffff';
}
// Cores principais de uma imagem: agrupa os pixels por tom e dá mais peso às cores vivas.
function coresDaImagem(img) {
  const N = 72, cv = document.createElement('canvas'), k = Math.min(1, N / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  cv.width = Math.max(1, Math.round((img.naturalWidth || img.width) * k)); cv.height = Math.max(1, Math.round((img.naturalHeight || img.height) * k));
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, cv.width, cv.height);
  const px = cx.getImageData(0, 0, cv.width, cv.height).data, grupos = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 200) continue; // transparente
    const c = [px[i], px[i + 1], px[i + 2]], [, s, l] = rgbHsl(c);
    if (l > 0.93 || (l > 0.85 && s < 0.25)) continue; // fundo branco
    const chave = (c[0] >> 4) << 8 | (c[1] >> 4) << 4 | (c[2] >> 4);
    const g = grupos.get(chave) || { n: 0, r: 0, g: 0, b: 0 }; g.n++; g.r += c[0]; g.g += c[1]; g.b += c[2]; grupos.set(chave, g);
  }
  // Cores que aparecem só nas bordas do desenho (menos de 1,5% dos pixels) ficam de fora.
  const total = [...grupos.values()].reduce((t, g) => t + g.n, 0);
  const lista = [...grupos.values()].filter(g => g.n >= total * 0.015).map(g => { const c = [g.r / g.n, g.g / g.n, g.b / g.n], [h, s, l] = rgbHsl(c); return { c, h, s, l, peso: g.n * (0.25 + s * (1 - Math.abs(l - 0.5))) }; }).sort((a, b) => b.peso - a.peso);
  const escolhidas = [];
  for (const x of lista) {
    const parecida = escolhidas.some(y => { const dh = Math.min(Math.abs(x.h - y.h), 360 - Math.abs(x.h - y.h)); return (x.s < 0.15 || y.s < 0.15) ? Math.abs(x.l - y.l) < 0.25 && Math.abs(x.s - y.s) < 0.3 : dh < 28 && Math.abs(x.l - y.l) < 0.3; });
    if (!parecida) escolhidas.push(x);
    if (escolhidas.length === 6) break;
  }
  return escolhidas.map(x => rgbHex(x.c));
}
// Principal: a cor viva mais presente. Destaque: a próxima cor bem diferente dela.
function sugerirCores(cores) {
  if (!cores.length) return null;
  const viva = c => { const [, s, l] = rgbHsl(hexRgb(c)); return s > 0.25 && l > 0.12 && l < 0.88; };
  const principal = cores.find(viva) || cores[0];
  const [h1] = rgbHsl(hexRgb(principal));
  const destaque = cores.find(c => c !== principal && viva(c) && Math.min(Math.abs(rgbHsl(hexRgb(c))[0] - h1), 360 - Math.abs(rgbHsl(hexRgb(c))[0] - h1)) > 30) || cores.find(c => c !== principal) || principal;
  return { principal, destaque };
}
// Variáveis do tema feitas a partir das cores da escola (claro e escuro).
function variaveisTema(principal, destaque) {
  const [h1, s1] = rgbHsl(hexRgb(principal)), [h2, s2] = rgbHsl(hexRgb(destaque));
  const sp = Math.min(s1, 0.6), sd = Math.max(0.45, Math.min(s2, 0.85));
  const lousa = hsl(h1, sp, 0.24), lousa2 = hsl(h1, sp, 0.31);
  // Lousa sempre escura, para o giz (texto claro) ficar legível; faixa de baixo com a cor de destaque.
  const moldura = hsl(h2, Math.min(s2, 0.7), clamp(rgbHsl(hexRgb(destaque))[2], 0.3, 0.42));
  const lapis = (() => { for (let l = 0.62; l <= 0.9; l += 0.02) { const c = hsl(h2, sd, l); if (contraste(c, '#1f2a44') >= 4.5) return c; } return hsl(h2, sd, 0.85); })();
  const hs = [h1, h2, h1 + 35, h2 + 35, h1 - 35, h2 - 35, h1 + 70];
  const abas = hs.map(h => hsl(h, 0.6, 0.8)), abasEsc = hs.map(h => hsl(h, 0.35, 0.36));
  const claro = { '--board': lousa, '--board-2': lousa2, '--wood': moldura, '--pencil': lapis, '--pen': legivel(principal, '#fbfcfe'), '--bol-topo': lousa, '--bol-faixa': moldura };
  const escuro = { '--board': hsl(h1, sp, 0.18), '--board-2': hsl(h1, sp, 0.25), '--wood': hsl(h2, Math.min(s2, 0.6), 0.3), '--pencil': lapis, '--pen': legivel(principal, '#182131') };
  abas.forEach((c, i) => { claro['--tab' + i] = c; escuro['--tab' + i] = abasEsc[i]; });
  return { claro, escuro };
}
const corTema = () => { const p = P(); return p.usarCores !== false && p.cores && hexRgb(p.cores.principal) && hexRgb(p.cores.destaque) ? p.cores : null; };
function aplicarTema(perfil = S.perfil) {
  const p = perfil || {}, cores = p.usarCores !== false && p.cores && hexRgb(p.cores.principal) && hexRgb(p.cores.destaque) ? p.cores : null;
  let st = $('#temaEscola');
  if (!cores) { if (st) st.remove(); }
  else {
    if (!st) { st = document.createElement('style'); st.id = 'temaEscola'; document.head.appendChild(st); }
    const v = variaveisTema(cores.principal, cores.destaque), css = o => Object.entries(o).map(([k, x]) => `${k}: ${x};`).join(' ');
    st.textContent = `:root { ${css(v.claro)} }\n@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${css(v.escuro)} } }\n:root[data-theme="dark"] { ${css(v.escuro)} }`;
  }
  cabecalho(p);
}
// Topo da tela: brasão e nome da escola, e a foto do professor no botão do perfil.
function cabecalho(p = P()) {
  const img = $('#brasaoTopo');
  if (img) { img.hidden = !p.brasao; if (p.brasao) img.src = p.brasao; else img.removeAttribute('src'); }
  const data = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#today').textContent = p.escola ? p.escola : data;
  $('#today').title = p.escola ? data : '';
  const b = $('#btnPerfil');
  if (b) {
    b.innerHTML = `${p.foto ? `<img src="${p.foto}" alt="">` : `<span class="avatar-ini">${esc(p.nome ? iniciais(p.nome) : '+')}</span>`}<span class="perfil-nome">${esc(p.nome ? p.nome.split(/\s+/)[0] : 'Meu perfil')}</span>`;
    b.title = p.nome ? 'Meu perfil: ' + p.nome : 'Coloque sua foto, seu nome e o brasão da escola';
  }
}

/* ----- imagens ----- */
function abrirImagem(file) {
  return new Promise((res, rej) => {
    if (!file || !/^image\//.test(file.type)) { rej(new Error('tipo')); return; }
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => res({ img, url }); img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('imagem')); };
    img.src = url;
  });
}
// Foto: recorta um quadrado no centro e reduz para 320 px (JPEG), para não pesar no Drive.
function fotoQuadrada(img, lado = 320) {
  const w = img.naturalWidth, h = img.naturalHeight, m = Math.min(w, h), cv = document.createElement('canvas');
  cv.width = cv.height = Math.min(lado, m);
  cv.getContext('2d').drawImage(img, (w - m) / 2, (h - m) / 2, m, m, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.86);
}
// Brasão: mantém o formato e o fundo transparente (PNG), com no máximo 360 px.
function brasaoReduzido(img, max = 360) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  const png = cv.toDataURL('image/png');
  if (png.length < 400000) return png;
  // PNG muito pesado (foto escaneada): vira JPEG com fundo branco.
  const cv2 = document.createElement('canvas'); cv2.width = cv.width; cv2.height = cv.height;
  const c2 = cv2.getContext('2d'); c2.fillStyle = '#fff'; c2.fillRect(0, 0, cv2.width, cv2.height); c2.drawImage(cv, 0, 0);
  return cv2.toDataURL('image/jpeg', 0.9);
}
const carregarImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

/* ----- tela do perfil ----- */
let rascunho = null; // perfil sendo editado; só vai para o diário ao clicar em Salvar
function perfilForm() {
  rascunho = JSON.parse(JSON.stringify(S.perfil || {}));
  if (rascunho.usarCores == null) rascunho.usarCores = true;
  if (!S.perfil && S.turmas.length) { // primeira vez: aproveita o que já foi digitado nas turmas
    const t = S.turmas.find(x => x.professor || x.escola) || {};
    rascunho.nome = t.professor || ''; rascunho.escola = t.escola || '';
  }
  const r = rascunho, campo = (id, rot, val, extra = '') => `<label class="field"><span>${rot}</span><input class="input" id="${id}" value="${esc(val)}" ${extra}></label>`;
  openModal(`<h3>Meu perfil e escola</h3>
    <form id="fPerfil" class="stack">
      <div class="sheet stack perfil-sec">
        <h3 style="margin:0">Professor(a)</h3>
        <div class="perfil-topo">
          <div class="foto-box"><div class="foto-prev" id="fotoPrev"></div>
            <div class="row" style="gap:6px;justify-content:center"><label class="btn sm" for="fotoIn">Escolher foto</label><button type="button" class="btn sm ghost" data-act="foto-tirar" id="fotoTirar">Remover</button></div>
            <input type="file" id="fotoIn" accept="image/*" hidden></div>
          <div class="stack" style="gap:10px;flex:1 1 240px;min-width:0">
            ${campo('pNome', 'Nome completo', r.nome, 'placeholder="Ex.: Helena Duarte" autocomplete="name"')}
            ${campo('pDisc', 'Disciplina(s)', r.disciplinas, 'placeholder="Ex.: Matemática e Ciências"')}
          </div>
        </div>
        <div class="form-grid">
          ${campo('pForm', 'Formação', r.formacao, 'placeholder="Ex.: Licenciatura em Matemática"')}
          ${campo('pReg', 'Matrícula funcional', r.registro, 'placeholder="Opcional"')}
          ${campo('pEmail', 'E-mail', r.email, 'type="email" placeholder="voce@escola.com" autocomplete="email"')}
          ${campo('pTel', 'Telefone', r.telefone, 'type="tel" inputmode="tel" placeholder="(00) 00000-0000" autocomplete="tel"')}
        </div>
      </div>
      <div class="sheet stack perfil-sec">
        <h3 style="margin:0">Escola</h3>
        <div class="perfil-topo">
          <div class="foto-box"><div class="brasao-prev" id="brasaoPrev"></div>
            <div class="row" style="gap:6px;justify-content:center"><label class="btn sm" for="brasaoIn">Escolher brasão</label><button type="button" class="btn sm ghost" data-act="brasao-tirar" id="brasaoTirar">Remover</button></div>
            <input type="file" id="brasaoIn" accept="image/*" hidden></div>
          <div class="stack" style="gap:10px;flex:1 1 240px;min-width:0">
            ${campo('pEscola', 'Nome da escola', r.escola, 'placeholder="Ex.: Escola Municipal Monteiro Lobato"')}
            ${campo('pCidade', 'Cidade / UF', r.cidade, 'placeholder="Ex.: Campinas / SP"')}
          </div>
        </div>
        <div id="coresBox"></div>
      </div>
      <p class="hint" style="margin:0">A foto, o nome e o brasão aparecem no topo do diário e nos boletins. Tudo fica salvo com o diário e vai junto para o Google Drive.</p>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn ghost" data-act="perfil-cancelar">Cancelar</button><button class="btn primary" type="submit">Salvar perfil</button></div>
    </form>`);
  $('#modalRoot .modal').classList.add('largo');
  desenharPrevias();
  $('#fPerfil').addEventListener('submit', e => { e.preventDefault(); salvarPerfil(); });
}
function desenharPrevias() {
  const r = rascunho; if (!r || !$('#fotoPrev')) return;
  $('#fotoPrev').innerHTML = r.foto ? `<img src="${r.foto}" alt="Sua foto">` : `<span>${esc(iniciais($('#pNome').value))}</span>`;
  $('#fotoTirar').hidden = !r.foto;
  $('#brasaoPrev').innerHTML = r.brasao ? `<img src="${r.brasao}" alt="Brasão da escola">` : '<span>Sem brasão</span>';
  $('#brasaoTirar').hidden = !r.brasao;
  const pal = r.paleta || [], c = r.cores || {};
  const swatches = (qual) => pal.map(x => `<button type="button" class="amostra" data-act="cor" data-qual="${qual}" data-cor="${x}" style="--a:${x}" aria-pressed="${c[qual] === x}" title="${x}"></button>`).join('');
  $('#coresBox').innerHTML = !c.principal ? `<p class="hint" style="margin:0">Escolha o brasão e o diário passa a usar as cores dele. Se preferir, escolha as cores à mão: <button type="button" class="btn sm" data-act="cores-manual">Escolher cores</button></p>`
    : `<div class="stack" style="gap:10px">
      <label class="row" style="gap:8px;cursor:pointer"><input type="checkbox" id="pUsarCores" ${r.usarCores !== false ? 'checked' : ''}> <b>Deixar o diário com as cores da escola</b></label>
      <div class="cores-linha"><span class="cores-rot">Cor principal</span><div class="row" style="gap:6px">${swatches('principal')}<label class="amostra outra" title="Outra cor"><input type="color" id="corPrincipal" value="${c.principal}"></label></div></div>
      <div class="cores-linha"><span class="cores-rot">Cor de destaque</span><div class="row" style="gap:6px">${swatches('destaque')}<label class="amostra outra" title="Outra cor"><input type="color" id="corDestaque" value="${c.destaque}"></label></div></div>
      ${pal.length ? '<p class="hint" style="margin:0">As cores foram tiradas do brasão. Toque em outra para trocar; a tela muda na hora para você ver como fica.</p>' : ''}
    </div>`;
  aplicarTema(r);
}
async function escolherImagem(file, tipo) {
  try {
    const { img, url } = await abrirImagem(file);
    if (tipo === 'foto') rascunho.foto = fotoQuadrada(img);
    else {
      rascunho.brasao = brasaoReduzido(img);
      rascunho.paleta = coresDaImagem(img);
      const sug = sugerirCores(rascunho.paleta);
      if (sug) { rascunho.cores = sug; rascunho.usarCores = true; }
      else toast('Não encontrei cores neste brasão. Escolha as cores à mão.');
    }
    URL.revokeObjectURL(url);
    desenharPrevias();
  } catch (e) { toast('Não consegui abrir essa imagem. Use uma foto em JPG ou PNG.'); }
}
function lerCamposPerfil() {
  const r = rascunho, v = id => ($('#' + id) ? $('#' + id).value.replace(/\s+/g, ' ').trim() : '');
  Object.assign(r, { nome: v('pNome'), disciplinas: v('pDisc'), formacao: v('pForm'), registro: v('pReg'), email: v('pEmail'), telefone: v('pTel'), escola: v('pEscola'), cidade: v('pCidade') });
  if ($('#pUsarCores')) r.usarCores = $('#pUsarCores').checked;
}
function salvarPerfil() {
  lerCamposPerfil();
  const r = rascunho; r.atualizadoEm = Date.now();
  S.perfil = r; rascunho = null;
  Store.agendar(); closeModal(); aplicarTema(); render();
  toast('Perfil salvo');
}

/* ---------- render ---------- */
let pendingRender = false;
function requestRender() {
  const a = document.activeElement;
  if (a && a.closest && a.closest('#page') && a.matches('input, textarea, select')) { pendingRender = true; return; }
  render();
}
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) { const a = document.activeElement; if (!(a && a.closest && a.closest('#page') && a.matches('input, textarea, select'))) { pendingRender = false; render(); } } }, 0));

function render() {
  S.turmas.forEach(normalizarTurma);
  if (S.sel && !turma()) S.sel = S.turmas[0]?.id || null;
  const sel = $('#turmaSel');
  sel.innerHTML = S.turmas.length ? S.turmas.map(t => `<option value="${t.id}" ${t.id === S.sel ? 'selected' : ''}>${esc(t.nome)} · ${esc(t.disciplina)}</option>`).join('') : '<option value="">Nenhuma turma</option>';
  sel.disabled = !S.turmas.length;
  const t = turma();
  if (S.tab !== 'turmas' && S.tab !== 'inicio' && !t) S.tab = 'inicio';
  document.querySelectorAll('.tab').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.tab === S.tab)); b.disabled = !['turmas', 'inicio'].includes(b.dataset.tab) && !t; });
  const page = $('#page');
  if (!S.ready) { page.innerHTML = '<div class="loading">Abrindo seu diário…</div>'; return; }
  const views = { inicio: viewInicio, turmas: viewTurmas, alunos: viewAlunos, chamada: viewChamada, atividades: viewAtividades, notas: viewNotas, medias: viewMedias, boletim: viewBoletim };
  page.innerHTML = views[S.tab](t);
}

/* ----- Início ----- */
const ICONES = {
  notas: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  alunos: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M19 8v6M16 11h6"/>',
  atividade: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M8.5 10h7M8.5 14h7M8.5 18h4"/>',
  medias: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  boletim: '<path d="M6 2.5h8l4 4V21.5H6z"/><path d="M14 2.5V7h4M9 12h6M9 16h6"/>',
  turma: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4M7 9h5"/>',
  nuvem: '<path d="M7 18h10.5a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.5A3.3 3.3 0 0 0 7 18z"/>',
  ok: '<path d="M4 12.5l5 5L20 6.5"/>',
  chamada: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7.5 8.5l1.5 1.5 2.5-3M7.5 15l1.5 1.5 2.5-3M14 9h3M14 15.5h3"/>',
  perfil: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4.2 4-6.5 8-6.5s7.2 2.3 8 6.5"/>'
};
// Primeiro nome para o cumprimento; mantém "Prof." / "Prof.ª" se o professor escreveu assim.
const primeiroNome = n => { const w = String(n || '').trim().split(/\s+/).filter(Boolean); if (!w.length) return ''; return /^prof/i.test(w[0]) && w[1] ? w[0] + ' ' + w[1] : w[0]; };
function heroFoto() {
  const p = P();
  if (!p.foto && !p.brasao) return '';
  return `<button class="hero-foto" data-act="perfil" title="Meu perfil">${p.foto ? `<img src="${p.foto}" alt="Foto de ${esc(p.nome || 'professor(a)')}">` : `<img class="so-brasao" src="${p.brasao}" alt="Brasão da escola">`}${p.foto && p.brasao ? `<img class="hero-brasao" src="${p.brasao}" alt="">` : ''}</button>`;
}
// Convite para preencher o perfil, até o professor colocar o nome.
function convitePerfil() {
  if (P().nome) return '';
  return `<div class="sheet row between" style="margin-top:16px;border-color:var(--pencil);border-width:2px">
    <div style="min-width:0;flex:1 1 280px"><h3 style="margin:0">Deixe o diário com a cara da sua escola</h3><p class="hint" style="margin:0">Coloque sua foto, seu nome e o brasão da escola. O diário passa a usar as cores do brasão.</p></div>
    <button class="btn primary" data-act="perfil">Montar meu perfil</button></div>`;
}
const icone = (n, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONES[n]}</svg>`;
function saudacao() { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; }
// Aviso do Google Drive, quando há algo para enviar ou o Drive não está conectado.
function avisoSync() {
  const s = S.sync;
  if (s && s.conectado && (s.pendente || s.estado === 'erro')) return { txt: s.estado === 'erro' ? 'O último envio ao Google Drive falhou.' : 'Há alterações ainda não enviadas ao Google Drive.', btn: 'Sincronizar', act: 'data-act="g-agora"' };
  if (s && s.configurado && !s.conectado) return { txt: 'Seu diário está salvo só neste computador.', btn: 'Conectar ao Drive', act: 'data-act="painel-dados"' };
  return null;
}
// Ranking pela média anual (MA) atual; empate decidido pelo nome.
function ranking(turmas) {
  const lista = [];
  turmas.forEach(t => t.alunos.filter(al => !inativo(al)).forEach(al => { const b = boletimAluno(t, al.id); if (b.media != null) lista.push({ t, al, media: b.media }); }));
  return lista.sort((a, b) => b.media - a.media || byName(a.al, b.al));
}
// Alunos que já garantiram a aprovação pela média: antes do fim do ano (pontos dos bimestres fechados)
// ou com o ano fechado e MA acima da média, sem precisar de exame.
function viewAprovados() {
  const grupos = S.turmas.map(t => ({ t, lista: t.alunos.filter(al => !inativo(al)).map(al => ({ al, b: boletimAluno(t, al.id) }))
    .filter(x => x.b.aprovadoAntes || (x.b.completo && x.b.media >= t.mediaAprov))
    .sort((x, y) => byName(x.al, y.al)) })).filter(g => g.lista.length);
  const total = grupos.reduce((s, g) => s + g.lista.length, 0);
  const pts = S.turmas.length ? fmt(S.turmas[0].mediaAprov * 4) : '24,0';
  return `<section class="aprovados">
    <div class="row between"><h3 class="secao" style="margin-bottom:4px">${icone('ok')} Já aprovados por média</h3>${total ? `<span class="chip ok">${total} aluno${total > 1 ? 's' : ''}</span>` : ''}</div>
    <p class="hint" style="margin:0 0 12px">A partir do 3º bimestre, quem já somou ${pts} pontos nos bimestres fechados tem a média anual garantida, mesmo sem a nota do 4º.</p>
    ${total ? `<div class="ap-grupos">${grupos.map(g => `<div class="ap-grupo"><div class="ap-turma"><b>${esc(g.t.nome)}</b><span class="hint">${esc(g.t.disciplina)} · ${g.lista.length} de ${g.t.alunos.length}</span></div>
      <ul class="ap-lista">${g.lista.map(x => `<li><span>${esc(x.al.nome)}</span><small>${x.b.completo ? 'MA ' + fmt(x.b.media) : fmt(x.b.pontos) + ' pts'}</small></li>`).join('')}</ul></div>`).join('')}</div>`
    : '<p class="hint" style="margin:0">Nenhum aluno garantiu a média anual ainda.</p>'}
  </section>`;
}
function viewRanking(t) {
  const todas = S.rank === 'todas' && S.turmas.length > 1;
  const lista = ranking(todas ? S.turmas : [t]).slice(0, 10);
  const seg = S.turmas.length > 1 ? `<div class="seg" role="group" aria-label="Ranking de"><button data-act="rank" data-v="turma" aria-pressed="${!todas}">${esc(t.nome)}</button><button data-act="rank" data-v="todas" aria-pressed="${todas}">Todas as turmas</button></div>` : '';
  if (!lista.length) return `<div class="row between"><h3 class="secao">Melhores alunos</h3>${seg}</div><div class="tudo-ok" style="background:var(--info-bg);color:var(--info)">${icone('medias')}<div><b>O ranking aparece aqui</b><p class="hint" style="margin:0">Assim que houver notas lançadas.</p></div></div>`;
  return `<div class="row between"><h3 class="secao">Melhores alunos</h3>${seg}</div>
    <ol class="ranking">${lista.map(x => { x.pos = lista.findIndex(y => y.media === x.media) + 1; return x; }).map(x => `<li class="rank-item ${x.pos <= 3 ? 'top top' + x.pos : ''}">
      <span class="rank-pos">${x.pos}º</span>
      <div class="rank-nome"><b>${esc(x.al.nome)}</b>${todas ? `<small>${esc(x.t.nome)} · ${esc(x.t.disciplina)}</small>` : ''}<div class="bar"><i style="width:${x.media * 10}%"></i></div></div>
      <span class="rank-media" title="Média anual">${fmt(x.media)}</span></li>`).join('')}</ol>
    <p class="hint">Pela média anual (MA) dos bimestres já lançados. Médias iguais dividem a mesma posição.</p>`;
}
function viewInicio() {
  const data = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  if (!S.turmas.length) return `
    <section class="hero">
      ${heroFoto()}<div class="hero-txt"><p class="hero-data">${esc(data)}</p><h2 class="hero-titulo">${saudacao()}, ${esc(primeiroNome(P().nome) || 'professor(a)')}!</h2>
      <p class="hero-sub">Seu diário está pronto. São três passos para começar a lançar notas.</p></div>
    </section>
    ${convitePerfil()}
    <ol class="passos">
      <li><span class="passo-n">1</span><div><h3>Crie uma turma</h3><p>Nome da turma, disciplina e ano letivo.</p></div></li>
      <li><span class="passo-n">2</span><div><h3>Chame os alunos</h3><p>Digite um por um ou importe a lista da secretaria em Excel.</p></div></li>
      <li><span class="passo-n">3</span><div><h3>Crie atividades e lance notas</h3><p>As médias, o exame final e o boletim saem sozinhos.</p></div></li>
    </ol>
    <div class="row" style="justify-content:center;margin-top:22px"><button class="btn primary" data-act="nova-turma">+ Criar minha primeira turma</button><button class="btn" data-act="exemplo">Ver uma turma de exemplo</button></div>`;
  const t = turma();
  const prof = primeiroNome(P().nome) || (S.turmas.find(x => x.professor) || {}).professor;
  const nAlunos = S.turmas.reduce((s, x) => s + x.alunos.length, 0), nAtiv = S.turmas.reduce((s, x) => s + x.atividades.length, 0);
  const aviso = avisoSync();
  const pend = temHorario(t) && t.alunos.length ? chamadasPendentes(t) : [];
  const atalhos = [['chamada', 'Fazer chamada', 'chamada', '--tab0'], ['notas', 'Lançar notas', 'notas', '--tab4'],['alunos', 'Alunos', 'alunos', '--tab2'], ['atividade', 'Atividades', 'atividades', '--tab3'], ['medias', 'Médias e situação', 'medias', '--tab5'], ['boletim', 'Boletins', 'boletim', '--tab6']];
  return `
    <section class="hero">
      ${heroFoto()}<div class="hero-txt"><p class="hero-data">${esc(data)}${P().escola ? ' · ' + esc(P().escola) : ''}</p><h2 class="hero-titulo">${saudacao()}, ${esc(prof || 'professor(a)')}!</h2>
      <p class="hero-sub">${S.turmas.length} turma${S.turmas.length > 1 ? 's' : ''}, ${nAlunos} aluno${nAlunos !== 1 ? 's' : ''} e ${nAtiv} atividade${nAtiv !== 1 ? 's' : ''} no seu diário.</p></div>
      <div class="hero-turma"><span>Turma em uso</span><b>${esc(t.nome)}</b><small>${esc(t.disciplina)} · troque no topo da tela</small></div>
    </section>
    ${aviso ? `<div class="pend warn" style="margin-top:16px">${icone('nuvem')}<span class="pend-txt">${aviso.txt}</span><button class="btn sm" ${aviso.act}>${aviso.btn}</button></div>` : ''}
    ${pend.length ? `<div class="pend warn" style="margin-top:16px">${icone('chamada')}<span class="pend-txt">${pend.length === 1 ? 'Falta fazer a chamada de ' + fmtDate(pend[0]) : `Faltam ${pend.length} chamadas nos últimos 30 dias (a mais antiga é de ${fmtDate(pend[0])})`} em ${esc(t.nome)}.</span><button class="btn sm" data-act="cham-ir" data-d="${pend[pend.length - 1]}">Fazer chamada</button></div>` : ''}
    ${convitePerfil()}
    <h3 class="secao">O que você quer fazer em ${esc(t.nome)}?</h3>
    <div class="atalhos">${atalhos.map(([ic, txt, tab, cor]) => `<button class="atalho" data-act="ir" data-tab="${tab}" style="--c: var(${cor})">${icone(ic)}<span>${txt}</span></button>`).join('')}
      <button class="atalho novo" data-act="nova-turma">${icone('turma')}<span>Nova turma</span></button>
      <button class="atalho novo" data-act="perfil">${icone('perfil')}<span>Meu perfil e escola</span></button></div>
    ${viewAprovados()}
    <div class="home-cols">
      <section>${viewRanking(t)}</section>
      <section><h3 class="secao">Suas turmas</h3>
        <div class="mini-turmas">${S.turmas.map((x, i) => {
          const bs = x.alunos.map(a => boletimAluno(x, a.id)), ms = bs.map(b => b.media).filter(v => v != null);
          const mg = ms.length ? ms.reduce((s, v) => s + v, 0) / ms.length : null;
          const prog = BIMS.map(b => { const ats = x.atividades.filter(a => a.bimestre === b), tot = ats.length * x.alunos.length; const lanc = ats.reduce((s, a) => s + x.alunos.filter(al => x.notas?.[a.id]?.[al.id] != null).length, 0); return tot ? Math.round(lanc / tot * 100) : null; });
          const c = k => bs.filter(b => b.situacao.cls === k).length;
          return `<article class="mini ${x.id === S.sel ? 'sel' : ''}" style="--c: var(${CORES[i % CORES.length]})">
            <div class="row between"><div style="min-width:0"><h4>${esc(x.nome)}</h4><p class="hint" style="margin:0">${esc(x.disciplina)} · ${x.alunos.length} aluno(s) · média ${fmt(mg)}</p></div>
            <button class="btn sm" data-act="ir" data-tab="notas" data-id="${x.id}">Abrir</button></div>
            <div class="bims">${prog.map((p, k) => `<div class="bim-prog" title="${k + 1}º bimestre: ${p == null ? 'sem atividades' : p + '% das notas lançadas'}"><span>${k + 1}º</span><div class="bar"><i style="width:${p || 0}%"></i></div></div>`).join('')}</div>
            <div class="row" style="gap:6px">${c('ok') ? `<span class="chip ok">${c('ok')} na média</span>` : ''}${c('warn') ? `<span class="chip warn">${c('warn')} exame</span>` : ''}${c('bad') ? `<span class="chip bad">${c('bad')} em risco</span>` : ''}</div>
          </article>`;
        }).join('')}</div>
      </section>
    </div>`;
}

/* ----- Turmas ----- */
function viewTurmas() {
  if (!S.turmas.length) return `
    <div class="empty">
      <h2>Bem-vindo(a) ao seu diário</h2>
      <p class="big">Comece criando uma turma. Depois é só chamar os alunos e lançar as notas.</p>
      <div class="row" style="justify-content:center">
        <button class="btn primary" data-act="nova-turma">+ Criar turma</button>
        <button class="btn" data-act="exemplo">Ver turma de exemplo</button>
      </div>
      <p class="hint">Suas turmas ficam gravadas neste computador${S.sync && S.sync.conectado ? ' e no seu Google Drive' : ''}.</p>
    </div>${avisoDrive()}`;
  return avisoDrive() + `
    <div class="row between"><div><h2>Minhas turmas</h2><p class="lead">Escolha a turma em que vai trabalhar. As outras abas mostram a turma marcada.</p></div>
      <div class="row"><button class="btn" data-act="exemplo">+ Turma de exemplo</button><button class="btn primary" data-act="nova-turma">+ Criar turma</button></div></div>
    <div class="cards">${S.turmas.map((t, i) => {
      const bs = t.alunos.map(a => boletimAluno(t, a.id));
      const ms = bs.map(b => b.media).filter(v => v != null);
      const mg = ms.length ? ms.reduce((s, v) => s + v, 0) / ms.length : null;
      const risco = bs.filter(b => b.situacao.cls === 'bad').length;
      return `<article class="card ${t.id === S.sel ? 'sel' : ''}" style="--c: var(${CORES[i % CORES.length]})">
        <div class="row between"><h3>${esc(t.nome)}</h3>${t.exemplo ? '<span class="ex-badge">Exemplo</span>' : ''}</div>
        <div class="meta">${esc(t.disciplina)} · ${esc(t.ano)}${t.escola ? ' · ' + esc(t.escola) : ''}</div>
        <div class="stats"><div><b>${t.alunos.length}</b>alunos</div><div><b>${t.atividades.length}</b>atividades</div><div><b class="${mg != null && mg < t.mediaAprov ? 'low' : ''}">${fmt(mg)}</b>média da turma</div>${risco ? `<div><b class="low">${risco}</b>em risco ou retidos</div>` : ''}</div>
        <div class="row"><button class="btn sm primary" data-act="abrir" data-id="${t.id}">Abrir diário</button><button class="btn sm" data-act="editar-turma" data-id="${t.id}">Editar</button><button class="btn sm ghost" data-act="excluir-turma" data-id="${t.id}">Excluir</button></div>
      </article>`;
    }).join('')}</div>`;
}
function avisoDrive() {
  const s = S.sync;
  if (!s || !s.configurado || s.conectado) return '';
  return `<div class="sheet row between" id="avisoDrive" style="margin-bottom:18px;border-color:var(--pencil);border-width:2px">
    <div style="min-width:0;flex:1 1 280px"><h3 style="margin:0">Proteja seu diário</h3><p class="hint" style="margin:0">Conecte ao Google Drive para não perder as notas se o computador quebrar.</p></div>
    <button class="btn primary" data-act="painel-dados">Conectar ao Google Drive</button></div>`;
}
function turmaForm(t) {
  const v = t || { nome: '', disciplina: '', ano: String(new Date().getFullYear()), escola: P().escola || '', professor: P().nome || '', metodo: 'soma', mediaAprov: 6, mediaExame: 2.5, mediaFinal: 5, horario: {} };
  const hor = v.horario || {};
  openModal(`
    <h3>${t ? 'Editar turma' : 'Nova turma'}</h3>
    <form id="fTurma" class="stack">
      <div class="form-grid">
        <label class="field"><span>Turma</span><input class="input" id="tNome" required placeholder="Ex.: 7º Ano B" value="${esc(v.nome)}"></label>
        <label class="field"><span>Disciplina</span><input class="input" id="tDisc" required placeholder="Ex.: Matemática" value="${esc(v.disciplina)}"></label>
        <label class="field"><span>Ano letivo</span><input class="input" id="tAno" required inputmode="numeric" value="${esc(v.ano)}"></label>
        <label class="field"><span>Turno</span><select class="input" id="tTurno">${['', 'Matutino', 'Vespertino', 'Noturno', 'Integral'].map(x => `<option value="${x}" ${(v.turno || '') === x ? 'selected' : ''}>${x || '–'}</option>`).join('')}</select></label>
      </div>
      <div class="form-grid">
        <label class="field"><span>Escola</span><input class="input" id="tEscola" placeholder="Nome da escola" value="${esc(v.escola)}"></label>
        <label class="field"><span>Professor(a)</span><input class="input" id="tProf" placeholder="Seu nome" value="${esc(v.professor)}"></label>
      </div>
      <div class="form-grid">
        <label class="field"><span>Nota do bimestre</span><select class="input" id="tMetodo">
          <option value="soma" ${v.metodo === 'soma' ? 'selected' : ''}>Soma dos pontos (até 10)</option>
          <option value="media" ${v.metodo === 'media' ? 'selected' : ''}>Média das atividades (0 a 10)</option></select></label>      </div>
      <div class="form-grid">
        <label class="field"><span>Média anual p/ promoção</span><input class="input" id="tAprov" inputmode="decimal" value="${fmt(v.mediaAprov)}"></label>
        <label class="field"><span>Mínimo p/ exame final</span><input class="input" id="tExame" inputmode="decimal" value="${fmt(v.mediaExame)}"></label>
        <label class="field"><span>Média final após exame</span><input class="input" id="tFinal" inputmode="decimal" value="${fmt(v.mediaFinal)}"></label>      </div>
      <p class="hint">MA = (1º + 2º + 3º + 4º bimestre) ÷ 4. Com MA de ${fmt(v.mediaExame)} até abaixo de ${fmt(v.mediaAprov)}, o aluno faz exame final, e a MF = (MA × 2 + exame) ÷ 3. É promovido com MA ≥ ${fmt(v.mediaAprov)} ou MF ≥ ${fmt(v.mediaFinal)}.</p>
      <div class="sheet stack" style="gap:10px">
        <h3 style="margin:0">Dias de aula (para a chamada)</h3>
        <p class="hint" style="margin:0">Quantas aulas você tem com esta turma em cada dia da semana? Deixe “–” nos dias sem aula.</p>
        <div class="dias-aula">${[1, 2, 3, 4, 5, 6].map(d => `<label class="dia-box"><span>${DIAS_CURTO[d]}</span><select class="input" id="tDia${d}" aria-label="Aulas na ${DIAS[d]}">${[0, 1, 2, 3, 4, 5, 6].map(n => `<option value="${n}" ${(Number(hor[d]) || 0) === n ? 'selected' : ''}>${n ? n + (n > 1 ? ' aulas' : ' aula') : '–'}</option>`).join('')}</select></label>`).join('')}</div>
        <div class="form-grid"><label class="field"><span>Início das aulas</span><input class="input" id="tInicio" type="date" value="${esc(v.inicioAulas || inicioPadrao(v.ano))}"></label></div>
      </div>
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn ghost" data-act="fechar">Cancelar</button><button class="btn primary" type="submit">${t ? 'Salvar alterações' : 'Criar turma'}</button></div>
    </form>`);
  $('#fTurma').addEventListener('submit', e => {
    e.preventDefault();
    const ap = parseNum($('#tAprov').value), ex = parseNum($('#tExame').value), fin = parseNum($('#tFinal').value);
    const nota = n => n != null && !isNaN(n) && n >= 0 && n <= 10;
    if (!nota(ap) || !nota(ex) || !nota(fin) || ex > ap) { toast('Confira as médias: use números de 0 a 10, com o mínimo para exame menor que a média de promoção.'); return; }
    const data = { nome: $('#tNome').value.trim(), disciplina: $('#tDisc').value.trim(), ano: $('#tAno').value.trim(), escola: $('#tEscola').value.trim(), professor: $('#tProf').value.trim(), turno: $('#tTurno').value, metodo: $('#tMetodo').value, mediaAprov: ap, mediaExame: ex, mediaFinal: fin, horario: {}, inicioAulas: $('#tInicio').value || inicioPadrao($('#tAno').value.trim()) };
    [1, 2, 3, 4, 5, 6].forEach(d => { const n = Number($('#tDia' + d).value); if (n > 0) data.horario[d] = n; });
    marcar(t ? 'editar a turma ' + t.nome : 'criar a turma ' + data.nome);
    if (t) { Object.assign(t, data); Store.save(t); toast('Turma atualizada'); }
    else {
      const nt = Object.assign({ id: newId(), criadoEm: Date.now(), alunos: [], atividades: [], notas: {}, chamadas: {} }, data);
      S.turmas.push(nt); S.sel = nt.id; S.tab = 'alunos'; Store.save(nt); toast('Turma criada. Agora adicione os alunos.');
    }
    closeModal(); render();
  });
}

/* ----- Alunos ----- */
function viewAlunos(t) {
  const lista = alunosOrd(t);
  const prev = S.importPreview;
  return `
    <h2>Alunos · ${esc(t.nome)}</h2>
    <p class="lead">O número de chamada segue a ordem alfabética. Adicione um aluno por vez ou importe a lista da secretaria de uma vez.</p>
    <div class="cols">
      <div class="stack">
        <form class="sheet stack" id="fAluno">
          <h3>Adicionar aluno</h3>
          <div class="form-grid">
            <label class="field"><span>Nome completo</span><input class="input" id="aNome" required placeholder="Nome do aluno"></label>
            <label class="field"><span>Matrícula (opcional)</span><input class="input" id="aMat" placeholder="Ex.: 2026014"></label>
          </div>
          <div><button class="btn primary" type="submit">+ Adicionar</button></div>
        </form>
        <div class="sheet stack">
          <h3>Importar lista de alunos</h3>
          <label class="drop" id="drop" for="fileIn">
            <strong>Arraste a planilha aqui</strong>
            <span class="hint">ou clique para escolher · Excel (.xlsx), .csv ou .txt</span>
          </label>
          <input type="file" id="fileIn" accept=".xlsx,.xls,.csv,.txt" hidden>
          <label class="field"><span>Ou cole a lista</span><textarea class="input" id="pasteIn" placeholder="Um aluno por linha. A matrícula pode vir depois de ; ou tab&#10;Ana Beatriz Souza; 2026001&#10;Bruno Henrique Lima; 2026002"></textarea></label>
          <div class="row"><button class="btn" data-act="ler-lista">Ler lista colada</button><button class="btn ghost" data-act="modelo">Baixar planilha modelo</button></div>
          ${prev ? `<div class="stack">
            <p><b>${prev.novos.length}</b> aluno(s) encontrados${prev.repetidos ? ` · ${prev.repetidos} já estão na turma e serão ignorados` : ''}.</p>
            <div class="tbl-wrap" style="max-height:220px"><table><thead><tr><th>Nome</th><th>Matrícula</th></tr></thead><tbody>${prev.novos.map(a => `<tr><td>${esc(a.nome)}</td><td>${esc(a.matricula)}</td></tr>`).join('')}</tbody></table></div>
            <div class="row"><button class="btn primary" data-act="confirmar-import" ${prev.novos.length ? '' : 'disabled'}>Adicionar ${prev.novos.length} aluno(s) à turma</button><button class="btn ghost" data-act="cancelar-import">Descartar</button></div>
          </div>` : ''}
        </div>
      </div>
      <div class="sheet stack" style="padding:0">
        <div class="row between" style="padding:14px 16px 0"><h3>Lista de chamada</h3><span class="hint">${lista.length} aluno(s)</span></div>
        ${lista.length ? `<div class="tbl-wrap" style="border:0;border-top:1.5px solid var(--line);border-radius:0 0 10px 10px"><table><thead><tr><th class="num">Nº</th><th>Nome</th><th>Matrícula</th><th>Situação</th><th></th></tr></thead><tbody>
          ${lista.map((a, i) => `<tr class="${inativo(a) ? 'inativo' : ''}"><td class="num nchamada">${i + 1}</td><td class="al-nome">${esc(a.nome)}</td><td>${esc(a.matricula) || '<span class="hint">–</span>'}</td>
            <td><select class="input status-sel" data-id="${a.id}" aria-label="Situação de ${esc(a.nome)}">${Object.entries(STATUS).map(([k, x]) => `<option value="${k}" ${(a.status || '') === k ? 'selected' : ''}>${x}</option>`).join('')}</select></td><td style="text-align:right"><button class="btn sm ghost" data-act="excluir-aluno" data-id="${a.id}" aria-label="Remover ${esc(a.nome)}">Remover</button></td></tr>`).join('')}
        </tbody></table></div>` : `<div class="empty"><p class="big">Nenhum aluno ainda.</p><p class="hint">Adicione ao lado ou importe a lista da turma.</p></div>`}
      </div>
    </div>`;
}
function rowsToAlunos(rows) {
  rows = rows.map(r => r.map(c => String(c ?? '').replace(/\s+/g, ' ').trim())).filter(r => r.some(c => c));
  if (!rows.length) return [];
  let iNome = 0, iMat = 1, start = 0;
  const head = rows[0].map(c => c.toLowerCase());
  const hn = head.findIndex(c => /nome|aluno/.test(c));
  if (hn >= 0) { iNome = hn; const hm = head.findIndex(c => /matr|^ra$|c[oó]d|registro/.test(c)); iMat = hm; start = 1; }
  else if (rows[0].length > 1 && /^\d+$/.test(rows[0][0]) && /[a-zà-ú]/i.test(rows[0][1])) { iNome = 1; iMat = 0; }
  return rows.slice(start).map(r => ({ nome: r[iNome] || '', matricula: iMat >= 0 ? (r[iMat] || '') : '' })).filter(a => a.nome && /[a-zà-ú]/i.test(a.nome));
}
function textToRows(txt) { return txt.split(/\r?\n/).map(l => l.split(/\t|;|,/)); }
function prepararImport(lista) {
  const t = turma();
  const exist = new Set(t.alunos.map(a => a.nome.toLowerCase()));
  const vistos = new Set(); let repetidos = 0; const novos = [];
  lista.forEach(a => { const k = a.nome.toLowerCase(); if (exist.has(k) || vistos.has(k)) { repetidos++; return; } vistos.add(k); novos.push(a); });
  S.importPreview = { novos, repetidos };
  if (!lista.length) toast('Não encontrei nomes nessa lista. Deixe um aluno por linha.');
  render();
}
async function lerArquivo(file) {
  try {
    if (/\.xlsx?$/i.test(file.name)) {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      prepararImport(rowsToAlunos(XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' })));
    } else {
      prepararImport(rowsToAlunos(textToRows(await file.text())));
    }
  } catch (e) { console.error(e); toast('Não consegui ler esse arquivo. Tente salvar como .csv ou cole a lista.'); }
}

/* ----- Atividades ----- */
function viewAtividades(t) {
  const soma = t.metodo === 'soma';
  return `
    <h2>Atividades avaliativas · ${esc(t.nome)}</h2>
    <p class="lead">${soma ? 'Cada atividade vale alguns pontos e a nota do bimestre é a soma deles, até 10.' : 'Cada atividade recebe nota de 0 a 10 e a nota do bimestre é a média delas.'} Você pode mudar isso em Turmas › Editar.</p>
    <div class="cols">
      <form class="sheet stack" id="fAtiv">
        <h3>Nova atividade</h3>
        <label class="field"><span>Título</span><input class="input" id="vTit" required placeholder="Ex.: Prova de frações"></label>
        <div class="form-grid">
          <label class="field"><span>Tipo</span><select class="input" id="vTipo">${TIPOS.map(x => `<option>${x}</option>`).join('')}</select></label>
          <label class="field"><span>Bimestre</span><select class="input" id="vBim">${BIMS.map(b => `<option value="${b}" ${b === S.bim ? 'selected' : ''}>${b}º bimestre</option>`).join('')}</select></label>
          ${soma ? `<label class="field"><span>Vale (pontos)</span><input class="input" id="vVal" inputmode="decimal" value="2,0" required></label>` : ''}
          <label class="field"><span>Data</span><input class="input" id="vData" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
        </div>
        <div><button class="btn primary" type="submit">+ Criar atividade</button></div>
      </form>
      <div class="stack">
        ${BIMS.map(b => {
          const ats = t.atividades.filter(a => a.bimestre === b);
          const pts = pontosBim(t, b);
          return `<div class="sheet bim-block">
            <div class="bim-title"><h3 style="margin:0">${b}º bimestre</h3>
              ${soma ? `<div class="bar ${pts > 10 ? 'over' : ''}" title="${fmt(pts)} de 10 pontos distribuídos"><i style="width:${Math.min(100, pts * 10)}%"></i></div><span class="hint ${pts > 10 ? 'low' : ''}">${fmt(pts)} de 10 pontos${pts > 10 ? ' · passou de 10' : ''}</span>` : `<span class="hint">${ats.length} atividade(s)</span>`}</div>
            ${ats.length ? `<div class="tbl-wrap"><table><thead><tr><th>Atividade</th><th>Data</th>${soma ? '<th class="num">Vale</th>' : ''}<th></th></tr></thead><tbody>
              ${ats.map(a => `<tr><td><b>${esc(a.titulo)}</b><br><span class="hint">${esc(a.tipo)}</span></td><td>${fmtDate(a.data)}</td>${soma ? `<td class="num">${fmt(a.valor)}</td>` : ''}<td style="text-align:right;white-space:nowrap"><button class="btn sm" data-act="lancar" data-bim="${b}">Lançar</button> <button class="btn sm ghost" data-act="excluir-ativ" data-id="${a.id}">Excluir</button></td></tr>`).join('')}
            </tbody></table></div>` : '<p class="hint">Nenhuma atividade neste bimestre.</p>'}
          </div>`;
        }).join('')}
      </div>
    </div>`;
}

/* ----- Lançar notas ----- */
function viewNotas(t) {
  const b = S.bim, ats = t.atividades.filter(a => a.bimestre === b), lista = alunosOrd(t);
  const seg = `<div class="seg" role="group" aria-label="Bimestre">${BIMS.map(x => `<button data-act="bim" data-bim="${x}" aria-pressed="${x === b}">${x}º bim</button>`).join('')}</div>`;
  const head = `<div class="row between"><div><h2>Lançar notas · ${b}º bimestre</h2><p class="lead">Digite só os números: a vírgula entra sozinha (75 vira 7,5 e 100 vira 10,0). Aperte Enter para ir ao próximo aluno. As notas são salvas sozinhas.</p></div>${seg}</div>`;
  if (!lista.length) return head + `<div class="empty"><p class="big">Esta turma ainda não tem alunos.</p><button class="btn primary" data-act="tab" data-tab="alunos">Adicionar alunos</button></div>`;
  if (!ats.length) return head + `<div class="empty"><p class="big">Nenhuma atividade no ${b}º bimestre.</p><button class="btn primary" data-act="tab" data-tab="atividades">Criar atividade</button></div>`;
  return head + `<div class="tbl-wrap" id="grid"><table>
    <thead><tr><th class="sticky-col">Nº · Aluno</th>${ats.map(a => `<th class="num"><span class="colhead"><span>${esc(a.titulo)}</span><small>${esc(a.tipo)} · ${t.metodo === 'soma' ? 'vale ' + fmt(a.valor) : '0 a 10'}</small></span></th>`).join('')}<th class="num">Nota do bim.</th></tr></thead>
    <tbody>${lista.map((al, i) => {
      const nb = notaBim(t, al.id, b);
      return `<tr><td class="sticky-col"><span class="nchamada">${i + 1}</span> ${esc(al.nome)}</td>
        ${ats.map((a, j) => { const v = t.notas?.[a.id]?.[al.id]; return `<td class="num"><input class="grade" id="g-${a.id}-${al.id}" data-a="${a.id}" data-al="${al.id}" data-r="${i}" data-c="${j}" inputmode="numeric" autocomplete="off" aria-label="${esc(a.titulo)} de ${esc(al.nome)}" value="${v == null ? '' : fmt(v)}"></td>`; }).join('')}
        <td class="num total ${nb != null && nb < t.mediaAprov ? 'low' : ''}" id="tot-${al.id}">${fmt(nb)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

/* ----- Médias e situação ----- */
function viewMedias(t) {
  const lista = alunosOrd(t);
  if (!lista.length) return `<h2>Médias e situação</h2><div class="empty"><p class="big">Adicione alunos para ver as médias.</p><button class="btn primary" data-act="tab" data-tab="alunos">Adicionar alunos</button></div>`;
  const bs = lista.map(a => ({ a, ...boletimAluno(t, a.id) }));
  const cnt = c => bs.filter(x => x.situacao.cls === c).length;
  const notes = [['ok', 'promovidos ou na média', '--tab2', '-1deg'], ['warn', 'em exame final', '--tab1', '.8deg'], ['bad', 'em risco ou retidos', '--tab3', '-.5deg'], ['info', 'sem notas lançadas', '--tab4', '1deg']];
  return `<div class="row between"><div><h2>Médias e situação · ${esc(t.nome)}</h2>
    <p class="lead">MA = (1º + 2º + 3º + 4º) ÷ 4. Exame final para MA de ${fmt(t.mediaExame)} até abaixo de ${fmt(t.mediaAprov)}, com MF = (MA × 2 + exame) ÷ 3. Promovido com MA ≥ ${fmt(t.mediaAprov)} ou MF ≥ ${fmt(t.mediaFinal)}. Quando houver, digite a nota do exame final.</p></div></div>
    <div class="summary">${notes.map(([c, l, col, r]) => `<div class="sticky-note" style="--c: var(${col}); --r: ${r}"><b>${cnt(c)}</b><span>${l}</span></div>`).join('')}</div>
    <div class="tbl-wrap"><table><thead><tr><th class="sticky-col">Nº · Aluno</th>${BIMS.map(b => `<th class="num">${b}º bim</th>`).join('')}<th class="num">MA</th><th class="num">Exame final</th><th class="num">MF</th><th>Situação</th><th></th></tr></thead><tbody>
    ${bs.map((x, i) => `<tr><td class="sticky-col"><span class="nchamada">${i + 1}</span> ${esc(x.a.nome)}</td>
      ${x.bims.map(v => `<td class="num ${v != null && v < t.mediaAprov ? 'low' : ''}">${fmt(v)}</td>`).join('')}
      <td class="num total ${x.media != null && x.media < t.mediaAprov ? 'low' : ''}">${fmt(x.media)}</td>
      <td class="num">${x.emExame ? `<input class="grade exame" id="e-${x.a.id}" data-al="${x.a.id}" data-r="${i}" data-c="0" inputmode="numeric" autocomplete="off" aria-label="Exame final de ${esc(x.a.nome)}" value="${x.exame == null ? '' : fmt(x.exame)}">${metaExame(t, x) ? `<div class="precisa-exame ${metaExame(t, x).cls}" id="pe-${x.a.id}">${metaExame(t, x).val != null ? 'precisa ' + fmt(metaExame(t, x).val) : 'não alcança'}</div>` : ''}` : '<span class="hint">–</span>'}</td>
      <td class="num total ${x.mf != null && x.mf < t.mediaFinal ? 'low' : ''}" id="mf-${x.a.id}">${fmt(x.mf)}</td>
      <td id="sit-${x.a.id}"><span class="chip ${x.situacao.cls}">${x.situacao.txt}</span></td>
      <td style="text-align:right"><button class="btn sm ghost" data-act="ver-boletim" data-id="${x.a.id}">Boletim</button></td></tr>`).join('')}
    </tbody></table></div>
    <p class="hint">O campo do exame aparece quando todas as notas do ano estão lançadas e a MA fica entre ${fmt(t.mediaExame)} e ${fmt(t.mediaAprov - 0.1)}. Embaixo do campo aparece a nota que o aluno precisa tirar no exame (recuperação) para ser promovido.</p>`;
}
function atualizarLinha(t, alId) {
  const x = boletimAluno(t, alId);
  const mf = $('#mf-' + alId), s = $('#sit-' + alId);
  if (mf) { mf.textContent = fmt(x.mf); mf.classList.toggle('low', x.mf != null && x.mf < t.mediaFinal); }
  if (s) s.innerHTML = `<span class="chip ${x.situacao.cls}">${x.situacao.txt}</span>`;
  const pe = $('#pe-' + alId); if (pe) pe.hidden = x.exame != null;
}

/* ----- Chamada ----- */
const DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const DIAS_CURTO = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
// Datas como texto 'AAAA-MM-DD' no horário local (sem fuso), para não trocar de dia.
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const deIso = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const hoje = () => iso(new Date());
const somaDias = (s, n) => { const d = deIso(s); d.setDate(d.getDate() + n); return iso(d); };
const dataValida = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const inicioPadrao = ano => `${/^\d{4}$/.test(String(ano || '')) ? ano : new Date().getFullYear()}-02-01`;
const inicioAulas = t => dataValida(t.inicioAulas) ? t.inicioAulas : inicioPadrao(t.ano);
const temHorario = t => Object.values(t.horario || {}).some(n => Number(n) > 0);
const aulasNoDia = (t, s) => Number((t.horario || {})[deIso(s).getDay()]) || 0;
const registro = (t, s) => (t.chamadas || {})[s] || null;
const ehDiaDeAula = (t, s) => aulasNoDia(t, s) > 0 || !!registro(t, s);
const nAulas = n => n + (n === 1 ? ' aula' : ' aulas');
const dataExtenso = s => { const d = deIso(s); return `${DIAS[d.getDay()]}, ${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}`; };
// Dias de aula do horário, desde o início das aulas até hoje (no máximo os últimos 30 dias), sem chamada feita.
function chamadasPendentes(t) {
  const fim = hoje(), lim = somaDias(fim, -30), ini = inicioAulas(t) > lim ? inicioAulas(t) : lim, lista = [];
  for (let d = ini; d <= fim; d = somaDias(d, 1)) if (aulasNoDia(t, d) > 0 && !registro(t, d)) lista.push(d);
  return lista;
}
// Dia de aula mais próximo, andando para trás (passo -1) ou para a frente (+1).
function diaDeAulaVizinho(t, s, passo) {
  for (let i = 1, d = somaDias(s, passo); i <= 70; i++, d = somaDias(d, passo)) if (ehDiaDeAula(t, d)) return d;
  return null;
}
function dataPadrao(t) {
  const h = hoje();
  return ehDiaDeAula(t, h) ? h : (diaDeAulaVizinho(t, h, -1) || h);
}
// Faltas de um aluno num período: total de aulas dadas, faltas, frequência e os dias em que faltou.
function frequencia(t, alId, de, ate) {
  let aulas = 0, faltas = 0, dias = 0; const faltou = [];
  Object.keys(t.chamadas || {}).sort().forEach(d => {
    if ((de && d < de) || (ate && d > ate)) return;
    const r = t.chamadas[d]; if (r.semAula) return;
    const n = Number(r.aulas) || 0; aulas += n; dias++;
    const f = ((r.faltas || {})[alId] || []).filter(k => k <= n).length;
    if (f) { faltas += f; faltou.push({ data: d, f, aulas: n }); }
  });
  return { aulas, dias, faltas, pct: aulas ? (aulas - faltas) / aulas * 100 : null, faltou };
}
const fmtPct = p => p == null ? '–' : (Math.round(p * 10) / 10).toFixed(1).replace('.', ',').replace(',0', '') + '%';
const FREQ_MIN = 75; // frequência mínima exigida pela LDB
const diasFaltou = fr => fr.faltou.map(x => fmtDate(x.data).slice(0, 5) + (x.aulas > 1 ? ` (${x.f === x.aulas ? 'todas' : x.f + ' de ' + x.aulas})` : '')).join(', ');

function viewChamada(t) {
  const C = S.cham, lista = alunosOrd(t);
  const seg = `<div class="seg" role="group" aria-label="Chamada"><button data-act="cham-modo" data-v="fazer" aria-pressed="${C.modo !== 'relatorio'}">Fazer chamada</button><button data-act="cham-modo" data-v="relatorio" aria-pressed="${C.modo === 'relatorio'}">Relatório de faltas</button></div>`;
  const head = `<div class="row between"><div><h2>Chamada · ${esc(t.nome)}</h2><p class="lead">${C.modo === 'relatorio' ? 'Veja quantas vezes e em que dias cada aluno faltou, e baixe o relatório em PDF.' : 'Todos começam presentes. Toque em P para marcar falta (F) naquela aula. A chamada é salva sozinha.'}</p></div>${seg}</div>`;
  if (!lista.length) return head + `<div class="empty"><p class="big">Esta turma ainda não tem alunos.</p><button class="btn primary" data-act="tab" data-tab="alunos">Adicionar alunos</button></div>`;
  if (!temHorario(t) && !Object.keys(t.chamadas || {}).length) return head + `<div class="empty"><p class="big">Primeiro, diga em que dias da semana você tem aula nesta turma e quantas aulas são.</p><button class="btn primary" data-act="editar-turma" data-id="${t.id}">Definir dias de aula</button></div>`;
  return head + (C.modo === 'relatorio' ? viewRelatorio(t, lista) : viewFazerChamada(t, lista));
}
function viewFazerChamada(t, lista) {
  const C = S.cham;
  if (C.turma !== t.id || !dataValida(C.data)) { C.turma = t.id; C.data = dataPadrao(t); C.mes = C.data.slice(0, 7); }
  const d = C.data, r = registro(t, d), previsto = aulasNoDia(t, d), n = r ? Number(r.aulas) || 0 : previsto;
  const nav = `<div class="cham-nav">
      <button class="btn sm" data-act="cham-ant" title="Dia de aula anterior" aria-label="Dia de aula anterior">◀</button>
      <input class="input" type="date" id="chamData" value="${d}" aria-label="Dia da chamada">
      <button class="btn sm" data-act="cham-prox" title="Próximo dia de aula" aria-label="Próximo dia de aula">▶</button>
      ${d !== hoje() ? '<button class="btn sm ghost" data-act="cham-hoje">Hoje</button>' : ''}
    </div>`;
  let corpo;
  if (r && r.semAula) corpo = `<div class="pend info">${icone('chamada')}<span class="pend-txt">Este dia está marcado como <b>sem aula</b> (feriado, reunião ou outro motivo). Ele não conta nas faltas.</span><button class="btn sm" data-act="cham-houve">Houve aula</button></div>`;
  else if (!n) corpo = `<div class="pend info">${icone('chamada')}<span class="pend-txt">Pelo horário, não há aula desta turma às ${DIAS[deIso(d).getDay()]}s.</span><button class="btn sm" data-act="cham-extra">Registrar aula neste dia</button></div>`;
  else {
    const aulasSel = `<label class="row" style="gap:6px">Aulas neste dia: <select class="input" id="chamAulas" style="width:auto">${[1, 2, 3, 4, 5, 6].map(k => `<option value="${k}" ${k === n ? 'selected' : ''}>${k}</option>`).join('')}</select></label>`;
    const totF = r ? Object.values(r.faltas || {}).filter(a => a.length).length : 0;
    corpo = `<div class="row between" style="margin-bottom:10px">
        <div class="row" style="gap:10px">${r ? `<span class="chip ok">Chamada feita · ${totF ? totF + ' aluno(s) com falta' : 'todos presentes'}</span>` : '<span class="chip warn">Chamada ainda não feita</span>'}${aulasSel}</div>
        <div class="row" style="gap:6px">${r ? '' : '<button class="btn sm primary" data-act="cham-todos">Todos presentes</button>'}<button class="btn sm ghost" data-act="cham-semaula">Não houve aula</button>${r ? '<button class="btn sm ghost" data-act="cham-apagar">Apagar chamada</button>' : ''}</div>
      </div>
      <div class="tbl-wrap"><table><thead><tr><th class="sticky-col">Nº · Aluno</th>${Array.from({ length: n }, (_, k) => `<th class="num">${n > 1 ? (k + 1) + 'ª aula' : 'Presença'}</th>`).join('')}${n > 1 ? '<th class="num">Dia todo</th>' : ''}<th class="num">Faltas no ano</th></tr></thead><tbody>
      ${lista.map((al, i) => {
        const fs = r ? ((r.faltas || {})[al.id] || []) : [], fr = frequencia(t, al.id, inicioAulas(t), null);
        if (inativo(al)) return `<tr class="inativo"><td class="sticky-col"><span class="nchamada">${i + 1}</span> <span class="al-nome">${esc(al.nome)}</span></td><td colspan="${n + (n > 1 ? 1 : 0)}" class="hint" style="text-align:center">${STATUS[al.status]}</td><td class="num">${fr.faltas}</td></tr>`;
        return `<tr><td class="sticky-col"><span class="nchamada">${i + 1}</span> ${esc(al.nome)}</td>
          ${Array.from({ length: n }, (_, k) => { const f = fs.includes(k + 1); return `<td class="num"><button class="pf ${f ? 'f' : ''}" data-act="cham-tog" data-al="${al.id}" data-aula="${k + 1}" aria-pressed="${f}" aria-label="${esc(al.nome)}, ${k + 1}ª aula: ${f ? 'falta' : 'presente'}">${f ? 'F' : 'P'}</button></td>`; }).join('')}
          ${n > 1 ? `<td class="num"><button class="btn sm ghost" data-act="cham-dia" data-al="${al.id}">${fs.length >= n ? 'Presente' : 'Faltou'}</button></td>` : ''}
          <td class="num ${fr.pct != null && fr.pct < FREQ_MIN ? 'low' : ''}">${fr.faltas}${fr.aulas ? ` <small class="hint">(${fmtPct(fr.pct)})</small>` : ''}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }
  return `<div class="cham-topo">${nav}<b class="cham-data">${esc(dataExtenso(d))}</b></div>${corpo}${calendarioChamada(t)}`;
}
// Dias de aula do mês com a situação da chamada de cada um.
function calendarioChamada(t) {
  const C = S.cham, [y, m] = C.mes.split('-').map(Number), h = hoje(), ini = inicioAulas(t);
  const fimMes = new Date(y, m, 0).getDate(), dias = [];
  for (let k = 1; k <= fimMes; k++) { const d = `${C.mes}-${String(k).padStart(2, '0')}`; if (ehDiaDeAula(t, d)) dias.push(d); }
  let pend = 0;
  const chips = dias.map(d => {
    const r = registro(t, d), est = r ? (r.semAula ? 'sem' : 'feita') : (d > h || d < ini) ? 'futuro' : 'pendente';
    if (est === 'pendente') pend++;
    const tit = { sem: 'Sem aula', feita: 'Chamada feita', pendente: 'Chamada pendente', futuro: d > h ? 'Ainda não chegou' : 'Antes do início das aulas' }[est];
    return `<button class="cal-dia ${est}" data-act="cham-ir" data-d="${d}" title="${tit}" ${d === C.data ? 'aria-current="date"' : ''}><small>${DIAS_CURTO[deIso(d).getDay()]}</small>${Number(d.slice(8))}</button>`;
  }).join('');
  return `<div class="sheet stack cal-box">
    <div class="row between"><div class="row" style="gap:8px"><button class="btn sm" data-act="cham-mes" data-v="-1" aria-label="Mês anterior">◀</button><h3 style="margin:0;min-width:150px;text-align:center">${MESES[m - 1]} de ${y}</h3><button class="btn sm" data-act="cham-mes" data-v="1" aria-label="Próximo mês">▶</button></div>
      <span class="hint">${pend ? `<b class="low">${pend}</b> chamada(s) pendente(s) neste mês` : dias.length ? 'Nenhuma chamada pendente neste mês' : 'Sem dias de aula neste mês'}</span></div>
    ${dias.length ? `<div class="cal">${chips}</div>` : ''}
    <div class="row cal-legenda"><span class="cal-dia feita">✓</span> feita <span class="cal-dia pendente">!</span> pendente <span class="cal-dia sem">–</span> sem aula <span class="cal-dia futuro">·</span> ainda não chegou</div>
  </div>`;
}
function periodoRel(t) {
  const C = S.cham, h = hoje();
  const de = dataValida(C.de) ? C.de : inicioAulas(t), ate = dataValida(C.ate) ? C.ate : h;
  return de <= ate ? { de, ate } : { de: ate, ate: de };
}
function viewRelatorio(t, lista) {
  const { de, ate } = periodoRel(t), C = S.cham;
  const linhas = lista.map((al, i) => ({ al, i, fr: frequencia(t, al.id, de, ate) }));
  const base = linhas[0].fr, abaixo = linhas.filter(x => x.fr.pct != null && x.fr.pct < FREQ_MIN).length;
  const mes = hoje().slice(0, 7);
  return `<div class="row" style="margin-bottom:14px;align-items:flex-end">
      <label class="field"><span>De</span><input class="input" type="date" id="relDe" value="${de}"></label>
      <label class="field"><span>Até</span><input class="input" type="date" id="relAte" value="${ate}"></label>
      <button class="btn sm" data-act="rel-periodo" data-v="ano">Desde o início das aulas</button>
      <button class="btn sm" data-act="rel-periodo" data-v="mes">Este mês</button>
    </div>
    <div class="summary">
      <div class="sticky-note" style="--c: var(--tab0); --r: -1deg"><b>${base.aulas}</b><span>aulas dadas em ${base.dias} dia(s)</span></div>
      <div class="sticky-note" style="--c: var(--tab3); --r: .8deg"><b>${abaixo}</b><span>aluno(s) abaixo de ${FREQ_MIN}% de frequência</span></div>
    </div>
    ${base.aulas ? `<div class="row" style="margin:12px 0"><button class="btn primary" data-act="pdf-freq-turma">Baixar relatório da turma (PDF)</button></div>
    <div class="tbl-wrap"><table><thead><tr><th class="sticky-col">Nº · Aluno</th><th class="num">Faltas</th><th class="num">Frequência</th><th>Dias em que faltou</th><th></th></tr></thead><tbody>
      ${linhas.map(x => `<tr><td class="sticky-col"><span class="nchamada">${x.i + 1}</span> ${esc(x.al.nome)}</td>
        <td class="num total ${x.fr.faltas ? 'low' : ''}">${x.fr.faltas}</td>
        <td class="num"><span class="chip ${x.fr.pct == null ? 'info' : x.fr.pct < FREQ_MIN ? 'bad' : 'ok'}">${fmtPct(x.fr.pct)}</span></td>
        <td class="dias-falta">${x.fr.faltou.length ? esc(diasFaltou(x.fr)) : '<span class="hint">Nenhuma falta</span>'}</td>
        <td style="text-align:right"><button class="btn sm ghost" data-act="pdf-freq-aluno" data-id="${x.al.id}">PDF</button></td></tr>`).join('')}
    </tbody></table></div>
    <p class="hint">Frequência = aulas presentes ÷ aulas dadas no período. A lei exige pelo menos ${FREQ_MIN}% de frequência. Dias marcados como “sem aula” não contam.</p>`
    : `<div class="empty"><p class="big">Nenhuma chamada feita neste período.</p><button class="btn primary" data-act="cham-modo" data-v="fazer">Fazer chamada</button></div>`}`;
}
// Cria a chamada do dia na primeira marcação (todos presentes).
function garantirChamada(t, d) {
  t.chamadas = t.chamadas || {};
  if (!t.chamadas[d] || t.chamadas[d].semAula) t.chamadas[d] = { aulas: aulasNoDia(t, d) || 1, faltas: {} };
  t.chamadas[d].faltas = t.chamadas[d].faltas || {};
  return t.chamadas[d];
}

/* ----- Boletim ----- */
function viewBoletim(t) {
  const lista = alunosOrd(t);
  if (!lista.length) return `<h2>Boletim</h2><div class="empty"><p class="big">Adicione alunos para gerar boletins.</p></div>`;
  const turmaToda = S.bolModo === 'turma';
  const seg = `<div class="seg" role="group" aria-label="Boletim"><button data-act="bol-modo" data-v="aluno" aria-pressed="${!turmaToda}">De um aluno</button><button data-act="bol-modo" data-v="turma" aria-pressed="${turmaToda}">Da turma inteira</button></div>`;
  const topo = `<div class="row between"><div><h2>Boletim escolar</h2><p class="lead">${turmaToda ? 'Todos os alunos numa folha só: notas dos bimestres, faltas, frequência, médias e resultado final.' : 'Confira o boletim de um aluno e baixe em PDF para imprimir ou enviar aos responsáveis.'}</p></div>${seg}</div>`;
  if (turmaToda) return topo + viewMapa(t, lista);
  if (!lista.some(a => a.id === S.alunoBol)) S.alunoBol = lista[0].id;
  const al = lista.find(a => a.id === S.alunoBol), n = lista.indexOf(al) + 1;
  const bo = boletimAluno(t, al.id);
  return topo + `
    <div class="row" style="margin-bottom:18px">
      <label class="field" style="min-width:min(320px,100%)"><span>Aluno</span><select class="input" id="bolSel">${lista.map((a, i) => `<option value="${a.id}" ${a.id === al.id ? 'selected' : ''}>${i + 1}. ${esc(a.nome)}</option>`).join('')}</select></label>
      <button class="btn primary" data-act="pdf-um">Baixar boletim deste aluno (PDF)</button>
      <button class="btn" data-act="pdf-todos">Boletins de todos, um por página (PDF)</button>
    </div>
    <article class="boletim">
      <header>${brasaoTurma(t) ? `<img class="b-brasao" src="${brasaoTurma(t)}" alt="Brasão da escola">` : ''}<h4>Boletim Escolar</h4><div class="b-escola"><div>${esc(escolaTurma(t)) || 'Escola'}</div><div style="opacity:.8">${mesmaEscola(t.escola, P().escola) && P().cidade ? esc(P().cidade) + ' · ' : ''}Ano letivo ${esc(t.ano)}</div></div></header>
      <div class="b-body">
        <div class="b-info">
          <div><span>Aluno(a):</span> <b>${esc(al.nome)}</b></div><div><span>Nº de chamada:</span> <b>${n}</b>${al.matricula ? ` &nbsp; <span>Matrícula:</span> <b>${esc(al.matricula)}</b>` : ''}</div>
          <div><span>Turma:</span> <b>${esc(t.nome)}</b></div><div><span>Disciplina:</span> <b>${esc(t.disciplina)}</b></div>
          ${profTurma(t) ? `<div><span>Professor(a):</span> <b>${esc(profTurma(t))}</b></div>` : ''}
          ${freqBoletim(t, al.id) ? `<div><span>Frequência:</span> <b>${esc(freqBoletim(t, al.id))}</b></div>` : ''}        </div>
        ${!inativo(al) && metaPassar(t, bo) ? `<div class="meta-media ${metaPassar(t, bo).cls}"><b>${metaPassar(t, bo).exame ? 'Recuperação (exame final):' : 'Para passar por média:'}</b> ${esc(metaPassar(t, bo).longo)}</div>` : ''}
        <div class="tbl-wrap"><table><thead><tr>${BIMS.map(b => `<th class="num">${b}º bim</th>`).join('')}<th class="num">MA</th><th class="num">Exame</th><th class="num">MF</th><th>Situação</th></tr></thead><tbody><tr>
          ${bo.bims.map((v, k) => `<td class="num total ${v != null && v < t.mediaAprov && bo.fechado[k] ? 'low' : ''}">${fmt(v)}</td>`).join('')}<td class="num total ${bo.media != null && bo.media < t.mediaAprov ? 'low' : ''}"><b>${fmt(bo.media)}</b></td><td class="num total">${fmt(bo.exame)}</td><td class="num total ${bo.mf != null && bo.mf < t.mediaFinal ? 'low' : ''}">${fmt(bo.mf)}</td><td><span class="chip ${bo.situacao.cls}">${bo.situacao.txt}</span></td></tr></tbody></table></div>
        <div class="tbl-wrap"><table><thead><tr><th>Bim.</th><th>Atividade</th><th>Data</th><th class="num">${t.metodo === 'soma' ? 'Nota / vale' : 'Nota'}</th></tr></thead><tbody>
          ${t.atividades.length ? [...t.atividades].sort((a, b) => a.bimestre - b.bimestre || String(a.data).localeCompare(String(b.data))).map(a => { const v = t.notas?.[a.id]?.[al.id]; return `<tr><td>${a.bimestre}º</td><td>${esc(a.titulo)} <span style="color:#56607a">· ${esc(a.tipo)}</span></td><td>${fmtDate(a.data)}</td><td class="num">${fmt(v)}${t.metodo === 'soma' ? ' / ' + fmt(a.valor) : ''}</td></tr>`; }).join('') : '<tr><td colspan="4">Nenhuma atividade lançada.</td></tr>'}
        </tbody></table></div>
        <p style="margin:0;font-size:12px;color:#56607a">${regrasTexto(t)}</p>
        <div class="sign"><div>Professor(a)</div><div>Coordenação</div><div>Responsável</div></div>
      </div>
    </article>`;
}

// Faltas do ano para o boletim (só aparece quando a turma já tem chamadas).
function freqBoletim(t, alId) {
  const fr = frequencia(t, alId, inicioAulas(t), null);
  return fr.aulas ? `${fmtPct(fr.pct)} · ${fr.faltas} falta(s) em ${nAulas(fr.aulas)}` : '';
}
// Linha do boletim da turma: o que vai em cada coluna.
function linhaMapa(t, al) {
  const b = boletimAluno(t, al.id), fr = frequencia(t, al.id, inicioAulas(t), null);
  // Média parcial: só os bimestres fechados (todas as notas lançadas), para um bimestre pela metade não puxar a média para baixo.
  // Se nenhum bimestre fechou ainda, vale a média do que já foi lançado.
  const fech = b.bims.filter((v, k) => b.fechado[k] && v != null);
  const parcial = !b.completo && b.media != null, m = b.completo || !fech.length ? b.media : r1(fech.reduce((x, v) => x + v, 0) / fech.length);
  // Previsão durante o ano: a média dos bimestres já lançados decide para onde o aluno caminha.
  const rumo = m == null ? null : m >= t.mediaAprov ? 'promovido' : m >= t.mediaExame ? 'exame' : 'retido';
  // Quanto falta tirar, em média, em cada bimestre ainda não fechado para chegar à média anual.
  const restam = b.fechado.filter(x => !x).length, precisa = restam ? r1((t.mediaAprov * 4 - b.pontos) / restam) : null;
  // Nota mínima no exame final para chegar à média final: (MA × 2 + exame) ÷ 3 ≥ média final.
  const notaExame = m == null ? null : notaNoExame(t, m);
  let res, exame = '–', mf = '–';
  if (inativo(al)) res = { cls: 'saiu', txt: STATUS[al.status] };
  else if (m == null) res = { cls: 'info', txt: 'Matriculado(a) · sem notas' };
  else if (b.completo) {
    res = b.situacao;
    if (b.exame != null) { exame = fmt(b.exame); mf = fmt(b.mf); }
    else if (b.emExame) exame = notaExame <= 10 ? `(${fmt(notaExame)})` : '–';
    else mf = fmt(m); // sem exame, a média final é a própria média anual
  } else if (b.aprovadoAntes) { res = { cls: 'ok', txt: 'Aprovado(a) por média' }; mf = fmt(m) + '*'; }
  else {
    res = { promovido: { cls: 'ok', txt: 'Previsão: promovido(a)' }, exame: { cls: 'warn', txt: 'Previsão: exame final' }, retido: { cls: 'bad', txt: 'Previsão: retido(a)' } }[rumo];
    if (rumo === 'exame') exame = notaExame <= 10 ? `(${fmt(notaExame)})` : '–';
    else mf = fmt(m) + '*';
  }
  return {
    b, fr, res, saiu: inativo(al), parcial, meta: inativo(al) ? null : metaPassar(t, b),
    bims: b.bims.map(v => v == null ? '' : fmt(v)),
    faltas: fr.aulas ? String(fr.faltas) : '–', freq: fr.aulas ? fmtPct(fr.pct) : '–', freqBaixa: fr.pct != null && fr.pct < FREQ_MIN,
    ma: m == null ? '–' : fmt(m) + (parcial ? '*' : ''), exame, mf
  };
}
// Quanto o aluno precisa tirar no(s) bimestre(s) que faltam para passar por média (MA ≥ média de promoção).
// Conta só os bimestres fechados; os que ainda têm atividade sem nota entram como "faltando".
function metaMedia(t, b) {
  if (b.completo) return null;
  if (b.aprovadoAntes) return { cls: 'ok', curto: 'Já garantiu', longo: `Já garantiu a média anual: mesmo com zero no que falta, fica com ${fmt(t.mediaAprov)} ou mais.` };
  const faltam = BIMS.filter((x, k) => !b.fechado[k]);
  const need = r1((t.mediaAprov * 4 - b.pontos) / faltam.length);
  const onde = faltam.length === 1 ? `no ${faltam[0]}º` : faltam.length === 2 ? `no ${faltam[0]}º e no ${faltam[1]}º` : 'em cada bim.';
  const ondeLongo = faltam.length === 1 ? `no ${faltam[0]}º bimestre` : faltam.length === 2 ? `no ${faltam[0]}º e no ${faltam[1]}º bimestres` : `em cada um dos ${faltam.length} bimestres que faltam`;
  if (need > 10) return { cls: 'bad', curto: 'Não alcança', longo: `Mesmo tirando 10 ${ondeLongo}, não chega a ${fmt(t.mediaAprov)}. Vai para o exame final, se a média anual ficar a partir de ${fmt(t.mediaExame)}.` };
  return { cls: need > t.mediaAprov ? 'warn' : 'ok', val: need, curto: `${fmt(need)} ${onde}`, longo: `Precisa tirar ${fmt(need)} ${ondeLongo} para passar por média (${fmt(t.mediaAprov)}).` };
}
// Ano fechado e aluno em recuperação (exame final): nota mínima no exame para ser promovido.
// MF = (MA × 2 + exame) ÷ 3 ≥ média final  →  exame ≥ média final × 3 − MA × 2.
function notaNoExame(t, media) {
  return Math.max(0, Math.ceil(Math.round((t.mediaFinal * 3 - media * 2) * 1e6) / 1e5) / 10);
}
function metaExame(t, b) {
  if (!b.completo || !b.emExame || b.exame != null) return null;
  const need = notaNoExame(t, b.media);
  if (need > 10) return { cls: 'bad', exame: true, curto: 'Não alcança', longo: `Mesmo tirando 10 no exame final, a média final não chega a ${fmt(t.mediaFinal)}.` };
  return { cls: 'warn', exame: true, val: need, curto: `${fmt(need)} no exame`, longo: `Ficou para a recuperação (exame final). Precisa tirar ${fmt(need)} no exame para ser promovido(a): MF = (MA ${fmt(b.media)} × 2 + exame) ÷ 3 ≥ ${fmt(t.mediaFinal)}.` };
}
// O que falta para passar: nos bimestres durante o ano, ou no exame final depois do 4º bimestre.
const metaPassar = (t, b) => metaMedia(t, b) || metaExame(t, b);
// Legenda das previsões do boletim da turma.
const legendaMapa = t => `* Parcial: média dos bimestres já fechados (com todas as notas lançadas). “Precisa p/ passar” = nota que o aluno ainda precisa tirar no(s) bimestre(s) que faltam para passar por média (${fmt(t.mediaAprov)}) ou, com o ano fechado, no exame final (recuperação) para ser promovido. Exame entre parênteses = nota mínima no exame final para ser promovido.`;
// Número de um texto como "6,2*" ou "(4,5)".
const numTxt = v => parseNum(String(v).replace(/[^\d,]/g, ''));
function viewMapa(t, lista) {
  const linhas = lista.map(al => ({ al, ...linhaMapa(t, al) }));
  const baixa = (v, lim) => v !== '' && v !== '–' && !/^\(/.test(v) && numTxt(v) < lim ? 'low' : '';
  return `<div class="row" style="margin-bottom:14px"><button class="btn primary" data-act="pdf-mapa">Baixar boletim da turma (PDF)</button>
      <span class="hint">Sai em folha deitada (paisagem), pronta para imprimir e assinar.</span></div>
    <article class="mapa">
      <div class="mapa-cab">
        ${brasaoTurma(t) ? `<img src="${brasaoTurma(t)}" alt="Brasão da escola">` : ''}
        <dl>
          <div><dt>Escola</dt><dd>${esc(escolaTurma(t)) || '–'}</dd></div><div><dt>Professor(a)</dt><dd>${esc(profTurma(t)) || '–'}</dd></div>
          <div><dt>Componente</dt><dd>${esc(t.disciplina)}</dd></div><div><dt>Turma</dt><dd>${esc(t.nome)}</dd></div>
          <div><dt>Ano</dt><dd>${esc(t.ano)}</dd></div><div><dt>Turno</dt><dd>${esc(t.turno) || '–'}</dd></div>
        </dl>
      </div>
      <div class="tbl-wrap"><table class="mapa-tbl"><thead>
        <tr><th rowspan="2" class="num">Nº</th><th rowspan="2">Estudante</th><th colspan="4" class="num">Notas dos bimestres</th><th rowspan="2" class="num">Faltas</th><th rowspan="2" class="num">Frequência</th><th rowspan="2" class="num">Média anual</th><th rowspan="2" class="num">Exame final</th><th rowspan="2" class="num">Média final</th><th rowspan="2" class="num">Precisa p/ passar</th><th rowspan="2">Resultado final</th></tr>
        <tr>${BIMS.map(b => `<th class="num">${b}º bim</th>`).join('')}</tr>
      </thead><tbody>
      ${linhas.map((x, i) => `<tr class="${x.saiu ? 'inativo' : ''}"><td class="num">${i + 1}</td><td class="al-nome">${esc(x.al.nome)}</td>
        ${x.bims.map((v, k) => `<td class="num ${x.saiu || !x.b.fechado[k] ? '' : baixa(v, t.mediaAprov)}" ${x.b.fechado[k] || v === '' ? '' : 'title="Bimestre ainda com atividade sem nota"'}>${v}</td>`).join('')}
        <td class="num">${x.faltas}</td><td class="num ${x.freqBaixa && !x.saiu ? 'low' : ''}">${x.freq}</td>
        <td class="num ${x.saiu ? '' : baixa(x.ma, t.mediaAprov)}"><b>${x.ma}</b></td><td class="num">${x.exame}</td><td class="num ${x.saiu ? '' : baixa(x.mf, t.mediaFinal)}">${x.mf}</td>
        <td class="num">${x.meta ? `<span class="res ${x.meta.cls}" title="${esc(x.meta.longo)}">${esc(x.meta.curto)}</span>` : '–'}</td>
        <td><span class="res ${x.res.cls}">${esc(x.res.txt)}</span></td></tr>`).join('')}
      </tbody></table></div>
      <p class="hint" style="margin:8px 0 0">${regrasTexto(t)} · Frequência mínima: ${FREQ_MIN}%.</p>
      ${linhas.some(x => x.parcial && !x.saiu) ? `<p class="hint" style="margin:4px 0 0">${legendaMapa(t)}</p>` : ''}
      <div class="sign"><div>Coordenador(a) Pedagógico(a)</div><div>Professor(a)</div><div>Secretário(a) Escolar</div></div>
    </article>`;
}
// Boletim da turma em folha deitada, no estilo do mapa de notas da secretaria.
async function pdfMapa(t, nomeArq) {
  const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  const cab = await cabecalhoPDF(t), lista = alunosOrd(t), W = 297, H = 210, M = 10, CW = W - 2 * M;
  const linhas = lista.map(al => ({ al, ...linhaMapa(t, al) }));
  const cw = [8, 68, 12, 12, 12, 12, 13, 21, 16, 16, 16, 30]; cw.push(CW - cw.reduce((s, x) => s + x, 0));
  const xs = cw.reduce((a, w) => (a.push(a[a.length - 1] + w), a), [M]);
  const RH = 5, azul = [31, 42, 68], cinza = [86, 96, 122], linha = [201, 212, 227];
  const topo = () => {
    topoPDF(pdf, t, cab, 'BOLETIM DA TURMA', W);
    // Dados da turma em duas linhas, como no mapa da secretaria.
    const campos = [[['Componente', t.disciplina], ['Turma', t.nome], ['Turno', t.turno || '–']], [['Professor(a)', profTurma(t) || '–'], ['Ano', String(t.ano)], ['Alunos', String(lista.filter(a => !inativo(a)).length) + ' matriculado(s)']]];
    pdf.setFontSize(9);
    campos.forEach((l, r) => l.forEach(([k, v], c) => {
      const x = M + [0, 125, 215][c], y = 40 + r * 5;
      pdf.setFont('helvetica', 'normal'); pdf.setTextColor(...cinza); pdf.text(k + ':', x, y);
      pdf.setFont('helvetica', 'bold'); pdf.setTextColor(...azul); pdf.text(pdf.splitTextToSize(String(v), (c === 0 ? 120 : c === 1 ? 88 : 60) - 24)[0], x + 22, y);
    }));
  };
  const cabTabela = y => {
    pdf.setFillColor(238, 243, 249); pdf.rect(M, y, CW, 10, 'F');
    pdf.setDrawColor(...linha); pdf.setLineWidth(0.25); pdf.rect(M, y, CW, 10);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.5); pdf.setTextColor(...cinza);
    const nomes = ['Nº', 'ESTUDANTE', '', '', '', '', 'FALTAS', 'FREQUÊNCIA', 'MÉDIA ANUAL', 'EXAME FINAL', 'MÉDIA FINAL', 'PRECISA P/ PASSAR', 'RESULTADO FINAL'];
    nomes.forEach((h, i) => { if (!h) return; pdf.text(pdf.splitTextToSize(h, cw[i] - 2), xs[i] + cw[i] / 2, y + (h.length > 10 && cw[i] < 20 ? 4 : 6), { align: 'center' }); });
    pdf.text('NOTAS DOS BIMESTRES', xs[2] + 24, y + 4, { align: 'center' });
    pdf.line(xs[2], y + 5, xs[6], y + 5);
    BIMS.forEach((b, k) => pdf.text(b + 'º bim', xs[2 + k] + 6, y + 8.8, { align: 'center' }));
    xs.slice(1, -1).forEach((x, i) => { const j = i + 1; pdf.line(x, j >= 3 && j <= 5 ? y + 5 : y, x, y + 10); });
    return y + 10;
  };
  topo(); let y = cabTabela(48);
  const vermelho = [179, 38, 30], verde = [31, 122, 77], azulInfo = [43, 89, 195];
  linhas.forEach((x, i) => {
    if (y + RH > H - 22) { pdf.addPage(); topo(); y = cabTabela(48); }
    if (i % 2) { pdf.setFillColor(247, 249, 252); pdf.rect(M, y, CW, RH, 'F'); }
    const vals = [String(i + 1), x.al.nome, ...x.bims, x.faltas, x.freq, x.ma, x.exame, x.mf, x.meta ? x.meta.curto : '–', x.res.txt.toUpperCase()];
    const limites = [null, null, t.mediaAprov, t.mediaAprov, t.mediaAprov, t.mediaAprov, null, null, t.mediaAprov, null, t.mediaFinal];
    pdf.setFontSize(8);
    vals.forEach((v, c) => {
      let cor = x.saiu ? cinza : azul;
      const aberto = c >= 2 && c <= 5 && !x.b.fechado[c - 2]; // bimestre com atividade ainda sem nota
      if (!x.saiu && !aberto && limites[c] != null && v !== '' && v !== '–' && !/^\(/.test(v) && numTxt(v) < limites[c]) cor = vermelho;
      if (!x.saiu && c === 7 && x.freqBaixa) cor = vermelho;
      if (!x.saiu && c === 11 && x.meta) cor = { ok: verde, bad: vermelho, warn: [138, 90, 0] }[x.meta.cls];
      if (!x.saiu && c === 12) cor = { ok: verde, bad: vermelho, warn: [138, 90, 0] }[x.res.cls] || azulInfo;
      pdf.setFont('helvetica', c === 8 || c >= 11 ? 'bold' : 'normal'); pdf.setTextColor(...cor); pdf.setFontSize(c === 12 ? 7 : 8);
      const txt = pdf.splitTextToSize(String(v), cw[c] - 2)[0];
      if (c === 1) pdf.text(txt, xs[c] + 1.5, y + 3.6); else pdf.text(txt, xs[c] + cw[c] / 2, y + 3.6, { align: 'center' });
    });
    pdf.setDrawColor(...linha); pdf.setLineWidth(0.2); pdf.rect(M, y, CW, RH); xs.slice(1, -1).forEach(xx => pdf.line(xx, y, xx, y + RH));
    // Aluno que deixou a turma: a linha fica riscada, como no mapa da secretaria.
    if (x.saiu) { pdf.setDrawColor(...cinza); pdf.setLineWidth(0.3); pdf.line(M + 1, y + RH / 2, M + CW - 1, y + RH / 2); }
    y += RH;
  });
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.5); pdf.setTextColor(...cinza);
  pdf.text(regrasTexto(t).replace(/≥/g, '>=') + ` · Frequência mínima: ${FREQ_MIN}%.`, M, y + 4.5);
  if (linhas.some(x => x.parcial && !x.saiu)) { const lg = pdf.splitTextToSize(legendaMapa(t), CW); pdf.text(lg, M, y + 8.5); y += 3.5 * lg.length; }
  let ys = Math.max(y + 18, H - 12);
  if (ys > H - 6) { pdf.addPage(); topo(); ys = 80; }
  const sw = (CW - 40) / 3;
  ['Coordenador(a) Pedagógico(a)', 'Professor(a)', 'Secretário(a) Escolar'].forEach((s, i) => { const sx = M + i * (sw + 20); pdf.setDrawColor(...cinza); pdf.setLineWidth(0.3); pdf.line(sx, ys, sx + sw, ys); pdf.setFontSize(8.5); pdf.text(s, sx + sw / 2, ys + 4, { align: 'center' }); });
  await salvarPDF(pdf, nomeArq, 'Boletim da turma salvo. Ele abre agora para você imprimir.');
}
const regrasTexto = t => `MA = (1º+2º+3º+4º) ÷ 4 · Promoção: MA ≥ ${fmt(t.mediaAprov)} · Exame final: MA de ${fmt(t.mediaExame)} a ${fmt(t.mediaAprov - 0.1)} · MF = (MA×2 + exame) ÷ 3, promoção com MF ≥ ${fmt(t.mediaFinal)}`;

/* ---------- PDF ---------- */
// Cores e brasão da escola no cabeçalho dos PDFs.
async function cabecalhoPDF(t) {
  const c = corTema(), v = c ? variaveisTema(c.principal, c.destaque).claro : null;
  const cab = { topo: hexRgb(v ? v['--bol-topo'] : '#2e4a3f'), faixa: hexRgb(v ? v['--bol-faixa'] : '#8a5a33'), brasao: null };
  const src = brasaoTurma(t);
  if (src) { try { const img = await carregarImg(src); cab.brasao = { src, fmt: /^data:image\/png/.test(src) ? 'PNG' : 'JPEG', prop: img.naturalWidth / img.naturalHeight }; } catch (_) { /* sem brasão */ } }
  return cab;
}
async function salvarPDF(pdf, nomeArq, msg) {
  try {
    const r = await API.salvarArquivo(nomeArq, new Uint8Array(pdf.output('arraybuffer')), true);
    if (r.ok) toast(r.mensagem || msg);
  } catch (e) { toast('Não foi possível salvar o PDF. Escolha outra pasta.'); }
}
async function gerarPDF(t, alunos, nomeArq) {
  const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  const lista = alunosOrd(t), cab = await cabecalhoPDF(t);
  alunos.forEach((al, k) => { if (k) pdf.addPage(); desenharBoletim(pdf, t, al, lista.indexOf(al) + 1, cab); });
  await salvarPDF(pdf, nomeArq, 'Boletim salvo. Ele abre agora para você imprimir.');
}
// Faixa colorida do topo, com brasão, título, escola e ano letivo.
function topoPDF(pdf, t, cab, titulo, W = 210) {
  const M = W > 210 ? 10 : 16;
  pdf.setFillColor(...cab.topo); pdf.rect(0, 0, W, 30, 'F');
  pdf.setFillColor(...cab.faixa); pdf.rect(0, 30, W, 3, 'F');
  let xt = M;
  if (cab.brasao) {
    // Brasão num quadro branco à esquerda, sem distorcer.
    const H = 22, w = Math.min(30, H * cab.brasao.prop), h = w / cab.brasao.prop;
    pdf.setFillColor(255, 255, 255); pdf.roundedRect(M - 2, 4, w + 4, H + 4, 2, 2, 'F');
    try { pdf.addImage(cab.brasao.src, cab.brasao.fmt, M, 6 + (H - h) / 2, w, h); xt = M + w + 7; } catch (_) { /* imagem inválida */ }
  }
  pdf.setTextColor(242, 245, 239); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(18); pdf.text(titulo, xt, 15);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10);
  const cid = mesmaEscola(t.escola, P().escola) && P().cidade ? ' · ' + P().cidade : '';
  pdf.text(pdf.splitTextToSize((escolaTurma(t) || 'Escola') + cid, W - M - xt - 48)[0], xt, 23);
  pdf.text('Ano letivo ' + t.ano, W - M, 15, { align: 'right' }); pdf.text('Emitido em ' + new Date().toLocaleDateString('pt-BR'), W - M, 23, { align: 'right' });
  pdf.setTextColor(31, 42, 68);
}
function desenharBoletim(pdf, t, al, num, cab) {
  const W = 210, M = 16, CW = W - 2 * M; let y;
  const bo = boletimAluno(t, al.id);
  topoPDF(pdf, t, cab, 'BOLETIM ESCOLAR'); y = 44;
  const info = [['Aluno(a)', al.nome], ['Nº de chamada', String(num) + (al.matricula ? '     Matrícula: ' + al.matricula : '')], ['Turma', t.nome], ['Disciplina', t.disciplina]];
  if (profTurma(t)) info.push(['Professor(a)', profTurma(t)]);
  if (freqBoletim(t, al.id)) info.push(['Frequência', freqBoletim(t, al.id)]);
  const meta = inativo(al) ? null : metaPassar(t, bo);
  if (meta && meta.exame) info.push(['Para passar', meta.val != null ? `precisa de ${fmt(meta.val)} no exame final (recuperação)` : 'não alcança a média final nem com 10 no exame']);
  else if (meta) info.push(['Para passar', meta.val != null ? `precisa de ${fmt(meta.val)} ${meta.curto.replace(/^[\d,]+ /, '')}${/bim\.$/.test(meta.curto) ? '' : ' bimestre'}` : meta.curto === 'Já garantiu' ? 'já garantiu a média anual' : 'não alcança a média só com os bimestres (exame final)']);  pdf.setDrawColor(201, 212, 227); pdf.setLineWidth(0.3); pdf.roundedRect(M, y - 6, CW, info.length * 6.5 + 4, 2, 2);
  info.forEach(([k, v], i) => { pdf.setFont('helvetica', 'normal'); pdf.setTextColor(86, 96, 122); pdf.text(k + ':', M + 4, y + i * 6.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(31, 42, 68); pdf.text(String(v), M + 34, y + i * 6.5); });
  y += info.length * 6.5 + 8;
  // quadro de notas
  const cols = ['1º bim', '2º bim', '3º bim', '4º bim', 'MA', 'Exame', 'MF', 'Situação'];
  const cw = [17, 17, 17, 17, 17, 17, 17, CW - 119];
  const sit = bo.situacao.txt.replace('·', '-');
  pdf.setFillColor(238, 243, 249); pdf.rect(M, y, CW, 8, 'F');
  let x = M; pdf.setFontSize(8.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(86, 96, 122);
  cols.forEach((c, i) => { pdf.text(c.toUpperCase(), x + (i < 7 ? cw[i] / 2 : 3), y + 5.5, { align: i < 7 ? 'center' : 'left' }); x += cw[i]; });
  y += 8; x = M; pdf.setFontSize(12);
  const vals = [...bo.bims, bo.media, bo.exame, bo.mf];
  const limites = [t.mediaAprov, t.mediaAprov, t.mediaAprov, t.mediaAprov, t.mediaAprov, null, t.mediaFinal];
  vals.forEach((v, i) => { pdf.setTextColor(...(v != null && limites[i] != null && v < limites[i] && !(i < 4 && !bo.fechado[i]) ? [179, 38, 30] : [31, 42, 68])); pdf.text(fmt(v), x + cw[i] / 2, y + 7.5, { align: 'center' }); x += cw[i]; });
  const sc = { ok: [31, 122, 77], warn: [138, 90, 0], bad: [179, 38, 30], info: [43, 89, 195] }[bo.situacao.cls];
  pdf.setFontSize(10); pdf.setTextColor(...sc); pdf.text(pdf.splitTextToSize(sit, cw[7] - 4)[0], x + 3, y + 7.5);
  pdf.setDrawColor(201, 212, 227); pdf.rect(M, y - 8, CW, 19);
  y += 20;
  // atividades
  pdf.setTextColor(31, 42, 68); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11); pdf.text('Atividades avaliativas', M, y); y += 4;
  const ac = [14, CW - 64, 24, 26];
  const hdr = ['Bim.', 'Atividade', 'Data', t.metodo === 'soma' ? 'Nota / vale' : 'Nota'];
  const drawHdr = () => { pdf.setFillColor(238, 243, 249); pdf.rect(M, y, CW, 7, 'F'); let xx = M; pdf.setFontSize(8.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(86, 96, 122); hdr.forEach((h, i) => { pdf.text(h.toUpperCase(), xx + 2, y + 4.8); xx += ac[i]; }); y += 7; };
  drawHdr();
  const ats = [...t.atividades].sort((a, b) => a.bimestre - b.bimestre || String(a.data).localeCompare(String(b.data)));
  pdf.setFontSize(9.5);
  if (!ats.length) { pdf.setFont('helvetica', 'normal'); pdf.text('Nenhuma atividade lançada.', M + 2, y + 5); y += 7; }
  ats.forEach(a => {
    if (y > 262) { pdf.addPage(); y = 20; drawHdr(); pdf.setFontSize(9.5); }
    const v = t.notas?.[a.id]?.[al.id];
    let xx = M; pdf.setFont('helvetica', 'normal'); pdf.setTextColor(31, 42, 68);
    const tit = pdf.splitTextToSize(a.titulo + ' (' + a.tipo + ')', ac[1] - 4)[0];
    [a.bimestre + 'º', tit, fmtDate(a.data), fmt(v) + (t.metodo === 'soma' ? ' / ' + fmt(a.valor) : '')].forEach((c, i) => { pdf.text(c, xx + 2, y + 5); xx += ac[i]; });
    pdf.setDrawColor(225, 232, 241); pdf.line(M, y + 7, M + CW, y + 7); y += 7;
  });
  y = Math.max(y + 10, 250);
  if (y > 270) { pdf.addPage(); y = 40; }
  pdf.setFontSize(8.5); pdf.setTextColor(86, 96, 122);
  // A fonte padrão do PDF não tem o sinal ≥: no boletim impresso ele vira ">=".
  const regras = pdf.splitTextToSize(regrasTexto(t).replace(/≥/g, '>='), CW);
  pdf.text(regras, M, y);
  y += 4 * regras.length + 14; const sw = (CW - 20) / 3;
  ['Professor(a)', 'Coordenação', 'Responsável'].forEach((s, i) => { const sx = M + i * (sw + 10); pdf.setDrawColor(86, 96, 122); pdf.line(sx, y, sx + sw, y); pdf.text(s, sx + sw / 2, y + 4.5, { align: 'center' }); });
}
// Relatório de frequência: da turma inteira (al = null) ou de um aluno, com os dias das faltas.
async function pdfFrequencia(t, al, per, nomeArq) {
  const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  const cab = await cabecalhoPDF(t), lista = alunosOrd(t);
  const W = 210, M = 16, CW = W - 2 * M;
  topoPDF(pdf, t, cab, al ? 'RELATÓRIO DE FALTAS' : 'FREQUÊNCIA DA TURMA');
  let y = 44;
  const fr0 = frequencia(t, (al || lista[0]).id, per.de, per.ate);
  const info = al ? [['Aluno(a)', al.nome], ['Nº de chamada', String(lista.indexOf(al) + 1) + (al.matricula ? '     Matrícula: ' + al.matricula : '')]] : [];
  info.push(['Turma', t.nome + ' · ' + t.disciplina]);
  if (profTurma(t)) info.push(['Professor(a)', profTurma(t)]);
  info.push(['Período', `${fmtDate(per.de)} a ${fmtDate(per.ate)} · ${nAulas(fr0.aulas)} em ${fr0.dias} dia(s)`]);
  pdf.setFontSize(10); pdf.setDrawColor(201, 212, 227); pdf.setLineWidth(0.3); pdf.roundedRect(M, y - 6, CW, info.length * 6.5 + 4, 2, 2);
  info.forEach(([k, v], i) => { pdf.setFont('helvetica', 'normal'); pdf.setTextColor(86, 96, 122); pdf.text(k + ':', M + 4, y + i * 6.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(31, 42, 68); pdf.text(String(v), M + 34, y + i * 6.5); });
  y += info.length * 6.5 + 8;
  const cor = p => p == null ? [43, 89, 195] : p < FREQ_MIN ? [179, 38, 30] : [31, 122, 77];
  if (al) {
    const fr = frequencia(t, al.id, per.de, per.ate);
    pdf.setFillColor(238, 243, 249); pdf.roundedRect(M, y, CW, 18, 2, 2, 'F');
    [['AULAS DADAS', String(fr.aulas)], ['FALTAS', String(fr.faltas)], ['FREQUÊNCIA', fmtPct(fr.pct)]].forEach(([k, v], i) => {
      const x = M + CW / 6 + i * CW / 3;
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5); pdf.setTextColor(86, 96, 122); pdf.text(k, x, y + 6, { align: 'center' });
      pdf.setFontSize(14); pdf.setTextColor(...(i === 2 ? cor(fr.pct) : [31, 42, 68])); pdf.text(v, x, y + 14, { align: 'center' });
    });
    y += 28;
    pdf.setTextColor(31, 42, 68); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11); pdf.text('Dias em que faltou', M, y); y += 4;
    const ac = [34, 50, CW - 84];
    const hdr = () => { pdf.setFillColor(238, 243, 249); pdf.rect(M, y, CW, 7, 'F'); let x = M; pdf.setFontSize(8.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(86, 96, 122); ['DATA', 'DIA DA SEMANA', 'FALTAS NO DIA'].forEach((h, i) => { pdf.text(h, x + 2, y + 4.8); x += ac[i]; }); y += 7; };
    hdr(); pdf.setFontSize(10);
    if (!fr.faltou.length) { pdf.setFont('helvetica', 'normal'); pdf.setTextColor(31, 42, 68); pdf.text('Nenhuma falta neste período.', M + 2, y + 5); y += 7; }
    fr.faltou.forEach(x => {
      if (y > 270) { pdf.addPage(); y = 20; hdr(); pdf.setFontSize(10); }
      let xx = M; pdf.setFont('helvetica', 'normal'); pdf.setTextColor(31, 42, 68);
      const dia = DIAS[deIso(x.data).getDay()];
      [fmtDate(x.data), dia.charAt(0).toUpperCase() + dia.slice(1), x.aulas > 1 ? `${x.f} de ${x.aulas} aulas` : '1 aula'].forEach((c, i) => { pdf.text(c, xx + 2, y + 5); xx += ac[i]; });
      pdf.setDrawColor(225, 232, 241); pdf.line(M, y + 7, M + CW, y + 7); y += 7;
    });
  } else {
    const ac = [12, 70, 16, 22, CW - 120];
    const hdr = () => { pdf.setFillColor(238, 243, 249); pdf.rect(M, y, CW, 7, 'F'); let x = M; pdf.setFontSize(8.5); pdf.setFont('helvetica', 'bold'); pdf.setTextColor(86, 96, 122); ['Nº', 'ALUNO(A)', 'FALTAS', 'FREQ.', 'DIAS EM QUE FALTOU'].forEach((h, i) => { pdf.text(h, x + 2, y + 4.8); x += ac[i]; }); y += 7; };
    hdr();
    lista.forEach((a, i) => {
      const fr = frequencia(t, a.id, per.de, per.ate);
      pdf.setFontSize(9);
      const dias = pdf.splitTextToSize(fr.faltou.length ? diasFaltou(fr) : '–', ac[4] - 4), h = Math.max(7, dias.length * 4 + 3);
      if (y + h > 280) { pdf.addPage(); y = 20; hdr(); pdf.setFontSize(9); }
      let xx = M; pdf.setFont('helvetica', 'normal'); pdf.setTextColor(31, 42, 68);
      pdf.text(String(i + 1), xx + 2, y + 5); xx += ac[0];
      pdf.text(pdf.splitTextToSize(a.nome, ac[1] - 4)[0], xx + 2, y + 5); xx += ac[1];
      pdf.setFont('helvetica', 'bold'); pdf.text(String(fr.faltas), xx + 2, y + 5); xx += ac[2];
      pdf.setTextColor(...cor(fr.pct)); pdf.text(fmtPct(fr.pct), xx + 2, y + 5); xx += ac[3];
      pdf.setFont('helvetica', 'normal'); pdf.setTextColor(31, 42, 68); pdf.text(dias, xx + 2, y + 5);
      pdf.setDrawColor(225, 232, 241); pdf.line(M, y + h, M + CW, y + h); y += h;
    });
  }
  y += 8; if (y > 262) { pdf.addPage(); y = 30; }
  pdf.setFontSize(8.5); pdf.setFont('helvetica', 'normal'); pdf.setTextColor(86, 96, 122);
  pdf.text(pdf.splitTextToSize(`Frequência = aulas presentes ÷ aulas dadas no período. Mínimo exigido: ${FREQ_MIN}%. Dias sem aula não contam.`, CW), M, y);
  y += 22; const sw = (CW - 20) / 3;
  ['Professor(a)', 'Coordenação', 'Responsável'].forEach((s, i) => { const sx = M + i * (sw + 10); pdf.setDrawColor(86, 96, 122); pdf.line(sx, y, sx + sw, y); pdf.text(s, sx + sw / 2, y + 4.5, { align: 'center' }); });
  await salvarPDF(pdf, nomeArq, 'Relatório salvo. Ele abre agora para você imprimir.');
}
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

/* ---------- modal ---------- */
function openModal(html) { $('#modalRoot').innerHTML = `<div class="modal-bg" data-act="fechar-bg"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`; const f = $('#modalRoot input, #modalRoot button.btn.primary, #modalRoot button'); if (f) f.focus(); }
function closeModal() {
  $('#modalRoot').innerHTML = '';
  // Fechou o perfil sem salvar: volta as cores que estavam antes da prévia.
  if (rascunho) { rascunho = null; aplicarTema(); }
}
function confirmar(titulo, texto, rotulo, onOk) {
  openModal(`<h3>${esc(titulo)}</h3><p>${esc(texto)}</p><div class="row" style="justify-content:flex-end"><button class="btn ghost" data-act="fechar">Cancelar</button><button class="btn danger" id="okBtn">${esc(rotulo)}</button></div>`);
  $('#okBtn').addEventListener('click', () => { closeModal(); onOk(); });
}

/* ---------- turma de exemplo ---------- */
function turmaExemplo() {
  const nomes = ['Ana Beatriz Souza', 'Bruno Henrique Lima', 'Carla Oliveira Nunes', 'Davi Santos Rocha', 'Eduarda Martins', 'Felipe Araújo Dias', 'Gabriela Costa Pinto', 'Heitor Ribeiro', 'Isabela Ferreira Gomes', 'João Pedro Alves', 'Larissa Mendes', 'Miguel Barbosa Cruz'];
  const nivel = [0.92, 0.55, 0.78, 0.38, 0.85, 0.66, 0.97, 0.47, 0.72, 0.61, 0.88, 0.33];
  const ano = String(new Date().getFullYear());
  const t = { id: newId(), criadoEm: Date.now(), exemplo: true, nome: '7º Ano B (exemplo)', disciplina: 'Matemática', ano, escola: 'Escola Municipal Monteiro Lobato', professor: 'Prof.ª Helena Duarte', metodo: 'soma', mediaAprov: 6, mediaExame: 2.5, mediaFinal: 5, alunos: [], atividades: [], notas: {} };
  t.alunos = nomes.map((n, i) => ({ id: newId() + i, nome: n, matricula: String(Number(ano) * 1000 + i + 1) }));
  const plano = [['Lista de exercícios', 'Lista de exercícios', 2], ['Trabalho em grupo', 'Trabalho', 3], ['Prova bimestral', 'Prova', 5]];
  const temas = { 1: 'números inteiros', 2: 'frações', 3: 'equações', 4: 'geometria' };
  const meses = { 1: '03', 2: '05', 3: '08', 4: '10' };
  let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  BIMS.forEach(b => plano.forEach(([tit, tipo, val], j) => {
    const a = { id: newId() + b + j, titulo: tit + ' · ' + temas[b], tipo, bimestre: b, valor: val, data: `${ano}-${meses[b]}-${String(8 + j * 8).padStart(2, '0')}` };
    t.atividades.push(a);
    if (b === 4 && j === 2) return; // prova do 4º bimestre ainda não aplicada
    t.notas[a.id] = {};
    t.alunos.forEach((al, i) => { const p = Math.max(0, Math.min(1, nivel[i] + (rnd() - 0.5) * 0.3)); t.notas[a.id][al.id] = Math.round(p * val * 2) / 2; });
  }));
  // Chamada: aulas às segundas (2) e quartas (1), com chamadas feitas nas últimas semanas (menos as dos 2 últimos dias de aula).
  t.turno = 'Vespertino'; t.alunos[7].status = 'desistente'; // um aluno que deixou de frequentar, para ver como fica
  t.horario = { 1: 2, 3: 1 }; t.inicioAulas = `${ano}-02-01`; t.chamadas = {};
  const diasAula = []; for (let d = somaDias(hoje(), -35); d <= hoje(); d = somaDias(d, 1)) if (aulasNoDia(t, d)) diasAula.push(d);
  diasAula.slice(0, -2).forEach(d => {
    const n = aulasNoDia(t, d), faltas = {};
    t.alunos.forEach((al, i) => { if (rnd() > 0.55 + nivel[i] * 0.42) faltas[al.id] = rnd() < 0.6 ? Array.from({ length: n }, (_, k) => k + 1) : [1]; });
    t.chamadas[d] = { aulas: n, faltas };
  });
  return t;
}

/* ---------- eventos ---------- */
document.addEventListener('click', e => {
  const tab = e.target.closest('.tab');
  if (tab && !tab.disabled) { S.tab = tab.dataset.tab; S.importPreview = null; render(); return; }
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, t = turma();
  if (act === 'fechar-bg' && e.target !== el) return;
  switch (act) {
    case 'fechar': case 'fechar-bg': closeModal(); break;
    case 'nova-turma': turmaForm(null); break;
    case 'editar-turma': turmaForm(S.turmas.find(x => x.id === el.dataset.id)); break;
    case 'abrir': S.sel = el.dataset.id; S.tab = 'notas'; render(); break;
    case 'ir': if (el.dataset.id) S.sel = el.dataset.id; if (el.dataset.bim) S.bim = Number(el.dataset.bim); S.tab = el.dataset.tab; S.importPreview = null; render(); window.scrollTo(0, 0); break;
    case 'rank': S.rank = el.dataset.v; render(); break;
    case 'desfazer': desfazer(); break;
    case 'refazer': refazer(); break;
    case 'reset': confirmarReset(); break;
    case 'reset-ok': apagarTudo(); break;
    case 'exemplo': { marcar('criar a turma de exemplo'); const ex = turmaExemplo(); S.turmas.push(ex); S.sel = ex.id; S.tab = 'medias'; Store.save(ex); render(); toast('Turma de exemplo criada. Pode apagar quando quiser.'); break; }
    case 'excluir-turma': { const x = S.turmas.find(y => y.id === el.dataset.id); confirmar('Excluir turma?', `A turma ${x.nome} será apagada com todos os alunos, atividades e notas.`, 'Excluir turma', async () => { marcar('excluir a turma ' + x.nome); await Store.remove(x.id); if (S.sel === x.id) S.sel = S.turmas[0]?.id || null; render(); toast('Turma excluída'); }); break; }
    case 'excluir-aluno': { const a = t.alunos.find(y => y.id === el.dataset.id); confirmar('Remover aluno?', `${a.nome} sairá da lista de chamada e as notas dele nesta turma serão apagadas.`, 'Remover aluno', () => { marcar('remover ' + a.nome); t.alunos = t.alunos.filter(y => y.id !== a.id); Object.values(t.notas).forEach(m => delete m[a.id]); Object.values(t.chamadas || {}).forEach(r => { if (r.faltas) delete r.faltas[a.id]; }); Store.save(t); render(); }); break; }
    case 'ler-lista': prepararImport(rowsToAlunos(textToRows($('#pasteIn').value))); break;
    case 'cancelar-import': S.importPreview = null; render(); break;
    case 'confirmar-import': { const n = S.importPreview.novos; marcar('importar ' + n.length + ' aluno(s)'); n.forEach(a => t.alunos.push({ id: newId() + Math.random().toString(36).slice(2, 5), nome: a.nome, matricula: a.matricula })); S.importPreview = null; Store.save(t); render(); toast(n.length + ' aluno(s) adicionados'); break; }
    case 'modelo': API.salvarArquivo('modelo-lista-de-alunos.csv', '﻿Nome;Matrícula\nAna Beatriz Souza;2026001\nBruno Henrique Lima;2026002\n', true).then(r => { if (r.ok) toast('Planilha modelo salva'); }); break;
    case 'painel-dados': painelDados(); break;
    case 'perfil': perfilForm(); break;
    case 'perfil-cancelar': closeModal(); break;
    case 'foto-tirar': delete rascunho.foto; desenharPrevias(); break;
    case 'brasao-tirar': lerCamposPerfil(); delete rascunho.brasao; delete rascunho.paleta; delete rascunho.cores; desenharPrevias(); break;
    case 'cores-manual': lerCamposPerfil(); rascunho.cores = { principal: '#2e4a3f', destaque: '#8a5a33' }; rascunho.usarCores = true; desenharPrevias(); break;
    case 'cor': lerCamposPerfil(); rascunho.cores[el.dataset.qual] = el.dataset.cor; desenharPrevias(); break;
    case 'g-conectar': {
      el.disabled = true; el.textContent = 'Aguardando o login no Google…';
      API.conectarGoogle().then(r => {
        S.sync = r.status; mostrarSync(); render();
        if (!r.ok) { toast(r.erro); return; }
        aposConectar(r.nuvem);
      });
      break;
    }
    case 'nuvem-usar': closeModal(); carregarDaNuvem(); break;
    case 'nuvem-juntar': closeModal(); setSync('Sincronizando…', false); API.sincronizar().then(s => { S.sync = s; mostrarSync(); toast(s.estado === 'erro' ? s.erro : 'Turmas juntadas e salvas na nuvem'); }); break;
    case 'nuvem-carregar': {
      const n = S.nuvem && S.nuvem.existe ? S.nuvem : null;
      confirmar('Carregar os dados da nuvem?', `As turmas deste aparelho serão trocadas pelas que estão no Google Drive${n ? ` (${n.turmas} turma(s), ${n.alunos} aluno(s))` : ''}. Antes, uma cópia de segurança do que está aqui é guardada.`, 'Carregar da nuvem', carregarDaNuvem);
      break;
    }
    case 'g-agora': setSync('Sincronizando…', false); API.sincronizar().then(s => { S.sync = s; mostrarSync(); toast(s.estado === 'erro' ? s.erro : 'Diário sincronizado com o Google Drive'); }); break;
    case 'g-desconectar': confirmar('Desconectar do Google Drive?', 'O diário continua neste computador, mas as novas alterações deixam de ir para o Drive. A cópia que já está no Drive não é apagada.', 'Desconectar', () => API.desconectarGoogle().then(s => { S.sync = s; mostrarSync(); render(); toast('Google Drive desconectado'); })); break;
    case 'bk-pasta': API.abrirPastaBackups(); break;
    case 'bk-exportar': API.exportarCopia().then(r => { if (r.ok) toast('Cópia exportada'); }); break;
    case 'bk-restaurar': confirmar('Restaurar uma cópia?', 'As turmas atuais serão trocadas pelas da cópia que você escolher. Antes, exporte uma cópia se quiser guardar o estado atual.', 'Escolher cópia', () => API.restaurarCopia().then(r => {
      if (r.ok) { marcar('restaurar uma cópia'); S.turmas = r.dados.turmas; S.excluidas = r.dados.excluidas; S.perfil = r.dados.perfil || S.perfil; S.sel = null; aplicarTema(); afterLoad(); toast('Cópia restaurada'); }
      else if (r.erro) toast(r.erro);
    })); break;
    case 'excluir-ativ': { const a = t.atividades.find(y => y.id === el.dataset.id); confirmar('Excluir atividade?', `${a.titulo} e todas as notas lançadas nela serão apagadas.`, 'Excluir atividade', () => { marcar('excluir a atividade ' + a.titulo); t.atividades = t.atividades.filter(y => y.id !== a.id); delete t.notas[a.id]; Store.save(t); render(); }); break; }
    case 'lancar': S.bim = Number(el.dataset.bim); S.tab = 'notas'; render(); break;
    case 'bim': S.bim = Number(el.dataset.bim); render(); break;
    case 'tab': S.tab = el.dataset.tab; render(); break;
    case 'cham-modo': S.cham.modo = el.dataset.v; render(); break;
    case 'cham-ir': S.tab = 'chamada'; S.cham.modo = 'fazer'; S.cham.turma = t.id; S.cham.data = el.dataset.d; S.cham.mes = el.dataset.d.slice(0, 7); render(); break;
    case 'cham-hoje': S.cham.data = hoje(); S.cham.mes = S.cham.data.slice(0, 7); render(); break;
    case 'cham-ant': case 'cham-prox': { const d = diaDeAulaVizinho(t, S.cham.data, act === 'cham-ant' ? -1 : 1); if (!d) { toast('Não encontrei outro dia de aula perto deste.'); break; } S.cham.data = d; S.cham.mes = d.slice(0, 7); render(); break; }
    case 'cham-mes': { const [y, m] = S.cham.mes.split('-').map(Number), nd = new Date(y, m - 1 + Number(el.dataset.v), 1); S.cham.mes = iso(nd).slice(0, 7); render(); break; }
    case 'cham-tog': {
      const d = S.cham.data, al = t.alunos.find(a => a.id === el.dataset.al), k = Number(el.dataset.aula);
      marcar(`chamada de ${fmtDate(d)} (${al ? al.nome : 'aluno'})`);
      const r = garantirChamada(t, d), fs = new Set(r.faltas[el.dataset.al] || []);
      if (fs.has(k)) fs.delete(k); else fs.add(k);
      if (fs.size) r.faltas[el.dataset.al] = [...fs].sort((a, b) => a - b); else delete r.faltas[el.dataset.al];
      Store.save(t); render(); break;
    }
    case 'cham-dia': {
      const d = S.cham.data, al = t.alunos.find(a => a.id === el.dataset.al);
      marcar(`chamada de ${fmtDate(d)} (${al ? al.nome : 'aluno'})`);
      const r = garantirChamada(t, d), n = Number(r.aulas) || 1, todas = (r.faltas[el.dataset.al] || []).length >= n;
      if (todas) delete r.faltas[el.dataset.al]; else r.faltas[el.dataset.al] = Array.from({ length: n }, (_, i) => i + 1);
      Store.save(t); render(); break;
    }
    case 'cham-todos': case 'cham-extra': marcar('chamada de ' + fmtDate(S.cham.data)); garantirChamada(t, S.cham.data); Store.save(t); render(); toast(act === 'cham-todos' ? 'Chamada salva: todos presentes' : 'Aula registrada neste dia'); break;
    case 'cham-semaula': marcar('dia sem aula em ' + fmtDate(S.cham.data)); t.chamadas[S.cham.data] = { aulas: 0, semAula: true, faltas: {} }; Store.save(t); render(); toast('Dia marcado como sem aula'); break;
    case 'cham-houve': marcar('aula em ' + fmtDate(S.cham.data)); delete t.chamadas[S.cham.data]; Store.save(t); render(); break;
    case 'cham-apagar': { const d = S.cham.data; confirmar('Apagar a chamada?', `A chamada de ${fmtDate(d)} será apagada, com as faltas marcadas nela.`, 'Apagar chamada', () => { marcar('apagar a chamada de ' + fmtDate(d)); delete t.chamadas[d]; Store.save(t); render(); toast('Chamada apagada'); }); break; }
    case 'rel-periodo': if (el.dataset.v === 'mes') { S.cham.de = hoje().slice(0, 8) + '01'; S.cham.ate = hoje(); } else { S.cham.de = null; S.cham.ate = null; } render(); break;
    case 'pdf-freq-turma': { const p = periodoRel(t); pdfFrequencia(t, null, p, `frequencia-${slug(t.nome)}-${slug(t.disciplina)}.pdf`); break; }
    case 'pdf-freq-aluno': { const p = periodoRel(t), al = t.alunos.find(a => a.id === el.dataset.id); pdfFrequencia(t, al, p, `faltas-${slug(al.nome)}.pdf`); break; }
    case 'ver-boletim': S.alunoBol = el.dataset.id; S.tab = 'boletim'; render(); break;
    case 'pdf-um': { const al = t.alunos.find(a => a.id === S.alunoBol); gerarPDF(t, [al], `boletim-${slug(al.nome)}.pdf`); break; }
    case 'bol-modo': S.bolModo = el.dataset.v; render(); break;
    case 'pdf-mapa': pdfMapa(t, `boletim-turma-${slug(t.nome)}-${slug(t.disciplina)}.pdf`); break;
    case 'pdf-todos': gerarPDF(t, alunosOrd(t), `boletins-${slug(t.nome)}-${slug(t.disciplina)}.pdf`); break;
  }
});
document.addEventListener('submit', e => {
  const t = turma();
  if (e.target.id === 'fAluno') {
    e.preventDefault();
    const nome = $('#aNome').value.replace(/\s+/g, ' ').trim(); if (!nome) return;
    if (t.alunos.some(a => a.nome.toLowerCase() === nome.toLowerCase())) { toast('Esse nome já está na lista de chamada.'); return; }
    marcar('adicionar ' + nome);
    t.alunos.push({ id: newId(), nome, matricula: $('#aMat').value.trim() }); Store.save(t); render(); $('#aNome').focus(); toast(nome + ' adicionado(a)');
  }
  if (e.target.id === 'fAtiv') {
    e.preventDefault();
    const soma = t.metodo === 'soma'; const val = soma ? parseNum($('#vVal').value) : 10;
    if (soma && (val == null || isNaN(val) || val <= 0 || val > 10)) { toast('O valor da atividade deve ser de 0,1 a 10 pontos.'); return; }
    const b = Number($('#vBim').value);
    marcar('criar a atividade ' + $('#vTit').value.trim());
    t.atividades.push({ id: newId(), titulo: $('#vTit').value.trim(), tipo: $('#vTipo').value, bimestre: b, valor: val, data: $('#vData').value });
    S.bim = b; Store.save(t); render(); toast('Atividade criada');
    if (soma && pontosBim(t, b) > 10) toast(`Atenção: o ${b}º bimestre passou de 10 pontos. A nota fica limitada a 10.`);
  }
});
let notaMarcada = null; // a foto para desfazer é tirada uma vez por campo de nota editado
document.addEventListener('focusin', e => {
  const inp = e.target;
  if (!inp.matches || !inp.matches('input.grade')) return;
  notaMarcada = null;
  // Seleciona a nota ao entrar no campo: o que for digitado substitui a nota anterior.
  setTimeout(() => { if (document.activeElement === inp) inp.select(); }, 0);
});
// Vírgula automática: só números são digitados e a vírgula entra antes do último dígito (75 → 7,5; 100 → 10,0).
function mascaraNota(inp) {
  const dig = inp.value.replace(/\D/g, '').replace(/^0+(?=\d{2})/, '');
  inp.value = dig ? (Number(dig) / 10).toFixed(1).replace('.', ',') : '';
}
document.addEventListener('input', e => {
  const inp = e.target;
  if (inp.id === 'resetTxt') { $('#resetOk').disabled = inp.value.trim().toUpperCase() !== 'APAGAR'; return; }
  if (rascunho && (inp.id === 'corPrincipal' || inp.id === 'corDestaque')) {
    const qual = inp.id === 'corPrincipal' ? 'principal' : 'destaque';
    rascunho.cores[qual] = inp.value;
    document.querySelectorAll(`.amostra[data-qual="${qual}"]`).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cor === inp.value)));
    aplicarTema(rascunho); return;
  }
  if (rascunho && inp.id === 'pNome' && !rascunho.foto) { $('#fotoPrev').innerHTML = `<span>${esc(iniciais(inp.value))}</span>`; return; }
  if (!inp.matches('input.grade')) return;
  const t = turma(), alId = inp.dataset.al, al = t.alunos.find(a => a.id === alId);
  mascaraNota(inp);
  if (inp.classList.contains('exame')) {
    const v = parseNum(inp.value), bad = v != null && v > 10;
    inp.classList.toggle('bad', bad); inp.title = bad ? 'Use uma nota de 0 a 10' : '';
    if (bad || !al) return;
    if (notaMarcada !== inp.id) { marcar('exame final de ' + al.nome); notaMarcada = inp.id; }
    if (v == null) delete al.exame; else al.exame = v;
    Store.save(t); atualizarLinha(t, alId);
    return;
  }
  const at = t.atividades.find(a => a.id === inp.dataset.a);
  if (!at) return;
  const v = parseNum(inp.value), max = maxNota(t, at);
  const bad = v != null && (isNaN(v) || v < 0 || v > max);
  inp.classList.toggle('bad', bad);
  inp.title = bad ? `Use uma nota de 0 a ${fmt(max)}` : '';
  if (bad) return;
  if (notaMarcada !== inp.id) { marcar(`nota de ${al ? al.nome : 'aluno'} em ${at.titulo}`); notaMarcada = inp.id; }
  t.notas[at.id] = t.notas[at.id] || {};
  if (v == null) delete t.notas[at.id][alId]; else t.notas[at.id][alId] = v;
  Store.save(t);
  const nb = notaBim(t, alId, at.bimestre), cell = $('#tot-' + alId);
  if (cell) { cell.textContent = fmt(nb); cell.classList.toggle('low', nb != null && nb < t.mediaAprov); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#modalRoot').innerHTML) { closeModal(); return; }
  // Ctrl+Z / Ctrl+Y desfazem no diário inteiro; em campos de texto (nome, lista colada) fica o desfazer normal do campo.
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
    const t = e.target, campoTexto = t.matches && t.matches('input:not(.grade), textarea');
    if (!campoTexto && !$('#modalRoot').innerHTML) {
      e.preventDefault();
      if (k === 'y' || e.shiftKey) refazer(); else desfazer();
      return;
    }
  }
  const inp = e.target; if (!inp.matches || !inp.matches('input.grade')) return;
  const r = Number(inp.dataset.r), c = Number(inp.dataset.c);
  const go = (rr, cc) => { const n = document.querySelector(`input.grade[data-r="${rr}"][data-c="${cc}"]`); if (n) { e.preventDefault(); n.focus(); n.select(); } };
  if (e.key === 'Enter' || e.key === 'ArrowDown') go(r + 1, c);
  else if (e.key === 'ArrowUp') go(r - 1, c);
});
document.addEventListener('focusout', e => { const inp = e.target; if (inp.matches && inp.matches('input.grade') && !inp.classList.contains('bad')) { const v = parseNum(inp.value); if (v != null) inp.value = fmt(v); } });
document.addEventListener('change', e => {
  if (e.target.id === 'turmaSel') { S.sel = e.target.value; S.importPreview = null; render(); }
  if (e.target.classList && e.target.classList.contains('status-sel')) {
    const t = turma(), al = t.alunos.find(a => a.id === e.target.dataset.id);
    if (al) { marcar('situação de ' + al.nome); if (e.target.value) al.status = e.target.value; else delete al.status; Store.save(t); render(); toast(al.nome + ': ' + STATUS[e.target.value || '']); }
  }
  if (e.target.id === 'bolSel') { S.alunoBol = e.target.value; render(); }
  if (e.target.id === 'chamData' && dataValida(e.target.value)) { S.cham.data = e.target.value; S.cham.mes = e.target.value.slice(0, 7); e.target.blur(); render(); }
  if (e.target.id === 'chamAulas') {
    const t = turma(), d = S.cham.data, n = Number(e.target.value);
    marcar('aulas de ' + fmtDate(d));
    const r = garantirChamada(t, d); r.aulas = n;
    Object.keys(r.faltas).forEach(id => { r.faltas[id] = r.faltas[id].filter(k => k <= n); if (!r.faltas[id].length) delete r.faltas[id]; });
    Store.save(t); e.target.blur(); render();
  }
  if ((e.target.id === 'relDe' || e.target.id === 'relAte') && dataValida(e.target.value)) { S.cham[e.target.id === 'relDe' ? 'de' : 'ate'] = e.target.value; e.target.blur(); render(); }
  if (e.target.id === 'fileIn' && e.target.files[0]) lerArquivo(e.target.files[0]);
  if (rascunho && (e.target.id === 'fotoIn' || e.target.id === 'brasaoIn') && e.target.files[0]) { lerCamposPerfil(); escolherImagem(e.target.files[0], e.target.id === 'fotoIn' ? 'foto' : 'brasao'); }
  if (rascunho && e.target.id === 'pUsarCores') { rascunho.usarCores = e.target.checked; aplicarTema(rascunho); }
});
document.addEventListener('dragover', e => { const d = e.target.closest && e.target.closest('#drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
document.addEventListener('dragleave', e => { const d = e.target.closest && e.target.closest('#drop'); if (d) d.classList.remove('over'); });
document.addEventListener('drop', e => { const d = e.target.closest && e.target.closest('#drop'); if (!d) return; e.preventDefault(); d.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) lerArquivo(f); });

cabecalho();
render();
Store.init();
})();
