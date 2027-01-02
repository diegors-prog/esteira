// Biblioteca comum da esteira. Node 22, ESM, zero dependências.
// Tudo que é decisão fica em função pura exportada (testável); o que fala com o GitHub fica nas funções async.

import { readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { IGNORAVEIS, tirarComentariosFechados } from './segredos.mjs';

// ---------------------------------------------------------------------------
// Tabelas fixas (contrato §3 e §4)
// ---------------------------------------------------------------------------

export const LABELS = Object.freeze([
  { nome: 'esteira:ideia', cor: '0E8A16', descricao: 'Ideia nova, esperando o PO', estado: true },
  { nome: 'esteira:perguntas', cor: 'FBCA04', descricao: 'O PO perguntou; esperando quem pediu', estado: true },
  { nome: 'esteira:proposta', cor: '1D76DB', descricao: 'Proposta pronta; esperando aprovação', estado: true },
  { nome: 'esteira:bloqueada', cor: 'B60205', descricao: 'Aprovada, mas depende de issue ainda aberta', estado: true },
  { nome: 'esteira:implementando', cor: '5319E7', descricao: 'Implementação rodando', estado: true },
  { nome: 'esteira:pr-aberto', cor: '0052CC', descricao: 'PR aberto; revisão e merge são humanos', estado: true },
  { nome: 'esteira:pausada', cor: 'D93F0B', descricao: 'Parou; responda "tentar de novo"', estado: true },
  { nome: 'esteira:recusada', cor: '6A737D', descricao: 'O PO recusou', estado: true },
  { nome: 'tamanho:P', cor: 'C5DEF5', descricao: 'Mudança pequena e localizada' },
  { nome: 'tamanho:M', cor: 'C5DEF5', descricao: 'Várias partes, ainda um PR' },
  { nome: 'tamanho:G', cor: 'C5DEF5', descricao: 'Grande demais para um PR; dividir' },
  { nome: 'tipo:feature', cor: 'BFD4F2', descricao: 'Funcionalidade nova' },
  { nome: 'tipo:fix', cor: 'BFD4F2', descricao: 'Correção' },
]);

export const LABEL_ALERTA = Object.freeze({
  nome: 'esteira:alerta',
  cor: '000000',
  descricao: 'Alerta da esteira (ex.: push na base sem PR)',
});

export const ESTADOS = Object.freeze(LABELS.filter((l) => l.estado).map((l) => l.nome));

/**
 * Quando a issue fecha, o estado final (a recusa do PO) fica e os vivos saem (desbloquear.mjs). O esteira:alerta
 * (LABEL_ALERTA), o tamanho:* e o tipo:* nunca saem.
 */
export const ESTADO_FINAL = 'esteira:recusada';
export const ESTADOS_VIVOS = Object.freeze(ESTADOS.filter((e) => e !== ESTADO_FINAL));

export const TIPOS_MARCADOR = Object.freeze([
  'perguntas', 'proposta', 'recusa', 'grande', 'bloqueada', 'comecei', 'pr', 'pausa', 'ci', 'alerta', 'ajuste',
]);

export const PROPOSTA_INICIO = '<!-- esteira:proposta:inicio -->';
export const PROPOSTA_FIM = '<!-- esteira:proposta:fim -->';

/**
 * Chave do marcador de origem `<!-- esteira:origem=<chave> -->`, que um adaptador (de chat, de e-mail...) põe no
 * comentário que escreve por uma pessoa. O rótulo de cada chave vem de aviso.origens do config.
 */
export const REGEX_CHAVE_ORIGEM = /^[a-z0-9-]{1,30}$/;

/** Único autor dos comentários da esteira: os scripts comentam com o GITHUB_TOKEN. */
export const AUTOR_ESTEIRA = 'github-actions[bot]';

/**
 * Branches das obras: esteira/<n>-<slug>, com -tN no fim quando a branch anterior da issue já existe. O prefixo é
 * fixo (não vem do config) e separa as branches da esteira das do dono do repositório.
 */
export const PREFIXO_BRANCH = 'esteira/';
export const REGEX_BRANCH_ESTEIRA = /^esteira\/([1-9][0-9]{0,9})-[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A base (branches.base do config): nome de branch sem espaço, sem "..", sem começar com "-", até 100 caracteres. Uma
 * regra só: o config.mjs valida a base com ela, e a 1ª linha do alerta da guarda (linhaAvisoGuarda) também.
 */
export const REGEX_BASE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/;

/**
 * A lista única do que nenhuma obra pode tocar são estes fixos e os extras do config (caminhos.protegidos), conferidos
 * por ehProtegido: na validação do config, no git da obra (caminhos.mjs) e na API antes do PR (abrir-pr.mjs). A skill
 * triar cita os fixos em "Fora do alcance", e o runtime.test confere a cópia.
 *
 * Fixos na raiz: a esteira, o que os workflows e o git executam, a config do Claude e quem revisa (o GitHub lê o
 * CODEOWNERS também na raiz e em docs/). Terminado em "/" = a pasta inteira, e também um arquivo ou link com o nome
 * dela.
 */
export const PROTEGIDOS_RAIZ = Object.freeze([
  '.github/',
  '.esteira/',
  '.husky/',
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.mcp.json',
  '.claude.json',
  '.ripgreprc',
  'CODEOWNERS',
  'docs/CODEOWNERS',
]);

/**
 * Protegidos em qualquer pasta, inclusive na raiz: um CLAUDE.md aninhado vira instrução na rodada seguinte e
 * perpetuaria uma injeção, e uma pasta .claude aninhada traz skills e agentes de projeto.
 */
export const PROTEGIDOS_EM_QUALQUER_PASTA = Object.freeze(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/']);

// ---------------------------------------------------------------------------
// Execução direta (CLI fino)
// ---------------------------------------------------------------------------

/**
 * true quando o módulo foi chamado com `node arquivo.mjs` (e não importado por um teste), por qualquer caminho. O Node
 * resolve os links simbólicos no endereço do módulo, mas não no process.argv[1]: comparados crus, um atalho no caminho
 * fazia o script sair com 0 sem rodar nada. Por isso compara os caminhos reais dos dois lados.
 */
export function ehExecucaoDireta(urlDoModulo) {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(urlDoModulo));
  } catch {
    return false;
  }
}

/**
 * Roda a função principal de um CLI; erro vira anotação ::error:: (escapada por comandoAnotacao) e código de saída 1
 * (nunca engole). Devolve a promessa, para quem precisa esperar o fim.
 */
export function rodarCli(principal) {
  return principal().catch((erro) => {
    console.error(comandoAnotacao('error', String(erro?.message ?? erro)));
    process.exitCode = 1;
  });
}

const NIVEIS_ANOTACAO = Object.freeze(['notice', 'warning', 'error']);

/**
 * Comando de anotação do Actions, com o texto escapado (%, CR e LF): nada no texto abre outro comando.
 * A anotação aparece na página do run e na API pública; o log do job exige login.
 */
export function comandoAnotacao(nivel, texto) {
  if (!NIVEIS_ANOTACAO.includes(nivel)) throw new Error(`nível de anotação inválido: ${nivel}`);
  const seguro = String(texto ?? '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::${nivel}::${seguro}`;
}

// ---------------------------------------------------------------------------
// Permissões e evento
// ---------------------------------------------------------------------------

// A validação e a leitura do config (v2) moram em config.mjs, que importa este arquivo (o contrário seria um ciclo).
// Aqui ficam só as consultas a um config já normalizado.

export function lerEvento(caminho = process.env.GITHUB_EVENT_PATH) {
  if (!caminho) throw new Error('GITHUB_EVENT_PATH não definido');
  return JSON.parse(readFileSync(caminho, 'utf8'));
}

/**
 * O freio (desenho 2.1): a variável do repositório alvo que desliga a esteira. O chamador a confere no if: e o portão
 * de novo, antes de tudo, até do config. Só impede de COMEÇAR: o run que já passou do portão termina (para parar na
 * hora, cancele o run).
 */
export const FREIO = 'ESTEIRA_DESLIGADA';
export const MOTIVO_FREIO = `freio ligado (variável ${FREIO})`;

/**
 * O freio está ligado? "true" sem diferenciar maiúsculas (como a comparação do if: do chamador) e sem os brancos das
 * pontas: " true " ou "TRUE" nunca soltam o freio. Qualquer outro valor, ou nenhum, deixa a esteira andar.
 */
export function freioLigado(valor) {
  return typeof valor === 'string' && valor.trim().toLowerCase() === 'true';
}

/** Login com a permissão pedida na config? Comparação sem diferenciar maiúsculas (login do GitHub é assim). */
export function pode(config, login, permissao) {
  if (typeof login !== 'string' || !login) return false;
  const alvo = login.toLowerCase();
  for (const [nome, pessoa] of Object.entries(config?.pessoas ?? {})) {
    if (nome.toLowerCase() === alvo) return Array.isArray(pessoa?.pode) && pessoa.pode.includes(permissao);
  }
  return false;
}

/** O login é o titular da credencial (auth.titular do config)? Sem diferenciar maiúsculas. */
export function ehTitular(config, login) {
  const titular = config?.auth?.titular;
  return typeof login === 'string' && login !== '' && typeof titular === 'string' && titular.toLowerCase() === login.toLowerCase();
}

/**
 * Login de bot do GitHub: <nome>[bot], com o nome de letras, números e hífens (sem começar nem acabar em hífen). Só
 * um login assim entra na lista de bots de envio: uma pessoa ali passaria por cima das permissões.
 */
export const REGEX_LOGIN_DE_BOT = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?\[bot\]$/;

export function ehLoginDeBot(login) {
  return typeof login === 'string' && REGEX_LOGIN_DE_BOT.test(login);
}

/** Motivo quando alguém de fora reexecuta (Re-run) um run: quem reexecuta não é quem disparou nem o titular. */
export const MOTIVO_REEXECUCAO = 'reexecução por quem não é o titular';

/**
 * Por que a reexecução não vale, ou '' quando vale. disparador é o GITHUB_TRIGGERING_ACTOR: num run normal é o próprio
 * ator; num Re-run, quem clicou. Vale sem disparador, com o disparador igual ao ator (sem diferenciar maiúsculas) e
 * com o titular reexecutando (até o run que o github-actions[bot] disparou, no desbloquear).
 */
export function motivoDaReexecucao({ config, ator, disparador }) {
  if (typeof disparador !== 'string' || disparador === '') return '';
  if (typeof ator === 'string' && ator.toLowerCase() === disparador.toLowerCase()) return '';
  if (ehTitular(config, disparador)) return '';
  return MOTIVO_REEXECUCAO;
}

/** Pessoa listada na config (qualquer permissão). */
export function ehPessoaDaConfig(config, login) {
  if (typeof login !== 'string' || !login) return false;
  const alvo = login.toLowerCase();
  return Object.keys(config?.pessoas ?? {}).some((nome) => nome.toLowerCase() === alvo);
}

/**
 * O número de um texto só de dígitos, sem zero à esquerda: issue, PR, rodada, run. Sem teto de dígitos: os ids do
 * GitHub já passam de 10 (o run da CI que falhou tinha 11 em 19/12/2026, e o teto antigo, de 10, pausou o corrigir-ci).
 * O limite é o inteiro seguro do JavaScript, o mesmo que o portão confere no número do run (Number.isSafeInteger).
 */
export function inteiroPositivo(valor, nome = 'número') {
  const texto = String(valor ?? '').trim();
  const numero = /^[1-9]\d*$/.test(texto) ? Number(texto) : NaN;
  if (!Number.isSafeInteger(numero)) throw new Error(`${nome} inválido: "${texto.slice(0, 20)}"`);
  return numero;
}

// ---------------------------------------------------------------------------
// API REST do GitHub
// ---------------------------------------------------------------------------

export function urlApi() {
  return (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
}

/** dono/repo, como no GITHUB_REPOSITORY. Uma regra só: a de repo() e a da 1ª linha dos avisos. */
export const REGEX_REPO = /^[\w.-]+\/[\w.-]+$/;

export function repo() {
  const nome = process.env.GITHUB_REPOSITORY;
  if (!nome || !REGEX_REPO.test(nome)) throw new Error('GITHUB_REPOSITORY ausente ou inválido');
  return nome;
}

export function caminhoRepo() {
  return `/repos/${repo()}`;
}

export function urlServidor() {
  return (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
}

export function urlRun() {
  const id = process.env.GITHUB_RUN_ID;
  return id ? `${urlServidor()}/${repo()}/actions/runs/${id}` : '';
}

/**
 * Chamada REST. Token: opcoes.token > ESTEIRA_TOKEN > GITHUB_TOKEN.
 * Erro HTTP vira exceção com .status e .corpo (quem chama decide o que é esperado, ex.: 404 ou 422).
 * opcoes.texto: devolve o corpo como texto, sem ler JSON (o log de um job vem assim, depois de um redirecionamento
 * para uma URL assinada de outro servidor, que o fetch segue sem levar o Authorization). Com opcoes.fimBytes, guarda
 * só os últimos fimBytes bytes do corpo, lendo aos pedaços (um log pode ter centenas de MB).
 */
export async function gh(metodo, caminho, corpo, opcoes = {}) {
  const token = opcoes.token || process.env.ESTEIRA_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('sem token do GitHub (defina GITHUB_TOKEN ou ESTEIRA_TOKEN)');
  const url = /^https:\/\//.test(caminho) ? caminho : `${urlApi()}${caminho}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': opcoes.versaoApi || '2022-11-28',
    'User-Agent': 'esteira',
  };
  const init = { method: metodo, headers };
  if (corpo !== undefined && corpo !== null) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(corpo);
  }
  const resposta = await (opcoes.fetch ?? fetch)(url, init);
  if (resposta.ok && opcoes.texto && opcoes.fimBytes > 0 && resposta.body) return lerFim(resposta.body, opcoes.fimBytes);
  const texto = await resposta.text();
  if (!resposta.ok) {
    const erro = new Error(`GitHub ${metodo} ${caminho} -> ${resposta.status}: ${texto.slice(0, 400)}`);
    erro.status = resposta.status;
    erro.corpo = texto;
    throw erro;
  }
  if (opcoes.texto) return texto;
  if (!texto) return null;
  return JSON.parse(texto);
}

/**
 * Guarda um pedaço e solta do começo os que já não fazem parte dos últimos `limite` bytes: a memória fica em `limite`
 * mais um pedaço, por maior que seja o corpo. Devolve o total guardado.
 */
export function guardarFim(pedacos, guardados, pedaco, limite) {
  pedacos.push(pedaco);
  let total = guardados + pedaco.length;
  while (pedacos.length > 1 && total - pedacos[0].length >= limite) total -= pedacos.shift().length;
  return total;
}

/**
 * Os últimos `limite` bytes de um corpo, lidos aos pedaços: a memória fica perto do limite, seja qual for o tamanho.
 * O corte pode cair no meio de um caractere; o decodificador troca o pedaço pelo caractere de substituição.
 */
export async function lerFim(corpo, limite) {
  const pedacos = [];
  let guardados = 0;
  for await (const pedaco of corpo) guardados = guardarFim(pedacos, guardados, Buffer.from(pedaco), limite);
  const junto = Buffer.concat(pedacos);
  return new TextDecoder('utf-8').decode(junto.length > limite ? junto.subarray(junto.length - limite) : junto);
}

/** GET paginado de listas (per_page=100). */
export async function paginar(caminho, opcoes = {}) {
  const itens = [];
  const separador = caminho.includes('?') ? '&' : '?';
  const maxPaginas = opcoes.maxPaginas ?? 30;
  for (let pagina = 1; pagina <= maxPaginas; pagina++) {
    const lote = await gh('GET', `${caminho}${separador}per_page=100&page=${pagina}`, undefined, opcoes);
    if (!Array.isArray(lote)) throw new Error(`esperava uma lista em ${caminho}`);
    itens.push(...lote);
    if (lote.length < 100) break;
  }
  return itens;
}

/** Saída de passo (GITHUB_OUTPUT) com delimitador único: suporta multilinha e texto de usuário. */
export function escreverSaida(nome, valor) {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(nome)) throw new Error(`nome de saída inválido: ${nome}`);
  const texto = valor === undefined || valor === null ? '' : String(valor);
  const arquivo = process.env.GITHUB_OUTPUT;
  if (!arquivo) {
    console.log(`[saida] ${nome}=${texto}`);
    return;
  }
  let delimitador = `ESTEIRA_${randomUUID()}`;
  while (texto.includes(delimitador)) delimitador = `ESTEIRA_${randomUUID()}`;
  appendFileSync(arquivo, `${nome}<<${delimitador}\n${texto}\n${delimitador}\n`, 'utf8');
}

/**
 * Acrescenta markdown ao resumo da execução (GITHUB_STEP_SUMMARY, aba Summary do run). Ali o texto não passa pelo
 * log nem vira comando do Actions. Sem a variável (fora do Actions) ou sem texto, não grava. Devolve se gravou.
 */
export function anexarResumo(markdown, env = process.env) {
  const arquivo = env.GITHUB_STEP_SUMMARY;
  const texto = String(markdown ?? '');
  if (!arquivo || !texto) return false;
  appendFileSync(arquivo, texto.endsWith('\n') ? texto : `${texto}\n`, 'utf8');
  return true;
}

// ---------------------------------------------------------------------------
// Labels e estado
// ---------------------------------------------------------------------------

export function nomesLabels(labels) {
  return (labels ?? [])
    .map((l) => (typeof l === 'string' ? l : l?.name))
    .filter((n) => typeof n === 'string' && n);
}

/** Primeiro label de estado encontrado (devia haver só um). */
export function estadoAtual(labels) {
  const nomes = nomesLabels(labels);
  return ESTADOS.find((estado) => nomes.includes(estado)) ?? null;
}

export function tamanhoAtual(labels) {
  const achado = nomesLabels(labels).find((n) => /^tamanho:[PMG]$/.test(n));
  return achado ? achado.slice('tamanho:'.length) : null;
}

export function tipoAtual(labels) {
  const achado = nomesLabels(labels).find((n) => n === 'tipo:feature' || n === 'tipo:fix');
  return achado ? achado.slice('tipo:'.length) : null;
}

/** O que remover e o que pôr para que o grupo fique só com `novo`. */
export function planoTrocaGrupo(atuais, ehDoGrupo, novo) {
  const nomes = nomesLabels(atuais);
  return {
    remover: nomes.filter((n) => ehDoGrupo(n) && n !== novo),
    adicionar: novo && !nomes.includes(novo) ? [novo] : [],
  };
}

export function planoTrocaEstado(atuais, novo) {
  if (!ESTADOS.includes(novo)) throw new Error(`estado desconhecido: ${novo}`);
  return planoTrocaGrupo(atuais, (n) => ESTADOS.includes(n), novo);
}

/** Junta planos de grupos diferentes (estado + tamanho + tipo). */
export function juntarPlanos(...planos) {
  return {
    remover: planos.flatMap((p) => p.remover),
    adicionar: planos.flatMap((p) => p.adicionar),
  };
}

/** Aplica um plano: adiciona primeiro (nunca fica sem estado), depois remove. 404 na remoção = já não estava. */
export async function aplicarPlanoLabels(numero, plano, opcoes = {}) {
  if (plano.adicionar.length) {
    await gh('POST', `${caminhoRepo()}/issues/${numero}/labels`, { labels: plano.adicionar }, opcoes);
  }
  for (const nome of plano.remover) {
    try {
      await gh('DELETE', `${caminhoRepo()}/issues/${numero}/labels/${encodeURIComponent(nome)}`, undefined, opcoes);
    } catch (erro) {
      if (erro.status !== 404) throw erro;
    }
  }
}

export async function trocarEstado(numero, novo, opcoes = {}) {
  const atuais = opcoes.labelsAtuais
    ?? await gh('GET', `${caminhoRepo()}/issues/${numero}/labels?per_page=100`, undefined, opcoes);
  await aplicarPlanoLabels(numero, planoTrocaEstado(atuais, novo), opcoes);
}

// ---------------------------------------------------------------------------
// Texto
// ---------------------------------------------------------------------------

/**
 * Tira os comentários HTML e não deixa nenhum "<!--" no texto. Uma passada só pode remontar um comentário: em
 * "<!<!-- -->-- esteira:proposta:fim -->", tirar o de dentro forma o marcador. Por isso todo "<!--" que sobrar (o
 * remontado e o que não fecha, que esconderia o resto no Markdown) vira "<! --", que é só texto.
 */
export function removerComentariosHtml(texto) {
  return tirarComentariosFechados(String(texto ?? '')).replace(/<!--/g, '<! --');
}

/** Uma linha só, espaços colapsados. */
export function umaLinha(texto) {
  return String(texto ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Normaliza um comentário para comparar com comandos: tira marcadores ocultos e linhas citadas (> ...),
 * minúsculas, sem acento, espaços colapsados, sem pontuação nas pontas.
 */
export function normalizarComando(texto) {
  const semCitacao = removerComentariosHtml(texto)
    .split(/\r?\n/)
    .filter((linha) => !/^\s*>/.test(linha))
    .join(' ');
  return semCitacao
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}]+$/u, '');
}

/** O texto COMEÇA com um dos comandos (fronteira de palavra: "aprovadoria" não conta). */
export function ehComando(texto, lista) {
  const normalizado = normalizarComando(texto);
  if (!normalizado) return false;
  return (lista ?? []).some((comando) => {
    const alvo = normalizarComando(comando);
    if (!alvo || !normalizado.startsWith(alvo)) return false;
    const resto = normalizado.slice(alvo.length);
    return resto === '' || /^[^\p{L}\p{N}]/u.test(resto);
  });
}

/** Slug ASCII de até `max` caracteres; tira prefixo "[Ideia] ". */
export function slug(titulo, max = 40) {
  const s = String(titulo ?? '')
    .replace(/^\s*\[[^\]]*\]\s*/, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s || 'issue';
}

/** Corta em `max` caracteres (pontos de código, não quebra emoji), terminando com "…". */
export function truncar(texto, max) {
  const t = String(texto ?? '');
  const caracteres = Array.from(t);
  if (caracteres.length <= max) return t;
  return `${caracteres.slice(0, Math.max(0, max - 1)).join('')}…`;
}

// 1ª linha dos avisos: "🛠 Esteira · <dono/repo> #<n> <título>" (issue), "... <dono/repo> PR #<m> <título>" (PR sem
// issue) e "... <dono/repo> <base>" (alerta da guarda). Quem lê o aviso acha o repositório e o número sem adivinhar.
// O repositório vem primeiro de propósito: uma chamada no formato antigo (o número primeiro) lança, em vez de sair
// uma linha torta. O erro não ecoa o valor recebido.

const INICIO_DO_AVISO = '\u{1F6E0} Esteira ·';

/** O dono/repo da 1ª linha: a regra do repo() (o GITHUB_REPOSITORY). */
function repositorioDoAviso(repositorio) {
  if (typeof repositorio !== 'string' || !REGEX_REPO.test(repositorio)) {
    throw new Error('1ª linha do aviso: repositório inválido (use o GITHUB_REPOSITORY, no formato <dono>/<repo>)');
  }
  return repositorio;
}

/**
 * O título numa linha só: os espaços colapsam e todo caractere de controle vira espaço, inclusive os que outro leitor
 * trataria como quebra de linha (\x85, \x1c a \x1e). O título nunca cria uma 2ª linha, e nunca marca ninguém no canal
 * (neutralizarMencoesNoAviso).
 */
function tituloDoAviso(titulo) {
  return neutralizarMencoesNoAviso(umaLinha(String(titulo ?? '').replace(/\p{Cc}/gu, ' ')));
}

export function linhaAviso(repositorio, numero, titulo) {
  const nome = repositorioDoAviso(repositorio);
  return `${INICIO_DO_AVISO} ${nome} #${inteiroPositivo(numero, 'número')} ${tituloDoAviso(titulo)}`.trimEnd();
}

export function linhaAvisoPR(repositorio, numero, titulo) {
  const nome = repositorioDoAviso(repositorio);
  return `${INICIO_DO_AVISO} ${nome} PR #${inteiroPositivo(numero, 'número')} ${tituloDoAviso(titulo)}`.trimEnd();
}

/** Alerta da guarda: sem "#" (não é issue nem PR), com a base na regra de branches.base (REGEX_BASE). */
export function linhaAvisoGuarda(repositorio, base) {
  const nome = repositorioDoAviso(repositorio);
  if (typeof base !== 'string' || !REGEX_BASE.test(base)) {
    throw new Error('1ª linha do alerta da guarda: base inválida (precisa ser um nome de branch, como em branches.base)');
  }
  return `${INICIO_DO_AVISO} ${nome} ${base}`;
}

export function marcadorBot(tipo, extras = {}) {
  if (!TIPOS_MARCADOR.includes(tipo)) throw new Error(`tipo de marcador inválido: ${tipo}`);
  const partes = [`tipo=${tipo}`];
  for (const [chave, valor] of Object.entries(extras)) {
    if (!/^[a-z_]+$/.test(chave) || !/^[A-Za-z0-9_.:-]+$/.test(String(valor))) {
      throw new Error(`extra de marcador inválido: ${chave}`);
    }
    partes.push(`${chave}=${valor}`);
  }
  return `<!-- esteira:bot ${partes.join(' ')} -->`;
}

/** Lê o marcador da PRIMEIRA linha; devolve { tipo, ... } ou null. */
export function lerMarcadorBot(corpo) {
  const m = /^<!-- esteira:bot ((?:[a-z_]+=[A-Za-z0-9_.:-]+ ?)+)-->/.exec(String(corpo ?? '').trimStart());
  if (!m) return null;
  const campos = Object.create(null);
  for (const par of m[1].trim().split(/\s+/)) {
    const i = par.indexOf('=');
    campos[par.slice(0, i)] = par.slice(i + 1);
  }
  return campos;
}

const REGEX_MARCADOR_ORIGEM = /<!-- esteira:origem=([a-z0-9-]{1,30}) -->/;

/**
 * Chave do 1º marcador de origem do comentário (`<!-- esteira:origem=<chave> -->`, em qualquer linha), ou null.
 * Só a grafia exata: espaço a mais, maiúscula ou chave fora de REGEX_CHAVE_ORIGEM não contam. Quem usa o rótulo o
 * procura com Object.hasOwn(config.aviso.origens, chave) ("constructor" também é uma chave válida).
 */
export function origemDoComentario(corpo) {
  return REGEX_MARCADOR_ORIGEM.exec(String(corpo ?? ''))?.[1] ?? null;
}

export function ehBot(usuario) {
  return usuario?.type === 'Bot';
}

/**
 * Autor dos comentários da esteira: tipo Bot E login github-actions[bot].
 * Outro bot (ex.: claude[bot], que comenta no modo menção) não forja pausa, perguntas nem proposta.
 */
export function ehAutorDaEsteira(usuario) {
  return ehBot(usuario) && usuario?.login === AUTOR_ESTEIRA;
}

/** Comentário da esteira = autor da esteira E marcador na primeira linha (pessoa não forja só com o marcador). */
export function ehComentarioDaEsteira(comentario) {
  return ehAutorDaEsteira(comentario?.user) && lerMarcadorBot(comentario?.body) !== null;
}

/** Última pausa registrada pela esteira (comentários em ordem cronológica). */
export function ultimaPausa(comentarios) {
  let ultima = null;
  for (const c of comentarios ?? []) {
    if (!ehAutorDaEsteira(c?.user)) continue;
    const marcador = lerMarcadorBot(c.body);
    if (marcador?.tipo === 'pausa') {
      ultima = { etapa: marcador.etapa ?? null, id: c.id ?? null, criado: c.created_at ?? null };
    }
  }
  return ultima;
}

/** Quantos comentários da esteira de um tipo (e, opcionalmente, com um extra igual). */
export function contarMarcadores(comentarios, tipo, filtro = {}) {
  return (comentarios ?? []).filter((c) => {
    if (!ehAutorDaEsteira(c?.user)) return false;
    const m = lerMarcadorBot(c.body);
    if (m?.tipo !== tipo) return false;
    return Object.entries(filtro).every(([k, v]) => m[k] === v);
  }).length;
}

/** "Closes #12" no corpo de um PR → 12 (ou null). */
export function extrairCloses(corpo) {
  const m = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/i.exec(String(corpo ?? ''));
  return m ? Number(m[1]) : null;
}

/** Texto livre que veio do Claude: sem comentários HTML (nada de marcador forjado), aparado. */
export function limparTextoLivre(texto) {
  return removerComentariosHtml(texto).trim();
}

/**
 * Referência que uma palavra de fechamento ("fixes", "closes"...) fecharia: #12, dono/repo#12, GH-12 e o endereço da
 * issue ou do PR (https://github.com/dono/repo/issues/12; sem o https://, só com um ponto logo depois de uma letra ou
 * de um número no nome do servidor, como em github.com/dono/repo/issues/12: "app/api/repos/issues/1",
 * "./app/repos/issues/1" e "`./app/repos/issues/1`" são caminhos). O "#" vale também como entidade do HTML (&#35;,
 * &#x23; e &num;), que o GitHub mostra como "#". Ancorada no começo do texto. Os trechos têm teto (dono e repositório
 * até 100, endereço até 253): sem ele, muitos "fixes:" seguidos fariam o FECHAMENTO reler o texto todo a cada um.
 */
export const REFERENCIA_DE_ISSUE = /^(?:(?:[\w.-]{1,100}\/[\w.-]{1,100})?(?:#|&#0*35;|&#x0*23;|&num;)\d|gh-\d|(?:https?:\/\/[^\s/]{1,253}|(?=[^\s/]{0,251}[A-Za-z0-9]\.)[^\s/]{1,253})\/[\w.-]{1,100}\/[\w.-]{1,100}\/(?:issues|pull)\/\d)/i;

/**
 * Palavra de fechamento inteira seguida de referência. Depois da palavra, nada que a continue (letra, número, "_",
 * "." ou "-"): "fixtures/...", "closeButton/x#1" e "resolvers/y#1" não são fechamento. Entre a palavra e a referência:
 * espaços, invisíveis (ignoráveis) e dois-pontos em qualquer ordem, ou nada. A caixa segue o Unicode (flag u): o "ſ"
 * (s longo) conta como "s". O que vem ANTES da palavra é conferido no neutralizarFechamentos, fora da regex.
 */
const FECHAMENTO = new RegExp(
  `(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![\\w.-])[\\s\\p{Default_Ignorable_Code_Point}:]*(?=${REFERENCIA_DE_ISSUE.source.slice(1)})`,
  'giu');

/**
 * Letra ou número do ASCII, sem flag nenhuma. Dentro do FECHAMENTO, com as flags i e u, a classe [A-Za-z0-9] também
 * casaria o "ſ" e o "K" (Kelvin): "ſfixes #9" escaparia, e o extrairCloses, que é só ASCII, leria esse #9.
 */
const ALFANUMERICO_ASCII = /[A-Za-z0-9]/;

/**
 * Impede que texto do Claude feche issues sem querer ("fixes #3" → "fixes → #3"; também com GH-3 e com o endereço).
 * Palavra grudada numa letra ou num número do ASCII antes ("prefixes #1", "1fix #1") fica como está; depois de "_",
 * de "ſ" ou de "K", ganha a seta.
 */
export function neutralizarFechamentos(texto) {
  return String(texto ?? '').replace(FECHAMENTO, (achado, palavra, posicao, todo) =>
    (ALFANUMERICO_ASCII.test(todo[posicao - 1] ?? '') ? achado : `${palavra} → `));
}

/**
 * O texto tem palavra de fechamento seguida de referência ("fixes #3", "Closes: GH-3", o endereço da issue)? É o
 * mesmo critério do neutralizarFechamentos: tem quando neutralizar muda o texto. A troca sempre põe uma seta, que
 * nunca está no trecho trocado, então "mudou" quer dizer "achou".
 */
export function temFechamento(texto) {
  return neutralizarFechamentos(texto) !== String(texto ?? '');
}

// ---------------------------------------------------------------------------
// Menções: texto livre do Claude não marca ninguém
// ---------------------------------------------------------------------------
//
// No GitHub, @login e @org/time viram menção, que notifica a pessoa, em todo lugar menos dentro de código. O
// neutralizarMencoes põe cada menção dentro de <code> (<code>@login</code>) e deixa como está só o que é código com
// certeza: as cercas (```, ~~~) que ele reconhece sem ambiguidade e as crases em linha que ele pareia do mesmo jeito
// que o GitHub. Na dúvida, não confia: o pior caso é um <code> aparecendo dentro de um código, nunca uma menção.
// A cerca de fórmula (info string começando por "math") não é código: o GitHub a desenha como fórmula, e a menção de
// dentro vale. O texto sempre começa num lugar limpo (o começo de um comentário ou de um corpo, ou uma linha do modelo
// da esteira): o bloco da proposta vai no topo do corpo da issue, acima do pedido (aplicarBlocoProposta).
// Fora do código ele também tira o que mudaria o pareamento das crases ou mostraria uma menção escondida:
// - todo "<" vira "&lt;": nada de HTML nem de link entre <>. Uma barra antes não serviria: dentro de um link
//   automático (https://...) o GitHub engole a barra;
// - "&" vira "&amp;" ("&#64;login" apareceria como @login), menos o "&lt;" e o "&amp;" que já estão no texto;
// - "$" vira "<span>$</span>": nada de fórmula. O GitHub procura a fórmula depois do Markdown, quando "\$" e "&#36;"
//   já viraram "$", e "$<code>@login</code>$" vira fórmula com a menção valendo; "R$" continua aparecendo como "R$";
// - um "<", um "&", um "$" ou uma menção depois de um número ímpar de barras perde uma barra (com ela, o "<code>"
//   viraria texto e a menção ficaria de fora); a crase já escapada fica como está.
// Passar de novo não muda nada (a obra lê as partes de volta do corpo da issue e passa outra vez): <code>@login</code>,
// <span>$</span>, "&lt;", "&amp;" e as barras que a 1ª passada pôs ficam como estão.

/**
 * O login depois do "@": começa por letra ou número do ASCII, pelo sinal de Kelvin (U+212A, que o GitHub lê como "K"
 * e marca a pessoa) ou pelo s longo (U+017F: o GitHub não marca, mas fica do lado seguro, como no FECHAMENTO).
 * Depois da 1ª letra basta o ASCII: o que vem depois do </code> já não tem "@".
 */
const LOGIN = `[A-Za-z0-9${String.fromCodePoint(0x212a, 0x17f)}][A-Za-z0-9-]*(?:\\/[A-Za-z0-9][A-Za-z0-9_-]*)?`;

/** @login ou @org/time, com folga: todo "@" seguido do começo de um LOGIN, colado ou não no que vem antes. */
const MENCAO = new RegExp(`@${LOGIN}`, 'y');

/** Uma menção já neutralizada (a saída da 1ª passada): fica como está. */
const MENCAO_INERTE = new RegExp(`<code>@${LOGIN}<\\/code>`, 'y');

/** O "$" fora do código: dentro do <span>, o GitHub não o junta a outro "$" numa fórmula. */
const DOLAR = '<span>$</span>';

/** Linha que pode ser cerca de código (``` ou ~~~), também depois de recuo, marcador de lista ou de citação. */
const PARECE_CERCA = /^([ \t>*+\-.)0-9]*)(`{3,}|~{3,})/;

/** Abertura de cerca que o neutralizador reconhece: até 3 espaços, a marca e o resto (o info string). */
const ABRE_CERCA = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/** Linha em branco (só espaços e tabs): fecha o parágrafo. */
const LINHA_EM_BRANCO = /^[ \t]*$/;

/**
 * Info string de uma cerca de fórmula. O GitHub olha só a 1ª palavra: ela começa por "math" (ele desenha a fórmula, e a
 * menção de dentro vale; com "Math" ele não desenha, mas fica do lado seguro) ou tem "&" (uma entidade, como em
 * "m&#97;th", vira "math").
 */
const INFO_DE_FORMULA = /^[ \t]*(?:math|[^ \t]*&)/i;

/**
 * A abertura de cerca ({ k: recuo, marca, n: tamanho }), ou null. Cerca de crases não aceita crase no info string, e a
 * cerca de fórmula não é código.
 */
function abrirCerca(linha) {
  const m = ABRE_CERCA.exec(linha);
  if (!m || (m[2][0] === '`' && m[3].includes('`')) || INFO_DE_FORMULA.test(m[3])) return null;
  return { k: m[1].length, marca: m[2][0], n: m[2].length };
}

/**
 * O que uma linha é dentro de uma cerca aberta: 'fecha', 'conteudo' ou 'ambigua'. Com recuo k ≥ 1, a cerca pode estar
 * solta no texto ou dentro de um item de lista, e as duas leituras precisam concordar em toda linha que não está em
 * branco: menos de k espaços (o item acabaria antes), tab no recuo ou um fechamento com mais de 3 espaços (dentro do
 * item ele fecharia) deixam ambíguo. Com k = 0 a leitura é uma só: fecha com até 3 espaços de recuo.
 */
function lerLinhaDaCerca(linha, { k, marca, n }) {
  if (LINHA_EM_BRANCO.test(linha)) return 'conteudo';
  const recuo = /^ */.exec(linha)[0].length;
  let fim = recuo;
  while (linha[fim] === marca) fim++;
  const pareceFecho = fim - recuo >= n && LINHA_EM_BRANCO.test(linha.slice(fim));
  if (k === 0) return pareceFecho && recuo <= 3 ? 'fecha' : 'conteudo';
  if (linha[recuo] === '\t' || recuo < k) return 'ambigua';
  if (pareceFecho) return recuo <= 3 ? 'fecha' : 'ambigua';
  return 'conteudo';
}

/**
 * As cercas, linha a linha: confiavel[i] (a linha é de uma cerca reconhecida e sem ambiguidade), corte (a partir desta
 * linha nenhuma cerca vale: a 1ª linha que parece cerca e não é reconhecida, ou a abertura de uma cerca ambígua;
 * Infinity quando não há) e fecho (a linha que fecha a cerca que o texto deixa aberta, ou '').
 */
function lerCercas(linhas) {
  const confiavel = new Array(linhas.length).fill(false);
  for (let i = 0; i < linhas.length; i++) {
    if (!PARECE_CERCA.test(linhas[i])) continue;
    const cerca = abrirCerca(linhas[i]);
    if (!cerca) return { confiavel, corte: i, fecho: '' };
    let j = i + 1;
    let leitura = 'conteudo';
    for (; j < linhas.length; j++) {
      leitura = lerLinhaDaCerca(linhas[j], cerca);
      if (leitura !== 'conteudo') break;
    }
    if (leitura === 'ambigua') return { confiavel, corte: i, fecho: '' };
    for (let x = i; x <= Math.min(j, linhas.length - 1); x++) confiavel[x] = true;
    if (leitura !== 'fecha') {
      return { confiavel, corte: Infinity, fecho: `${' '.repeat(cerca.k)}${cerca.marca.repeat(cerca.n)}` };
    }
    i = j;
  }
  return { confiavel, corte: Infinity, fecho: '' };
}

/** Uma barra antes da marca da cerca: o GitHub não abre nem fecha código nesta linha. */
function desarmarCerca(linha) {
  return linha.replace(PARECE_CERCA, (_, antes, marca) => `${antes}\\${marca}`);
}

/** O 1º número da lista (em ordem crescente) que é ≥ desde, ou -1. */
function primeiraDesde(lista, desde) {
  if (!lista) return -1;
  let baixo = 0;
  let alto = lista.length;
  while (baixo < alto) {
    const meio = (baixo + alto) >> 1;
    if (lista[meio] < desde) baixo = meio + 1;
    else alto = meio;
  }
  return baixo < lista.length ? lista[baixo] : -1;
}

/**
 * As crases em linha de uma linha, pareadas como o GitHub (CommonMark): fora do código a barra escapa a pontuação
 * (aqui só a crase e a barra importam, e as duas são pontuação: pular o que vem depois da barra dá no mesmo), e a
 * abertura fecha na próxima sequência de crases do mesmo tamanho (dentro do código a barra não escapa). Devolve os
 * pares ({ inicio, fim }, fim exclusivo), solta (sobrou crase sem par, que pode parear numa linha seguinte do mesmo
 * parágrafo) e suja: a 1ª posição fora dos pares a partir da qual o GitHub pode parear de outro jeito, ou Infinity.
 * Sujam a linha: o começo de um link ("](" e "]["; o destino e o título engolem crases, e o título pode seguir na
 * linha de baixo; no modo emLinha o "]" ganha barra e o link nem se forma), um link automático ("://" e "www.", que
 * engole crases até o espaço) e uma abertura colada numa crase escapada (outra leitura juntaria as duas).
 */
function lerCrases(linha, emLinha) {
  const sequencias = new Map();
  for (let i = 0; i < linha.length;) {
    if (linha[i] !== '`') { i++; continue; }
    let fim = i;
    while (linha[fim] === '`') fim++;
    if (!sequencias.has(fim - i)) sequencias.set(fim - i, []);
    sequencias.get(fim - i).push(i);
    i = fim;
  }
  const pares = [];
  let solta = false;
  let suja = Infinity;
  for (let i = 0; i < linha.length;) {
    if (linha[i] === '\\') { i += 2; continue; }
    if (linha[i] !== '`') { i++; continue; }
    let fim = i;
    while (linha[fim] === '`') fim++;
    if (i > 0 && linha[i - 1] === '`') suja = Math.min(suja, i);
    const fecho = primeiraDesde(sequencias.get(fim - i), fim);
    if (fecho === -1) {
      solta = true;
      i = fim;
      continue;
    }
    pares.push({ inicio: i, fim: fecho + fim - i });
    i = fecho + fim - i;
  }
  let p = 0;
  for (const { index } of linha.matchAll(emLinha ? /:\/\/|www\./gi : /\]\(|\]\[|:\/\/|www\./gi)) {
    if (index >= suja) break;
    while (p < pares.length && pares[p].fim <= index) p++;
    if (p < pares.length && pares[p].inicio <= index) continue;
    suja = index;
    break;
  }
  return { pares, solta, suja };
}

/** O texto de uma regex com a flag y na posição, ou null. */
function lerNaPosicao(regex, texto, posicao) {
  regex.lastIndex = posicao;
  return regex.exec(texto)?.[0] ?? null;
}

/** O que a 1ª passada já deixou pronto na posição (<code>@login</code>, <span>$</span>, "&lt;" ou "&amp;"), ou null. */
function lerInerte(trecho, i) {
  if (trecho[i] === '<') return lerNaPosicao(MENCAO_INERTE, trecho, i) ?? (trecho.startsWith(DOLAR, i) ? DOLAR : null);
  return ['&lt;', '&amp;'].find((u) => trecho.startsWith(u, i)) ?? null;
}

/**
 * Reescreve um trecho que está fora do código (as regras no topo da seção). emLinha: toda crase ganha barra, e o "]"
 * de "](" e de "][" também (no meio de uma linha do modelo, uma crase solta parearia com as crases da esteira).
 */
function reescreverTrecho(trecho, emLinha) {
  let saida = '';
  let barras = 0;
  let i = 0;
  const emitir = (texto, consumidos, tirarUmaBarra) => {
    saida += '\\'.repeat(tirarUmaBarra ? barras - 1 : barras) + texto;
    barras = 0;
    i += consumidos;
  };
  while (i < trecho.length) {
    const c = trecho[i];
    if (c === '\\') {
      barras++;
      i++;
      continue;
    }
    const escapado = barras % 2 === 1;
    if (c === '<' || c === '&') {
      const inerte = escapado ? null : lerInerte(trecho, i);
      if (inerte) emitir(inerte, inerte.length, false);
      else emitir(c === '<' ? '&lt;' : '&amp;', 1, escapado);
      continue;
    }
    if (c === '$') {
      emitir(DOLAR, 1, escapado);
      continue;
    }
    const mencao = c === '@' ? lerNaPosicao(MENCAO, trecho, i) : null;
    if (mencao) {
      emitir(`<code>${mencao}</code>`, mencao.length, escapado);
      continue;
    }
    const escapar = !escapado && emLinha && (c === '`' || (c === ']' && (trecho[i + 1] === '(' || trecho[i + 1] === '[')));
    emitir(escapar ? `\\${c}` : c, 1, false);
  }
  return saida + '\\'.repeat(barras);
}

/**
 * Uma linha: as crases confiáveis (pareadas antes do ponto sujo, num grupo limpo e numa linha sem "|", que numa tabela
 * separa as células antes das crases) ficam como estão, o resto é reescrito. sujou: a linha deixa crase solta ou ponto
 * sujo, e as linhas seguintes do mesmo grupo não confiam em crase nenhuma.
 */
function neutralizarLinha(linha, { emLinha, grupoLimpo }) {
  const { pares, solta, suja } = lerCrases(linha, emLinha);
  const confiar = grupoLimpo && (emLinha || !linha.includes('|'));
  let saida = '';
  let pos = 0;
  for (const { inicio, fim } of confiar ? pares : []) {
    if (fim > suja) break;
    saida += reescreverTrecho(linha.slice(pos, inicio), emLinha) + linha.slice(inicio, fim);
    pos = fim;
  }
  return { saida: saida + reescreverTrecho(linha.slice(pos), emLinha), sujou: solta || suja !== Infinity };
}

/** Uma barra a mais quando o texto acaba num número ímpar de barras: a última não escapa o que o modelo põe depois. */
function fecharBarras(texto) {
  let barras = 0;
  while (texto[texto.length - 1 - barras] === '\\') barras++;
  return barras % 2 === 1 ? `${texto}\\` : texto;
}

/**
 * Texto livre do Claude que vai para o GitHub (comentário, corpo de issue ou de PR) sem marcar ninguém: toda menção
 * fora de código vira <code>@login</code> (as regras no topo da seção). As linhas se juntam em grupos (separados por
 * linha em branco e pelas cercas confiáveis): depois de uma linha que sujou, o resto do grupo não confia em crase.
 * Uma cerca reconhecida que o texto deixa aberta ganha o fechamento, e o modelo da esteira continua fora do código.
 * - emLinha: o trecho vai no meio de uma linha do modelo (uma pergunta, um critério, uma parte). Vira uma linha só,
 *   sem cerca; crase e "]" de link fora do código ganham barra, e uma barra solta no fim ganha outra.
 */
export function neutralizarMencoes(texto, { emLinha = false } = {}) {
  const t = String(texto ?? '').replace(/\r\n?/g, '\n');
  if (emLinha) return fecharBarras(neutralizarLinha(umaLinha(t), { emLinha, grupoLimpo: true }).saida);
  const linhas = t.split('\n');
  const { confiavel, corte, fecho } = lerCercas(linhas);
  const saida = [];
  let grupoLimpo = true;
  linhas.forEach((linha, i) => {
    if (confiavel[i] || LINHA_EM_BRANCO.test(linha)) {
      saida.push(linha);
      grupoLimpo = true;
      return;
    }
    const r = neutralizarLinha(i >= corte ? desarmarCerca(linha) : linha, { emLinha, grupoLimpo });
    saida.push(r.saida);
    if (r.sujou) grupoLimpo = false;
  });
  if (fecho) saida.push(fecho);
  return saida.join('\n');
}

/** A arroba larga (U+FF20) e o menor-que largo (U+FF1C): parecem os de verdade, e canal nenhum lê como menção. */
const ARROBA_LARGA = String.fromCodePoint(0xff20);
const MENOR_LARGO = String.fromCodePoint(0xff1c);

/**
 * Texto que vai num aviso (texto puro, pelo canal do config) sem marcar ninguém, qualquer que seja o chat atrás do
 * webhook: todo "@" vira a arroba larga (@login, @everyone, @room, o @**all** do Zulip) e todo "<" vira o menor-que
 * largo (<!here>, <@id>, <@&id>, o <users/all> do Google Chat).
 */
export function neutralizarMencoesNoAviso(texto) {
  return String(texto ?? '').replaceAll('@', ARROBA_LARGA).replaceAll('<', MENOR_LARGO);
}

// ---------------------------------------------------------------------------
// Bloco da proposta no corpo da issue
// ---------------------------------------------------------------------------

/**
 * Separa o corpo em { original, proposta }: proposta = conteúdo entre os marcadores (ou null) e original = o pedido,
 * o corpo sem o bloco. A esteira grava o bloco no topo (aplicarBlocoProposta), mas ele vale em qualquer lugar: o
 * pedido é o que vem antes e o que vem depois dele (sem o fim, o bloco vai até o fim do corpo). Do que vem depois saem
 * só as linhas em branco do começo: o recuo da 1ª linha do pedido faz diferença (4 espaços são código).
 */
export function separarProposta(corpo) {
  const texto = String(corpo ?? '');
  const inicio = texto.indexOf(PROPOSTA_INICIO);
  if (inicio === -1) return { original: texto, proposta: null };
  const fim = texto.indexOf(PROPOSTA_FIM, inicio);
  const conteudo = fim === -1
    ? texto.slice(inicio + PROPOSTA_INICIO.length)
    : texto.slice(inicio + PROPOSTA_INICIO.length, fim);
  const antes = texto.slice(0, inicio).trimEnd();
  const depois = fim === -1 ? '' : texto.slice(fim + PROPOSTA_FIM.length).replace(/^(?:[ \t]*\r?\n)*/, '').trimEnd();
  return { original: antes && depois ? `${antes}\n\n${depois}` : antes || depois, proposta: conteudo.trim() };
}

/**
 * Impressão digital da proposta (sha256 do conteúdo entre os marcadores), ou null sem proposta.
 * Normaliza só o que o GitHub pode mexer sem mudar o sentido (fim de linha e espaço no fim da linha):
 * qualquer edição de verdade muda o hash.
 */
export function hashProposta(corpo) {
  const { proposta } = separarProposta(corpo);
  if (!proposta) return null;
  const normalizada = proposta
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((linha) => linha.trimEnd())
    .join('\n')
    .trim();
  return createHash('sha256').update(normalizada, 'utf8').digest('hex');
}

/**
 * Hash gravado pela esteira no comentário da última proposta (tipo=proposta ou tipo=grande).
 * null = nenhuma proposta da esteira com hash (quem chama trata como "não confere").
 */
export function ultimoHashProposta(comentarios) {
  let hash = null;
  for (const c of comentarios ?? []) {
    if (!ehAutorDaEsteira(c?.user)) continue;
    const m = lerMarcadorBot(c.body);
    if (m?.tipo === 'proposta' || m?.tipo === 'grande') hash = /^[0-9a-f]{64}$/.test(m.hash ?? '') ? m.hash : null;
  }
  return hash;
}

/** Partes numeradas da seção "### Partes" do bloco da proposta. */
export function extrairPartes(corpo) {
  const { proposta } = separarProposta(corpo);
  if (!proposta) return [];
  const m = /^###\s+Partes\s*$([\s\S]*?)(?=^###\s|^Depende de:|(?![\s\S]))/im.exec(proposta);
  if (!m) return [];
  return m[1]
    .split(/\r?\n/)
    .map((linha) => /^\s*\d+[.)]\s+(.+)$/.exec(linha)?.[1]?.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Branches das obras
// ---------------------------------------------------------------------------

/** Número da issue de uma branch da esteira (esteira/12-x-t2 → 12), ou null quando a branch não é da esteira. */
export function numeroDaBranch(branch) {
  if (typeof branch !== 'string') return null;
  const m = REGEX_BRANCH_ESTEIRA.exec(branch);
  return m ? Number(m[1]) : null;
}

export function ehBranchDaEsteira(branch) {
  return numeroDaBranch(branch) !== null;
}

// ---------------------------------------------------------------------------
// Gatilho do ajuste e PR da esteira (portões do ajustar e do corrigir-ci)
// ---------------------------------------------------------------------------

/**
 * A regra do claude-code-action para a frase num comentário (checkContainsTrigger, no pin do núcleo): "@claude" sem
 * diferenciar maiúsculas, com o começo ou um espaço antes, e um espaço, [.,!?;:] ou o fim depois. Constante do
 * contrato. Sem "g" (o .test não guarda estado) e sem "m" (o começo e o fim são os da linha que recebe).
 */
export const REGRA_GATILHO = /(^|\s)@claude([\s.,!?;:]|$)/i;

/** Linha citada (a resposta com "> "): a mesma regra do normalizarComando. */
const LINHA_CITADA = /^\s*>/;

/**
 * O comentário pede o ajuste? A regra do gatilho em cada linha do corpo CRU que não é citada. Em modo agente o action
 * não confere o gatilho, então este é o único portão do "@claude".
 * - Casar numa linha implica casar no corpo inteiro (o começo e o fim de uma linha são o começo do corpo ou um \r ou
 *   \n, que estão no \s da regra): o portão nunca diz sim onde o action diria não.
 * - Citada é a linha que o normalizarComando corta (separada por \n ou \r\n) e também cada pedaço dela separado por
 *   um \r sozinho, que o Markdown mostra como outra linha: as duas regras juntas, o lado seguro.
 * - Não tira os comentários HTML antes: em "foo <!-- -->@claude", tirar criaria um gatilho que o corpo cru não tem.
 * Fora de string: false.
 */
export function contemGatilho(corpo) {
  if (typeof corpo !== 'string') return false;
  return corpo.split(/\r?\n/).some((linha) => !LINHA_CITADA.test(linha)
    && linha.split('\r').some((pedaco) => !LINHA_CITADA.test(pedaco) && REGRA_GATILHO.test(pedaco)));
}

/** Motivo quando o PR ou a CI é de uma branch que não é da esteira (ehBranchDaEsteira). */
export const MOTIVO_BRANCH_DE_FORA = 'branch não é da esteira (esteira/<n>-<slug>)';

/**
 * Por que o PR (o objeto cru da API) não é da esteira, ou '' quando é. O primeiro teste que falha dá o motivo. O PR
 * da esteira é o que o abrir-pr abre: aberto, do próprio repositório, do github-actions[bot] (tipo Bot), com o
 * marcador tipo=pr na 1ª linha, de esteira/<n>-<slug> para a base do config e com o "Closes #<n>" da mesma issue (o
 * primeiro fechamento do corpo: o texto do Claude chega com os fechamentos neutralizados). Sem config, lança.
 */
export function motivoForaDaEsteira(pr, config) {
  const base = config?.branches?.base;
  if (typeof base !== 'string' || !REGEX_BASE.test(base)) throw new Error('ehPrDaEsteira: falta o config (branches.base)');
  if (!pr || typeof pr !== 'object') return 'PR não encontrado';
  if (pr.state !== 'open') return 'PR não está aberto';
  const cabeca = pr.head?.repo?.full_name;
  if (typeof cabeca !== 'string' || !cabeca || cabeca !== pr.base?.repo?.full_name) return 'PR de fork';
  if (!ehAutorDaEsteira(pr.user)) return 'PR não foi aberto pela esteira';
  if (lerMarcadorBot(pr.body)?.tipo !== 'pr') return 'PR sem o marcador da esteira';
  const numero = numeroDaBranch(pr.head?.ref);
  if (numero === null) return MOTIVO_BRANCH_DE_FORA;
  if (pr.base?.ref !== base) return `PR não é para a base do config (${base})`;
  if (extrairCloses(pr.body) !== numero) return `o PR não fecha a issue da branch (falta "Closes #${numero}")`;
  return '';
}

/** Número da issue do PR da esteira (o da branch), ou null. Sem config, lança. */
export function ehPrDaEsteira(pr, config) {
  return motivoForaDaEsteira(pr, config) ? null : numeroDaBranch(pr.head.ref);
}

/**
 * O único PR da esteira numa lista de PRs abertos (crus), filtrado pela issue ou pela branch:
 * { pr, issue, motivo: '' }. Nenhum, ou mais de um: { pr: null, issue: null, motivo }. O mesmo PR duas vezes conta
 * uma: na lista paginada, um PR aberto entre duas páginas empurra o último de uma para o começo da outra.
 */
export function unicoPrDaEsteira(prs, config, { issue = null, branch = null } = {}) {
  const vistos = new Set();
  const achados = (Array.isArray(prs) ? prs : []).filter((pr) => {
    const numero = ehPrDaEsteira(pr, config);
    if (numero === null || (issue !== null && numero !== issue) || (branch !== null && pr.head.ref !== branch)) return false;
    if (vistos.has(pr.number)) return false;
    vistos.add(pr.number);
    return true;
  });
  if (achados.length === 1) return { pr: achados[0], issue: numeroDaBranch(achados[0].head.ref), motivo: '' };
  const alvo = issue !== null ? `a issue #${issue}` : 'a branch';
  if (!achados.length) return { pr: null, issue: null, motivo: `nenhum PR da esteira aberto para ${alvo}` };
  const numeros = achados.slice(0, 5).map((pr) => `#${pr.number}`).join(', ');
  return { pr: null, issue: null, motivo: `mais de um PR da esteira aberto para ${alvo} (${numeros}): feche os que sobram` };
}

// ---------------------------------------------------------------------------
// Consultas compostas
// ---------------------------------------------------------------------------

/** Primeira linha do aviso para um PR, com o repositório: usa a issue do "Closes #n" quando houver. */
export async function linhaDoPR(numeroPR, opcoes = {}) {
  const pr = await gh('GET', `${caminhoRepo()}/pulls/${numeroPR}`, undefined, opcoes);
  const issue = extrairCloses(pr.body);
  if (issue) {
    try {
      const dados = await gh('GET', `${caminhoRepo()}/issues/${issue}`, undefined, opcoes);
      return { linha: linhaAviso(repo(), issue, dados.title), pr, issue };
    } catch (erro) {
      if (erro.status !== 404) throw erro;
    }
  }
  return { linha: linhaAvisoPR(repo(), numeroPR, pr.title), pr, issue: null };
}

// ---------------------------------------------------------------------------
// Guardas de publicação e de caminhos
// ---------------------------------------------------------------------------

/**
 * Um nome como o disco do macOS o compara: sem os ignoráveis, na forma NFKC e em minúsculas, com a volta pelas
 * maiúsculas. O APFS dobra o U+017F (s longo) em "s", o U+00DF e o U+1E9E em "ss", o U+212A (Kelvin) em "k" e as
 * ligaduras U+FB00 a U+FB06 em "ff", "fi", "fl", "ffi", "ffl" e "st"; o toLowerCase sozinho só leva o Kelvin ao ASCII.
 * A dobra protege a mais (uma letra de largura total também vira ASCII), nunca a menos.
 */
export function dobrar(texto) {
  return String(texto).replace(IGNORAVEIS, '').normalize('NFKC').toLowerCase().toUpperCase().toLowerCase();
}

// Padrão de caminho do config (editáveis e protegidos extras) contra um caminho relativo à raiz:
// - ancorado na raiz: "package.json" é só o da raiz; para qualquer pasta, "**/package.json";
// - "*" é qualquer trecho sem "/", inclusive com ponto no começo ("*.json" casa ".mcp.json");
// - "**" como pasta inteira vale zero ou mais pastas ("**/x.md", "a/**/b"); no fim, vale tudo o que está dentro
//   ("lib/**" casa "lib/a/b.js", mas não "lib");
// - terminado em "/", o mesmo que terminado em "/**";
// - o resto é literal: nenhuma RegExp é montada com o texto do config.
// ignorarCaixa não diferencia maiúsculas: é assim que os protegidos são conferidos. O caminho casa de três jeitos, e
// qualquer um basta: pela dobra (dobrar) do padrão e do caminho inteiro (a barra de largura total vira pasta), pela
// dobra parte a parte, como no disco, e só em minúsculas (toLowerCase), sem a dobra. A dobra de U+FF0F, U+2100,
// U+2101, U+2105 e U+2106 tem "/": só dobrado inteiro, um "migrations/0042_x" + U+FF0F + "y.sql" ganharia uma pasta a
// mais e escaparia de "migrations/*.sql", embora o arquivo esteja em migrations/. E a NFKC junta letra e acento: só
// pela dobra, um ".env" + U+0303 + ".local" (o "v" vira "ṽ") escaparia de ".env*".
export function casaGlob(padrao, caminho, { ignorarCaixa = false } = {}) {
  if (typeof padrao !== 'string' || !padrao || typeof caminho !== 'string') return false;
  const completo = padrao.endsWith('/') ? `${padrao}**` : padrao;
  if (!ignorarCaixa) return casaPartes(completo.split('/'), caminho.split('/'));
  const partesDobradas = dobrar(completo).split('/');
  return casaPartes(partesDobradas, dobrar(caminho).split('/'))
    || casaPartes(partesDobradas, caminho.split('/').map(dobrar))
    || casaPartes(completo.toLowerCase().split('/'), caminho.toLowerCase().split('/'));
}

/** Partes do padrão contra as partes do caminho, por programação dinâmica (vários "**" não explodem). */
function casaPartes(padrao, caminho) {
  const n = padrao.length;
  const m = caminho.length;
  // depois[j]: padrao[i + 1..] casa caminho[j..]; agora[j]: padrao[i..] casa caminho[j..].
  let depois = Array.from({ length: m + 1 }, (_, j) => j === m);
  for (let i = n - 1; i >= 0; i--) {
    const agora = new Array(m + 1).fill(false);
    for (let j = m; j >= 0; j--) {
      if (padrao[i] !== '**') agora[j] = j < m && casaParte(padrao[i], caminho[j]) && depois[j + 1];
      else if (i === n - 1) agora[j] = j < m;
      else agora[j] = depois[j] || (j < m && agora[j + 1]);
    }
    depois = agora;
  }
  return depois[0];
}

/** Uma parte do padrão (sem "/"), em que só "*" é curinga, contra um nome. */
function casaParte(padrao, nome) {
  let p = 0;
  let n = 0;
  let estrela = -1;
  let retomada = 0;
  while (n < nome.length) {
    if (padrao[p] === '*') {
      estrela = p;
      p += 1;
      retomada = n;
    } else if (p < padrao.length && padrao[p] === nome[n]) {
      p += 1;
      n += 1;
    } else if (estrela >= 0) {
      p = estrela + 1;
      retomada += 1;
      n = retomada;
    } else {
      return false;
    }
  }
  while (padrao[p] === '*') p += 1;
  return p === padrao.length;
}

/** Caminho que o git não lista assim, ou que outra ferramenta leria diferente: na dúvida, é protegido. */
export function caminhoEstranho(caminho) {
  return caminho === ''
    || caminho.startsWith('/')
    || caminho.startsWith('"')
    || caminho.includes('\0')
    || caminho.split('/').some((parte) => parte === '' || parte === '.' || parte === '..');
}

/** Sem a lista caminhos.protegidos do config (só textos; vazia, se não houver), nenhuma conferência roda: lança. */
function exigirExtras(extras, quem) {
  if (!Array.isArray(extras) || !extras.every((p) => typeof p === 'string')) {
    throw new Error(`${quem}: extras precisa ser a lista caminhos.protegidos do config (vazia, se não houver)`);
  }
}

/**
 * O caminho (relativo à raiz, como o git lista) é protegido? Confere PROTEGIDOS_RAIZ, PROTEGIDOS_EM_QUALQUER_PASTA
 * e os extras do config (caminhos.protegidos; obrigatório, mesmo vazio) pela dobra (dobrar): num disco que não
 * diferencia maiúsculas, "Claude.md" é lido como CLAUDE.md, e no APFS o "AGENTS.md" com o s longo (U+017F) também.
 * Um padrão terminado em "/" protege também um arquivo ou link com o nome da pasta. Fecha na dúvida: caminho vazio,
 * absoluto, entre aspas (nome citado pelo core.quotePath), com NUL ou com uma parte vazia, "." ou ".." conta como
 * protegido, no nome cru ou no dobrado (os pontos e a barra de largura total viram "." e "/" na dobra). Um "./" na
 * frente é tirado antes.
 */
export function ehProtegido(caminho, extras) {
  exigirExtras(extras, 'ehProtegido');
  if (typeof caminho !== 'string') return true;
  const normal = caminho.startsWith('./') ? caminho.slice(2) : caminho;
  if (caminhoEstranho(normal) || caminhoEstranho(dobrar(normal))) return true;
  const casa = (padrao) => casaGlob(padrao, normal, { ignorarCaixa: true })
    || (padrao.endsWith('/') && casaGlob(padrao.slice(0, -1), normal, { ignorarCaixa: true }));
  return PROTEGIDOS_RAIZ.some(casa)
    || PROTEGIDOS_EM_QUALQUER_PASTA.some((p) => casa(`**/${p}`))
    || extras.some(casa);
}

/**
 * Caractere que fica como está no JSON de nomeSeguro: letra (com acento), número, espaço, ".", "_", "/" e "-". Os
 * ignoráveis (\p{Default_Ignorable_Code_Point}) ficam de fora: há letras e marcas invisíveis entre eles.
 */
const CARACTERE_LEGIVEL = /^(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}\p{N} ._/-]$/u;
const ESCAPE_CURTO = Object.freeze({ '\n': '\\n', '\r': '\\r', '\t': '\\t' });

/** O caractere como \uXXXX, uma por unidade UTF-16: o JSON.parse devolve o caractere. */
function escaparUnidades(c) {
  let escapado = '';
  for (let i = 0; i < c.length; i++) escapado += `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`;
  return escapado;
}

/**
 * O que o GitHub transformaria em link num nome só com [A-Za-z0-9._/-]: "www." no começo ou depois de "_" (o autolink
 * do GFM vale no começo, depois de espaço e depois de *, _, ~ e "("; dos quatro, só o "_" cabe no nome cru) e
 * "GH-<n>" sem letra nem número grudado antes, que liga a issue n e deixa uma referência na linha do tempo dela. Sem
 * diferenciar maiúsculas.
 */
const VIRA_LINK = /(?:^|_)www\.|(?<![A-Za-z0-9])gh-\d/i;

/**
 * Nome de arquivo para um texto público (comentário, resumo, anotação). Só com [A-Za-z0-9._/-] e sem nada de
 * VIRA_LINK, sai como está. O resto sai em JSON, cortado em 120 caracteres: letra com acento e espaço ficam legíveis;
 * quebra de linha, retorno e tabulação viram \n, \r e \t; qualquer outro caractere vira \uXXXX (aspas, crase, @, #,
 * <, >, colchetes, os invisíveis e os que mudam a direção do texto), e também o ponto de todo "www." e o traço do
 * "GH-<n>" de VIRA_LINK (sem diferenciar maiúsculas), que o GitHub transformaria em link. Assim o nome não quebra a linha nem
 * vira menção, link de endereço, referência de issue ou marcador da esteira, e JSON.parse devolve o nome original
 * quando não houve corte. Fica só de exibição: "_x_" e "__init__" saem com ênfase, e um prefixo de SHA vira link do
 * commit.
 */
export function nomeSeguro(caminho) {
  const texto = String(caminho ?? '');
  if (/^[A-Za-z0-9._/-]+$/.test(texto) && !VIRA_LINK.test(texto)) return texto;
  const corpo = Array.from(texto, (c) => {
    if (CARACTERE_LEGIVEL.test(c)) return c;
    if (Object.hasOwn(ESCAPE_CURTO, c)) return ESCAPE_CURTO[c];
    return escaparUnidades(c);
  }).join('')
    .replace(/(www)\./gi, (_, www) => `${www}${escaparUnidades('.')}`)
    .replace(/(?<![A-Za-z0-9])(gh)-(?=\d)/gi, (_, gh) => `${gh}${escaparUnidades('-')}`);
  return truncar(`"${corpo}"`, 120);
}

/**
 * Dos caminhos (relativos à raiz, como o git ou a API listam), os protegidos, pela regra do ehProtegido: os fixos e
 * os extras do config (caminhos.protegidos; obrigatório, mesmo vazio, e conferido antes de olhar a lista). Na dúvida
 * (caminho estranho ou que não é texto), conta como protegido. Devolve cada um como veio, na ordem; um nome cru só vai
 * para texto público por nomeSeguro.
 */
export function arquivosProibidos(arquivos, extras) {
  exigirExtras(extras, 'arquivosProibidos');
  const lista = arquivos ?? [];
  if (!Array.isArray(lista)) throw new Error('arquivosProibidos: arquivos precisa ser uma lista de caminhos');
  return lista.filter((caminho) => ehProtegido(caminho, extras));
}

// Os formatos de segredo e a busca por eles (acharSegredos) moram em segredos.mjs, sem nenhum import: o gancho de
// envio leva uma cópia dele para fora do workspace. Daqui, a mesma função e a mesma lista.
export { PADROES_SEGREDO, acharSegredos } from './segredos.mjs';

/**
 * O que falta no ruleset da base (branches.base do config) para a esteira acordar o Claude numa obra (lista vazia =
 * pode). regras = resposta de GET /repos/{o}/{r}/rules/branches/{base} (lista de { type, parameters }); checks =
 * ci.checks do config, os checks que o ruleset precisa exigir (obrigatório: nenhum nome de check fica no código).
 * Confere os PARÂMETROS que de fato impedem merge sem o dono, não só o tipo das regras. No B+, a App de envio só tem
 * Contents e o autor dos PRs da esteira é o github-actions[bot], nunca o dono: sem pelo menos 1 aprovação, sem a
 * revisão de Code Owners ou sem descartar a aprovação velha, um PR da esteira entraria na base sem o dono revisar o
 * que foi mesclado.
 */
export const REGRAS_EXIGIDAS_BASE = Object.freeze(['pull_request', 'non_fast_forward']);

export function regrasFaltandoNaBase(regras, checks) {
  if (!Array.isArray(checks) || !checks.length || !checks.every((nome) => typeof nome === 'string' && nome)) {
    throw new Error('regrasFaltandoNaBase: checks precisa ser a lista ci.checks do config (pelo menos um nome)');
  }
  const lista = Array.isArray(regras) ? regras.filter((r) => r && typeof r === 'object') : [];
  const falta = REGRAS_EXIGIDAS_BASE.filter((t) => !lista.some((r) => r.type === t));
  const prs = lista.filter((r) => r.type === 'pull_request').map((r) => r.parameters ?? {});
  if (prs.length) {
    if (!prs.some((p) => Number(p.required_approving_review_count) >= 1)) falta.push('pelo menos 1 aprovação no PR');
    if (!prs.some((p) => p.require_code_owner_review === true)) falta.push('revisão de Code Owners');
    if (!prs.some((p) => p.dismiss_stale_reviews_on_push === true)) falta.push('descartar aprovação velha a cada push');
  }
  const exigidos = new Set(lista
    .filter((r) => r.type === 'required_status_checks')
    .flatMap((r) => (Array.isArray(r.parameters?.required_status_checks) ? r.parameters.required_status_checks : []))
    .map((c) => c?.context));
  for (const nome of new Set(checks)) if (!exigidos.has(nome)) falta.push(`check obrigatório ${nome}`);
  return falta;
}
