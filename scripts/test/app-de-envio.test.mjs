// O token da App de envio (B+), rodando os passos de verdade num diretório temporário: o passo "token" guarda no
// arquivo do gancho só o que o gancho aceitaria (e nunca derruba o job), e o "revogar" apaga o arquivo, revoga o token
// com o cabeçalho pela entrada padrão e também nunca derruba o job. Só onde há /usr/bin/bash, como no runner do GitHub.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tokenDeEnvio } from '../enviar-obra.mjs';
import { corposRun, jobs, ler, passos, valorNoPasso, workflows } from './yaml-texto.mjs';

const ARQUIVO = '.github/workflows/esteira-implementar.yml';
/** O passo de id dado no job claude de um workflow, ou undefined. */
const passoDe = (arquivo, id) => passos(jobs(ler(arquivo)).get('claude') ?? []).find((p) => valorNoPasso(p, 'id') === id);
/** As obras: os workflows cujo job claude gera o token da App de envio. */
const OBRAS = workflows().filter((w) => passoDe(w, 'app'));
const SHELL = '/usr/bin/env -u BASH_ENV -u ENV HOME=/nonexistent PATH=/usr/bin:/bin /usr/bin/bash --noprofile --norc -eo pipefail {0}';

// Só letras, números e "_", como o token de antes de 2026 (sem o prefixo dele, que os varredores de segredo procuram).
const VALIDO = `teste_${'A1b2C3d4'.repeat(4)}`;
// O formato de 2026 (ghs_<id da App>_<JWT>, uns 520 caracteres), com o ponto e o hífen do JWT. Também sem o prefixo.
const NOVO = `teste_1234567_${'Ab-9_x'.repeat(6)}.${'cD_8-y'.repeat(63)}.${'Ef9-_z'.repeat(14)}`;
const SLUG = 'app-de-teste';

/** O passo do job claude e o corpo do run dele, sem o recuo. */
function passoDoClaude(id) {
  const passo = passos(jobs(ler(ARQUIVO)).get('claude')).find((p) => valorNoPasso(p, 'id') === id);
  const [{ corpo }] = corposRun(passo.join('\n'));
  const linhas = corpo.split('\n');
  const recuo = Math.min(...linhas.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return { passo, corpo: linhas.map((l) => l.slice(recuo)).join('\n').trimEnd() };
}

describe('token da App de envio · texto', () => {
  it('toda obra tem os mesmos passos da App, do token e do revogar, linha por linha: o comportamento abaixo vale para todas', () => {
    assert.ok(OBRAS.includes(ARQUIVO) && OBRAS.length >= 2, OBRAS.join(', '));
    // Sem as linhas de comentário: a divisão em passos põe no fim de um passo o comentário do passo seguinte.
    for (const id of ['app', 'token', 'revogar']) {
      const [primeiro, ...outros] = OBRAS.map((w) => passoDe(w, id).filter((l) => !l.trim().startsWith('#')));
      outros.forEach((passo, i) => assert.deepEqual(passo, primeiro, `${id}: ${OBRAS[i + 1]}`));
    }
  });

  it('os dois passos rodam com o shell fixo que o teste de comportamento usa', () => {
    for (const id of ['token', 'revogar']) assert.equal(valorNoPasso(passoDoClaude(id).passo, 'shell'), SHELL, id);
  });

  it('o arquivo do token já nasce fechado: umask 077 antes de gravar (o chmod 600 é para o arquivo que sobrou)', () => {
    const { corpo } = passoDoClaude('token');
    const umask = corpo.indexOf('\numask 077\n');
    assert.ok(umask > 0 && umask < corpo.indexOf('> "$pasta/token"'));
  });
});

const PODE_RODAR = existsSync('/usr/bin/bash') && existsSync('/usr/bin/curl');

describe('token da App de envio · comportamento', { skip: PODE_RODAR ? false : 'sem /usr/bin/bash ou curl (roda na CI)' }, () => {
  const pastas = [];
  after(() => pastas.forEach((p) => rmSync(p, { recursive: true, force: true })));

  /**
   * Roda o corpo de um passo com o shell fixo; a pasta do gancho existe, a menos que semPasta. Com curlrc, a pasta do
   * teste ganha um .curlrc (o da home) e um curlrc (o do XDG), e o CURL_HOME e o XDG_CONFIG_HOME apontam para ela.
   */
  async function rodar(id, env, { semPasta = false, tokenAntigo, curlrc } = {}) {
    const raiz = mkdtempSync(join(tmpdir(), 'esteira-app-'));
    pastas.push(raiz);
    const temp = join(raiz, 'temp');
    mkdirSync(temp);
    const arquivo = join(temp, 'esteira-gancho', 'token');
    if (!semPasta) mkdirSync(join(temp, 'esteira-gancho'), { mode: 0o700 });
    if (tokenAntigo !== undefined) writeFileSync(arquivo, tokenAntigo, { mode: 0o644 });
    const saida = join(raiz, 'saida');
    writeFileSync(saida, '');
    const script = join(raiz, 'passo.sh');
    writeFileSync(script, `${passoDoClaude(id).corpo}\n`);
    const casa = {};
    if (curlrc !== undefined) {
      writeFileSync(join(raiz, '.curlrc'), curlrc);
      writeFileSync(join(raiz, 'curlrc'), curlrc);
      Object.assign(casa, { CURL_HOME: raiz, XDG_CONFIG_HOME: raiz });
    }
    const [cmd, ...args] = SHELL.replace('{0}', script).split(' ');
    const filho = spawn(cmd, args, { env: { HOME: raiz, RUNNER_TEMP: temp, GITHUB_OUTPUT: saida, ...casa, ...env } });
    let stdout = '';
    let stderr = '';
    filho.stdout.on('data', (d) => { stdout += d; });
    filho.stderr.on('data', (d) => { stderr += d; });
    const status = await new Promise((resolve) => filho.on('close', resolve));
    const linhas = readFileSync(saida, 'utf8').split('\n').filter(Boolean);
    return { status, stdout, stderr, temp, arquivo, linhas };
  }

  const guardar = (opcoes = {}, extra) => rodar('token', {
    APP: 'success', TOKEN: VALIDO, SLUG, SLUG_CONFIG: SLUG, ...opcoes,
  }, extra);

  /** Recusou: passo verde, pronto=false com o motivo, nenhum arquivo e o token (o dado, se longo) em lugar nenhum. */
  function recusou(r, motivo, token = VALIDO) {
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.linhas, ['pronto=false', `motivo=${motivo}`]);
    assert.ok(!existsSync(r.arquivo), 'nenhum arquivo de token');
    const vazou = (t) => t.includes(VALIDO) || (token.length >= 20 && t.includes(token));
    assert.ok(![r.stdout, r.stderr, ...r.linhas].some(vazou), 'o token não aparece');
  }

  const CARACTERE = 'o token da App de envio veio num formato inesperado (um caractere que o núcleo não aceita)';
  const TAMANHO = (n) => `o token da App de envio veio num formato inesperado (${n} caracteres; o núcleo aceita de 20 a 4096)`;

  it('guarda o token: só o token e a quebra de linha, modo 600, e o gancho lê exatamente ele', async () => {
    const r = await guardar();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.linhas, ['pronto=true']);
    assert.equal(readFileSync(r.arquivo, 'utf8'), `${VALIDO}\n`);
    assert.equal(statSync(r.arquivo).mode & 0o777, 0o600);
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: r.temp }), VALIDO);
    assert.ok(![r.stdout, r.stderr].some((t) => t.includes(VALIDO)), 'o token não vai para o log');
  });

  it('guarda o token no formato de 2026 (ghs_<id da App>_<JWT>, uns 520 caracteres), e o gancho lê exatamente ele', async () => {
    assert.ok(NOVO.length > 500 && /[.]/.test(NOVO) && /-/.test(NOVO), 'o caso de teste tem a cara do formato novo');
    const r = await guardar({ TOKEN: NOVO });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.linhas, ['pronto=true']);
    assert.equal(readFileSync(r.arquivo, 'utf8'), `${NOVO}\n`);
    assert.equal(statSync(r.arquivo).mode & 0o777, 0o600);
    assert.equal(tokenDeEnvio({ RUNNER_TEMP: r.temp }), NOVO);
    assert.ok(![r.stdout, r.stderr].some((t) => t.includes(NOVO)), 'o token não vai para o log');
  });

  it('um arquivo que sobrou é trocado, não emendado, e volta ao modo 600', async () => {
    const r = await guardar({}, { tokenAntigo: `antigo_${'x'.repeat(30)}\n` });
    assert.deepEqual(r.linhas, ['pronto=true']);
    assert.equal(readFileSync(r.arquivo, 'utf8'), `${VALIDO}\n`);
    assert.equal(statSync(r.arquivo).mode & 0o777, 0o600);
  });

  it('nas bordas do tamanho (20 e 4096), e com ponto, hífen e "_" depois do 1º caractere: guarda, e o gancho aceita o mesmo', async () => {
    for (const token of ['a'.repeat(20), 'B'.repeat(4096), `9${'-'.repeat(19)}`, `Z${'.'.repeat(19)}`, `q${'_'.repeat(19)}`]) {
      const r = await guardar({ TOKEN: token });
      assert.deepEqual(r.linhas, ['pronto=true'], `${token.length}`);
      assert.equal(tokenDeEnvio({ RUNNER_TEMP: r.temp }), token);
    }
  });

  it('a App não gerou o token: recusa com o motivo de conferir a chave, o app.id e a instalação', async () => {
    for (const APP of ['failure', 'cancelled', 'skipped', '']) {
      recusou(await guardar({ APP }), 'não consegui gerar o token da App de envio: confira o segredo '
        + 'ESTEIRA_APP_PRIVATE_KEY, o app.id do config e se a App está instalada neste repositório');
    }
  });

  it('a chave é de outra App (ou faltou o slug): recusa sem guardar o token', async () => {
    const motivo = 'a chave ESTEIRA_APP_PRIVATE_KEY não é da App do app.slug do config';
    recusou(await guardar({ SLUG: 'outra-app' }), motivo);
    recusou(await guardar({ SLUG: '' }), motivo);
    recusou(await guardar({ SLUG_CONFIG: '' }), motivo);
    recusou(await guardar({ SLUG: '', SLUG_CONFIG: '' }), motivo);
    recusou(await guardar({ SLUG: `${SLUG} ` }), motivo);
  });

  it('o que o gancho recusaria, o passo recusa antes, com o motivo certo', async () => {
    // Começo que não é letra nem número, ou um caractere fora de letras, números, "_", "." e "-": quebraria o arquivo,
    // o ambiente do push ou o cabeçalho. Vem antes do tamanho: longo demais e com caractere ruim diz o caractere.
    const porCaractere = [
      `-${VALIDO}`, `.${VALIDO}`, `_${VALIDO}`, `${VALIDO} x`, `${VALIDO}\nlinha2`, `${VALIDO}ção`, `${VALIDO}$(id)`,
      `${VALIDO}*`, `${VALIDO}[a]`, `'${VALIDO}'`, `${VALIDO}/x`, `${VALIDO}:x`, `${VALIDO}@x`, `${VALIDO}+x`, `${VALIDO}=`,
      `${VALIDO}%2e`, `${NOVO}=`, `${'a'.repeat(4096)}!`,
    ];
    const porTamanho = ['', 'a'.repeat(19), 'a'.repeat(4097), `${NOVO}${'x'.repeat(4097 - NOVO.length)}`];
    const casos = [...porCaractere.map((t) => [t, CARACTERE]), ...porTamanho.map((t) => [t, TAMANHO(t.length)])];
    for (const [TOKEN, motivo] of casos) {
      const r = await guardar({ TOKEN });
      recusou(r, motivo, TOKEN);
      writeFileSync(r.arquivo, `${TOKEN}\n`);
      assert.equal(tokenDeEnvio({ RUNNER_TEMP: r.temp }), '', `o gancho também recusa ${JSON.stringify(TOKEN.slice(0, 40))}`);
    }
  });

  it('com espaço em volta, que o gancho apararia: o passo recusa (o action nunca manda assim)', async () => {
    for (const TOKEN of [`${VALIDO}\n`, ` ${VALIDO}`, `${VALIDO}\t`]) recusou(await guardar({ TOKEN }), CARACTERE);
  });

  it('sem a pasta do gancho: recusa sem criar nada', async () => {
    const r = await guardar({}, { semPasta: true });
    recusou(r, 'não consegui guardar o token da App de envio para o gancho');
    assert.ok(!existsSync(join(r.temp, 'esteira-gancho')));
    assert.equal(r.stderr, '');
  });

  /** Um servidor local no lugar da API: guarda cada pedido e responde com o código dado. */
  async function servidor(codigo) {
    const pedidos = [];
    const srv = createServer((req, res) => {
      pedidos.push({ metodo: req.method, url: req.url, cabecalhos: req.headers });
      res.writeHead(codigo).end();
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${srv.address().port}`, pedidos, fechar: () => new Promise((r) => srv.close(r)) };
  }

  const AVISO = '::warning::não consegui revogar o token da App de envio (ele expira sozinho em 1 hora)';

  it('revoga: apaga o arquivo e manda o DELETE com o token no cabeçalho, sem aviso', async () => {
    const api = await servidor(204);
    try {
      const r = await rodar('revogar', { TOKEN: VALIDO, GITHUB_API_URL: api.url }, { tokenAntigo: `${VALIDO}\n` });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!existsSync(r.arquivo));
      assert.equal(r.stdout, '');
      assert.equal(api.pedidos.length, 1);
      const [{ metodo, url, cabecalhos }] = api.pedidos;
      assert.equal(metodo, 'DELETE');
      assert.equal(url, '/installation/token');
      assert.equal(cabecalhos.authorization, `Bearer ${VALIDO}`);
      assert.equal(cabecalhos.accept, 'application/vnd.github+json');
      assert.equal(cabecalhos['x-github-api-version'], '2022-11-28');
    } finally {
      await api.fechar();
    }
  });

  it('revoga também o token no formato de 2026: o cabeçalho leva os uns 520 caracteres inteiros', async () => {
    const api = await servidor(204);
    try {
      const r = await rodar('revogar', { TOKEN: NOVO, GITHUB_API_URL: api.url }, { tokenAntigo: `${NOVO}\n` });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!existsSync(r.arquivo));
      assert.equal(r.stdout, '');
      assert.equal(api.pedidos.length, 1);
      assert.equal(api.pedidos[0].cabecalhos.authorization, `Bearer ${NOVO}`);
    } finally {
      await api.fechar();
    }
  });

  it('a API recusa ou não responde: o arquivo some do mesmo jeito, só um aviso, e o passo passa', async () => {
    const api = await servidor(500);
    try {
      for (const GITHUB_API_URL of [api.url, 'http://127.0.0.1:9']) {
        const r = await rodar('revogar', { TOKEN: VALIDO, GITHUB_API_URL }, { tokenAntigo: `${VALIDO}\n` });
        assert.equal(r.status, 0, r.stderr);
        assert.ok(!existsSync(r.arquivo));
        assert.equal(r.stdout.trim(), AVISO);
        assert.equal(r.stderr, '', 'o erro do curl não vai para o log: o aviso basta');
      }
    } finally {
      await api.fechar();
    }
  });

  /** Um curl qualquer, sem esperar parado: o servidor do teste roda neste mesmo processo. */
  function curlComum(args, env) {
    return new Promise((resolve) => spawn('/usr/bin/curl', args, { env, stdio: 'ignore' }).on('close', resolve));
  }

  it('a home é gravável no isolamento: um .curlrc plantado (home, CURL_HOME, XDG) não muda a revogação', async (t) => {
    const CURLRC = 'header = "X-Plantado: sim"\n';
    const api = await servidor(204);
    try {
      // Controle: o curl comum, com essa home, manda o cabeçalho plantado.
      const controle = mkdtempSync(join(tmpdir(), 'esteira-curlrc-'));
      pastas.push(controle);
      writeFileSync(join(controle, '.curlrc'), CURLRC);
      await curlComum(['-s', '--max-time', '5', '-o', '/dev/null', `${api.url}/controle`], { HOME: controle });
      if (!api.pedidos.some((p) => p.cabecalhos['x-plantado'] === 'sim')) {
        t.skip('controle: este curl não leu o .curlrc da home; o teste não prova nada aqui');
        return;
      }
      api.pedidos.length = 0;
      const r = await rodar('revogar', { TOKEN: VALIDO, GITHUB_API_URL: api.url },
        { tokenAntigo: `${VALIDO}\n`, curlrc: CURLRC });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '');
      assert.equal(api.pedidos.length, 1);
      assert.equal(api.pedidos[0].cabecalhos['x-plantado'], undefined, 'o curl da revogação leu o .curlrc plantado');
      assert.equal(api.pedidos[0].cabecalhos.authorization, `Bearer ${VALIDO}`);
    } finally {
      await api.fechar();
    }
  });

  it('sem token (ou sem a pasta): nada a revogar, nenhum aviso, e o passo passa', async () => {
    const api = await servidor(204);
    try {
      for (const extra of [{ tokenAntigo: `${VALIDO}\n` }, { semPasta: true }]) {
        const r = await rodar('revogar', { TOKEN: '', GITHUB_API_URL: api.url }, extra);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(!existsSync(r.arquivo));
        assert.equal(r.stdout, '');
      }
      const r = await rodar('revogar', { TOKEN: VALIDO, GITHUB_API_URL: api.url }, { semPasta: true });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '');
      assert.equal(api.pedidos.length, 1, 'sem a pasta, o token ainda é revogado');
    } finally {
      await api.fechar();
    }
  });
});
