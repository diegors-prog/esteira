// Config v2 da esteira (.esteira/config.json do repositório alvo): valida campo a campo, aplica os padrões e devolve o
// config normalizado. Lê o arquivo (lerConfigDoArquivo) e o ESTEIRA_CONFIG (lerConfig).
//
// Quem lê o arquivo: só o decidir (autorizar.mjs), o job desbloquear e a guarda (guarda-main.mjs), cada um do seu
// checkout (a branch padrão no decidir e no desbloquear, a base na guarda). Os outros passos recebem o JSON já
// validado em ESTEIRA_CONFIG (a saída config
// do decidir) por lerConfig(), que valida de novo: a normalização é idempotente. No ajustar e no corrigir-ci, o
// workspace é a branch do PR, e o arquivo de lá pode ter sido mudado pela própria obra. O config.test trava essa lista.
//
// Importa só lib.mjs e schemas.mjs; o lib nunca importa este arquivo (sem ciclo).

import { readFileSync } from 'node:fs';
import {
  PREFIXO_BRANCH,
  PROTEGIDOS_EM_QUALQUER_PASTA,
  PROTEGIDOS_RAIZ,
  REGEX_BASE,
  REGEX_CHAVE_ORIGEM,
  casaGlob,
  ehProtegido,
  normalizarComando,
  truncar,
} from './lib.mjs';
import { ESPECIALISTAS } from './schemas.mjs';

export const VERSAO_CONFIG = 2;
export const ARQUIVO_CONFIG = '.esteira/config.json';

// ---------------------------------------------------------------------------
// Padrões e regras
// ---------------------------------------------------------------------------

function congelar(valor) {
  if (valor !== null && typeof valor === 'object') {
    for (const filho of Object.values(valor)) congelar(filho);
    Object.freeze(valor);
  }
  return valor;
}

/** O que o núcleo aplica quando o campo falta. Campo sem padrão é obrigatório. */
export const PADROES = congelar({
  stack: { node: '22' },
  caminhos: { protegidos: [] },
  modelos: { triagem: 'sonnet', obra: 'opus' },
  rodadas_perguntas: 2,
  especialistas: [...ESPECIALISTAS],
  comandos: {
    aprovar: ['aprovado', 'aprovada', 'aprovo', 'pode implementar'],
    tentar_de_novo: ['tentar de novo', 'tenta de novo'],
  },
  aviso: { canal: 'nenhum', origens: {} },
});

/** Login do GitHub; comparado sem diferenciar maiúsculas, como o GitHub faz. */
export const REGEX_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const PERMISSOES = Object.freeze(['pedir', 'responder', 'aprovar']);
export const CREDENCIAL = 'assinatura';

/**
 * O nome da App de envio no endereço dela (o slug): letras minúsculas, números e hífen, sem hífen nas pontas, até 34
 * caracteres. O bot dela é <slug>[bot], que o portão do corrigir-ci reconhece como quem enviou a obra.
 */
export const REGEX_APP_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,32}[a-z0-9])?$/;

/**
 * Slugs que nunca são a App de envio: o bot do GITHUB_TOKEN, o do Dependabot e o app do Claude. A App é do dono do
 * repositório; com um destes, o portão do corrigir-ci trataria como da esteira um push que não é dela.
 */
export const SLUGS_RECUSADOS = Object.freeze(['github-actions', 'dependabot', 'claude']);

/**
 * A base precisa ser a branch padrão do repositório (o decidir confere em execução). A regra do nome mora no lib.mjs,
 * porque a 1ª linha do alerta da guarda usa a mesma; daqui ela só é reexportada.
 */
export { REGEX_BASE };

/** Versão maior do Node, como texto. */
export const REGEX_NODE = /^(?:2[2-9]|30)$/;

/**
 * Comando de verificação. Vira Bash(<comando>) nas obras, por isso o conjunto de caracteres é fechado: sem aspas,
 * crase, $, ;, &, barra vertical, parênteses, vírgula nem quebra de linha.
 */
export const REGEX_COMANDO = /^[A-Za-z0-9][A-Za-z0-9 ._/*:=@+-]{0,99}$/;

/**
 * Programas que não abrem um comando de verificação: rede, git e gh, sudo, o que baixa e roda um pacote (npx, bunx,
 * pnpx; o corepack roda o gerenciador que for, também o dlx dele) e os embrulhos que rodam o comando que vem depois
 * (env, timeout, xargs...): com eles, qualquer programa passaria.
 */
export const PRIMEIRAS_PALAVRAS_PROIBIDAS = Object.freeze([
  'git', 'gh', 'curl', 'wget', 'sudo', 'sh', 'bash', 'env', 'npx', 'bunx', 'pnpx', 'corepack',
  'command', 'exec', 'eval', 'builtin', 'xargs', 'timeout', 'time', 'nice', 'nohup', 'stdbuf', 'setsid', 'doas', 'su',
  'busybox',
]);

/**
 * Os equivalentes de npx e bunx em duas palavras (programa e subcomando): baixam e rodam um pacote (dlx, x, create,
 * init) ou rodam qualquer programa (exec, explore). Com npm, pnpm, yarn ou bun, nenhuma palavra do comando pode ser um
 * desses subcomandos, e o * tem lugar certo (ver problemaDoGerenciador).
 */
export const DUAS_PALAVRAS_PROIBIDAS = Object.freeze([
  'npm exec', 'npm x', 'npm explore', 'npm init', 'npm create',
  'pnpm dlx', 'pnpm exec', 'pnpm create',
  'yarn dlx', 'yarn exec', 'yarn create',
  'bun x', 'bun exec', 'bun create',
]);

/**
 * Abreviações e apelidos que o npm resolve para exec, explore, init e create (o deref do npm 10 e 11): "npm exe -- x"
 * é o "npm exec -- x". Valem como as formas de DUAS_PALAVRAS_PROIBIDAS.
 */
export const APELIDOS_DO_NPM = Object.freeze({
  exe: 'exec',
  explo: 'explore',
  explor: 'explore',
  ini: 'init',
  inn: 'init',
  inni: 'init',
  innit: 'init',
  cr: 'create',
  cre: 'create',
  crea: 'create',
  creat: 'create',
});

/** npm, pnpm, yarn e bun: os programas das formas de duas palavras. */
const GERENCIADORES = new Set(DUAS_PALAVRAS_PROIBIDAS.map((forma) => forma.split(' ')[0]));

/** No npm, o run, os apelidos rum e urn, o "ur" (abreviação do urn) e as abreviações de run-script ("run-"... "run-scrip"). */
const rodaScriptNoNpm = (palavra) =>
  ['run', 'rum', 'urn', 'ur'].includes(palavra) || (palavra.startsWith('run-') && 'run-script'.startsWith(palavra));

/**
 * Por gerenciador, os subcomandos que rodam um script pelo nome que vem depois ("npm run lint"), com a palavra como
 * veio. O npm, antes de procurar o subcomando, troca cada maiúscula por "-" e a minúscula: "runScript" vira run-script
 * e "runS" vira run-s. A palavra em minúsculas também é conferida, por cautela ("RUN"). No pnpm, o run-script é
 * apelido do run. No yarn e no bun, só o run: neles, "run-e2e" e "rum" são nomes de script.
 */
const RODA_SCRIPT = Object.freeze({
  npm: (palavra) => rodaScriptNoNpm(palavra.toLowerCase()) || rodaScriptNoNpm(palavra.replace(/[A-Z]/g, (letra) => `-${letra.toLowerCase()}`)),
  pnpm: (palavra) => ['run', 'run-script'].includes(palavra.toLowerCase()),
  yarn: (palavra) => palavra.toLowerCase() === 'run',
  bun: (palavra) => palavra.toLowerCase() === 'run',
});

/** Palavra que é uma atribuição de variável ("CI=1"; também "X+=1", que o bash aceita na frente de um comando). */
const ATRIBUICAO = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** Padrão de caminho (editáveis e protegidos extras): relativo à raiz, sem "..". */
export const REGEX_PADRAO_CAMINHO = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/*-]{1,200}$/;

/** O name: do workflow que verifica o push no repositório alvo (o abrir-pr procura a execução por esse nome). */
export const REGEX_CI_WORKFLOW = /^[^'"\n\r]{1,100}$/;

/** Nome de um check exigido no ruleset da base. */
export const REGEX_CI_CHECK = /^[^'"\n\r,]{1,100}$/;
export const CHECK_DO_PIN = 'esteira-pin';

/** Cópia do REGRA_MODELO do montar-args.mjs, que confere o modelo de novo; o config.test exige as duas iguais. */
export const REGEX_MODELO = /^(haiku|sonnet|opus|claude-[a-z0-9.-]{3,60})$/;

export const TAMANHOS = Object.freeze(['P', 'M']);
export const CANAIS = Object.freeze(['telegram', 'webhook', 'nenhum']);

/** Quanto do valor do usuário uma mensagem de erro mostra (as anotações são públicas). */
export const LIMITE_ECO = 60;

/** Quantos erros o resumo da execução lista; o resto vira "(+N)". */
export const MAX_ERROS_NO_RESUMO = 50;

const MAX_ERROS_NA_MENSAGEM = 10;

const CHAVES_RAIZ = Object.freeze([
  'versao', 'pessoas', 'auth', 'app', 'branches', 'stack', 'verificacao', 'caminhos', 'ci', 'modelos', 'rodadas_perguntas',
  'implementar_tamanhos', 'especialistas', 'comandos', 'aviso',
]);

/** Chaves que mudaram de nome ou saíram: o erro de chave desconhecida leva a dica. */
const DICAS = Object.freeze({
  max_rodadas_perguntas: 'max_rodadas_perguntas virou rodadas_perguntas',
  branch_base: 'branch_base virou branches.base',
  'branches.prefixos': 'branches.prefixos saiu: as branches da esteira são sempre esteira/<n>-<slug>',
});

/** Chaves reservadas para uma versão seguinte: têm a sua frase, no lugar de chave desconhecida. */
const RESERVADAS = Object.freeze({
  limites: 'limites chega na v0.2',
  'stack.python': 'stack.python chega na v0.2',
  'stack.go': 'stack.go chega na v0.2',
});

// ---------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------

const ehObjeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor);

/** Valor de uma chave própria do objeto: nada vem do protótipo. */
const proprio = (objeto, chave) => (Object.hasOwn(objeto, chave) ? objeto[chave] : undefined);

/** Sem repetidos; vale a 1ª ocorrência. */
const semRepetidos = (lista) => [...new Set(lista)];

/** Caractere de controle, invisível, de direção do texto, separador de linha ou metade solta de um par UTF-16. */
const INVISIVEL = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const INVISIVEIS = new RegExp(INVISIVEL.source, 'gu');

function emTexto(valor) {
  if (typeof valor === 'string') return valor;
  try {
    return JSON.stringify(valor) ?? String(valor);
  } catch {
    return Object.prototype.toString.call(valor);
  }
}

function escaparUnidades(caractere) {
  let escapado = '';
  for (let i = 0; i < caractere.length; i++) escapado += `\\u${caractere.charCodeAt(i).toString(16).padStart(4, '0')}`;
  return escapado;
}

/**
 * Valor do usuário numa mensagem: em JSON (texto entre aspas), cortado em LIMITE_ECO caracteres, e com os caracteres
 * de controle, invisíveis e de direção do texto escritos como \uXXXX. A mensagem fica numa linha e mostra o que de fato
 * está no config.
 */
function citar(valor) {
  const json = typeof valor === 'string'
    ? JSON.stringify(truncar(valor, LIMITE_ECO))
    : truncar(emTexto(valor), LIMITE_ECO);
  return json.replace(INVISIVEIS, escaparUnidades);
}

/** Texto que segue a regra, sem caractere invisível ou de controle e sem espaço nas pontas. */
function textoLimpo(valor, regra) {
  return typeof valor === 'string' && regra.test(valor) && !INVISIVEL.test(valor) && valor.trim() === valor;
}

/** Erro para cada chave fora da lista: em qualquer nível, uma chave desconhecida é erro. */
function conferirChaves(objeto, aceitas, prefixo, erros) {
  for (const chave of Object.keys(objeto)) {
    if (aceitas.includes(chave)) continue;
    const caminho = `${prefixo}${chave}`;
    if (Object.hasOwn(RESERVADAS, caminho)) erros.push(RESERVADAS[caminho]);
    else if (Object.hasOwn(DICAS, caminho)) erros.push(`chave desconhecida: ${citar(caminho)} (${DICAS[caminho]})`);
    else erros.push(`chave desconhecida: ${citar(caminho)}`);
  }
}

/**
 * Bloco do config. Ausente vira {}: os campos dele recebem o padrão ou dizem o que falta. Outro tipo, inclusive null,
 * é erro (nada de aplicar padrão em silêncio).
 */
function bloco(bruto, nome, aceitas, erros) {
  const valor = proprio(bruto, nome);
  if (valor === undefined) return {};
  if (!ehObjeto(valor)) {
    erros.push(`${nome}: precisa ser um objeto`);
    return null;
  }
  conferirChaves(valor, aceitas, `${nome}.`, erros);
  return valor;
}

/** Algum campo ficou sem valor sem que um erro fosse registrado? Na dúvida, a config não passa. */
function temBuraco(valor) {
  if (valor === undefined || valor === null) return true;
  return typeof valor === 'object' && Object.values(valor).some(temBuraco);
}

// ---------------------------------------------------------------------------
// Campos
// ---------------------------------------------------------------------------

function validarPode(pessoa, prefixo, erros) {
  if (ehObjeto(pessoa)) conferirChaves(pessoa, ['pode'], `${prefixo}.`, erros);
  const pode = ehObjeto(pessoa) ? proprio(pessoa, 'pode') : undefined;
  if (!Array.isArray(pode) || pode.length === 0) {
    erros.push(`${prefixo}.pode: lista não vazia com pedir, responder ou aprovar`);
    return undefined;
  }
  const desconhecidas = pode.filter((permissao) => !PERMISSOES.includes(permissao));
  for (const permissao of desconhecidas) erros.push(`${prefixo}.pode: permissão desconhecida: ${citar(permissao)}`);
  return desconhecidas.length ? undefined : PERMISSOES.filter((permissao) => pode.includes(permissao));
}

function validarPessoas(valor, erros) {
  if (!ehObjeto(valor) || Object.keys(valor).length === 0) {
    erros.push('pessoas: precisa de pelo menos uma pessoa');
    return undefined;
  }
  const saida = [];
  const vistos = new Set();
  let ok = true;
  for (const login of Object.keys(valor)) {
    if (login.includes('@') || login.includes('/')) {
      erros.push(`pessoas: ${citar(login)}: equipes chegam com a versão de time`);
      ok = false;
      continue;
    }
    if (!REGEX_LOGIN.test(login)) {
      erros.push(`pessoas: login inválido: ${citar(login)}`);
      ok = false;
      continue;
    }
    if (vistos.has(login.toLowerCase())) {
      erros.push(`pessoas: login repetido (maiúsculas não contam): ${citar(login)}`);
      ok = false;
    }
    vistos.add(login.toLowerCase());
    const pode = validarPode(valor[login], `pessoas.${login}`, erros);
    if (pode) saida.push([login, { pode }]);
    else ok = false;
  }
  return ok ? Object.fromEntries(saida) : undefined;
}

/**
 * auth e a regra cruzada da assinatura: só o titular entra em pessoas. Nas obras, o disparo interno do
 * github-actions[bot] e o push da App continuam valendo. O titular sai com a grafia da chave de pessoas.
 */
function validarAuth(bruto, pessoas, erros) {
  const auth = bloco(bruto, 'auth', ['credencial', 'titular'], erros);
  if (!auth) return undefined;
  const credencial = proprio(auth, 'credencial');
  if (credencial === 'api') erros.push('auth.credencial: "api" chega na v0.2');
  else if (credencial === 'oidc') erros.push('auth.credencial: "oidc" é reservado para a versão de time');
  else if (credencial !== CREDENCIAL) erros.push('auth.credencial: use "assinatura"');

  const pedido = proprio(auth, 'titular');
  let titular;
  if (typeof pedido === 'string' && REGEX_LOGIN.test(pedido)) {
    // Com pessoas inválido, o erro de pessoas já basta; o titular é conferido quando pessoas passar.
    titular = pessoas
      ? Object.keys(pessoas).find((login) => login.toLowerCase() === pedido.toLowerCase())
      : pedido;
  }
  if (titular === undefined) erros.push('auth.titular: precisa ser a pessoa de pessoas');

  const brutas = proprio(bruto, 'pessoas');
  if (credencial === CREDENCIAL && ehObjeto(brutas) && Object.keys(brutas).length > 1) {
    erros.push('pessoas: com a credencial "assinatura", só o titular entra em pessoas');
  }
  return credencial === CREDENCIAL && titular !== undefined ? { credencial, titular } : undefined;
}

/**
 * app: a App de envio, que faz o push das obras (B+), com o número dela (App ID) e o nome no endereço (slug). Sem
 * padrão: cada repositório usa a sua. O número não é segredo; a chave privada fica no segredo ESTEIRA_APP_PRIVATE_KEY.
 */
function validarApp(bruto, erros) {
  const app = bloco(bruto, 'app', ['id', 'slug'], erros);
  if (!app) return undefined;
  const id = proprio(app, 'id');
  const idOk = Number.isSafeInteger(id) && id > 0;
  if (!idOk) erros.push('app.id: o número da App de envio (App ID), um inteiro positivo, sem aspas');
  const slug = proprio(app, 'slug');
  let slugOk = typeof slug === 'string' && REGEX_APP_SLUG.test(slug);
  if (!slugOk) erros.push('app.slug: o nome da App de envio no endereço (slug), com letras minúsculas, números e hífen');
  else if (SLUGS_RECUSADOS.includes(slug)) {
    erros.push(`app.slug: ${citar(slug)} não é a App de envio; use a App que você criou para a esteira`);
    slugOk = false;
  }
  return idOk && slugOk ? { id, slug } : undefined;
}

function validarBranches(bruto, erros) {
  const branches = bloco(bruto, 'branches', ['base'], erros);
  if (!branches) return undefined;
  const base = proprio(branches, 'base');
  if (typeof base !== 'string' || !REGEX_BASE.test(base)) {
    erros.push('branches.base: nome de branch inválido');
    return undefined;
  }
  const minusculas = base.toLowerCase();
  if (minusculas === PREFIXO_BRANCH.slice(0, -1) || minusculas.startsWith(PREFIXO_BRANCH)) {
    erros.push('branches.base: a base não pode ser uma branch da esteira');
    return undefined;
  }
  return { base };
}

function validarStack(bruto, erros) {
  const stack = bloco(bruto, 'stack', ['node'], erros);
  if (!stack) return undefined;
  const node = proprio(stack, 'node');
  if (node === undefined) return { node: PADROES.stack.node };
  if (typeof node === 'string' && REGEX_NODE.test(node)) return { node };
  erros.push('stack.node: use a versão maior do Node, de "22" a "30", entre aspas');
  return undefined;
}

/**
 * As palavras do comando: as atribuições da frente ("FOO=1 git push" abre com git) e, separadas, as do programa em
 * diante. Só com atribuições, não há programa (e todas são conferidas como atribuição).
 */
function separarAtribuicoes(comando) {
  const palavras = comando.split(' ').filter(Boolean);
  const inicio = palavras.findIndex((palavra) => !ATRIBUICAO.test(palavra));
  if (inicio === -1) return { atribuicoes: palavras, doPrograma: [] };
  return { atribuicoes: palavras.slice(0, inicio), doPrograma: palavras.slice(inicio) };
}

/** O subcomando proibido (de DUAS_PALAVRAS_PROIBIDAS ou de APELIDOS_DO_NPM) que a palavra é, ou null. */
function subcomandoProibido(programa, palavra) {
  const minuscula = palavra.toLowerCase();
  const nome = programa === 'npm' ? APELIDOS_DO_NPM[minuscula] ?? minuscula : minuscula;
  return DUAS_PALAVRAS_PROIBIDAS.includes(`${programa} ${nome}`) ? nome : null;
}

/**
 * npm, pnpm, yarn e bun, que leem as opções em qualquer lugar e não dizem quais levam valor:
 * - nenhuma palavra, em lugar nenhum, é um subcomando de DUAS_PALAVRAS_PROIBIDAS ou um apelido dele (APELIDOS_DO_NPM):
 *   uma opção com valor ("npm --prefix x exec") e o "--" ("npm -- exec") empurram o subcomando para a frente;
 * - o * só vale depois de um "--" que vem logo depois do script, sem opção antes ("npm run lint -- *"): sem script, o
 *   * vira o subcomando (com um arquivo "exec" na pasta, "npm -- *" vira "npm -- exec ..."); depois de "run" sem o
 *   nome, vira o script (qualquer um, também o "env" do npm); com uma opção antes, ela pode levar valor
 *   ("npm --prefix x -- *").
 * Devolve { ate, motivo } (a palavra do problema, contada no resto, e o porquê) ou null.
 */
function problemaDoGerenciador(programa, resto) {
  const subcomando = resto.findIndex((parte) => subcomandoProibido(programa, parte));
  if (subcomando !== -1) {
    const palavra = resto[subcomando].toLowerCase();
    const nome = subcomandoProibido(programa, palavra);
    const qual = nome === palavra ? `"${programa} ${nome}"` : `"${palavra}", que é o "${programa} ${nome}",`;
    return {
      ate: subcomando,
      motivo: `${qual} baixa ou roda outro programa; essa palavra não vale em lugar nenhum do comando, nem como argumento. Ponha o comando num script do package.json e use "${programa} run <script>"`,
    };
  }
  const estrela = resto.findIndex((parte) => parte.includes('*'));
  if (estrela === -1) return null;
  const separador = resto.indexOf('--');
  const exemplo = `como em "${programa} test -- *"`;
  if (separador === -1 || estrela < separador) {
    return { ate: estrela, motivo: `com ${programa}, o * só vale depois de um "--" que vem logo depois do script, ${exemplo}` };
  }
  const antes = resto.slice(0, separador);
  const opcao = antes.find((parte) => parte.startsWith('-'));
  if (opcao) {
    return {
      ate: estrela,
      motivo: `com a opção ${citar(opcao)} antes do "--", o * não vale (a opção pode levar um valor e trocar o subcomando); ponha a opção num script do package.json e use "${programa} run <script> -- *"`,
    };
  }
  if (!antes.length) return { ate: estrela, motivo: `falta o script antes do "--", ${exemplo}` };
  if (antes.length === 1 && RODA_SCRIPT[programa](antes[0])) {
    return { ate: estrela, motivo: `falta o nome do script entre "${antes[0]}" e o "--", como em "${programa} run test -- *"` };
  }
  return null;
}

function comandoValido(comando, erros) {
  if (typeof comando !== 'string' || !REGEX_COMANDO.test(comando)) {
    erros.push(typeof comando === 'string' && comando.length > 100
      ? `verificacao.comandos: comando com mais de 100 caracteres: ${citar(comando)}`
      : `verificacao.comandos: caractere não permitido em ${citar(comando)}`);
    return false;
  }
  // Na regra Bash(...) do Claude, o * é curinga e casa também espaços: num valor de variável ("X=* make check"), ele
  // aprovaria "X=1 npm exec <pacote> make check".
  const { atribuicoes, doPrograma } = separarAtribuicoes(comando);
  const comEstrela = atribuicoes.find((atribuicao) => atribuicao.includes('*'));
  if (comEstrela) {
    erros.push(`verificacao.comandos: ${citar(comEstrela)} não pode abrir um comando de verificação (um * no valor da variável casa qualquer coisa, também outro comando; dê um valor exato)`);
    return false;
  }
  // O nome do programa vale também depois de uma pasta (ferramentas/git), em qualquer caixa. Um * no programa casaria
  // outro programa.
  const [palavra = '', ...resto] = doPrograma;
  const programa = palavra.slice(palavra.lastIndexOf('/') + 1).toLowerCase();
  if (palavra.includes('*') || PRIMEIRAS_PALAVRAS_PROIBIDAS.includes(programa)) {
    erros.push(`verificacao.comandos: ${citar(palavra)} não pode abrir um comando de verificação`);
    return false;
  }
  const problema = GERENCIADORES.has(programa) ? problemaDoGerenciador(programa, resto) : null;
  if (problema) {
    erros.push(`verificacao.comandos: ${citar([palavra, ...resto.slice(0, problema.ate + 1)].join(' '))} não pode abrir um comando de verificação (${problema.motivo})`);
    return false;
  }
  return true;
}

function validarVerificacao(bruto, erros) {
  const verificacao = bloco(bruto, 'verificacao', ['teste', 'comandos'], erros);
  if (!verificacao) return undefined;
  const lista = proprio(verificacao, 'comandos');
  const tamanhoOk = Array.isArray(lista) && lista.length >= 1 && lista.length <= 10;
  let comandos;
  if (!tamanhoOk) erros.push('verificacao.comandos: de 1 a 10 comandos');
  else {
    const invalidos = lista.filter((comando) => !comandoValido(comando, erros));
    if (!invalidos.length) comandos = semRepetidos(lista);
  }

  const teste = proprio(verificacao, 'teste');
  if (typeof teste !== 'string' || (tamanhoOk && !lista.includes(teste))) {
    erros.push('verificacao.teste: precisa ser um dos verificacao.comandos');
    return undefined;
  }
  return comandos ? { teste, comandos } : undefined;
}

/** "./x", "a//b" e "a/./b" nunca casam um caminho como o git lista: não protegeriam nem liberariam nada. */
function temParteEstranha(padrao) {
  const semBarraFinal = padrao.endsWith('/') ? padrao.slice(0, -1) : padrao;
  return semBarraFinal.split('/').some((parte) => parte === '' || parte === '.');
}

function padraoValido(padrao, campo, erros) {
  if (typeof padrao !== 'string' || !REGEX_PADRAO_CAMINHO.test(padrao) || temParteEstranha(padrao)) {
    erros.push(`${campo}: padrão inválido: ${citar(padrao)}`);
    return false;
  }
  if (padrao.split('/').some((parte) => parte.includes('**') && parte !== '**')) {
    erros.push(`${campo}: use ** só como pasta inteira (ex.: lib/**): ${citar(padrao)}`);
    return false;
  }
  return true;
}

/** Caminho que o padrão casa, com "**" e "*" trocados por "x"; "docs/" vira "docs/x". */
function formaConcreta(padrao) {
  const completo = padrao.endsWith('/') ? `${padrao}x` : padrao;
  return completo.replace(/\*\*/g, 'x').replace(/\*/g, 'x');
}

/** Uma pasta ("x/") dá duas amostras, "x" e "x/x": "x/**" não casa "x", mas a pasta protege também um arquivo "x". */
const amostrasDe = (padrao) => (padrao.endsWith('/') ? [padrao.slice(0, -1), `${padrao}x`] : [padrao]);

/** Qual protegido cobre o caminho concreto, pela mesma regra do ehProtegido (só chamada quando ele diz sim). */
function protegidoQueCobre(caminho, extras) {
  const casa = (padrao) => casaGlob(padrao, caminho, { ignorarCaixa: true })
    || (padrao.endsWith('/') && casaGlob(padrao.slice(0, -1), caminho, { ignorarCaixa: true }));
  return PROTEGIDOS_RAIZ.find(casa)
    ?? PROTEGIDOS_EM_QUALQUER_PASTA.find((padrao) => casa(`**/${padrao}`))
    ?? extras.find(casa)
    ?? caminho;
}

/**
 * O protegido (fixo ou extra) em que o editável cai, ou null. É uma aproximação por amostras, porque a interseção
 * exata de dois globs é cara e frágil; em execução, o protegido vence sempre. O editável cai num protegido quando:
 *  1. casa, sem diferenciar maiúsculas, uma amostra: "<pasta>" e "<pasta>/x" de cada pasta fixa da raiz, cada
 *     arquivo fixo da raiz, CLAUDE.md, CLAUDE.local.md, AGENTS.md, ".claude" e ".claude/x" na raiz, e a forma
 *     concreta de cada extra;
 *  2. ou a forma concreta dele é protegida (ehProtegido).
 * Assim "lib/**" passa, e "*.md", ".git*", ".github/**", "docs/CLAUDE.md" e um extra dentro do editável não passam.
 * editavel e extras já validados (o ehProtegido lança sem uma lista de textos).
 */
export function sobreposicaoComProtegido(editavel, extras) {
  const amostras = [...PROTEGIDOS_RAIZ, ...PROTEGIDOS_EM_QUALQUER_PASTA, ...extras].flatMap((protegido) => (
    amostrasDe(protegido).map((amostra) => ({ caminho: formaConcreta(amostra), protegido }))
  ));
  const achada = amostras.find(({ caminho }) => casaGlob(editavel, caminho, { ignorarCaixa: true }));
  if (achada) return achada.protegido;
  const concreto = formaConcreta(editavel);
  return ehProtegido(concreto, extras) ? protegidoQueCobre(concreto, extras) : null;
}

function editavelValido(padrao, extras, erros) {
  if (!padraoValido(padrao, 'caminhos.editaveis', erros)) return false;
  if (/^[*/]+$/.test(padrao)) {
    erros.push(`caminhos.editaveis: ${citar(padrao)} libera o repositório inteiro`);
    return false;
  }
  const protegido = sobreposicaoComProtegido(padrao, extras);
  if (protegido !== null) {
    erros.push(`caminhos.editaveis: ${citar(padrao)} cai no caminho protegido ${citar(protegido)}`);
    return false;
  }
  return true;
}

function validarCaminhos(bruto, erros) {
  const caminhos = bloco(bruto, 'caminhos', ['editaveis', 'protegidos'], erros);
  if (!caminhos) return undefined;
  // Os extras são lidos antes, porque a sobreposição usa os válidos; os erros deles saem depois dos editáveis.
  const errosDosExtras = [];
  const brutos = proprio(caminhos, 'protegidos');
  let protegidos;
  let extras = [];
  if (brutos === undefined) protegidos = [...PADROES.caminhos.protegidos];
  else if (!Array.isArray(brutos) || brutos.length > 30) errosDosExtras.push('caminhos.protegidos: até 30 padrões');
  else {
    extras = brutos.filter((padrao) => padraoValido(padrao, 'caminhos.protegidos', errosDosExtras));
    if (extras.length === brutos.length) protegidos = semRepetidos(brutos);
  }

  const lista = proprio(caminhos, 'editaveis');
  let editaveis;
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 30) erros.push('caminhos.editaveis: de 1 a 30 padrões');
  else {
    const invalidos = lista.filter((padrao) => !editavelValido(padrao, extras, erros));
    if (!invalidos.length) editaveis = semRepetidos(lista);
  }
  erros.push(...errosDosExtras);
  return editaveis && protegidos ? { editaveis, protegidos } : undefined;
}

function validarCi(bruto, erros) {
  const ci = bloco(bruto, 'ci', ['workflow', 'checks'], erros);
  if (!ci) return undefined;
  const workflow = proprio(ci, 'workflow');
  const workflowOk = textoLimpo(workflow, REGEX_CI_WORKFLOW);
  if (!workflowOk) erros.push('ci.workflow: nome da CI com 1 a 100 caracteres, sem aspas nem quebra de linha');

  const lista = proprio(ci, 'checks');
  let checks;
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 10) erros.push('ci.checks: de 1 a 10 nomes');
  else {
    const invalidos = lista.filter((nome) => !textoLimpo(nome, REGEX_CI_CHECK));
    for (const nome of invalidos) erros.push(`ci.checks: nome inválido: ${citar(nome)}`);
    const temPin = lista.includes(CHECK_DO_PIN);
    if (!temPin) erros.push(`ci.checks: falta "${CHECK_DO_PIN}"`);
    if (!invalidos.length && temPin) checks = semRepetidos(lista);
  }
  return workflowOk && checks ? { workflow, checks } : undefined;
}

function validarModelos(bruto, erros) {
  const modelos = bloco(bruto, 'modelos', ['triagem', 'obra'], erros);
  if (!modelos) return undefined;
  const saida = {};
  for (const campo of ['triagem', 'obra']) {
    const modelo = proprio(modelos, campo);
    if (modelo === undefined) saida[campo] = PADROES.modelos[campo];
    else if (typeof modelo === 'string' && REGEX_MODELO.test(modelo)) saida[campo] = modelo;
    else erros.push(`modelos.${campo}: modelo inválido: ${citar(modelo)}`);
  }
  return Object.keys(saida).length === 2 ? saida : undefined;
}

function validarRodadas(bruto, erros) {
  const rodadas = proprio(bruto, 'rodadas_perguntas');
  if (rodadas === undefined) return PADROES.rodadas_perguntas;
  if (Number.isInteger(rodadas) && rodadas >= 1 && rodadas <= 5) return rodadas;
  erros.push('rodadas_perguntas: inteiro de 1 a 5');
  return undefined;
}

function validarTamanhos(bruto, erros) {
  const lista = proprio(bruto, 'implementar_tamanhos');
  const regra = 'implementar_tamanhos: lista não vazia com P e/ou M';
  if (!Array.isArray(lista) || lista.length === 0) {
    erros.push(regra);
    return undefined;
  }
  const temG = lista.includes('G');
  const temOutro = lista.some((tamanho) => tamanho !== 'G' && !TAMANHOS.includes(tamanho));
  if (temG) erros.push('implementar_tamanhos: G nunca é implementado direto (a esteira divide em partes)');
  if (temOutro) erros.push(regra);
  return temG || temOutro ? undefined : semRepetidos(lista);
}

function validarEspecialistas(bruto, erros) {
  const lista = proprio(bruto, 'especialistas');
  if (lista === undefined) return [...PADROES.especialistas];
  if (!Array.isArray(lista)) {
    erros.push(`especialistas: lista (pode ser vazia) com ${ESPECIALISTAS.join(', ')}`);
    return undefined;
  }
  const desconhecidos = lista.filter((especialista) => !ESPECIALISTAS.includes(especialista));
  for (const especialista of desconhecidos) erros.push(`especialistas: desconhecido: ${citar(especialista)}`);
  return desconhecidos.length ? undefined : semRepetidos(lista);
}

function validarComandos(bruto, erros) {
  const comandos = bloco(bruto, 'comandos', ['aprovar', 'tentar_de_novo'], erros);
  if (!comandos) return undefined;
  const saida = {};
  for (const campo of ['aprovar', 'tentar_de_novo']) {
    const lista = proprio(comandos, campo);
    if (lista === undefined) {
      saida[campo] = [...PADROES.comandos[campo]];
      continue;
    }
    if (!Array.isArray(lista) || lista.length < 1 || lista.length > 10
      || lista.some((frase) => typeof frase !== 'string' || Array.from(frase).length > 40)) {
      erros.push(`comandos.${campo}: de 1 a 10 frases de até 40 caracteres`);
      continue;
    }
    let ok = true;
    for (const frase of lista) {
      // Uma frase com @claude faria a resposta da pessoa acordar o Claude no modo menção.
      let problema = null;
      if (/@claude/i.test(frase)) problema = 'não pode ter @claude';
      else if (!normalizarComando(frase)) problema = 'fica vazio depois de normalizado';
      if (problema) {
        erros.push(`comandos.${campo}: ${citar(frase)} ${problema}`);
        ok = false;
      }
    }
    if (ok) saida[campo] = semRepetidos(lista);
  }
  return Object.keys(saida).length === 2 ? saida : undefined;
}

/** Rótulo de uma origem, mostrado ao Claude no contexto: de 1 a 40 caracteres visíveis, numa linha só. */
function rotuloValido(rotulo) {
  return typeof rotulo === 'string' && !INVISIVEL.test(rotulo) && rotulo.trim() !== '' && Array.from(rotulo).length <= 40;
}

/** Chave = o adaptador do marcador <!-- esteira:origem=<chave> -->. Quem usa o rótulo o lê só por Object.hasOwn. */
function validarOrigens(origens, erros) {
  if (origens === undefined) return {};
  if (!ehObjeto(origens)) {
    erros.push('aviso.origens: precisa ser um objeto');
    return undefined;
  }
  const chaves = Object.keys(origens);
  if (chaves.length > 10) {
    erros.push('aviso.origens: até 10 origens');
    return undefined;
  }
  let ok = true;
  for (const chave of chaves) {
    if (!REGEX_CHAVE_ORIGEM.test(chave)) {
      erros.push(`aviso.origens: chave inválida: ${citar(chave)}`);
      ok = false;
    } else if (!rotuloValido(origens[chave])) {
      erros.push(`aviso.origens.${chave}: rótulo de 1 a 40 caracteres numa linha só`);
      ok = false;
    }
  }
  return ok ? Object.fromEntries(chaves.map((chave) => [chave, origens[chave]])) : undefined;
}

function validarAviso(bruto, erros) {
  const aviso = bloco(bruto, 'aviso', ['canal', 'origens'], erros);
  if (!aviso) return undefined;
  let canal = proprio(aviso, 'canal');
  if (canal === undefined) canal = PADROES.aviso.canal;
  else if (!CANAIS.includes(canal)) {
    erros.push('aviso.canal: use "telegram", "webhook" ou "nenhum"');
    canal = undefined;
  }
  const origens = validarOrigens(proprio(aviso, 'origens'), erros);
  return canal !== undefined && origens !== undefined ? { canal, origens } : undefined;
}

// ---------------------------------------------------------------------------
// Validação, erros e leitura
// ---------------------------------------------------------------------------

/**
 * Valida o config bruto (o objeto do JSON). Pura e nunca lança: devolve { erros, config }.
 *  - erros: todas as mensagens juntas, prefixadas pelo campo; o valor do usuário vai entre aspas JSON, cortado em
 *    LIMITE_ECO caracteres. Com versao diferente de 2, só esse erro.
 *  - config: com erro, null; sem erro, um objeto novo e normalizado, com as chaves na ordem fixa, os padrões
 *    preenchidos e as listas sem repetidos. A entrada nunca é alterada, e validar a saída devolve a mesma saída.
 */
export function validarConfig(bruto) {
  if (!ehObjeto(bruto)) return { erros: ['o config precisa ser um objeto JSON'], config: null };
  const versao = proprio(bruto, 'versao');
  if (versao !== VERSAO_CONFIG) {
    const erro = versao === 1
      ? 'versao: a versão 1 não é aceita; veja o exemplo da v2 em modelos/config.json do núcleo'
      : 'versao: precisa ser 2';
    return { erros: [erro], config: null };
  }

  const erros = [];
  conferirChaves(bruto, CHAVES_RAIZ, '', erros);
  const pessoas = validarPessoas(proprio(bruto, 'pessoas'), erros);
  const config = {
    versao: VERSAO_CONFIG,
    pessoas,
    auth: validarAuth(bruto, pessoas, erros),
    app: validarApp(bruto, erros),
    branches: validarBranches(bruto, erros),
    stack: validarStack(bruto, erros),
    verificacao: validarVerificacao(bruto, erros),
    caminhos: validarCaminhos(bruto, erros),
    ci: validarCi(bruto, erros),
    modelos: validarModelos(bruto, erros),
    rodadas_perguntas: validarRodadas(bruto, erros),
    implementar_tamanhos: validarTamanhos(bruto, erros),
    especialistas: validarEspecialistas(bruto, erros),
    comandos: validarComandos(bruto, erros),
    aviso: validarAviso(bruto, erros),
  };
  if (!erros.length && temBuraco(config)) erros.push('config: erro interno da validação (campo sem valor)');
  return erros.length ? { erros: semRepetidos(erros), config: null } : { erros: [], config };
}

/** Config inválida. .erros tem a lista completa, que o decidir mostra no resumo da execução. */
export class ErroDeConfig extends Error {
  constructor(erros) {
    const lista = (Array.isArray(erros) ? erros : [erros]).map((erro) => String(erro));
    const mostrados = lista.slice(0, MAX_ERROS_NA_MENSAGEM);
    const resto = lista.length - mostrados.length;
    super(`config inválida: ${mostrados.join('; ')}${resto > 0 ? ` (+${resto})` : ''}`);
    this.name = 'ErroDeConfig';
    this.erros = lista;
  }
}

/**
 * Markdown do resumo da execução para uma config inválida: o título e um bloco de texto com até MAX_ERROS_NO_RESUMO
 * erros, um por linha, e "(+N)" para o resto. A crase vira aspa simples, e nada fecha o bloco antes da hora. Sem
 * erros, texto vazio.
 */
export function resumoDosErros(erros) {
  const linhas = (Array.isArray(erros) ? erros : [])
    .map((erro) => String(erro).replace(/`/g, "'").replace(/[\r\n\u2028\u2029]+/g, ' '));
  if (!linhas.length) return '';
  const mostradas = linhas.slice(0, MAX_ERROS_NO_RESUMO);
  const resto = linhas.length - mostradas.length;
  return ['### Config inválida', '', '```text', ...mostradas, ...(resto > 0 ? [`(+${resto})`] : []), '```', ''].join('\n');
}

/**
 * Onde o JSON quebrou. Nunca a mensagem do parser, que cita um trecho do arquivo. Só o fim da mensagem é lido: o
 * trecho citado fica no meio dela e não vira posição falsa.
 */
function ondeQuebrou(erro) {
  const mensagem = String(erro?.message ?? '');
  const linha = /\(line (\d+) column (\d+)\)$/.exec(mensagem);
  if (linha) return `: linha ${linha[1]}, coluna ${linha[2]}`;
  const posicao = / at position (\d+)$/.exec(mensagem);
  if (posicao) return `: posição ${posicao[1]}`;
  return /^Unexpected end of JSON input$/.test(mensagem) ? ': o texto acaba no meio' : '';
}

/**
 * Lê e valida o arquivo do checkout. Só o decidir (autorizar.mjs), o job desbloquear e a guarda chamam. Arquivo
 * ausente, JSON inválido ou config inválida lançam ErroDeConfig.
 */
export function lerConfigDoArquivo(caminho = ARQUIVO_CONFIG) {
  let texto;
  try {
    texto = readFileSync(caminho, 'utf8');
  } catch (erro) {
    if (erro?.code === 'ENOENT' || erro?.code === 'ENOTDIR') {
      throw new ErroDeConfig([`falta o ${ARQUIVO_CONFIG} na branch padrão`]);
    }
    throw erro;
  }
  let bruto;
  try {
    bruto = JSON.parse(texto.replace(/^\uFEFF/, ''));
  } catch (erro) {
    throw new ErroDeConfig([`o ${ARQUIVO_CONFIG} não é JSON válido${ondeQuebrou(erro)}`]);
  }
  const { erros, config } = validarConfig(bruto);
  if (erros.length) throw new ErroDeConfig(erros);
  return config;
}

/**
 * Config que o decidir validou, vinda em ESTEIRA_CONFIG (a saída config dele). Lê só a variável, nunca o arquivo, e
 * valida de novo. Sem a variável, lança.
 */
export function lerConfig(env = process.env) {
  const texto = String(env?.ESTEIRA_CONFIG ?? '').trim();
  if (!texto) throw new Error('ESTEIRA_CONFIG vazio: este passo precisa da saída config do decidir');
  let bruto;
  try {
    bruto = JSON.parse(texto);
  } catch {
    throw new Error('ESTEIRA_CONFIG não é JSON válido');
  }
  const { erros, config } = validarConfig(bruto);
  if (erros.length) throw new ErroDeConfig(erros);
  return config;
}
