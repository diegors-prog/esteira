// "O Claude rodou de verdade?": a tabela de códigos → frases do resultado.mjs, na ordem do desenho (2.1).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ENVIOS, ERROS_DA_API } from '../enviar-obra.mjs';
import {
  FLUXOS_COM_SAIDA, MOTIVO_DECIDIR_CANCELADO, MOTIVO_DECIDIR_FALHOU, avaliar, horaDe, resumoDaExecucao,
} from '../resultado.mjs';
import { MOTIVO_SEM_COMECEI } from '../preparar-obra.mjs';
import { SCHEMAS } from '../montar-args.mjs';
import { rodarScript } from './cli-decidir.mjs';

const CERTO = Object.freeze({
  fluxo: 'triagem', job: 'success', conclusao: 'success', preparo: '', envio: '', erroApi: '', subtipo: 'success',
  libera: '', modo: 'dontAsk', temSaida: true,
});
const OBRA = Object.freeze({ ...CERTO, fluxo: 'implementar', envio: 'enviado' });

const motivo = (mudanca, base = CERTO) => avaliar({ ...base, ...mudanca });

describe('resultado · quando segue', () => {
  it('triagem: job e action verdes, modo aceito e saída estruturada', () => {
    assert.deepEqual(avaliar(CERTO), { rodou: true, motivo: '' });
    assert.deepEqual(motivo({ modo: 'default' }), { rodou: true, motivo: '' });
  });

  it('obra: também exige a branch enviada', () => {
    assert.deepEqual(avaliar(OBRA), { rodou: true, motivo: '' });
    assert.equal(motivo({ envio: 'falhou_regras' }, OBRA).rodou, false);
  });

  it('corrigir-ci não exige saída estruturada', () => {
    assert.equal(motivo({ temSaida: false }, { ...OBRA, fluxo: 'corrigir-ci' }).rodou, true);
  });
});

describe('resultado · o motivo, na ordem', () => {
  it('1. o preparo vence tudo', () => {
    assert.deepEqual(motivo({ preparo: 'o checkout não é o commit que o portão conferiu', job: 'success', conclusao: '' }),
      { rodou: false, motivo: 'o checkout não é o commit que o portão conferiu' });
  });

  it('2. job cancelado ou estourado; job pulado', () => {
    assert.equal(motivo({ job: 'cancelled', conclusao: '' }).motivo, 'passou do tempo ou foi cancelado');
    assert.equal(motivo({ job: 'skipped', conclusao: '' }).motivo, 'o job do Claude não rodou');
  });

  it('3. o skip silencioso: job verde sem conclusão do action', () => {
    assert.match(motivo({ conclusao: '', modo: '' }).motivo, /o action não rodou o Claude/);
  });

  it('4. o passo final falhou com o Claude verde', () => {
    assert.match(motivo({ job: 'failure' }).motivo, /o passo final falhou/);
  });

  it('5. modo de permissão inesperado ou vazio', () => {
    for (const modo of ['bypassPermissions', 'acceptEdits', 'plan', '']) {
      assert.match(motivo({ modo }).motivo, /modo de permissão inesperado/, modo);
    }
  });

  it('6. limite de uso, com a hora de Brasília', () => {
    const r = motivo({ conclusao: 'failure', job: 'failure', libera: '1765717200' });
    assert.equal(r.motivo, `a assinatura do Claude atingiu o limite de uso (libera às ${horaDe('1765717200')}, horário de Brasília)`);
  });

  it('7. erro da API: conhecido pela frase, desconhecido pela genérica', () => {
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', erroApi: 'authentication_failed' }).motivo,
      ERROS_DA_API.authentication_failed);
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', erroApi: 'nao_existe' }).motivo, ERROS_DA_API.unknown);
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', erroApi: 'Rate-Limit; rm' }).motivo,
      'o Claude falhou (veja o resumo da execução)', 'código fora do formato é ignorado');
  });

  it('8. rodadas esgotadas; sem a resposta no formato pedido', () => {
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', subtipo: 'error_max_turns' }).motivo,
      'o Claude esgotou o limite de rodadas');
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', subtipo: 'error_max_structured_output_retries' }).motivo,
      'o Claude terminou sem a resposta no formato pedido');
    assert.equal(motivo({ temSaida: false }).motivo, 'o Claude terminou sem a resposta no formato pedido');
  });

  it('9. falha do Claude', () => {
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', subtipo: '' }).motivo, 'o Claude falhou (veja o resumo da execução)');
  });

  it('10. obra sem envio: a frase do código, ou "não registrado"', () => {
    assert.equal(motivo({ envio: 'falhou_nao_ff' }, OBRA).motivo, ENVIOS.falhou_nao_ff);
    assert.equal(motivo({ envio: 'codigo_novo' }, OBRA).motivo, ENVIOS.falhou);
    assert.equal(motivo({ envio: '' }, OBRA).motivo, 'o envio da branch não foi registrado');
  });
});

describe('resultado · o decidir que falhou depois de trocar o label (implementar)', () => {
  const PULADO = Object.freeze({ fluxo: 'implementar', job: 'skipped' });

  it('decidir vermelho: não rodou, com o motivo dele em uma linha, ou a frase fixa', () => {
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'failure', motivoDecidir: MOTIVO_SEM_COMECEI }),
      { rodou: false, motivo: MOTIVO_SEM_COMECEI });
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'failure' }), { rodou: false, motivo: MOTIVO_DECIDIR_FALHOU });
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'failure', motivoDecidir: '  a\n b  ' }), { rodou: false, motivo: 'a b' });
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'failure', motivoDecidir: ' \n ' }), { rodou: false, motivo: MOTIVO_DECIDIR_FALHOU });
  });

  it('decidir cancelado: a frase do cancelamento (o motivo dele, se houver, vence)', () => {
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'cancelled' }), { rodou: false, motivo: MOTIVO_DECIDIR_CANCELADO });
    assert.deepEqual(avaliar({ ...PULADO, decidir: 'cancelled', motivoDecidir: 'x' }), { rodou: false, motivo: 'x' });
  });

  it('o decidir vence tudo: até um job do Claude todo verde e o preparo', () => {
    assert.deepEqual(motivo({ decidir: 'failure' }, OBRA), { rodou: false, motivo: MOTIVO_DECIDIR_FALHOU });
    assert.deepEqual(motivo({ decidir: 'skipped', preparo: 'outro motivo' }, OBRA), { rodou: false, motivo: MOTIVO_DECIDIR_FALHOU });
  });

  it('decidir success, vazio ou ausente não muda nada', () => {
    for (const decidir of ['success', '', undefined, null]) {
      assert.deepEqual(motivo({ decidir }, OBRA), { rodou: true, motivo: '' }, String(decidir));
      assert.deepEqual(motivo({ decidir, job: 'skipped' }, OBRA), { rodou: false, motivo: 'o job do Claude não rodou' }, String(decidir));
    }
  });

  it('o resumo da execução mostra o job decidir só quando o DECIDIR veio', () => {
    assert.match(resumoDaExecucao({ FLUXO: 'implementar', DECIDIR: 'failure', RODOU: 'não' }), /\n- job decidir: failure\n- job do Claude/);
    assert.match(resumoDaExecucao({ FLUXO: 'implementar', DECIDIR: '<b>', RODOU: 'não' }), /\n- job decidir: \?\n/);
    assert.doesNotMatch(resumoDaExecucao({ FLUXO: 'implementar', RODOU: 'sim' }), /job decidir/);
  });

  it('pelo CLI: o DECIDIR e o MOTIVO_DECIDIR do ambiente chegam à decisão e ao resumo', async () => {
    const r = await rodarScript({
      script: fileURLToPath(new URL('../resultado.mjs', import.meta.url)),
      config: false,
      env: { FLUXO: 'implementar', RESULTADO_JOB: 'skipped', DECIDIR: 'failure', MOTIVO_DECIDIR: MOTIVO_SEM_COMECEI },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.saidas.rodou, 'false');
    assert.equal(r.saidas.motivo, MOTIVO_SEM_COMECEI);
    assert.match(r.resumo, /\n- job decidir: failure\n- job do Claude: skipped;/);
    assert.deepEqual(r.chamadas, []);
  });
});

describe('resultado · hora e resumo', () => {
  it('horaDe aceita segundos e milissegundos e recusa lixo', () => {
    assert.equal(horaDe('1765717200'), horaDe('1765717200000'));
    assert.match(horaDe('1765717200'), /^\d{2}:\d{2}$/);
    for (const v of ['', '0', '-5', 'abc', undefined]) assert.equal(horaDe(v), '', String(v));
  });

  it('o resumo só leva códigos no formato e o motivo; o resto vira "?"', () => {
    const texto = resumoDaExecucao({
      FLUXO: 'triagem', ISSUE: '7', NUCLEO_VERSAO: 'v0.1.0', NUCLEO_SHA: 'a'.repeat(40),
      RESULTADO_JOB: 'success', CONCLUSAO: 'success', RODOU: 'sim', MOTIVO: '',
    });
    assert.match(texto, /^### Esteira · triagem #7\n/);
    assert.match(texto, /- núcleo v0\.1\.0 @ aaaaaaa/);
    assert.doesNotMatch(texto, /envio/, 'a triagem não envia branch');

    const sujo = resumoDaExecucao({
      FLUXO: 'triagem\n# x', ISSUE: '7; rm', NUCLEO_VERSAO: 'v1', NUCLEO_SHA: 'xyz',
      RESULTADO_JOB: '<b>', CONCLUSAO: '', RODOU: 'não', MOTIVO: 'o Claude falhou',
    });
    assert.match(sujo, /^### Esteira · \? \?\n/);
    assert.match(sujo, /- núcleo \? @ \?/);
    assert.match(sujo, /job do Claude: \?; conclusão do action: —/);
    assert.match(sujo, /Claude rodou: não \(o Claude falhou\)/);
  });

  it('nas obras o resumo mostra o envio', () => {
    assert.match(resumoDaExecucao({ FLUXO: 'implementar', ENVIO: 'enviado', RODOU: 'sim' }), /- envio da branch: enviado/);
  });
});

describe('resultado · códigos que são nomes de propriedade', () => {
  it('"constructor" e afins não pegam propriedade herdada da tabela', () => {
    for (const c of ['constructor', 'to_string', '__proto__', 'has_own_property']) {
      const api = motivo({ conclusao: 'failure', job: 'failure', erroApi: c }).motivo;
      assert.equal(typeof api, 'string', c);
      assert.ok(api === ERROS_DA_API.unknown || api === 'o Claude falhou (veja o resumo da execução)', c);
      const envio = motivo({ envio: c }, OBRA).motivo;
      assert.equal(typeof envio, 'string', c);
    }
    assert.equal(motivo({ conclusao: 'failure', job: 'failure', erroApi: 'constructor' }).motivo, ERROS_DA_API.unknown);
    assert.equal(motivo({ envio: 'constructor' }, OBRA).motivo, ENVIOS.falhou);
  });
});

describe('resultado · o envio do gancho e a saída estruturada', () => {
  it('os fluxos com saída estruturada são os que têm schema no montar-args (o ajustar também)', () => {
    assert.deepEqual([...FLUXOS_COM_SAIDA].sort(), Object.keys(SCHEMAS).sort());
  });

  it('as recusas da varredura chegam ao motivo da pausa com a frase do ENVIOS', () => {
    for (const c of ['recusado_sha', 'recusado_merge', 'recusado_grande', 'recusado_segredo']) {
      assert.equal(motivo({ envio: c }, OBRA).motivo, ENVIOS[c], c);
    }
    assert.match(motivo({ envio: 'recusado_sha' }, OBRA).motivo, /o commit que o portão conferiu/);
  });
});
