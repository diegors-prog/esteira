// O que o Claude pode fazer, numa função pura: a partir do fluxo e do config validado, devolve o prompt e o
// claude_args do passo do claude-code-action. Cada regra tem teste (montar-args.test.mjs).
//
// O claude_args é lido pelo action como linha de comando (aspas simples e duplas valem). Por isso todo valor que
// entra numa regra passa por um conjunto de caracteres fechado, e o JSON do --settings e do --json-schema não pode
// ter aspa simples.
//
// Duas camadas de negação, de propósito:
// - as do JSON do --settings viram regra do isolamento no disco (scrub + bubblewrap): o código dos testes também
//   fica sem ler $RUNNER_TEMP, ~/.ssh etc. Nunca .git nem ~/.gitconfig ali: o git do Claude ficaria cego (13/12);
// - as do --disallowedTools valem só para as ferramentas do Claude.

import { TRIAGEM_SCHEMA } from './schemas.mjs';

export const FLUXOS = Object.freeze(['triagem']);

/** Rodadas (turnos) por fluxo: constantes do núcleo (CONTRATO.md). */
export const TURNOS = Object.freeze({ triagem: 40, implementar: 80, ajustar: 60, 'corrigir-ci': 50 });

const SKILL = Object.freeze({ triagem: 'triar' });

/** Agentes que o Claude Code traz embutidos: negados por nome, além de desligados por variável no passo. */
export const AGENTES_EMBUTIDOS = Object.freeze(['general-purpose', 'Explore', 'Plan', 'statusline-setup', 'claude-code-guide']);

const REGRA_CAMINHO = /^\/[A-Za-z0-9._/-]{1,300}$/;
const REGRA_NOME = /^[a-z0-9][a-z0-9-]{0,40}$/;
/** O config.mjs valida os modelos do config com uma cópia (REGEX_MODELO); o config.test exige as duas iguais. */
export const REGRA_MODELO = /^(haiku|sonnet|opus|claude-[a-z0-9.-]{3,60})$/;
const PROIBIDOS_EM_REGRA = /['"`$\\,()\r\n]/;

function exigir(condicao, mensagem) {
  if (!condicao) throw new Error(`montar-args: ${mensagem}`);
}

/** Valor que entra dentro de uma regra (Read(...), Agent(...)): conjunto de caracteres fechado. */
function seguro(valor, nome) {
  const texto = String(valor ?? '');
  exigir(texto && !PROIBIDOS_EM_REGRA.test(texto), `${nome} com caractere proibido`);
  return texto;
}

/** Negações de disco do JSON do --settings (viram regra do isolamento). */
export function negacoesDeDisco(runnerTemp) {
  exigir(REGRA_CAMINHO.test(runnerTemp), 'RUNNER_TEMP inválido');
  // Caminho absoluto em regra de permissão começa com "//": com uma barra só, vira relativo ao arquivo de settings
  // e deixa de valer sem erro.
  return [
    `Read(/${runnerTemp}/**)`,
    'Read(//proc/**)',
    'Read(~/.ssh/**)',
    'Read(~/.claude/**)',
    'Read(~/.claude.json)',
    'Read(~/.config/**)',
    'Read(~/.git-credentials)',
    'Read(~/.npmrc)',
    'Read(~/.docker/**)',
    'Read(./.env)',
    'Read(./.env.*)',
    'Edit(./.esteira/**)',
  ];
}

/** Ganchos Stop e StopFailure, pela cópia do gancho em $RUNNER_TEMP, por caminho absoluto. */
export function ganchos(runnerTemp) {
  exigir(REGRA_CAMINHO.test(runnerTemp), 'RUNNER_TEMP inválido');
  const comando = `node ${runnerTemp}/esteira-gancho/enviar-obra.mjs`;
  return {
    Stop: [{ hooks: [{ type: 'command', command: comando, timeout: 180 }] }],
    StopFailure: [{ hooks: [{ type: 'command', command: comando, timeout: 60 }] }],
  };
}

/** Negado em todo fluxo (só ferramentas). */
export function negacoesFixas() {
  return [
    'WebFetch',
    'WebSearch',
    'Bash(curl *)',
    'Bash(wget *)',
    'Bash(gh *)',
    'Read(./.git/**)',
    'Edit(./.git/**)',
    'Read(~/.gitconfig)',
    'Read(./.env)',
    'Read(./.env.*)',
    ...AGENTES_EMBUTIDOS.map((a) => `Agent(${a})`),
  ];
}

/**
 * Monta prompt e claude_args. Entrada:
 *  - fluxo: 'triagem'
 *  - config: config validado
 *  - nucleo: pasta do núcleo no runner ($NUCLEO)
 *  - runnerTemp: $RUNNER_TEMP
 *  - modelo: haiku | sonnet | opus | claude-...
 *  - dados: { issue, rodada, max } (triagem)
 * Saída: { prompt, claudeArgs, settings, schema }
 */
export function montarArgs({ fluxo, config, nucleo, runnerTemp, modelo, dados = {} }) {
  exigir(FLUXOS.includes(fluxo), `fluxo não suportado: ${fluxo}`);
  exigir(REGRA_CAMINHO.test(String(nucleo ?? '')), 'pasta do núcleo inválida');
  exigir(REGRA_MODELO.test(String(modelo ?? '')), 'modelo inválido');
  const especialistas = (config?.especialistas ?? []).map((e) => seguro(e, 'especialista'));
  for (const e of especialistas) exigir(REGRA_NOME.test(e), `especialista inválido: ${e}`);

  const settings = { permissions: { deny: negacoesDeDisco(runnerTemp) }, hooks: ganchos(runnerTemp) };
  const settingsJson = JSON.stringify(settings);
  exigir(!settingsJson.includes("'"), 'o JSON do --settings não pode ter aspa simples');

  const skill = `esteira-ci:${SKILL[fluxo]}`;
  const permitidos = ['Read(./**)', 'Glob', 'Grep', `Skill(${skill})`, ...especialistas.map((e) => `Agent(esteira-ci:${e})`)];
  const negados = [...negacoesFixas(), 'Bash', 'Edit', 'Write', 'NotebookEdit'];

  const schemaJson = JSON.stringify(TRIAGEM_SCHEMA);
  exigir(!schemaJson.includes("'"), 'o schema não pode ter aspa simples');

  const issue = Number(dados.issue);
  const rodada = Number(dados.rodada);
  const max = Number(dados.max);
  for (const [nome, n] of [['issue', issue], ['rodada', rodada], ['max', max]]) {
    exigir(Number.isInteger(n) && n >= 1, `${nome} inválido`);
  }
  const prompt = [
    `Use a skill ${skill} com estes argumentos: contexto=.esteira/saida/issue.md issue=${issue} rodada=${rodada} max=${max}`,
    'Não altere arquivos. Termine com a saída estruturada pedida.',
  ].join('\n');

  const linhas = [
    `--model ${modelo}`,
    `--max-turns ${TURNOS[fluxo]}`,
    '--permission-mode dontAsk',
    `--plugin-dir ${nucleo}/runtime`,
    `--settings '${settingsJson}'`,
    `--allowedTools "${permitidos.join(',')}"`,
    `--disallowedTools "${negados.join(',')}"`,
    `--json-schema '${schemaJson}'`,
  ];
  return { prompt, claudeArgs: linhas.join('\n'), settings, schema: TRIAGEM_SCHEMA };
}
