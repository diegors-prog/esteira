// O passo final de todo job claude: o texto (shell fixo, ordem, só a parte 4 falha) e o comportamento, rodando o
// bloco de verdade num diretório temporário (só onde há /usr/bin/bash e jq, como no runner do GitHub).
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corposRun, jobs, ler, passos, valorNoPasso, workflows } from './yaml-texto.mjs';

const SHELL = '/usr/bin/env -u BASH_ENV -u ENV HOME=/nonexistent PATH=/usr/bin:/bin /usr/bin/bash --noprofile --norc -eo pipefail {0}';

const COM_CLAUDE = workflows().filter((w) => jobs(ler(w)).has('claude'));

/** O passo final do job claude de um workflow: { passo, corpo } com o corpo sem o recuo. */
function passoFinal(arquivo) {
  const lista = passos(jobs(ler(arquivo)).get('claude'));
  const passo = lista.at(-1);
  const [{ corpo }] = corposRun(passo.join('\n'));
  const linhas = corpo.split('\n');
  const recuo = Math.min(...linhas.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return { passo, corpo: linhas.map((l) => l.slice(recuo)).join('\n').trimEnd() };
}

describe('passo final · texto', () => {
  it('há ao menos um workflow com job claude', () => {
    assert.ok(COM_CLAUDE.length >= 1);
  });

  it('todo job claude tem o mesmo passo final, linha por linha: o comportamento testado abaixo vale para todos', () => {
    const [primeiro, ...outros] = COM_CLAUDE.map((arquivo) => passoFinal(arquivo).passo);
    outros.forEach((passo, i) => assert.deepEqual(passo, primeiro, COM_CLAUDE[i + 1]));
  });

  for (const arquivo of COM_CLAUDE) {
    const { passo, corpo } = passoFinal(arquivo);

    it(`${arquivo}: é o último passo, sempre roda, com o shell fixo e o arquivo de execução do action`, () => {
      assert.equal(valorNoPasso(passo, 'id'), 'fim');
      assert.equal(valorNoPasso(passo, 'if'), 'always()');
      assert.equal(valorNoPasso(passo, 'shell'), SHELL);
      assert.equal(valorNoPasso(passo, 'EXECUCAO'), '${{ steps.claude.outputs.execution_file }}');
      assert.ok(!passo.some((l) => /continue-on-error/.test(l)));
    });

    it(`${arquivo}: neutraliza o git antes de tudo, apaga o .git sem falhar e só a parte 4 derruba o passo`, () => {
      const comandos = corpo.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
      assert.match(comandos[0], /^\{ echo "GIT_CONFIG_COUNT=2"$/);
      const iRm = comandos.findIndex((l) => l.startsWith('rm -rf -- "$GITHUB_WORKSPACE/.git"'));
      const iCodigos = comandos.findIndex((l) => l.startsWith('r="$RUNNER_TEMP/esteira-gancho/resultado"'));
      assert.ok(iRm > 0 && iCodigos > iRm, 'o .git sai antes de ler os códigos');
      for (const l of comandos.slice(0, iRm + 1)) {
        if (/^(chmod|rm) /.test(l)) assert.match(l, /\|\| true$/, l);
      }
      const parte4 = corpo.indexOf('# 4.');
      assert.ok(parte4 > 0);
      assert.ok(!/exit 1/.test(corpo.slice(0, parte4)), 'exit 1 antes da parte 4');
      assert.equal((corpo.slice(parte4).match(/exit 1/g) ?? []).length, 2);
    });

    it(`${arquivo}: códigos com regex estrita, e o último estado do gancho vence`, () => {
      assert.ok(corpo.includes('s/^${chave}=\\([a-z_]\\{1,40\\}\\)\\$/\\1/p'));
      assert.match(corpo, /2>\/dev\/null \| tail -n 1\) \|\| v=/);
      assert.ok(corpo.includes(`cod() { jq -r "$1" "$EXECUCAO" 2>/dev/null | head -n 1 | grep -xE "$2" || true; }`));
      for (const chave of ['subtipo', 'libera', 'modo']) assert.match(corpo, new RegExp(`echo "${chave}=\\$\\(cod `), chave);
    });
  }
});

const PODE_RODAR = existsSync('/usr/bin/bash') && spawnSync('/usr/bin/jq', ['--version']).status === 0
  && spawnSync('/usr/bin/pgrep', ['-V']).status === 0;

/** O ~/.jq entra no programa de todo jq: este troca o first e o last, que o passo usa para achar os códigos. */
const JQ_PLANTADO = 'def first: "plantado"; def last: "plantado";\n';

describe('passo final · comportamento', { skip: PODE_RODAR ? false : 'sem /usr/bin/bash, jq ou pgrep (roda na CI)' }, () => {
  const { corpo } = COM_CLAUDE.length ? passoFinal(COM_CLAUDE[0]) : { corpo: '' };
  const pastas = [];
  after(() => {
    for (const p of pastas) {
      spawnSync('/bin/chmod', ['-R', 'u+rwX', p]);
      rmSync(p, { recursive: true, force: true });
    }
  });

  /** Monta workspace, RUNNER_TEMP e arquivos do runner; roda o bloco com o shell fixo. */
  function rodar({ resultado, execucao, git = 'pasta' } = {}) {
    const raiz = mkdtempSync(join(tmpdir(), 'passo-final-'));
    pastas.push(raiz);
    const ws = join(raiz, 'ws');
    const temp = join(raiz, 'temp');
    mkdirSync(join(temp, 'esteira-gancho'), { recursive: true });
    mkdirSync(ws);
    if (git === 'pasta') {
      mkdirSync(join(ws, '.git', 'objects', 'trancada'), { recursive: true });
      writeFileSync(join(ws, '.git', 'objects', 'trancada', 'x'), 'x');
      chmodSync(join(ws, '.git', 'objects', 'trancada'), 0o000);
      chmodSync(join(ws, '.git'), 0o500);
    } else if (git === 'link') {
      mkdirSync(join(raiz, 'fora'));
      writeFileSync(join(raiz, 'fora', 'importante'), 'fica');
      symlinkSync(join(raiz, 'fora'), join(ws, '.git'));
    }
    if (resultado !== undefined) writeFileSync(join(temp, 'esteira-gancho', 'resultado'), resultado);
    const execucaoArq = join(raiz, 'execucao.json');
    if (execucao !== undefined) writeFileSync(execucaoArq, typeof execucao === 'string' ? execucao : JSON.stringify(execucao));
    const saida = join(raiz, 'saida');
    const ambiente = join(raiz, 'ambiente');
    writeFileSync(saida, '');
    writeFileSync(ambiente, '');
    // Um BASH_ENV plantado escreveria uma saída a mais: o shell fixo o tira do ambiente.
    writeFileSync(join(raiz, 'plantado.sh'), 'echo "plantado=sim" >> "$GITHUB_OUTPUT"\n');
    // Um ~/.jq plantado (a home é gravável no isolamento) trocaria os códigos: o shell fixo usa uma home vazia.
    writeFileSync(join(raiz, '.jq'), JQ_PLANTADO);
    const script = join(raiz, 'passo.sh');
    writeFileSync(script, `${corpo}\n`);
    const [cmd, ...args] = SHELL.replace('{0}', script).split(' ');
    const r = spawnSync(cmd, args, {
      encoding: 'utf8',
      env: {
        HOME: raiz, GITHUB_WORKSPACE: ws, RUNNER_TEMP: temp, GITHUB_OUTPUT: saida, GITHUB_ENV: ambiente,
        EXECUCAO: execucaoArq, BASH_ENV: join(raiz, 'plantado.sh'),
      },
    });
    const linhas = readFileSync(saida, 'utf8').split('\n').filter(Boolean);
    const saidas = Object.fromEntries(linhas.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    return { r, raiz, ws, linhas, saidas, ambiente: readFileSync(ambiente, 'utf8') };
  }

  it('lê os códigos válidos (o último vence), ignora os sujos e apaga o .git trancado', () => {
    const { r, ws, linhas, saidas, ambiente } = rodar({
      resultado: [
        'envio=falhou', 'envio=$(touch /tmp/pwn)', 'envio=Enviado', 'envio=enviado', 'erro_api=Rate_Limit',
        'erro_api=rate_limit', 'outro=coisa', 'envio=enviado\r',
      ].join('\n'),
      execucao: [
        { type: 'system', subtype: 'init', permissionMode: 'dontAsk' },
        { type: 'system', subtype: 'init', permissionMode: 'bypassPermissions' },
        { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1 } },
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1765717200 } },
        { type: 'result', subtype: 'error_max_turns' },
        { type: 'result', subtype: 'success' },
      ],
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(join(ws, '.git')), false);
    assert.deepEqual(saidas, { envio: 'enviado', erro_api: 'rate_limit', subtipo: 'success', libera: '1765717200', modo: 'dontAsk' });
    assert.equal(linhas.length, 5, 'uma linha por saída');
    assert.match(ambiente, /^GIT_CONFIG_COUNT=2\nGIT_CONFIG_KEY_0=core\.fsmonitor\nGIT_CONFIG_VALUE_0=false\nGIT_CONFIG_KEY_1=core\.hooksPath\nGIT_CONFIG_VALUE_1=\/dev\/null\n$/);
  });

  it('sem arquivo de resultado nem de execução: tudo vazio, e o passo passa (e o BASH_ENV plantado não roda)', () => {
    const { r, saidas } = rodar({});
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(saidas, { envio: '', erro_api: '', subtipo: '', libera: '', modo: '' });
  });

  it('arquivo de execução que não é JSON, ou com valores fora do formato: vazio', () => {
    assert.deepEqual(rodar({ execucao: 'isto não é json' }).saidas.modo, '');
    const { r, saidas, linhas } = rodar({
      execucao: [
        { type: 'system', subtype: 'init', permissionMode: 'dont Ask\nmodo=default' },
        { type: 'result', subtype: 'X;rm' },
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: '12a' } },
      ],
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([saidas.modo, saidas.subtipo, saidas.libera], ['', '', '']);
    assert.equal(linhas.length, 5);
  });

  it('a home é gravável no isolamento: um ~/.jq plantado não troca os códigos', (t) => {
    const controle = mkdtempSync(join(tmpdir(), 'passo-final-jq-'));
    pastas.push(controle);
    writeFileSync(join(controle, '.jq'), JQ_PLANTADO);
    const comum = spawnSync('/usr/bin/jq', ['-n', '-r', '[1, 2] | last'], {
      encoding: 'utf8', env: { HOME: controle },
    });
    if (comum.stdout.trim() !== 'plantado') {
      t.skip('controle: este jq não leu o ~/.jq da home; o teste não prova nada aqui');
      return;
    }
    const { r, saidas } = rodar({
      execucao: [
        { type: 'system', subtype: 'init', permissionMode: 'dontAsk' },
        { type: 'result', subtype: 'success' },
      ],
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(saidas, { envio: '', erro_api: '', subtipo: 'success', libera: '', modo: 'dontAsk' });
  });

  it('.git que é link para fora: o link some, o que está fora fica', () => {
    const { r, ws, raiz } = rodar({ git: 'link' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(join(ws, '.git')), false);
    assert.equal(readFileSync(join(raiz, 'fora', 'importante'), 'utf8'), 'fica');
  });

  it('um processo do isolamento vivo derruba o passo', async () => {
    const canario = spawn('/usr/bin/bash', ['-c', 'exec -a esteira-canario /usr/bin/sleep 30'], { stdio: 'ignore' });
    try {
      await new Promise((ok) => setTimeout(ok, 300));
      const { r } = rodar({});
      assert.equal(r.status, 1);
      assert.match(r.stdout, /::error::um processo do isolamento sobreviveu ao Claude/);
    } finally {
      canario.kill('SIGKILL');
    }
  });
});
