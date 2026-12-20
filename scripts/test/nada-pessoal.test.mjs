// Nada pessoal no núcleo, que é público (o log da CI também), e nada da demo no código dele. Varre os arquivos
// versionados (git ls-files) e a lista dos caminhos deles, como mais um arquivo, sem escrever em claro nenhum dos
// termos que proíbe:
// - o login do dono vem do LICENSE. "<dono>/esteira" (o próprio núcleo, também "<dono>/esteira.git", com a barra
//   escapada de uma regex ou "%2F" de uma URL) vale em qualquer arquivo, com o nome do repositório acabando ali
//   ("<dono>/esteira-x" é outro repositório e não vale); "@<dono>" só no .github/CODEOWNERS; o login sozinho só no
//   LICENSE (as duas exceções valem para o conteúdo deles, não para os caminhos);
// - e-mail, só com o domínio reservado .invalid (o git@<host>: de um remoto SSH não é e-mail);
// - o nome do agente pessoal do dono, montado aqui na hora, em arquivo nenhum;
// - caminho de home (/Users/<x>/, /home/<x>/, C:\Users\<x>\), que traz o usuário da máquina;
// - IPv4 fora do 127.0.0.0/8, do 0.0.0.0 e das faixas de documentação;
// - nenhum formato de segredo do lib (PADROES_SEGREDO);
// - termos proibidos (nomes, clientes, projetos) só pelo hash sha256, para a lista não publicar o que protege;
// - nada da demo no código do núcleo: nada fixo que seja de um repositório alvo (pasta, comando, checks, base).
// Palavra é comparada inteira: por pedaço, um nome curto casaria palavras comuns do português.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PADROES_SEGREDO, acharSegredos } from '../lib.mjs';
import { RAIZ, donoDoNucleo } from './yaml-texto.mjs';

/**
 * Termos proibidos, só pelo sha256 (nunca em claro): nome e sobrenomes do dono, clientes, projetos, outros
 * repositórios dele. Cada item é o hash de uma palavra ou de um par de palavras vizinhas, já normalizados como na
 * varredura: sem acento, em minúsculas, o par separado por um espaço. Para gerar um item:
 *   printf '%s' 'nome sobrenome' | shasum -a 256
 * Uma palavra curta ou comum pode ser descoberta por força bruta: só entra o que pode ficar exposto como hash.
 * Vazia até o dono passar os termos (pergunta 3 do passo 3); o mecanismo já roda sobre todo arquivo versionado.
 */
const PROIBIDOS_SHA256 = Object.freeze([]);

/** O nome do agente pessoal do dono, montado na hora: este arquivo não o carrega escrito. */
const AGENTE = ['la', 'dino'].join('');

/** Um endereço de e-mail montado na hora: este arquivo não carrega nenhum. */
const email = (local, dominio) => [local, dominio].join('@');

const DONO = donoDoNucleo();

const sha256 = (texto) => createHash('sha256').update(texto, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Os arquivos versionados
// ---------------------------------------------------------------------------

/** Arquivos versionados, relativos à raiz, como o git lista (-z: cada nome vem cru, sem aspas). */
function versionados(raiz = RAIZ) {
  const saida = execFileSync('git', ['ls-files', '-z'], { cwd: raiz, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return saida.split('\0').filter(Boolean);
}

/** O texto de um arquivo versionado: o destino, se for link; null fora do disco ou quando não é texto (tem NUL). */
function textoDe(arquivo, raiz = RAIZ) {
  const caminho = join(raiz, arquivo);
  let info;
  try {
    info = lstatSync(caminho);
  } catch (erro) {
    if (erro.code === 'ENOENT') return null;
    throw erro;
  }
  if (info.isSymbolicLink()) return readlinkSync(caminho, 'utf8');
  if (!info.isFile()) return null;
  const bytes = readFileSync(caminho);
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

/** O nome com que a lista dos caminhos entra na varredura: a linha de um achado é a do caminho no git ls-files. */
const CAMINHOS = '(git ls-files)';

/**
 * O que a varredura lê: cada arquivo versionado que é texto, com o texto, e a lista dos caminhos, um por linha, como
 * mais um arquivo (CAMINHOS): um nome de arquivo ou de pasta é tão público quanto o conteúdo. As exceções do LICENSE e
 * do CODEOWNERS vão pelo nome do arquivo, então valem só para o conteúdo deles, nunca para a lista.
 */
function lerVarredura(raiz = RAIZ) {
  const lista = versionados(raiz);
  const arquivos = lista.map((arquivo) => ({ arquivo, texto: textoDe(arquivo, raiz) })).filter((a) => a.texto !== null);
  return [...arquivos, { arquivo: CAMINHOS, texto: lista.join('\n') }];
}

let lidos = null;

/** O que a varredura lê no núcleo (lerVarredura): os arquivos que são texto e a lista dos caminhos, lidos uma vez só. */
function arquivosComTexto() {
  lidos ??= lerVarredura();
  return lidos;
}

/** Número da linha (1, 2, ...) de uma posição do texto. */
function linhaDe(texto, posicao) {
  let linha = 1;
  for (let i = texto.indexOf('\n'); i !== -1 && i < posicao; i = texto.indexOf('\n', i + 1)) linha += 1;
  return linha;
}

// ---------------------------------------------------------------------------
// As regras
// ---------------------------------------------------------------------------

/**
 * O que vem depois do login em "<dono>/esteira": a barra (ou "\/", escapada numa regex, ou "%2F", numa URL, em
 * qualquer caixa), o nome e, se tiver, o ".git" de um clone. Depois, nada que continue o nome: um ponto só vale como
 * fim de frase.
 */
const DEPOIS_DO_LOGIN_NO_NUCLEO = /^(?:\/|\\\/|%2F)esteira(?:\\?\.git)?(?![A-Za-z0-9_-]|\\?\.[A-Za-z0-9_-])/i;

/**
 * Cada vez que o login do dono aparece (sem diferenciar maiúsculas, como login inteiro: letras, números e hífen), com
 * a linha e a forma: 'nucleo' ("<dono>/esteira", com o nome do repositório acabando ali: DEPOIS_DO_LOGIN_NO_NUCLEO),
 * 'mencao' ("@<dono>") ou 'sozinho' (o resto, inclusive outro repositório do dono).
 */
function usosDoLogin(texto, dono) {
  const escapado = dono.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(?<![A-Za-z0-9-])${escapado}(?![A-Za-z0-9-])`, 'gi');
  return [...texto.matchAll(regex)].map((m) => {
    const fim = m.index + m[0].length;
    let forma = 'sozinho';
    if (texto[m.index - 1] === '@') forma = 'mencao';
    else if (DEPOIS_DO_LOGIN_NO_NUCLEO.test(texto.slice(fim, fim + 20))) forma = 'nucleo';
    return { linha: linhaDe(texto, m.index), forma };
  });
}

/** Onde cada forma do login vale. */
const ONDE_VALE_O_LOGIN = Object.freeze({
  nucleo: () => true,
  mencao: (arquivo) => arquivo === '.github/CODEOWNERS',
  sozinho: (arquivo) => arquivo === 'LICENSE',
});

/** Onde o login tem de aparecer, e a forma de toda ocorrência ali. */
const ONDE_ESTA_O_LOGIN = Object.freeze({ LICENSE: 'sozinho', '.github/CODEOWNERS': 'mencao' });

/**
 * Os arquivos de ONDE_ESTA_O_LOGIN em que a regra não acha o login, ou acha numa forma que não é a de lá: a regra acha
 * o dono onde ele está de verdade, não passa por não achar nada. Mais de uma ocorrência vale (o CODEOWNERS pode ter
 * várias regras com o dono).
 */
function semOLoginEsperado(alvos) {
  return Object.entries(ONDE_ESTA_O_LOGIN)
    .filter(([arquivo, forma]) => {
      const formas = usosDoLogin(alvos.find((a) => a.arquivo === arquivo)?.texto ?? '', DONO).map((u) => u.forma);
      return !formas.length || formas.some((f) => f !== forma);
    })
    .map(([arquivo]) => arquivo);
}

/** E-mail: o domínio tem ponto e termina num nome só de letras (uses: a/b@<sha> e acao@v4.1.1 não contam). */
const REGEX_EMAIL = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9-])/g;

/** O git@<host>: de um remoto SSH ("git clone git@<host>:dono/repo.git"): o usuário do servidor, não um e-mail. */
const ehRemotoSsh = (texto, m) => m[0].startsWith('git@') && texto[m.index + m[0].length] === ':';

/** Linhas com e-mail fora do domínio reservado .invalid (RFC 2606). */
function emailsProibidos(texto) {
  return [...texto.matchAll(REGEX_EMAIL)]
    .filter((m) => !/\.invalid$/i.test(m[1]) && !ehRemotoSsh(texto, m))
    .map((m) => linhaDe(texto, m.index));
}

/**
 * Caminho de home, que traz o usuário da máquina: /Users/<x> e /home/<x> (menos /home/runner, a home do runner do
 * GitHub) e C:\Users\<x> (também com a barra dobrada de uma string ou com "/"), com ou sem nada depois: o
 * "HOME=/Users/<x>" também conta. Só no começo de um caminho: em "exemplo.invalid/home/x/" é pedaço de URL. <x> começa
 * com letra, número, ".", "_" ou "-": "<usuario>", "$USER" e "%USERNAME%" são marcadores, não alguém.
 */
// O do runner pode vir com o ponto final da frase; com letra ou número depois do ponto ("runner.x"), é outro usuário.
const HOME_UNIX = /\/(?:Users|home)\/(?!runner(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-]))[\p{L}\p{N}._-]+/u;
const HOME_WINDOWS = /[A-Za-z]:(?:\\{1,2}|\/)[Uu]sers(?:\\{1,2}|\/)[\p{L}\p{N}._-]/u;
// As duas numa regex só: o "/Users/<x>/" de dentro de um "C:/Users/<x>/" não conta de novo.
const REGEX_HOME = new RegExp(`(?<![\\p{L}\\p{N}_.-])(?:${HOME_WINDOWS.source}|${HOME_UNIX.source})`, 'gu');

/** Linhas com caminho de home. */
function caminhosDeHome(texto) {
  return [...texto.matchAll(REGEX_HOME)].map((m) => linhaDe(texto, m.index));
}

/**
 * IPv4: quatro números de 0 a 255 separados por ponto, sem letra, número, ponto, "_" ou "-" grudado antes nem letra,
 * número ou ".<número>" depois. Assim v1.2.3.4, 1.7.12, 2.1.345 e pedaço de SHA ou de um número maior não são IP.
 */
const REGEX_IPV4 = /(?<![\p{L}\p{N}_.-])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\p{L}\p{N}_]|\.\p{N})/gu;

/** Os IPs liberados: 127.0.0.0/8, 0.0.0.0 e as faixas de documentação (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24). */
const IP_LIBERADO = /^(?:127\.|0\.0\.0\.0$|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;

/** Linhas com IPv4 fora de IP_LIBERADO. */
function ipsProibidos(texto) {
  return [...texto.matchAll(REGEX_IPV4)].filter((m) => !IP_LIBERADO.test(m[0])).map((m) => linhaDe(texto, m.index));
}

/** Os formatos de segredo do lib (PADROES_SEGREDO) no texto, linha a linha: [{ linha, nome }]. */
function segredosDoTexto(texto) {
  // Pelo acharSegredos, que confere também a linha decodificada: uma chave depois de "\n" num texto de string conta.
  return texto.split('\n').flatMap((linha, i) => acharSegredos(linha).map((nome) => ({ linha: i + 1, nome })));
}

/** Sem acento: decompõe (NFD) e tira as marcas. */
const semAcento = (texto) => texto.normalize('NFD').replace(/\p{M}/gu, '');

/**
 * As palavras de um texto (sequências de letras e números), cada uma com a linha, em duas leituras: a do texto como
 * está e a com o camelCase separado ("marcadorNome" → marcador, nome). Nas duas, sem acento e em minúsculas.
 */
function leiturasDoTexto(texto) {
  const leituras = [[], []];
  String(texto).split('\n').forEach((linha, i) => {
    const limpa = semAcento(linha);
    [limpa, limpa.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' ')].forEach((versao, j) => {
      for (const m of semAcento(versao.toLowerCase()).matchAll(/[\p{L}\p{N}]+/gu)) {
        leituras[j].push({ palavra: m[0], linha: i + 1 });
      }
    });
  });
  return leituras;
}

/** Linhas em que a palavra aparece inteira, em qualquer das duas leituras. */
function linhasComPalavra(texto, palavra) {
  const alvo = semAcento(palavra.toLowerCase());
  const linhas = new Set();
  for (const leitura of leiturasDoTexto(texto)) {
    for (const p of leitura) if (p.palavra === alvo) linhas.add(p.linha);
  }
  return [...linhas].sort((a, b) => a - b);
}

/**
 * Os termos da lista que estão no texto: cada palavra e cada par de palavras vizinhas (também de uma linha para a
 * outra), nas duas leituras, comparados pelo sha256. Devolve só { linha, indice } (o índice na lista), nunca o termo.
 * memoria guarda os hashes já calculados, para a varredura de todos os arquivos não repetir conta.
 */
function acharProibidos(texto, hashes, memoria = new Map()) {
  const indices = new Map(hashes.map((hash, i) => [hash, i]));
  const hashDe = (termo) => {
    if (!memoria.has(termo)) memoria.set(termo, sha256(termo));
    return memoria.get(termo);
  };
  const achados = new Map();
  for (const palavras of leiturasDoTexto(texto)) {
    palavras.forEach(({ palavra, linha }, k) => {
      const termos = k + 1 < palavras.length ? [palavra, `${palavra} ${palavras[k + 1].palavra}`] : [palavra];
      for (const termo of termos) {
        const indice = indices.get(hashDe(termo));
        if (indice !== undefined) achados.set(`${linha}:${indice}`, { linha, indice });
      }
    });
  }
  return [...achados.values()].sort((a, b) => a.linha - b.linha || a.indice - b.indice);
}

/** O erro de um termo achado: o arquivo, a linha e o número do item na lista, nunca o termo. */
const mensagemDoTermo = (arquivo, { linha, indice }) => `${arquivo}:${linha}: termo proibido nº ${indice + 1} de PROIBIDOS_SHA256`;

/**
 * As regras do nada pessoal: cada uma dá os erros de um arquivo da varredura ("<arquivo>:<linha>: <regra>"), nunca o
 * que achou. memoria é a do acharProibidos, para os hashes não se repetirem de um arquivo para outro.
 */
const REGRAS = Object.freeze({
  login: (arquivo, texto) => usosDoLogin(texto, DONO)
    .filter(({ forma }) => !ONDE_VALE_O_LOGIN[forma](arquivo))
    .map(({ linha, forma }) => `${arquivo}:${linha}: login do dono (${forma})`),
  email: (arquivo, texto) => emailsProibidos(texto).map((linha) => `${arquivo}:${linha}: e-mail fora do .invalid`),
  agente: (arquivo, texto) => linhasComPalavra(texto, AGENTE).map((linha) => `${arquivo}:${linha}: o nome do agente pessoal`),
  home: (arquivo, texto) => caminhosDeHome(texto).map((linha) => `${arquivo}:${linha}: caminho de home`),
  ip: (arquivo, texto) => ipsProibidos(texto).map((linha) => `${arquivo}:${linha}: IPv4 fora das faixas liberadas`),
  segredo: (arquivo, texto) => segredosDoTexto(texto).map(({ linha, nome }) => `${arquivo}:${linha}: ${nome}`),
  termo: (arquivo, texto, memoria) => acharProibidos(texto, PROIBIDOS_SHA256, memoria).map((a) => mensagemDoTermo(arquivo, a)),
});

/** Os erros das regras (todas, ou as da lista) em cada arquivo da varredura, na ordem dos arquivos e das regras. */
function varrer(arquivos, regras = Object.keys(REGRAS), memoria = new Map()) {
  return arquivos.flatMap(({ arquivo, texto }) => regras.flatMap((regra) => REGRAS[regra](arquivo, texto, memoria)));
}

/** O código do núcleo: scripts fora de scripts/test/, as ações, o runtime e os workflows reutilizáveis (esteira-*). */
function ehCodigoDoNucleo(arquivo) {
  return (arquivo.startsWith('scripts/') && !arquivo.startsWith('scripts/test/'))
    || arquivo.startsWith('acoes/')
    || arquivo.startsWith('runtime/')
    || /^\.github\/workflows\/esteira-[^/]+\.ya?ml$/.test(arquivo);
}

/**
 * O que é da demo (de um repositório alvo) e não pode estar fixo no código do núcleo. A pasta e o comando, em qualquer
 * lugar do texto; os nomes de check só como literal entre aspas ou crases ("testes" em prosa é a palavra comum); main
 * e master como palavra, porque a base vem do config.
 */
const DA_DEMO = Object.freeze([
  { regra: 'a pasta src/', regex: /src\// },
  { regra: 'o comando npm test', regex: /\bnpm\s+test\b/ },
  { regra: 'um check da demo entre aspas ou crases', regex: /(['"`])(?:testes|actionlint|CI)\1/ },
  { regra: 'main ou master', regex: /\b(?:main|master)\b/i },
]);

/** Exceções, cada uma com o motivo: o texto liberado sai da linha antes da conferência. Sem arquivo, vale no código todo. */
const LIBERADOS = Object.freeze([
  // A função principal de cada CLI e o nome do script da guarda: não são a branch.
  { texto: 'rodarCli(main)' },
  { texto: 'main()' },
  { texto: 'guarda-main' },
  // O cinto do gancho: as branches de sempre nunca recebem o envio de uma obra, qualquer que seja a base.
  { arquivo: 'scripts/enviar-obra.mjs', texto: "alvo === 'main' || alvo === 'master'" },
  // Campo da saída estruturada da implementação (IMPLEMENTACAO_SCHEMA), não o nome de um check.
  { arquivo: 'scripts/schemas.mjs', texto: "'testes'" },
  // O mesmo campo nas skills que o preenchem (a tabela da saída e o passo que roda o teste pela última vez).
  { arquivo: 'runtime/skills/implementar/SKILL.md', texto: '`testes`' },
  { arquivo: 'runtime/skills/ajustar/SKILL.md', texto: '`testes`' },
]);

/** O que é da demo no texto de um arquivo do código: [{ linha, regra }], na ordem das linhas e de DA_DEMO. */
function coisasDaDemo(arquivo, texto) {
  const achados = [];
  String(texto).split('\n').forEach((original, i) => {
    let linha = original;
    for (const liberado of LIBERADOS) {
      if (!liberado.arquivo || liberado.arquivo === arquivo) linha = linha.split(liberado.texto).join(' ');
    }
    for (const { regra, regex } of DA_DEMO) if (regex.test(linha)) achados.push({ linha: i + 1, regra });
  });
  return achados;
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

describe('nada pessoal nos arquivos versionados', () => {
  const formas = (texto) => usosDoLogin(texto, DONO).map((u) => u.forma);

  it('a varredura tem o que varrer: o git lista o LICENSE, o CODEOWNERS, o lib.mjs e este teste, e todos são texto', () => {
    const lista = versionados();
    const comTexto = arquivosComTexto().map((a) => a.arquivo);
    for (const arquivo of ['LICENSE', '.github/CODEOWNERS', 'scripts/lib.mjs', 'scripts/test/nada-pessoal.test.mjs']) {
      assert.ok(lista.includes(arquivo), `${arquivo} não está entre os versionados`);
      assert.ok(comTexto.includes(arquivo), `${arquivo} não foi lido como texto`);
    }
    // E a lista dos caminhos, como mais um arquivo.
    assert.equal(arquivosComTexto().find((a) => a.arquivo === CAMINHOS)?.texto, lista.join('\n'));
  });

  it('a regra do login, com o dono do LICENSE: "<dono>/esteira" só com o nome acabando ali, a menção e o login sozinho', () => {
    assert.match(DONO, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
    assert.deepEqual(formas(`uses: ${DONO}/esteira/.github/workflows/x.yml@{{SHA}}`), ['nucleo']);
    assert.deepEqual(formas(`a lógica fica em ${DONO}/esteira. Outra frase`), ['nucleo']);
    assert.deepEqual(formas(`(${DONO.toUpperCase()}/Esteira)`), ['nucleo']);
    assert.deepEqual(formas(`${DONO}/esteira-fumaca`), ['sozinho']);
    assert.deepEqual(formas(`${DONO}/esteira-${AGENTE}`), ['sozinho']);
    assert.deepEqual(formas(`${DONO}/esteira2 ${DONO}/esteira.velha ${DONO}/outro`), ['sozinho', 'sozinho', 'sozinho']);
    assert.deepEqual(formas(`* @${DONO}`), ['mencao']);
    assert.deepEqual(formas(`cc @${DONO}/esteira`), ['mencao']);
    assert.deepEqual(formas(`Copyright (c) 2026 ${DONO}`), ['sozinho']);
    assert.deepEqual(formas(`x${DONO} ${DONO}x ${DONO}-y`), [], 'outro login não é o do dono');
    assert.deepEqual(usosDoLogin(`a\nb\nc ${DONO}`, DONO), [{ linha: 3, forma: 'sozinho' }]);
  });

  it('"<dono>/esteira.git" é o núcleo (o endereço de um clone); "<dono>/esteira.github" é outro repositório', () => {
    assert.deepEqual(formas(`git clone https://github.com/${DONO}/esteira.git`), ['nucleo']);
    assert.deepEqual(formas(`clone de ${DONO}/esteira.git. Outra frase`), ['nucleo']);
    assert.deepEqual(formas(`${DONO}/esteira.github ${DONO}/esteira.gitx`), ['sozinho', 'sozinho']);
  });

  it('"<dono>\\/esteira", com a barra escapada de uma regex, é o núcleo', () => {
    assert.deepEqual(formas(`const r = /uses: ${DONO}\\/esteira\\//;`), ['nucleo']);
    assert.deepEqual(formas(`/github\\.com\\/${DONO}\\/esteira\\.git$/`), ['nucleo']);
    assert.deepEqual(formas(`/${DONO}\\/esteira-fumaca/ /${DONO}\\/esteira\\.velha/`), ['sozinho', 'sozinho']);
  });

  it('"<dono>%2Festeira", a barra codificada de uma URL, é o núcleo, sem diferenciar a caixa do %2F', () => {
    assert.deepEqual(formas(`/repos/${DONO}%2Festeira/x e ${DONO}%2festeira`), ['nucleo', 'nucleo']);
    assert.deepEqual(formas(`${DONO}%2Festeira-fumaca`), ['sozinho']);
  });

  it('"<dono>/claude-kit" segue barrado fora do LICENSE (libera quando o instalador existir)', () => {
    const linha = `/plugin marketplace add ${DONO}/claude-kit`;
    assert.deepEqual(formas(linha), ['sozinho']);
    assert.deepEqual(varrer([{ arquivo: 'README.md', texto: linha }], ['login']), ['README.md:1: login do dono (sozinho)']);
  });

  it('o CODEOWNERS pode ter mais de uma regra com o dono (e o LICENSE, mais de uma linha): basta toda ocorrência ter a forma de lá', () => {
    const alvos = (licenca, donos) => [{ arquivo: 'LICENSE', texto: licenca }, { arquivo: '.github/CODEOWNERS', texto: donos }];
    assert.deepEqual(semOLoginEsperado(alvos(`Copyright (c) 2026 ${DONO}\n${DONO}`, `* @${DONO}\n/acoes/ @${DONO}`)), []);
    // Mas a regra tem de achar o dono lá, e só na forma de lá.
    assert.deepEqual(semOLoginEsperado(alvos(`Copyright (c) 2026 ${DONO}`, '* @outro')), ['.github/CODEOWNERS']);
    assert.deepEqual(semOLoginEsperado(alvos('Copyright (c) 2026', `* @${DONO}\n# ${DONO}/esteira`)), ['LICENSE', '.github/CODEOWNERS']);
  });

  it('o login do dono: "<dono>/esteira" em qualquer arquivo, "@<dono>" só no .github/CODEOWNERS, sozinho só no LICENSE', () => {
    assert.deepEqual(varrer(arquivosComTexto(), ['login']), []);
    // A regra acha o dono onde ele está de verdade: não passa por não achar nada.
    assert.deepEqual(semOLoginEsperado(arquivosComTexto()), []);
  });

  it('e-mail só com o domínio reservado .invalid', () => {
    assert.deepEqual(emailsProibidos(`git config user.email ${email('teste', 'exemplo.invalid')}`), []);
    assert.deepEqual(emailsProibidos(`a\n${email('fulano.de-tal+x', 'exemplo.com.br')}`), [2]);
    assert.deepEqual(emailsProibidos(email('x', 'exemplo.invalid.com')), [1]);
    assert.deepEqual(emailsProibidos('uses: a/b@0123456789abcdef x.yml@refs/heads/trunk acao@v4.1.1 @types/node'), []);
    assert.deepEqual(varrer(arquivosComTexto(), ['email']), []);
  });

  it('o "git@<host>:" de um remoto SSH não é e-mail', () => {
    assert.deepEqual(emailsProibidos(`git clone ${email('git', 'github.com')}:${DONO}/esteira.git`), []);
    assert.deepEqual(emailsProibidos(`url = ${email('git', 'gitlab.exemplo.com.br')}:grupo/repo.git`), []);
    // Outro usuário antes do @, ou o git@ sem os dois-pontos depois do host, segue sendo e-mail.
    assert.deepEqual(emailsProibidos(`${email('fulano', 'github.com')}:x ${email('xgit', 'github.com')}:x`), [1, 1]);
    assert.deepEqual(emailsProibidos(`a\nfale com ${email('git', 'exemplo.com.br')}`), [2]);
  });

  it('o nome do agente pessoal (montado na hora) não aparece em arquivo nenhum, nem em camelCase ou como pedaço de um nome', () => {
    const comMaiuscula = `${AGENTE[0].toUpperCase()}${AGENTE.slice(1)}`;
    const amostra = [`MARCADOR_${AGENTE.toUpperCase()}`, `esteira-${AGENTE}`, `via ${comMaiuscula}`, `marcador${comMaiuscula}`];
    assert.deepEqual(linhasComPalavra(amostra.join('\n'), AGENTE), [1, 2, 3, 4]);
    assert.deepEqual(linhasComPalavra(`pa${AGENTE} ${AGENTE}s`, AGENTE), [], 'outra palavra não é o nome');
    assert.deepEqual(varrer(arquivosComTexto(), ['agente']), []);
  });

  it('nenhum caminho de home: /Users/<x>/, /home/<x>/ (menos o do runner) e C:\\Users\\<x>\\, só no começo de um caminho', () => {
    // Caminhos montados na hora: este arquivo não carrega nenhum.
    const unix = (...partes) => ['', ...partes].join('/');
    const amostra = [
      `cd ${unix('Users', 'fulano', 'repositorios', 'esteira')}`,
      `PATH=${unix('usr', 'bin')}:${unix('home', 'fulano.detal_2', 'bin')}`,
      `file://${unix('Users', 'Fulano-Detal', 'x')}`,
      ['C:', 'Users', 'Fulano Detal', 'Documents'].join('\\'),
      `"${['c:', 'users', 'fulano', 'x'].join('\\\\')}"`,
      ['D:', 'Users', 'fulano', 'x'].join('/'),
      unix('home', 'runnerx', 'work'),
    ];
    assert.deepEqual(caminhosDeHome(amostra.join('\n')), [1, 2, 3, 4, 5, 6, 7]);
    // Sem nada depois do usuário também conta.
    const semBarra = [
      `export HOME=${unix('Users', 'fulano')}`,
      `cd ${unix('home', 'fulano')}`,
      `"${unix('Users', 'fulano')}"`,
      ['C:', 'Users', 'fulano'].join('\\'),
      `(${unix('home', 'runner2')})`,
      `${unix('home', 'runner.x')} e ${unix('Users', 'runner-x')}`,
    ];
    assert.deepEqual(caminhosDeHome(semBarra.join('\n')), [1, 2, 3, 4, 5, 6, 6]);
    const nada = [
      'Read(//home/runner/work/_temp/**) e /home/runner/work',
      'https://exemplo.invalid/home/fulano/ e repo/Users/fulano/',
      '/Users/<usuario>/, /home/$USER/, C:\\Users\\%USERNAME%\\, ~/repositorios e $HOME/x',
      'GET /users/fulano/repos (a API, em minúsculas), /usr/local/bin e /home/',
      'HOME=/home/runner, cd /home/runner e (/home/runner)',
      'A home do runner é /home/runner. No macOS, /Users/runner.',
    ];
    assert.deepEqual(caminhosDeHome(nada.join('\n')), []);
    assert.deepEqual(varrer(arquivosComTexto(), ['home']), []);
  });

  it('IPv4 só no 127.0.0.0/8, no 0.0.0.0 e nas faixas de documentação; versão, SHA e número maior não são IP', () => {
    // IPs montados na hora: este arquivo não carrega nenhum fora das faixas liberadas.
    const ip = (...numeros) => numeros.join('.');
    const amostra = [
      `ssh ${ip(10, 0, 0, 1)}`,
      `tailnet ${ip(100, 87, 10, 20)}:22`,
      `(${ip(192, 168, 0, 10)}).`,
      `${ip(8, 8, 8, 8)}/32 e ${ip(255, 255, 255, 255)}`,
      `${ip(0, 0, 0, 1)} e ${ip(192, 0, 20, 1)}`,
      `usuario@${ip(172, 16, 5, 4)}`,
    ];
    assert.deepEqual(ipsProibidos(amostra.join('\n')), [1, 2, 3, 4, 4, 5, 5, 6]);
    const nada = [
      '127.0.0.1:8080, 127.255.255.254, 0.0.0.0/0, 192.0.2.10, 198.51.100.7 e 203.0.113.45',
      'v1.2.3.4, 1.7.12, 2.1.345, 1.2.3.4.5, 1234.5.6.7 e 1.2.3.4567',
      'abc1.2.3.4, a1b2c3d4.5.6.7, 256.1.1.1, 1.2.3.256 e 10.0.0',
    ];
    assert.deepEqual(ipsProibidos(nada.join('\n')), []);
    assert.deepEqual(varrer(arquivosComTexto(), ['ip']), []);
  });

  it('nenhum arquivo versionado casa um formato de segredo (PADROES_SEGREDO, do lib)', () => {
    assert.ok(PADROES_SEGREDO.length >= 5, 'sem formatos de segredo, a varredura passaria à toa');
    // Linha a linha: o cabeçalho de uma chave PEM já denuncia o bloco (montado na hora, como os outros valores).
    const cinco = '-'.repeat(5);
    const pem = ['texto', `${cinco}BEGIN RSA PRIVATE KEY${cinco}`, 'MIIE'].join('\n');
    assert.deepEqual(segredosDoTexto(pem), [{ linha: 2, nome: 'chave privada (PEM)' }]);
    // Num texto de string (JSON, código), a chave depois de um "\n" conta, embora o "n" fique grudado nela.
    const token = ['gh', 's_', 'A'.repeat(36)].join('');
    assert.deepEqual(segredosDoTexto(JSON.stringify({ como: `passo\n${token}` })), [{ linha: 1, nome: 'token do GitHub' }]);
    assert.deepEqual(varrer(arquivosComTexto(), ['segredo']), []);
  });

  it('a lista de termos proibidos: sha256 em hexadecimal minúsculo, sem repetir, o mesmo do shasum -a 256', () => {
    assert.ok(Object.isFrozen(PROIBIDOS_SHA256));
    PROIBIDOS_SHA256.forEach((hash, i) => assert.match(hash, /^[0-9a-f]{64}$/, `item ${i + 1}`));
    assert.equal(new Set(PROIBIDOS_SHA256).size, PROIBIDOS_SHA256.length);
    // O texto em UTF-8, sem quebra de linha no fim: é o que o printf '%s' manda para o shasum.
    assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('o mecanismo acha palavra e par pelo hash, com acento, maiúsculas e camelCase, e não mostra o termo', () => {
    // Termos inventados, montados na hora.
    const termo = ['zor', 'blax'].join('');
    const vizinho = ['quin', 'tal'].join('');
    const lista = [sha256('nada'), sha256(termo), sha256(`${termo} ${vizinho}`)];
    const acentuado = termo.toUpperCase().replace('O', 'Ó');
    const texto = [
      'texto comum, sem termo da lista',
      `um ${acentuado} no meio`,
      `const marcador${acentuado[0]}${termo.slice(1)} = 1;`,
      `${termo}y e a${termo} não são o termo`,
      `fim ${termo}`,
      `${vizinho.toUpperCase()} na linha de baixo`,
    ].join('\n');
    const achados = acharProibidos(texto, lista);
    assert.deepEqual(achados, [
      { linha: 2, indice: 1 },
      { linha: 3, indice: 1 },
      { linha: 5, indice: 1 },
      { linha: 5, indice: 2 },
    ]);
    const mensagens = achados.map((achado) => mensagemDoTermo('x.md', achado));
    assert.equal(mensagens[0], 'x.md:2: termo proibido nº 2 de PROIBIDOS_SHA256');
    for (const m of mensagens) assert.ok(!m.toLowerCase().includes(termo) && !m.toLowerCase().includes(vizinho), m);
    assert.deepEqual(acharProibidos(texto, []), []);
  });

  it('nenhuma palavra nem par de palavras vizinhas de arquivo versionado tem o hash na lista', () => {
    const memoria = new Map();
    assert.deepEqual(varrer(arquivosComTexto(), ['termo'], memoria), []);
    assert.ok(memoria.size > 1000, 'a varredura não leu palavra nenhuma');
  });
});

describe('nada pessoal nos caminhos versionados (num repositório de teste)', () => {
  // Nomes montados na hora, com conteúdo neutro: só o caminho tem o que acusar.
  const NOMES = Object.freeze({
    nucleo: `docs/${DONO}/esteira/uso.md`,
    sozinho: `notas/${DONO}.md`,
    mencao: `notas/@${DONO}.md`,
    agente: `notas/${AGENTE}-config.md`,
    email: `notas/${email('fulano.detal', 'exemplo.com.br')}.txt`,
    ip: `notas/${[10, 1, 2, 3].join('.')}.md`,
    segredo: `notas/gh${'p'}_${'a'.repeat(30)}.txt`,
  });
  let raiz;

  before(() => {
    raiz = mkdtempSync(join(tmpdir(), 'esteira-nada-pessoal-'));
    execFileSync('git', ['init', '--quiet', '--initial-branch=trunk', raiz]);
    // O LICENSE e o CODEOWNERS com o dono no conteúdo, onde ele vale.
    const arquivos = {
      LICENSE: `Copyright (c) 2026 ${DONO}\n`,
      '.github/CODEOWNERS': `* @${DONO}\n`,
      ...Object.fromEntries(Object.values(NOMES).map((nome) => [nome, 'texto neutro\n'])),
    };
    for (const [nome, conteudo] of Object.entries(arquivos)) {
      mkdirSync(dirname(join(raiz, nome)), { recursive: true });
      writeFileSync(join(raiz, nome), conteudo);
    }
    execFileSync('git', ['add', '--', ...Object.keys(arquivos)], { cwd: raiz, stdio: ['ignore', 'pipe', 'pipe'] });
  });
  after(() => { rmSync(raiz, { recursive: true, force: true }); });

  it('um nome com o login, o agente, um e-mail, um IP ou um segredo é acusado; o LICENSE e o CODEOWNERS não liberam caminho', () => {
    const lista = versionados(raiz);
    const em = (nome, regra) => `${CAMINHOS}:${lista.indexOf(nome) + 1}: ${regra}`;
    assert.ok(Object.values(NOMES).every((nome) => lista.includes(nome)), 'o git não listou os nomes do teste');
    assert.deepEqual(varrer(lerVarredura(raiz)).sort(), [
      em(NOMES.sozinho, 'login do dono (sozinho)'),
      em(NOMES.mencao, 'login do dono (mencao)'),
      em(NOMES.agente, 'o nome do agente pessoal'),
      em(NOMES.email, 'e-mail fora do .invalid'),
      em(NOMES.ip, 'IPv4 fora das faixas liberadas'),
      em(NOMES.segredo, 'token do GitHub'),
    ].sort());
  });
});

describe('nada da demo no código do núcleo', () => {
  it('o código varrido: scripts fora de scripts/test/, acoes/, runtime/ e os workflows esteira-*', () => {
    const codigo = versionados().filter(ehCodigoDoNucleo);
    for (const arquivo of ['scripts/lib.mjs', 'scripts/enviar-obra.mjs', 'scripts/ferramentas/anotar-junit.mjs',
      'acoes/avisar/action.yml', 'runtime/skills/triar/SKILL.md', '.github/workflows/esteira-triagem.yml']) {
      assert.ok(codigo.includes(arquivo), `${arquivo} fora da varredura`);
    }
    for (const arquivo of ['scripts/test/lib.test.mjs', '.github/workflows/ci.yml', 'modelos/config.json', 'README.md']) {
      assert.ok(!codigo.includes(arquivo), `${arquivo} não é código do núcleo`);
    }
  });

  it('a regra, numa amostra: pasta e comando em qualquer lugar, check só entre aspas ou crases, main e master como palavra', () => {
    const amostra = [
      "const PASTA = 'src/';",
      '// rode npm test antes',
      "const checks = ['testes', 'lint'];",
      'needs: "actionlint"',
      'o nome da `CI`',
      'push na main sem PR',
      'Master e base',
      'os testes e a CI do push',
      "ignorar('CI de outro repositório')",
      'async function main() {',
      'if (direto) rodarCli(main);',
      'node guarda-main.mjs',
      'montarAlertaMain(x); domain; maintain',
      "alvo === 'main' || alvo === 'master'",
      "required: ['testes']",
    ].join('\n');
    const CHECK = 'um check da demo entre aspas ou crases';
    assert.deepEqual(coisasDaDemo('scripts/x.mjs', amostra), [
      { linha: 1, regra: 'a pasta src/' },
      { linha: 2, regra: 'o comando npm test' },
      { linha: 3, regra: CHECK },
      { linha: 4, regra: CHECK },
      { linha: 5, regra: CHECK },
      { linha: 6, regra: 'main ou master' },
      { linha: 7, regra: 'main ou master' },
      { linha: 14, regra: 'main ou master' },
      { linha: 15, regra: CHECK },
    ]);
    // A exceção de um arquivo vale só nele, e só para o texto exato.
    assert.deepEqual(coisasDaDemo('scripts/enviar-obra.mjs', "if (alvo === 'main' || alvo === 'master') {"), []);
    assert.deepEqual(coisasDaDemo('scripts/enviar-obra.mjs', "if (alvo === 'main') {"), [{ linha: 1, regra: 'main ou master' }]);
    assert.deepEqual(coisasDaDemo('scripts/schemas.mjs', "required: ['testes']"), []);
    assert.deepEqual(coisasDaDemo('scripts/schemas.mjs', "checks: ['actionlint']"), [{ linha: 1, regra: CHECK }]);
  });

  it('cada exceção ainda existe no código (uma exceção velha não fica escondendo nada)', () => {
    const codigo = arquivosComTexto().filter(({ arquivo }) => ehCodigoDoNucleo(arquivo));
    for (const { arquivo, texto } of LIBERADOS) {
      const onde = codigo.filter((a) => (!arquivo || a.arquivo === arquivo) && a.texto.includes(texto));
      assert.ok(onde.length > 0, `${arquivo ?? 'código'}: ${texto}`);
    }
  });

  it('nenhum arquivo do código tem src/, npm test, check da demo entre aspas, main ou master', () => {
    const codigo = arquivosComTexto().filter(({ arquivo }) => ehCodigoDoNucleo(arquivo));
    assert.ok(codigo.length >= 20, `código achado: ${codigo.length} arquivo(s)`);
    const problemas = codigo
      .flatMap(({ arquivo, texto }) => coisasDaDemo(arquivo, texto).map(({ linha, regra }) => `${arquivo}:${linha}: ${regra}`));
    assert.deepEqual(problemas, []);
  });
});
