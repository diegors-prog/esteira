// O que o Claude pode fazer na triagem: cada regra do montar-args, e as recusas da sanidade.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTES_EMBUTIDOS, TURNOS, ganchos, montarArgs, negacoesDeDisco, negacoesFixas } from '../montar-args.mjs';
import { TRIAGEM_SCHEMA } from '../schemas.mjs';
import { CONFIG } from './fixtures.mjs';

const BASE = Object.freeze({
  fluxo: 'triagem',
  config: CONFIG,
  nucleo: '/home/runner/work/_actions/diegors-prog/esteira/0123456789abcdef0123456789abcdef01234567',
  runnerTemp: '/home/runner/work/_temp',
  modelo: 'sonnet',
  dados: { issue: 7, rodada: 1, max: 2 },
});

/** As linhas do claude_args como mapa opção → valor (sem as aspas de fora). */
function opcoes(claudeArgs) {
  const mapa = new Map();
  for (const linha of claudeArgs.split('\n')) {
    const m = /^(--[A-Za-z-]+) (.*)$/.exec(linha);
    assert.ok(m, `linha fora do formato: ${linha}`);
    let valor = m[2];
    if (/^'.*'$/.test(valor) || /^".*"$/.test(valor)) valor = valor.slice(1, -1);
    assert.ok(!mapa.has(m[1]), `opção repetida: ${m[1]}`);
    mapa.set(m[1], valor);
  }
  return mapa;
}

describe('montar-args · triagem', () => {
  const r = montarArgs(BASE);
  const o = opcoes(r.claudeArgs);

  it('modelo, turnos, modo dontAsk e o plugin do núcleo', () => {
    assert.equal(o.get('--model'), 'sonnet');
    assert.equal(o.get('--max-turns'), String(TURNOS.triagem));
    assert.equal(o.get('--permission-mode'), 'dontAsk');
    assert.equal(o.get('--plugin-dir'), `${BASE.nucleo}/runtime`);
  });

  it('só leitura: Read do repositório, Glob, Grep, a skill do fluxo e os especialistas do config', () => {
    assert.deepEqual(o.get('--allowedTools').split(','), [
      'Read(./**)', 'Glob', 'Grep', 'Skill(esteira-ci:triar)',
      ...CONFIG.especialistas.map((e) => `Agent(esteira-ci:${e})`),
    ]);
  });

  it('nega escrita, rede, gh, .git e os agentes embutidos', () => {
    const negados = o.get('--disallowedTools').split(',');
    for (const n of ['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Bash(curl *)', 'Bash(wget *)',
      'Bash(gh *)', 'Read(./.git/**)', 'Edit(./.git/**)', 'Read(~/.gitconfig)', 'Read(./.env)', 'Read(./.env.*)']) {
      assert.ok(negados.includes(n), n);
    }
    for (const a of AGENTES_EMBUTIDOS) assert.ok(negados.includes(`Agent(${a})`), a);
    assert.ok(!negados.some((n) => /^(Skill|Task|Agent)$/.test(n)), 'negação genérica derrubaria a skill e os especialistas');
  });

  it('nunca libera ferramenta genérica', () => {
    const permitidos = o.get('--allowedTools').split(',');
    for (const p of permitidos) assert.ok(!/^(Skill|Task|Agent|Bash|Edit|Write)$/.test(p), p);
  });

  it('o JSON do --settings: negações de disco e os ganchos, e nada de .git nem ~/.gitconfig', () => {
    const settings = JSON.parse(o.get('--settings'));
    assert.deepEqual(settings, r.settings);
    assert.ok(settings.permissions.deny.includes('Read(//home/runner/work/_temp/**)'));
    assert.ok(settings.permissions.deny.includes('Edit(./.esteira/**)'));
    for (const regra of settings.permissions.deny) {
      assert.doesNotMatch(regra, /\.git(\/|\)|\*|config)/, `${regra}: negar .git no disco cega o git do Claude`);
      if (/^(Read|Edit)\(\//.test(regra)) assert.match(regra, /^(Read|Edit)\(\/\//, `${regra}: absoluto começa com //`);
    }
    assert.deepEqual(Object.keys(settings.hooks).sort(), ['Stop', 'StopFailure']);
  });

  it('os ganchos chamam a cópia em $RUNNER_TEMP, nunca o workspace', () => {
    const g = ganchos(BASE.runnerTemp);
    for (const evento of ['Stop', 'StopFailure']) {
      const [{ hooks: [gancho] }] = g[evento];
      assert.equal(gancho.type, 'command');
      assert.equal(gancho.command, 'node /home/runner/work/_temp/esteira-gancho/enviar-obra.mjs');
    }
    assert.ok(g.Stop[0].hooks[0].timeout > g.StopFailure[0].hooks[0].timeout);
  });

  it('o --json-schema é o schema da triagem', () => {
    assert.deepEqual(JSON.parse(o.get('--json-schema')), TRIAGEM_SCHEMA);
    assert.deepEqual(r.schema, TRIAGEM_SCHEMA);
  });

  it('o prompt chama a skill com os argumentos e pede para não alterar arquivos', () => {
    assert.equal(r.prompt.split('\n')[0],
      'Use a skill esteira-ci:triar com estes argumentos: contexto=.esteira/saida/issue.md issue=7 rodada=1 max=2');
    assert.match(r.prompt, /Não altere arquivos\./);
  });

  it('sem aspa simples fora das que delimitam o --settings e o --json-schema', () => {
    for (const linha of r.claudeArgs.split('\n')) {
      const miolo = linha.replace(/^--[A-Za-z-]+ /, '').replace(/^'(.*)'$/, '$1');
      assert.ok(!miolo.includes("'"), linha.slice(0, 60));
    }
  });
});

describe('montar-args · sanidade', () => {
  const falha = (mudanca, padrao) => assert.throws(() => montarArgs({ ...BASE, ...mudanca }), padrao);

  it('fluxo, modelo, núcleo e RUNNER_TEMP fora do formato', () => {
    falha({ fluxo: 'implementar' }, /fluxo não suportado/);
    falha({ modelo: 'sonnet --dangerously-skip-permissions' }, /modelo inválido/);
    falha({ modelo: '' }, /modelo inválido/);
    falha({ nucleo: 'relativo/runtime' }, /pasta do núcleo inválida/);
    falha({ nucleo: '/home/runner/work/a b' }, /pasta do núcleo inválida/);
    falha({ runnerTemp: '/tmp/x"y' }, /RUNNER_TEMP inválido/);
  });

  it('especialista com caractere que fecharia a regra', () => {
    for (const e of ['ux,Bash', 'ux)', 'ux"', "ux'", 'ux\nBash', '$(ux)', 'Ux']) {
      falha({ config: { ...CONFIG, especialistas: [e] } }, /especialista/);
    }
  });

  it('issue, rodada e max inteiros positivos', () => {
    falha({ dados: { issue: 0, rodada: 1, max: 2 } }, /issue inválido/);
    falha({ dados: { issue: 7, rodada: '1; rm', max: 2 } }, /rodada inválido/);
    falha({ dados: { issue: 7, rodada: 1, max: -1 } }, /max inválido/);
  });

  it('negações de disco e fixas são listas estáveis', () => {
    assert.equal(negacoesDeDisco('/x').length, 12);
    assert.ok(negacoesFixas().every((n) => typeof n === 'string' && n.length > 0));
  });
});
