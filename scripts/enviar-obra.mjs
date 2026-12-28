// Gancho do Claude Code nas obras (implementar, ajustar, corrigir-ci), registrado em --settings para os
// eventos Stop e StopFailure. Roda de uma CÓPIA em $RUNNER_TEMP/esteira-gancho, chamada por caminho absoluto:
// o diretório atual da sessão acompanha os "cd" do Claude (um `cd test` deixaria um caminho relativo sem achar
// o script) e, no ajustar, o workspace vira a branch do PR, que o action trata como não confiável. Por isso
// este arquivo só importa o segredos.mjs, que o acoes/isolamento copia junto e que não importa nada.
//
// Stop (o Claude terminou): envia a branch da obra para o GitHub, ainda dentro do passo do claude-code-action, com
// o token da App de envio que o job guardou em $RUNNER_TEMP/esteira-gancho/token (tokenDeEnvio). O passo seguinte
// revoga esse token: nenhum passo depois consegue enviar. Em 12/12/2026
// duas implementações terminaram "com sucesso" sem a branch no GitHub: o envio era do Claude e a permissão só
// aceitava o texto exato `git push origin HEAD`. Envia mesmo sem commit novo: a branch existir separa "o Claude
// não mudou nada" (o job concluir lê a resposta dele) de "o envio falhou". Antes do envio, a varredura
// (varrerEnvio) lê cada commit desde o que o portão conferiu (ESTEIRA_OBRA_SHA): com cara de segredo, nada é
// enviado.
// StopFailure (a vez acabou por erro da API: limite, login, instabilidade): não envia; registra o tipo do erro.
//
// O resultado vai para o resumo da execução (GITHUB_STEP_SUMMARY, aba Summary do run), porque o log de
// repositório público esconde a saída do Claude; a pausa da issue aponta para esse resumo. Nunca a saída do git.
//
// Segurança, sem promessa falsa: ganchos rodam FORA do isolamento dos comandos do Claude (o bubblewrap vale só
// para o Bash dele). Esta cópia em $RUNNER_TEMP fica escondida desses comandos pela negação de leitura do
// $RUNNER_TEMP no JSON do --settings (negacoesDeDisco, em montar-args.mjs: negação do settings vira regra do sistema
// dentro do isolamento). Já o .git que este gancho lê é gravável pelo código dos testes que o Claude roda no
// implementar e no corrigir-ci (é o que deixa o Claude commitar): por isso todo git daqui é blindado (gitBlindado:
// pasta do repositório fixa, sem fsmonitor, sem hooks, sem descer em submódulo, e a história de verdade, sem os
// atalhos que um .git plantado usaria para esconder um commit da varredura). A home também é gravável pelo código
// dos testes (no disco de verdade; medido na fumaça em 27/12/2026): o git daqui não lê a configuração global nem
// nada da home (SEM_CASA). A varredura pega o segredo posto por descuido, não o disfarçado de propósito (em base64,
// por exemplo): a defesa contra uma obra maliciosa é a conferência de caminhos no job sem Claude (caminhos.mjs), o
// CODEOWNERS e a revisão de quem aprova o PR.
//
// Ambiente: ESTEIRA_OBRA_BRANCH (branch da obra; sem ela não faz nada), ESTEIRA_OBRA_BASE (a base do config,
// obrigatória nas obras: sem ela, nada é enviado), ESTEIRA_OBRA_SHA (o commit que o portão conferiu, de onde a
// varredura começa: sem ele, nada é enviado), CLAUDE_PROJECT_DIR ou GITHUB_WORKSPACE (raiz do repositório),
// GITHUB_STEP_SUMMARY. Sai sempre com 0.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acharSegredos } from './segredos.mjs';

/** Igual ao REGEX_REF de caminhos.mjs (o teste confere): sem espaço, sem "..", sem começar com "-". */
export const REGEX_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Iguais ao PREFIXO_BRANCH e ao REGEX_BRANCH_ESTEIRA de lib.mjs (o teste confere): só se envia esteira/<n>-<slug>. */
export const PREFIXO_BRANCH = 'esteira/';
export const REGEX_BRANCH_ESTEIRA = /^esteira\/([1-9][0-9]{0,9})-[a-z0-9]+(-[a-z0-9]+)*$/;

/** Igual ao REGEX_SHA de caminhos.mjs (o teste confere): um sha completo, em minúsculas. */
export const REGEX_SHA = /^[0-9a-f]{40}$/;

/** Tipos de erro que o Claude Code informa no StopFailure (e no campo error das mensagens do SDK). */
export const ERROS_DA_API = Object.freeze({
  rate_limit: 'o Claude atingiu o limite de uso da assinatura',
  authentication_failed: 'o login do Claude foi recusado: gere um token novo (claude setup-token) e troque o segredo CLAUDE_CODE_OAUTH_TOKEN',
  oauth_org_not_allowed: 'o login do Claude foi recusado para esta organização',
  account_on_hold: 'a conta do Claude está suspensa',
  billing_error: 'há um problema de cobrança na conta do Claude',
  server_error: 'a API do Claude falhou por instabilidade; tente de novo daqui a pouco',
  overloaded: 'a API do Claude está sobrecarregada; tente de novo daqui a pouco',
  model_not_found: 'o modelo pedido não está disponível no plano da assinatura',
  max_output_tokens: 'a resposta do Claude passou do tamanho máximo',
  invalid_request: 'a API do Claude recusou o pedido',
  cloud_credential_error: 'a credencial de nuvem do Claude não funcionou',
  unknown: 'erro desconhecido da API do Claude',
});

/**
 * Configuração de todo git deste gancho. O código dos testes pode plantar no .git um repositório aninhado (gitlink)
 * cujo core.fsmonitor é um comando, e um `git status` comum o executaria aqui fora, com as credenciais do job.
 * Sem fsmonitor e sem hooks (a configuração da linha de comando vale também para os git filhos, inclusive nos
 * submódulos), sem descer em submódulo e só os protocolos pedidos (em produção, só https: nada de file, ssh nem ext::).
 * Sem commit-graph (um plantado troca o pai de um commit, e o git log pula o commit do meio, com o que ele trazia) e
 * sem bitmap (um plantado junta ao pacote do envio objetos que nenhum commit lido pela varredura usa).
 */
export function configBlindada(protocolos = ['https']) {
  return [
    '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'submodule.recurse=false',
    '-c', 'push.recurseSubmodules=no',
    '-c', 'core.commitGraph=false',
    '-c', 'pack.useBitmaps=false',
    '-c', 'protocol.allow=never',
    ...protocolos.flatMap((p) => ['-c', `protocol.${p}.allow=always`]),
  ];
}

/** Protocolos que o gancho aceita: https; ESTEIRA_GIT_PROTOCOLOS existe só para os testes, que usam remoto local. */
export function protocolosDoAmbiente(env = process.env) {
  const pedidos = String(env.ESTEIRA_GIT_PROTOCOLOS ?? '').split(',').map((p) => p.trim()).filter((p) => /^[a-z]+$/.test(p));
  return pedidos.length ? pedidos : ['https'];
}

/** Um caminho que nunca existe (/dev/null não é pasta): no GIT_GRAFT_FILE, o git não lê nenhum info/grafts. */
export const SEM_GRAFTS = '/dev/null/esteira-sem-grafts';

/**
 * A home do git do gancho: uma pasta que não existe e que o código dos testes não cria (a / é do root). Dentro do
 * isolamento, a home do runner é gravável, no disco de verdade (medido na fumaça em 27/12/2026): um ~/.gitconfig
 * plantado (proxy, sslVerify, url.insteadOf) ou um ~/.netrc mudaria o envio, que leva o token da App. O
 * GIT_CONFIG_GLOBAL=/dev/null tira a configuração global (~/.gitconfig e a do XDG); a home e o XDG vazios tiram o
 * resto (o ~/.netrc que o curl do git lê, os arquivos de atributos). A configuração do sistema é do root.
 */
export const SEM_CASA = '/nonexistent';

/** O que nenhum ambiente muda no git do gancho, nem o do push: vem depois de tudo. */
export const AMBIENTE_FIXO = Object.freeze({
  GIT_CONFIG_GLOBAL: '/dev/null', HOME: SEM_CASA, XDG_CONFIG_HOME: `${SEM_CASA}/.config`,
});

/** O teto da saída de um git do gancho, o mesmo padrão do Node; a varredura pede o dela (TETO_DA_VARREDURA). */
const SAIDA_PADRAO = 1024 * 1024;

/**
 * git preso ao repositório em `raiz`: GIT_DIR e GIT_COMMON_DIR fixos (um .git/commondir plantado não redireciona a
 * configuração para uma pasta dos testes) e configBlindada em toda chamada. E a história de verdade: sem refs/replace
 * (GIT_NO_REPLACE_OBJECTS: o git log mostraria o commit trocado, e o push manda o de verdade) e sem info/grafts
 * (GIT_GRAFT_FILE: um grafts plantado tira um commit do git log). Nada da home (AMBIENTE_FIXO, por último: nem o
 * ambiente do push o troca). execFile com lista: nada passa por shell. O teto da saída vai por chamada; acima dele, o
 * execFileSync falha com ENOBUFS.
 */
export function gitBlindado(raiz, { protocolos = ['https'] } = {}) {
  const pastaGit = join(raiz, '.git');
  const env = {
    ...process.env, GIT_DIR: pastaGit, GIT_COMMON_DIR: pastaGit, GIT_WORK_TREE: raiz,
    GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: SEM_GRAFTS,
  };
  const config = configBlindada(protocolos);
  return (args, extra = {}, { maxBuffer = SAIDA_PADRAO } = {}) => execFileSync('git', [...config, ...args], {
    cwd: raiz, env: { ...env, ...extra, ...AMBIENTE_FIXO }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 150_000, maxBuffer,
  }).trim();
}

/** Quantos arquivos ficaram sem commit (sem descer em submódulo); 0 se o git falhar. */
export function contarPendentes(gitFn) {
  try {
    return gitFn(['status', '--porcelain', '--ignore-submodules=all']).split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** Pasta de verdade (lstat: um link simbólico para outra pasta não conta). */
function ehPasta(caminho) {
  try {
    return lstatSync(caminho).isDirectory();
  } catch {
    return false;
  }
}

/** Códigos do resultado do envio (gravados no arquivo de resultado) e a frase de cada um. */
export const ENVIOS = Object.freeze({
  enviado: 'a branch foi enviada ao GitHub',
  falhou_regras: 'o GitHub recusou o envio pelas regras do repositório',
  falhou_nao_ff: 'a branch mudou no GitHub durante a obra e o envio foi recusado (sem force push)',
  falhou_credencial: 'o GitHub recusou a credencial de envio',
  falhou_rede: 'o runner ficou sem conexão com o GitHub',
  falhou: 'o envio da branch falhou',
  recusado_base: 'a base da obra não veio ou não é válida',
  recusado_branch: 'a branch da obra não é uma branch da esteira (no formato esteira/12-titulo)',
  recusado_sha: 'o commit que o portão conferiu não veio ou não está na história da branch; nada foi enviado',
  recusado_git: 'o .git da obra não é uma pasta do repositório',
  recusado_merge: 'a obra tem um commit de merge, que a esteira nunca faz; nada foi enviado',
  recusado_grande: 'a obra ficou grande demais para a conferência de segredos (mais de 64 MiB); nada foi enviado',
  recusado_segredo: 'o que a obra ia enviar tem cara de segredo; nada foi enviado',
  saiu_da_branch: 'o Claude saiu da branch da obra',
});

/** Código seguro para o stderr de um `git push` (nunca devolve a saída do git, que pode ter URL). */
export function codigoDoErroPush(stderr) {
  const t = String(stderr ?? '');
  if (/GH013|rule violation|protected branch|pre-receive hook declined/i.test(t)) return 'falhou_regras';
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(t)) return 'falhou_nao_ff';
  if (/authentication failed|could not read username|permission to .* denied|\berror: 40[13]\b|returned error: 40[13]|invalid credentials/i.test(t)) {
    return 'falhou_credencial';
  }
  if (/could not resolve host|failed to connect|timed out|connection reset|unable to access/i.test(t)) return 'falhou_rede';
  return 'falhou';
}

/** Frase curta e segura sobre o stderr de um `git push`. */
export function classificarErroPush(stderr) {
  return ENVIOS[codigoDoErroPush(stderr)];
}

/**
 * A base da obra serve: um nome de branch válido que não é da esteira (nem "esteira", nem esteira/..., sem
 * diferenciar maiúsculas, a mesma regra do config). Vazia ou ausente não serve: nunca vira um nome fixo em silêncio.
 */
export function baseValida(base) {
  if (typeof base !== 'string' || !REGEX_REF.test(base)) return false;
  const minusculas = base.toLowerCase();
  return minusculas !== PREFIXO_BRANCH.slice(0, -1) && !minusculas.startsWith(PREFIXO_BRANCH);
}

/** O teto de cada leitura da varredura (os commits; os diffs): acima dele, a obra é grande demais para conferir. */
export const TETO_DA_VARREDURA = 64 * 1024 * 1024;

/** As linhas que entram num diff (começam com "+"), inclusive o "+++ b/<nome>" de cada arquivo. */
export function linhasQueEntram(diff) {
  return String(diff ?? '').split('\n').filter((linha) => linha.startsWith('+')).join('\n');
}

/**
 * Confere o que o envio vai levar: do sha que o portão conferiu até o topo, commit a commit (um segredo posto num
 * commit e tirado no seguinte continua na história enviada). O sha precisa ser ancestral do topo, e merge na faixa é
 * recusado (a esteira nunca faz merge, e o git log -p não mostra o que um merge traz de seu). Duas leituras: os
 * commits crus (--format=raw: autor, mensagem e até um cabeçalho inventado) e as linhas que entram em cada diff, sem
 * driver externo, sem textconv, sem cor (com cor, nenhuma linha começaria com "+") e com binário como texto.
 * Devolve null quando pode enviar; senão { status, codigo, motivo }, que nunca traz o trecho achado, só o formato.
 */
export function varrerEnvio({ sha, topo, gitFn, teto = TETO_DA_VARREDURA }) {
  try {
    gitFn(['merge-base', '--is-ancestor', sha, topo]);
  } catch (erro) {
    // 1: não é ancestral; 128: o commit nem existe aqui. Qualquer outra falha não diz nada sobre o sha.
    if (erro?.status === 1 || erro?.status === 128) {
      return { status: 'recusado', codigo: 'recusado_sha', motivo: ENVIOS.recusado_sha };
    }
    return { status: 'falhou', codigo: 'falhou', motivo: 'não consegui conferir o commit da obra' };
  }
  const faixa = `${sha}..${topo}`;
  let commits;
  let diffs;
  try {
    if (gitFn(['rev-list', '--merges', faixa])) {
      return { status: 'recusado', codigo: 'recusado_merge', motivo: ENVIOS.recusado_merge };
    }
    const leitura = { maxBuffer: teto };
    commits = gitFn(['log', '--format=raw', '--no-patch', '--no-color', '--no-show-signature', faixa], {}, leitura);
    // core.quotePath=false: o nome de arquivo com acento ou com invisível sai como é, e não em escapes octais.
    diffs = gitFn(['-c', 'core.quotePath=false', 'log', '--format=', '-p', '--no-color', '--no-ext-diff', '--no-textconv',
      '--text', '--no-renames', '--submodule=short', '--no-show-signature', '-U0', faixa], {}, leitura);
  } catch (erro) {
    if (erro?.code === 'ENOBUFS') return { status: 'recusado', codigo: 'recusado_grande', motivo: ENVIOS.recusado_grande };
    return { status: 'falhou', codigo: 'falhou', motivo: 'não consegui ler o que a obra ia enviar' };
  }
  const formatos = [...new Set([...acharSegredos(commits), ...acharSegredos(linhasQueEntram(diffs))])];
  if (!formatos.length) return null;
  return { status: 'recusado', codigo: 'recusado_segredo', motivo: `${ENVIOS.recusado_segredo} (formato: ${formatos.join(', ')})` };
}

/**
 * Envia o topo da branch para refs/heads/<branch>, só com a base válida, a branch da esteira (esteira/<n>-<slug>, que
 * nunca é a base), o sha conferido pelo portão, o HEAD ainda na branch e a varredura limpa. gitFn é trocável nos
 * testes; envPush entra só no ambiente do `git push` (o token de envio da App).
 * Devolve { status: nao_se_aplica | recusado | enviado | falhou, codigo, motivo? }.
 */
export function enviarObra({ branch, base, sha, gitFn = gitBlindado(process.cwd()), envPush = {} } = {}) {
  const alvo = String(branch ?? '').trim();
  if (!alvo) return { status: 'nao_se_aplica', codigo: '' };
  if (!baseValida(base)) return { status: 'recusado', codigo: 'recusado_base', motivo: ENVIOS.recusado_base };
  // A regex da esteira já recusa a base e os nomes de sempre; a lista fica como cinto.
  const daEsteira = REGEX_REF.test(alvo) && REGEX_BRANCH_ESTEIRA.test(alvo);
  if (!daEsteira || alvo === base || alvo === 'main' || alvo === 'master') {
    return { status: 'recusado', codigo: 'recusado_branch', motivo: ENVIOS.recusado_branch };
  }
  // Sem o sha conferido, a varredura não tem de onde começar: nada é enviado.
  if (typeof sha !== 'string' || !REGEX_SHA.test(sha)) {
    return { status: 'recusado', codigo: 'recusado_sha', motivo: ENVIOS.recusado_sha };
  }
  let atual;
  try {
    atual = gitFn(['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch {
    return { status: 'falhou', codigo: 'falhou', motivo: 'não consegui ler a branch atual' };
  }
  if (atual !== alvo) return { status: 'recusado', codigo: 'saiu_da_branch', motivo: ENVIOS.saiu_da_branch };
  // O topo é lido uma vez: a varredura e o envio usam o mesmo commit, mesmo que o HEAD mude no meio.
  let topo = '';
  try {
    topo = gitFn(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  } catch {
    // fica vazio: cai na conferência abaixo
  }
  if (!REGEX_SHA.test(topo)) return { status: 'falhou', codigo: 'falhou', motivo: 'não consegui ler o commit do topo da branch' };
  const recusa = varrerEnvio({ sha, topo, gitFn });
  if (recusa) return recusa;
  try {
    // core.hooksPath=/dev/null: nenhum hook do repositório roda no envio.
    gitFn(['-c', 'core.hooksPath=/dev/null', 'push', '--quiet', 'origin', `${topo}:refs/heads/${alvo}`], envPush);
    return { status: 'enviado', codigo: 'enviado' };
  } catch (erro) {
    // Só o stderr: a mensagem do execFileSync começa com a linha de comando, que tem o nome da branch.
    const codigo = codigoDoErroPush(erro?.stderr);
    return { status: 'falhou', codigo, motivo: ENVIOS[codigo] };
  }
}

/** Texto do resumo da execução (markdown) para o que aconteceu no gancho. */
export function linhaDoResumo({ evento, erro, branch, resultado, pendentes = 0 }) {
  if (evento === 'StopFailure') {
    const motivo = Object.hasOwn(ERROS_DA_API, String(erro)) ? ERROS_DA_API[erro] : ERROS_DA_API.unknown;
    return `### Esteira\n- O Claude parou por erro da API: ${motivo}.\n- A branch \`${branch}\` não foi enviada.`;
  }
  const r = resultado ?? {};
  const frase = r.status === 'enviado'
    ? `A branch \`${branch}\` foi enviada ao GitHub.`
    : `A branch \`${branch}\` NÃO foi enviada: ${r.motivo ?? r.status}.`;
  const sobra = pendentes > 0 ? `\n- ${pendentes} arquivo(s) ficaram sem commit e não foram junto.` : '';
  return `### Esteira\n- ${frase}${sobra}`;
}

/** Pasta do gancho em $RUNNER_TEMP (escondida do isolamento): resultado e token de envio. */
export function pastaDoGancho(env = process.env) {
  return env.RUNNER_TEMP ? join(env.RUNNER_TEMP, 'esteira-gancho') : '';
}

/**
 * Grava um código no arquivo de resultado (`chave=valor`, uma linha). O passo final do job lê só códigos, com regex
 * estrita: nenhum texto livre sai daqui. Sem RUNNER_TEMP (sessão local), não grava.
 */
export function registrarCodigo(chave, valor, env = process.env) {
  if (!/^[a-z_]{1,40}$/.test(chave) || !/^[a-z_]{1,40}$/.test(String(valor))) return;
  const pasta = pastaDoGancho(env);
  if (!pasta) return;
  try {
    mkdirSync(pasta, { recursive: true, mode: 0o700 });
    appendFileSync(join(pasta, 'resultado'), `${chave}=${valor}\n`, 'utf8');
  } catch {
    // sem arquivo de resultado: o concluir diz que o envio não foi registrado
  }
}

/**
 * Token de envio (App própria), lido do arquivo que um passo antes do Claude gravou; '' quando não há. O mesmo formato
 * que o passo "token" das obras confere antes de gravar. Desde 2026 o token da App é ghs_<id da App>_<JWT>, de uns 520
 * caracteres, com o ponto e o hífen do JWT: opaco, só sem o que quebraria o ambiente do push.
 */
export function tokenDeEnvio(env = process.env) {
  const pasta = pastaDoGancho(env);
  if (!pasta) return '';
  const arquivo = join(pasta, 'token');
  if (!existsSync(arquivo)) return '';
  try {
    const token = readFileSync(arquivo, 'utf8').trim();
    return /^[A-Za-z0-9][A-Za-z0-9_.-]{19,4095}$/.test(token) ? token : '';
  } catch {
    return '';
  }
}

function lerEntrada() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function resumir(texto) {
  const arquivo = process.env.GITHUB_STEP_SUMMARY;
  if (!arquivo) return;
  try {
    appendFileSync(arquivo, `${texto}\n`, 'utf8');
  } catch {
    // sem resumo: o console continua com o resultado
  }
}

function relatar(texto) {
  console.log(`[esteira] ${texto.replace(/\n/g, ' ')}`);
  resumir(texto);
}

function main() {
  const entrada = lerEntrada();
  const branch = (process.env.ESTEIRA_OBRA_BRANCH ?? '').trim();
  if (entrada.hook_event_name === 'StopFailure') {
    // Registrado antes de olhar a branch: a triagem, que não tem branch, também precisa do motivo.
    const tipo = Object.hasOwn(ERROS_DA_API, entrada.error) ? entrada.error : 'unknown';
    registrarCodigo('erro_api', tipo);
    if (branch) relatar(linhaDoResumo({ evento: 'StopFailure', erro: tipo, branch }));
    return;
  }
  if (!branch) return;
  const raiz = process.env.CLAUDE_PROJECT_DIR || process.env.GITHUB_WORKSPACE || process.cwd();
  process.chdir(raiz);
  // Sem padrão: a base ausente vira recusado_base no enviarObra, nunca um nome fixo.
  const base = (process.env.ESTEIRA_OBRA_BASE ?? '').trim();
  // Também sem padrão: sem o sha conferido, recusado_sha.
  const sha = (process.env.ESTEIRA_OBRA_SHA ?? '').trim();
  // O checkout do Actions cria o .git como pasta; outra coisa ali (arquivo ou link apontando para fora) não é desta obra.
  if (!ehPasta(join(raiz, '.git'))) {
    registrarCodigo('envio', 'recusado_git');
    relatar(linhaDoResumo({ evento: 'Stop', branch, resultado: { status: 'recusado', motivo: ENVIOS.recusado_git } }));
    return;
  }
  const gitFn = gitBlindado(raiz, { protocolos: protocolosDoAmbiente() });
  const token = tokenDeEnvio();
  const resultado = enviarObra({ branch, base, sha, gitFn, envPush: token ? { GH_TOKEN: token, GITHUB_TOKEN: token } : {} });
  registrarCodigo('envio', resultado.codigo || 'falhou');
  const pendentes = contarPendentes(gitFn);
  relatar(linhaDoResumo({ evento: 'Stop', branch, resultado, pendentes }));
}

/**
 * Rodou direto (node enviar-obra.mjs), por qualquer caminho: o mesmo cuidado do ehExecucaoDireta do lib, que o gancho
 * não importa. O Node resolve os links simbólicos só no endereço do módulo; comparado ao caminho cru, um atalho no
 * caminho fazia o gancho sair sem rodar nada.
 */
function rodouDireto() {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const direto = rodouDireto();
if (direto) {
  try {
    main();
  } catch (erro) {
    console.log(`[esteira] envio da obra: erro inesperado (${erro?.message ?? erro})`);
  }
  process.exitCode = 0;
}
