// A ação avisar (acoes/avisar/action.yml): o texto (entradas, env e o corte) e o comportamento, rodando o bloco do run:
// de verdade, com o shell do runner e um curl falso no PATH, que grava os argumentos, o arquivo -K, o corpo e o texto.
// O comportamento roda onde há bash 4 ou mais novo e python3, como no runner do GitHub.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linhaAviso, truncar } from '../lib.mjs';
import { MAX_AVISO } from '../mensagens.mjs';
import { REPOSITORIO } from './fixtures.mjs';
import { chaveDoPasso, chaveDoTopo, corposRun, ler, paresDoBloco, passos, valorNoPasso } from './yaml-texto.mjs';

const ACAO = ler('acoes/avisar/action.yml');
const PASSOS = passos(ACAO.split('\n'));
const BLOCOS_RUN = corposRun(ACAO);

/** O bloco do run: sem o recuo comum, como o YAML o entrega ao bash. */
const CORPO = (() => {
  const linhas = (BLOCOS_RUN[0]?.corpo ?? '').split('\n');
  const recuo = Math.min(...linhas.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return linhas.map((l) => l.slice(recuo)).join('\n').trimEnd();
})();

/** Como o runner roda um passo com shell: bash numa action composta. */
const SHELL_DO_RUNNER = ['--noprofile', '--norc', '-eo', 'pipefail'];

const LINHA = linhaAviso(REPOSITORIO, 12, 'Filtro de concluídas');
const TOKEN = '123456:token-falso-de-teste';
const CHAT = '-1001';
const HOST = 'gancho.exemplo.invalid';
const SEGREDO_DO_CAMINHO = 'c0ffee-caminho-secreto';
const URL_WEBHOOK = `https://${HOST}/aviso/${SEGREDO_DO_CAMINHO}`;

const NAO_ACEITOU_WEBHOOK = (codigo) => `::warning::o webhook não aceitou o aviso (HTTP ${codigo})`;
const TOKEN_INVALIDO = '::warning::TELEGRAM_BOT_TOKEN com formato inválido (espaço ou quebra de linha?); aviso pulado';
const CHAT_INVALIDO = '::warning::TELEGRAM_CHAT_ID com formato inválido (use o número do chat ou @canal); aviso pulado';

/**
 * Os comandos que o runner do GitHub processaria nesta saída, numa imitação simples: a linha termina em \r, \n ou
 * \r\n; "::nome::" vale no começo da linha (depois dos espaços) e "##[nome]" em qualquer ponto; depois de
 * "::stop-commands::<marcador>", nada vale até "::<marcador>::".
 */
function comandosDoRunner(saida) {
  const comandos = [];
  let marcador = null;
  for (const linha of saida.split(/\r\n|\r|\n/)) {
    const v2 = /^::([^\s:]+)[^:]*::(.*)$/.exec(linha.trimStart());
    const v1 = v2 ? null : /##\[([^\s\]]+)[^\]]*\](.*)$/.exec(linha);
    const m = v2 ?? v1;
    if (!m) continue;
    if (marcador !== null) {
      if (v2 && m[1] === marcador) marcador = null;
      continue;
    }
    if (m[1] === 'stop-commands') marcador = m[2];
    else comandos.push(`::${m[1]}::${m[2]}`);
  }
  return { comandos, parado: marcador !== null };
}

/** Os argumentos do curl não repetem o envio (--retry) nem seguem redirecionamento (-L, --location). */
function semRepetirNemSeguir(argumentos) {
  assert.ok(!argumentos.some((a) => /^--(retry|location)/.test(a)), argumentos.join(' '));
  assert.ok(!argumentos.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes('L')), argumentos.join(' '));
}

describe('acoes/avisar · texto', () => {
  it('entradas: canal e texto obrigatórios; token, chat e url opcionais e vazios por padrão', () => {
    const bloco = chaveDoTopo(ACAO, 'inputs');
    assert.deepEqual([...paresDoBloco(bloco).keys()], ['canal', 'texto', 'token', 'chat', 'url']);
    const texto = `${bloco.join('\n')}\n`;
    for (const e of ['canal', 'texto']) {
      assert.match(texto, new RegExp(`\\n {2}${e}:\\n(?: {4}.*\\n)*? {4}required: true\\n`), e);
    }
    for (const e of ['token', 'chat', 'url']) {
      assert.match(texto, new RegExp(`\\n {2}${e}:\\n(?: {4}.*\\n)*? {4}required: false\\n {4}default: ''\\n`), e);
    }
  });

  it('um passo só, em bash, com as entradas por env: (nada de ${{ }} no run:)', () => {
    assert.equal(PASSOS.length, 1);
    assert.equal(BLOCOS_RUN.length, 1);
    const [passo] = PASSOS;
    assert.equal(valorNoPasso(passo, 'shell'), 'bash');
    assert.deepEqual(Object.fromEntries(paresDoBloco(chaveDoPasso(passo, 'env'))), {
      CANAL: '${{ inputs.canal }}',
      TEXTO: '${{ inputs.texto }}',
      TG_TOKEN: '${{ inputs.token }}',
      TG_CHAT: '${{ inputs.chat }}',
      WEBHOOK_URL: '${{ inputs.url }}',
    });
    assert.ok(!CORPO.includes('${{'));
  });

  it('o corte é o MAX_AVISO das mensagens, e todo python3 roda isolado (-I: nada do diretório de trabalho)', () => {
    assert.ok(CORPO.includes(`if len(texto) > ${MAX_AVISO}:`));
    assert.ok(CORPO.includes(`texto = texto[:${MAX_AVISO - 1}] + "…"`));
    const chamadas = [...CORPO.matchAll(/\bpython3\b(.{0,3})/g)].map((m) => m[1]);
    assert.ok(chamadas.length >= 3, `python3 aparece ${chamadas.length} vez(es)`);
    for (const resto of chamadas) assert.equal(resto, ' -I');
  });

  it('a descrição documenta os canais, o corpo do webhook (contrato) e que o endereço precisa ser secreto', () => {
    const descricao = chaveDoTopo(ACAO, 'description').join(' ').replace(/\s+/g, ' ');
    for (const trecho of ['telegram, webhook ou nenhum', '"versao": 1', '"repositorio"', '"linha"', '"texto"',
      '"execucao"', 'só por https', 'sem repetir', 'secreto e difícil de adivinhar']) {
      assert.ok(descricao.includes(trecho), trecho);
    }
  });
});

const PODE_RODAR = (() => {
  const r = spawnSync('bash', ['-c', 'command -v python3 >/dev/null && echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8' });
  return r.status === 0 && Number(r.stdout.trim()) >= 4;
})();

/** curl falso: grava os argumentos (separados por NUL), o arquivo -K, o corpo e o texto; responde o que o teste pediu. */
const CURL_FALSO = [
  '#!/usr/bin/env bash',
  'set -u',
  'r=$FALSO_REGISTRO',
  'printf \'%s\\0\' "$@" > "$r/argumentos"',
  'saida=',
  'while [ "$#" -gt 0 ]; do',
  '  case "$1" in',
  '    -K | --config) cp -- "$2" "$r/configuracao"; shift 2 ;;',
  '    -o | --output) saida=$2; shift 2 ;;',
  '    --data-binary) case "$2" in @*) cp -- "${2#@}" "$r/corpo" ;; esac; shift 2 ;;',
  '    --data-urlencode) case "$2" in text@*) cp -- "${2#text@}" "$r/texto" ;; esac; shift 2 ;;',
  '    *) shift ;;',
  '  esac',
  'done',
  'if [ -n "$saida" ] && [ "$saida" != /dev/null ]; then printf \'%s\' "$FALSO_RESPOSTA" > "$saida"; fi',
  'printf \'%s\' "$FALSO_CODIGO"',
  'exit "$FALSO_SAIDA"',
].join('\n');

/**
 * python3 falso: "falha" sai com erro; "pasta-no-cfg" põe uma pasta no lugar do curl.cfg e sai bem, para provocar um
 * erro que o bloco não trata (e provar que mesmo assim ele sai com 0).
 */
const PYTHON_FALSO = [
  '#!/usr/bin/env bash',
  'if [ "$FALSO_PYTHON" = pasta-no-cfg ] && [ "$#" -ge 3 ]; then mkdir -p "$3/curl.cfg"; exit 0; fi',
  'exit 1',
].join('\n');

describe('acoes/avisar · comportamento', { skip: PODE_RODAR ? false : 'sem bash 4+ ou python3 (roda na CI)' }, () => {
  const pastas = [];
  after(() => {
    for (const p of pastas) rmSync(p, { recursive: true, force: true });
  });

  /**
   * Roda o bloco com o shell do runner. Todo aviso sai com 0 e não deixa a pasta temporária no RUNNER_TEMP. Devolve a
   * saída e o que o curl falso recebeu (curl: null quando ele não foi chamado).
   */
  function rodar({
    canal, texto, token = '', chat = '', url = '', codigo = '200', saidaDoCurl = '0', resposta = '', python = '',
    semPastaTemporaria = false,
  }) {
    const raiz = mkdtempSync(join(tmpdir(), 'avisar-'));
    pastas.push(raiz);
    const falsos = join(raiz, 'bin');
    const registro = join(raiz, 'registro');
    const temp = join(raiz, 'temp');
    for (const p of [falsos, registro, temp]) mkdirSync(p);
    writeFileSync(join(falsos, 'curl'), `${CURL_FALSO}\n`);
    chmodSync(join(falsos, 'curl'), 0o755);
    if (python) {
      writeFileSync(join(falsos, 'python3'), `${PYTHON_FALSO}\n`);
      chmodSync(join(falsos, 'python3'), 0o755);
    }
    const script = join(raiz, 'avisar.sh');
    writeFileSync(script, `${CORPO}\n`);
    const r = spawnSync('bash', [...SHELL_DO_RUNNER, script], {
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        PATH: `${falsos}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        HOME: raiz,
        RUNNER_TEMP: semPastaTemporaria ? join(raiz, 'nao-existe') : temp,
        GITHUB_REPOSITORY: REPOSITORIO,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '4242',
        CANAL: canal,
        TEXTO: texto,
        TG_TOKEN: token,
        TG_CHAT: chat,
        WEBHOOK_URL: url,
        FALSO_REGISTRO: registro,
        FALSO_CODIGO: codigo,
        FALSO_SAIDA: saidaDoCurl,
        FALSO_RESPOSTA: resposta,
        FALSO_PYTHON: python,
      },
    });
    assert.equal(r.status, 0, `o aviso derrubou o passo: ${r.stderr}`);
    assert.deepEqual(readdirSync(temp), [], 'a pasta temporária ficou');
    const doRegistro = (nome) => (existsSync(join(registro, nome)) ? readFileSync(join(registro, nome), 'utf8') : null);
    const argumentos = doRegistro('argumentos');
    return {
      saida: r.stdout,
      erro: r.stderr,
      linhas: r.stdout.split('\n').filter(Boolean),
      curl: argumentos === null ? null : {
        argumentos: argumentos.split('\0').slice(0, -1),
        configuracao: doRegistro('configuracao'),
        corpo: doRegistro('corpo'),
        texto: doRegistro('texto'),
      },
    };
  }

  describe('canal', () => {
    it('vazio: warning "aviso sem canal", e nada sai do runner', () => {
      const r = rodar({ canal: '', texto: LINHA, token: TOKEN, chat: CHAT, url: URL_WEBHOOK });
      assert.deepEqual(r.linhas, ['::warning::aviso sem canal; nada enviado']);
      assert.equal(r.curl, null);
    });

    it('desconhecido: warning sem ecoar o valor', () => {
      for (const canal of ['sms', 'Telegram', 'webhook ', 'nenhum\n::error::injetado']) {
        const r = rodar({ canal, texto: LINHA, token: TOKEN, chat: CHAT, url: URL_WEBHOOK });
        const aviso = '::warning::canal de aviso desconhecido (use telegram, webhook ou nenhum); nada enviado';
        assert.deepEqual(r.linhas, [aviso], JSON.stringify(canal));
        assert.equal(r.curl, null);
      }
    });

    it('texto vazio: notice, antes de qualquer rede (telegram com segredos falsos, webhook e nenhum)', () => {
      for (const canal of ['telegram', 'webhook', 'nenhum']) {
        const r = rodar({ canal, texto: ' \n\t \r\n', token: TOKEN, chat: CHAT, url: URL_WEBHOOK });
        assert.deepEqual(r.linhas, ['::notice::aviso vazio; nada a enviar'], canal);
        assert.equal(r.curl, null, canal);
      }
    });
  });

  describe('nenhum', () => {
    it('notice com a 1ª linha (% e CR escapados) e o texto no log com "| "; nada do texto vira comando', () => {
      const texto = [
        `${LINHA} a 100%\r::error::depois do CR`,
        'entendi assim: filtrar as concluídas',
        '::error::x',
        '  ::warning::recuado',
        'antes ##[error]no meio',
        '',
        'fim',
      ].join('\n');
      const r = rodar({ canal: 'nenhum', texto, token: TOKEN, chat: CHAT, url: URL_WEBHOOK });
      assert.equal(r.curl, null, 'nada sai do runner');
      assert.ok(!r.saida.includes('\r'), 'nenhum CR cru na saída: o runner corta a linha nele');
      const [notice, inicio, ...resto] = r.linhas;
      assert.equal(notice, `::notice::aviso não enviado (canal nenhum): ${LINHA} a 100%25%0D::error::depois do CR`);
      const marcador = /^::stop-commands::([0-9a-f]{32})$/.exec(inicio)?.[1];
      assert.ok(marcador, inicio);
      assert.deepEqual(resto, [
        `| ${LINHA} a 100%`,
        '| ::error::depois do CR',
        '| entendi assim: filtrar as concluídas',
        '| ::error::x',
        '|   ::warning::recuado',
        '| antes ##[error]no meio',
        '| ',
        '| fim',
        `::${marcador}::`,
      ]);
      assert.deepEqual(comandosDoRunner(r.saida), { comandos: [notice], parado: false });
      assert.ok(!r.saida.includes(TOKEN) && !r.saida.includes(HOST));
    });

    it('o marcador do stop-commands é novo a cada aviso', () => {
      const [, a] = rodar({ canal: 'nenhum', texto: LINHA }).linhas;
      const [, b] = rodar({ canal: 'nenhum', texto: LINHA }).linhas;
      assert.match(a, /^::stop-commands::[0-9a-f]{32}$/);
      assert.notEqual(a, b);
    });
  });

  describe('telegram', () => {
    it('sem token ou sem chat: warning, sem rede', () => {
      for (const [token, chat] of [['', CHAT], [TOKEN, ''], ['', '']]) {
        const r = rodar({ canal: 'telegram', texto: LINHA, token, chat });
        assert.deepEqual(r.linhas, ['::warning::telegram sem TELEGRAM_BOT_TOKEN ou TELEGRAM_CHAT_ID; aviso pulado']);
        assert.equal(r.curl, null);
      }
    });

    it('as pontas do token e do chat (espaço, tab, CR, LF) não contam: o segredo colado com o Enter funciona', () => {
      const casos = [
        [`${TOKEN}\n`, CHAT, CHAT],
        [`${TOKEN}\r\n`, `${CHAT}\r\n`, CHAT],
        [` \t${TOKEN} \r\n`, '\t @canal_de_avisos \n', '@canal_de_avisos'],
        [TOKEN, '-1001234567890\n', '-1001234567890'],
        // O @ de 4 caracteres (nome colecionável) e o de 32 valem.
        [TOKEN, '@abcd', '@abcd'],
        [TOKEN, `@${'a'.repeat(32)}\n`, `@${'a'.repeat(32)}`],
      ];
      for (const [token, chat, chatLimpo] of casos) {
        const r = rodar({ canal: 'telegram', texto: LINHA, token, chat, resposta: '{"ok":true}' });
        const onde = JSON.stringify([token, chat]);
        assert.deepEqual(r.linhas, ['aviso enviado ao Telegram'], onde);
        assert.equal(r.curl.configuracao, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`, onde);
        assert.ok(r.curl.argumentos.includes(`chat_id=${chatLimpo}`), onde);
      }
    });

    it('token ou chat fora do formato do Telegram: warning próprio, sem rede e sem ecoar o valor', () => {
      // Todo valor ruim tem "SEG" (de segredo), que nunca aparece na saída.
      const casos = [
        [TOKEN_INVALIDO, '123456:SEGREDO com-espaco', CHAT],
        [TOKEN_INVALIDO, '123456:"SEGREDO"', CHAT],
        [TOKEN_INVALIDO, `123456:SEGREDO\nurl = "https://outro.exemplo.invalid/"`, CHAT],
        [TOKEN_INVALIDO, 'SEGREDO-sem-numero', CHAT],
        [TOKEN_INVALIDO, ' \r\n', CHAT],
        [CHAT_INVALIDO, TOKEN, 'SEGREDO-com-letras'],
        [CHAT_INVALIDO, TOKEN, '@SEG'],
        [CHAT_INVALIDO, TOKEN, `@SEG${'a'.repeat(30)}`],
        [CHAT_INVALIDO, TOKEN, `${CHAT}\n::error::SEGREDO`],
      ];
      for (const [aviso, token, chat] of casos) {
        const r = rodar({ canal: 'telegram', texto: LINHA, token, chat, resposta: '{"ok":true}' });
        const onde = JSON.stringify([token, chat]);
        assert.deepEqual(r.linhas, [aviso], onde);
        assert.equal(r.curl, null, onde);
        assert.deepEqual(comandosDoRunner(r.saida), { comandos: [aviso], parado: false }, onde);
        assert.ok(!r.saida.includes('SEG') && !r.erro.includes('SEG'), onde);
      }
    });

    it('envia: o token só no arquivo -K, o texto por arquivo, sem --retry nem -L; 200 com ok:true', () => {
      const texto = `${LINHA}\nentendi assim: filtrar as concluídas`;
      const r = rodar({ canal: 'telegram', texto, token: TOKEN, chat: CHAT, resposta: '{"ok":true,"result":{}}' });
      assert.deepEqual(r.linhas, ['aviso enviado ao Telegram']);
      assert.equal(r.curl.configuracao, `url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
      assert.equal(r.curl.texto, texto);
      assert.ok(!r.curl.argumentos.some((a) => a.includes(TOKEN)), 'o token não vai na linha de comando');
      assert.ok(!r.saida.includes(TOKEN) && !r.erro.includes(TOKEN), 'nem no log');
      assert.ok(r.curl.argumentos.includes('disable_web_page_preview=true'));
      semRepetirNemSeguir(r.curl.argumentos);
    });

    it('texto acima do MAX_AVISO é cortado com "…" (pontos de código, como o truncar)', () => {
      const texto = `${LINHA}\n${'é'.repeat(MAX_AVISO)}`;
      const r = rodar({ canal: 'telegram', texto, token: TOKEN, chat: CHAT, resposta: '{"ok":true}' });
      assert.equal(r.curl.texto, truncar(texto, MAX_AVISO));
      assert.equal(Array.from(r.curl.texto).length, MAX_AVISO);
      assert.ok(r.curl.texto.endsWith('…'));
    });

    it('recusado: warning com o código e a descrição do Telegram, com %, CR e LF escapados', () => {
      const resposta = JSON.stringify({ ok: false, description: 'Bad Request: 100% errado\r\n::error::injetado' });
      const r = rodar({ canal: 'telegram', texto: LINHA, token: TOKEN, chat: CHAT, codigo: '400', resposta });
      const aviso = '::warning::o Telegram não aceitou o aviso (HTTP 400) Bad Request: 100%25 errado%0D%0A::error::injetado';
      assert.deepEqual(r.linhas, [aviso]);
      assert.deepEqual(comandosDoRunner(r.saida), { comandos: [aviso], parado: false });
    });

    it('falha de rede vira HTTP 000; 200 sem ok:true também é recusa', () => {
      const base = { canal: 'telegram', texto: LINHA, token: TOKEN, chat: CHAT };
      assert.deepEqual(rodar({ ...base, codigo: '000', saidaDoCurl: '7' }).linhas,
        ['::warning::o Telegram não aceitou o aviso (HTTP 000)']);
      assert.deepEqual(rodar({ ...base, resposta: '[1, 2]' }).linhas,
        ['::warning::o Telegram não aceitou o aviso (HTTP 200)']);
    });
  });

  describe('webhook', () => {
    it('sem url: warning, e o curl não é chamado', () => {
      const r = rodar({ canal: 'webhook', texto: LINHA, token: TOKEN, chat: CHAT });
      assert.deepEqual(r.linhas, ['::warning::webhook sem ESTEIRA_WEBHOOK_URL; aviso pulado']);
      assert.equal(r.curl, null);
    });

    it('o corpo JSON do contrato: os 5 campos, nesta ordem, com o acento como está', () => {
      const texto = `${LINHA}\nentendi assim: "aspas" \\ barra\ne a última`;
      const r = rodar({ canal: 'webhook', texto, url: URL_WEBHOOK, codigo: '204' });
      assert.deepEqual(r.linhas, ['aviso enviado ao webhook']);
      const corpo = JSON.parse(r.curl.corpo);
      assert.deepEqual(Object.keys(corpo), ['versao', 'repositorio', 'linha', 'texto', 'execucao']);
      assert.deepEqual(corpo, {
        versao: 1,
        repositorio: REPOSITORIO,
        linha: LINHA,
        texto,
        execucao: `https://github.com/${REPOSITORIO}/actions/runs/4242`,
      });
      assert.ok(r.curl.corpo.includes('concluídas'), 'ensure_ascii=False');
    });

    it('o endereço só no arquivo -K: nunca nos argumentos, no log ou numa anotação', () => {
      for (const codigo of ['200', '500']) {
        const r = rodar({ canal: 'webhook', texto: LINHA, url: URL_WEBHOOK, codigo });
        assert.equal(r.curl.configuracao, `url = "${URL_WEBHOOK}"\n`);
        for (const pedaco of [URL_WEBHOOK, HOST, SEGREDO_DO_CAMINHO]) {
          assert.ok(!r.curl.argumentos.some((a) => a.includes(pedaco)), `nos argumentos: ${pedaco}`);
          assert.ok(!r.saida.includes(pedaco) && !r.erro.includes(pedaco), `na saída: ${pedaco}`);
        }
      }
    });

    it('só https (--proto =https), sem -L, sem --retry, até 20 s, sem globbing, os cabeçalhos e o corpo por arquivo', () => {
      const { argumentos } = rodar({ canal: 'webhook', texto: LINHA, url: URL_WEBHOOK }).curl;
      const valorDe = (opcao) => argumentos[argumentos.indexOf(opcao) + 1];
      assert.equal(valorDe('--proto'), '=https');
      assert.equal(valorDe('--max-time'), '20');
      assert.ok(argumentos.includes('--globoff'));
      assert.match(valorDe('-K'), /\/curl\.cfg$/);
      assert.match(valorDe('--data-binary'), /^@.+\/corpo\.json$/);
      assert.equal(valorDe('-o'), '/dev/null', 'a resposta não vai para lugar nenhum');
      const cabecalhos = argumentos.flatMap((a, i) => (a === '-H' ? [argumentos[i + 1]] : []));
      assert.deepEqual(cabecalhos, ['Content-Type: application/json', 'User-Agent: esteira']);
      semRepetirNemSeguir(argumentos);
    });

    it('2xx é entregue; outro código (redirecionamento também) e falha de rede (000) viram warning com o código', () => {
      const base = { canal: 'webhook', texto: LINHA, url: URL_WEBHOOK };
      for (const codigo of ['200', '201', '204', '299']) {
        assert.deepEqual(rodar({ ...base, codigo }).linhas, ['aviso enviado ao webhook'], codigo);
      }
      for (const [codigo, saidaDoCurl] of [['500', '0'], ['404', '0'], ['301', '0'], ['000', '7'], ['000', '28']]) {
        const r = rodar({ ...base, codigo, saidaDoCurl, resposta: 'resposta do servidor' });
        assert.deepEqual(r.linhas, [NAO_ACEITOU_WEBHOOK(codigo)], `${codigo}/${saidaDoCurl}`);
        assert.ok(!r.saida.includes('resposta do servidor'));
      }
    });

    it('o código vale mesmo com o curl saindo com erro depois da resposta (corpo curto, lento ou cortado)', () => {
      const base = { canal: 'webhook', texto: LINHA, url: URL_WEBHOOK };
      for (const saidaDoCurl of ['18', '28', '56']) {
        assert.deepEqual(rodar({ ...base, codigo: '200', saidaDoCurl }).linhas, ['aviso enviado ao webhook'], saidaDoCurl);
      }
      assert.deepEqual(rodar({ ...base, codigo: '500', saidaDoCurl: '18' }).linhas, [NAO_ACEITOU_WEBHOOK('500')]);
      // Controle: sem resposta nenhuma o -w imprime 000, e sem saída nenhuma (curl ausente) também vira 000.
      for (const [codigo, saidaDoCurl] of [['000', '7'], ['', '127']]) {
        assert.deepEqual(rodar({ ...base, codigo, saidaDoCurl }).linhas, [NAO_ACEITOU_WEBHOOK('000')], saidaDoCurl);
      }
    });

    it('código fora do formato vira 000: nada que o curl imprima abre comando', () => {
      const r = rodar({ canal: 'webhook', texto: LINHA, url: URL_WEBHOOK, codigo: '200\n::error::injetado' });
      assert.deepEqual(r.linhas, [NAO_ACEITOU_WEBHOOK('000')]);
    });

    it('texto acima do MAX_AVISO é cortado com "…", e a linha é a 1ª do texto', () => {
      const texto = `${LINHA}\n${'a'.repeat(MAX_AVISO)}`;
      const corpo = JSON.parse(rodar({ canal: 'webhook', texto, url: URL_WEBHOOK }).curl.corpo);
      assert.equal(corpo.texto, truncar(texto, MAX_AVISO));
      assert.equal(Array.from(corpo.texto).length, MAX_AVISO);
      assert.ok(corpo.texto.endsWith('…'));
      assert.equal(corpo.linha, LINHA);
    });

    it('endereço que não é https, ou que quebraria o arquivo do curl, é recusado sem ecoar', () => {
      const ruins = [
        `http://${HOST}/x`, `ftp://${HOST}/x`, 'https://', `${HOST}/x`, `https://${HOST}/a"b`, `https://${HOST}/a b`,
        `https://${HOST}/a\\b`, `https://${HOST}/x\nurl = "https://outro.exemplo.invalid/"`, `https://${HOST}/é`,
      ];
      for (const url of ruins) {
        const r = rodar({ canal: 'webhook', texto: LINHA, url });
        assert.deepEqual(r.linhas, ['::warning::ESTEIRA_WEBHOOK_URL não é um endereço https:// válido; aviso pulado'],
          JSON.stringify(url));
        assert.equal(r.curl, null);
        assert.ok(!r.saida.includes('exemplo.invalid') && !r.erro.includes('exemplo.invalid'));
      }
    });

    it('espaço e quebra de linha nas pontas do segredo não contam', () => {
      const r = rodar({ canal: 'webhook', texto: LINHA, url: ` ${URL_WEBHOOK}\n` });
      assert.equal(r.curl.configuracao, `url = "${URL_WEBHOOK}"\n`);
    });
  });

  describe('falhas do próprio runner', () => {
    it('python3 com erro: telegram e webhook viram warning, sem rede; nenhum ainda dá o notice', () => {
      for (const canal of ['telegram', 'webhook']) {
        const r = rodar({ canal, texto: LINHA, token: TOKEN, chat: CHAT, url: URL_WEBHOOK, python: 'falha' });
        assert.deepEqual(r.linhas, ['::warning::não consegui preparar o texto do aviso; aviso pulado'], canal);
        assert.equal(r.curl, null, canal);
      }
      const r = rodar({ canal: 'nenhum', texto: LINHA, python: 'falha' });
      assert.deepEqual(r.linhas, [
        `::notice::aviso não enviado (canal nenhum): ${LINHA}`,
        '::warning::não consegui mostrar o texto do aviso no log',
      ]);
    });

    it('sem pasta temporária: warning, sem rede', () => {
      const r = rodar({ canal: 'webhook', texto: LINHA, url: URL_WEBHOOK, semPastaTemporaria: true });
      assert.deepEqual(r.linhas, ['::warning::não consegui criar a pasta temporária do aviso; aviso pulado']);
      assert.equal(r.curl, null);
    });

    it('um erro que o bloco não previu vira warning: o passo sai com 0 e a pasta temporária some', () => {
      const r = rodar({ canal: 'telegram', texto: LINHA, token: TOKEN, chat: CHAT, python: 'pasta-no-cfg' });
      assert.deepEqual(r.linhas, ['::warning::o aviso parou num erro inesperado (código 1); nada enviado']);
      assert.equal(r.curl, null);
    });
  });
});
